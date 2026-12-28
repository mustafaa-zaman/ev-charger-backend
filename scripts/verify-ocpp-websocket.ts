// Real WebSocket frames against a freshly migrated, disposable database only.
import 'dotenv/config';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import { once } from 'node:events';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import WebSocket from 'ws';
import { runCertificationCases } from './ocpp-certification-cases.js';
import { runMultiConnectorCases } from './ocpp-multi-connector-cases.js';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { hashChargerPassword } from '../src/modules/ocpp/charger-password.js';

if (!/^ev_charger_ocpp_verify(?:_[a-z0-9]+)?$/.test(process.env.DB_VERIFY_DATABASE ?? '')) {
  throw new Error('Use the disposable OCPP verification database');
}
const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl = new URL(process.env.DATABASE_URL!);
ownerUrl.pathname = appUrl.pathname = `/${process.env.DB_VERIFY_DATABASE}`;
const owner = new pg.Client({ connectionString: ownerUrl.toString() });
await owner.connect();
async function fixtureReceiptTime():Promise<Date>{
  const observed=(await owner.query<{received_at:Date}>('SELECT clock_timestamp() AS received_at'))
    .rows[0]!.received_at;
  // The local Docker PostgreSQL clock can briefly move behind a just-read
  // receipt during parallel CI work. Keep the synthetic observation in the
  // past before testing the production future-evidence guard.
  for(let attempt=0;attempt<50;attempt++){
    const row=(await owner.query<{ready:boolean}>(
      "SELECT clock_timestamp()>=$1::timestamptz+interval '250 milliseconds' AS ready",
      [observed])).rows[0];
    if(row?.ready)return observed;
    await new Promise(resolve=>setTimeout(resolve,25));
  }
  throw new Error('Disposable PostgreSQL clock did not advance past observation');
}
async function fixtureRecoveryObservation():Promise<Date>{
  const observed=await fixtureReceiptTime();
  // The disposable Docker clock has stepped backwards by about two seconds
  // during these tests. Leave a margin while preserving the event order.
  for(let attempt=0;attempt<160;attempt++){
    const ready=(await owner.query<{ready:boolean}>(
      "SELECT clock_timestamp()>=$1::timestamptz+interval '3 seconds' AS ready",
      [observed])).rows[0]?.ready;
    if(ready)return observed;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  throw new Error('Disposable recovery observation clock did not advance');
}
await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
await owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ev_charger_app');

const organization = randomUUID(), station = randomUUID();
const customer = randomUUID(), activeSession16 = randomUUID(), activeSession201 = randomUUID();
const device16 = randomUUID(), device201 = randomUUID();
const evse16 = randomUUID(), evse201 = randomUUID();
const connector16 = randomUUID(), connector201 = randomUUID();
const fixture = randomUUID().slice(0, 12);
const identity16 = `fixture-16-${fixture}`;
const identity201 = `fixture-201-${fixture}`;
await owner.query(`INSERT INTO organizations(id,name,slug,country_code,default_currency,default_timezone,status)
  VALUES ($1,'OCPP fixture',$2,'IN','INR','Asia/Kolkata','ACTIVE')`,[organization,`ocpp-${fixture}`]);
await owner.query(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,country_code,latitude,longitude,timezone,status,opening_type,is_public)
  VALUES ($1,$2,'OCPP Test Station',$3,'Test Street','Delhi','IN',28.6,77.2,'Asia/Kolkata','ACTIVE','24_HOURS',true)`,
  [station,organization,`ocpp-station-${fixture}`]);
await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,protocol_version,charge_point_identity,connection_status,security_profile,commissioned_at)
  VALUES ($1,$2,$3,'1.6J',$5,'DISCONNECTED',2,now()),
    ($4,$2,$3,'2.0.1',$6,'DISCONNECTED',2,now())`,[device16,organization,station,device201,identity16,identity201]);
const fixtureSecret='fixture-secret-with-enough-entropy-12345';
await owner.query(`INSERT INTO charger_credentials(id,charging_device_id,credential_type,secret_reference)
  VALUES ($1,$2,'BASIC_AUTH',$5),($3,$4,'BASIC_AUTH',$6)`,
  [randomUUID(),device16,randomUUID(),device201,
    await hashChargerPassword(fixtureSecret),await hashChargerPassword(fixtureSecret)]);
await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,evse_uid,evse_numeric_id,status)
  VALUES ($1,$3,$4,$5,'fixture-evse-16',1,'UNKNOWN'),($2,$3,$4,$6,'fixture-evse-201',1,'UNKNOWN')`,
  [evse16,evse201,organization,station,device16,device201]);
await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,evse_id,
    connector_number,connector_standard,power_type,current_status)
  VALUES ($1,$3,$4,$5,$6,1,'IEC_62196_T2','AC_3_PHASE','UNKNOWN'),
    ($2,$3,$4,$7,$8,1,'IEC_62196_T2','AC_3_PHASE','UNKNOWN')`,
  [connector16,connector201,organization,station,device16,evse16,device201,evse201]);
await owner.query("INSERT INTO users(id,first_name,email,status) VALUES ($1,'OCPP Customer',$2,'ACTIVE')",
  [customer,`ocpp-customer-${fixture}@example.test`]);
await owner.query(`INSERT INTO charging_sessions(
    id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,
    protocol_transaction_id,status,start_source,started_at,start_meter_wh)
  VALUES ($1,$3,$4,$5,$6,$7,$8,'42','CHARGING','APP',now()-interval '2 minutes',0),
         ($2,$3,$4,$5,$9,$10,$11,'tx-active-201','CHARGING','APP',now()-interval '2 minutes',0)`,
  [activeSession16, activeSession201, organization, customer, station,
    device16, evse16, connector16, device201, evse201, connector201]);
const authorizedToken = `tok-${fixture}`;
const authorizedTokenHash = createHash('sha256').update(authorizedToken).digest('hex');
const tokenId = randomUUID(), auth16 = randomUUID(), auth201 = randomUUID();
const session16 = randomUUID(), session201 = randomUUID();
const extraEvse16 = randomUUID(), extraEvse201 = randomUUID();
const extraConnector16 = randomUUID(), extraConnector201 = randomUUID();
await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,evse_uid,evse_numeric_id,status)
  VALUES ($1,$3,$4,$5,'authorized-evse-16',2,'AVAILABLE'),
         ($2,$3,$4,$6,'authorized-evse-201',2,'AVAILABLE')`,
  [extraEvse16,extraEvse201,organization,station,device16,device201]);
await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,evse_id,
  connector_number,connector_standard,power_type,current_status)
  VALUES ($1,$3,$4,$5,$6,2,'IEC_62196_T2','AC_3_PHASE','AVAILABLE'),
         ($2,$3,$4,$7,$8,1,'IEC_62196_T2','AC_3_PHASE','AVAILABLE')`,
  [extraConnector16,extraConnector201,organization,station,device16,extraEvse16,device201,extraEvse201]);
await owner.query(`INSERT INTO charging_tokens(id,user_id,token_uid_hash,token_type,status)
  VALUES ($1,$2,$3,'APP','ACTIVE')`,[tokenId,customer,authorizedTokenHash]);
await owner.query(`INSERT INTO charging_authorizations(
  id,user_id,charging_token_id,organization_id,station_id,charging_device_id,evse_id,connector_id,
  authorization_method,status,authorized_at,expires_at)
  VALUES ($1,$3,$4,$5,$6,$7,$8,$9,'APP','AUTHORIZED',now()-interval '5 minutes',now()+interval '1 hour'),
         ($2,$3,$4,$5,$6,$10,$11,$12,'APP','AUTHORIZED',now()-interval '5 minutes',now()+interval '1 hour')`,
  [auth16,auth201,customer,tokenId,organization,station,device16,extraEvse16,extraConnector16,
    device201,extraEvse201,extraConnector201]);
await owner.query(`INSERT INTO charging_sessions(
  id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,charging_token_id,
  authorization_id,status,start_source)
  VALUES ($1,$3,$4,$5,$6,$7,$8,$9,$10,'START_REQUESTED','APP'),
         ($2,$3,$4,$5,$11,$12,$13,$9,$14,'START_REQUESTED','APP')`,
  [session16,session201,organization,customer,station,device16,extraEvse16,extraConnector16,
    tokenId,auth16,device201,extraEvse201,extraConnector201,auth201]);
const extra201Tokens:string[]=[];
const extra201Sessions:string[]=[];
const extra201Evses:string[]=[];
const extra201Connectors:string[]=[];
for(let i=3;i<=8;i++){
  const evse=randomUUID(),connector=randomUUID(),token=randomUUID(),authorization=randomUUID();
  const session=randomUUID(),value=`evse-${i}-${fixture}`;
  extra201Tokens.push(value);
  extra201Sessions.push(session);
  extra201Evses.push(evse);
  extra201Connectors.push(connector);
  await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,
    evse_uid,evse_numeric_id,status) VALUES($1,$2,$3,$4,$5,$6,'AVAILABLE')`,
  [evse,organization,station,device201,`evse-${i}`,i]);
  await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,
    evse_id,connector_number,connector_standard,power_type,current_status)
    VALUES($1,$2,$3,$4,$5,1,'IEC_62196_T2','AC_3_PHASE','AVAILABLE')`,
  [connector,organization,station,device201,evse]);
  await owner.query(`INSERT INTO charging_tokens(id,user_id,token_uid_hash,token_type,status)
    VALUES($1,$2,$3,'APP','ACTIVE')`,
  [token,customer,createHash('sha256').update(value).digest('hex')]);
  await owner.query(`INSERT INTO charging_authorizations(id,user_id,charging_token_id,
    organization_id,station_id,charging_device_id,evse_id,connector_id,
    authorization_method,status,authorized_at,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,'APP','AUTHORIZED',now()-interval '5 minutes',
      now()+interval '1 hour')`,
  [authorization,customer,token,organization,station,device201,evse,connector]);
  await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
    charging_device_id,evse_id,connector_id,charging_token_id,authorization_id,status,start_source)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'START_REQUESTED','APP')`,
  [session,organization,customer,station,device201,evse,connector,token,authorization]);
}
process.env.DATABASE_URL = appUrl.toString();
const { AppModule } = await import('../dist/app.module.js');
const { OcppGatewayService } = await import('../dist/modules/ocpp/ocpp-gateway.service.js');
const { ChargingReconciliationService } =
  await import('../dist/modules/charging/charging-reconciliation.service.js');
const { OcppAdmissionState } = await import('../dist/modules/ocpp/ocpp-admission-state.js');
const { PrismaService } = await import('../dist/database/prisma.service.js');
const { AdminConfigurationService } = await import('../dist/modules/admin/admin-configuration.service.js');
const { AdminActionsService } = await import('../dist/modules/admin/admin-actions.service.js');
const { StaffControlsService } = await import('../dist/modules/admin/staff-controls.service.js');
const { ChargingEvidenceStore } = await import('../dist/modules/charging/charging-evidence.store.js');
const { connectorStartEligible } = await import('../dist/modules/ocpp/connector-start-eligibility.js');
const { ChargingService } = await import('../dist/modules/charging/charging.service.js');
const { StationsService } = await import('../dist/modules/stations/stations.service.js');
const { StationListQueryDto } = await import('../dist/modules/stations/stations.dto.js');
const { ReservationsService } = await import('../dist/modules/reservations/reservations.service.js');
const { OcppCustomerStartService } = await import('../dist/modules/ocpp/ocpp-customer-start.service.js');
const { OcppCustomerStopService } = await import('../dist/modules/ocpp/ocpp-customer-stop.service.js');
const { OcppPendingStartService } = await import('../dist/modules/ocpp/ocpp-pending-start.service.js');
const { OcppCommandOutbox } = await import('../dist/modules/ocpp/ocpp-command-outbox.service.js');
const { OcppDeviceRepository } = await import('../dist/modules/ocpp/ocpp-device.repository.js');
const { OcppTransactionRepository } = await import('../dist/modules/ocpp/ocpp-transaction.repository.js');
const { StaleOcppConnectionError } = await import('../dist/modules/ocpp/device-lifecycle-lock.js');
const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
await app.init();
app.get(OcppGatewayService).attach(app.getHttpServer());
await app.listen(0,'127.0.0.1');
const url = (await app.getUrl()).replace(/^http/, 'ws');
let appClosed = false;
const configQueriesSeen=new WeakMap<WebSocket,number>();

function connect(name: string, protocol: string, secret = fixtureSecret) {
  const authorization = 'Basic ' + Buffer.from(`${name}:${secret}`).toString('base64');
  const ws = new WebSocket(`${url}/ocpp/${name}`, protocol, { headers: { authorization } });
  return ws;
}
function assertRefusedStart(reply:unknown[]):void{
  assert.equal(reply[0],3,JSON.stringify(reply));
  const payload=reply[2] as {transactionId?:number;idTagInfo?:{status:string};idTokenInfo?:{status:string}};
  if(payload.idTagInfo){assert.equal(payload.idTagInfo.status,'Invalid');assert.ok(payload.transactionId!>0);}
  else assert.deepEqual(payload,{idTokenInfo:{status:'Invalid'}});
}

/** OCPP 1.6 §4.10: a StopTransaction is always confirmed once its evidence is durable. */
function assertAcknowledged(reply:unknown[]):void{
  assert.deepEqual([reply[0],reply[2]],[3,{}],JSON.stringify(reply));
}
/** OCPP 1.6 §4.7: failed sanity checks keep the frame as rejected evidence, never as a meter. */
async function assertMeterRefused16(ws:WebSocket,device:string,
  frame:[number,string,string,Record<string,unknown>],reason:string):Promise<void>{
  const meters=async()=>(await owner.query(`SELECT count(*)::int AS n FROM meter_values
    WHERE charging_device_id=$1`,[device])).rows[0].n;
  const before=await meters();
  assert.deepEqual(await exchange(ws,frame),[3,frame[1],{}]);
  assert.deepEqual((await owner.query(`SELECT processing_status AS status,
    payload->'response' AS response,payload->'frame' IS NOT NULL AS kept FROM charger_events
    WHERE charging_device_id=$1 AND action='MeterValues' AND message_id=$2`,[device,frame[1]])).rows,
  [{status:'REJECTED',response:{diagnosticReason:reason},kept:true}]);
  assert.equal(await meters(),before);
}
async function opened(ws: WebSocket): Promise<WebSocket> {
  await once(ws,'open');
  ws.on('message',(raw:WebSocket.RawData)=>{
    const incoming=JSON.parse(raw.toString()) as unknown[];
    if(incoming[0]!==2 || typeof incoming[1]!=='string')return;
    const action=incoming[2];
    if(action!=='GetConfiguration' && action!=='GetVariables')return;
    configQueriesSeen.set(ws,(configQueriesSeen.get(ws)??0)+1);
    const response=action==='GetConfiguration'?
      {configurationKey:[{key:'ConnectionTimeOut',readonly:true,value:'45'}]}:
      {getVariableResult:[{attributeStatus:'Accepted',attributeValue:'45',
        component:{name:'TxCtrlr'},variable:{name:'EVConnectionTimeout'}}]};
    ws.send(JSON.stringify([3,incoming[1],response]));
  });
  return ws;
}
async function exchange(ws: WebSocket, frame: unknown): Promise<unknown[]> {
  const outgoing=frame as unknown[];
  assert.equal(ws.readyState,WebSocket.OPEN,`Socket closed before ${String(outgoing[1])}`);
  const reply=new Promise<unknown[]>((resolve,reject)=>{
    const timer=setTimeout(()=>{
      ws.off('message',receive);
      ws.off('close',closed);
      reject(new Error(`OCPP simulator response timeout: ${String(outgoing[1])}`));
    },15_000);
    const closed=(code:number)=>{
      clearTimeout(timer);ws.off('message',receive);
      reject(new Error(`OCPP simulator socket closed during ${String(outgoing[1])}: ${code}`));
    };
    const receive=(raw:WebSocket.RawData)=>{
      const incoming=JSON.parse(raw.toString()) as unknown[];
      if(incoming[0]===2)return;
      if(incoming[1]!==outgoing[1])return;
      clearTimeout(timer);ws.off('message',receive);ws.off('close',closed);resolve(incoming);
    };
    ws.on('message',receive);
    ws.on('close',closed);
  });
  ws.send(JSON.stringify(frame));
  return reply;
}
async function rejected(ws: WebSocket, status: number) {
  await assert.rejects(opened(ws), new RegExp(`Unexpected server response: ${status}`));
}

try {
  const adminId=randomUUID(),roleId=randomUUID();
  await owner.query("INSERT INTO users(id,first_name,email,status) VALUES ($1,'OCPP Admin',$2,'ACTIVE')",
    [adminId,`ocpp-admin-${fixture}@example.test`]);
  await owner.query(`INSERT INTO roles(id,organization_id,key,name,scope,is_system)
    VALUES($1,NULL,'SUPER_ADMIN','Super Admin','PLATFORM',true)`,[roleId]);
  await owner.query('INSERT INTO user_platform_roles(user_id,role_id) VALUES($1,$2)',[adminId,roleId]);
  const config=app.get(AdminConfigurationService);
  const gateway=app.get(OcppGatewayService);
  await owner.query(`INSERT INTO platform_settings(id,country_code,currency,
    charging_rate_per_kwh,deferred_billing_enabled,max_unpaid_charging_sessions)
    VALUES($1,'IN','INR',10,true,100)
    ON CONFLICT (country_code,currency) DO UPDATE SET
      charging_rate_per_kwh=EXCLUDED.charging_rate_per_kwh,
      deferred_billing_enabled=EXCLUDED.deferred_billing_enabled,
      max_unpaid_charging_sessions=EXCLUDED.max_unpaid_charging_sessions`,[randomUUID()]);
  process.env.OCPP_COMMAND_KEY_BASE64=randomBytes(32).toString('base64');
  const unaffectedOrg=randomUUID(),unaffectedStation=randomUUID();
  await owner.query(`INSERT INTO organizations(id,name,slug,country_code,
    default_currency,default_timezone,status)
    VALUES($1,'Unaffected OCPP organization',$2,'IN','INR','Asia/Kolkata','ACTIVE')`,
  [unaffectedOrg,`unaffected-${fixture}`]);
  await owner.query(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,
    city,country_code,latitude,longitude,timezone,status,opening_type,is_public)
    VALUES($1,$2,'Unaffected Station',$3,'Test Street','Delhi','IN',28.6,77.2,
      'Asia/Kolkata','ACTIVE','24_HOURS',true)`,
  [unaffectedStation,unaffectedOrg,`unaffected-station-${fixture}`]);
  const unaffectedIdentity=`unaffected-${fixture}`;
  const unaffected=await config.provisionCharger(adminId,{stationId:unaffectedStation,
    identity:unaffectedIdentity,protocolVersion:'1.6J'});
  const unaffectedEvse=await config.addEvse(adminId,unaffected.id,{
    evseUid:`unaffected-${fixture}`,numericId:1});
  const unaffectedPort=await config.addConnector(adminId,unaffected.id,{
    evseId:unaffectedEvse.id,connectorNumber:1,
    standard:'IEC_62196_T2',powerType:'AC_3_PHASE'});
  await config.commissionCharger(adminId,unaffected.id);
  await config.capability(adminId,unaffected.id,{capabilityKey:'remoteStart',isSupported:true});
  await config.capability(adminId,unaffected.id,{capabilityKey:'remoteStop',isSupported:true});
  const unaffectedQr=await config.issueQr(adminId,{stationId:unaffectedStation,
    evseId:unaffectedEvse.id,connectorId:unaffectedPort.id});
  for(const [version,protocol] of [['1.6J','ocpp1.6'],['2.0.1','ocpp2.0.1']] as const){
    const identity=`dynamic-${version.replaceAll('.','')}-${fixture}`;
    const registered=await config.provisionCharger(adminId,{stationId:station,identity,
      protocolVersion:version});
    assert.match(registered.password??'',/^[A-Za-z0-9_-]{43}$/);
    const freshEvse=await config.addEvse(adminId,registered.id,{
      evseUid:`fresh-${version}-${fixture}`,numericId:1});
    const freshConnector=await config.addConnector(adminId,registered.id,{
      evseId:freshEvse.id,connectorNumber:1,standard:'IEC_62196_T2',powerType:'AC_3_PHASE'});
    const secondConnector=await config.addConnector(adminId,registered.id,{
      evseId:freshEvse.id,connectorNumber:2,standard:'IEC_62196_T2',powerType:'AC_3_PHASE'});
    assert.deepEqual((await owner.query(`SELECT e.status AS evse_status,c.current_status AS connector_status
      FROM evses e JOIN connectors c ON c.evse_id=e.id WHERE c.id=$1`,
      [freshConnector.id])).rows[0],{evse_status:'UNKNOWN',connector_status:'UNKNOWN'});
    await config.commissionCharger(adminId,registered.id);
    let dynamic=await opened(connect(identity,protocol,registered.password));
    assert.equal(dynamic.protocol,protocol);
    const boot=version==='1.6J'
      ? [2,`dynamic-boot-${version}`,'BootNotification',
        {chargePointVendor:'Fixture',chargePointModel:'Dynamic'}]
      : [2,`dynamic-boot-${version}`,'BootNotification',
        {chargingStation:{vendorName:'Fixture',model:'Dynamic'},reason:'PowerUp'}];
    assert.equal((await exchange(dynamic,boot))[0],3);
    assert.equal((await exchange(dynamic,[2,`fresh-heart-${version}`,'Heartbeat',{}]))[0],3);
    for(let attempt=0;attempt<200;attempt++){
      const verified=(await owner.query(`SELECT vendor_configuration->'ocppConnectionTimeout'
        ->>'seconds' AS seconds FROM charging_devices WHERE id=$1`,
      [registered.id])).rows[0].seconds;
      if(verified==='45')break;
      if(attempt===199)throw new Error(`Charger timeout setting was not recorded; queries=${configQueriesSeen.get(dynamic)??0}`);
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    const idleDisconnect=once(dynamic,'close');
    dynamic.terminate();
    await idleDisconnect;
    await owner.query("UPDATE charging_devices SET last_heartbeat_at=now()-interval '10 minutes' WHERE id=$1",
      [registered.id]);
    dynamic=await opened(connect(identity,protocol,registered.password));
    const resume=await exchange(dynamic,[2,`resume-idle-${version}`,'Authorize',
      version==='1.6J'?{idTag:'unknown-token'}:{idToken:{idToken:'unknown-token',type:'Central'}}]);
    assert.deepEqual(resume[2],version==='1.6J'?{idTagInfo:{status:'Invalid'}}:
      {idTokenInfo:{status:'Invalid'}});
    assert.equal((await owner.query(`SELECT last_heartbeat_at>=last_connected_at AS recent
      FROM charging_devices WHERE id=$1`,[registered.id])).rows[0].recent,true);
    assert.equal((await owner.query('SELECT current_status FROM connectors WHERE id=$1',
      [freshConnector.id])).rows[0].current_status,'UNKNOWN');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM connector_status_history
      WHERE connector_id=$1`,[freshConnector.id])).rows[0].n,0);
    for(let attempt=0;attempt<100;attempt++){
      const fresh=(await owner.query(`SELECT
        (vendor_configuration->'ocppConnectionTimeout'->>'verifiedAt')::timestamptz
          >=last_connected_at AS verified FROM charging_devices WHERE id=$1`,
        [registered.id])).rows[0].verified;
      if(fresh)break;
      if(attempt===99)throw new Error(`Timeout evidence did not refresh on ${version} reconnect`);
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.equal((await exchange(dynamic,[2,`resume-again-${version}`,'Heartbeat',{}]))[0],3);
    assert.equal(configQueriesSeen.get(dynamic),1);
    const status=(port:number,state:string,stamp:string)=>version==='1.6J'
      ? {connectorId:port,errorCode:'NoError',status:state,timestamp:stamp}
      : {evseId:1,connectorId:port,connectorStatus:state,timestamp:stamp};
    const refreshAvailable=async(messageId:string)=>{
      await new Promise(resolve=>setTimeout(resolve,5));
      assert.equal((await exchange(dynamic,[2,`${messageId}-transition`,
        'StatusNotification',status(2,version==='1.6J'?'Preparing':'Occupied',
          new Date().toISOString())]))[0],3);
      await new Promise(resolve=>setTimeout(resolve,5));
      assert.equal((await exchange(dynamic,[2,messageId,'StatusNotification',
        status(2,'Available',new Date().toISOString())]))[0],3);
    };
    const stamp=(offset:number)=>new Date(Date.now()+offset).toISOString();
    assert.equal((await exchange(dynamic,[2,`fresh-available-${version}`,'StatusNotification',
      status(1,'Available',stamp(0))]))[0],3);
    assert.equal((await owner.query('SELECT status FROM evses WHERE id=$1',
      [freshEvse.id])).rows[0].status,'AVAILABLE');
    // Advance only evidence timestamps in the disposable database: a charger
    // can remain idle without another event-driven StatusNotification.
    await config.capability(adminId,registered.id,{capabilityKey:'triggerMessage',
      isSupported:version==='1.6J'});
    await config.capability(adminId,registered.id,{capabilityKey:'remoteStart',
      isSupported:true});
    await config.capability(adminId,registered.id,{capabilityKey:'remoteStop',isSupported:true});
    await owner.query(`UPDATE charging_devices SET last_connected_at=now()-interval '7 minutes'
      WHERE id=$1`,[registered.id]);
    const idleStatusAt=new Date(Date.now()-6*60_000);
    await owner.query(`UPDATE connectors SET last_status_at=$2
      WHERE id=$1`,[freshConnector.id,idleStatusAt]);
    await owner.query(`UPDATE connector_status_history
      SET recorded_at=$2
      WHERE connector_id=$1 AND source='OCPP'`,[freshConnector.id,idleStatusAt]);
    const idleQr=await config.issueQr(adminId,{stationId:station,
      evseId:freshEvse.id,connectorId:freshConnector.id});
    process.env.OCPP_COMMAND_WORKER_ENABLED='true';
    assert.equal((await app.get(ChargingService).resolveQr(customer,idleQr.code)).canStart,true);
    assert.equal((await app.get(StationsService).availability(station)).available>=1,true);
    const idleQuery=new StationListQueryDto();
    idleQuery.availability='AVAILABLE';
    assert.ok((await app.get(StationsService).list(idleQuery)).data.some(row=>row.id===station));
    process.env.OCPP_COMMAND_WORKER_ENABLED='false';
    assert.equal((await exchange(dynamic,[2,`fresh-stale-${version}`,'StatusNotification',
      status(1,'Faulted','2020-01-01T00:00:00Z')]))[0],3);
    assert.equal((await owner.query('SELECT current_status FROM connectors WHERE id=$1',
      [freshConnector.id])).rows[0].current_status,'AVAILABLE');
    if(version==='1.6J'){
      assert.equal((await exchange(dynamic,[2,'fresh-preparing-16','StatusNotification',
        status(2,'Preparing',stamp(1000))]))[0],3);
      assert.equal((await owner.query('SELECT status FROM evses WHERE id=$1',
        [freshEvse.id])).rows[0].status,'PREPARING');
      assert.equal((await exchange(dynamic,[2,'fresh-controller-fault-16','StatusNotification',
        {connectorId:0,status:'Faulted',errorCode:'GroundFailure',
          info:'private-device-diagnostic',timestamp:stamp(1000)}]))[0],3);
      const controllerAudit=(await owner.query(`SELECT payload::text AS payload
        FROM charger_events WHERE charging_device_id=$1 AND action='ControllerStatus'
          AND message_id='fresh-controller-fault-16'`,[registered.id])).rows[0].payload;
      assert.equal(controllerAudit.includes('private-device-diagnostic'),false);
      assert.equal(controllerAudit.includes('GroundFailure'),true);
      const publiclyReported=(await app.get(StationsService).chargers(station))
        .find(device=>device.id===registered.id);
      assert.ok(publiclyReported?.evses.every(evse=>evse.connectors.every(
        connector=>connector.status==='UNKNOWN')));
      const eligible=()=>app.get(PrismaService).withPlatformTransaction(async tx=>{
        const port=await tx.connector.findUniqueOrThrow({where:{id:secondConnector.id},select:{
            id:true,charging_device_id:true,connector_number:true,current_status:true,
            last_status_at:true,evse:{select:{evse_numeric_id:true,status:true}}}});
        const device=await tx.chargingDevice.findUniqueOrThrow({where:{id:registered.id},
            select:{last_connected_at:true}});
        return connectorStartEligible(tx,port,version,false,device.last_connected_at);
      });
      assert.equal(await eligible(),false);
      assert.equal((await exchange(dynamic,[2,'fresh-controller-recover-16','StatusNotification',
        {connectorId:0,status:'Available',errorCode:'NoError',timestamp:stamp(2000)}]))[0],3);
      const preparingAt=(await owner.query('SELECT last_status_at FROM connectors WHERE id=$1',
        [secondConnector.id])).rows[0].last_status_at as Date;
      await new Promise(resolve=>setTimeout(resolve,
        Math.max(0,preparingAt.getTime()-Date.now()+5)));
      assert.equal(await eligible(),true);
      assert.equal((await exchange(dynamic,[2,'fresh-stale-controller-16',
        'StatusNotification',{connectorId:0,status:'Faulted',errorCode:'GroundFailure',
          timestamp:'2020-01-01T00:00:00Z'}]))[0],3);
      assert.equal(await eligible(),true);
      assert.equal((await owner.query('SELECT status FROM evses WHERE id=$1',
        [freshEvse.id])).rows[0].status,'PREPARING');
    }else{
      assert.equal((await exchange(dynamic,[2,'fresh-occupied-201','StatusNotification',
        status(1,'Occupied',stamp(1000))]))[0],3);
      assert.equal((await owner.query('SELECT current_status FROM connectors WHERE id=$1',
        [freshConnector.id])).rows[0].current_status,'UNKNOWN');
    }
    assert.equal((await exchange(dynamic,[2,`fresh-second-available-${version}`,
      'StatusNotification',status(2,'Available',stamp(3000))]))[0],3);
    assert.equal((await owner.query('SELECT status FROM evses WHERE id=$1',
      [freshEvse.id])).rows[0].status,'AVAILABLE');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM connectors
      WHERE evse_id=$1 AND id=$2`,[freshEvse.id,secondConnector.id])).rows[0].n,1);
    // Complete fresh provisioning -> WSS -> status -> QR -> remote command ->
    // physical transaction -> meter -> stop on the isolated simulator only.
    if(version==='1.6J')assert.equal((await exchange(dynamic,[2,'cable-first-16',
      'StatusNotification',status(2,'Preparing',stamp(4000))]))[0],3);
    await config.capability(adminId,registered.id,{capabilityKey:'remoteStart',isSupported:true});
    await config.capability(adminId,registered.id,{capabilityKey:'remoteStop',isSupported:true});
    const issued=await config.issueQr(adminId,{stationId:station,
      evseId:freshEvse.id,connectorId:secondConnector.id});
    const latest=(await owner.query('SELECT last_status_at FROM connectors WHERE id=$1',
      [secondConnector.id])).rows[0].last_status_at as Date;
    await new Promise(resolve=>setTimeout(resolve,
      Math.max(0,latest.getTime()-Date.now()+5)));
    process.env.OCPP_COMMAND_WORKER_ENABLED='true';
    if(version==='2.0.1'){
      const occupiedQr=await config.issueQr(adminId,{stationId:station,
        evseId:freshEvse.id,connectorId:freshConnector.id});
      assert.equal((await app.get(ChargingService).resolveQr(customer,occupiedQr.code)).canStart,false);
    }
    const qr=await app.get(ChargingService).resolveQr(customer,issued.code);
    assert.equal(qr.canStart,true,`${version} QR: ${qr.reasonCode}`);
    const started=await app.get(OcppCustomerStartService).requestStart(customer,{
      connectorId:secondConnector.id,idempotencyKey:`fresh-start-${version.replaceAll('.','')}`});
    assert.deepEqual(await app.get(OcppCustomerStartService).requestStart(customer,{
      connectorId:secondConnector.id,idempotencyKey:`fresh-start-${version.replaceAll('.','')}`}),started);
    await assert.rejects(app.get(OcppCustomerStartService).requestStart(customer,{
      connectorId:secondConnector.id,idempotencyKey:`fresh-duplicate-${version.replaceAll('.','')}`}),
    {code:'EVSE_BUSY'});
    // All three older rows would rank ahead of the immediate start if the
    // worker chose one row per charger before applying the candidate rules.
    const futureBooking=randomUUID();
    await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,charging_device_id,
      evse_id,connector_id,reservation_code,status,starts_at,ends_at,policy_snapshot,reservation_fee,currency)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'PENDING',now()+interval '1 day',
        now()+interval '1 day 30 minutes','{}'::jsonb,0,'INR')`,
    [futureBooking,organization,customer,station,registered.id,freshEvse.id,
      secondConnector.id,`future-rank-${futureBooking.slice(0,24)}`]);
    const olderCommands=Array.from({length:3},()=>randomUUID());
    for(const [index,type] of ['RESERVE','RESERVE','CANCEL_RESERVATION'].entries()){
      const payload={reservationId:futureBooking,action:type==='RESERVE'?'ReserveNow':'CancelReservation',
        ...(index===0?{sendNotBefore:new Date(Date.now()+86_400_000).toISOString()}:{}),
      };
      await owner.query(`INSERT INTO charger_commands(id,organization_id,charging_device_id,
        command_type,protocol_version,command_payload,status,idempotency_key,requested_at,expires_at)
        VALUES($1::uuid,$2,$3,$4,$5,$6,'PENDING',$1::uuid::text,now()-interval '1 minute',$7)`,
      [olderCommands[index],organization,registered.id,type,version,payload,
        new Date(Date.now()+(index===1?-1_000:86_400_000))]);
    }
    const slowPeer=await opened(connect(unaffectedIdentity,'ocpp1.6',unaffected.password));
    assert.equal((await exchange(slowPeer,[2,`parallel-boot-${version}`,'BootNotification',
      {chargePointVendor:'Fixture',chargePointModel:'Parallel'}]))[0],3);
    const slowCall=gateway.sendCommand(unaffected.id,'1.6J','Reset',{type:'Soft'},5_000);
    const unanswered=assert.rejects(slowCall,/unavailable|disconnected/i);
    for(;;){
      const [frame]=await once(slowPeer,'message',{signal:AbortSignal.timeout(5_000)});
      if(JSON.parse(frame.toString())[2]==='Reset')break;
    }
    const outboundStart=once(dynamic,'message',{signal:AbortSignal.timeout(5_000)});
    const drainStart=app.get(OcppCommandOutbox).drainLocalPending(1);
    const dispatchStart=drainStart.then(count=>assert.equal(count,1));
    const startCall=JSON.parse((await outboundStart)[0].toString()) as
      [number,string,string,Record<string,unknown>];
    assert.equal(startCall[2],version==='1.6J'?'RemoteStartTransaction':'RequestStartTransaction');
    dynamic.send(JSON.stringify([3,startCall[1],{status:'Accepted'}]));
    await dispatchStart;
    slowPeer.terminate();
    await unanswered;
    assert.deepEqual((await owner.query(`SELECT DISTINCT status FROM charger_commands
      WHERE id=ANY($1::uuid[])`,[olderCommands])).rows,[{status:'PENDING'}]);
    await owner.query("UPDATE charger_commands SET status='REJECTED' WHERE id=ANY($1::uuid[])",
      [olderCommands.slice(1)]);
    const pending=app.get(OcppPendingStartService);
    const cancellation=await pending.cancelCustomer(customer,started.sessionId);
    assert.equal(cancellation.status,'CANCELLATION_PENDING');
    assert.equal((await pending.cancelCustomer(customer,started.sessionId)).status,
      'CANCELLATION_PENDING');
    const pendingView=await app.get(ChargingService).get(customer,started.sessionId);
    assert.equal(pendingView.cancellationStatus,'PENDING');
    assert.ok(pendingView.pendingStartDeadline instanceof Date);
    assert.equal(await pending.recoverTimedOut(),0);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [started.sessionId])).rows[0].status,'START_REQUESTED');
    const transactionId=`fresh-${version}-${fixture}`;
    let protocolTransactionId:string;
    if(version==='1.6J'){
      const physical=await exchange(dynamic,[2,'fresh-physical-start-16','StartTransaction',{
        connectorId:2,idTag:startCall[3].idTag,meterStart:0,
        timestamp:new Date().toISOString()}]);
      assert.equal(physical[0],3);
      protocolTransactionId=String((physical[2] as {transactionId:number}).transactionId);
      assert.equal((await exchange(dynamic,[2,'fresh-meter-16','MeterValues',{
        connectorId:2,transactionId:Number(protocolTransactionId),meterValue:[{
          timestamp:new Date().toISOString(),sampledValue:[{value:'1000',unit:'Wh'}],
        }],
      }]))[0],3);
    }else{
      // A charger clock behind the server stamps its start before our dispatch time.
      await owner.query(`UPDATE charger_commands SET sent_at=clock_timestamp()+interval '2 minutes'
        WHERE charging_session_id=$1 AND command_type='REMOTE_START'`,[started.sessionId]);
      const physical=await exchange(dynamic,[2,'fresh-physical-start-201','TransactionEvent',{
        eventType:'Started',timestamp:new Date().toISOString(),triggerReason:'RemoteStart',offline:true,
        seqNo:0,transactionInfo:{transactionId,remoteStartId:startCall[3].remoteStartId},
        evse:{id:1,connectorId:2},idToken:startCall[3].idToken,
        meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:0,
          context:'Transaction.Begin'}]}],
      }]);
      assert.equal(physical[0],3);
      assert.deepEqual(physical[2],{idTokenInfo:{status:'Accepted'}});
      protocolTransactionId=transactionId;
      assert.equal((await exchange(dynamic,[2,'fresh-meter-201','TransactionEvent',{
        eventType:'Updated',timestamp:new Date().toISOString(),
        triggerReason:'MeterValuePeriodic',seqNo:1,
        transactionInfo:{transactionId},evse:{id:1,connectorId:2},
        meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:1000}]}],
      }]))[0],3);
    }
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [started.sessionId])).rows[0].status,'CHARGING');
    await assert.rejects(pending.cancelCustomer(customer,started.sessionId),
      {code:'CANCEL_NOT_PENDING'});
    assert.equal((await owner.query('SELECT status FROM evses WHERE id=$1',
      [freshEvse.id])).rows[0].status,'CHARGING');
    assert.ok((await owner.query(`SELECT count(*)::int AS n FROM meter_values
      WHERE charging_session_id=$1`,[started.sessionId])).rows[0].n>=1);
    const ping=randomBytes(8);
    const pong=once(dynamic,'pong',{signal:AbortSignal.timeout(5_000)});
    dynamic.ping(ping);
    assert.deepEqual((await pong)[0],ping);
    const transactions=app.get(OcppTransactionRepository);
    const recordMeter=transactions.recordMeterEvidence.bind(transactions);
    const oldMeterId=`replaced-meter-${version}`;
    const heldMeter=Promise.withResolvers<void>();
    const resumeMeter=Promise.withResolvers<void>();
    const staleResult=Promise.withResolvers<unknown>();
    transactions.recordMeterEvidence=async (...args)=>{
      if(args[1]!==oldMeterId)return recordMeter(...args);
      heldMeter.resolve();
      await resumeMeter.promise;
      try{await recordMeter(...args);staleResult.resolve(undefined);}
      catch(error){staleResult.resolve(error);throw error;}
    };
    const meterAction=version==='1.6J'?'MeterValues':'TransactionEvent';
    const meterPayload=version==='1.6J'?{
      connectorId:2,transactionId:Number(protocolTransactionId),meterValue:[{
        timestamp:new Date().toISOString(),sampledValue:[{value:'1100',unit:'Wh'}],
      }],
    }:{
      eventType:'Updated',timestamp:new Date().toISOString(),triggerReason:'MeterValuePeriodic',
      seqNo:2,transactionInfo:{transactionId},evse:{id:1,connectorId:2},
      meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:1100}]}],
    };
    try{
      const displaced=once(dynamic,'close',{signal:AbortSignal.timeout(5_000)});
      dynamic.send(JSON.stringify([2,oldMeterId,meterAction,meterPayload]));
      await Promise.race([heldMeter.promise,once(AbortSignal.timeout(5_000),'abort').then(()=>{
        throw new Error('Old meter did not reach the persistence boundary');
      })]);
      dynamic=await opened(connect(identity,protocol,registered.password));
      await displaced;
      resumeMeter.resolve();
      assert.ok(await staleResult.promise instanceof StaleOcppConnectionError);
      assert.equal((await exchange(dynamic,[2,`successor-meter-${version}`,meterAction,meterPayload]))[0],3);
      assert.equal((await owner.query(`SELECT last_heartbeat_at>=last_connected_at AS recent
        FROM charging_devices WHERE id=$1`,[registered.id])).rows[0].recent,true);
      const audit=(await owner.query(`SELECT message_id FROM charger_events
        WHERE charging_device_id=$1 AND message_id=ANY($2::text[])`,
      [registered.id,[oldMeterId,`successor-meter-${version}`]])).rows;
      assert.deepEqual(audit,[{message_id:`successor-meter-${version}`}]);
    }finally{
      resumeMeter.resolve();
      transactions.recordMeterEvidence=recordMeter;
    }
    // The same authenticated socket must not admit a different, unsent
    // session merely because EVSE A has a physical transaction to recover.
    const recoveryEvse=randomUUID(),recoveryConnector=randomUUID();
    const recoveryTokenId=randomUUID(),recoveryAuth=randomUUID();
    const recoverySession=randomUUID(),recoveryCommand=randomUUID();
    const recoveryToken=`R${fixture}${version==='1.6J'?'a':'b'}`;
    const recoveryPort=version==='1.6J'?3:1;
    await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,
      evse_uid,evse_numeric_id,status) VALUES($1,$2,$3,$4,$5,2,'UNKNOWN')`,
    [recoveryEvse,organization,station,registered.id,`recovery-${version}-${fixture}`]);
    await owner.query(`INSERT INTO connectors(id,organization_id,station_id,
      charging_device_id,evse_id,connector_number,connector_standard,power_type,current_status)
      VALUES($1,$2,$3,$4,$5,$6,'IEC_62196_T2','AC_3_PHASE','UNKNOWN')`,
    [recoveryConnector,organization,station,registered.id,recoveryEvse,recoveryPort]);
    await owner.query(`INSERT INTO charging_tokens(id,user_id,token_uid_hash,token_type,status)
      VALUES($1,$2,$3,'APP','ACTIVE')`,
    [recoveryTokenId,customer,createHash('sha256').update(recoveryToken).digest('hex')]);
    await owner.query(`INSERT INTO charging_authorizations(id,user_id,charging_token_id,
      organization_id,station_id,charging_device_id,evse_id,connector_id,
      authorization_method,status,authorized_at,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'APP','AUTHORIZED',now()-interval '1 minute',
        now()+interval '1 hour')`,
    [recoveryAuth,customer,recoveryTokenId,organization,station,registered.id,
      recoveryEvse,recoveryConnector]);
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,charging_token_id,authorization_id,
      status,start_source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'START_REQUESTED','APP')`,
    [recoverySession,organization,customer,station,registered.id,recoveryEvse,
      recoveryConnector,recoveryTokenId,recoveryAuth]);
    await owner.query(`INSERT INTO charger_commands(id,organization_id,charging_device_id,
      charging_session_id,command_type,protocol_version,command_payload,status,
      idempotency_key,requested_at) VALUES($1,$2,$3,$4,'REMOTE_START',$5,$6::jsonb,
        'PENDING',$7,now())`,
    [recoveryCommand,organization,registered.id,recoverySession,version,
      JSON.stringify(version==='1.6J'?{}:{remoteStartId:777}),
      `recovery-${version}-${fixture}`]);
    // A third EVSE receives an actual authenticated remote-start dispatch
    // before suspension, but its physical Started event is delayed.
    const delayedEvse=randomUUID(),delayedConnector=randomUUID();
    const delayedPort=version==='1.6J'?4:1;
    await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,
      evse_uid,evse_numeric_id,status) VALUES($1,$2,$3,$4,$5,3,'UNKNOWN')`,
    [delayedEvse,organization,station,registered.id,`delayed-${version}-${fixture}`]);
    await owner.query(`INSERT INTO connectors(id,organization_id,station_id,
      charging_device_id,evse_id,connector_number,connector_standard,power_type,current_status)
      VALUES($1,$2,$3,$4,$5,$6,'IEC_62196_T2','AC_3_PHASE','UNKNOWN')`,
    [delayedConnector,organization,station,registered.id,delayedEvse,delayedPort]);
    assert.equal((await exchange(dynamic,[2,`delayed-available-${version}`,
      'StatusNotification',version==='1.6J'?{
        connectorId:delayedPort,status:'Available',errorCode:'NoError',
        timestamp:new Date().toISOString(),
      }:{evseId:3,connectorId:1,connectorStatus:'Available',
        timestamp:new Date().toISOString()}]))[0],3);
    const delayed=await app.get(OcppCustomerStartService).requestStart(customer,{
      connectorId:delayedConnector,
      idempotencyKey:`delayed-${version==='1.6J'?'16':'201'}-${fixture}`});
    const delayedOutbound=once(dynamic,'message');
    const delayedDispatch=app.get(OcppCommandOutbox).dispatch(delayed.commandId);
    const delayedCall=JSON.parse((await delayedOutbound)[0].toString()) as
      [number,string,string,Record<string,unknown>];
    dynamic.send(JSON.stringify([3,delayedCall[1],{status:'Accepted'}]));
    await delayedDispatch;
    assert.deepEqual((await owner.query(`SELECT status,sent_at IS NOT NULL AS sent
      FROM charger_commands WHERE id=$1`,[delayed.commandId])).rows[0],
    {status:'ACKNOWLEDGED',sent:true});
    const dispatchReady=()=>app.get(OcppDeviceRepository).commandTargetHardwareReady(
      registered.id,version,version==='1.6J'?'RemoteStartTransaction':
        'RequestStartTransaction',delayed.commandId);
    await owner.query(`UPDATE charger_commands SET status='SENDING',sent_at=NULL,
      expires_at=now()+interval '30 seconds' WHERE id=$1`,[delayed.commandId]);
    assert.equal(await dispatchReady(),true);
    await owner.query(`UPDATE charger_commands SET expires_at=now()-interval '5 minutes'
      WHERE id=$1`,[delayed.commandId]);
    assert.equal(await dispatchReady(),false);
    await owner.query(`UPDATE charger_commands SET expires_at=now()+interval '30 seconds'
      WHERE id=$1`,[delayed.commandId]);
    const delayedAuth=(await owner.query(`SELECT authorization_id,charging_token_id
      FROM charging_sessions WHERE id=$1`,[delayed.sessionId])).rows[0];
    await owner.query(`UPDATE charging_authorizations SET expires_at=now()-interval '5 minutes'
      WHERE id=$1`,[delayedAuth.authorization_id]);
    assert.equal(await dispatchReady(),false);
    await owner.query(`UPDATE charging_authorizations SET expires_at=now()+interval '1 hour',
      status='REVOKED' WHERE id=$1`,[delayedAuth.authorization_id]);
    assert.equal(await dispatchReady(),false);
    await owner.query(`UPDATE charging_authorizations SET status='AUTHORIZED'
      WHERE id=$1`,[delayedAuth.authorization_id]);
    await owner.query(`UPDATE charging_tokens SET valid_until=now()-interval '5 minutes'
      WHERE id=$1`,[delayedAuth.charging_token_id]);
    assert.equal(await dispatchReady(),false);
    await owner.query(`UPDATE charging_tokens SET valid_until=now()+interval '1 hour',
      status='REVOKED' WHERE id=$1`,[delayedAuth.charging_token_id]);
    assert.equal(await dispatchReady(),false);
    await owner.query(`UPDATE charging_tokens SET status='ACTIVE'
      WHERE id=$1`,[delayedAuth.charging_token_id]);
    assert.equal(await dispatchReady(),true);
    await owner.query(`UPDATE charger_commands SET status='ACKNOWLEDGED',sent_at=now()
      WHERE id=$1`,[delayed.commandId]);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [delayed.sessionId])).rows[0].status,'START_REQUESTED');
    await app.get(AdminActionsService).organizationStatus(adminId,organization,'SUSPENDED');
    await owner.query(`UPDATE charger_commands SET status='SENDING',sent_at=NULL,
      expires_at=now()+interval '30 seconds' WHERE id=$1`,[recoveryCommand]);
    const recoveryAuthorize=async (suffix:string) => exchange(dynamic,
      [2,`recovery-authorize-${version}-${suffix}`,'Authorize',
        version==='1.6J'?{idTag:recoveryToken}:
          {idToken:{idToken:recoveryToken,type:'Central'}}]);
    const recoveryStart=async (suffix:string) => exchange(dynamic,
      version==='1.6J'?[2,`recovery-start-${version}-${suffix}`,'StartTransaction',{
        connectorId:recoveryPort,idTag:recoveryToken,meterStart:0,
        timestamp:new Date().toISOString()}]:
        [2,`recovery-start-${version}-${suffix}`,'TransactionEvent',{
          eventType:'Started',timestamp:new Date().toISOString(),
          triggerReason:'RemoteStart',seqNo:0,
          transactionInfo:{transactionId:`r-${suffix}-${fixture}`},
          evse:{id:2,connectorId:1},idToken:{idToken:recoveryToken,type:'Central'},
          meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{
            value:0,context:'Transaction.Begin'}]}],
        }]);
    const pendingAuth=await recoveryAuthorize('pending');
    assert.equal((pendingAuth[2] as {idTagInfo?:{status:string};
      idTokenInfo?:{status:string}}).idTagInfo?.status ??
      (pendingAuth[2] as {idTokenInfo:{status:string}}).idTokenInfo.status,'Invalid');
    assertRefusedStart(await recoveryStart('pending'));
    await owner.query(`UPDATE charger_commands SET status='PENDING' WHERE id=$1`,
      [recoveryCommand]);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [recoverySession])).rows[0].status,'START_REQUESTED');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM meter_values
      WHERE charging_session_id=$1`,[recoverySession])).rows[0].n,0);
    assert.ok((await owner.query(`SELECT count(*)::int AS n FROM charger_events
      WHERE charging_device_id=$1 AND action=$2 AND message_id=$3 AND processing_status='REJECTED'`,
    [registered.id,version==='1.6J'?'StartTransaction':'TransactionEvent',
      `recovery-start-${version}-pending`])).rows[0].n>=1);
    await assert.rejects(app.get(ChargingService).resolveQr(customer,issued.code),
      {code:'QR_CODE_NOT_FOUND'});
    await assert.rejects(app.get(OcppCustomerStartService).requestStart(customer,{
      connectorId:freshConnector.id,idempotencyKey:`suspended-${version.replaceAll('.','')}`}));
    const bookingStart=new Date(Date.now()+60*60_000);
    bookingStart.setUTCMinutes(0,0,0);
    await assert.rejects(app.get(ReservationsService).create(customer,{
      evseId:freshEvse.id,startsAt:bookingStart.toISOString(),
      endsAt:new Date(bookingStart.getTime()+30*60_000).toISOString(),
      idempotencyKey:`suspended-book-${version.replaceAll('.','')}`}));
    if(version==='1.6J'){
      const other=await opened(connect(unaffectedIdentity,'ocpp1.6',unaffected.password));
      assert.equal((await exchange(other,[2,'other-boot','BootNotification',
        {chargePointVendor:'Fixture',chargePointModel:'Independent'}]))[0],3);
      assert.equal((await exchange(other,[2,'other-heart','Heartbeat',{}]))[0],3);
      assert.equal((await exchange(other,[2,'other-status','StatusNotification',
        {connectorId:1,status:'Available',errorCode:'NoError',
          timestamp:new Date().toISOString()}]))[0],3);
      assert.equal((await app.get(ChargingService).resolveQr(customer,unaffectedQr.code)).canStart,true);
      const otherClosed=once(other,'close');
      other.close();
      await otherClosed;
    }
    const closed=once(dynamic,'close');
    dynamic.close();
    await closed;
    dynamic=await opened(connect(identity,protocol,registered.password));
    assert.equal((await exchange(dynamic,[2,`recovery-boot-${version}`,'BootNotification',
      version==='1.6J'?{chargePointVendor:'Fixture',chargePointModel:'Dynamic'}:
        {chargingStation:{vendorName:'Fixture',model:'Dynamic'},reason:'PowerUp'}]))[0],3);
    assert.equal((await exchange(dynamic,[2,`recovery-heart-${version}`,'Heartbeat',{}]))[0],3);
    assert.equal((await recoveryAuthorize('reconnect'))[0],3);
    assertRefusedStart(await recoveryStart('reconnect'));
    await owner.query(`UPDATE charger_commands SET status='REJECTED',sent_at=now(),
      error_code='CHARGER_REJECTED' WHERE id=$1`,[recoveryCommand]);
    const rejectedAuth=await recoveryAuthorize('rejected');
    assert.equal((rejectedAuth[2] as {idTagInfo?:{status:string};
      idTokenInfo?:{status:string}}).idTagInfo?.status ??
      (rejectedAuth[2] as {idTokenInfo:{status:string}}).idTokenInfo.status,'Invalid');
    assertRefusedStart(await recoveryStart('rejected'));
    await owner.query(`UPDATE charger_commands SET status='UNKNOWN',
      error_code='EXPIRED_BEFORE_SEND' WHERE id=$1`,[recoveryCommand]);
    assertRefusedStart(await recoveryStart('proven-unsent'));
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [recoverySession])).rows[0].status,'START_REQUESTED');
    const delayedToken=version==='1.6J'
      ? delayedCall[3].idTag as string
      : (delayedCall[3].idToken as {idToken:string}).idToken;
    const acceptedAuth=await exchange(dynamic,[2,`delayed-authorize-${version}`,
      'Authorize',version==='1.6J'?{idTag:delayedToken}:
        {idToken:{idToken:delayedToken,type:'Central'}}]);
    assert.equal((acceptedAuth[2] as {idTagInfo?:{status:string};
      idTokenInfo?:{status:string}}).idTagInfo?.status ??
      (acceptedAuth[2] as {idTokenInfo:{status:string}}).idTokenInfo.status,'Accepted');
    const recoveredStart=version==='1.6J'
      ? await exchange(dynamic,[2,`delayed-start-${version}`,'StartTransaction',{
        connectorId:delayedPort,idTag:delayedToken,meterStart:0,
        timestamp:new Date().toISOString()}])
      : await exchange(dynamic,[2,`delayed-start-${version}`,'TransactionEvent',{
        eventType:'Started',timestamp:new Date().toISOString(),
        triggerReason:'RemoteStart',seqNo:0,
        transactionInfo:{transactionId:`d-${fixture}`,
          remoteStartId:delayedCall[3].remoteStartId},
        evse:{id:3,connectorId:1},idToken:delayedCall[3].idToken,
        meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{
          value:0,context:'Transaction.Begin'}]}],
      }]);
    assert.equal(recoveredStart[0],3);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [delayed.sessionId])).rows[0].status,'CHARGING');
    const uncertainStop=await app.get(OcppCustomerStopService).requestStop(customer,
      delayed.sessionId,`lost-stop-reply-${fixture}`);
    const uncertainStopFrame=once(dynamic,'message');
    const uncertainDispatch=app.get(OcppCommandOutbox).dispatch(uncertainStop.commandId);
    const sentStop=JSON.parse((await uncertainStopFrame)[0].toString());
    assert.equal(sentStop[2],version==='1.6J'?'RemoteStopTransaction':'RequestStopTransaction');
    const lostStopSocket=once(dynamic,'close');
    dynamic.terminate();
    await lostStopSocket;
    await uncertainDispatch;
    const uncertainResult=(await owner.query(
      'SELECT status,error_code,sent_at FROM charger_commands WHERE id=$1',
      [uncertainStop.commandId])).rows[0];
    assert.equal(uncertainResult.status,'UNKNOWN');
    assert.equal(uncertainResult.error_code,'COMMAND_OUTCOME_UNKNOWN');
    assert.ok(uncertainResult.sent_at instanceof Date);
    await app.get(ChargingReconciliationService).reconcileRejected();
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [delayed.sessionId])).rows[0].status,'STOP_REQUESTED');
    dynamic=await opened(connect(identity,protocol,registered.password));
    assert.equal((await exchange(dynamic,[2,`resume-after-lost-stop-${version}`,'Heartbeat',{}]))[0],3);
    assert.equal(configQueriesSeen.get(dynamic)??0,0);
    const recoveryProtocolTransaction=version==='1.6J'
      ? (recoveredStart[2] as {transactionId:number}).transactionId:undefined;
    const recoveredEnd=version==='1.6J'
      ? await exchange(dynamic,[2,`delayed-end-${version}`,'StopTransaction',{
        transactionId:recoveryProtocolTransaction,meterStop:500,
        timestamp:new Date().toISOString()}])
      : await exchange(dynamic,[2,`delayed-end-${version}`,'TransactionEvent',{
        eventType:'Ended',timestamp:new Date().toISOString(),triggerReason:'EVDeparted',
        seqNo:1,transactionInfo:{transactionId:`d-${fixture}`},
        evse:{id:3,connectorId:1},meterValue:[{timestamp:new Date().toISOString(),
          sampledValue:[{value:500,context:'Transaction.End'}]}],
      }]);
    assert.equal(recoveredEnd[0],3);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [delayed.sessionId])).rows[0].status,'COMPLETED');
    assert.ok((await owner.query(`SELECT count(*)::int AS n FROM meter_values
      WHERE charging_session_id=$1`,[delayed.sessionId])).rows[0].n>=1);
    console.log(`PASS ${version} suspended recovery: unsent denied, dispatched physical evidence completed`);
    await owner.query("UPDATE charging_sessions SET status='FAILED' WHERE id=$1",
      [recoverySession]);
    const holdSocket=async()=>{
      const outbound=once(dynamic,'message');
      const result=app.get(OcppGatewayService).sendCommand(registered.id,version,
        'CancelReservation',{reservationId:901},5_000);
      const call=JSON.parse((await outbound)[0].toString());
      assert.equal(call[2],'CancelReservation');
      return async()=>{
        dynamic.send(JSON.stringify([3,call[1],{status:'Accepted'}]));
        await result;
      };
    };
    const releaseExpiry=await holdSocket();
    const expiringStop=await app.get(OcppCustomerStopService).requestStop(customer,
      started.sessionId,`stop-expires-${fixture}`);
    await owner.query("UPDATE charger_commands SET expires_at=now()+interval '700 ms' WHERE id=$1",
      [expiringStop.commandId]);
    await app.get(OcppCommandOutbox).dispatch(expiringStop.commandId);
    await releaseExpiry();
    assert.deepEqual((await owner.query('SELECT status,error_code,sent_at FROM charger_commands WHERE id=$1',
      [expiringStop.commandId])).rows[0],
    {status:'UNKNOWN',error_code:'EXPIRED_BEFORE_SEND',sent_at:null});
    await app.get(ChargingReconciliationService).reconcileRejected();
    const releaseChanged=await holdSocket();
    const changedStop=await app.get(OcppCustomerStopService).requestStop(customer,
      started.sessionId,`stop-changed-${fixture}`);
    const changedDispatch=app.get(OcppCommandOutbox).dispatch(changedStop.commandId);
    for(let attempt=0;attempt<100;attempt++){
      const state=(await owner.query('SELECT status FROM charger_commands WHERE id=$1',
        [changedStop.commandId])).rows[0].status;
      if(state==='SENDING')break;
      if(attempt===99)throw new Error('RemoteStop did not reach the queued send boundary');
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    await owner.query("UPDATE charging_sessions SET status='CHARGING' WHERE id=$1",
      [started.sessionId]);
    await releaseChanged();
    await changedDispatch;
    assert.deepEqual((await owner.query('SELECT status,error_code,sent_at FROM charger_commands WHERE id=$1',
      [changedStop.commandId])).rows[0],
    {status:'REJECTED',error_code:'COMMAND_PRECONDITION_CHANGED',sent_at:null});
    const stopped=await app.get(OcppCustomerStopService).requestStop(customer,
      started.sessionId,`fresh-stop-${version.replaceAll('.','')}`);
    const outboundStop=once(dynamic,'message');
    const dispatchStop=app.get(OcppCommandOutbox).drainLocalPending(1).then(count=>assert.equal(count,1));
    const stopCall=JSON.parse((await outboundStop)[0].toString()) as [number,string,string,unknown];
    assert.equal(stopCall[2],version==='1.6J'?'RemoteStopTransaction':'RequestStopTransaction');
    dynamic.send(JSON.stringify([3,stopCall[1],{status:'Accepted'}]));
    await dispatchStop;
    assert.equal((await owner.query('SELECT status FROM charger_commands WHERE id=$1',
      [stopped.commandId])).rows[0].status,'ACKNOWLEDGED');
    assert.equal((await owner.query('SELECT status FROM charger_commands WHERE id=$1',
      [olderCommands[0]])).rows[0].status,'PENDING');
    await owner.query("UPDATE charger_commands SET status='REJECTED' WHERE id=$1",[olderCommands[0]]);
    await owner.query("UPDATE reservations SET status='EXPIRED' WHERE id=$1",[futureBooking]);
    const ended=version==='1.6J'
      ? await exchange(dynamic,[2,'fresh-physical-stop-16','StopTransaction',{
        transactionId:Number(protocolTransactionId),meterStop:1500,
        timestamp:new Date().toISOString(),reason:'Remote'}])
      : await exchange(dynamic,[2,'fresh-physical-stop-201','TransactionEvent',{
        eventType:'Ended',timestamp:new Date().toISOString(),triggerReason:'RemoteStop',
        seqNo:3,transactionInfo:{transactionId,stoppedReason:'Remote'},
        evse:{id:1,connectorId:2},meterValue:[{timestamp:new Date().toISOString(),
          sampledValue:[{value:1500,context:'Transaction.End'}]}],
      }]);
    assert.equal(ended[0],3);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [started.sessionId])).rows[0].status,'COMPLETED');
    await app.get(AdminActionsService).organizationStatus(adminId,organization,'ACTIVE');
    if(version==='1.6J'){
      const beforeLate=(await owner.query(`SELECT count(*)::int AS n FROM meter_values
        WHERE charging_session_id=$1`,[started.sessionId])).rows[0].n;
      assert.equal((await exchange(dynamic,[2,'fresh-poststop-meter-16','MeterValues',{
        connectorId:2,transactionId:Number(protocolTransactionId),
        meterValue:[{timestamp:new Date().toISOString(),
          sampledValue:[{value:'1600',unit:'Wh'}]}],
      }]))[0],3);
      const late=(await owner.query(`SELECT processing_status,
        payload->>'classification' AS classification FROM charger_events
        WHERE charging_device_id=$1 AND message_id='fresh-poststop-meter-16'`,
      [registered.id])).rows[0];
      assert.deepEqual(late,{processing_status:'PROCESSED',
        classification:'POST_STOP_TELEMETRY'});
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM meter_values
        WHERE charging_session_id=$1`,[started.sessionId])).rows[0].n,beforeLate);
      assert.equal((await owner.query('SELECT energy_kwh::text AS energy FROM charging_sessions WHERE id=$1',
        [started.sessionId])).rows[0].energy,'1.500000');
      await assertMeterRefused16(dynamic,registered.id,[2,'fresh-unmatched-meter-16','MeterValues',{
        connectorId:2,transactionId:999999,
        meterValue:[{timestamp:new Date().toISOString(),
          sampledValue:[{value:'1600',unit:'Wh'}]}],
      }],'TRANSACTION_EVIDENCE_UNMATCHED');
    }
    assert.equal((await owner.query('SELECT status FROM evses WHERE id=$1',
      [freshEvse.id])).rows[0].status,'FINISHING');
    const finishedAt=stamp(6000);
    if(version==='1.6J'){
      assert.equal((await exchange(dynamic,[2,'fresh-finishing-16',
        'StatusNotification',status(2,'Finishing',finishedAt)]))[0],3);
      assert.equal((await owner.query('SELECT status FROM evses WHERE id=$1',
        [freshEvse.id])).rows[0].status,'FINISHING');
    }
    assert.equal((await exchange(dynamic,[2,`fresh-poststop-${version}`,
      'StatusNotification',status(2,'Available',finishedAt)]))[0],3);
    assert.equal((await owner.query('SELECT status FROM evses WHERE id=$1',
      [freshEvse.id])).rows[0].status,'AVAILABLE');
    // Suspend final hardware eligibility after the outbox claim but before
    // gateway.sendCommand. A router write would be a real unsafe dispatch.
    const dispatchStatus=(await owner.query('SELECT last_status_at FROM connectors WHERE id=$1',
      [secondConnector.id])).rows[0].last_status_at as Date;
    await new Promise(resolve=>setTimeout(resolve,
      Math.max(0,dispatchStatus.getTime()-Date.now()+5)));
    const timedStart=await app.get(OcppCustomerStartService).requestStart(customer,{
      connectorId:secondConnector.id,
      idempotencyKey:`timeout-${version.replaceAll('.','')}-${fixture}`});
    const timedCall=once(dynamic,'message');
    const timedDispatch=app.get(OcppCommandOutbox).dispatch(timedStart.commandId);
    const timedFrame=JSON.parse((await timedCall)[0].toString()) as unknown[];
    assert.equal(timedFrame[2],version==='1.6J'?
      'RemoteStartTransaction':'RequestStartTransaction');
    dynamic.send(JSON.stringify([3,timedFrame[1],{status:'Accepted'}]));
    await timedDispatch;
    // Shorten only this disposable command's snapshotted charger timeout.
    // Preserve its real dispatch and connection timing, then wait for expiry.
    await owner.query(`UPDATE charger_commands SET command_payload=jsonb_set(
      command_payload,'{connectionTimeoutSeconds}','1'::jsonb)
      WHERE id=$1`,[timedStart.commandId]);
    await owner.query(`UPDATE charging_devices SET vendor_configuration=jsonb_set(
      vendor_configuration,'{ocppConnectionTimeout,seconds}','1'::jsonb)
      WHERE id=$1`,[registered.id]);
    const timedAcknowledgedAt=(await owner.query(`SELECT acknowledged_at
      FROM charger_commands WHERE id=$1`,
    [timedStart.commandId])).rows[0].acknowledged_at as Date;
    await new Promise(resolve=>setTimeout(resolve,
      Math.max(0,timedAcknowledgedAt.getTime()+1_000-Date.now()+100)));
    await owner.query(`INSERT INTO outbox_events(id,aggregate_type,aggregate_id,
      event_type,payload,occurred_at) VALUES($1,'CHARGING_SESSION',$2,
      'CHARGING_RECONCILIATION_REQUIRED','{}',$3)`,
    [randomUUID(),timedStart.sessionId,new Date()]);
    assert.equal((await exchange(dynamic,[2,`timeout-available-${version}`,
      'StatusNotification',status(2,'Available',new Date().toISOString())]))[0],3);
    assert.equal(await app.get(OcppPendingStartService).recoverTimedOut(),1);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [timedStart.sessionId])).rows[0].status,'FAILED');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charging_session_events
      WHERE charging_session_id=$1 AND event_type='TRANSACTION_STARTED'`,
      [timedStart.sessionId])).rows[0].n,0);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_RESOLVED'`,
      [timedStart.sessionId])).rows[0].n,1);

    const failedObservedAt=await fixtureRecoveryObservation();
    await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal((await exchange(dynamic,[2,`failed-reconcile-available-${version}`,
      'StatusNotification',status(2,'Available',new Date().toISOString())]))[0],3);
    await owner.query(`INSERT INTO charger_events(id,organization_id,charging_device_id,
      protocol_version,action,message_id,direction,payload,received_at,processing_status,error)
      VALUES($1,$2,$3,$4,'LateStartIncident',$5,'IN',jsonb_build_object(
        'sessionId',$6::uuid,'connectorId',$7::uuid,'evseId',$8::uuid),$9,'PENDING',
        'LATE_PHYSICAL_START_UNRESOLVED')`,
      [randomUUID(),organization,registered.id,version,
        `failed-late-${version}`,timedStart.sessionId,secondConnector.id,
        freshEvse.id,await fixtureReceiptTime()]);
    await owner.query(`INSERT INTO outbox_events(id,aggregate_type,aggregate_id,event_type,
      payload,occurred_at) VALUES($1,'CHARGING_SESSION',$2,
      'CHARGING_RECONCILIATION_REQUIRED','{}',$3)`,
    [randomUUID(),timedStart.sessionId,await fixtureReceiptTime()]);
    await assert.rejects(pending.operatorResolve(adminId,timedStart.sessionId,
      'fixture-failed-late-start-no-transaction',failedObservedAt),
      {code:'RECOVERY_NOT_VERIFIED'});
    await refreshAvailable(`failed-reconcile-fresh-available-${version}`);
    assert.equal((await pending.operatorResolve(adminId,timedStart.sessionId,
      'fixture-failed-late-start-no-transaction-fresh',failedObservedAt)).status,'FAILED');
    assert.equal((await owner.query(`SELECT processing_status FROM charger_events
      WHERE message_id=$1`,[`failed-late-${version}`])).rows[0].processing_status,'PROCESSED');
    const operatorStart=await app.get(OcppCustomerStartService).requestStart(customer,{
      connectorId:secondConnector.id,
      idempotencyKey:`operator-${version.replaceAll('.','')}-${fixture}`});
    const operatorCall=once(dynamic,'message');
    const operatorDispatch=app.get(OcppCommandOutbox).dispatch(operatorStart.commandId);
    const operatorFrame=JSON.parse((await operatorCall)[0].toString()) as unknown[];
    dynamic.send(JSON.stringify([3,operatorFrame[1],{status:'Accepted'}]));
    await operatorDispatch;
    const observedAt=await fixtureRecoveryObservation();
    await assert.rejects(app.get(OcppPendingStartService).operatorResolve(
      adminId,operatorStart.sessionId,'fixture-charger-screen-no-transaction',
      observedAt),{code:'RECOVERY_NOT_VERIFIED'});
    assert.equal((await exchange(dynamic,[2,`operator-available-${version}`,
      'StatusNotification',status(2,'Available',new Date().toISOString())]))[0],3);
    assert.equal((await app.get(OcppPendingStartService).operatorResolve(
      adminId,operatorStart.sessionId,'fixture-charger-screen-no-transaction',
      observedAt)).status,'CANCELLED');
    const lateCommand=operatorFrame[3] as Record<string,unknown>;
    const lateTransactionId=`late-${version}-${fixture}`;
    const latePayload=version==='1.6J'?{
      connectorId:2,idTag:lateCommand.idTag,meterStart:0,
      timestamp:new Date().toISOString()}: {
      eventType:'Started',timestamp:new Date().toISOString(),
      triggerReason:'RemoteStart',seqNo:0,
      transactionInfo:{transactionId:lateTransactionId,
        remoteStartId:lateCommand.remoteStartId},
      evse:{id:1,connectorId:2},idToken:lateCommand.idToken,
      meterValue:[{timestamp:new Date().toISOString(),
        sampledValue:[{value:0,context:'Transaction.Begin'}]}],
    };
    const contender=await app.get(OcppCustomerStartService).requestStart(customer,{
      connectorId:secondConnector.id,
      idempotencyKey:`late-contender-${version.replaceAll('.','')}-${fixture}`});
    assertRefusedStart(await exchange(dynamic,[2,`late-conflict-${version}`,
      version==='1.6J'?'StartTransaction':'TransactionEvent',latePayload]));
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_events
      WHERE charging_device_id=$1 AND action='LateStartIncident'
        AND processing_status='PENDING'`,[registered.id])).rows[0].n,1);
    const incidentPayload=(await owner.query(`SELECT payload FROM charger_events
      WHERE charging_device_id=$1 AND action='LateStartIncident'
        AND processing_status='PENDING' ORDER BY received_at DESC LIMIT 1`,
    [registered.id])).rows[0].payload;
    const rawToken=version==='1.6J'?lateCommand.idTag:
      (lateCommand.idToken as {idToken:string}).idToken;
    assert.equal(JSON.stringify(incidentPayload).includes(String(rawToken)),false);
    assert.equal((await pending.cancelCustomer(customer,contender.sessionId)).status,
      'CANCELLED');
    assert.equal((await app.get(ChargingService).resolveQr(customer,issued.code)).canStart,
      false);
    const incidentObservedAt=await fixtureRecoveryObservation();
    await refreshAvailable(`late-incident-available-${version}`);
    assert.equal((await pending.operatorResolve(adminId,operatorStart.sessionId,
      'fixture-late-incident-no-transaction',incidentObservedAt)).status,'CANCELLED');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_events
      WHERE charging_device_id=$1 AND action='LateStartIncident'
        AND processing_status='PENDING'`,[registered.id])).rows[0].n,0);
    // A newer unresolved incident cannot be cleared by the Available frame
    // that preceded it; only a fresh server-received frame may resolve it.
    const historicalIncidentObservedAt=await fixtureRecoveryObservation();
    await owner.query(`INSERT INTO charger_events(id,organization_id,charging_device_id,
      protocol_version,action,message_id,direction,payload,received_at,processing_status,error)
      VALUES($1,$2,$3,$4,'LateStartIncident',$5,'IN',jsonb_build_object(
        'sessionId',$6::uuid,'connectorId',$7::uuid,'evseId',$8::uuid),$9,'PENDING',
        'LATE_PHYSICAL_START_UNRESOLVED')`,
      [randomUUID(),organization,registered.id,version,
        `late-historical-${version}`,operatorStart.sessionId,secondConnector.id,
        freshEvse.id,await fixtureReceiptTime()]);
    await owner.query(`INSERT INTO outbox_events(id,aggregate_type,aggregate_id,event_type,
      payload,occurred_at) VALUES($1,'CHARGING_SESSION',$2,
      'CHARGING_RECONCILIATION_REQUIRED','{}',$3)`,
    [randomUUID(),operatorStart.sessionId,await fixtureReceiptTime()]);
    await assert.rejects(pending.operatorResolve(adminId,operatorStart.sessionId,
      'fixture-historical-available',historicalIncidentObservedAt),
      {code:'RECOVERY_NOT_VERIFIED'});
    await refreshAvailable(`late-historical-fresh-${version}`);
    assert.equal((await pending.operatorResolve(adminId,operatorStart.sessionId,
      'fixture-historical-available-fresh',historicalIncidentObservedAt)).status,'CANCELLED');
    const lateStart=version==='1.6J'?
      await exchange(dynamic,[2,`late-cancelled-start-${version}`,'StartTransaction',{
        ...latePayload,timestamp:new Date().toISOString()}]):
      await exchange(dynamic,[2,`late-cancelled-start-${version}`,'TransactionEvent',{
        ...latePayload,timestamp:new Date().toISOString(),
        transactionInfo:{...latePayload.transactionInfo!,transactionId:`${latePayload.transactionInfo!.transactionId}-cancelled`},
      }]);
    assertRefusedStart(lateStart);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [operatorStart.sessionId])).rows[0].status,'CANCELLED');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_events
      WHERE charging_device_id=$1 AND action='LateStartIncident'
        AND processing_status='PENDING'`,[registered.id])).rows[0].n,1);
    const newStartObservedAt=await fixtureRecoveryObservation();
    await refreshAvailable(`late-new-start-available-${version}`);
    await app.get(OcppPendingStartService).operatorResolve(adminId,operatorStart.sessionId,
      'fixture-new-start-after-cancel-no-transaction',newStartObservedAt);
    const bookedStart=await app.get(OcppCustomerStartService).requestStart(customer,{
      connectorId:secondConnector.id,
      idempotencyKey:`booked-late-${version.replaceAll('.','')}-${fixture}`});
    const bookedReservation=randomUUID();
    await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,reservation_code,status,starts_at,
      ends_at,policy_snapshot,currency)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'CONFIRMED',now()-interval '1 minute',
        now()+interval '1 hour','{}'::jsonb,'INR')`,
    [bookedReservation,organization,customer,station,registered.id,
      freshEvse.id,secondConnector.id,`booked-${version}-${fixture}`]);
    await owner.query(`UPDATE charging_sessions SET reservation_id=$2 WHERE id=$1`,
      [bookedStart.sessionId,bookedReservation]);
    const bookedCall=once(dynamic,'message');
    const bookedDispatch=app.get(OcppCommandOutbox).dispatch(bookedStart.commandId);
    const bookedFrame=JSON.parse((await bookedCall)[0].toString()) as unknown[];
    dynamic.send(JSON.stringify([3,bookedFrame[1],{status:'Accepted'}]));
    await bookedDispatch;
    assert.equal((await pending.cancelCustomer(customer,bookedStart.sessionId)).status,
      'CANCELLATION_PENDING');
    const bookedObservedAt=await fixtureRecoveryObservation();
    await refreshAvailable(`booked-available-${version}`);
    assert.equal((await pending.operatorResolve(adminId,bookedStart.sessionId,
      'fixture-booked-no-transaction',bookedObservedAt)).status,'CANCELLED');
    assert.equal((await owner.query(`SELECT t.status FROM charging_sessions s
      JOIN charging_tokens t ON t.id=s.charging_token_id WHERE s.id=$1`,
    [bookedStart.sessionId])).rows[0].status,'ACTIVE');
    const bookedCommand=bookedFrame[3] as Record<string,unknown>;
    const bookedLate=version==='1.6J'
      ? {connectorId:2,idTag:bookedCommand.idTag,meterStart:0,
          timestamp:new Date().toISOString()}
      : {eventType:'Started',timestamp:new Date().toISOString(),
          triggerReason:'RemoteStart',seqNo:0,
          transactionInfo:{transactionId:`booked-late-${fixture}`,
            remoteStartId:bookedCommand.remoteStartId},
          evse:{id:1,connectorId:2},idToken:bookedCommand.idToken,
          meterValue:[{timestamp:new Date().toISOString(),
            sampledValue:[{value:0,context:'Transaction.Begin'}]}]};
    assertRefusedStart(await exchange(dynamic,[2,`booked-late-start-${version}`,
      version==='1.6J'?'StartTransaction':'TransactionEvent',bookedLate]));
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_events
      WHERE charging_device_id=$1 AND message_id=$2 AND action='LateStartIncident'
        AND processing_status='PENDING'`,
    [registered.id,`booked-late-start-${version}`])).rows[0].n,1);
    assert.equal((await owner.query(`SELECT status FROM charging_sessions WHERE id=$1`,
    [bookedStart.sessionId])).rows[0].status,'CANCELLED');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charging_session_events
      WHERE charging_session_id=$1 AND event_type='TRANSACTION_STARTED'`,
    [bookedStart.sessionId])).rows[0].n,0);
    const bookedLateObservedAt=await fixtureRecoveryObservation();
    await refreshAvailable(`booked-late-clear-${version}`);
    await pending.operatorResolve(adminId,bookedStart.sessionId,
      'fixture-booked-late-no-transaction',bookedLateObservedAt);
    await owner.query("UPDATE reservations SET status='CANCELLED' WHERE id=$1",
      [bookedReservation]);
    const unsentStart=await app.get(OcppCustomerStartService).requestStart(customer,{
      connectorId:secondConnector.id,
      idempotencyKey:`cancel-unsent-${version.replaceAll('.','')}-${fixture}`});
    assert.equal((await app.get(OcppPendingStartService).cancelCustomer(
      customer,unsentStart.sessionId)).status,'CANCELLED');
    assert.deepEqual((await owner.query(`SELECT status,error_code,sent_at
      FROM charger_commands WHERE id=$1`,[unsentStart.commandId])).rows[0],{
        status:'REJECTED',error_code:'CUSTOMER_CANCELLED_BEFORE_SEND',sent_at:null});
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [unsentStart.sessionId])).rows[0].status,'CANCELLED');
    const racingStart=await app.get(OcppCustomerStartService).requestStart(customer,{
      connectorId:secondConnector.id,
      idempotencyKey:`fault-race-${version==='1.6J'?'16':'201'}-${fixture}`});
    const actualLeaseCheck=gateway.isLocalLeaseValid.bind(gateway);
    const observedCommands:string[]=[];
    const capture=(data:WebSocket.RawData)=>{
      const frame=JSON.parse(data.toString()) as unknown[];
      if(frame[0]===2)observedCommands.push(String(frame[2]));
    };
    dynamic.on('message',capture);
    gateway.isLocalLeaseValid=async(deviceId,protocolVersion)=>{
      const valid=await actualLeaseCheck(deviceId,protocolVersion);
      if(valid&&deviceId===registered.id){
        const fault=version==='1.6J'
          ? {connectorId:2,status:'Faulted',errorCode:'GroundFailure',
            timestamp:new Date().toISOString()}
          : {evseId:1,connectorId:2,connectorStatus:'Faulted',
            timestamp:new Date().toISOString()};
        assert.equal((await exchange(dynamic,[2,`dispatch-fault-${version}`,
          'StatusNotification',fault]))[0],3);
      }
      return valid;
    };
    try{await app.get(OcppCommandOutbox).dispatch(racingStart.commandId);}
    finally{
      gateway.isLocalLeaseValid=actualLeaseCheck;
      dynamic.off('message',capture);
    }
    assert.equal(observedCommands.some(action=>
      action==='RemoteStartTransaction'||action==='RequestStartTransaction'),false);
    assert.deepEqual((await owner.query(`SELECT status,error_code FROM charger_commands
      WHERE id=$1`,[racingStart.commandId])).rows[0],
    {status:'UNKNOWN',error_code:'EXPIRED_BEFORE_SEND'});
    await owner.query("UPDATE charging_sessions SET status='FAILED' WHERE id=$1",
      [racingStart.sessionId]);
    assert.equal((await exchange(dynamic,[2,`dispatch-recover-${version}`,
      'StatusNotification',status(2,'Available',new Date().toISOString())]))[0],3);
    console.log(`PASS ${version} final send vetoes connector fault after command claim`);
    for(const change of ['suspension','credential-revocation','token-expiry','reservation-cancelled'] as const){
      const blocked=await app.get(OcppCustomerStartService).requestStart(customer,{
        connectorId:secondConnector.id,idempotencyKey:`final-${change}-${version.replaceAll('.','')}-${fixture}`});
      const booking=change==='reservation-cancelled'?randomUUID():null;
      if(booking){
        await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,
          charging_device_id,evse_id,connector_id,reservation_code,status,starts_at,
          ends_at,policy_snapshot,currency)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,'CONFIRMED',now()-interval '1 minute',
            now()+interval '1 hour','{}','INR')`,[booking,organization,customer,station,
          registered.id,freshEvse.id,secondConnector.id,`final-booking-${version}-${fixture}`]);
        await owner.query('UPDATE charging_sessions SET reservation_id=$2 WHERE id=$1',
          [blocked.sessionId,booking]);
      }
      const sent:string[]=[];
      const collect=(raw:WebSocket.RawData)=>{
        const frame=JSON.parse(raw.toString()) as unknown[];
        if(frame[0]===2)sent.push(String(frame[2]));
      };
      dynamic.on('message',collect);
      const [credential]=(await owner.query<{id:string}>(`
        SELECT id FROM charger_credentials WHERE charging_device_id=$1 AND revoked_at IS NULL`,
      [registered.id])).rows;
      assert.ok(credential);
      const devices=app.get(OcppDeviceRepository);
      const validate=devices.commandTargetHardwareReady.bind(devices);
      let changed=false;
      devices.commandTargetHardwareReady=async(...args)=>{
        if(args[3]===blocked.commandId && args[4]?.markDispatch){
          changed=true;
          if(change==='suspension')
            await owner.query("UPDATE organizations SET status='SUSPENDED' WHERE id=$1",[organization]);
          else if(change==='credential-revocation')
            await owner.query("UPDATE charger_credentials SET revoked_at=now() WHERE id=$1",[credential.id]);
          else if(change==='token-expiry')
            await owner.query(`UPDATE charging_tokens SET valid_from=now()-interval '1 hour',
              valid_until=now()-interval '1 minute' WHERE id=(SELECT charging_token_id FROM
              charging_sessions WHERE id=$1)`,[blocked.sessionId]);
          else {
            await owner.query('BEGIN');
            try {
              await owner.query("UPDATE reservations SET status='CANCELLED' WHERE id=$1",[booking]);
              const finalCheck=validate(...args);
              // The dispatch transaction must wait behind the booking writer
              // before inspecting authorization/token rows and finalizing.
              await new Promise(resolve=>setTimeout(resolve,35));
              await owner.query('COMMIT');
              return await finalCheck;
            } catch(error) { await owner.query('ROLLBACK'); throw error; }
          }
        }
        return validate(...args);
      };
      try {
        await app.get(OcppCommandOutbox).dispatch(blocked.commandId);
        assert.equal(changed,true,'Start must reach the final serialized check');
        assert.deepEqual((await owner.query('SELECT status,error_code,sent_at FROM charger_commands WHERE id=$1',
          [blocked.commandId])).rows[0],{status:'UNKNOWN',error_code:'EXPIRED_BEFORE_SEND',sent_at:null});
        assert.equal(sent.some(action=>action==='RemoteStartTransaction'||action==='RequestStartTransaction'),false);
      } finally {
        devices.commandTargetHardwareReady=validate;
        dynamic.off('message',collect);
        if(change==='suspension')
          await owner.query("UPDATE organizations SET status='ACTIVE' WHERE id=$1",[organization]);
        else if(change==='credential-revocation')
          await owner.query("UPDATE charger_credentials SET revoked_at=NULL WHERE id=$1",[credential.id]);
      }
      await owner.query("UPDATE charging_sessions SET status='FAILED' WHERE id=$1",[blocked.sessionId]);
      console.log(`PASS ${version} start checks ${change} at the final socket boundary`);
    }
    {
      const name=`cancel-${version.replaceAll('.','')}-${fixture}`;
      const charger=await config.provisionCharger(adminId,{stationId:station,identity:name,
        protocolVersion:version});
      const evse=await config.addEvse(adminId,charger.id,{evseUid:name,numericId:1});
      const port=await config.addConnector(adminId,charger.id,{evseId:evse.id,connectorNumber:1,
        standard:'IEC_62196_T2',powerType:'AC_3_PHASE'});
      await config.commissionCharger(adminId,charger.id);
      const outbox=app.get(OcppCommandOutbox);
      const received:number[]=[];
      let socket:WebSocket,reply:'accept'|'drop'='accept';
      const reconnect=async()=>{
        socket=await opened(connect(name,protocol,charger.password));
        socket.on('message',(raw:WebSocket.RawData)=>{
          const frame=JSON.parse(raw.toString()) as [number,string,string,{reservationId:number}];
          if(frame[0]!==2||frame[2]!=='CancelReservation')return;
          received.push(frame[3].reservationId);
          if(frame[3].reservationId===901)return;
          if(reply==='drop')socket.terminate();
          else socket.send(JSON.stringify([3,frame[1],{status:'Accepted'}]));
        });
        assert.equal((await exchange(socket,[2,`cancel-boot-${randomUUID().slice(0,8)}`,
          'BootNotification',boot[3]]))[0],3);
        await until(async()=>gateway.isLocalChargerReady(charger.id,version));
      };
      const until=async(done:()=>Promise<boolean>)=>{
        for(let attempt=0;!await done();attempt++){
          if(attempt===400)throw new Error('Reservation cancellation fixture timed out');
          await new Promise(resolve=>setTimeout(resolve,50));
        }
      };
      const drop=async()=>{
        socket.terminate();
        await until(async()=>!gateway.isLocalChargerReady(charger.id,version));
      };
      const book=async(ocppId:number)=>{
        const id=randomUUID();
        await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,
          charging_device_id,evse_id,connector_id,reservation_code,status,starts_at,ends_at,
          policy_snapshot,currency) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'CONFIRMED',
          now()+interval '20 minutes',now()+interval '1 hour',$9,'INR')`,
        [id,organization,customer,station,charger.id,evse.id,port.id,
          `${ocppId}-${name}`,JSON.stringify({ocppReservationId:ocppId})]);
        return id;
      };
      const cancel=async(id:string)=>{
        const result=await app.get(ReservationsService).cancel(customer,id);
        assert.ok(result.commandId);
        return result.commandId;
      };
      const state=async(id:string)=>(await owner.query(`SELECT c.status,c.error_code,
        c.sent_at IS NOT NULL AS sent,r.status AS booking FROM charger_commands c
        JOIN reservations r ON r.id=(c.command_payload->>'reservationId')::uuid
        WHERE c.id=$1`,[id])).rows[0];
      const deliver=async(id:string)=>until(()=>outbox.dispatch(id));
      const times=(ocppId:number)=>received.filter(value=>value===ocppId).length;
      const waiting={status:'PENDING',error_code:null,sent:false,booking:'CONFIRMED'};
      const done={status:'ACKNOWLEDGED',error_code:null,sent:true,booking:'CANCELLED'};

      await reconnect();
      // One unanswered CALL keeps the charger queue busy past the 15 s wait.
      const held=assert.rejects(gateway.sendCommand(charger.id,version,'CancelReservation',
        {reservationId:901},60_000));
      await until(async()=>times(901)===1);
      const queued=await cancel(await book(77));
      assert.equal(await outbox.dispatch(queued),true);
      assert.deepEqual(await state(queued),waiting);
      // Second attempt: the socket drops while the CALL is still queued.
      await new Promise(resolve=>setTimeout(resolve,5_100));
      const dropped=outbox.dispatch(queued);
      await until(async()=>(await state(queued)).status==='SENDING');
      await new Promise(resolve=>setTimeout(resolve,300));
      await drop();
      await Promise.all([held,dropped]);
      assert.equal(await dropped,true);
      assert.deepEqual(await state(queued),waiting);
      assert.equal(times(77),0);
      await reconnect();
      await deliver(queued);
      assert.equal(await outbox.dispatch(queued),false);
      assert.equal(times(77),1);
      assert.deepEqual(await state(queued),done);
      console.log(`PASS ${version} unsent CancelReservation survives a busy queue and dropped socket, delivered once`);

      await drop();
      const offline=await cancel(await book(78));
      assert.equal(await outbox.dispatch(offline),false);
      assert.deepEqual(await state(offline),waiting);
      await reconnect();
      await deliver(offline);
      assert.equal(times(78),1);
      assert.deepEqual(await state(offline),done);
      console.log(`PASS ${version} offline customer cancellation is delivered once after reconnect`);

      reply='drop';
      const unanswered=await cancel(await book(79));
      await deliver(unanswered);
      reply='accept';
      await until(async()=>!gateway.isLocalChargerReady(charger.id,version));
      await reconnect();
      await new Promise(resolve=>setTimeout(resolve,5_100));
      assert.equal(await outbox.dispatch(unanswered),false);
      assert.equal(times(79),1);
      assert.deepEqual(await state(unanswered),{status:'UNKNOWN',
        error_code:'COMMAND_OUTCOME_UNKNOWN',sent:true,booking:'CONFIRMED'});
      await owner.query("UPDATE reservations SET status='EXPIRED' WHERE charging_device_id=$1 AND status='CONFIRMED'",
        [charger.id]);
      await drop();
      console.log(`PASS ${version} sent but unanswered CancelReservation is never resent`);
    }
    // Hold the serialized socket with one unanswered CALL. The next start is
    // claimed but cannot cross the final send boundary before its DB deadline.
    const blockerFrame=once(dynamic,'message');
    const blocker=gateway.sendCommand(registered.id,version,'Reset',
      {type:version==='1.6J'?'Soft':'Immediate'},5_000);
    const blockerCall=JSON.parse((await blockerFrame)[0].toString()) as
      [number,string,string,Record<string,unknown>];
    assert.equal(blockerCall[2],'Reset');
    const queuedStart=await app.get(OcppCustomerStartService).requestStart(customer,{
      connectorId:secondConnector.id,
      idempotencyKey:`queue-expiry-${version==='1.6J'?'16':'201'}-${fixture}`});
    const queuedDispatch=app.get(OcppCommandOutbox).dispatch(queuedStart.commandId);
    for(let attempt=0;attempt<50;attempt++){
      const state=(await owner.query(`SELECT status,sent_at FROM charger_commands WHERE id=$1`,
        [queuedStart.commandId])).rows[0] as {status:string;sent_at:Date|null};
      if(state.status==='SENDING'){
        assert.equal(state.sent_at,null);
        break;
      }
      if(attempt===49)throw new Error('Queued start was not claimed');
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    await owner.query(`UPDATE charger_commands SET expires_at=now()-interval '5 minutes'
      WHERE id=$1`,[queuedStart.commandId]);
    const queuedFrames:string[]=[];
    const captureQueued=(data:WebSocket.RawData)=>{
      const frame=JSON.parse(data.toString()) as unknown[];
      if(frame[0]===2)queuedFrames.push(String(frame[2]));
    };
    dynamic.on('message',captureQueued);
    dynamic.send(JSON.stringify([3,blockerCall[1],{status:'Accepted'}]));
    await blocker;
    try{await queuedDispatch;}finally{dynamic.off('message',captureQueued);}
    assert.equal(queuedFrames.some(action=>
      action==='RemoteStartTransaction'||action==='RequestStartTransaction'),false);
    assert.deepEqual((await owner.query(`SELECT status,error_code,sent_at FROM charger_commands
      WHERE id=$1`,[queuedStart.commandId])).rows[0],
    {status:'UNKNOWN',error_code:'EXPIRED_BEFORE_SEND',sent_at:null});
    await owner.query("UPDATE charging_sessions SET status='FAILED' WHERE id=$1",
      [queuedStart.sessionId]);
    console.log(`PASS ${version} queued persisted expiry prevents socket dispatch`);
    console.log(`PASS fresh ${version} Admin UNKNOWN -> WSS status -> QR -> start -> meter -> stop -> EVSE recovery`);
    process.env.OCPP_COMMAND_WORKER_ENABLED='false';
    const credentials=await config.credentials(adminId,registered.id);
    assert.equal(credentials.length,1);
    assert.equal(JSON.stringify(credentials).includes(registered.password??''),false);
    const rotated=await config.rotateCredential(adminId,registered.id,credentials[0]!.id,{});
    const revokedSocket=once(dynamic,'close');
    dynamic.send(JSON.stringify([2,`post-rotate-${version}`,'Heartbeat',{}]));
    assert.equal((await revokedSocket)[0],1008);
    await rejected(connect(identity,protocol,registered.password),401);
    const replacement=await opened(connect(identity,protocol,rotated.password));
    assert.equal((await exchange(replacement,[2,`fresh-reconnect-boot-${version}`,
      'BootNotification',version==='1.6J'
        ? {chargePointVendor:'Fixture',chargePointModel:'Dynamic'}
        : {chargingStation:{vendorName:'Fixture',model:'Dynamic'},reason:'PowerUp'}]))[0],3);
    assert.equal((await exchange(replacement,[2,`fresh-reconnect-heart-${version}`,
      'Heartbeat',{}]))[0],3);
    process.env.OCPP_COMMAND_WORKER_ENABLED='true';
    assert.equal((await app.get(ChargingService).resolveQr(customer,issued.code)).canStart,false);
    const previousStatus=(await owner.query('SELECT last_status_at FROM connectors WHERE id=$1',
      [secondConnector.id])).rows[0].last_status_at as Date;
    await new Promise(resolve=>setTimeout(resolve,
      Math.max(0,previousStatus.getTime()-Date.now()+5)));
    assert.equal((await exchange(replacement,[2,`fresh-reconnect-status-${version}`,
      'StatusNotification',status(2,'Available',new Date().toISOString())]))[0],3);
    assert.equal((await app.get(ChargingService).resolveQr(customer,issued.code)).canStart,true);
    process.env.OCPP_COMMAND_WORKER_ENABLED='false';
    await config.revokeCredential(adminId,registered.id,rotated.id);
    const revokedReplacement=once(replacement,'close');
    replacement.send(JSON.stringify([2,`post-revoke-${version}`,'BootNotification',
      version==='1.6J'?{chargePointVendor:'Fixture',chargePointModel:'Dynamic'}:
        {chargingStation:{vendorName:'Fixture',model:'Dynamic'},reason:'PowerUp'}]));
    assert.equal((await revokedReplacement)[0],1008);
    await rejected(connect(identity,protocol,rotated.password),401);
    const expiring=await config.provisionCredential(adminId,registered.id,
      {validUntil:'2099-01-01T00:00:00Z'});
    await owner.query("UPDATE charger_credentials SET valid_until='2020-01-01T00:00:00Z' WHERE id=$1",
      [expiring.id]);
    await rejected(connect(identity,protocol,expiring.password),401);
    await config.decommissionCharger(adminId,registered.id);
    const disabled=await config.provisionCredential(adminId,registered.id,{});
    await rejected(connect(identity,protocol,disabled.password),401);
    const rotations=await Promise.allSettled([
      config.rotateCredential(adminId,registered.id,disabled.id,{}),
      config.rotateCredential(adminId,registered.id,disabled.id,{}),
    ]);
    assert.equal(rotations.filter(result=>result.status==='fulfilled').length,1);
    assert.equal(rotations.filter(result=>result.status==='rejected').length,1);
    // Exercise the real recovery query with more than one worker batch. The
    // first 41 candidates have stale timeout snapshots; the newest candidate
    // has current timeout evidence and fresh Available evidence.
    const queuePrefix=`recovery-queue-${version}-${fixture}`;
    const timeoutConfig=(await owner.query(`SELECT vendor_configuration
      FROM charging_devices WHERE id=$1`,[registered.id])).rows[0].vendor_configuration;
    const timeoutEvidence=timeoutConfig?.ocppConnectionTimeout;
    assert.ok(Number.isInteger(timeoutEvidence?.seconds)&&typeof timeoutEvidence?.verifiedAt==='string');
    // A separate disposable charger keeps the 42-candidate batch from changing
    // connector mapping on the live WebSocket fixture. Its audit rows remain
    // intact until the disposable database is dropped.
    const queueDevice=randomUUID();
    await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,
      protocol_version,charge_point_identity,connection_status,security_profile,
      commissioned_at,last_connected_at,last_heartbeat_at,vendor_configuration)
      SELECT $1,organization_id,station_id,protocol_version,$2,'CONNECTED',
        security_profile,commissioned_at,$4::timestamptz,now(),
        jsonb_set(vendor_configuration,'{ocppConnectionTimeout,seconds}','1'::jsonb)
      FROM charging_devices WHERE id=$3`,[queueDevice,queuePrefix,registered.id,
        timeoutEvidence.verifiedAt]);
    const queueNewest=(await owner.query(`WITH seed AS (
        SELECT i,gen_random_uuid() AS evse_id,gen_random_uuid() AS connector_id,
          gen_random_uuid() AS session_id,gen_random_uuid() AS command_id
        FROM generate_series(1,42) AS i
      ), ins_e AS (
        INSERT INTO evses(id,organization_id,station_id,charging_device_id,
          evse_uid,evse_numeric_id,status)
        SELECT evse_id,$1,$2,$3,$4||'-evse-'||i,i,'AVAILABLE' FROM seed
        RETURNING id,evse_uid
      ), ins_c AS (
        INSERT INTO connectors(id,organization_id,station_id,charging_device_id,
          evse_id,connector_number,connector_standard,power_type,current_status,last_status_at)
        SELECT s.connector_id,$1,$2,$3,e.id,s.i,'IEC_62196_T2','AC_3_PHASE','AVAILABLE',
          now()
        FROM seed s JOIN ins_e e ON e.evse_uid=$4||'-evse-'||s.i
        RETURNING id,evse_id,connector_number,last_status_at
      ), ins_h AS (
        INSERT INTO connector_status_history(id,organization_id,connector_id,status,source,
          recorded_at,created_at)
        SELECT gen_random_uuid(),$1,c.id,'AVAILABLE','OCPP',c.last_status_at,c.last_status_at
        FROM ins_c c
      ), ins_s AS (
        INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
          charging_device_id,evse_id,connector_id,status,start_source,created_at)
        SELECT s.session_id,$1,$5,$2,$3,e.id,c.id,'START_REQUESTED','APP',
          now()-interval '10 minutes'+(s.i*interval '1 second')
        FROM seed s JOIN ins_e e ON e.evse_uid=$4||'-evse-'||s.i
          JOIN ins_c c ON c.id=s.connector_id
        RETURNING id,connector_id
      ), ins_cmd AS (
        INSERT INTO charger_commands(id,organization_id,charging_device_id,charging_session_id,
          command_type,protocol_version,command_payload,status,idempotency_key,
          requested_at,sent_at,acknowledged_at,expires_at)
        SELECT s.command_id,$1,$3,s.session_id,'REMOTE_START',$6::varchar(20),
          jsonb_build_object('action',CASE WHEN $6::text='1.6J' THEN 'RemoteStartTransaction'
            ELSE 'RequestStartTransaction' END,'connectionTimeoutSeconds',
            1,
            'connectionTimeoutVerifiedAt',CASE WHEN s.i=42 THEN $7::text
              ELSE '2000-01-01T00:00:00.000Z' END),
          'ACKNOWLEDGED',$4||'-'||s.i,now(),now(),now(),now()+interval '1 hour'
        FROM seed s
      )
      SELECT ins_s.id FROM ins_s JOIN ins_c ON ins_c.id=ins_s.connector_id
      WHERE ins_c.connector_number=42`,
      [organization,station,queueDevice,queuePrefix,customer,version,timeoutEvidence.verifiedAt])).rows[0].id;
    // Run the expensive recovery batch after this charger's WSS cases so its
    // socket lease and subsequent connector assertions cannot be disturbed.
    const queueAcknowledgedAt=(await owner.query(`SELECT acknowledged_at
      FROM charger_commands WHERE charging_session_id=$1`,
    [queueNewest])).rows[0].acknowledged_at as Date;
    await new Promise(resolve=>setTimeout(resolve,
      Math.max(0,queueAcknowledgedAt.getTime()+1_000-Date.now()+100)));
    await owner.query(`UPDATE charging_devices SET last_heartbeat_at=now()
      WHERE id=$1`,[queueDevice]);
    await owner.query(`UPDATE connectors SET last_status_at=now()
      WHERE evse_id IN (SELECT id FROM evses WHERE evse_uid LIKE $1)`,[`${queuePrefix}-evse-%`]);
    await owner.query(`UPDATE connector_status_history h SET recorded_at=c.last_status_at,
      created_at=now() FROM connectors c
      WHERE h.connector_id=c.id AND c.evse_id IN
        (SELECT id FROM evses WHERE evse_uid LIKE $1)`,[`${queuePrefix}-evse-%`]);
    assert.equal(await app.get(OcppPendingStartService).recoverTimedOut(),1);
    assert.equal((await owner.query(`SELECT status FROM charging_sessions WHERE id=$1`,
      [queueNewest])).rows[0].status,'FAILED');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charging_sessions s
      JOIN charger_commands c ON c.charging_session_id=s.id
      WHERE c.idempotency_key LIKE $1 AND s.status='START_REQUESTED'`,
    [`${queuePrefix}-%`])).rows[0].n,41);
  }
  const capacityIdentity=`capacity-${fixture}`;
  const capacity=await config.provisionCharger(adminId,{stationId:station,
    identity:capacityIdentity,protocolVersion:'1.6J'});
  for(let i=1;i<7;i++)await config.provisionCredential(adminId,capacity.id,{});
  const capacityRace=await Promise.allSettled([
    config.provisionCredential(adminId,capacity.id,{}),
    config.provisionCredential(adminId,capacity.id,{}),
  ]);
  assert.equal(capacityRace.filter(result=>result.status==='fulfilled').length,1);
  assert.equal(capacityRace.filter(result=>result.status==='rejected'&&
    (result.reason as {code?:string}).code==='CHARGER_CREDENTIAL_LIMIT').length,1);
  await assert.rejects(config.provisionCredential(adminId,capacity.id,{}),
    {code:'CHARGER_CREDENTIAL_LIMIT'});
  const expiredForCap=(await owner.query(`SELECT id FROM charger_credentials
    WHERE charging_device_id=$1 ORDER BY created_at DESC LIMIT 1`,[capacity.id])).rows[0]?.id;
  assert.ok(expiredForCap);
  await owner.query(`UPDATE charger_credentials SET valid_until=now()-interval '1 minute'
    WHERE id=$1`,[expiredForCap]);
  await config.provisionCredential(adminId,capacity.id,{});
  await assert.rejects(config.rotateCredential(adminId,capacity.id,expiredForCap,{}),
    {code:'CHARGER_CREDENTIAL_LIMIT'});
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM charger_credentials
    WHERE charging_device_id=$1 AND revoked_at IS NULL
      AND (valid_until IS NULL OR valid_until>now())`,[capacity.id])).rows[0].count,8);
  assert.equal((await owner.query(`SELECT revoked_at FROM charger_credentials WHERE id=$1`,
    [expiredForCap])).rows[0].revoked_at,null);
  console.log('PASS expired credential rotation cannot exceed the active credential cap');
  await config.commissionCharger(adminId,capacity.id);
  const oldest=await opened(connect(capacityIdentity,'ocpp1.6',capacity.password));
  assert.equal((await exchange(oldest,[2,'capacity-boot','BootNotification',
    {chargePointVendor:'Fixture',chargePointModel:'Capacity'}]))[0],3);
  const recoveryEvse=randomUUID(),recoveryConnector=randomUUID(),recoverySession=randomUUID();
  await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,
    evse_uid,evse_numeric_id,status) VALUES($1,$2,$3,$4,'recovery-evse',1,'AVAILABLE')`,
  [recoveryEvse,organization,station,capacity.id]);
  await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,
    evse_id,connector_number,connector_standard,power_type,current_status)
    VALUES($1,$2,$3,$4,$5,1,'IEC_62196_T2','AC_3_PHASE','AVAILABLE')`,
  [recoveryConnector,organization,station,capacity.id,recoveryEvse]);
  await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
    charging_device_id,evse_id,connector_id,status,start_source,started_at,start_meter_wh,
    created_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,'CHARGING','APP',now()-interval '13 hours',0,
      now()-interval '13 hours')`,
  [recoverySession,organization,customer,station,capacity.id,recoveryEvse,recoveryConnector]);
  const oldestId=(await owner.query(`SELECT id FROM charger_credentials
    WHERE charging_device_id=$1 ORDER BY created_at ASC LIMIT 1`,[capacity.id])).rows[0]?.id;
  assert.ok(oldestId);
  await owner.query('UPDATE charger_credentials SET valid_until=$2 WHERE id=$1',
    [oldestId,new Date(Date.now()-12*60*60*1000)]);
  assert.equal((await exchange(oldest,[2,'recovery-heartbeat','Heartbeat',{}]))[0],3);
  await assert.rejects(app.get(PrismaService).withPlatformTransaction(tx=>
    app.get(OcppAdmissionState).assertActiveForNewWork(tx,capacity.id)),
  {code:'CHARGER_CREDENTIAL_NOT_READY'});
  const protectedChanges=await Promise.allSettled([
    config.rotateCredential(adminId,capacity.id,oldestId,{}),
    config.revokeCredential(adminId,capacity.id,oldestId),
    config.decommissionCharger(adminId,capacity.id),
  ]);
  assert.equal(protectedChanges.filter(result=>result.status==='rejected'&&
    (result.reason as {code?:string}).code==='CHARGER_ACTIVE_SESSIONS').length,3);
  await assert.rejects(gateway.sendCommand(capacity.id,'1.6J','Reset',{type:'Soft'}),
    /credential/i);
  await owner.query("UPDATE charging_sessions SET status='COMPLETED' WHERE id=$1",[recoverySession]);
  await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
    charging_device_id,evse_id,connector_id,status,start_source,started_at,start_meter_wh)
    VALUES($1,$2,$3,$4,$5,$6,$7,'CHARGING','APP',now(),0)`,
  [randomUUID(),organization,customer,station,capacity.id,recoveryEvse,recoveryConnector]);
  const expiredClose=once(oldest,'close');
  oldest.send(JSON.stringify([2,'post-recovery-heartbeat','Heartbeat',{}]));
  assert.equal((await expiredClose)[0],1008);
  await rejected(connect(capacityIdentity,'ocpp1.6',capacity.password),401);
  // Multiple distinct chargers behind one NAT address must not share a tiny
  // per-IP budget; each still passes the bounded hash/DB admission path.
  for(let i=0;i<32;i++){
    const name=`nat-${i}-${fixture}`;
    const registered=await config.provisionCharger(adminId,{stationId:station,
      identity:name,protocolVersion:'1.6J'});
    await config.commissionCharger(adminId,registered.id);
    const socket=await opened(connect(name,'ocpp1.6',registered.password));
    socket.close();
    await once(socket,'close');
  }
  await rejected(connect('unknown-device','ocpp1.6'),401);
  await rejected(connect(identity16,'ocpp2.0.1'),400);
  await rejected(connect(identity16,'ocpp1.6','wrong-secret'),401);

  let v16 = await opened(connect(identity16,'ocpp1.6'));
  await assert.rejects(gateway.sendCommand(device16, '1.6J', 'Reset', { type: 'Soft' }),
    /not ready|credential/i);
  assert.equal(v16.protocol,'ocpp1.6');
  assert.equal((await exchange(v16,[2,'preboot','Heartbeat',{}]))[2],'ProtocolError');
  const coldClose = once(v16,'close');
  v16.terminate();
  await coldClose;
  v16 = await opened(connect(identity16,'ocpp1.6'));
  assert.equal((await exchange(v16,[2,'still-preboot','Heartbeat',{}]))[2],'ProtocolError');
  const boot16 = [2,'boot-16','BootNotification',{chargePointVendor:'Fixture',chargePointModel:'Model 16'}];
  const boot16Reply = await exchange(v16,boot16);
  assert.equal(boot16Reply[0],3);
  assert.equal((boot16Reply[2] as {status:string}).status,'Accepted');
  assert.deepEqual(await exchange(v16,boot16),boot16Reply);
  // A second independent gateway process cannot take an unexpired charger
  // connection. It must reject rather than silently split physical ownership.
  const rivalModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const rivalApp = rivalModule.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  await rivalApp.init();
  rivalApp.get(OcppGatewayService).attach(rivalApp.getHttpServer());
  await rivalApp.listen(0, '127.0.0.1');
  const rivalUrl = (await rivalApp.getUrl()).replace(/^http/, 'ws');
  const rival = new WebSocket(`${rivalUrl}/ocpp/${identity16}`, 'ocpp1.6', {
    headers: { authorization: 'Basic ' + Buffer.from(
      `${identity16}:${fixtureSecret}`).toString('base64') },
  });
  const rivalClosed = once(rival, 'close');
  await opened(rival);
  assert.equal((await rivalClosed)[0], 1013);
  await rivalApp.close();
  assert.equal((await exchange(v16,[2,'after-rejected-rival','Heartbeat',{}]))[0],3);

  assert.equal((await exchange(v16,[2,'boot-16','Heartbeat',{}]))[2],'ProtocolError');
  assert.equal((await exchange(v16,[2,'bad-16','BootNotification',{chargePointVendor:'Fixture'}]))[2],'FormationViolation');
  assert.equal((await exchange(v16,[2,'heart-16','Heartbeat',{}]))[0],3);
  assert.equal((await exchange(v16,[2,'status-16','StatusNotification',
    {connectorId:1,errorCode:'NoError',status:'Available'}]))[0],3);
  assert.equal((await exchange(v16,[2,'stale-16','StatusNotification',
    {connectorId:1,errorCode:'OtherError',status:'Faulted',timestamp:'2020-01-01T00:00:00Z'}]))[0],3);
  assert.equal((await exchange(v16,[2,'status-0','StatusNotification',
    {connectorId:0,errorCode:'NoError',status:'Available'}]))[0],3);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM connectors
    WHERE charging_device_id=$1 AND connector_number=0`,[device16])).rows[0].n,0);
  assert.equal((await owner.query(`SELECT payload->>'status' AS status FROM charger_events
    WHERE charging_device_id=$1 AND action='ControllerStatus'
    ORDER BY received_at DESC LIMIT 1`,[device16])).rows[0].status,'AVAILABLE');
  assert.equal((await exchange(v16,[2,'unsupported-16','Reset',{type:'Soft'}]))[2],'NotImplemented');
  // Valid meter frames must not be accepted without a matching funded/authorized active session.
  const meter16 = [2,'active-meter-16','MeterValues',{
    connectorId:1,transactionId:42,
    meterValue:[{timestamp:new Date().toISOString(),
      sampledValue:[{value:'1500',measurand:'Energy.Active.Import.Register',unit:'Wh'}]}],
  }];
  assert.equal((await exchange(v16,meter16))[0],3);
  assert.equal((await exchange(v16,meter16))[0],3);
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM meter_values
    WHERE charging_session_id=$1`,[activeSession16])).rows[0].count,1);
  const sessionBefore16=(await owner.query('SELECT * FROM charging_sessions WHERE id=$1',[activeSession16])).rows[0];
  const wh16=(value:string)=>[{timestamp:new Date().toISOString(),sampledValue:[{value,unit:'Wh'}]}];
  const decreased16:[number,string,string,Record<string,unknown>]=[2,'decrease-meter-16','MeterValues',
    {connectorId:1,transactionId:42,meterValue:wh16('100')}];
  await assertMeterRefused16(v16,device16,decreased16,'TRANSACTION_EVIDENCE_UNMATCHED');
  await assertMeterRefused16(v16,device16,decreased16,'TRANSACTION_EVIDENCE_UNMATCHED'); // exact replay
  await assertMeterRefused16(v16,device16,[2,'malformed-energy-16','MeterValues',
    {connectorId:1,transactionId:42,meterValue:wh16('not-a-number')}],'INVALID_METER_EVIDENCE');
  await assertMeterRefused16(v16,device16,[2,'orphan-meter-16','MeterValues',
    {connectorId:1,transactionId:123456,meterValue:wh16('500')}],'TRANSACTION_EVIDENCE_UNMATCHED');
  await assertMeterRefused16(v16,device16,[2,'orphan-power-16','MeterValues',{
    connectorId:1,transactionId:123456,
    meterValue:[{timestamp:new Date().toISOString(),
      sampledValue:[{value:'7',measurand:'Power.Active.Import',unit:'kW'}]}],
  }],'TRANSACTION_EVIDENCE_UNMATCHED');
  // A refused start hands the charger a transaction ID; its later frames must not block the queue.
  const refused16=await exchange(v16,[2,'refused-start-meter-16','StartTransaction',
    {connectorId:1,idTag:'unknown-tag',meterStart:0,timestamp:new Date().toISOString()}]);
  assertRefusedStart(refused16);
  const refusedId16=(refused16[2] as {transactionId:number}).transactionId;
  await assertMeterRefused16(v16,device16,[2,'refused-meter-16','MeterValues',
    {connectorId:1,transactionId:refusedId16,meterValue:wh16('10')}],'TRANSACTION_EVIDENCE_UNMATCHED');
  assertAcknowledged(await exchange(v16,[2,'refused-stop-16','StopTransaction',
    {transactionId:refusedId16,meterStop:10,timestamp:new Date().toISOString()}]));
  // Schema faults and evidence that could not be stored are still errors.
  assert.deepEqual((await exchange(v16,[2,'schema-meter-16','MeterValues',
    {connectorId:1,transactionId:42}])).slice(0,3),[4,'schema-meter-16','FormationViolation']);
  const auditStore=app.get(OcppDeviceRepository),recordAudit=auditStore.recordTransaction.bind(auditStore);
  auditStore.recordTransaction=async()=>{throw new Error('Simulated database failure');};
  try{
    assert.equal((await exchange(v16,[2,'undurable-meter-16','MeterValues',
      {connectorId:1,transactionId:123456,meterValue:wh16('500')}]))[0],4);
  }finally{auditStore.recordTransaction=recordAudit;}
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_events
    WHERE charging_device_id=$1 AND message_id='undurable-meter-16'`,[device16])).rows[0].n,0);
  const meterStore=app.get(OcppTransactionRepository),recordMeter=meterStore.recordMeterEvidence.bind(meterStore);
  meterStore.recordMeterEvidence=async()=>{throw new Error('Simulated database failure');};
  try{
    assert.deepEqual((await exchange(v16,[2,'db-failure-meter-16','MeterValues',
      {connectorId:1,transactionId:42,meterValue:wh16('1500')}])).slice(0,3),
    [4,'db-failure-meter-16','InternalError']);
  }finally{meterStore.recordMeterEvidence=recordMeter;}
  assert.deepEqual((await owner.query('SELECT * FROM charging_sessions WHERE id=$1',[activeSession16])).rows[0],
    sessionBefore16);
  console.log('PASS refused 1.6 MeterValues are acknowledged as stored evidence without touching billing');

  // OCPP 1.6 §3.7.1 and 2.0.1 E13: after a database failure the exact transaction frame is
  // processed again under its message ID, whether or not the failed transaction had committed.
  {
    type Fault='rolled back'|'committed';
    const { ChargingInvoiceAccrualService } =
      await import('../dist/modules/charging/charging-invoice-accrual.service.js');
    const database=app.get(PrismaService),transact=database.withPlatformTransaction.bind(database);
    const evidence=app.get(ChargingEvidenceStore),ingest=evidence.ingest.bind(evidence);
    // Only the armed frame's own evidence write carries the fault; background work never does.
    const faults=new AsyncLocalStorage<Fault>();
    let armed:{id:string;fault:Fault}|undefined;
    const faulty=<T>(id:string,work:()=>Promise<T>)=>armed?.id===id?faults.run(armed.fault,work):work();
    database.withPlatformTransaction=async work=>{
      const fault=faults.getStore();
      const result=await transact(async tx=>{
        const value=await work(tx);
        if(fault==='rolled back')throw new Error('Simulated database failure');
        return value;
      });
      if(fault==='committed')throw new Error('Simulated lost commit reply');
      return result;
    };
    evidence.ingest=item=>faulty(item.eventKey.split(':').at(-1)!,()=>ingest(item));
    meterStore.recordMeterEvidence=(...args)=>faulty(args[1],()=>recordMeter(...args));
    try{
      for(const [version,protocol] of [['1.6J','ocpp1.6'],['2.0.1','ocpp2.0.1']] as const){
        const is16=version==='1.6J',identity=`retry-${version.replaceAll('.','')}-${fixture}`;
        const unit=await config.provisionCharger(adminId,{stationId:station,identity,protocolVersion:version});
        const evse=await config.addEvse(adminId,unit.id,{evseUid:identity,numericId:1});
        const port=await config.addConnector(adminId,unit.id,{evseId:evse.id,connectorNumber:1,
          standard:'IEC_62196_T2',powerType:'AC_3_PHASE'});
        await config.commissionCharger(adminId,unit.id);
        const ws=await opened(connect(identity,protocol,unit.password));
        assert.equal((await exchange(ws,[2,`${identity}-boot`,'BootNotification',is16?
          {chargePointVendor:'Fixture',chargePointModel:'Retry'}:
          {chargingStation:{vendorName:'Fixture',model:'Retry'},reason:'PowerUp'}]))[0],3);
        for(const [index,[fault,booked]] of ([['rolled back',false],['committed',false],
          ['rolled back',true],['committed',true]] as const).entries()){
          // Also the 2.0.1 transaction ID, which the schema limits to 36 characters.
          const name=`${identity}-${index}`;
          const idTag=randomUUID().slice(0,20),token=randomUUID(),authorization=randomUUID();
          const session=randomUUID(),booking=booked?randomUUID():null;
          const place=[organization,customer,station,unit.id,evse.id,port.id];
          await owner.query(`INSERT INTO charging_tokens(id,user_id,token_uid_hash,token_type,status)
            VALUES($1,$2,$3,'APP','ACTIVE')`,[token,customer,createHash('sha256').update(idTag).digest('hex')]);
          await owner.query(`INSERT INTO charging_authorizations(id,charging_token_id,organization_id,user_id,
            station_id,charging_device_id,evse_id,connector_id,authorization_method,status,authorized_at,expires_at)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,'APP','AUTHORIZED',now()-interval '5 minutes',now()+interval '1 hour')`,
          [authorization,token,...place]);
          if(booking)await owner.query(`INSERT INTO reservations(id,reservation_code,organization_id,user_id,
            station_id,charging_device_id,evse_id,connector_id,status,starts_at,ends_at,policy_snapshot,
            reservation_fee,currency) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'CONFIRMED',
              now()-interval '5 minutes',now()+interval '30 minutes','{}'::jsonb,0,'INR')`,
          [booking,`RT-${booking.slice(0,24)}`,...place]);
          await owner.query(`INSERT INTO charging_sessions(id,charging_token_id,authorization_id,reservation_id,
            organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,status,start_source)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'START_REQUESTED','APP')`,
          [session,token,authorization,booking,...place]);
          await owner.query(`INSERT INTO session_tariff_snapshots(id,organization_id,charging_session_id,
            currency,snapshot,calculated_at) VALUES($1,$2,$3,'INR',$4::jsonb,now())`,
          [randomUUID(),organization,session,JSON.stringify({version:1,legal:{supplierName:'Synthetic Test Operator'},
            components:[{type:'ENERGY',unit:'KWH',stepSizeWh:1,pricePerUnit:'7.000000',
              taxRateFraction:'0',taxInclusive:false}]})]);
          const base=Date.now()-1000;
          let transactionId:string|number=name;
          const at=(step:number)=>new Date(base+step*100).toISOString();
          const event=(eventType:string,seqNo:number,context:string,extra={})=>(value:number)=>{
            const timestamp=at(seqNo);
            return {eventType,seqNo,timestamp,triggerReason:'Trigger',transactionInfo:{transactionId},
              evse:{id:1,connectorId:1},meterValue:[{timestamp,sampledValue:[{value,context}]}],...extra};
          };
          const steps:Array<[action:string,wh:number,body:(wh:number)=>object]>=is16?[
            ['StartTransaction',1000,meterStart=>({connectorId:1,idTag,meterStart,timestamp:at(0)})],
            ['MeterValues',1500,wh=>({connectorId:1,transactionId,meterValue:[{timestamp:at(1),
              sampledValue:[{value:String(wh),unit:'Wh'}]}]})],
            ['StopTransaction',2000,meterStop=>({transactionId,meterStop,timestamp:at(2)})],
          ]:[
            ['TransactionEvent',1000,event('Started',0,'Transaction.Begin',{idToken:{idToken:idTag,type:'Central'}})],
            ['TransactionEvent',1500,event('Updated',1,'Sample.Periodic')],
            ['TransactionEvent',2000,event('Ended',2,'Transaction.End')],
          ];
          for(const [step,[action,wh,body]] of steps.entries()){
            const id=`${name}-${step}`,label=`${id} ${action}, ${fault}, ${booked?'booked':'walk-in'}`,frame=[2,id,action,body(wh)];
            armed={id,fault};
            const failed=await exchange(ws,frame);
            armed=undefined;
            assert.deepEqual(failed.slice(0,3),[4,id,'InternalError'],label);
            assert.equal((await exchange(ws,[2,id,action,body(wh+1)]))[2],'ProtocolError',label);
            const accepted=await exchange(ws,frame);
            assert.equal(accepted[0],3,`${label}: ${JSON.stringify(accepted)}`);
            if(step===0){
              const answer=accepted[2] as {transactionId?:number;idTagInfo?:{status:string};
                idTokenInfo?:{status:string}};
              assert.equal((answer.idTagInfo??answer.idTokenInfo)?.status,'Accepted',label);
              transactionId=answer.transactionId??transactionId;
            }
            assert.deepEqual(await exchange(ws,frame),accepted,label);
          }
          await app.get(ChargingInvoiceAccrualService).accrue(session);
          assert.deepEqual((await owner.query(`SELECT s.status,s.protocol_transaction_id AS transaction,
            s.energy_kwh::float AS energy,r.status AS booking,
            (SELECT array_agg(e.event_type ORDER BY e.occurred_at) FROM charging_session_events e
              WHERE e.charging_session_id=s.id AND e.event_type LIKE 'TRANSACTION_%') AS events,
            (SELECT array_agg(m.value::float ORDER BY m.value) FROM meter_values m
              WHERE m.charging_session_id=s.id) AS meters,
            (SELECT count(*)::int FROM reservation_events e WHERE e.reservation_id=r.id) AS booking_events,
            (SELECT array_agg(i.status||' '||i.grand_total::float) FROM invoices i
              WHERE i.charging_session_id=s.id) AS invoices
            FROM charging_sessions s LEFT JOIN reservations r ON r.id=s.reservation_id WHERE s.id=$1`,
          [session])).rows[0],{status:'COMPLETED',transaction:String(transactionId),energy:1,
            booking:booked?'COMPLETED':null,events:['TRANSACTION_STARTED','TRANSACTION_ENDED'],
            meters:[1000,1500,2000],booking_events:booked?2:0,invoices:['ISSUED 7']},name);
        }
        const retired=once(ws,'close');
        ws.close();
        await retired;
        console.log(`PASS ${version} start, meter and stop resent after a database failure are processed once`);
      }
    }finally{
      database.withPlatformTransaction=transact;
      evidence.ingest=ingest;
      meterStore.recordMeterEvidence=recordMeter;
    }
  }
  assert.equal((await exchange(v16,[2,'owned-power-16','MeterValues',{
    connectorId:1,transactionId:42,
    meterValue:[{timestamp:new Date().toISOString(),
      sampledValue:[{value:'7',measurand:'Power.Active.Import',unit:'kW'}]}],
  }]))[0],3);
  const unattributedBefore=(await owner.query(`SELECT count(*)::int AS count FROM meter_values
    WHERE charging_session_id=$1`,[activeSession16])).rows[0].count;
  assert.equal((await exchange(v16,[2,'station-meter-16','MeterValues',{
    connectorId:0,meterValue:[{timestamp:new Date().toISOString(),
      sampledValue:[{value:'5000',unit:'Wh'}]}],
  }]))[0],3);
  assert.equal((await exchange(v16,[2,'transactionless-meter-16','MeterValues',{
    connectorId:1,meterValue:[{timestamp:new Date().toISOString(),
      sampledValue:[{value:'1600',unit:'Wh'}]}],
  }]))[0],3);
  assert.equal((await exchange(v16,[2,'unknown-transaction-meter-16','MeterValues',{
    connectorId:1,transactionId:-1,meterValue:[{timestamp:new Date().toISOString(),sampledValue:[
      {value:'9000',unit:'Wh',location:'Outlet'},{value:'9100',unit:'Wh',location:'Inlet'}]}],
  }]))[0],3);
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM charger_events
    WHERE charging_device_id=$1 AND message_id='unknown-transaction-meter-16'`,
    [device16])).rows[0].count,1);
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM meter_values
    WHERE charging_session_id=$1`,[activeSession16])).rows[0].count,unattributedBefore);

  // Central system sends a CALL; the charger responds with correlated CALLRESULT.
  const outbound16 = once(v16, 'message');
  const accepted16 = gateway.sendCommand(device16, '1.6J', 'Reset', { type: 'Soft' });
  const command16 = JSON.parse((await outbound16)[0].toString());
  assert.equal(command16[0], 2);
  assert.equal(command16[2], 'Reset');
  assert.equal(command16[3].type, 'Soft');
  v16.send(JSON.stringify([3,command16[1],{status:'Accepted'}]));
  assert.deepEqual(await accepted16, { status: 'Accepted' });

  // A remote CALLERROR must reject the pending request without closing the socket.
  const errorFrame16 = once(v16, 'message');
  const rejected16 = gateway.sendCommand(device16, '1.6J', 'Reset', { type: 'Soft' });
  const commandError16 = JSON.parse((await errorFrame16)[0].toString());
  v16.send(JSON.stringify([4,commandError16[1],'NotSupported','Rejected by charger',{}]));
  await assert.rejects(rejected16, /CALLERROR/);

  // Schema-invalid responses must never resolve an operation as accepted.
  const invalidFrame16 = once(v16, 'message');
  const invalid16 = gateway.sendCommand(device16, '1.6J', 'Reset', { type: 'Soft' });
  const commandInvalid16 = JSON.parse((await invalidFrame16)[0].toString());
  const invalidClose = once(v16, 'close');
  v16.send(JSON.stringify([3,commandInvalid16[1],{status:'NotAResetStatus'}]));
  await assert.rejects(invalid16, /invalid command response/i);
  await invalidClose;

  let resumed16 = await opened(connect(identity16,'ocpp1.6'));
  assert.equal((await exchange(resumed16,[2,'boot-new-16','BootNotification',
    {chargePointVendor:'Fixture',chargePointModel:'Model 16'}]))[0],3);

  assert.deepEqual((await exchange(resumed16,[2,'authorize-good-16','Authorize',
    {idTag:authorizedToken}]))[2],{idTagInfo:{status:'Accepted'}});
  assert.deepEqual((await exchange(resumed16,[2,'authorize-bad-16','Authorize',
    {idTag:'unregistered-token'}]))[2],{idTagInfo:{status:'Invalid'}});
  const beginAt16 = new Date().toISOString();
  const startPayload16={
    connectorId:2,idTag:authorizedToken,meterStart:200,timestamp:beginAt16,reservationId:0,
  };
  const started16 = await exchange(resumed16,[2,'start-authorized-16','StartTransaction',startPayload16]);
  assert.equal(started16[0],3);
  const transaction16 = (started16[2] as {transactionId:number}).transactionId;
  assert.ok(transaction16 > 0);
  assert.equal((await owner.query('SELECT status,protocol_transaction_id FROM charging_sessions WHERE id=$1',
    [session16])).rows[0].status,'CHARGING');
  const stopPayload16={
    transactionId:transaction16,meterStop:1450,
    timestamp:new Date(Date.now()+1000).toISOString(),reason:'Local',idTag:authorizedToken,
    transactionData:[{timestamp:new Date().toISOString(),sampledValue:[
      {value:'900',measurand:'Energy.Active.Import.Register',unit:'Wh',
        context:'Sample.Periodic'},
      {value:'7',measurand:'Power.Active.Import',unit:'kW'},
    ]}],
  };
  // A Stop dated before its start is acknowledged, flagged once and never settled.
  const earlyStop16={transactionId:transaction16,meterStop:1450,reason:'Local',
    timestamp:new Date(Date.parse(beginAt16)-60_000).toISOString()};
  const untouched16=()=>owner.query(`SELECT s.status,s.stopped_at,s.energy_kwh,s.end_meter_wh,
    (SELECT count(*)::int FROM meter_values m WHERE m.charging_session_id=s.id) AS meters,
    (SELECT count(*)::int FROM charging_session_events e WHERE e.charging_session_id=s.id) AS events
    FROM charging_sessions s WHERE s.id=$1`,[session16]).then(result=>result.rows[0]);
  const beforeEarly16=await untouched16();
  assert.equal(beforeEarly16.status,'CHARGING');
  for(const id of ['stop-early-16','stop-early-16','stop-early-resent-16'])
    assert.deepEqual(await exchange(resumed16,[2,id,'StopTransaction',earlyStop16]),[3,id,{}]);
  assert.deepEqual(await untouched16(),beforeEarly16);
  const earlyAlerts16=()=>owner.query(`SELECT count(*)::int AS raised,count(r.id)::int AS resolved
    FROM outbox_events a LEFT JOIN outbox_events r ON r.aggregate_id=a.aggregate_id
      AND r.event_type='CHARGING_RECONCILIATION_RESOLVED' AND r.payload->>'alertId'=a.id::text
    WHERE a.aggregate_id=$1 AND a.event_type='CHARGING_RECONCILIATION_REQUIRED'
      AND a.payload->>'reason'='STOP_BEFORE_START'`,[session16]).then(result=>result.rows[0]);
  assert.deepEqual(await earlyAlerts16(),{raised:1,resolved:0});
  const interrupted16 = once(resumed16,'close');
  resumed16.terminate();
  await interrupted16;
  resumed16 = await opened(connect(identity16,'ocpp1.6'));
  // The first CALL after transport loss is the buffered physical stop.
  // A new BootNotification is not required for an already registered device.
  const end16 = await exchange(resumed16,[2,'stop-authorized-16','StopTransaction',stopPayload16]);
  assert.equal(end16[0],3);
  assert.deepEqual(end16[2],{idTagInfo:{status:'Accepted'}});
  const ended16 = (await owner.query('SELECT status,energy_kwh::text AS energy FROM charging_sessions WHERE id=$1',
    [session16])).rows[0];
  assert.equal(ended16.status,'COMPLETED');
  assert.equal(Number(ended16.energy),1.25);
  assert.deepEqual(await earlyAlerts16(),{raised:1,resolved:1});
  console.log('PASS 1.6J Stop before start raises one alert and leaves billing evidence untouched');
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM meter_values
    WHERE charging_session_id=$1`,[session16])).rows[0].count,3);
  assert.equal((await exchange(resumed16,[2,'stop-repeated-16','StopTransaction',
    stopPayload16]))[0],3);
  assertAcknowledged(await exchange(resumed16,[2,'stop-conflict-16','StopTransaction',
    {...stopPayload16,meterStop:1451}]));
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM charging_session_events
    WHERE charging_session_id=$1 AND event_type='TRANSACTION_ENDED'`,[session16])).rows[0].count,1);
  // A persisted reply must survive socket replacement and token revocation.
  resumed16.close();
  await once(resumed16,'close');
  const replay16=await opened(connect(identity16,'ocpp1.6'));
  assert.equal((await exchange(replay16,[2,'boot-replay-16','BootNotification',
    {chargePointVendor:'Fixture',chargePointModel:'Model 16'}]))[0],3);
  await owner.query("UPDATE charging_tokens SET status='REVOKED' WHERE id=$1",[tokenId]);
  assert.deepEqual(await exchange(replay16,[2,'start-authorized-16','StartTransaction',startPayload16]),started16);
  assert.deepEqual(await exchange(replay16,[2,'start-retransmitted-16','StartTransaction',
    startPayload16]),[3,'start-retransmitted-16',started16[2]]);
  assert.equal((await exchange(replay16,[2,'start-authorized-16','StartTransaction',
    {...startPayload16,meterStart:201}]))[2],'ProtocolError');
  // A buffered burst beyond the inbound queue bound is throttled, never dropped.
  const burst=Array.from({length:100},(_,i)=>`burst-16-${i}`),answered=new Set<string>();
  const allAnswered=new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error(`Burst answered ${answered.size}/100`)),60_000);
    const listen=(data:WebSocket.RawData)=>{
      const [type,id]=JSON.parse(data.toString()) as [number,string];
      if(type===3&&burst.includes(id))answered.add(id);
      if(answered.size===burst.length){clearTimeout(timer);replay16.off('message',listen);resolve();}
    };
    replay16.on('message',listen);
  });
  for(const id of burst)replay16.send(JSON.stringify([2,id,'Heartbeat',{}]));
  await allAnswered;
  assert.equal(replay16.readyState,WebSocket.OPEN);
  await owner.query("UPDATE charging_tokens SET status='ACTIVE' WHERE id=$1",[tokenId]);

  // Embedded 1.6 boundaries: rounding bills, contradiction completes with billing held.
  const { ChargingDraftInvoiceService } =
    await import('../dist/modules/charging/charging-draft-invoice.service.js');
  type Boundary16=[value:string,unit:string];
  const roundingCases:Array<[name:string,meterStop:number,begin:Boundary16|undefined,
    end:Boundary16,billed:[startWh:number,endWh:number]|undefined]>=[
    ['stop-rounded-up',1451,undefined,['1450.7','Wh'],[200,1451]],
    ['stop-rounded-down',1450,undefined,['1450.7','Wh'],[200,1450.7]],
    ['stop-coarse-kwh',1452,undefined,['1.45','kWh'],[200,1452]],
    ['stop-lower-end',1451,undefined,['900','Wh'],[200,1451]],
    ['opening-coarse-kwh',1451,['0.21','kWh'],['1451','Wh'],[200,1451]],
    ['opening-above-fractional-end',1451,['201','Wh'],['1451.7','Wh'],[200,1451.7]],
    ['opening-above-closing',1451,['1000','Wh'],['900','Wh'],undefined],
    ['conflicting-higher-end',1451,undefined,['1460','Wh'],undefined],
    ['conflicting-begin',1451,['150','Wh'],['1451','Wh'],undefined],
  ];
  for(const [name,meterStop,begin,end,billed] of roundingCases){
    const value=randomUUID().slice(0,20),token=randomUUID(),authorization=randomUUID(),session=randomUUID();
    await owner.query(`INSERT INTO charging_tokens(id,user_id,token_uid_hash,token_type,status)
      VALUES($1,$2,$3,'APP','ACTIVE')`,[token,customer,createHash('sha256').update(value).digest('hex')]);
    await owner.query(`INSERT INTO charging_authorizations(id,user_id,charging_token_id,organization_id,
      station_id,charging_device_id,evse_id,connector_id,authorization_method,status,authorized_at,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'APP','AUTHORIZED',now()-interval '5 minutes',now()+interval '1 hour')`,
    [authorization,customer,token,organization,station,device16,extraEvse16,extraConnector16]);
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,charging_device_id,
      evse_id,connector_id,charging_token_id,authorization_id,status,start_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'START_REQUESTED','APP')`,
    [session,organization,customer,station,device16,extraEvse16,extraConnector16,token,authorization]);
    await owner.query(`INSERT INTO session_tariff_snapshots(id,organization_id,charging_session_id,
      currency,snapshot,calculated_at) VALUES($1,$2,$3,'INR',$4::jsonb,now())`,
    [randomUUID(),organization,session,JSON.stringify({version:1,legal:{supplierName:'Synthetic Test Operator'},
      components:[{type:'ENERGY',unit:'KWH',stepSizeWh:1,pricePerUnit:'7.000000',
        taxRateFraction:'0',taxInclusive:false}]})]);
    const startedAt=new Date(),stoppedAt=new Date(startedAt.getTime()+1);
    const started=await exchange(replay16,[2,`start-${name}`,'StartTransaction',
      {connectorId:2,idTag:value,meterStart:200,timestamp:startedAt.toISOString()}]);
    const transactionId=(started[2] as {transactionId:number}).transactionId;
    const sample=(at:Date,context:string,[reading,unit]:Boundary16)=>
      ({timestamp:at.toISOString(),sampledValue:[{value:reading,unit,context}]});
    const stop={transactionId,meterStop,timestamp:stoppedAt.toISOString(),transactionData:[
      ...(begin?[sample(startedAt,'Transaction.Begin',begin)]:[]),sample(stoppedAt,'Transaction.End',end)]};
    for(const id of [`stop-${name}`,`stop-${name}`,`stop-${name}-resent`])
      assert.deepEqual(await exchange(replay16,[2,id,'StopTransaction',stop]),[3,id,{}],name);
    const row=(await owner.query(`SELECT status,start_meter_wh::float AS opening,end_meter_wh::float AS closing,
      energy_kwh::float AS energy,(SELECT count(*)::int FROM charging_session_events e
        WHERE e.charging_session_id=s.id AND e.event_type='TRANSACTION_ENDED') AS ended,
      (SELECT count(*)::int FROM outbox_events o WHERE o.aggregate_id=s.id
        AND o.payload->>'reason' IN ('INVALID_EMBEDDED_METER','METER_REGISTER_DECREASED')) AS alerts
      FROM charging_sessions s WHERE id=$1`,[session])).rows[0];
    const kwh=billed?Math.round((billed[1]-billed[0])*1000)/1_000_000:null;
    assert.deepEqual(row,{status:'COMPLETED',opening:billed?.[0]??200,closing:billed?.[1]??null,
      energy:kwh,ended:1,alerts:billed?0:1},name);
    const invoice=app.get(ChargingDraftInvoiceService,{strict:false}).prepare(session);
    if(kwh===null)await assert.rejects(invoice,/not fully completed/,name);
    else assert.equal(Number((await invoice).amount).toFixed(4),(Math.ceil(kwh*1000)*0.007).toFixed(4),name);
  }
  console.log('PASS 1.6J embedded boundaries bill through rounding and hold on contradiction');

  let v201 = await opened(connect(identity201,'ocpp2.0.1'));
  assert.equal(v201.protocol,'ocpp2.0.1');
  const boot201 = await exchange(v201,[2,'boot-201','BootNotification',{
    chargingStation:{model:'Model 201',vendorName:'Fixture'},reason:'PowerUp',
  }]);
  assert.equal(boot201[0],3);
  assert.equal((boot201[2] as {status:string}).status,'Accepted');
  assert.equal((await exchange(v201,[2,'heart-201','Heartbeat',{}]))[0],3);
  assert.equal((await exchange(v201,[2,'status-201','StatusNotification',
    {evseId:1,connectorId:1,connectorStatus:'Occupied',timestamp:new Date().toISOString()}]))[0],3);
  assert.equal((await exchange(v201,[2,'missing-201','StatusNotification',
    {evseId:99,connectorId:1,connectorStatus:'Available',timestamp:new Date().toISOString()}]))[2],
    'PropertyConstraintViolation');
  const meter201 = [2,'active-meter-201','TransactionEvent',{
    eventType:'Updated',timestamp:new Date().toISOString(),triggerReason:'MeterValuePeriodic',
    seqNo:1,transactionInfo:{transactionId:'tx-active-201'},evse:{id:1,connectorId:1},
    meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:1.75,
      measurand:'Energy.Active.Import.Register',unitOfMeasure:{unit:'kWh'}}]}],
  }];
  assert.equal((await exchange(v201,meter201))[0],3);
  assert.equal((await exchange(v201,meter201))[0],3);
  const persisted201 = await owner.query(`SELECT value::text AS value,unit FROM meter_values
    WHERE charging_session_id=$1`,[activeSession201]);
  assert.equal(persisted201.rows.length,1);
  assert.equal(Number(persisted201.rows[0].value),1750);
  assert.equal(persisted201.rows[0].unit,'Wh');
  const standaloneAt=new Date(Date.now()+10_000).toISOString();
  assert.equal((await exchange(v201,[2,'standalone-meter-201','MeterValues',{
    evseId:1,meterValue:[{timestamp:standaloneAt,
      sampledValue:[{value:1.8,unitOfMeasure:{unit:'kWh'}}]}],
  }]))[0],3);
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM meter_values
    WHERE charging_session_id=$1`,[activeSession201])).rows[0].count,2);
  assert.equal((await exchange(v201,[2,'station-main-meter','MeterValues',{
    evseId:0,meterValue:[{timestamp:new Date().toISOString(),
      sampledValue:[{value:3120}]}],
  }]))[0],3);
  assert.equal((await exchange(v201,[2,'unrepresentable-meter-201','MeterValues',{
    evseId:0,meterValue:[{timestamp:new Date().toISOString(),
      sampledValue:[{value:0.0000001,unitOfMeasure:{unit:'Wh'}}]}],
  }]))[2],'PropertyConstraintViolation');
  assert.equal((await owner.query(`SELECT processing_status FROM charger_events
    WHERE charging_device_id=$1 AND message_id='unrepresentable-meter-201'`,[device201]))
    .rows[0].processing_status,'REJECTED');
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM charger_events
    WHERE charging_device_id=$1 AND action='MeterValues'`,
    [device201])).rows[0].count,3);


  assert.deepEqual((await exchange(v201,[2,'authorize-good-201','Authorize',{
    idToken:{idToken:authorizedToken,type:'Central'},
  }]))[2],{idTokenInfo:{status:'Accepted'}});
  for(const index of [1,5]){
    assert.deepEqual((await exchange(v201,[2,`authorize-evse-${index+3}-201`,'Authorize',{
      idToken:{idToken:extra201Tokens[index]!,type:'Central'},
    }]))[2],{idTokenInfo:{status:'Accepted'}});
  }
  await owner.query("UPDATE charging_sessions SET status='FAILED' WHERE id=ANY($1::uuid[])",
    [extra201Sessions.slice(3)]);
  const pendingStartAt=new Date(Date.now()-1000).toISOString();
  const pendingUpdateAt=new Date().toISOString();
  const pendingUpdate201={
    eventType:'Updated',timestamp:pendingUpdateAt,triggerReason:'MeterValuePeriodic',seqNo:1,
    transactionInfo:{transactionId:'tx-pending-201'},evse:{id:3,connectorId:1},
    meterValue:[{timestamp:pendingUpdateAt,sampledValue:[{value:900}]}],
  };
  assert.equal((await exchange(v201,[2,'pending-update-201','TransactionEvent',
    pendingUpdate201]))[0],3);
  assert.equal((await owner.query(`SELECT processing_status FROM charger_events
    WHERE charging_device_id=$1 AND message_id='pending-update-201'`,[device201]))
    .rows[0].processing_status,'PENDING');
  for(const [messageId,body] of [
    ['pending-update-201',pendingUpdate201],
    ['pending-update-second-id-201',pendingUpdate201],
    ['pending-update-reordered-201',{
      meterValue:pendingUpdate201.meterValue,evse:pendingUpdate201.evse,
      transactionInfo:pendingUpdate201.transactionInfo,seqNo:1,
      triggerReason:'MeterValuePeriodic',timestamp:pendingUpdateAt,eventType:'Updated',
    }],
  ] as const){
    assert.deepEqual(await exchange(v201,[2,messageId,'TransactionEvent',body]),
      [3,messageId,{}]);
  }
  const pendingSecond201={...pendingUpdate201,seqNo:2,meterValue:undefined};
  assert.deepEqual(await exchange(v201,[2,'pending-second-seq-201','TransactionEvent',
    pendingSecond201]),[3,'pending-second-seq-201',{}]);
  assert.equal((await exchange(v201,[2,'pending-conflict-201','TransactionEvent',{
    ...pendingUpdate201,meterValue:[{timestamp:pendingUpdateAt,
      sampledValue:[{value:901}]}],
  }]))[2],'PropertyConstraintViolation');
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM charger_events
    WHERE charging_device_id=$1 AND action='TransactionEvent'
      AND payload #>> '{frame,transactionInfo,transactionId}'='tx-pending-201'
      AND payload #>> '{frame,seqNo}'='1'`,[device201])).rows[0].count,1);
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM meter_values
    WHERE charging_session_id=$1`,[extra201Sessions[0]])).rows[0].count,0);
  assert.equal((await exchange(v201,[2,'pending-start-201','TransactionEvent',{
    eventType:'Started',timestamp:pendingStartAt,triggerReason:'RemoteStart',seqNo:0,
    transactionInfo:{transactionId:'tx-pending-201'},evse:{id:3,connectorId:1},
    idToken:{idToken:extra201Tokens[0]!,type:'Central'},
    meterValue:[{timestamp:pendingStartAt,
      sampledValue:[{value:100,context:'Transaction.Begin'}]}],
  }]))[0],3);
  assert.equal((await owner.query(`SELECT status FROM charging_sessions WHERE id=$1`,
    [extra201Sessions[0]])).rows[0].status,'CHARGING');
  assert.equal((await owner.query(`SELECT processing_status FROM charger_events
    WHERE charging_device_id=$1 AND message_id='pending-update-201'`,[device201]))
    .rows[0].processing_status,'PROCESSED');
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM meter_values
    WHERE charging_session_id=$1`,[extra201Sessions[0]])).rows[0].count,2);
  assert.deepEqual((await exchange(v201,[2,'cross-token-updated-201','TransactionEvent',{
    eventType:'Updated',timestamp:new Date().toISOString(),
    triggerReason:'MeterValuePeriodic',seqNo:3,
    transactionInfo:{transactionId:'tx-pending-201'},evse:{id:3,connectorId:1},
    idToken:{idToken:extra201Tokens[1]!,type:'Central'},
  }]))[2],{idTokenInfo:{status:'Invalid'}});
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM meter_values
    WHERE charging_session_id=$1`,[extra201Sessions[0]])).rows[0].count,2);
  const pendingEndAt=new Date(Date.now()+1000).toISOString();
  assert.equal((await exchange(v201,[2,'pending-end-first-201','TransactionEvent',{
    eventType:'Ended',timestamp:pendingEndAt,triggerReason:'EVDeparted',seqNo:1,
    transactionInfo:{transactionId:'tx-ended-before-start-201'},evse:{id:4,connectorId:1},
    meterValue:[{timestamp:pendingEndAt,
      sampledValue:[{value:150075,context:'Transaction.End',
        unitOfMeasure:{unit:'Wh',multiplier:-2}}]}],
  }]))[0],3);
  assert.deepEqual(await exchange(v201,[2,'pending-end-replay-201','TransactionEvent',{
    eventType:'Ended',timestamp:pendingEndAt,triggerReason:'EVDeparted',seqNo:1,
    transactionInfo:{transactionId:'tx-ended-before-start-201'},evse:{id:4,connectorId:1},
    meterValue:[{timestamp:pendingEndAt,
      sampledValue:[{value:150075,context:'Transaction.End',
        unitOfMeasure:{unit:'Wh',multiplier:-2}}]}],
  }]),[3,'pending-end-replay-201',{}]);
  assert.equal((await exchange(v201,[2,'pending-end-start-201','TransactionEvent',{
    eventType:'Started',timestamp:pendingStartAt,triggerReason:'RemoteStart',seqNo:0,
    transactionInfo:{transactionId:'tx-ended-before-start-201'},evse:{id:4,connectorId:1},
    idToken:{idToken:extra201Tokens[1]!,type:'Central'},
    meterValue:[{timestamp:pendingStartAt,
      sampledValue:[{value:1005,context:'Transaction.Begin',
        unitOfMeasure:{unit:'Wh',multiplier:-1}}]}],
  }]))[0],3);
  assert.equal((await owner.query(`SELECT status,energy_kwh::text AS energy
    FROM charging_sessions WHERE id=$1`,[extra201Sessions[1]])).rows[0].status,'COMPLETED');
  assert.equal(Number((await owner.query(`SELECT energy_kwh::text AS energy
    FROM charging_sessions WHERE id=$1`,[extra201Sessions[1]])).rows[0].energy),1.40025);
  const recoveryAt=new Date(),recoveryStartedAt=new Date(recoveryAt.getTime()-1000);
  assert.equal((await exchange(v201,[2,'pending-worker-201','TransactionEvent',{
    eventType:'Updated',timestamp:recoveryAt.toISOString(),
    triggerReason:'MeterValuePeriodic',seqNo:1,
    transactionInfo:{transactionId:'tx-worker-recovery-201'},evse:{id:5,connectorId:1},
    meterValue:[{timestamp:recoveryAt.toISOString(),sampledValue:[{value:500}]}],
  }]))[0],3);
  // Simulate a crash after physical Started commit but before buffered-frame replay.
  await app.get(ChargingEvidenceStore).ingest({
    eventKey:'test-worker-start-201',sessionId:extra201Sessions[2]!,
    port:{organizationId:organization,stationId:station,deviceId:device201,
      evseId:extra201Evses[2]!,connectorId:extra201Connectors[2]!},
    occurredAt:recoveryStartedAt,source:'OCPP_2_0_1',type:'TRANSACTION_STARTED',
    protocolTransactionId:'tx-worker-recovery-201',meterWh:'100',
  });
  const restartedModule=await Test.createTestingModule({imports:[AppModule]}).compile();
  const restartedApp=restartedModule.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  await restartedApp.init();
  await Promise.all([gateway.reconcilePending201(),
    restartedApp.get(OcppGatewayService).reconcilePending201()]);
  await restartedApp.close();
  assert.equal((await owner.query(`SELECT processing_status FROM charger_events
    WHERE charging_device_id=$1 AND message_id='pending-worker-201'`,[device201]))
    .rows[0].processing_status,'PROCESSED');
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM meter_values
    WHERE charging_session_id=$1`,[extra201Sessions[2]])).rows[0].count,2);
  assert.deepEqual((await exchange(v201,[2,'authorize-bad-201','Authorize',{
    idToken:{idToken:'unregistered',type:'Central'},
  }]))[2],{idTokenInfo:{status:'Invalid'}});
  await owner.query(`INSERT INTO charger_commands(id,organization_id,charging_device_id,
    charging_session_id,command_type,protocol_version,command_payload,status,
    idempotency_key,requested_at,sent_at,error_code)
    VALUES($1,$2,$3,$4,'REMOTE_START','2.0.1',$5::jsonb,'UNKNOWN',$6,
      now()-interval '1 minute',now()-interval '30 seconds','COMMAND_OUTCOME_UNKNOWN')`,
  [randomUUID(),organization,device201,session201,JSON.stringify({remoteStartId:77}),
    `unknown-start-${fixture}`]);
  await owner.query(`INSERT INTO charger_commands(id,organization_id,charging_device_id,
    charging_session_id,command_type,protocol_version,command_payload,status,
    idempotency_key,requested_at,error_code)
    VALUES($1,$2,$3,$4,'REMOTE_START','2.0.1',$5::jsonb,'UNKNOWN',$6,
      now()-interval '1 minute','EXPIRED_BEFORE_SEND')`,
  [randomUUID(),organization,device201,session201,JSON.stringify({remoteStartId:78}),
    `unsent-start-${fixture}`]);
  const reservation201=randomUUID();
  await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,
    charging_device_id,evse_id,connector_id,reservation_code,status,starts_at,ends_at,
    policy_snapshot,reservation_fee,currency)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,'CONFIRMED',now()-interval '5 minutes',
      now()+interval '30 minutes','{}'::jsonb,0,'INR')`,
  [reservation201,organization,customer,station,device201,extraEvse201,
    extraConnector201,`RES-${fixture}`]);
  await owner.query('UPDATE charging_sessions SET reservation_id=$1 WHERE id=$2',
    [reservation201,session201]);
  const timestamp201 = new Date().toISOString();
  const refusedStart201={
    eventType:'Started',timestamp:timestamp201,triggerReason:'RemoteStart',seqNo:0,
    transactionInfo:{transactionId:'tx-wrong-201',remoteStartId:78},evse:{id:2,connectorId:1},
    idToken:{idToken:authorizedToken,type:'Central'},
  };
  assertRefusedStart(await exchange(v201,[2,'wrong-remote-id-201','TransactionEvent',refusedStart201]));
  // E01.FR.12: a resent refused start gets the same schema-valid status, while the
  // internal reason stays in the single stored audit row and is never sent.
  const refusedAudit201=()=>owner.query(`SELECT message_id,processing_status,payload FROM charger_events
    WHERE charging_device_id=$1 AND action='TransactionEvent'
      AND payload->'frame'->'transactionInfo'->>'transactionId'='tx-wrong-201'`,[device201]);
  const refusedBefore201=(await refusedAudit201()).rows;
  assert.equal(refusedBefore201.length,1);
  assert.equal(refusedBefore201[0].processing_status,'REJECTED');
  assert.equal(typeof refusedBefore201[0].payload.response.diagnosticReason,'string');
  assertRefusedStart(await exchange(v201,[2,'wrong-remote-id-replay-201','TransactionEvent',refusedStart201]));
  assert.deepEqual((await refusedAudit201()).rows,refusedBefore201);
  const invalidStart201={
    eventType:'Started',timestamp:timestamp201,triggerReason:'RemoteStart',seqNo:0,
    transactionInfo:{transactionId:'tx-invalid-token-201',remoteStartId:77},
    evse:{id:2,connectorId:1},idToken:{idToken:'wrong-token',type:'Central'},
  };
  assert.deepEqual((await exchange(v201,[2,'invalid-token-start-201','TransactionEvent',
    invalidStart201]))[2],{idTokenInfo:{status:'Invalid'}});
  assert.deepEqual((await exchange(v201,[2,'invalid-token-replay-201','TransactionEvent',
    invalidStart201]))[2],{idTokenInfo:{status:'Invalid'}});
  assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
    [session201])).rows[0].status,'START_REQUESTED');
  const started201 = await exchange(v201,[2,'start-authorized-201','TransactionEvent',{
    eventType:'Started',timestamp:timestamp201,triggerReason:'RemoteStart',seqNo:0,
    transactionInfo:{transactionId:'tx-authorized-201',remoteStartId:77},evse:{id:2,connectorId:1},
    idToken:{idToken:authorizedToken,type:'Central'},
    meterValue:[{timestamp:timestamp201,sampledValue:[{value:100,context:'Transaction.Begin'}]}],
  }]);
  assert.equal(started201[0],3);
  assert.deepEqual(started201[2],{idTokenInfo:{status:'Accepted'}});
  assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
    [session201])).rows[0].status,'CHARGING');
  assert.equal((await owner.query('SELECT status FROM reservations WHERE id=$1',
    [reservation201])).rows[0].status,'ACTIVE');
  // Emulate a crash after physical evidence commits but before both charger
  // audit and sequence writes. The exact physical event repairs both.
  await owner.query(`DELETE FROM charger_events WHERE charging_device_id=$1
    AND message_id='start-authorized-201'`,[device201]);
  await owner.query(`DELETE FROM ocpp201_transaction_sequences
    WHERE charging_device_id=$1 AND transaction_id='tx-authorized-201'`,[device201]);
  assert.deepEqual((await exchange(v201,[2,'start-authorized-recovery-201',
    'TransactionEvent',{
      eventType:'Started',timestamp:timestamp201,triggerReason:'RemoteStart',seqNo:0,
      transactionInfo:{transactionId:'tx-authorized-201',remoteStartId:77},
      evse:{id:2,connectorId:1},idToken:{idToken:authorizedToken,type:'Central'},
      meterValue:[{timestamp:timestamp201,
        sampledValue:[{value:100,context:'Transaction.Begin'}]}],
    }]))[2],{idTokenInfo:{status:'Accepted'}});
  assert.equal((await owner.query(`SELECT last_seq_no FROM ocpp201_transaction_sequences
    WHERE charging_device_id=$1 AND transaction_id='tx-authorized-201'`,
  [device201])).rows[0].last_seq_no,0);
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM charging_session_events
    WHERE charging_session_id=$1 AND event_type='TRANSACTION_STARTED'`,[session201]))
    .rows[0].count,1);
  // Two connectors are active on the same physical charger. An Updated
  // frame without EVSE/connector must resolve by transaction ID first.
  const update201={
    eventType:'Updated',timestamp:new Date().toISOString(),
    triggerReason:'MeterValuePeriodic',seqNo:1,
    transactionInfo:{transactionId:'tx-authorized-201'},
    idToken:{idToken:authorizedToken,type:'Central'},
    meterValue:[{timestamp:new Date().toISOString(),
      sampledValue:[{value:900}]}],
  };
  const forward201={
    ...update201,seqNo:2,timestamp:new Date(Date.now()+500).toISOString(),
    meterValue:[{timestamp:new Date(Date.now()+500).toISOString(),
      sampledValue:[{value:1100}]}],
  };
  assert.equal((await exchange(v201,[2,'updated-forward-201','TransactionEvent',
    forward201]))[0],3);
  assert.equal((await exchange(v201,[2,'updated-wrong-port','TransactionEvent',{
    ...update201,evse:{id:1,connectorId:1},
  }]))[2],'PropertyConstraintViolation');
  assert.deepEqual((await exchange(v201,[2,'updated-missing-port','TransactionEvent',
    update201]))[2],{idTokenInfo:{status:'Accepted'}});
  assert.deepEqual((await exchange(v201,[2,'updated-replayed','TransactionEvent',
    update201]))[2],{idTokenInfo:{status:'Accepted'}});
  assert.equal((await exchange(v201,[2,'updated-reordered','TransactionEvent',
    Object.fromEntries(Object.entries(update201).reverse())]))[0],3);
  assert.equal((await exchange(v201,[2,'updated-conflicting-sequence','TransactionEvent',
    {...update201,meterValue:[{timestamp:update201.meterValue[0]!.timestamp,
      sampledValue:[{value:901}]}]}]))[2],'PropertyConstraintViolation');
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM meter_values
    WHERE charging_session_id=$1`,[session201])).rows[0].count,3);
  await owner.query("UPDATE charging_sessions SET status='START_REQUESTED' WHERE id=$1",
    [extra201Sessions[3]]);
  const contradictoryAt=new Date().toISOString();
  const contradictoryStart={
    eventType:'Started',timestamp:contradictoryAt,
    triggerReason:'RemoteStart',seqNo:0,
    transactionInfo:{transactionId:'tx-boundary-reject-201'},evse:{id:6,connectorId:1},
    idToken:{idToken:extra201Tokens[3]!,type:'Central'},
    meterValue:[{timestamp:contradictoryAt,
      sampledValue:[{value:1300,context:'Transaction.Begin'}]},
    {timestamp:contradictoryAt,
      sampledValue:[{value:1400,context:'Transaction.Begin'}]}],
  };
  assert.equal((await exchange(v201,[2,'conflicting-start-201','TransactionEvent',
    contradictoryStart]))[2],'PropertyConstraintViolation');
  assert.equal((await exchange(v201,[2,'conflicting-start-replay-201','TransactionEvent',
    contradictoryStart]))[2],'PropertyConstraintViolation');
  assert.equal((await owner.query(`SELECT status FROM charging_sessions WHERE id=$1`,
    [extra201Sessions[3]])).rows[0].status,'CHARGING');
  const interrupted201 = once(v201,'close');
  v201.terminate();
  await interrupted201;
  v201 = await opened(connect(identity201,'ocpp2.0.1'));
  const endPayload201 = {
    eventType:'Ended',timestamp:new Date(Date.now()+1000).toISOString(),
    triggerReason:'EVDeparted',seqNo:3,
    transactionInfo:{transactionId:'tx-authorized-201',stoppedReason:'EVDisconnected'},
    evse:{id:2,connectorId:1},
    meterValue:[{timestamp:new Date(Date.now()+1000).toISOString(),
      sampledValue:[{value:1350,context:'Transaction.End'}]}],
  };
  const ended201 = await exchange(v201,[2,'end-authorized-201','TransactionEvent',endPayload201]);
  assert.equal(ended201[0],3);
  const settled201 = (await owner.query(
    'SELECT status,energy_kwh::text AS energy FROM charging_sessions WHERE id=$1',
    [session201])).rows[0];
  assert.equal(settled201.status,'COMPLETED');
  assert.equal(Number(settled201.energy),1.25);
  assert.equal((await exchange(v201,[2,'end-replayed-201','TransactionEvent',endPayload201]))[0],3);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charging_session_events
    WHERE charging_session_id=$1 AND event_type='TRANSACTION_ENDED'`,[session201])).rows[0].n,1);
  assert.equal((await owner.query('SELECT status FROM reservations WHERE id=$1',
    [reservation201])).rows[0].status,'COMPLETED');
  // Optional fields are legitimately absent on some 2.0.1 chargers. The
  // persisted authorized session is unique; no unowned session is created.
  const meterlessSession=randomUUID();
  await owner.query(`INSERT INTO charging_sessions(
    id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,
    charging_token_id,authorization_id,status,start_source)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'START_REQUESTED','APP')`,
    [meterlessSession,organization,customer,station,device201,extraEvse201,
      extraConnector201,tokenId,auth201]);
  const optionalCommandId=randomUUID();
  await owner.query(`INSERT INTO charger_commands(id,organization_id,charging_device_id,
    charging_session_id,command_type,protocol_version,command_payload,status,
    idempotency_key,requested_at,expires_at,sent_at) VALUES($1,$2,$3,$4,'REMOTE_START',
    '2.0.1','{}','ACKNOWLEDGED',$5,now()-interval '5 seconds',
    now()+interval '1 minute',now()-interval '2 seconds')`,
  [optionalCommandId,organization,device201,meterlessSession,`optional-start-proof-${fixture}`]);
  const optionalSentAt=(await owner.query<{sent_at:Date}>(
    'SELECT sent_at FROM charger_commands WHERE id=$1',[optionalCommandId])).rows[0]!.sent_at;
  const optionalStartAt=new Date(optionalSentAt.getTime()+500);
  for(let attempt=0;attempt<120;attempt++){
    const passed=(await owner.query<{passed:boolean}>(
      "SELECT clock_timestamp()>=$1::timestamptz+interval '300 milliseconds' AS passed",
      [optionalStartAt])).rows[0]!.passed;
    if(passed)break;
    if(attempt===119)throw new Error('Disposable optional-start clock did not advance');
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  const optionalStart=await exchange(v201,[2,'optional-start-201','TransactionEvent',{
    eventType:'Started',timestamp:optionalStartAt.toISOString(),
    triggerReason:'CablePluggedIn',seqNo:0,
    transactionInfo:{transactionId:'tx-optional-201'},
  }]);
  assert.equal(optionalStart[0],3);
  assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
    [meterlessSession])).rows[0].status,'CHARGING');
  const optionalEndAt=new Date(optionalStartAt.getTime()+500);
  for(let attempt=0;attempt<120;attempt++){
    const passed=(await owner.query<{passed:boolean}>(
      "SELECT clock_timestamp()>=$1::timestamptz+interval '300 milliseconds' AS passed",
      [optionalEndAt])).rows[0]!.passed;
    if(passed)break;
    if(attempt===119)throw new Error('Disposable optional-end clock did not advance');
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  const optionalEndPayload={
    eventType:'Ended',timestamp:optionalEndAt.toISOString(),
    triggerReason:'EVDeparted',seqNo:1,
    transactionInfo:{transactionId:'tx-optional-201'},
  };
  const optionalEnd=await exchange(v201,[2,'optional-end-201','TransactionEvent',
    optionalEndPayload]);
  assert.equal(optionalEnd[0],3);
  const meterless=await owner.query(`SELECT status,start_meter_wh,end_meter_wh
    FROM charging_sessions WHERE id=$1`,[meterlessSession]);
  assert.equal(meterless.rows[0].status,'COMPLETED');
  assert.equal(meterless.rows[0].start_meter_wh,null);
  assert.equal(meterless.rows[0].end_meter_wh,null);
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM invoices
    WHERE charging_session_id=$1`,[meterlessSession])).rows[0].count,0);
  assert.equal((await exchange(v201,[2,'out-of-order-201','TransactionEvent',{
    eventType:'Updated',timestamp:new Date().toISOString(),
    triggerReason:'MeterValuePeriodic',seqNo:0,
    transactionInfo:{transactionId:'tx-optional-201'},
  }]))[2],'PropertyConstraintViolation');
  const protectedAudit=await owner.query(`SELECT action,payload FROM charger_events
    WHERE message_id IN ('start-authorized-16','stop-authorized-16',
      'optional-start-201','optional-end-201')`);
  assert.equal(protectedAudit.rows.length,4);
  for(const evt of protectedAudit.rows){
    assert.ok(evt.payload.fingerprint);
    assert.ok(!JSON.stringify(evt.payload).includes(authorizedToken));
  }
  console.log('PASS 2.0.1 meterless lifecycle, deferred billing and protected raw audits');


  // Unmatched Updated evidence is retained for later correlation, not billed.
  assert.equal((await exchange(v201,[2,'orphan-meter-201','TransactionEvent',{
    eventType:'Updated', timestamp:new Date().toISOString(), triggerReason:'MeterValuePeriodic',
    seqNo:1, transactionInfo:{transactionId:'orphan-transaction'},
    evse:{id:1,connectorId:1},
    meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:500}]}],
  }]))[0],3);
  assert.equal((await owner.query(`SELECT processing_status FROM charger_events
    WHERE charging_device_id=$1 AND message_id='orphan-meter-201'`,[device201]))
    .rows[0].processing_status,'PENDING');
  assert.equal((await exchange(v201,[2,'unhandled-start-201','TransactionEvent',{
    eventType:'Started', timestamp:new Date().toISOString(), triggerReason:'CablePluggedIn',
    seqNo:0, transactionInfo:{transactionId:'unhandled-transaction'}, evse:{id:1,connectorId:1},
  }]))[2],'PropertyConstraintViolation');
  assert.equal((await exchange(v201,[2,'bad-201','BootNotification',{
    chargePointVendor:'Fixture',chargePointModel:'Wrong Version',
  }]))[2],'FormatViolation');

  const outbound201 = once(v201,'message');
  const accepted201 = gateway.sendCommand(device201, '2.0.1', 'Reset', {type:'OnIdle'});
  const command201 = JSON.parse((await outbound201)[0].toString());
  assert.equal(command201[2],'Reset');
  assert.equal(command201[3].type,'OnIdle');
  v201.send(JSON.stringify([3,command201[1],{status:'Scheduled'}]));
  assert.deepEqual(await accepted201,{status:'Scheduled'});
  await assert.rejects(gateway.sendCommand(device201,'2.0.1','RemoteStartTransaction',{}),
    /not permitted/i);
  await assert.rejects(gateway.sendCommand(device201,'2.0.1','Reset',{type:'Soft'}),
    /schema/i);

  // Timeouts leave the physical outcome unknown; a bounded late reply is ignored.
  const timeoutFrame = once(v201,'message');
  const timedOut = gateway.sendCommand(device201,'2.0.1','Reset',{type:'Immediate'},60);
  const timeoutCommand = JSON.parse((await timeoutFrame)[0].toString());
  await assert.rejects(timedOut,/timed out/i);
  v201.send(JSON.stringify([3,timeoutCommand[1],{status:'Accepted'}]));
  assert.equal((await exchange(v201,[2,'heart-post-timeout','Heartbeat',{}]))[0],3);

  const events = await owner.query(`SELECT charging_device_id,action,message_id FROM charger_events
    WHERE charging_device_id IN ($1,$2) ORDER BY received_at`,[device16,device201]);
  assert.equal(events.rows.filter((row) => row.message_id === 'boot-16').length,1);
  assert.equal(events.rows.filter((row) => row.message_id === 'heart-16').length,1);
  assert.equal(events.rows.filter((row) => row.message_id === 'boot-201').length,1);
  assert.equal(events.rows.filter((row) => row.message_id === 'heart-201').length,1);
  const connectors = await owner.query(`SELECT id,current_status,last_status_at FROM connectors WHERE id IN ($1,$2)`,
    [connector16,connector201]);
  assert.equal(connectors.rows.find((row) => row.id === connector16)?.current_status,'AVAILABLE');
  assert.equal(connectors.rows.find((row) => row.id === connector201)?.current_status,'UNKNOWN');
  assert.ok(connectors.rows.every((row) => row.last_status_at));
  const history = await owner.query(`SELECT connector_id,status FROM connector_status_history
    WHERE connector_id IN ($1,$2)`,[connector16,connector201]);
  assert.equal(history.rows.filter((row) => row.connector_id === connector16).length,2);
  assert.equal(history.rows.filter((row) => row.connector_id === connector201).length,1);
  const devices = await owner.query(`SELECT connection_status,last_heartbeat_at FROM charging_devices WHERE id IN ($1,$2)`,
    [device16,device201]);
  assert.ok(devices.rows.every((row) => row.connection_status === 'CONNECTED' && row.last_heartbeat_at));
  const displaced = once(replay16,'close');
  const pendingFrame = once(replay16,'message');
  const pendingReplacement = gateway.sendCommand(device16,'1.6J','Reset',{type:'Soft'});
  // Attach the rejection handler *before* the replacement closes the old socket.
  const pendingReplacementAssertion = assert.rejects(pendingReplacement,/connection replaced/i);
  await pendingFrame;
  const replacement = await opened(connect(identity16,'ocpp1.6'));
  await pendingReplacementAssertion;
  await displaced;
  assert.equal((await exchange(replacement,[2,'heartbeat-reconnected','Heartbeat',{}]))[0],3);
  const v201Displaced=once(v201,'close');
  const resumed201=await opened(connect(identity201,'ocpp2.0.1'));
  await v201Displaced;
  assert.equal((await exchange(resumed201,[2,'replayed-after-reconnect-201',
    'TransactionEvent',update201]))[0],3);
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM meter_values
    WHERE charging_session_id=$1`,[session201])).rows[0].count,4);
  await owner.query("UPDATE charging_sessions SET status='START_REQUESTED' WHERE id=$1",
    [extra201Sessions[4]]);
  const skewStartedAt=new Date().toISOString();
  assert.equal((await exchange(resumed201,[2,'skew-start-201','TransactionEvent',{
    eventType:'Started',timestamp:skewStartedAt,triggerReason:'RemoteStart',seqNo:0,
    transactionInfo:{transactionId:'tx-skew-boundary-201'},evse:{id:7,connectorId:1},
    idToken:{idToken:extra201Tokens[4]!,type:'Central'},
  }]))[0],3);
  const skewEndedAt=new Date().toISOString();
  assert.equal((await exchange(resumed201,[2,'skew-end-201','TransactionEvent',{
    eventType:'Ended',timestamp:skewEndedAt,triggerReason:'EVDeparted',seqNo:1,
    transactionInfo:{transactionId:'tx-skew-boundary-201'},evse:{id:7,connectorId:1},
    meterValue:[{timestamp:new Date(Date.now()-60*60_000).toISOString(),
      sampledValue:[{value:2000,context:'Transaction.End'}]}],
  }]))[2],'PropertyConstraintViolation');
  const skewSession=(await owner.query(`SELECT status,energy_kwh FROM charging_sessions
    WHERE id=$1`,[extra201Sessions[4]])).rows[0];
  assert.equal(skewSession.status,'COMPLETED');
  assert.equal(skewSession.energy_kwh,null);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoices
    WHERE charging_session_id=$1`,[extra201Sessions[4]])).rows[0].n,0);
  await owner.query("UPDATE charging_sessions SET status='START_REQUESTED' WHERE id=$1",
    [extra201Sessions[5]]);
  const shortStartAt=new Date(Date.now()-4*60_000);
  const lateOpeningAt=new Date();
  const shortEndAt=new Date(Date.now()+2*60_000);
  const earlyClosingAt=new Date(Date.now()-2*60_000);
  assert.equal((await exchange(resumed201,[2,'chronology-start-201','TransactionEvent',{
    eventType:'Started',timestamp:shortStartAt.toISOString(),triggerReason:'RemoteStart',seqNo:0,
    transactionInfo:{transactionId:'tx-chronology-201'},evse:{id:8,connectorId:1},
    idToken:{idToken:extra201Tokens[5]!,type:'Central'},
    meterValue:[{timestamp:lateOpeningAt.toISOString(),
      sampledValue:[{value:1000,context:'Transaction.Begin'}]}],
  }]))[0],3);
  assert.equal((await exchange(resumed201,[2,'chronology-end-201','TransactionEvent',{
    eventType:'Ended',timestamp:shortEndAt.toISOString(),triggerReason:'EVDeparted',seqNo:1,
    transactionInfo:{transactionId:'tx-chronology-201'},evse:{id:8,connectorId:1},
    meterValue:[{timestamp:earlyClosingAt.toISOString(),
      sampledValue:[{value:2000,context:'Transaction.End'}]}],
  }]))[2],'PropertyConstraintViolation');
  const chronology=(await owner.query(`SELECT status,energy_kwh FROM charging_sessions
    WHERE id=$1`,[extra201Sessions[5]])).rows[0];
  assert.equal(chronology.status,'COMPLETED');
  assert.equal(chronology.energy_kwh,null);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoices
    WHERE charging_session_id=$1`,[extra201Sessions[5]])).rows[0].n,0);
  console.log('PASS 2.0.1 multi-connector Updated correlation, duplicate replay and reconnect');
  await runCertificationCases({app,owner,url,fixture,organization,station,adminId,opened,exchange});
  await runMultiConnectorCases({app,owner,url,fixture,station,adminId,opened,exchange});
  const forceEvse=randomUUID(),forceConnector=randomUUID(),forceBooking=randomUUID();
  const forceSession=randomUUID(),forceTransaction=`tx-force-201-${fixture}`;
  await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,
    evse_uid,evse_numeric_id,status) VALUES($1,$2,$3,$4,'force-201',9,'AVAILABLE')`,
  [forceEvse,organization,station,device201]);
  await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,
    evse_id,connector_number,connector_standard,power_type,current_status,last_status_at)
    VALUES($1,$2,$3,$4,$5,1,'IEC_62196_T2','AC_3_PHASE','AVAILABLE',now())`,
  [forceConnector,organization,station,device201,forceEvse]);
  await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,
    charging_device_id,evse_id,connector_id,reservation_code,status,starts_at,ends_at,
    policy_snapshot,reservation_fee,currency)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,'ACTIVE',
      now()-interval '10 minutes',now()+interval '10 minutes','{}',0,'INR')`,
  [forceBooking,organization,customer,station,device201,forceEvse,forceConnector,
    `force-201-${fixture}`]);
  await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
    charging_device_id,evse_id,connector_id,reservation_id,status,start_source,
    protocol_transaction_id,started_at,start_meter_wh)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,'CHARGING','APP',$9,
      now()-interval '10 minutes',100)`,
  [forceSession,organization,customer,station,device201,forceEvse,forceConnector,
    forceBooking,forceTransaction]);
  await owner.query(`UPDATE charging_devices SET last_heartbeat_at=now()
    WHERE id=$1`,[device201]);
  assert.equal((await app.get(StaffControlsService).forceClose(adminId,forceSession,
    'Fresh Available after physical stop')).status,'FAILED');
  const forceUpdated={eventType:'Updated',timestamp:new Date().toISOString(),
    triggerReason:'MeterValuePeriodic',seqNo:1,
    transactionInfo:{transactionId:forceTransaction},evse:{id:9,connectorId:1}};
  const forceFrames=[
    ['force-meter-201',{...forceUpdated,meterValue:[{
      timestamp:new Date().toISOString(),sampledValue:[{value:150}]}]}],
    ['force-meterless-201',{...forceUpdated,seqNo:2}],
    ['force-ended-201',{eventType:'Ended',timestamp:new Date().toISOString(),
      triggerReason:'EVDeparted',seqNo:3,
      transactionInfo:{transactionId:forceTransaction},evse:{id:9,connectorId:1}}],
  ] as const;
  for(const [messageId,payload] of forceFrames){
    assert.deepEqual(await exchange(resumed201,[2,messageId,'TransactionEvent',payload]),
      [3,messageId,{}]);
  }
  const forcedEvidence=await owner.query(`SELECT message_id,processing_status
    FROM charger_events WHERE charging_device_id=$1 AND action='TransactionEvent'
      AND message_id=ANY($2::text[]) ORDER BY message_id`,
  [device201,forceFrames.map(frame=>frame[0])]);
  assert.deepEqual(forcedEvidence.rows,forceFrames.map(frame=>({message_id:frame[0],
    processing_status:'PROCESSED'})).sort((a,b)=>a.message_id.localeCompare(b.message_id)));
  const forceState=await owner.query(`SELECT s.status,s.failure_code,
    s.start_meter_wh::text AS start_meter_wh,s.end_meter_wh,
    r.status AS reservation_status,
    (SELECT count(*)::int FROM meter_values WHERE charging_session_id=s.id) AS meters,
    (SELECT count(*)::int FROM invoices WHERE charging_session_id=s.id) AS invoices
    FROM charging_sessions s JOIN reservations r ON r.id=s.reservation_id WHERE s.id=$1`,
  [forceSession]);
  assert.deepEqual(forceState.rows[0],{status:'FAILED',failure_code:'OPERATOR_FORCE_CLOSED',
    start_meter_wh:'100.000000',end_meter_wh:null,reservation_status:'COMPLETED',
    meters:0,invoices:0});
  console.log('PASS late 2.0.1 metered Updated, meterless Updated and Ended after force-close');

  // Charger clock differs from the server. Start times are offsets from the server's own
  // authorized_at, so the 5-minute limit is tested exactly whatever the machine load.
  const { ChargingInvoiceAccrualService } =
    await import('../dist/modules/charging/charging-invoice-accrual.service.js');
  const minute=60_000,behind=-4*minute-50_000,ahead=4*minute+50_000;
  let clockSerial=0;
  for(const version of ['1.6J','2.0.1'] as const){
    const v16=version==='1.6J';
    /** A commissioned charger with its own customer, whose clock is `offset` ms from ours. */
    const clockUnit=async(offset:number)=>{
      const tag=`clock-${++clockSerial}-${fixture}`,user=randomUUID();
      await owner.query("INSERT INTO users(id,first_name,email,status) VALUES($1,'Clock',$2,'ACTIVE')",
        [user,`${tag}@example.test`]);
      const device=await config.provisionCharger(adminId,{stationId:station,identity:tag,protocolVersion:version});
      const evse=await config.addEvse(adminId,device.id,{evseUid:tag,numericId:1});
      const connector=await config.addConnector(adminId,device.id,{evseId:evse.id,connectorNumber:1,
        standard:'CHADEMO',powerType:'DC'});
      await config.commissionCharger(adminId,device.id);
      for(const capabilityKey of ['remoteStart','remoteStop','reserveNow','cancelReservation'])
        await config.capability(adminId,device.id,{capabilityKey,isSupported:true});
      const ws=await opened(connect(tag,v16?'ocpp1.6':'ocpp2.0.1',device.password));
      const calls:Array<[string,Record<string,unknown>]>=[];
      ws.on('message',(raw:WebSocket.RawData)=>{
        const [type,id,action,payload]=JSON.parse(raw.toString()) as [number,string,string,Record<string,unknown>];
        if(type!==2||!/Start|Reserve/.test(action))return;
        calls.push([action,payload]);
        ws.send(JSON.stringify([3,id,{status:'Accepted'}]));
      });
      const unit={offset,seq:0,transaction:`tx-${tag}` as string|number,ws,user,evse:evse.id,
        connector:connector.id};
      const at=()=>new Date(Date.now()+unit.offset).toISOString();
      const send=async(action:string,payload:unknown)=>{
        await new Promise(resolve=>setTimeout(resolve,10));
        return exchange(ws,[2,`${tag}-${++clockSerial}`,action,payload]);
      };
      const status=async(state:string,connectorId=1,timestamp=at())=>(await send('StatusNotification',v16
        ?{connectorId,status:state,errorCode:state==='Faulted'?'GroundFailure':'NoError',timestamp}
        :{evseId:1,connectorId,connectorStatus:state,timestamp}))[0]===3;
      /** The connector's stored state, then what customers see on the station and in the search. */
      const shown=async()=>{
        const query=new StationListQueryDto();
        Object.assign(query,{availability:'AVAILABLE',connectorStandard:'CHADEMO'});
        const stations=app.get(StationsService);
        return [(await owner.query('SELECT current_status FROM connectors WHERE id=$1',
          [connector.id])).rows[0].current_status,
        (await stations.chargers(station)).find(row=>row.id===device.id)!.evses[0]!.connectors[0]!.status,
        (await stations.list(query)).data.some(row=>row.id===station)];
      };
      const deliver=async(idempotencyKey:string)=>{
        const command=(await owner.query('SELECT id FROM charger_commands WHERE idempotency_key LIKE $1',
          [`%${idempotencyKey}`])).rows[0].id as string;
        await app.get(OcppCommandOutbox).dispatch(command);
        for(let attempt=0;(await owner.query('SELECT status FROM charger_commands WHERE id=$1',
          [command])).rows[0].status!=='ACKNOWLEDGED';attempt++){
          assert.ok(attempt<200,`${tag} command was not acknowledged`);
          await new Promise(resolve=>setTimeout(resolve,25));
        }
        return calls.at(-1)![1];
      };
      const request=async()=>{
        const idempotencyKey=`${tag}-${++clockSerial}`;
        const {sessionId}=await app.get(OcppCustomerStartService).requestStart(user,
          {connectorId:connector.id,idempotencyKey});
        const call=await deliver(idempotencyKey);
        const authorizedAt=(await owner.query(`SELECT a.authorized_at FROM charging_authorizations a
          JOIN charging_sessions s ON s.authorization_id=a.id WHERE s.id=$1`,[sessionId])).rows[0].authorized_at as Date;
        return {sessionId,call,startAt:new Date(authorizedAt.getTime()+unit.offset).toISOString()};
      };
      const start=async({call,startAt}:Awaited<ReturnType<typeof request>>)=>{
        const reply=(await send(v16?'StartTransaction':'TransactionEvent',v16
          ?{connectorId:1,idTag:call.idTag,meterStart:1000,timestamp:startAt}
          :{eventType:'Started',timestamp:startAt,triggerReason:'RemoteStart',seqNo:unit.seq++,
            transactionInfo:{transactionId:unit.transaction,remoteStartId:call.remoteStartId},
            evse:{id:1,connectorId:1},idToken:call.idToken,meterValue:[{timestamp:startAt,
              sampledValue:[{value:1000,context:'Transaction.Begin'}]}]}))[2] as
          {transactionId?:number;idTagInfo?:{status:string};idTokenInfo?:{status:string}};
        if(v16)unit.transaction=reply.transactionId!;
        return (reply.idTagInfo??reply.idTokenInfo)?.status;
      };
      /** Stops at 2000 Wh and returns the settled session and its issued invoice. */
      const finish=async(sessionId:string)=>{
        const time=at();
        assert.equal((await send(v16?'StopTransaction':'TransactionEvent',v16
          ?{transactionId:unit.transaction,meterStop:2000,timestamp:time}
          :{eventType:'Ended',timestamp:time,triggerReason:'RemoteStop',seqNo:unit.seq++,
            transactionInfo:{transactionId:unit.transaction},evse:{id:1,connectorId:1},
            meterValue:[{timestamp:time,sampledValue:[{value:2000,context:'Transaction.End'}]}]}))[0],3);
        await app.get(ChargingInvoiceAccrualService,{strict:false}).accrue(sessionId);
        return (await owner.query(`SELECT s.status,s.energy_kwh::float AS kwh,i.status AS invoice,
          i.grand_total::float AS total FROM charging_sessions s JOIN invoices i ON i.charging_session_id=s.id
          WHERE s.id=$1`,[sessionId])).rows;
      };
      for(let attempt=0;(await owner.query('SELECT connection_status FROM charging_devices WHERE id=$1',
        [device.id])).rows[0].connection_status!=='CONNECTED';attempt++){
        assert.ok(attempt<200,`${tag} connection was not recorded`);
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      // As in the certification cases: the Docker database clock can step backwards.
      await owner.query(`UPDATE charging_devices SET last_connected_at=last_connected_at-interval '1 minute'
        WHERE id=$1`,[device.id]);
      assert.equal((await send('BootNotification',v16?{chargePointVendor:'Fixture',chargePointModel:'Clock'}
        :{chargingStation:{vendorName:'Fixture',model:'Clock'},reason:'PowerUp'}))[0],3);
      return Object.assign(unit,{send,status,shown,deliver,request,start,finish});
    };
    const available=['AVAILABLE','AVAILABLE',true];
    const billed=[{status:'COMPLETED',kwh:1,invoice:'ISSUED',total:10}];
    const sessionState=async(id:string)=>(await owner.query(
      'SELECT status FROM charging_sessions WHERE id=$1',[id])).rows[0].status;

    for(const offset of [behind,ahead]){
      const unit=await clockUnit(offset);
      assert.equal(await unit.status('Available'),true);
      assert.deepEqual(await unit.shown(),available);
      const started=await unit.request();
      assert.equal(await unit.start(started),'Accepted',`${version} ${offset}`);
      assert.deepEqual(await unit.finish(started.sessionId),billed);
      assert.equal(await unit.status('Available'),true);
      assert.deepEqual(await unit.shown(),available);
      unit.ws.terminate();
    }
    { // Beyond the limit: behind refuses the start, ahead refuses the status.
      const unit=await clockUnit(behind-20_000);
      assert.equal(await unit.status('Available'),true);
      const started=await unit.request();
      assert.equal(await unit.start(started),'Invalid');
      assert.equal(await sessionState(started.sessionId),'START_REQUESTED');
      unit.offset=ahead+20_000;
      assert.equal(await unit.status('Faulted'),false);
      unit.ws.terminate();
    }
    console.log(`PASS ${version} charger clock within 5 minutes starts and bills; beyond it is refused`);

    { // Tolerance never extends an expiry.
      const unit=await clockUnit(-4*minute);
      await unit.status('Available');
      const started=await unit.request();
      await owner.query(`UPDATE charging_tokens SET valid_from=$2::timestamptz-interval '1 hour',
        valid_until=$2::timestamptz-interval '1 second'
        WHERE id=(SELECT charging_token_id FROM charging_sessions WHERE id=$1)`,
      [started.sessionId,started.startAt]);
      assert.equal(await unit.start(started),'Invalid');
      assert.equal(await sessionState(started.sessionId),'START_REQUESTED');
      unit.ws.terminate();
    }
    if(!v16){ // Without a token or remoteStartId, an earlier start is another transaction.
      const unit=await clockUnit(-minute);
      await unit.status('Available');
      const {sessionId,startAt}=await unit.request();
      assert.equal((await unit.send('TransactionEvent',{eventType:'Started',timestamp:startAt,
        triggerReason:'CablePluggedIn',seqNo:0,transactionInfo:{transactionId:unit.transaction},
        evse:{id:1,connectorId:1}}))[2],'PropertyConstraintViolation');
      assert.equal(await sessionState(sessionId),'START_REQUESTED');
      unit.ws.terminate();
    }
    { // A start on a booking.
      const unit=await clockUnit(-4*minute);
      await unit.status('Available');
      const startsAt=Math.ceil((Date.now()+20_000)/(5*minute))*5*minute;
      const booking=await app.get(ReservationsService).create(unit.user,{evseId:unit.evse,
        startsAt:new Date(startsAt).toISOString(),endsAt:new Date(startsAt+5*minute).toISOString(),
        idempotencyKey:`clock-booking-${++clockSerial}-${fixture}`});
      await unit.deliver(`RESERVE:${booking.id}`);
      await owner.query("UPDATE reservations SET starts_at=now()-interval '10 seconds' WHERE id=$1",
        [booking.id]);
      const started=await unit.request();
      assert.equal(await unit.start(started),'Accepted');
      assert.deepEqual(await unit.finish(started.sessionId),billed);
      assert.equal((await owner.query('SELECT status FROM reservations WHERE id=$1',
        [booking.id])).rows[0].status,'COMPLETED');
      unit.ws.terminate();
    }
    console.log(`PASS ${version} charger clock behind: booking starts; expired${v16?'':' or uncorrelated'} start is refused`);

    { // Charger time orders statuses: a late Available never clears a newer fault.
      const unit=await clockUnit(4*minute);
      const refused=()=>assert.rejects(unit.request(),{code:'CONNECTOR_UNAVAILABLE'});
      const faulted=['FAULTED','FAULTED',false];
      const late=(ms:number)=>new Date(Date.now()+4*minute-ms).toISOString();
      await unit.status('Available');
      assert.equal(await unit.status('Faulted'),true);
      assert.deepEqual(await unit.shown(),faulted);
      for(const ms of [10_000,4*minute]){
        await unit.status('Available',1,late(ms));
        assert.deepEqual(await unit.shown(),faulted);
      }
      await refused();
      await unit.status('Available');
      assert.deepEqual(await unit.shown(),available);
      // An equal time cannot replace the first status either.
      const same=new Date(Date.now()+unit.offset).toISOString();
      await unit.status(v16?'Charging':'Occupied',1,same);
      await unit.status('Available',1,same);
      assert.equal((await unit.shown())[0],v16?'CHARGING':'UNKNOWN');
      // A fault wins at an equal time, in whichever order the two arrive.
      for(const order of [['Faulted','Available'],['Available','Faulted']]){
        await unit.status('Available');
        assert.deepEqual(await unit.shown(),available);
        const tied=new Date(Date.now()+unit.offset).toISOString();
        for(const state of order)await unit.status(state,1,tied);
        assert.deepEqual(await unit.shown(),faulted,`connector ${order.join()}`);
        await refused();
      }
      await unit.status('Available');
      if(v16){
        await unit.status('Faulted',0);
        for(const ms of [10_000,4*minute])await unit.status('Available',0,late(ms));
        assert.deepEqual(await unit.shown(),['AVAILABLE','UNKNOWN',false]);
        await refused();
        for(const order of [['Faulted','Available'],['Available','Faulted']]){
          await unit.status('Available',0);
          assert.deepEqual(await unit.shown(),available);
          const tied=new Date(Date.now()+unit.offset).toISOString();
          for(const state of order)await unit.status(state,0,tied);
          assert.deepEqual(await unit.shown(),['AVAILABLE','UNKNOWN',false],order.join());
          await refused();
        }
        await unit.status('Available',0);
        assert.deepEqual(await unit.shown(),available);
      }
      // Once the clock is corrected a fault applies at once, and still only a newer time clears it.
      unit.offset=0;
      if(v16){
        await unit.status('Faulted',0);
        await unit.status('Available',0,late(10_000));
        assert.deepEqual(await unit.shown(),['AVAILABLE','UNKNOWN',false]);
        await refused();
      }
      await unit.status('Faulted');
      await unit.status('Available',1,late(10_000));
      assert.deepEqual(await unit.shown(),v16?['FAULTED','UNKNOWN',false]:faulted);
      await refused();
      unit.ws.terminate();
    }
    console.log(`PASS ${version} late Available never clears a newer fault, before or after a clock correction`);

    { // A corrected clock must not block the charger: the held status is requested again.
      const unit=await clockUnit(12_000);
      await unit.status('Available');
      if(v16)await unit.status('Faulted',0);
      await unit.status('Faulted');
      unit.offset=0;
      const asked:unknown[]=[];
      unit.ws.on('message',(raw:WebSocket.RawData)=>{
        const [type,id,action,payload]=JSON.parse(raw.toString()) as [number,string,string,{connectorId?:number}];
        if(type!==2||action!=='TriggerMessage')return;
        asked.push(payload);
        unit.ws.send(JSON.stringify([3,id,{status:'Accepted'}]));
        void unit.status('Available',v16?payload.connectorId??0:1);
      });
      if(v16)await unit.status('Available',0);
      await unit.status('Available');
      assert.deepEqual(await unit.shown(),v16?['FAULTED','UNKNOWN',false]:['FAULTED','FAULTED',false]);
      for(let attempt=0;!isDeepStrictEqual(await unit.shown(),available);attempt++){
        assert.ok(attempt<100,`${version} status was not recovered`);
        await new Promise(resolve=>setTimeout(resolve,250));
      }
      assert.deepEqual(asked,v16?[{requestedMessage:'StatusNotification'},
        {requestedMessage:'StatusNotification',connectorId:1}]:
        [{requestedMessage:'StatusNotification',evse:{id:1,connectorId:1}}]);
      const started=await unit.request();
      assert.equal(await unit.start(started),'Accepted');
      assert.deepEqual(await unit.finish(started.sessionId),billed);
      unit.ws.terminate();
    }
    console.log(`PASS ${version} status held behind a corrected clock is requested once and charging resumes`);

    for(const target of v16?[0,1]:[1]){ // A tie is settled by asking the charger, not by guessing.
      const unit=await clockUnit(0);
      await unit.status('Available');
      let asked=0;
      unit.ws.on('message',(raw:WebSocket.RawData)=>{
        const [type,id,action]=JSON.parse(raw.toString()) as [number,string,string];
        if(type!==2||action!=='TriggerMessage')return;
        asked++;
        unit.ws.send(JSON.stringify([3,id,{status:'Accepted'}]));
        void unit.status('Available',target);
      });
      const tied=new Date().toISOString();
      await unit.status('Faulted',target,tied);
      await unit.status('Available',target,tied);
      assert.deepEqual(await unit.shown(),target?['FAULTED','FAULTED',false]:
        ['AVAILABLE','UNKNOWN',false]);
      for(let attempt=0;!isDeepStrictEqual(await unit.shown(),available);attempt++){
        assert.ok(attempt<40,'Tied status was not recovered');
        await new Promise(resolve=>setTimeout(resolve,250));
      }
      assert.equal(asked,1);
      unit.ws.terminate();
    }
    console.log(`PASS ${version} fault wins an equal timestamp until the charger reports again`);

    // Without TriggerMessage support there is no fresh evidence, so the charger stays blocked
    // until it reports a newer status itself.
    await Promise.all((['Rejected','NotImplemented','CALLERROR','silent'] as const).map(async(answer,index)=>{
      await new Promise(resolve=>setTimeout(resolve,index*300));
      const unit=await clockUnit(3_000);
      let asked=0;
      unit.ws.on('message',(raw:WebSocket.RawData)=>{
        const [type,id,action]=JSON.parse(raw.toString()) as [number,string,string];
        if(type!==2||action!=='TriggerMessage')return;
        asked++;
        if(answer==='CALLERROR')unit.ws.send(JSON.stringify([4,id,'NotImplemented','',{}]));
        else if(answer!=='silent')unit.ws.send(JSON.stringify([3,id,{status:answer}]));
      });
      const targets=v16?[1,0]:[1];
      for(const target of targets)await unit.status('Available',target);
      for(const target of targets)await unit.status('Faulted',target);
      unit.offset=0;
      for(const target of targets)await unit.status('Available',target);
      const blocked=v16?['FAULTED','UNKNOWN',false]:['FAULTED','FAULTED',false];
      for(let attempt=0;asked<targets.length;attempt++){
        assert.ok(attempt<100,`${version} ${answer}: current status was not requested`);
        await new Promise(resolve=>setTimeout(resolve,250));
      }
      await new Promise(resolve=>setTimeout(resolve,1_000));
      assert.deepEqual((await unit.shown()).slice(0,2),blocked.slice(0,2),answer);
      await assert.rejects(unit.request(),{code:'CONNECTOR_UNAVAILABLE'});
      for(const target of targets)await unit.status('Available',target);
      assert.deepEqual((await unit.shown()).slice(0,2),available.slice(0,2),answer);
      const started=await unit.request();
      assert.equal(await unit.start(started),'Accepted',answer);
      assert.deepEqual(await unit.finish(started.sessionId),billed);
      assert.equal(asked,targets.length,answer);
      unit.ws.terminate();
    }));
    console.log(`PASS ${version} charger without TriggerMessage stays blocked until it reports a newer status`);
  }
  const closed = Promise.all([once(replacement,'close'),once(resumed201,'close')]);
  replacement.close(); resumed201.close();
  await closed;
  const binary = await opened(connect(identity16,'ocpp1.6'));
  const binaryClosed = once(binary,'close');
  binary.send(Buffer.from(JSON.stringify([2,'binary','Heartbeat',{}])));
  assert.equal((await binaryClosed)[0],1003);
  const malformed = await opened(connect(identity16,'ocpp1.6'));
  const malformedClosed = once(malformed,'close');
  malformed.send('{invalid');
  assert.equal((await malformedClosed)[0],1002);
  const oversized = await opened(connect(identity16,'ocpp1.6'));
  const oversizedClosed = once(oversized,'close');
  oversized.send('x'.repeat(65 * 1024));
  assert.equal((await oversizedClosed)[0],1009);
  await app.close();
  appClosed = true;
  const disconnected = await owner.query(`SELECT connection_status FROM charging_devices WHERE id IN ($1,$2)`,
    [device16,device201]);
  assert.ok(disconnected.rows.every((row) => row.connection_status === 'DISCONNECTED'));
  console.log('PASS: authenticated OCPP 1.6J/2.0.1 boot, heartbeat, connector status, reconnect, frame rejection and persisted evidence');
} catch (error) {
  console.error('OCPP disposable verification failed:', error);
  throw error;
} finally {
  if (!appClosed) await app.close();
  await owner.end();
}
