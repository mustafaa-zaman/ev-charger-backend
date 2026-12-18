// Real WebSocket frames against a freshly migrated, disposable database only.
import 'dotenv/config';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import pg from 'pg';
import WebSocket from 'ws';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { makeStationCertificates } from './ocpp-certificate-fixture.js';
import { verifyReusedMessageIds } from './ocpp-message-id-reuse.js';
import { hashChargerPassword, verifyChargerPassword } from '../src/modules/ocpp/charger-password.js';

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
await owner.query(`INSERT INTO charging_session_events(id,organization_id,
  charging_session_id,event_type,previous_status,new_status,source,occurred_at,event_data)
  SELECT gen_random_uuid(),s.organization_id,s.id,'TRANSACTION_STARTED',
    'START_REQUESTED','CHARGING',CASE WHEN s.id=$1 THEN 'OCPP_1_6J' ELSE 'OCPP_2_0_1' END,
    s.started_at,jsonb_build_object('eventKey','fixture-opening-'||s.id::text,
      'type','TRANSACTION_STARTED','protocolTransactionId',s.protocol_transaction_id,
      'meterWh','0','meterLocation','Outlet')
  FROM charging_sessions s WHERE s.id IN ($1,$2)`,[activeSession16,activeSession201]);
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
process.env.OCPP_PUBLIC_WSS_BASE_URL = 'wss://ocpp-fixture.example.test';
const meterKey = generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const publicKeySpkiBase64 = meterKey.publicKey.export({type:'spki',format:'der'}).toString('base64');
const fixtureMeterSerial = 'fixture-certified-meter';
process.env.OCPP_OCMF_TRUST = JSON.stringify([device16,device201].map(deviceId => ({
  deviceId, meterSerial:fixtureMeterSerial, publicKeySpkiBase64,
  connectorId:deviceId===device16?extraConnector16:extraConnector201,
})));
function fixtureSignedMeter(start:number,end:number,startedAt:Date,endedAt:Date,withPublicKey=false) {
  const tm=(t:Date)=>t.toISOString().replace('.',',').replace('Z','+0000 R');
  const payload = JSON.stringify({FV:'1.0',MS:fixtureMeterSerial,PG:'T1',IS:true,
    IT:'CENTRAL',ID:authorizedToken,
    RD:[{TX:'B',RV:start,RI:'1-b:1.8.0',RU:'Wh',TM:tm(startedAt),ST:'G'},
      {TX:'E',RV:end,TM:tm(endedAt)}]});
  const signature = sign('sha256',Buffer.from(payload),meterKey.privateKey).toString('hex');
  const publicKey = withPublicKey ? Buffer.from(`oca:base64:asn1:${publicKeySpkiBase64}`).toString('base64') : '';
  return {encodingMethod:'OCMF',signingMethod:'',publicKey,signedMeterData:Buffer.from(
    `OCMF|${payload}|${JSON.stringify({SA:'ECDSA-secp256r1-SHA256',SD:signature})}`).toString('base64')};
}
const operatorFixtures=Object.fromEntries((['1.6J','2.0.1'] as const).map(version=>{
  const name=`operator-${version}-${fixture}`;
  return [version,{name,id:randomUUID(),...makeStationCertificates(name)}];
}));
process.env.OCPP_OPERATOR_ARTIFACTS=JSON.stringify(Object.fromEntries(Object.entries(operatorFixtures)
  .flatMap(([version,b])=>[
    [`fw-${version.replaceAll('.','')}`,{deviceId:b.id,location:'https://firmware.example.test/approved.bin',
      signingCertificate:b.leaf,signature:b.signature}],
    [`log-${version.replaceAll('.','')}`,{deviceId:b.id,location:'https://logs.example.test/upload?ticket=private-fixture-url'}],
    [`diagnostics-${version.replaceAll('.','')}`,{deviceId:b.id,location:'https://logs.example.test/private-fixture-url/'}],
    [`expired-diagnostics-${version.replaceAll('.','')}`,{deviceId:b.id,
      location:'https://logs.example.test/expired-fixture-url/',expiresAt:'2099-01-01T00:00:00Z'}],
    [`cert-${version.replaceAll('.','')}`,{deviceId:b.id,certificateChain:b.leaf+b.root}],
    [`root-${version.replaceAll('.','')}`,{deviceId:b.id,certificate:b.root}],
  ])));
const { AppModule } = await import('../dist/app.module.js');
const { OcppGatewayService } = await import('../dist/modules/ocpp/ocpp-gateway.service.js');
const { OcppLifecycleService } = await import('../dist/modules/ocpp/ocpp-lifecycle.service.js');
const { ChargingReconciliationService } =
  await import('../dist/modules/charging/charging-reconciliation.service.js');
const { OcppAdmissionState } = await import('../dist/modules/ocpp/ocpp-admission-state.js');
const { PrismaService } = await import('../dist/database/prisma.service.js');
const { AdminConfigurationService } = await import('../dist/modules/admin/admin-configuration.service.js');
const { AdminReadService } = await import('../dist/modules/admin/admin-read.service.js');
const { AdminActionsService } = await import('../dist/modules/admin/admin-actions.service.js');
const { ChargingEvidenceStore } = await import('../dist/modules/charging/charging-evidence.store.js');
const { connectorStartEligible } = await import('../dist/modules/ocpp/connector-start-eligibility.js');
const { ChargingService } = await import('../dist/modules/charging/charging.service.js');
const { StationsService } = await import('../dist/modules/stations/stations.service.js');
const { StationListQueryDto } = await import('../dist/modules/stations/stations.dto.js');
const { ReservationsService } = await import('../dist/modules/reservations/reservations.service.js');
const { OcppCustomerStartService } = await import('../dist/modules/ocpp/ocpp-customer-start.service.js');
const { OcppCustomerStopService } = await import('../dist/modules/ocpp/ocpp-customer-stop.service.js');
const { OcppPendingStartService } = await import('../dist/modules/ocpp/ocpp-pending-start.service.js');
const { OcppOperationsService } = await import('../dist/modules/ocpp/ocpp-operations.service.js');
const { OcppOperatorService } = await import('../dist/modules/ocpp/ocpp-operator.service.js');
const { OcppCommandOutbox, encryptToken } = await import('../dist/modules/ocpp/ocpp-command-outbox.service.js');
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
const inventoryRequestsSeen=new WeakMap<WebSocket,{requestId:number;reportBase:string}>();

function connect(name: string, protocol: string, secret: string|Buffer = fixtureSecret) {
  const bytes=typeof secret==='string'?Buffer.from(secret):secret;
  const authorization = 'Basic ' + Buffer.concat([Buffer.from(name+':'),bytes]).toString('base64');
  const ws = new WebSocket(`${url}/ocpp/${name}`, protocol, { headers: { authorization } });
  return ws;
}
type DiscoveryRequest={key?:string[];
  getVariableData?:Array<{component:{name:string};variable:{name:string}}>};
function isTimeoutDiscovery(action:unknown,request:DiscoveryRequest):boolean{
  const timeoutVariable=request.getVariableData?.[0];
  return action==='GetConfiguration'
    ?request.key?.length===1&&request.key[0]==='ConnectionTimeOut'
    :action==='GetVariables'&&request.getVariableData?.length===1&&
      timeoutVariable?.component.name==='TxCtrlr'&&timeoutVariable.variable.name==='EVConnectionTimeout';
}
/** The gateway sends its own timeout-discovery and inventory CALLs shortly
 * after a connection is accepted, at a time that depends on scheduling. opened()
 * answers them, so a test waiting for an operator CALL must not take one of them
 * as "the next message". Every other frame, and its content, is still asserted. */
function nextOperatorFrame(ws:WebSocket):Promise<[WebSocket.RawData]>{
  return new Promise((resolve,reject)=>{
    const cleanup=()=>{clearTimeout(timer);ws.off('message',listener);};
    const timer=setTimeout(()=>{cleanup();reject(new Error('No operator frame within 5 s'));},5_000);
    const listener=(raw:WebSocket.RawData)=>{
      const frame=JSON.parse(raw.toString()) as unknown[];
      if(frame[0]===2&&(frame[2]==='GetBaseReport'||
          isTimeoutDiscovery(frame[2],frame[3] as DiscoveryRequest)))return;
      cleanup();resolve([raw]);
    };
    ws.on('message',listener);
  });
}
/** A refused transaction start is answered (1.6 §4.8, 2.0.1 E01.FR.12) and never accepted. */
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
async function opened(ws: WebSocket): Promise<WebSocket> {
  await once(ws,'open');
  ws.on('message',(raw:WebSocket.RawData)=>{
    const incoming=JSON.parse(raw.toString()) as unknown[];
    if(incoming[0]!==2 || typeof incoming[1]!=='string')return;
    const action=incoming[2];
    if(action==='GetBaseReport'){
      inventoryRequestsSeen.set(ws,incoming[3] as {requestId:number;reportBase:string});
      ws.send(JSON.stringify([3,incoming[1],{status:'Accepted'}]));
      return;
    }
    if(action!=='GetConfiguration' && action!=='GetVariables')return;
    const request=incoming[3] as {key?:string[];
      getVariableData?:Array<{component:{name:string};variable:{name:string}}>};
    if(!isTimeoutDiscovery(action,request))return;
    configQueriesSeen.set(ws,(configQueriesSeen.get(ws)??0)+1);
    const response=action==='GetConfiguration'?
      {configurationKey:[{key:'ConnectionTimeOut',readonly:true,value:'45'}]}:
      {getVariableResult:[{attributeStatus:'Accepted',attributeValue:'45',
        component:{name:'TxCtrlr'},variable:{name:'EVConnectionTimeout'}}]};
    ws.send(JSON.stringify([3,incoming[1],response]));
  });
  return ws;
}
const securityEventId = randomUUID();
const securityEvent = {
  type: 'InvalidCentralSystemCertificate', timestamp: new Date().toISOString(),
  techInfo: 'synthetic-private-maintenance-detail',
};
const securityEvent201 = { ...securityEvent, type: 'InvalidCsmsCertificate' };
async function verifySecurityAndVendorResponses(ws: WebSocket, deviceId: string,
  version: '1.6J' | '2.0.1'): Promise<void> {
  const extra = version === '2.0.1' ? { customData: {
    vendorId: 'test-vendor', internalDetail: 'synthetic-private-vendor-detail',
  } } : {};
  const report = version === '1.6J' ? securityEvent : securityEvent201;
  const event = [2, securityEventId, 'SecurityEventNotification', { ...report, ...extra }];
  const repository = app.get(OcppDeviceRepository);
  const record = repository.recordSecurityEvent;
  repository.recordSecurityEvent = async () => { throw new Error('Fixture storage unavailable'); };
  try {
    assert.equal((await exchange(ws, event))[2], 'InternalError');
  } finally {
    repository.recordSecurityEvent = record;
  }
  assert.deepEqual(await exchange(ws, event), [3, securityEventId, {}]);
  assert.deepEqual(await exchange(ws, event), [3, securityEventId, {}]);
  assert.equal((await exchange(ws, [2, securityEventId, 'SecurityEventNotification',
    { ...report, type: 'FirmwareUpdated' }]))[2], 'ProtocolError');
  assert.equal((await exchange(ws, [2, 'invalid-security-event', 'SecurityEventNotification',
    { ...report, timestamp: 'invalid' }]))[2],
  version === '1.6J' ? 'FormationViolation' : 'FormatViolation');
  assert.deepEqual(await exchange(ws, [2, 'unknown-vendor', 'DataTransfer', { vendorId: 'test-vendor' }]),
    [3, 'unknown-vendor', { status: 'UnknownVendorId' }]);
  const reset = version === '1.6J' ? { type: 'Soft' } : { type: 'OnIdle' };
  assert.equal((await exchange(ws, [2, 'unsupported-action', 'Reset', reset]))[2], 'NotSupported');
  assert.equal((await exchange(ws, [2, 'unknown-action', 'UnregisteredAction', {}]))[2], 'NotImplemented');
  await verifySecurityAudit(deviceId, version);
}
async function verifySecurityAudit(deviceId: string, version: '1.6J' | '2.0.1'): Promise<void> {
  const { rows } = await owner.query(`SELECT organization_id, protocol_version, processing_status, payload
    FROM charger_events WHERE charging_device_id=$1 AND action='SecurityEventNotification'`, [deviceId]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].organization_id, organization);
  assert.equal(rows[0].protocol_version, version);
  assert.equal(rows[0].processing_status, 'PROCESSED');
  const { fingerprint, ...audit } = rows[0].payload;
  assert.match(fingerprint, /^[0-9a-f]{64}$/);
  const report = version === '1.6J' ? securityEvent : securityEvent201;
  assert.deepEqual(audit, { type: report.type, timestamp: report.timestamp, hasTechnicalInformation: true });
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
    charging_rate_per_kwh,deferred_billing_enabled)
    VALUES($1,'IN','INR',10,true)`,[randomUUID()]);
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
  const authorizationKey=Buffer.from('31003a807fc028ff112233445566778899aabbcc','hex');
  const authorizationHash=await hashChargerPassword(authorizationKey);
  assert.equal(await verifyChargerPassword(authorizationKey,authorizationHash),true);
  assert.equal(await verifyChargerPassword(authorizationKey.toString('hex'),authorizationHash),false);
  assert.equal(await verifyChargerPassword(Buffer.from(fixtureSecret),await hashChargerPassword(fixtureSecret)),true);
  // A 1.6J credential issued in the previous 43-character form keeps authenticating.
  const legacyIdentity=`legacy-credential-${fixture}`,legacyPassword='k'.repeat(43);
  const legacy=await config.provisionCharger(adminId,{stationId:station,identity:legacyIdentity,
    protocolVersion:'1.6J',password:legacyPassword});
  await config.commissionCharger(adminId,legacy.id);
  const legacySocket=await opened(connect(legacyIdentity,'ocpp1.6',legacyPassword));
  const legacyClosed=once(legacySocket,'close');legacySocket.close();await legacyClosed;
  console.log('PASS 1.6J existing 43-character credential still connects');
  for(const [version,protocol] of [['1.6J','ocpp1.6'],['2.0.1','ocpp2.0.1']] as const){
    const identity=`dynamic-${version.replaceAll('.','')}-${fixture}`;
    const registered=await config.provisionCharger(adminId,{stationId:station,identity,
      protocolVersion:version});
    assert.match(registered.password??'',version==='1.6J'?/^[A-Za-z0-9_-]{20}$/:/^[A-Za-z0-9_-]{43}$/);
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
    if(version==='2.0.1')await config.capability(adminId,registered.id,{
      capabilityKey:'fullInventoryOnBoot',isSupported:true});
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
    if(version==='2.0.1'){
      for(let attempt=0;attempt<100&&!inventoryRequestsSeen.has(dynamic);attempt++)
        await new Promise(resolve=>setTimeout(resolve,25));
      const request=inventoryRequestsSeen.get(dynamic);
      assert.equal(request?.reportBase,'FullInventory');
      assert.ok(request&&Number.isSafeInteger(request.requestId)&&request.requestId>=0);
      const part={requestId:request.requestId,seqNo:0,tbc:true,generatedAt:new Date().toISOString(),
        reportData:[{component:{name:'SecurityCtrlr'},variable:{name:'BasicAuthPassword'},
          variableAttribute:[{type:'Actual',mutability:'WriteOnly',value:'fixture-sensitive-inventory-value'}]}]};
      assert.equal((await exchange(dynamic,[2,'inventory-unsolicited','NotifyReport',
        {...part,requestId:request.requestId+1}]))[2],'ProtocolError');
      assert.equal((await exchange(dynamic,[2,'inventory-future-part','NotifyReport',
        {...part,seqNo:1}]))[2],'ProtocolError');
      assert.deepEqual(await exchange(dynamic,[2,'inventory-first','NotifyReport',part]),[3,'inventory-first',{}]);
      assert.deepEqual(await exchange(dynamic,[2,'inventory-first-replay','NotifyReport',part]),
        [3,'inventory-first-replay',{}]);
      const final={...part,seqNo:1,tbc:false,generatedAt:new Date().toISOString(),
        reportData:[{component:{name:'TxCtrlr'},variable:{name:'EVConnectionTimeout'},
          variableAttribute:[{type:'Actual',mutability:'ReadWrite',value:'45'}]}]};
      // Expire the existing durable attempt while the authenticated socket is
      // still open. The last part cannot turn an expired report into a snapshot.
      await owner.query(`UPDATE charger_events SET payload=jsonb_set(payload,'{deadline}',
        to_jsonb(clock_timestamp()-interval '1 second'))
        WHERE charging_device_id=$1 AND action='GetBaseReport' AND processing_status='PENDING'`,
      [registered.id]);
      const reads=app.get(AdminReadService);
      assert.equal((await reads.chargerStatus(adminId,registered.id)).fullInventory?.status,
        'INVENTORY_TIMEOUT');
      await assert.rejects(reads.chargerStatus(customer,registered.id),{code:'PLATFORM_ADMIN_REQUIRED'});
      assert.equal((await exchange(dynamic,[2,'inventory-expired-last','NotifyReport',final]))[2],
        'ProtocolError');
      for(let attempt=0;attempt<100&&inventoryRequestsSeen.get(dynamic)?.requestId===request.requestId;attempt++)
        await new Promise(resolve=>setTimeout(resolve,25));
      const retry=inventoryRequestsSeen.get(dynamic);
      assert.ok(retry && retry.requestId!==request.requestId);
      assert.equal((await exchange(dynamic,[2,'inventory-expired-after-retry','NotifyReport',final]))[2],
        'ProtocolError');
      assert.equal((await exchange(dynamic,[2,'inventory-retry-out-of-order','NotifyReport',
        {...final,requestId:retry.requestId}]))[2],'ProtocolError');
      assert.deepEqual(await exchange(dynamic,[2,'inventory-retry-first','NotifyReport',
        {...part,requestId:retry.requestId}]),[3,'inventory-retry-first',{}]);
      assert.deepEqual(await exchange(dynamic,[2,'inventory-retry-last','NotifyReport',
        {...final,requestId:retry.requestId}]),[3,'inventory-retry-last',{}]);
      const {rows:reports}=await owner.query(`SELECT payload FROM charger_events
        WHERE charging_device_id=$1 AND action='NotifyReport' AND payload->>'requestId'=$2
        ORDER BY (payload->>'seqNo')::integer`,[registered.id,String(retry.requestId)]);
      assert.deepEqual(reports.map(row=>[row.payload.seqNo,row.payload.tbc]),[[0,true],[1,false]]);
      assert.deepEqual(reports[0].payload.items[0].attributes,[{type:'Actual',mutability:'WriteOnly'}]);
      assert.equal(reports[1].payload.items[0].variable.name,'EVConnectionTimeout');
      const snapshot=await reads.chargerStatus(adminId,registered.id);
      assert.equal(snapshot.fullInventory?.status,'COMPLETE');
      assert.deepEqual(snapshot.fullInventory?.parts.map(part=>part.sequence),[0,1]);
      assert.equal(JSON.stringify(snapshot.fullInventory).includes('fixture-sensitive-inventory-value'),false);
      await config.capability(adminId,registered.id,{capabilityKey:'fullInventoryOnBoot',isSupported:false});
      let removedReservationId='';
      for(const [number,reported,expected] of [[700101,'Removed','CANCELLED'],
        [700102,'Expired','EXPIRED']] as const){
        const reservationId=randomUUID();
        if(reported==='Removed')removedReservationId=reservationId;
        await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,
          charging_device_id,evse_id,connector_id,reservation_code,status,
          starts_at,ends_at,policy_snapshot,reservation_fee,currency)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,'CONFIRMED',now()+interval '1 hour',
            now()+interval '90 minutes',$9::jsonb,0,'INR')`,
        [reservationId,organization,customer,station,registered.id,freshEvse.id,
          freshConnector.id,`status-${number}-${fixture}`,JSON.stringify({ocppReservationId:number})]);
        const message=`reservation-${reported.toLowerCase()}-${fixture}`;
        assert.deepEqual(await exchange(dynamic,[2,message,'ReservationStatusUpdate',
          {reservationId:number,reservationUpdateStatus:reported}]),[3,message,{}]);
        assert.equal((await owner.query('SELECT status FROM reservations WHERE id=$1',
          [reservationId])).rows[0].status,expected);
      }
      assert.deepEqual(await exchange(dynamic,[2,`reservation-unmatched-${fixture}`,
        'ReservationStatusUpdate',{reservationId:700999,reservationUpdateStatus:'Removed'}]),
      [3,`reservation-unmatched-${fixture}`,{}]);
      assert.deepEqual(await exchange(dynamic,[2,`reservation-replay-${fixture}`,
        'ReservationStatusUpdate',{reservationId:700101,reservationUpdateStatus:'Removed'}]),
      [3,`reservation-replay-${fixture}`,{}]);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM reservation_events
        WHERE reservation_id=$1 AND event_type='CHARGER_RESERVATION_REMOVED'`,
      [removedReservationId])).rows[0].n,1);
      assert.equal((await owner.query(`SELECT processing_status FROM charger_events
        WHERE charging_device_id=$1 AND message_id=$2`,
      [registered.id,`reservation-unmatched-${fixture}`])).rows[0].processing_status,'REJECTED');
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
      const wireId=messageId.length>25
        ?`${messageId.slice(0,16)}-${createHash('sha256').update(messageId).digest('hex').slice(0,8)}`
        :messageId;
      await new Promise(resolve=>setTimeout(resolve,5));
      assert.equal((await exchange(dynamic,[2,`${wireId}-transition`,
        'StatusNotification',status(2,version==='1.6J'?'Preparing':'Occupied',
          new Date().toISOString())]))[0],3);
      await new Promise(resolve=>setTimeout(resolve,5));
      assert.equal((await exchange(dynamic,[2,wireId,'StatusNotification',
        status(2,'Available',new Date().toISOString())]))[0],3);
    };
    const stamp=(offset:number)=>new Date(Date.now()+offset).toISOString();
    const firstStatusAt=stamp(0);
    assert.equal((await exchange(dynamic,[2,`fresh-available-${version}`,'StatusNotification',
      status(1,'Available',firstStatusAt)]))[0],3);
    assert.equal((await owner.query('SELECT status FROM evses WHERE id=$1',
      [freshEvse.id])).rows[0].status,'AVAILABLE');
    assert.equal((await exchange(dynamic,[2,`fresh-tied-fault-${version}`,'StatusNotification',
      status(1,'Faulted',firstStatusAt)]))[0],3);
    assert.equal((await owner.query('SELECT status FROM evses WHERE id=$1',
      [freshEvse.id])).rows[0].status,'FAULTED');
    assert.equal((await exchange(dynamic,[2,`fresh-tied-available-${version}`,'StatusNotification',
      status(1,'Available',firstStatusAt)]))[0],3);
    assert.equal((await owner.query('SELECT status FROM evses WHERE id=$1',
      [freshEvse.id])).rows[0].status,'FAULTED');
    assert.equal((await exchange(dynamic,[2,`fresh-fault-recovered-${version}`,'StatusNotification',
      status(1,'Available',stamp(1))]))[0],3);
    const adminReads=app.get(AdminReadService);
    assert.equal((await adminReads.chargerStatus(adminId,registered.id)).evses[0]?.connectors
      .find(port=>port.id===freshConnector.id)?.status,'AVAILABLE');
    const staleAdminClose=once(dynamic,'close');
    dynamic.terminate();
    await staleAdminClose;
    dynamic=await opened(connect(identity,protocol,registered.password));
    assert.equal((await exchange(dynamic,[2,`admin-epoch-heart-${version}`,'Heartbeat',{}]))[0],3);
    assert.equal((await adminReads.chargerStatus(adminId,registered.id)).evses[0]?.connectors
      .find(port=>port.id===freshConnector.id)?.status,'UNKNOWN');
    await new Promise(resolve=>setTimeout(resolve,5));
    const currentAdminAt=new Date().toISOString();
    assert.equal((await exchange(dynamic,[2,`admin-epoch-available-${version}`,'StatusNotification',
      status(1,'Available',currentAdminAt)]))[0],3);
    const olderReportAt=new Date(Date.now()-6*60_000);
    await owner.query('UPDATE connectors SET last_status_at=$2 WHERE id=$1',
      [freshConnector.id,olderReportAt]);
    const olderHistory=await owner.query(`UPDATE connector_status_history SET recorded_at=$2
      WHERE connector_id=$1 AND recorded_at=$3`,
    [freshConnector.id,olderReportAt,currentAdminAt]);
    assert.equal(olderHistory.rowCount,1);
    assert.equal((await adminReads.chargerStatus(adminId,registered.id)).evses[0]?.connectors
      .find(port=>port.id===freshConnector.id)?.status,'AVAILABLE');
    if(version==='2.0.1'){
      for(const capability of ['remoteStart','remoteStop','reserveNow','cancelReservation'])
        await config.capability(adminId,registered.id,{capabilityKey:capability,isSupported:true});
      for(const [day,notification,stationFirst] of [[2,'Removed',true],
        [3,'Expired',false]] as const){
        const bookingId=randomUUID(),commandId=randomUUID(),tokenId=randomUUID();
        const rawToken=randomBytes(10).toString('hex'),ocppId=720000+day;
        await owner.query(`INSERT INTO charging_tokens(id,user_id,token_uid_hash,token_type,
          issuer_organization_id,status,valid_from,valid_until)
          VALUES($1,$2,$3,'APP',$4,'ACTIVE',now()-interval '1 minute',
            now()+interval '10 days')`,
        [tokenId,customer,createHash('sha256').update(rawToken).digest('hex'),organization]);
        await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,
          charging_device_id,evse_id,connector_id,reservation_code,status,
          starts_at,ends_at,policy_snapshot,reservation_fee,currency)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,'PENDING',now()+($9::integer*interval '1 day'),
            now()+($9::integer*interval '1 day')+interval '20 minutes',$10::jsonb,42,'INR')`,
        [bookingId,organization,customer,station,registered.id,freshEvse.id,
          freshConnector.id,`interleave-${day}-${fixture}`,day,
          JSON.stringify({ocppReservationId:ocppId,chargingTokenId:tokenId})]);
        await owner.query(`INSERT INTO charger_commands(id,organization_id,charging_device_id,
          command_type,protocol_version,command_payload,status,idempotency_key,
          requested_by_user_id,requested_at,expires_at)
          VALUES($1,$2,$3,'RESERVE','2.0.1',$4::jsonb,'PENDING',$5,$6,now(),
            now()+interval '1 minute')`,
        [commandId,organization,registered.id,JSON.stringify({action:'ReserveNow',
          reservationId:bookingId,ocppReservationId:ocppId,connectorNumber:1,
          evseNumericId:1,expiresAt:new Date(Date.now()+day*86400000+20*60000).toISOString(),
          encryptedToken:encryptToken(rawToken,commandId+':'+bookingId)}),
          'RESERVE:'+bookingId,customer]);
        const outbound=once(dynamic,'message',{signal:AbortSignal.timeout(5_000)});
        const processing=app.get(OcppCommandOutbox).dispatch(commandId);
        const call=JSON.parse((await outbound)[0].toString()) as unknown[];
        assert.equal(call[2],'ReserveNow');
        const stationReport=async()=>assert.deepEqual(await exchange(dynamic,
          [2,`interleave-${day}-${fixture}`,'ReservationStatusUpdate',{
            reservationId:ocppId,reservationUpdateStatus:notification}]),
        [3,`interleave-${day}-${fixture}`,{}]);
        if(stationFirst)await stationReport();
        dynamic.send(JSON.stringify([3,call[1],{status:'Accepted'}]));
        await processing;
        if(!stationFirst)await stationReport();
        assert.equal((await owner.query('SELECT status FROM reservations WHERE id=$1',
          [bookingId])).rows[0].status,stationFirst?'PENDING':'EXPIRED');
        assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoices
          WHERE reservation_id=$1`,[bookingId])).rows[0].n,stationFirst?0:1);
        // Retire only this disposable unresolved fixture so the later
        // credential-rotation test can exercise its independent preconditions.
        if(stationFirst)await owner.query(`UPDATE reservations SET status='EXPIRED'
          WHERE id=$1 AND status='PENDING'`,[bookingId]);
      }
      console.log('PASS 2.0.1 authenticated reservation status and ReserveNow reply ordering');
    }
    // Advance only evidence timestamps in the disposable database: a charger
    // can remain idle without another event-driven StatusNotification.
    await config.capability(adminId,registered.id,{capabilityKey:'triggerMessage',
      isSupported:version==='1.6J'});
    await config.capability(adminId,registered.id,{capabilityKey:'remoteStart',
      isSupported:true});
    await config.capability(adminId,registered.id,{capabilityKey:'remoteStop',
      isSupported:false});
    await owner.query(`UPDATE charging_devices SET last_connected_at=now()-interval '7 minutes'
      WHERE id=$1`,[registered.id]);
    const idleStatusAt=new Date(Date.now()-6*60_000);
    await owner.query(`UPDATE connectors SET last_status_at=$2
      WHERE id=$1`,[freshConnector.id,idleStatusAt]);
    await owner.query(`UPDATE connector_status_history
      SET recorded_at=$2, created_at=d.last_connected_at-interval '19 milliseconds'
      FROM charging_devices d
      WHERE connector_id=$1 AND source='OCPP' AND d.id=$3`,
    [freshConnector.id,idleStatusAt,registered.id]);
    const idleQr=await config.issueQr(adminId,{stationId:station,
      evseId:freshEvse.id,connectorId:freshConnector.id});
    process.env.OCPP_COMMAND_WORKER_ENABLED='true';
    assert.equal((await app.get(ChargingService).resolveQr(customer,idleQr.code)).canStart,false);
    await assert.rejects(app.get(OcppCustomerStartService).requestStart(customer,{
      connectorId:freshConnector.id,idempotencyKey:`missing-stop-${version.replaceAll('.','')}`}),
    {code:'REMOTE_START_UNAVAILABLE'});
    await config.capability(adminId,registered.id,{capabilityKey:'remoteStop',
      isSupported:true});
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
      const controllerAt=stamp(1000);
      assert.equal((await exchange(dynamic,[2,'fresh-preparing-16','StatusNotification',
        status(2,'Preparing',stamp(1000))]))[0],3);
      assert.equal((await owner.query('SELECT status FROM evses WHERE id=$1',
        [freshEvse.id])).rows[0].status,'PREPARING');
      assert.equal((await exchange(dynamic,[2,'fresh-controller-fault-16','StatusNotification',
        {connectorId:0,status:'Faulted',errorCode:'GroundFailure',
          info:'private-device-diagnostic',timestamp:controllerAt}]))[0],3);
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
      assert.equal((await exchange(dynamic,[2,'fresh-controller-tied-available-16',
        'StatusNotification',{connectorId:0,status:'Available',errorCode:'NoError',
          timestamp:controllerAt}]))[0],3);
      assert.equal(await eligible(),false,
        'an equal-time healthy controller frame cannot clear a recorded fault');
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
      const reverseAt=stamp(3000);
      assert.equal((await exchange(dynamic,[2,'fresh-controller-reverse-healthy-16',
        'StatusNotification',{connectorId:0,status:'Available',errorCode:'NoError',
          timestamp:reverseAt}]))[0],3);
      assert.equal((await exchange(dynamic,[2,'fresh-controller-reverse-fault-16',
        'StatusNotification',{connectorId:0,status:'Faulted',errorCode:'GroundFailure',
          timestamp:reverseAt}]))[0],3);
      assert.equal(await eligible(),false,
        'an equal-time fault must veto a healthy frame regardless of arrival order');
      assert.equal((await exchange(dynamic,[2,'fresh-controller-recovered-16',
        'StatusNotification',{connectorId:0,status:'Available',errorCode:'NoError',
          timestamp:new Date(Date.parse(reverseAt)+1000).toISOString()}]))[0],3);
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
    if(version==='1.6J'){
      const profile={connectorId:2,chargingProfileId:25,stackLevel:0,
        chargingProfilePurpose:'TxProfile' as const,chargingProfileKind:'Relative' as const,
        chargingRateUnit:'A' as const,duration:600,periods:[{startPeriod:0,limit:16}]};
      const expired={chargingProfileId:24,stackLevel:0,
        chargingProfilePurpose:'TxProfile',chargingProfileKind:'Relative',
        validTo:new Date(Date.now()-60_000).toISOString(),chargingSchedule:{
          duration:600,chargingRateUnit:'A',chargingSchedulePeriod:[{startPeriod:0,limit:16}]}};
      await owner.query(`UPDATE charging_devices SET vendor_configuration=jsonb_set(
        vendor_configuration,'{ocppNextStartProfiles}',
        jsonb_build_object('2',$2::jsonb),true) WHERE id=$1`,
      [registered.id,JSON.stringify(expired)]);
      assert.equal((await app.get(ChargingService).resolveQr(customer,issued.code)).reasonCode,
        'CHARGER_PROFILE_INVALID');
      await assert.rejects(app.get(OcppCustomerStartService).requestStart(customer,{
        connectorId:secondConnector.id,idempotencyKey:`expired-staged-${fixture}`}),
      {code:'CHARGER_PROFILE_INVALID'});
      const replacementBooking=randomUUID();
      await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,
        charging_device_id,evse_id,connector_id,reservation_code,status,
        starts_at,ends_at,policy_snapshot,currency)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'CONFIRMED',now()+interval '2 days',
          now()+interval '2 days 20 minutes','{}','INR')`,
      [replacementBooking,organization,customer,station,registered.id,freshEvse.id,
        freshConnector.id,`profile-replacement-${fixture}`]);
      await assert.rejects(app.get(OcppOperatorService).stageStartProfile(adminId,registered.id,
        'invalid-next-profile',{...profile,periods:[{startPeriod:0,limit:16.25}]}),
      {code:'INVALID_OCPP_OPERATOR_REQUEST'});
      await app.get(OcppOperatorService).stageStartProfile(adminId,registered.id,
        'next-start-fixture',profile);
      await owner.query("UPDATE reservations SET status='EXPIRED' WHERE id=$1",[replacementBooking]);
      assert.equal((await app.get(ChargingService).resolveQr(customer,issued.code)).canStart,true);
      console.log('PASS 1.6J QR and Start reject expired staged profile; authorized replacement preserves booking safety');
    }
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
    if(version==='1.6J')assert.equal((startCall[3].chargingProfile as {chargingProfileId:number}).chargingProfileId,25);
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
    const timeoutSnapshot=(await owner.query(`SELECT command_payload->>'connectionTimeoutSeconds' AS seconds
      FROM charger_commands WHERE id=$1`,[started.commandId])).rows[0].seconds;
    assert.equal(pendingView.pendingStartDeadline instanceof Date,timeoutSnapshot!==null,
      'the API may expose a deadline only when the charger timeout was verified');
    assert.equal(await pending.recoverTimedOut(),0);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [started.sessionId])).rows[0].status,'START_REQUESTED');
    const transactionId=`fresh-${version}-${fixture}`;
    let protocolTransactionId:string;
    if(version==='1.6J'){
      const startFrame:[number,string,string,Record<string,unknown>]=
        [2,'fresh-physical-start-16','StartTransaction',{
        connectorId:2,idTag:startCall[3].idTag,meterStart:0,reservationId:0,
        timestamp:new Date().toISOString()}];
      const evidenceStore=app.get(ChargingEvidenceStore),originalIngest=evidenceStore.ingest;
      evidenceStore.ingest=async()=>{throw new Error('Synthetic transient start storage failure');};
      try{assert.equal((await exchange(dynamic,startFrame))[2],'InternalError');}
      finally{evidenceStore.ingest=originalIngest;}
      const physical=await exchange(dynamic,startFrame);
      assert.equal(physical[0],3);
      protocolTransactionId=String((physical[2] as {transactionId:number}).transactionId);
      assert.equal((await exchange(dynamic,[2,'fresh-meter-16','MeterValues',{
        connectorId:2,transactionId:Number(protocolTransactionId),meterValue:[{
          timestamp:new Date().toISOString(),sampledValue:[{value:'1000',unit:'Wh'}],
        }],
      }]))[0],3);
    }else{
      const startFrame:[number,string,string,Record<string,unknown>]=
        [2,'fresh-physical-start-201','TransactionEvent',{
        eventType:'Started',timestamp:new Date().toISOString(),triggerReason:'RemoteStart',
        seqNo:0,transactionInfo:{transactionId,remoteStartId:startCall[3].remoteStartId},
        evse:{id:1,connectorId:2},idToken:startCall[3].idToken,
        meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:0,
          context:'Transaction.Begin'}]}],
      }];
      const lifecycle=app.get(OcppLifecycleService),originalEvent=lifecycle.event201;
      lifecycle.event201=async()=>{throw new Error('Synthetic transient start storage failure');};
      try{assert.equal((await exchange(dynamic,startFrame))[2],'InternalError');}
      finally{lifecycle.event201=originalEvent;}
      const physical=await exchange(dynamic,startFrame);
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
    if(version==='1.6J'){
      const ops=app.get(OcppOperatorService);
      const profile={connectorId:2,chargingProfileId:26,stackLevel:0,
        chargingProfilePurpose:'TxProfile',chargingProfileKind:'Relative',
        chargingRateUnit:'A',duration:600,periods:[{startPeriod:0,limit:12}]};
      const queued=await ops.enqueue(adminId,registered.id,'PROFILE_TX','active-profile-fixture',
        {sessionId:started.sessionId,profile});
      const call=once(dynamic,'message');
      const result=app.get(OcppCommandOutbox).dispatch(queued.operationId);
      const frame=JSON.parse((await call)[0].toString());
      assert.equal(frame[2],'SetChargingProfile');
      assert.equal(frame[3].csChargingProfiles.transactionId,Number(protocolTransactionId));
      dynamic.send(JSON.stringify([3,frame[1],{status:'Accepted'}]));
      assert.equal(await result,true);
      assert.equal((await ops.status(adminId,registered.id,queued.operationId)).status,'ACKNOWLEDGED');
    }
    const ping=randomBytes(8);
    const pong=once(dynamic,'pong',{signal:AbortSignal.timeout(5_000)});
    dynamic.ping(ping);
    assert.deepEqual((await pong)[0],ping);
    const transactions=app.get(OcppTransactionRepository);
    const recordMeter=transactions.recordMeterEvidence.bind(transactions);
    const oldMeterId=`replaced-meter-${version}`;
    const successorMeterId=`successor-meter-${version}`;
    let transientSuccessor=true;
    const heldMeter=Promise.withResolvers<void>();
    const resumeMeter=Promise.withResolvers<void>();
    const staleResult=Promise.withResolvers<unknown>();
    transactions.recordMeterEvidence=async (...args)=>{
      if(args[1]===successorMeterId&&transientSuccessor){
        transientSuccessor=false;
        throw new Error('Synthetic pre-commit meter storage failure');
      }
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
      const connectedAt=(await owner.query<{last_connected_at:Date}>(
        'SELECT last_connected_at FROM charging_devices WHERE id=$1',
        [registered.id])).rows[0]!.last_connected_at;
      for(let attempt=0;attempt<120;attempt++){
        const passed=(await owner.query<{passed:boolean}>(
          "SELECT clock_timestamp()>=$1::timestamptz+interval '300 milliseconds' AS passed",
          [connectedAt])).rows[0]!.passed;
        if(passed)break;
        if(attempt===119)throw new Error('Disposable reconnect clock did not advance');
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      await displaced;
      resumeMeter.resolve();
      assert.ok(await staleResult.promise instanceof StaleOcppConnectionError);
      const meterFrame=[2,successorMeterId,meterAction,meterPayload];
      assert.equal((await exchange(dynamic,meterFrame))[2],'InternalError');
      assert.equal((await exchange(dynamic,meterFrame))[0],3);
      assert.equal((await exchange(dynamic,[2,successorMeterId,meterAction,
        {...meterPayload,invalidRetry:true}]))[2],'ProtocolError');
      assert.equal((await owner.query(`SELECT last_heartbeat_at>=last_connected_at AS recent
        FROM charging_devices WHERE id=$1`,[registered.id])).rows[0].recent,true);
      const audit=(await owner.query(`SELECT message_id FROM charger_events
        WHERE charging_device_id=$1 AND message_id=ANY($2::text[])`,
      [registered.id,[oldMeterId,successorMeterId]])).rows;
      assert.deepEqual(audit,[{message_id:successorMeterId}]);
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
    if(version==='2.0.1'){
      const delayedReplay={
        eventType:'Started',offline:true,timestamp:(await fixtureReceiptTime()).toISOString(),
        triggerReason:'RemoteStart',seqNo:0,evse:{id:3,connectorId:1},
        transactionInfo:{transactionId:`offline-before-dispatch-${fixture}`,
          remoteStartId:delayedCall[3].remoteStartId},idToken:delayedCall[3].idToken,
      };
      await owner.query(`UPDATE charger_commands SET sent_at=$2
        WHERE id=$1`,[delayed.commandId,new Date(Date.parse(delayedReplay.timestamp)+1_000)]);
      assertRefusedStart(await exchange(dynamic,[2,'offline-before-dispatch','TransactionEvent',
        delayedReplay]));
      await owner.query(`UPDATE charger_commands SET sent_at=clock_timestamp()
        WHERE id=$1`,[delayed.commandId]);
      for(const token of [{idToken:recoveryToken,type:'Central'},undefined]){
        const txId=`offline-unsent-${token?'token':'port'}-${fixture}`;
        const reply=await exchange(dynamic,[2,txId,'TransactionEvent',{
          eventType:'Started',offline:true,timestamp:(await fixtureReceiptTime()).toISOString(),
          triggerReason:'CablePluggedIn',seqNo:0,evse:{id:2,connectorId:1},
          transactionInfo:{transactionId:txId},idToken:token,
        }]);
        // Without an idToken there is no identifier status to report, so it stays a CALLERROR.
        if(token)assertRefusedStart(reply);
        else assert.equal(reply[2],'PropertyConstraintViolation');
      }
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charging_sessions
        WHERE id IN ($1,$2) AND status='START_REQUESTED' AND protocol_transaction_id IS NULL`,
      [recoverySession,delayed.sessionId])).rows[0].n,2);
    }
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
    const recoveredStartAt=(await fixtureReceiptTime()).toISOString();
    const recoveredStart=version==='1.6J'
      ? await exchange(dynamic,[2,`delayed-start-${version}`,'StartTransaction',{
        connectorId:delayedPort,idTag:delayedToken,meterStart:458,timestamp:recoveredStartAt}])
      : await exchange(dynamic,[2,`delayed-start-${version}`,'TransactionEvent',{
        eventType:'Started',timestamp:recoveredStartAt,
        offline:true,triggerReason:'RemoteStart',seqNo:0,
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
    async function recoverFractionalStop16(){
      const startedAt=(await owner.query<{started_at:Date}>(
        'SELECT started_at FROM charging_sessions WHERE id=$1',
        [delayed.sessionId])).rows[0]!.started_at;
      // The disposable Docker clock may step backwards during CI. Keep the
      // synthetic meter sequence after the persisted transaction start and
      // wait for the server receipt clock to pass its terminal timestamp.
      const sampleAt=new Date(startedAt.getTime()+500);
      for(let attempt=0;attempt<120;attempt++){
        const passed=(await owner.query<{passed:boolean}>(
          "SELECT clock_timestamp()>=$1::timestamptz+interval '300 milliseconds' AS passed",
          [new Date(sampleAt.getTime()+3)])).rows[0]!.passed;
        if(passed)break;
        if(attempt===119)throw new Error('Disposable database receipt clock did not advance');
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      const endSampleAt=new Date(sampleAt.getTime()+1).toISOString();
      const endedAt=new Date(sampleAt.getTime()+2).toISOString();
      function sample(timestamp:string,value:string,context:string){
        return {timestamp,sampledValue:[{value,context,unit:'Wh'}]};
      }
      for(const [id,at] of [['before',sampleAt.toISOString()],['after',new Date(sampleAt.getTime()+3).toISOString()]] as const){
        assert.equal((await exchange(dynamic,[2,`fractional-meter-${id}`,'MeterValues',{
          connectorId:delayedPort,transactionId:recoveryProtocolTransaction,
          meterValue:[sample(at,'458.1','Sample.Periodic')],
        }]))[0],3);
      }
      const startSample=sample(recoveredStartAt,'458.025','Transaction.Begin');
      const stopPayload={transactionId:recoveryProtocolTransaction,meterStop:458,timestamp:endedAt,
        transactionData:[startSample,sample(endSampleAt,'458.1','Transaction.End')]};
      assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
        [delayed.sessionId])).rows[0].status,'STOP_REQUESTED');
      const reply=await exchange(dynamic,[2,'delayed-end-1.6J','StopTransaction',stopPayload]);
      assert.equal(reply[0],3);
      const replay=await exchange(dynamic,[2,'delayed-end-frac-replay','StopTransaction',stopPayload]);
      assert.equal(replay[0],3);
      const lower={...stopPayload,transactionData:[startSample,sample(endSampleAt,'458.09','Transaction.End')]};
      assertAcknowledged(await exchange(dynamic,[2,'lower-fractional-stop','StopTransaction',lower]));
      assertAcknowledged(await exchange(dynamic,[2,'delayed-end-frac-conflict','StopTransaction',{
        ...stopPayload,transactionData:[startSample,sample(endSampleAt,'458.2','Transaction.End')],
      }]));
      assertAcknowledged(await exchange(dynamic,[2,'delayed-end-time-conflict','StopTransaction',{
        ...stopPayload,transactionData:[startSample,sample(endedAt,'458.1','Transaction.End')],
      }]));
      const {rows:[meters]}=await owner.query(`SELECT start_meter_wh::text AS opening,
        end_meter_wh::text AS closing,energy_kwh::text AS energy FROM charging_sessions WHERE id=$1`,[delayed.sessionId]);
      assert.deepEqual(meters,{opening:'458.025000',closing:'458.100000',energy:'0.000075'});
      const accrual=app.get((await import('../dist/modules/charging/charging-invoice-accrual.service.js')).ChargingInvoiceAccrualService);
      const invoice=await accrual.accrue(delayed.sessionId);
      assert.deepEqual(await accrual.accrue(delayed.sessionId),invoice);
      assert.equal((await owner.query('SELECT count(*)::int AS n FROM invoices WHERE charging_session_id=$1',
        [delayed.sessionId])).rows[0].n,1);
      console.log('PASS 1.6J buffered integer stop with precise 458.1 Wh boundary, replay and one invoice');
      return reply;
    }
    let endAt201:string|undefined;
    if(version==='2.0.1'){
      const startedAt=(await owner.query<{started_at:Date}>(
        'SELECT started_at FROM charging_sessions WHERE id=$1',
        [delayed.sessionId])).rows[0]!.started_at;
      const target=new Date(startedAt.getTime()+500);
      for(let attempt=0;attempt<120;attempt++){
        const passed=(await owner.query<{passed:boolean}>(
          "SELECT clock_timestamp()>=$1::timestamptz+interval '300 milliseconds' AS passed",
          [target])).rows[0]!.passed;
        if(passed)break;
        if(attempt===119)throw new Error('Disposable transaction clock did not advance');
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      endAt201=target.toISOString();
    }
    const recoveredEnd=version==='1.6J'
      ? await recoverFractionalStop16()
      : await exchange(dynamic,[2,`delayed-end-${version}`,'TransactionEvent',{
        eventType:'Ended',timestamp:endAt201,triggerReason:'EVDeparted',
        seqNo:1,transactionInfo:{transactionId:`d-${fixture}`},
        evse:{id:3,connectorId:1},meterValue:[{timestamp:endAt201,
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
    // The older ReserveNow is genuinely due and unexpired. The worker's
    // PostgreSQL ranking, not a direct dispatch call, must choose Stop first.
    await owner.query(`UPDATE reservations SET starts_at=now()-interval '1 minute',
      ends_at=now()+interval '30 minutes' WHERE id=$1`,[futureBooking]);
    await owner.query(`UPDATE charger_commands SET command_payload=jsonb_set(
      command_payload,'{sendNotBefore}',to_jsonb((now()-interval '1 minute')::text)),
      expires_at=now()+interval '30 minutes' WHERE id=$1`,[olderCommands[0]]);
    assert.equal((await owner.query(`SELECT c.status='PENDING' AND c.expires_at>now()
      AND (c.command_payload->>'sendNotBefore')::timestamptz<=now()
      AND r.status='PENDING' AND r.ends_at>now() AS due
      FROM charger_commands c JOIN reservations r ON r.id=(c.command_payload->>'reservationId')::uuid
      WHERE c.id=$1`,[olderCommands[0]])).rows[0].due,true);
    const outboundStop=once(dynamic,'message');
    const dispatchStop=app.get(OcppCommandOutbox).drainLocalPending(1);
    const stopCall=JSON.parse((await outboundStop)[0].toString()) as [number,string,string,unknown];
    assert.equal(stopCall[2],version==='1.6J'?'RemoteStopTransaction':'RequestStopTransaction');
    dynamic.send(JSON.stringify([3,stopCall[1],{status:'Accepted'}]));
    assert.equal(await dispatchStop,1);
    assert.equal((await owner.query('SELECT status FROM charger_commands WHERE id=$1',
      [stopped.commandId])).rows[0].status,'ACKNOWLEDGED');
    assert.equal((await owner.query('SELECT status FROM charger_commands WHERE id=$1',
      [olderCommands[0]])).rows[0].status,'PENDING');
    await owner.query("UPDATE charger_commands SET status='REJECTED' WHERE id=$1",[olderCommands[0]]);
    await owner.query("UPDATE reservations SET status='EXPIRED' WHERE id=$1",[futureBooking]);
    if(version==='1.6J'){
      const operator=app.get(OcppOperatorService);
      const admin=app.get(AdminActionsService);
      await admin.organizationStatus(adminId,organization,'ACTIVE');
      try{
        for(const [kind,input] of [
          ['RESET',{mode:'Soft'}],['CONFIG_READ',{keys:['HeartbeatInterval']}],
          ['TRIGGER',{message:'MeterValues',port:1}],
        ] as const){
          await assert.rejects(operator.enqueue(adminId,registered.id,kind,`recovery-denied-${kind}`,input),
            {code:'OCPP_CHARGER_BUSY'});
        }
        await assert.rejects(operator.enqueue(adminId,registered.id,'DIAGNOSTICS','recovery-wrong-destination',{
          destinationId:'log-16J',
        }),{code:'INVALID_OCPP_OPERATOR_REQUEST'});
        for(const [kind,input,action,reply] of [
          ['CONFIG_READ',{keys:['TransactionMessageAttempts','TransactionMessageRetryInterval']},'GetConfiguration',
            {configurationKey:[{key:'TransactionMessageAttempts',readonly:false,value:'3'},
              {key:'TransactionMessageRetryInterval',readonly:false,value:'10'}]}],
          ['CONFIG_READ',{keys:['SupportedFileTransferProtocols']},'GetConfiguration',
            {configurationKey:[{key:'SupportedFileTransferProtocols',readonly:true,value:'FTPS, HTTPS'}]}],
          ['TRIGGER',{message:'MeterValues',port:2},'TriggerMessage',{status:'Accepted'}],
          ['TRIGGER',{message:'StatusNotification',port:2},'TriggerMessage',{status:'Accepted'}],
        ] as const){
          const job=await operator.enqueue(adminId,registered.id,kind,
            `recovery-read-${kind}-${'message' in input?input.message:input.keys[0]}`,input);
          const outbound=once(dynamic,'message');
          const dispatched=app.get(OcppCommandOutbox).drainLocalPending(1);
          const frame=JSON.parse((await outbound)[0].toString()) as unknown[];
          assert.equal(frame[2],action);
          dynamic.send(JSON.stringify([3,frame[1],reply]));
          assert.equal(await dispatched,1);
          const outcome=await operator.status(adminId,registered.id,job.operationId);
          assert.equal(outcome.status,'ACKNOWLEDGED');
          if('keys' in input&&input.keys[0]==='SupportedFileTransferProtocols'){
            assert.deepEqual(frame[3],{key:['SupportedFileTransferProtocols']});
            assert.ok(outcome.events.some(event=>(event.data as {result?:{value?:string}[]})
              .result?.[0]?.value==='FTPS,HTTPS'));
          }
        }
        const diagnosticHold=(await owner.query<{id:string}>(`INSERT INTO charger_commands
          (id,organization_id,charging_device_id,command_type,protocol_version,command_payload,
            status,idempotency_key,requested_by_user_id,requested_at,sent_at,acknowledged_at,expires_at)
          VALUES (gen_random_uuid(),$1,$2,'OPERATOR_DIAGNOSTICS','1.6J','{}'::jsonb,
            'ACKNOWLEDGED',$3,$4,now(),now(),now(),now()+interval '1 minute') RETURNING id`,
          [organization,registered.id,`fixture-diagnostic-hold-${fixture}`,adminId])).rows[0]!.id;
        try {
          await assert.rejects(operator.enqueue(adminId,registered.id,'CONFIG_READ',
            `blocked-by-diagnostic-${fixture}`,{keys:['HeartbeatInterval']}),
          {code:'OCPP_CHARGER_BUSY'});
          for(const message of ['StatusNotification','MeterValues'] as const){
            const probe=await operator.enqueue(adminId,registered.id,'TRIGGER',
              `stop-${message}-diagnostic-${fixture}`,{message,port:2});
            const outbound=once(dynamic,'message');
            const dispatched=app.get(OcppCommandOutbox).drainLocalPending(1);
            const frame=JSON.parse((await outbound)[0].toString()) as unknown[];
            assert.deepEqual(frame.slice(2),['TriggerMessage',
              {requestedMessage:message,connectorId:2}]);
            dynamic.send(JSON.stringify([3,frame[1],{status:'Accepted'}]));
            assert.equal(await dispatched,1);
            assert.equal((await operator.status(adminId,registered.id,probe.operationId)).status,'ACKNOWLEDGED');
          }
        } finally {
          await owner.query("UPDATE charger_commands SET completed_at=now() WHERE id=$1",[diagnosticHold]);
        }
        assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
          [started.sessionId])).rows[0].status,'STOP_REQUESTED');
        console.log('PASS 1.6J acknowledged-stop observations are fenced and non-disruptive');
      }finally{
        await admin.organizationStatus(adminId,organization,'SUSPENDED');
      }
    }
    async function stopAndReplay16(){
      const txId=Number(protocolTransactionId);
      const base=Date.now();
      const at=(offset:number)=>new Date(base+offset).toISOString();
      for(const [offset,value,context] of [[10,'1499.05','Sample.Periodic'],
        [20,'1499.1','Sample.Periodic'],[40,'1499.1','Trigger']] as const){
        assert.equal((await exchange(dynamic,[2,`integer-stop-meter-${offset}`,'MeterValues',{
          connectorId:2,transactionId:txId,meterValue:[{timestamp:at(offset),
            sampledValue:[{value,unit:'Wh',context}]}],
        }]))[0],3);
      }
      const stopEnvelope={transactionId:txId,meterStop:1499,timestamp:at(30),reason:'Remote'};
      const periodic=(offset:number,value:string)=>({timestamp:at(offset),
        sampledValue:[{value,unit:'Wh',context:'Sample.Periodic'}]});
      const stopPayload={...stopEnvelope,transactionData:[periodic(15,'1499.08'),periodic(25,'1499.1')]};
      assertAcknowledged(await exchange(dynamic,[2,'stop-before-start','StopTransaction',{
        ...stopEnvelope,timestamp:'2020-01-01T00:00:00Z',
      }]));
      assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
        [started.sessionId])).rows[0].status,'STOP_REQUESTED');
      assert.equal((await owner.query('SELECT count(*)::int AS n FROM invoices WHERE charging_session_id=$1',
        [started.sessionId])).rows[0].n,0);
      const store=app.get(ChargingEvidenceStore);
      const ingest=store.ingest;
      const frame=[2,'fresh-physical-stop-16','StopTransaction',stopPayload];
      store.ingest=async function(evidence){
        assert.equal(evidence.sessionId,started.sessionId);
        throw new Error('Synthetic transient failure before evidence commit');
      };
      try{
        assert.equal((await exchange(dynamic,frame))[2],'InternalError');
        assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
          [started.sessionId])).rows[0].status,'STOP_REQUESTED');
        assert.equal((await exchange(dynamic,[2,frame[1],frame[2],{...stopPayload,meterStop:1500}]))[2],
          'ProtocolError');
      }finally{
        store.ingest=ingest;
      }
      const disconnected=once(dynamic,'close');
      dynamic.terminate();
      await disconnected;
      dynamic=await opened(connect(identity,protocol,registered.password));
      assert.equal((await exchange(dynamic,[2,'integer-stop-reconnected','Heartbeat',{}]))[0],3);
      store.ingest=async function(evidence){
        await ingest.call(this,evidence);
        throw new Error('Synthetic transient failure after evidence commit');
      };
      try{
        assert.equal((await exchange(dynamic,frame))[2],'InternalError');
        assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
          [started.sessionId])).rows[0].status,'COMPLETED');
      }finally{
        store.ingest=ingest;
      }
      // Once the physical session is complete, suspension no longer grants
      // recovery admission. Restore the fixture's normal admission to replay.
      await app.get(AdminActionsService).organizationStatus(adminId,organization,'ACTIVE');
      const accepted=await exchange(dynamic,frame);
      assert.equal(accepted[0],3);
      assert.deepEqual(await exchange(dynamic,frame),accepted);
      assert.equal((await exchange(dynamic,[2,'fresh-integer-stop-replay',
        'StopTransaction',stopEnvelope]))[0],3);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charging_session_events
        WHERE charging_session_id=$1 AND event_type='TRANSACTION_ENDED'`,[started.sessionId])).rows[0].n,1);
      const {ChargingInvoiceAccrualService}=await import('../dist/modules/charging/charging-invoice-accrual.service.js');
      const accrual=app.get(ChargingInvoiceAccrualService);
      const invoice=await accrual.accrue(started.sessionId);
      assert.deepEqual(await accrual.accrue(started.sessionId),invoice);
      assert.equal((await owner.query('SELECT count(*)::int AS n FROM invoices WHERE charging_session_id=$1',
        [started.sessionId])).rows[0].n,1);
      const boundary=(await owner.query(`SELECT end_meter_wh::text AS meter,energy_kwh::text AS energy
        FROM charging_sessions WHERE id=$1`,[started.sessionId])).rows[0];
      assert.deepEqual(boundary,{meter:'1499.000000',energy:'1.499000'});
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM meter_values
        WHERE charging_session_id=$1 AND measurand='Energy.Active.Import.Register'
          AND value=1499.08 AND context='Sample.Periodic'`,[started.sessionId])).rows[0].n,1);
      console.log('PASS 1.6J whole-Wh stop with embedded fractional periodic evidence, replay and one invoice');
      return accepted;
    }
    const ended=version==='1.6J'
      ? await stopAndReplay16()
      : await exchange(dynamic,[2,'fresh-physical-stop-201','TransactionEvent',{
        eventType:'Ended',timestamp:new Date().toISOString(),triggerReason:'RemoteStop',
        seqNo:3,transactionInfo:{transactionId,stoppedReason:'Remote'},
        evse:{id:1,connectorId:2},meterValue:[{timestamp:new Date().toISOString(),
          sampledValue:[{value:1500,context:'Transaction.End'}]}],
      }]);
    assert.equal(ended[0],3);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [started.sessionId])).rows[0].status,'COMPLETED');
    if(version==='2.0.1')await app.get(AdminActionsService).organizationStatus(adminId,organization,'ACTIVE');
    if(version==='1.6J'){
      const operator=app.get(OcppOperatorService);
      const diagnosticHold=(await owner.query<{id:string}>(`INSERT INTO charger_commands
        (id,organization_id,charging_device_id,command_type,protocol_version,command_payload,
          status,idempotency_key,requested_by_user_id,requested_at,sent_at,acknowledged_at,expires_at)
        VALUES (gen_random_uuid(),$1,$2,'OPERATOR_DIAGNOSTICS','1.6J','{}'::jsonb,
          'ACKNOWLEDGED',$3,$4,now(),now(),now(),now()+interval '1 minute') RETURNING id`,
        [organization,registered.id,`fixture-idle-diagnostic-${fixture}`,adminId])).rows[0]!.id;
      try {
        const probe=await operator.enqueue(adminId,registered.id,'TRIGGER',
          `idle-status-diagnostic-${fixture}`,{message:'StatusNotification',port:2});
        const outbound=once(dynamic,'message');
        const dispatched=app.get(OcppCommandOutbox).drainLocalPending(1);
        const frame=JSON.parse((await outbound)[0].toString()) as unknown[];
        assert.deepEqual(frame.slice(2),['TriggerMessage',
          {requestedMessage:'StatusNotification',connectorId:2}]);
        dynamic.send(JSON.stringify([3,frame[1],{status:'Accepted'}]));
        assert.equal(await dispatched,1);
        assert.equal((await operator.status(adminId,registered.id,probe.operationId)).status,'ACKNOWLEDGED');
      } finally {
        await owner.query("UPDATE charger_commands SET completed_at=now() WHERE id=$1",[diagnosticHold]);
      }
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
        [started.sessionId])).rows[0].energy,'1.499000');
      assert.equal((await exchange(dynamic,[2,'fresh-unmatched-meter-16','MeterValues',{
        connectorId:2,transactionId:999999,
        meterValue:[{timestamp:new Date().toISOString(),
          sampledValue:[{value:'1600',unit:'Wh'}]}],
      }]))[2],'PropertyConstraintViolation');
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
    if(version==='1.6J'){
      const next=await app.get(OcppCustomerStartService).requestStart(customer,{
        connectorId:secondConnector.id,idempotencyKey:`disputed-meter-start-${fixture}`});
      const outbound=once(dynamic,'message');
      const dispatch=app.get(OcppCommandOutbox).dispatch(next.commandId);
      const frame=JSON.parse((await outbound)[0].toString());
      dynamic.send(JSON.stringify([3,frame[1],{status:'Accepted'}]));
      await dispatch;
      const physical=await exchange(dynamic,[2,'meter-review-start','StartTransaction',{
        connectorId:2,idTag:frame[3].idTag,meterStart:0,timestamp:new Date().toISOString(),
      }]);
      assert.equal(physical[0],3);
      const txId=(physical[2] as {transactionId:number}).transactionId;
      const at=new Date(Date.now()+15);
      const stopTimestamp=new Date(+at+1).toISOString();
      const meter=(timestamp:string,value:string,context:string)=>({timestamp,
        sampledValue:[{value,unit:'Wh',context}]});
      assert.equal((await exchange(dynamic,[2,'meter-review-periodic','MeterValues',{
        connectorId:2,transactionId:txId,meterValue:[meter(at.toISOString(),'458.1','Sample.Periodic')],
      }]))[0],3);
      const stop={transactionId:txId,meterStop:457,timestamp:stopTimestamp};
      assert.deepEqual(await exchange(dynamic,[2,'meter-review-stop','StopTransaction',stop]),
        [3,'meter-review-stop',{}]);
      const reconciler=app.get(ChargingReconciliationService);
      await reconciler.recoverMissingMeters();
      assert.deepEqual((await owner.query(`SELECT status,end_meter_wh,energy_kwh FROM charging_sessions WHERE id=$1`,
        [next.sessionId])).rows[0],{status:'COMPLETED',end_meter_wh:null,energy_kwh:null});
      const disputedSnapshot=await (app.get(ChargingService) as unknown as {
        liveSnapshot(userId:string,sessionId:string):Promise<{
          latestMeter:unknown;metrics:{consumedEnergyKwh:string|null;estimatedCost:string|null}
        }>;
      }).liveSnapshot(customer,next.sessionId);
      assert.ok(disputedSnapshot.latestMeter,'legacy latest energy register remains available');
      assert.equal(disputedSnapshot.metrics.consumedEnergyKwh,null);
      assert.equal(disputedSnapshot.metrics.estimatedCost,null);
      const mislabeledBoundary={timestamp:stopTimestamp,sampledValue:[
        {value:'458.1',unit:'Wh',phase:'L1',context:'Transaction.End'},
        {value:'458.1',unit:'Wh'},
      ]};
      assert.equal((await exchange(dynamic,[2,'meter-review-sibling-context','MeterValues',{
        connectorId:2,transactionId:txId,meterValue:[mislabeledBoundary],
      }]))[0],4);
      assert.equal(await reconciler.recoverMissingMeters(),0);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoices
        WHERE charging_session_id=$1`,[next.sessionId])).rows[0].n,0);
      assert.equal((await exchange(dynamic,[2,'meter-review-final','MeterValues',{
        connectorId:2,transactionId:txId,meterValue:[meter(stopTimestamp,'458.2','Transaction.End')],
      }]))[0],3);
      assert.equal(await reconciler.recoverMissingMeters(),1);
      assert.equal(await reconciler.recoverMissingMeters(),0);
      assert.equal((await owner.query(`SELECT end_meter_wh::text FROM charging_sessions WHERE id=$1`,
        [next.sessionId])).rows[0].end_meter_wh,'458.200000');
      const accrual=app.get((await import('../dist/modules/charging/charging-invoice-accrual.service.js'))
        .ChargingInvoiceAccrualService);
      assert.deepEqual(await accrual.accrue(next.sessionId),await accrual.accrue(next.sessionId));
      assert.deepEqual((await owner.query(`SELECT
        (SELECT count(*)::int FROM invoices WHERE charging_session_id=$1) invoices,
        (SELECT count(*)::int FROM outbox_events resolved JOIN outbox_events alert
          ON alert.id::text=resolved.payload->>'alertId' WHERE resolved.aggregate_id=$1
          AND alert.event_type='CHARGING_METER_RECONCILIATION_REQUIRED') resolutions`,[next.sessionId])).rows[0],
      {invoices:1,resolutions:1});
      await exchange(dynamic,[2,'meter-review-available','StatusNotification',
        status(2,'Available',new Date(Math.max(Date.now(),+at+2)).toISOString())]);
      console.log('PASS 1.6J disputed stop reconciles only from independent exact-time Transaction.End and invoices once');
    }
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
      command_payload,'{connectionTimeoutSeconds}','2'::jsonb)
      WHERE id=$1`,[timedStart.commandId]);
    await owner.query(`UPDATE charging_devices SET vendor_configuration=jsonb_set(
      vendor_configuration,'{ocppConnectionTimeout,seconds}','2'::jsonb)
      WHERE id=$1`,[registered.id]);
    const timedAcknowledgedAt=(await owner.query(`SELECT acknowledged_at
      FROM charger_commands WHERE id=$1`,
    [timedStart.commandId])).rows[0].acknowledged_at as Date;
    const queuedTick=performance.now();
    await new Promise(resolve=>setTimeout(resolve,
      Math.max(0,timedAcknowledgedAt.getTime()+2_000-Date.now()+100)));
    await owner.query(`INSERT INTO outbox_events(id,aggregate_type,aggregate_id,
      event_type,payload,occurred_at) VALUES($1,'CHARGING_SESSION',$2,
      'CHARGING_RECONCILIATION_REQUIRED','{}',$3)`,
    [randomUUID(),timedStart.sessionId,new Date()]);
    const leaseEpoch=BigInt((await owner.query(`SELECT epoch::text FROM ocpp_connection_leases
      WHERE charging_device_id=$1`,[registered.id])).rows[0].epoch);
    // A charger clock slightly behind: stamps fall before ACK plus timeout.
    const delayedStatusAt=new Date(timedAcknowledgedAt.getTime()+500);
    await app.get(OcppDeviceRepository).recordStatus({id:registered.id,organizationId:organization,
      version,protocol:version==='1.6J'?'ocpp1.6':'ocpp2.0.1',connectionEpoch:leaseEpoch},
    `timeout-queued-available-${version}`,status(2,'Available',delayedStatusAt.toISOString()),{
      connectorNumber:2,evseNumericId:version==='2.0.1'?1:undefined,
      status:'AVAILABLE',errorCode:null,info:null,reportedAt:delayedStatusAt,
    },queuedTick);
    assert.equal(await app.get(OcppPendingStartService).recoverTimedOut(),0,
      'a frame received before deadline must not become post-deadline evidence while queued');
    assert.ok((await owner.query(`SELECT received_at FROM charger_events
      WHERE charging_device_id=$1 AND message_id=$2`,
    [registered.id,`timeout-queued-available-${version}`])).rows[0].received_at.getTime()<
    timedAcknowledgedAt.getTime()+2_000);
    assert.equal((await exchange(dynamic,[2,`timeout-stale-${version}`,
      'StatusNotification',status(2,'Available',
        new Date(timedAcknowledgedAt.getTime()-5_000).toISOString())]))[0],3);
    assert.equal(await app.get(OcppPendingStartService).recoverTimedOut(),0,
      'a late receipt of pre-ACK status cannot release a session');
    if(version==='1.6J'){
      const driftedAt=new Date(delayedStatusAt.getTime()-1_000).toISOString();
      assert.equal((await exchange(dynamic,[2,'timeout-preparing-16',
        'StatusNotification',status(2,'Preparing',driftedAt)]))[0],3);
      assert.equal((await exchange(dynamic,[2,'timeout-preparing-repeat-16',
        'StatusNotification',status(2,'Preparing',driftedAt)]))[0],3);
    }
    assert.equal((await exchange(dynamic,[2,`timeout-available-${version}`,
      'StatusNotification',status(2,'Available',version==='1.6J'?new Date().toISOString():
        new Date(timedAcknowledgedAt.getTime()+1_000).toISOString())]))[0],3);
    if(version==='1.6J'){
      assert.equal(await app.get(OcppPendingStartService).recoverTimedOut(),0,
        'a drifted Preparing clock cannot bypass the server receipt timeout');
      await new Promise(resolve=>setTimeout(resolve,2_100));
      assert.equal((await exchange(dynamic,[2,'timeout-late-available-16',
        'StatusNotification',status(2,'Available',new Date().toISOString())]))[0],3);
      // A distinct new Preparing transition after Available restarts the
      // observed cable timer; another Available immediately is insufficient.
      const newPreparingAt=new Date();
      assert.equal((await exchange(dynamic,[2,'timeout-new-preparing-16',
        'StatusNotification',status(2,'Preparing',newPreparingAt.toISOString())]))[0],3);
      assert.equal((await exchange(dynamic,[2,'timeout-new-available-16',
        'StatusNotification',status(2,'Available',new Date().toISOString())]))[0],3);
      assert.equal(await app.get(OcppPendingStartService).recoverTimedOut(),0);
      // Use the database receipt clock that the recovery predicate reads.
      // The local Docker clock can lag the test process after a time step.
      for(let attempt=0;attempt<160;attempt++){
        const ready=(await owner.query<{ready:boolean}>(`
          SELECT clock_timestamp()>=max(created_at)+interval '2 seconds' AS ready
          FROM connector_status_history WHERE connector_id=$1 AND status='PREPARING'
            AND source IN ('OCPP','OCPP_STALE')`,[secondConnector.id])).rows[0]?.ready;
        if(ready)break;
        if(attempt===159)throw new Error('Disposable Preparing receipt clock did not advance');
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      // The predicate also compares the two charger-reported times. The frame is
      // stamped by this process, whose clock can differ from the database's by
      // tens of milliseconds on a virtualised host, so wait on the stamping clock too.
      await new Promise(resolve=>setTimeout(resolve,
        Math.max(0,newPreparingAt.getTime()+2_000+1-Date.now())));
      assert.equal((await exchange(dynamic,[2,'timeout-new-late-available-16',
        'StatusNotification',status(2,'Available',new Date().toISOString())]))[0],3);
    }
    const changeRecoveryEpoch = async (epoch: string | null) => owner.query(`
      UPDATE connector_status_history h
      SET info='ocpp-epoch:'||COALESCE($2::text,l.epoch::text)
      FROM connectors c JOIN ocpp_connection_leases l ON l.charging_device_id=c.charging_device_id
      WHERE c.id=$1 AND h.connector_id=c.id AND h.recorded_at=c.last_status_at
        AND h.status='AVAILABLE' AND h.source='OCPP'`, [secondConnector.id, epoch]);
    assert.equal((await changeRecoveryEpoch('0')).rowCount,1);
    assert.equal(await app.get(OcppPendingStartService).recoverTimedOut(),0);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [timedStart.sessionId])).rows[0].status,'START_REQUESTED');
    assert.equal((await changeRecoveryEpoch(null)).rowCount,1);
    assert.equal(await app.get(OcppPendingStartService).recoverTimedOut(),1);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [timedStart.sessionId])).rows[0].status,'FAILED');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charging_session_events
      WHERE charging_session_id=$1 AND event_type='TRANSACTION_STARTED'`,
      [timedStart.sessionId])).rows[0].n,0);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_RESOLVED'`,
      [timedStart.sessionId])).rows[0].n,1);

    if(version==='1.6J'){
      const driftStart=await app.get(OcppCustomerStartService).requestStart(customer,{
        connectorId:secondConnector.id,idempotencyKey:`clock-drift-${fixture}`});
      const driftCall=once(dynamic,'message');
      const driftDispatch=app.get(OcppCommandOutbox).dispatch(driftStart.commandId);
      const driftFrame=JSON.parse((await driftCall)[0].toString()) as unknown[];
      dynamic.send(JSON.stringify([3,driftFrame[1],{status:'Accepted'}]));
      await driftDispatch;
      await owner.query(`UPDATE charger_commands SET command_payload=jsonb_set(
        command_payload,'{connectionTimeoutSeconds}','10'::jsonb) WHERE id=$1`,
      [driftStart.commandId]);
      await owner.query(`UPDATE charging_devices SET vendor_configuration=jsonb_set(
        vendor_configuration,'{ocppConnectionTimeout,seconds}','10'::jsonb) WHERE id=$1`,
      [registered.id]);
      const started=performance.now();
      const at=async(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,
        Math.max(0,ms-(performance.now()-started))));
      await at(1_000);
      const stalePreparingAt=new Date(Date.now()-20_000).toISOString();
      assert.equal((await exchange(dynamic,[2,'drift-stale-preparing-1s','StatusNotification',
        status(2,'Preparing',stalePreparingAt)]))[0],3);
      await at(8_000);
      const preparingAt=new Date().toISOString();
      assert.equal((await exchange(dynamic,[2,'drift-preparing-8s','StatusNotification',
        status(2,'Preparing',preparingAt)]))[0],3);
      await at(9_000);
      assert.equal((await exchange(dynamic,[2,'drift-stale-replay-9s','StatusNotification',
        status(2,'Preparing',stalePreparingAt)]))[0],3);
      assert.equal((await exchange(dynamic,[2,'drift-repeat-9s','StatusNotification',
        status(2,'Preparing',preparingAt)]))[0],3);
      await at(11_000);
      assert.equal((await exchange(dynamic,[2,'drift-available-11s','StatusNotification',
        status(2,'Available',new Date().toISOString())]))[0],3);
      assert.equal(await app.get(OcppPendingStartService).recoverTimedOut(),0,
        'Available at 11 seconds cannot release a start after Preparing arrived at 8 seconds');
      await at(18_500);
      assert.equal((await exchange(dynamic,[2,'drift-available-18s','StatusNotification',
        status(2,'Available',new Date().toISOString())]))[0],3);
      assert.equal(await app.get(OcppPendingStartService).recoverTimedOut(),1,
        'repeated Preparing must not restart the same continuous timer');
      assert.equal((await owner.query(`SELECT status FROM charging_sessions WHERE id=$1`,
        [driftStart.sessionId])).rows[0].status,'FAILED');
    }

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
    const lateAlertIds:string[]=[];
    for(const suffix of ['existing','second']){
      const messageId=suffix==='existing'?`failed-late-${version}`:
        `failed-late-second-${version}`;
      if(suffix==='second')await owner.query(`INSERT INTO charger_events(id,organization_id,
        charging_device_id,protocol_version,action,message_id,direction,payload,
        received_at,processing_status,error) VALUES($1,$2,$3,$4,
        'LateStartIncident',$5,'IN',jsonb_build_object('sessionId',$6::uuid,
          'connectorId',$7::uuid,'evseId',$8::uuid),$9,'PENDING',
          'LATE_PHYSICAL_START_UNRESOLVED')`,
      [randomUUID(),organization,registered.id,version,messageId,timedStart.sessionId,
        secondConnector.id,freshEvse.id,await fixtureReceiptTime()]);
      lateAlertIds.push((await owner.query(`INSERT INTO outbox_events(id,aggregate_type,
        aggregate_id,event_type,payload,occurred_at) VALUES($1,'CHARGING_SESSION',$2,
        'CHARGING_RECONCILIATION_REQUIRED',jsonb_build_object('sessionId',$2::uuid,
          'reason','LATE_PHYSICAL_START_UNRESOLVED','chargerId',$3::uuid,
          'connectorId',$4::uuid,'messageId',$5::text),clock_timestamp()) RETURNING id`,
      [randomUUID(),timedStart.sessionId,registered.id,secondConnector.id,messageId])).rows[0].id);
    }
    await owner.query(`INSERT INTO outbox_events(id,aggregate_type,aggregate_id,event_type,
      payload,occurred_at) VALUES($1,'CHARGING_SESSION',$2,
      'CHARGING_RECONCILIATION_REQUIRED','{}',clock_timestamp())`,
    [randomUUID(),timedStart.sessionId]);
    await assert.rejects(pending.operatorResolve(adminId,timedStart.sessionId,
      'fixture-failed-late-start-no-transaction',failedObservedAt),
      {code:'RECOVERY_NOT_VERIFIED'});
    await refreshAvailable(`failed-reconcile-fresh-available-${version}`);
    assert.equal((await pending.operatorResolve(adminId,timedStart.sessionId,
      'fixture-failed-late-start-no-transaction-fresh',failedObservedAt)).status,'FAILED');
    for(const alertId of lateAlertIds)assert.equal((await owner.query(`SELECT count(*)::int AS n
      FROM outbox_events WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_RESOLVED'
        AND payload->>'alertId'=$2`,[timedStart.sessionId,alertId])).rows[0].n,1);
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
    assert.equal((await changeRecoveryEpoch('0')).rowCount,1);
    await assert.rejects(pending.operatorResolve(adminId,operatorStart.sessionId,
      'fixture-charger-screen-no-transaction',observedAt),{code:'RECOVERY_NOT_VERIFIED'});
    assert.equal((await changeRecoveryEpoch(null)).rowCount,1);
    const operatorAlert=randomUUID();
    await owner.query(`UPDATE charger_commands SET status='UNKNOWN' WHERE id=$1`,
      [operatorStart.commandId]);
    await owner.query(`INSERT INTO outbox_events(id,aggregate_type,aggregate_id,
      event_type,payload,occurred_at) VALUES($1,'CHARGER_COMMAND',$2,
      'OCPP_COMMAND_RECONCILIATION_REQUIRED','{}',now())`,
    [operatorAlert,operatorStart.commandId]);
    const operatorUnknownBefore=(await app.get(OcppOperationsService).snapshot()).unknownCommands;
    assert.equal((await app.get(OcppPendingStartService).operatorResolve(
      adminId,operatorStart.sessionId,'fixture-charger-screen-no-transaction',
      observedAt)).status,'CANCELLED');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_RESOLVED'
        AND payload->>'alertId'=$2`,[operatorStart.commandId,operatorAlert])).rows[0].n,1);
    assert.equal((await app.get(OcppOperationsService).snapshot()).unknownCommands,
      operatorUnknownBefore-1,'verified no-transaction closure removes the exact UNKNOWN command');
    // Preserve the pre-existing delayed-evidence fixture's ACK state after
    // testing the operational UNKNOWN counter in isolation.
    await owner.query(`UPDATE charger_commands SET status='ACKNOWLEDGED' WHERE id=$1`,
      [operatorStart.commandId]);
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
    const cancelAlert=randomUUID();
    await owner.query(`INSERT INTO outbox_events(id,aggregate_type,aggregate_id,
      event_type,payload,occurred_at) VALUES($1,'CHARGER_COMMAND',$2,
      'OCPP_COMMAND_RECONCILIATION_REQUIRED','{}',now())`,
    [cancelAlert,contender.commandId]);
    assert.equal((await pending.cancelCustomer(customer,contender.sessionId)).status,
      'CANCELLED');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_RESOLVED'
        AND payload->>'alertId'=$2`,[contender.commandId,cancelAlert])).rows[0].n,1);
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
      payload,occurred_at) SELECT $1,'CHARGING_SESSION',$2::uuid,
      'CHARGING_RECONCILIATION_REQUIRED','{}',GREATEST(clock_timestamp(),
        max(occurred_at)+interval '1 millisecond')
      FROM outbox_events WHERE aggregate_id=$2::uuid`,[randomUUID(),operatorStart.sessionId]);
    await assert.rejects(pending.operatorResolve(adminId,operatorStart.sessionId,
      'fixture-historical-available',historicalIncidentObservedAt),
      {code:'RECOVERY_NOT_VERIFIED'});
    // A local Docker clock step can put a synthetic observation ahead of the
    // next receipt. Wait for a safe margin before the fresh status evidence.
    for(let attempt=0;attempt<160;attempt++){
      const passed=(await owner.query<{passed:boolean}>(
        "SELECT clock_timestamp()>=$1::timestamptz+interval '3 seconds' AS passed",
        [historicalIncidentObservedAt])).rows[0]!.passed;
      if(passed)break;
      if(attempt===159)throw new Error('Disposable recovery clock did not advance');
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    await refreshAvailable(`late-historical-fresh-${version}`);
    assert.equal((await pending.operatorResolve(adminId,operatorStart.sessionId,
      'fixture-historical-available-fresh',historicalIncidentObservedAt)).status,'CANCELLED');
    // The refused 2.0.1 start is stored evidence: its transaction and sequence cannot carry another body.
    if(version==='2.0.1')assert.equal((await exchange(dynamic,[2,'late-sequence-reused','TransactionEvent',{
      ...latePayload,timestamp:new Date().toISOString()}]))[2],'PropertyConstraintViolation');
    const lateStart=version==='1.6J'?
      await exchange(dynamic,[2,`late-cancelled-start-${version}`,'StartTransaction',{
        ...latePayload,timestamp:new Date().toISOString()}]):
      await exchange(dynamic,[2,`late-cancelled-start-${version}`,'TransactionEvent',{
        ...latePayload,timestamp:new Date().toISOString(),
        transactionInfo:{...latePayload.transactionInfo!,transactionId:`${lateTransactionId}-cancelled`},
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
    const sendingStart=await app.get(OcppCustomerStartService).requestStart(customer,{
      connectorId:secondConnector.id,
      idempotencyKey:`sending-recovery-${version.replaceAll('.','')}-${fixture}`});
    const sendingCall=once(dynamic,'message');
    const sendingDispatch=app.get(OcppCommandOutbox).dispatch(sendingStart.commandId);
    const sendingFrame=JSON.parse((await sendingCall)[0].toString()) as unknown[];
    assert.equal(sendingFrame[0],2);
    const sentMarker=(await owner.query(`SELECT status,sent_at FROM charger_commands WHERE id=$1`,
      [sendingStart.commandId])).rows[0];
    assert.equal(sentMarker.status,'SENDING');
    assert.ok(sentMarker.sent_at);
    const sendingObservedAt=await fixtureRecoveryObservation();
    await refreshAvailable(`sending-recovery-available-${version}`);
    assert.equal((await pending.operatorResolve(adminId,sendingStart.sessionId,
      'fixture-sending-command-no-transaction',sendingObservedAt)).status,'CANCELLED');
    dynamic.send(JSON.stringify([3,sendingFrame[1],{status:'Accepted'}]));
    await sendingDispatch;
    await app.get(OcppCommandOutbox).reconcileExpired();
    assert.deepEqual((await owner.query(`SELECT status,error_code FROM charger_commands
      WHERE id=$1`,[sendingStart.commandId])).rows[0],{
        status:'UNKNOWN',error_code:'OPERATOR_VERIFIED_NO_TRANSACTION'});
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events alert
      WHERE alert.aggregate_type='CHARGER_COMMAND' AND alert.aggregate_id=$1
        AND alert.event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'
        AND EXISTS (SELECT 1 FROM outbox_events resolved WHERE
          resolved.aggregate_type=alert.aggregate_type AND resolved.aggregate_id=alert.aggregate_id
          AND resolved.event_type='CHARGING_RECONCILIATION_RESOLVED'
          AND resolved.payload->>'alertId'=alert.id::text)`,
    [sendingStart.commandId])).rows[0].n,1);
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
    await owner.query(`UPDATE charger_commands SET status='UNKNOWN',
      error_code='EXPIRED_BEFORE_SEND' WHERE id=$1`,[unsentStart.commandId]);
    const unsentAlert=randomUUID();
    await owner.query(`INSERT INTO outbox_events(id,aggregate_type,aggregate_id,
      event_type,payload,occurred_at) VALUES($1,'CHARGER_COMMAND',$2,
      'OCPP_COMMAND_RECONCILIATION_REQUIRED','{}',now())`,
    [unsentAlert,unsentStart.commandId]);
    const cancelUnknownBefore=(await app.get(OcppOperationsService).snapshot()).unknownCommands;
    assert.equal((await app.get(OcppPendingStartService).cancelCustomer(
      customer,unsentStart.sessionId)).status,'CANCELLED');
    assert.deepEqual((await owner.query(`SELECT status,error_code,sent_at
      FROM charger_commands WHERE id=$1`,[unsentStart.commandId])).rows[0],{
        status:'UNKNOWN',error_code:'EXPIRED_BEFORE_SEND',sent_at:null});
    assert.equal((await app.get(OcppOperationsService).snapshot()).unknownCommands,
      cancelUnknownBefore-1,'proven-unsent cancellation removes the exact UNKNOWN command');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_RESOLVED'
        AND payload->>'alertId'=$2`,[unsentStart.commandId,unsentAlert])).rows[0].n,1);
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
    for(const change of ['suspension','credential-revocation','token-expiry',
      'reservation-cancelled','remoteStart-disabled','remoteStop-disabled','profile-expired'] as const){
      if(change==='profile-expired'&&version!=='1.6J')continue;
      const blocked=await app.get(OcppCustomerStartService).requestStart(customer,{
        connectorId:secondConnector.id,idempotencyKey:`final-${change}-${version.replaceAll('.','')}-${fixture}`});
      if(change==='profile-expired'){
        const expiredProfile={chargingProfileId:82,stackLevel:0,
          chargingProfilePurpose:'TxProfile',chargingProfileKind:'Relative',
          validTo:new Date(Date.now()-60_000).toISOString(),chargingSchedule:{
            duration:600,chargingRateUnit:'A',chargingSchedulePeriod:[{startPeriod:0,limit:16}]}};
        await owner.query(`UPDATE charger_commands SET command_payload=jsonb_set(
          command_payload,'{chargingProfile}',$2::jsonb) WHERE id=$1`,
        [blocked.commandId,JSON.stringify(expiredProfile)]);
      }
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
          else if(change==='remoteStart-disabled'||change==='remoteStop-disabled')
            await config.capability(adminId,registered.id,{capabilityKey:change==='remoteStart-disabled'?
              'remoteStart':'remoteStop',isSupported:false});
          else if(change==='profile-expired')return validate(...args);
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
        assert.equal(changed,change!=='profile-expired',
          'Only an expired profile may be vetoed before the final serialized check');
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
        else if(change==='remoteStart-disabled'||change==='remoteStop-disabled')
          await config.capability(adminId,registered.id,{capabilityKey:change==='remoteStart-disabled'?
            'remoteStart':'remoteStop',isSupported:true});
      }
      await owner.query("UPDATE charging_sessions SET status='FAILED' WHERE id=$1",[blocked.sessionId]);
      if(change==='suspension'||change==='credential-revocation'){
        // Maintenance may close the socket while its organization or credential is inactive.
        if(dynamic.readyState!==WebSocket.CLOSED){
          const closed=once(dynamic,'close');
          dynamic.terminate();
          await closed;
        }
        dynamic=await opened(connect(identity,protocol,registered.password));
        assert.equal((await exchange(dynamic,[2,`final-${createHash('sha256').update(change).digest('hex').slice(0,8)}-reauth-${version}`,'Heartbeat',{}]))[0],3);
        await refreshAvailable(`final-${change}-available-${version}`);
      }
      console.log(`PASS ${version} start checks ${change} at the final socket boundary`);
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
    if(version==='1.6J'){
      const quarantinedId=randomUUID(),quarantinedTx=2147000000;
      await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
        charging_device_id,evse_id,connector_id,authorization_id,charging_token_id,
        status,start_source,protocol_transaction_id,started_at,start_meter_wh,failure_code)
        SELECT $1,organization_id,user_id,station_id,charging_device_id,evse_id,
          connector_id,authorization_id,charging_token_id,'FAILED',start_source,
          $2::text,now()-interval '30 seconds',1000,
          'TEST_TERMINAL_EVIDENCE_UNAVAILABLE'
        FROM charging_sessions WHERE id=$3`,[quarantinedId,quarantinedTx,started.sessionId]);
      const terminal={transactionId:quarantinedTx,meterStop:1100,
        timestamp:new Date().toISOString()};
      const terminalId=`quarantined-stop-${fixture}`;
      assert.equal((await exchange(dynamic,[2,terminalId,'StopTransaction',terminal]))[0],3);
      assert.equal((await exchange(dynamic,[2,terminalId,'StopTransaction',terminal]))[0],3);
      assert.deepEqual((await owner.query(`SELECT status,stopped_at,energy_kwh
        FROM charging_sessions WHERE id=$1`,[quarantinedId])).rows[0],
      {status:'FAILED',stopped_at:null,energy_kwh:null});
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoices
        WHERE charging_session_id=$1`,[quarantinedId])).rows[0].n,0);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_events
        WHERE charging_device_id=$1 AND action='StopTransaction' AND message_id=$2
          AND processing_status='PENDING'`,[registered.id,terminalId])).rows[0].n,1);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
        WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_REQUIRED'
          AND payload->>'reason'='QUARANTINED_TERMINAL_EVIDENCE'
          AND payload->>'messageId'=$2`,[quarantinedId,terminalId])).rows[0].n,1);
      console.log('PASS 1.6J quarantined delayed StopTransaction is audited once without billing');
    }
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
    await owner.query(`UPDATE connector_status_history h
      SET created_at=d.last_connected_at+interval '19 milliseconds'
      FROM charging_devices d WHERE h.connector_id=$1 AND h.source='OCPP' AND d.id=$2`,
    [secondConnector.id,registered.id]);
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
    // The gateway records this evidence asynchronously after the charger answers its own
    // discovery request, so wait (bounded) for it; the predicate itself is unchanged.
    let timeoutEvidence:{seconds?:number;verifiedAt?:string}|undefined;
    for(const deadline=Date.now()+10_000;;await new Promise(resolve=>setTimeout(resolve,100))){
      timeoutEvidence=(await owner.query(`SELECT vendor_configuration
        FROM charging_devices WHERE id=$1`,[registered.id])).rows[0].vendor_configuration?.ocppConnectionTimeout;
      if(Number.isInteger(timeoutEvidence?.seconds)||Date.now()>=deadline)break;
    }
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
  for(const [version,protocol] of [['1.6J','ocpp1.6'],['2.0.1','ocpp2.0.1']] as const){
    const fixtureDevice=operatorFixtures[version]!;
    const name=fixtureDevice.name;
    await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,protocol_version,
      charge_point_identity,security_profile,connection_status)
      VALUES($1,$2,$3,$4,$5,2,'DISCONNECTED')`,[fixtureDevice.id,organization,station,version,name]);
    const credential=await config.provisionCredential(adminId,fixtureDevice.id,{});
    const unit={id:fixtureDevice.id,password:credential.password};
    const evse=await config.addEvse(adminId,unit.id,{evseUid:name,numericId:1});
    const operatorConnector=await config.addConnector(adminId,unit.id,{evseId:evse.id,connectorNumber:1,
      standard:'IEC_62196_T2',powerType:'AC_3_PHASE'});
    await config.commissionCharger(adminId,unit.id);
    await config.capability(adminId,unit.id,{capabilityKey:'remoteStart',isSupported:true});
    await config.capability(adminId,unit.id,{capabilityKey:'remoteStop',isSupported:true});
    let ws=await opened(connect(name,protocol,unit.password));
    let operatorClose: { code:number; reason:string }|undefined;
    ws.on('close',(code,reason)=>{operatorClose={code,reason:reason.toString()};});
    const bootFrame=version==='1.6J'?[2,'operator-boot','BootNotification',
      {chargePointVendor:'Test',chargePointModel:'Test',firmwareVersion:'safe-1.0'}]:
      [2,'operator-boot','BootNotification',{reason:'PowerUp',
        chargingStation:{model:'Test',vendorName:'Test',firmwareVersion:'safe-1.0'}}];
    assert.equal((await exchange(ws,bootFrame))[0],3);
    await new Promise(resolve=>setTimeout(resolve,100));
    const ops=app.get(OcppOperatorService),outbox=app.get(OcppCommandOutbox);
    process.env.OCPP_COMMAND_WORKER_ENABLED='true';
    const issue=async(kind:Parameters<typeof ops.enqueue>[2],body:unknown,key:string,
      reply:Record<string,unknown>|undefined,
      beforeAck?:(frame:[number,string,string,Record<string,unknown>],operationId:string)=>Promise<void>)=>{
      const queued=await ops.enqueue(adminId,unit.id,kind,key,body);
      assert.deepEqual(await ops.enqueue(adminId,unit.id,kind,key,body),queued);
      const receive=nextOperatorFrame(ws);
      const dispatch=kind==='AVAILABILITY'?outbox.drainLocalPending(1).then(count=>count===1):
        outbox.dispatch(queued.operationId);
      // Socket delivery is observed on a later event-loop turn. A completed
      // local dispatch promise can legitimately precede the message event.
      const raw=await receive;
      const frame=JSON.parse(raw[0].toString()) as [number,string,string,Record<string,unknown>];
      await beforeAck?.(frame,queued.operationId);
      if(reply)ws.send(JSON.stringify([3,frame[1],reply]));
      assert.equal(await dispatch,true);
      return {frame,queued};
    };
    const leaseEpoch=BigInt((await owner.query(`SELECT epoch::text FROM ocpp_connection_leases
      WHERE charging_device_id=$1`,[unit.id])).rows[0].epoch);
    const staleProbe=await app.get(OcppDeviceRepository).connectionTimeoutProbeStartedAt(
      unit.id,leaseEpoch);
    await owner.query(`UPDATE charging_devices SET vendor_configuration=jsonb_set(
      vendor_configuration,'{ocppConnectionTimeout}',
      jsonb_build_object('seconds',1,'verifiedAt',to_jsonb(clock_timestamp())),true)
      WHERE id=$1`,[unit.id]);
    const readback=Promise.withResolvers<void>();
    const readbackListener=(data:WebSocket.RawData)=>{
      const frame=JSON.parse(data.toString()) as [number,string,string,Record<string,unknown>];
      if(frame[0]!==2||frame[2]!==
          (version==='1.6J'?'GetConfiguration':'GetVariables'))return;
      // opened() already answers the discovery CALL. Observe it here without
      // emitting a second CALLRESULT, which would close the socket as invalid.
      readback.resolve();
    };
    const internals=gateway as unknown as {commands:{idle:(id:string,socket:WebSocket)=>boolean};
      connections:Map<string,WebSocket>};
    const router=internals.commands;
    const routerIdle=()=>{const serverSocket=internals.connections.get(unit.id);
      return !!serverSocket&&router.idle(unit.id,serverSocket);};
    ws.on('message',readbackListener);
    try{
      await issue('CONFIG_WRITE',{key:'ConnectionTimeOut',value:45},
        `timeout-write-${version.replaceAll('.','')}`,
        version==='1.6J'?{status:'Accepted'}:{setVariableResult:[{
          component:{name:'TxCtrlr'},variable:{name:'EVConnectionTimeout'},
          attributeStatus:'Accepted'}]},async()=>{
          const old=(await owner.query(`SELECT vendor_configuration->'ocppConnectionTimeout' AS proof
            FROM charging_devices WHERE id=$1`,[unit.id])).rows[0].proof;
          assert.equal(old,null);
          assert.equal(await app.get(OcppDeviceRepository).recordConnectionTimeout(
            unit.id,leaseEpoch,1,staleProbe),false);
        });
      await Promise.race([readback.promise,new Promise((_,reject)=>setTimeout(()=>reject(
        new Error('Timeout readback not sent')),5_000))]);
      for(let attempt=0;attempt<100;attempt++){
        const value=(await owner.query(`SELECT vendor_configuration->'ocppConnectionTimeout'->>'seconds' AS seconds
          FROM charging_devices WHERE id=$1`,[unit.id])).rows[0].seconds;
        if(value==='45')break;
        if(attempt===99)throw new Error('Fresh timeout readback was not persisted');
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      // Keep answering any already-queued discovery read until the router
      // releases its slot. The first response can precede a second queued
      // readback when the test database is slow.
      for(let attempt=0;attempt<200&&!routerIdle();attempt++){
        if(attempt===199){
          const state=(router as unknown as {states:Map<string,{pending:Map<string,{action:string}>;
            queue:Array<{action:string}>;pumping:boolean}>}).states.get(unit.id);
          throw new Error(`${version} timeout readback did not release the router: `+
            JSON.stringify({pending:[...state?.pending.values()??[]].map(x=>x.action),
              queue:state?.queue.map(x=>x.action),pumping:state?.pumping,
              serverSocket:!!internals.connections.get(unit.id),
              clientState:ws.readyState,close:operatorClose}));
        }
        await new Promise(resolve=>setTimeout(resolve,25));
      }
    }finally{ws.off('message',readbackListener);}
    console.log(`PASS ${version} timeout write invalidates stale proof and requires current readback`);
    if(!gateway.isLocalChargerReady(unit.id,version)){
      ws=await opened(connect(name,protocol,unit.password));
      assert.equal((await exchange(ws,[2,`timeout-probe-reconnect-${version}`,
        'Heartbeat',{}]))[0],3);
      assert.equal(gateway.isLocalChargerReady(unit.id,version),true);
    }
    // A charger response can reach this fixture before the gateway has
    // completed its database-backed response handling. Start the held-CALL
    // test only after the preceding timeout readback releases the router.
    for(let attempt=0;attempt<200&&!routerIdle();attempt++){
      if(attempt===199)throw new Error(`${version} timeout readback did not release the router`);
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    const configAction=version==='1.6J'?'GetConfiguration':'GetVariables';
    // Hold the router queue with a request the simulator does not auto-answer;
    // its built-in timeout discovery responder must not clear this slot.
    const configPayload=version==='1.6J'?{key:['TransactionMessageAttempts']}:{getVariableData:[{
      component:{name:'AuthCtrlr'},variable:{name:'LocalAuthorizeOffline'},attributeType:'Actual'}]};
    const firstMessage=nextOperatorFrame(ws);
    const heldCommand=gateway.sendCommand(unit.id,version,configAction,configPayload,5_000);
    let heldFailure:string|undefined;
    void heldCommand.catch(error=>{heldFailure=error instanceof Error?
      `${error.name}: ${error.message}`:String(error);});
    const heldRejected=assert.rejects(heldCommand);
    const firstRead=JSON.parse((await firstMessage.catch(error=>{
      throw new Error(`${version} held configuration CALL was not sent: `+
        JSON.stringify({heldFailure,clientState:ws.readyState,close:operatorClose,
          serverSocket:!!internals.connections.get(unit.id)}),{cause:error});
    }))[0].toString()) as unknown[];
    assert.equal(firstRead[2],configAction);
    const oldSocketActions:string[]=[];
    const observeOld=(data:WebSocket.RawData)=>{
      const frame=JSON.parse(data.toString()) as unknown[];
      if(frame[0]===2)oldSocketActions.push(String(frame[2]));
    };
    ws.on('message',observeOld);
    const queuedProbe=(gateway as unknown as {discoverConnectionTimeout:(
      identity:{id:string;version:'1.6J'|'2.0.1';credentialId:string},
      socket:WebSocket,defer:boolean)=>Promise<boolean>}).discoverConnectionTimeout(
      {id:unit.id,version,credentialId:credential.id},ws,false);
    await new Promise(resolve=>setTimeout(resolve,25));
    const oldSocket=ws;
    const oldClosed=once(oldSocket,'close');
    oldSocket.terminate();await oldClosed;
    ws=await opened(connect(name,protocol,unit.password));
    await heldRejected;
    await queuedProbe;
    oldSocket.off('message',observeOld);
    assert.deepEqual(oldSocketActions,[]);
    assert.equal((await exchange(ws,[2,`timeout-handover-heart-${version}`,'Heartbeat',{}]))[0],3);
    console.log(`PASS ${version} queued timeout discovery cannot write on replaced socket`);
    const offlineKeys=['LocalAuthorizeOffline','LocalPreAuthorize','AllowOfflineTxForUnknownId'];
    const offlineVariables=['LocalAuthorizeOffline','LocalPreAuthorize','OfflineTxForUnknownIdEnabled']
      .map(name=>({component:{name:'AuthCtrlr'},variable:{name}}));
    for(const key of offlineKeys){
      await assert.rejects(ops.enqueue(adminId,unit.id,'CONFIG_WRITE',`forbidden-auth-setting-${key}`,
        {key,value:1}),{code:'INVALID_OCPP_OPERATOR_REQUEST'});
    }
    const values=['false','true','fixture-untrusted-config-text'];
    const policyRead=await issue('CONFIG_READ',{keys:offlineKeys},'offline-policy-read',
      version==='1.6J'?{configurationKey:offlineKeys.map((key,i)=>({
        key,readonly:false,value:values[i],
      }))}:{getVariableResult:offlineVariables.map((selection,i)=>({
        ...selection,attributeStatus:'Accepted',attributeValue:values[i],
      }))});
    assert.deepEqual(policyRead.frame.slice(2),version==='1.6J'
      ?['GetConfiguration',{key:offlineKeys}]:['GetVariables',{getVariableData:offlineVariables}]);
    const policyResult=await ops.status(adminId,unit.id,policyRead.queued.operationId);
    const reported=policyResult.events.find(event=>(event.data as {result?:unknown}).result)?.data;
    assert.deepEqual((reported as {result:Array<{value?:string}>}).result.map(entry=>entry.value),
      ['false','true',undefined]);
    assert.doesNotMatch(JSON.stringify(policyResult),/fixture-untrusted-config-text/);
    console.log(`PASS ${version} offline authorization diagnostics are read-only and sanitize device values`);
    const {frame:availability,queued:availabilityQueued}=await issue('AVAILABILITY',{port:1,state:'Inoperative'},
      'availability-test',{status:'Accepted'});
    assert.equal(availability[2],'ChangeAvailability');
    assert.equal((await ops.status(adminId,unit.id,availabilityQueued.operationId)).completedAt,null);
    assert.equal(await app.get(PrismaService).withPlatformTransaction(tx=>
      app.get(OcppAdmissionState).activeForNewWork(tx,unit.id)),false);
    const unavailableAt=(await fixtureReceiptTime()).toISOString();
    assert.equal((await exchange(ws,[2,`operator-idle-unavailable-${version}`,'StatusNotification',
      version==='1.6J'?{connectorId:1,status:'Unavailable',errorCode:'NoError',timestamp:unavailableAt}:
        {evseId:1,connectorId:1,connectorStatus:'Unavailable',timestamp:unavailableAt}]))[0],3);
    assert.ok((await ops.status(adminId,unit.id,availabilityQueued.operationId)).completedAt);
    await issue('AVAILABILITY',{port:1,state:'Operative'},
      'availability-restore-test',{status:'Accepted'});
    const availableAt=(await fixtureReceiptTime()).toISOString();
    assert.equal((await exchange(ws,[2,`operator-idle-available-${version}`,'StatusNotification',
      version==='1.6J'?{connectorId:1,status:'Available',errorCode:'NoError',timestamp:availableAt}:
        {evseId:1,connectorId:1,connectorStatus:'Available',timestamp:availableAt}]))[0],3);
    const localListVersion=await issue('LOCAL_LIST_VERSION',{},'oca-empty-local-list',
      version==='1.6J'?{listVersion:0}:{versionNumber:0});
    assert.deepEqual(localListVersion.frame.slice(2),['GetLocalListVersion',{}]);
    const localListResult=await ops.status(adminId,unit.id,localListVersion.queued.operationId);
    assert.equal(localListResult.status,'ACKNOWLEDGED');
    assert.ok(localListResult.events.some(e=>(e.data as {result?:{version:number}}).result?.version===0));
    if(version==='1.6J'){
      const before=(await owner.query(`SELECT count(*)::int AS n FROM charger_commands
        WHERE charging_device_id=$1`,[unit.id])).rows[0].n;
      await assert.rejects(ops.enqueue(adminId,unit.id,'CUSTOMER_INFO','customer-info-16j',
        {report:true,clear:false,customerIdentifier:'cust-16j'}),/requires OCPP 2\.0\.1/);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_commands
        WHERE charging_device_id=$1`,[unit.id])).rows[0].n,before);
      console.log('PASS 1.6J CustomerInformation is refused without queuing a command');
    }
    if(version==='2.0.1'){
      const secret1='fixture-customer-record-alpha',secret2='fixture-customer-record-beta';
      const subject={idToken:'VALID-IDTOKEN-1',type:'ISO14443'};
      const notify=async(socket:WebSocket,id:string,payload:Record<string,unknown>)=>
        exchange(socket,[2,id,'NotifyCustomerInformation',
          {generatedAt:new Date().toISOString(),...payload}]);
      const reportsOf=async(operationId:string)=>(await ops.status(adminId,unit.id,operationId))
        .events.map(e=>e.data as {requestId?:number;seqNo?:number;tbc?:boolean;empty?:boolean})
        .filter(d=>d.seqNo!==undefined);
      const reportState=async(operationId:string)=>(await ops.status(adminId,unit.id,operationId) as unknown as
        {report:{state:string;receivedParts:number;missingSeqNo:number[];finalSeqNo?:number}}).report;
      const storedCount=async(text:string)=>(await owner.query(`SELECT ((SELECT count(*) FROM charger_events WHERE payload::text LIKE $1)
        +(SELECT count(*) FROM charger_commands WHERE command_payload::text LIKE $1))::int AS n`,
      [`%${text}%`])).rows[0].n as number;

      // TC_N_27_CSMS: report=true, clear=false with an idToken; data is returned.
      const n27=await issue('CUSTOMER_INFO',{report:true,clear:false,idToken:subject},'oca-n27-getdata',{status:'Accepted'});
      assert.equal(n27.frame[2],'CustomerInformation');
      const n27Request=n27.frame[3] as {requestId:number;report:boolean;clear:boolean;idToken:unknown};
      assert.deepEqual({report:n27Request.report,clear:n27Request.clear,idToken:n27Request.idToken},
        {report:true,clear:false,idToken:subject});
      assert.ok(Number.isSafeInteger(n27Request.requestId)&&n27Request.requestId>0);
      const n27Done=await ops.status(adminId,unit.id,n27.queued.operationId);
      assert.equal(n27Done.status,'ACKNOWLEDGED');
      assert.ok(n27Done.completedAt,'operation is terminal once the station answered');
      // Acknowledging the command is not report completion.
      assert.equal((await reportState(n27.queued.operationId)).state,'PENDING');
      assert.deepEqual(await notify(ws,'n27-report',{data:secret1,seqNo:0,requestId:n27Request.requestId}),
        [3,'n27-report',{}]);
      assert.deepEqual(await reportState(n27.queued.operationId),
        {state:'COMPLETE',receivedParts:1,missingSeqNo:[],finalSeqNo:0});
      const n27Reports=await reportsOf(n27.queued.operationId);
      assert.equal(n27Reports.length,1);
      assert.deepEqual({requestId:n27Reports[0]!.requestId,seqNo:n27Reports[0]!.seqNo,empty:n27Reports[0]!.empty},
        {requestId:n27Request.requestId,seqNo:0,empty:false});
      console.log('PASS TC_N_27_CSMS get customer information with data');

      // TC_N_28_CSMS: Accepted, no data (empty string per N09.FR.06).
      const n28=await issue('CUSTOMER_INFO',{report:true,clear:false,idToken:subject},'oca-n28-nodata',{status:'Accepted'});
      const n28Id=(n28.frame[3] as {requestId:number}).requestId;
      assert.notEqual(n28Id,n27Request.requestId);
      assert.deepEqual(await notify(ws,'n28-report',{data:'',seqNo:0,requestId:n28Id}),[3,'n28-report',{}]);
      assert.equal((await reportsOf(n28.queued.operationId))[0]!.empty,true);
      console.log('PASS TC_N_28_CSMS get customer information without data');

      // TC_N_29_CSMS: the station rejects; no report follows and the operation is rejected.
      const n29Request=(op:{frame:[number,string,string,Record<string,unknown>]})=>
        (op.frame[3] as {requestId:number}).requestId;
      const n29=await issue('CUSTOMER_INFO',{report:true,clear:false,idToken:subject},'oca-n29-reject',{status:'Rejected'});
      const n29Status=await ops.status(adminId,unit.id,n29.queued.operationId);
      assert.equal(n29Status.status,'REJECTED');
      assert.deepEqual(await reportsOf(n29.queued.operationId),[]);
      assert.equal((await reportState(n29.queued.operationId)).state,'NOT_EXPECTED');
      // A report that cites a rejected request is not correlated to it.
      assert.deepEqual(await notify(ws,'n29-late',{data:secret1,seqNo:0,requestId:n29Request(n29)}),
        [3,'n29-late',{}]);
      assert.equal((await reportState(n29.queued.operationId)).state,'NOT_EXPECTED');
      assert.deepEqual(await reportsOf(n29.queued.operationId),[]);
      console.log('PASS TC_N_29_CSMS rejected customer information request');

      // TC_N_30_CSMS: combined clear+report, reported in two ordered parts (tbc).
      const n30=await issue('CUSTOMER_INFO',{report:true,clear:true,idToken:subject},'oca-n30-clearrep',{status:'Accepted'});
      assert.deepEqual({report:(n30.frame[3] as {report:boolean}).report,clear:(n30.frame[3] as {clear:boolean}).clear},
        {report:true,clear:true});
      const n30Id=(n30.frame[3] as {requestId:number}).requestId;
      assert.deepEqual(await notify(ws,'n30-part-1',{data:secret1,seqNo:0,tbc:true,requestId:n30Id}),[3,'n30-part-1',{}]);
      assert.equal((await reportState(n30.queued.operationId)).state,'PENDING');
      assert.deepEqual(await notify(ws,'n30-part-2',{data:secret2,seqNo:1,tbc:false,requestId:n30Id}),[3,'n30-part-2',{}]);
      assert.deepEqual((await reportsOf(n30.queued.operationId)).map(r=>[r.seqNo,r.tbc]),[[0,true],[1,false]]);
      assert.deepEqual(await reportState(n30.queued.operationId),
        {state:'COMPLETE',receivedParts:2,missingSeqNo:[],finalSeqNo:1});
      const identity={id:unit.id,organizationId:organization,version:'2.0.1' as const,protocol:'ocpp2.0.1',
        connectionEpoch:BigInt((await owner.query(`SELECT epoch::text FROM ocpp_connection_leases
          WHERE charging_device_id=$1`,[unit.id])).rows[0].epoch)};
      const partRows=async()=>(await owner.query(`SELECT count(*)::int AS n FROM charger_events
        WHERE charging_device_id=$1 AND action='NotifyCustomerInformation'
          AND payload->>'operationId'=$2`,[unit.id,n30.queued.operationId])).rows[0].n as number;
      assert.equal(await partRows(),2);
      // The same CALL re-recorded, and an identical part under a new message id, are idempotent.
      await app.get(OcppDeviceRepository).recordCustomerInformationReport(identity as never,'n30-part-2',
        {data:secret2,seqNo:1,tbc:false,requestId:n30Id});
      assert.deepEqual(await notify(ws,'n30-part-2-retry',{data:secret2,seqNo:1,tbc:false,requestId:n30Id}),
        [3,'n30-part-2-retry',{}]);
      assert.equal(await partRows(),2);
      assert.equal((await reportState(n30.queued.operationId)).state,'COMPLETE');
      const partSnapshot=async()=>(await owner.query(`SELECT id,payload FROM charger_events
        WHERE charging_device_id=$1 AND action='NotifyCustomerInformation'
          AND payload->>'operationId'=$2 ORDER BY received_at,id`,[unit.id,n30.queued.operationId])).rows;
      const beforeConflict=await partSnapshot();
      // A different payload for an already reported sequence number is a conflict.
      assert.deepEqual(await notify(ws,'n30-part-2-conflict',{data:secret1,seqNo:1,tbc:false,requestId:n30Id}),
        [3,'n30-part-2-conflict',{}]);
      assert.equal(await partRows(),3);
      assert.equal((await reportState(n30.queued.operationId)).state,'CONFLICT');
      // Audit integrity: a conflicting repeat never rewrites or replaces the original part.
      const afterConflict=await partSnapshot();
      assert.deepEqual(afterConflict.filter(r=>(r.payload as {conflict?:boolean}).conflict!==true),beforeConflict);
      assert.equal(afterConflict.length,beforeConflict.length+1);
      assert.ok((await reportsOf(n30.queued.operationId)).some(r=>(r as {conflict?:boolean}).conflict===true));
      // Repeating the same conflicting part is itself idempotent.
      await notify(ws,'n30-part-2-conflict-retry',{data:secret1,seqNo:1,tbc:false,requestId:n30Id});
      assert.equal(await partRows(),3);
      console.log('PASS TC_N_30_CSMS clear and report with sequenced parts and duplicate handling');

      // TC_N_31_CSMS: clear+report, nothing stored on the station (empty data).
      const n31=await issue('CUSTOMER_INFO',{report:true,clear:true,idToken:subject},'oca-n31-clearnod',{status:'Accepted'});
      const n31Id=(n31.frame[3] as {requestId:number}).requestId;
      assert.deepEqual(await notify(ws,'n31-report',{data:'',seqNo:0,requestId:n31Id}),[3,'n31-report',{}]);
      assert.equal((await reportsOf(n31.queued.operationId))[0]!.empty,true);
      assert.equal((await reportState(n31.queued.operationId)).state,'COMPLETE');
      console.log('PASS TC_N_31_CSMS clear and report without data');

      // TC_N_32_CSMS: clear only (report=false); the station still confirms with a notification.
      const n32=await issue('CUSTOMER_INFO',{report:false,clear:true,customerIdentifier:'CUST-0001'},
        'oca-n32-clearonly',{status:'Accepted'});
      assert.deepEqual({report:(n32.frame[3] as {report:boolean}).report,clear:(n32.frame[3] as {clear:boolean}).clear,
        customerIdentifier:(n32.frame[3] as {customerIdentifier:string}).customerIdentifier},
      {report:false,clear:true,customerIdentifier:'CUST-0001'});
      const n32Id=(n32.frame[3] as {requestId:number}).requestId;
      assert.equal((await reportState(n32.queued.operationId)).state,'PENDING');
      assert.deepEqual(await notify(ws,'n32-cleared',{data:'',seqNo:0,requestId:n32Id}),[3,'n32-cleared',{}]);
      assert.equal((await reportState(n32.queued.operationId)).state,'COMPLETE');

      // A skipped sequence number is detected and cannot be completed later.
      const gap=await issue('CUSTOMER_INFO',{report:true,clear:false,idToken:subject},'oca-gap-report',{status:'Accepted'});
      const gapId=(gap.frame[3] as {requestId:number}).requestId;
      await notify(ws,'gap-0',{data:secret1,seqNo:0,tbc:true,requestId:gapId});
      await notify(ws,'gap-2',{data:secret2,seqNo:2,tbc:false,requestId:gapId});
      assert.deepEqual(await reportState(gap.queued.operationId),
        {state:'INCOMPLETE',receivedParts:2,missingSeqNo:[1],finalSeqNo:2});
      // A report that never starts at seqNo 0 is incomplete too.
      const late=await issue('CUSTOMER_INFO',{report:true,clear:false,idToken:subject},'oca-late-start',{status:'Accepted'});
      await notify(ws,'late-1',{data:secret1,seqNo:1,tbc:false,requestId:(late.frame[3] as {requestId:number}).requestId});
      assert.deepEqual((await reportState(late.queued.operationId)).missingSeqNo,[0]);
      console.log('PASS TC_N_32_CSMS clear without report');

      // Correlation: each operation lists only its own reports.
      assert.deepEqual((await reportsOf(n27.queued.operationId)).map(r=>r.requestId),[n27Request.requestId]);
      assert.deepEqual((await reportsOf(n28.queued.operationId)).map(r=>r.requestId),[n28Id]);

      // Hostile sequence numbers are bounded: never expanded, flagged as anomalies.
      const hostile=await issue('CUSTOMER_INFO',{report:true,clear:false,idToken:subject},'oca-hostile-seq',{status:'Accepted'});
      const hostileId=(hostile.frame[3] as {requestId:number}).requestId;
      for(const [label,seqNo] of [['huge',2_000_000_000],['limit',256],['negative',-1]] as const)
        assert.deepEqual(await notify(ws,`hostile-${label}`,{data:secret1,seqNo,tbc:false,requestId:hostileId}),
          [3,`hostile-${label}`,{}]);
      const hostileStarted=performance.now();
      const hostileReport=await reportState(hostile.queued.operationId);
      assert.ok(performance.now()-hostileStarted<2_000);
      assert.equal(hostileReport.state,'CONFLICT');
      assert.ok(hostileReport.missingSeqNo.length<=256);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_events
        WHERE charging_device_id=$1 AND action='NotifyCustomerInformation'
          AND payload->>'operationId'=$2 AND payload->>'outOfRange'='true' AND NOT (payload ? 'seqNo')`,
      [unit.id,hostile.queued.operationId])).rows[0].n,3);
      // Malformed station frames are protocol errors and store nothing.
      const beforeMalformed=await owner.query(`SELECT count(*)::int AS n FROM charger_events
        WHERE charging_device_id=$1 AND action='NotifyCustomerInformation'`,[unit.id]);
      for(const bad of [{data:'x'.repeat(513),seqNo:0,requestId:hostileId},
          {data:'',seqNo:1.5,requestId:hostileId},{data:'',seqNo:'0',requestId:hostileId},
          {data:'',seqNo:0,requestId:'1'},{data:'',seqNo:0,requestId:hostileId,tbc:'no'}])
        assert.equal((await notify(ws,`malformed-${JSON.stringify(bad).length}`,bad))[0],4);
      assert.deepEqual((await owner.query(`SELECT count(*)::int AS n FROM charger_events
        WHERE charging_device_id=$1 AND action='NotifyCustomerInformation'`,[unit.id])).rows,beforeMalformed.rows);
      // A full-size report is exact and the stored parts per operation are capped, so reading
      // them back is complete and deterministic.
      const capped=await issue('CUSTOMER_INFO',{report:true,clear:false,idToken:subject},'oca-cap-report',{status:'Accepted'});
      const cappedId=(capped.frame[3] as {requestId:number}).requestId;
      const repository=app.get(OcppDeviceRepository);
      const cappedIdentity={id:unit.id,organizationId:organization,version:'2.0.1' as const,protocol:'ocpp2.0.1',
        connectionEpoch:BigInt((await owner.query(`SELECT epoch::text FROM ocpp_connection_leases
          WHERE charging_device_id=$1`,[unit.id])).rows[0].epoch)};
      for(let seqNo=0;seqNo<256;seqNo++)
        await repository.recordCustomerInformationReport(cappedIdentity as never,`cap-${seqNo}`,
          {data:`part-${seqNo}`,seqNo,tbc:seqNo<255,requestId:cappedId});
      assert.deepEqual(await reportState(capped.queued.operationId),
        {state:'COMPLETE',receivedParts:256,missingSeqNo:[],finalSeqNo:255});
      for(let seqNo=0;seqNo<260;seqNo++)
        await repository.recordCustomerInformationReport(cappedIdentity as never,`cap-conflict-${seqNo}`,
          {data:`other-${seqNo}`,seqNo:seqNo%256,tbc:seqNo%256<255,requestId:cappedId});
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_events
        WHERE charging_device_id=$1 AND action='NotifyCustomerInformation' AND payload->>'operationId'=$2`,
      [unit.id,capped.queued.operationId])).rows[0].n,512);
      const cappedStatus=async()=>(await ops.status(adminId,unit.id,capped.queued.operationId)) as unknown as
        {events:Array<{data:{seqNo?:number;conflict?:boolean}}>;report:{state:string}};
      const firstRead=await cappedStatus(),secondRead=await cappedStatus();
      assert.equal(firstRead.events.filter(e=>e.data.seqNo!==undefined).length,512);
      assert.equal(firstRead.report.state,'CONFLICT');
      assert.deepEqual(secondRead.events.map(e=>e.data),firstRead.events.map(e=>e.data));
      console.log('PASS CustomerInformation bounded sequence and part processing');

      // Unsolicited, uncorrelated and unknown-request notifications are acknowledged
      // but never attach to an operation or create one.
      const commandsBefore=(await owner.query(`SELECT count(*)::int AS n FROM charger_commands
        WHERE charging_device_id=$1`,[unit.id])).rows[0].n;
      assert.deepEqual(await notify(ws,'unsolicited-1',{data:secret1,seqNo:0,requestId:2_000_000_001}),
        [3,'unsolicited-1',{}]);
      // A malformed report (no request id) is a protocol error, not a stored event.
      const notificationRows=async()=>(await owner.query(`SELECT count(*)::int AS n FROM charger_events
        WHERE charging_device_id=$1 AND action='NotifyCustomerInformation'`,[unit.id])).rows[0].n as number;
      const rowsBefore=await notificationRows();
      assert.equal((await notify(ws,'unsolicited-malformed',{data:'',seqNo:0}))[0],4);
      assert.equal(await notificationRows(),rowsBefore);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_commands
        WHERE charging_device_id=$1`,[unit.id])).rows[0].n,commandsBefore);
      for(const op of [n27,n28,n29,n30,n31,n32])
        assert.ok(!(await reportsOf(op.queued.operationId)).some(r=>r.requestId===2_000_000_001));
      assert.deepEqual((await owner.query(`SELECT payload->>'correlated' AS c,payload->>'operationId' AS o
        FROM charger_events WHERE charging_device_id=$1 AND action='NotifyCustomerInformation'
          AND (payload->>'requestId')::bigint=2000000001`,[unit.id])).rows,[{c:'false',o:null}]);
      assert.equal((await reportState(n27.queued.operationId)).state,'COMPLETE');
      assert.equal((await reportState(n29.queued.operationId)).state,'NOT_EXPECTED');
      console.log('PASS unsolicited and malformed NotifyCustomerInformation are bounded');

      // Tenant isolation and identity ownership: a station in another organization that
      // reuses a request id can neither appear in nor alter this operation.
      const foreignName=`foreign-201-${fixture}`;
      const foreign=await config.provisionCharger(adminId,{stationId:unaffectedStation,
        identity:foreignName,protocolVersion:'2.0.1'});
      const foreignEvse=await config.addEvse(adminId,foreign.id,{evseUid:`foreign-201-${fixture}`,numericId:1});
      await config.addConnector(adminId,foreign.id,{evseId:foreignEvse.id,connectorNumber:1,
        standard:'IEC_62196_T2',powerType:'AC_3_PHASE'});
      await config.commissionCharger(adminId,foreign.id);
      const foreignSocket=await opened(connect(foreignName,'ocpp2.0.1',foreign.password));
      assert.equal((await exchange(foreignSocket,[2,'foreign-early','NotifyCustomerInformation',
        {data:'',seqNo:0,generatedAt:new Date().toISOString(),requestId:n27Request.requestId}]))[2],'ProtocolError');
      assert.equal((await exchange(foreignSocket,[2,'foreign-boot','BootNotification',{reason:'PowerUp',
        chargingStation:{model:'Test',vendorName:'Test',firmwareVersion:'safe-1.0'}}]))[0],3);
      assert.deepEqual(await notify(foreignSocket,'foreign-report',{data:secret2,seqNo:7,
        requestId:n27Request.requestId}),[3,'foreign-report',{}]);
      assert.deepEqual((await reportsOf(n27.queued.operationId)).map(r=>r.seqNo),[0]);
      const foreignRow=(await owner.query(`SELECT organization_id,charging_device_id FROM charger_events
        WHERE payload->>'seqNo'='7' AND action='NotifyCustomerInformation'
          AND charging_device_id=$1`,[foreign.id])).rows;
      assert.deepEqual(foreignRow,[{organization_id:unaffectedOrg,charging_device_id:foreign.id}]);
      // Nothing from the foreign charger reached the operation or any other tenant's charger.
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_events
        WHERE action='NotifyCustomerInformation' AND charging_device_id<>$1
          AND organization_id=$2`,[foreign.id,unaffectedOrg])).rows[0].n,0);
      await assert.rejects(ops.status(adminId,foreign.id,n27.queued.operationId),/not found/i);
      const foreignClosed=once(foreignSocket,'close');foreignSocket.terminate();await foreignClosed;
      console.log('PASS CustomerInformation tenant isolation and identity ownership');

      // Privacy: neither station customer data nor the subject identifiers are stored in clear.
      for(const needle of [secret1,secret2,'VALID-IDTOKEN-1','CUST-0001'])
        assert.equal(await storedCount(needle),0,`stored: ${needle}`);
      assert.doesNotMatch(JSON.stringify(await ops.status(adminId,unit.id,n30.queued.operationId)),
        new RegExp(`${secret1}|${secret2}|VALID-IDTOKEN-1`));
      console.log('PASS CustomerInformation stores and exposes no customer data');
    }
    if(version==='1.6J'){
      const clearedCache=await issue('CLEAR_CACHE',{},'oca-16-clear-cache',{status:'Accepted'});
      assert.deepEqual(clearedCache.frame.slice(2),['ClearCache',{}]);
      const cacheResult=await ops.status(adminId,unit.id,clearedCache.queued.operationId);
      assert.equal(cacheResult.status,'ACKNOWLEDGED');
      assert.ok(cacheResult.completedAt);
      console.log('PASS TC_061_CSMS and TC_042_2_CSMS clear cache and empty local list version');
      const failedUnlock=await issue('UNLOCK',{connectorId:1},'oca-unlock-failure',{status:'UnlockFailed'});
      assert.deepEqual(failedUnlock.frame.slice(2),['UnlockConnector',{connectorId:1}]);
      const failedUnlockStatus=await ops.status(adminId,unit.id,failedUnlock.queued.operationId);
      assert.equal(failedUnlockStatus.status,'REJECTED');
      assert.ok(failedUnlockStatus.events.some(e=>(e.data as {status?:string}).status==='UnlockFailed'));
      const {frame}=await issue('PROFILE_SET',{connectorId:0,chargingProfileId:12,stackLevel:0,
        chargingProfilePurpose:'ChargePointMaxProfile',chargingProfileKind:'Absolute',
        startSchedule:new Date().toISOString(),chargingRateUnit:'A',duration:360,
        periods:[{startPeriod:0,limit:16}]},'profile-test',{status:'Accepted'});
      assert.equal(frame[2],'SetChargingProfile');
      const scheduleStart=(await fixtureReceiptTime()).toISOString();
      const scheduled=await issue('COMPOSITE',{connectorId:1,duration:300,chargingRateUnit:'A'},
        'profile-composite',{status:'Accepted',connectorId:1,scheduleStart,
          chargingSchedule:{duration:300,chargingRateUnit:'A',chargingSchedulePeriod:[{startPeriod:0,limit:16}]}});
      assert.deepEqual(scheduled.frame.slice(2),['GetCompositeSchedule',
        {connectorId:1,duration:300,chargingRateUnit:'A'}]);
      assert.ok((await ops.status(adminId,unit.id,scheduled.queued.operationId)).events
        .some(e=>(e.data as {result?:{periods?:Array<{limit:number}>}}).result?.periods?.[0]?.limit===16));
      const cleared=await issue('PROFILE_CLEAR',{chargingProfileId:12},'profile-clear',{status:'Accepted'});
      assert.deepEqual(cleared.frame.slice(2),['ClearChargingProfile',{id:12}]);
    }else{
      const scheduleStart=(await fixtureReceiptTime()).toISOString();
      const schedule={evseId:1,scheduleStart,duration:300,chargingRateUnit:'A',
        chargingSchedulePeriod:[{startPeriod:0,limit:16,numberPhases:1,phaseToUse:1}]};
      const composite=await issue('COMPOSITE',{connectorId:1,duration:300,chargingRateUnit:'A'},
        'composite-201-valid',{status:'Accepted',schedule});
      const compositeResult=await ops.status(adminId,unit.id,composite.queued.operationId);
      assert.ok(compositeResult.events.some(e=>{
        const value=(e.data as {result?:{evseId?:number;scheduleStart?:string;
          periods?:Array<{phaseToUse?:number}>}}).result;
        return value?.evseId===1&&value.scheduleStart===scheduleStart&&
          value.periods?.[0]?.phaseToUse===1;
      }));
      const wrong=await issue('COMPOSITE',{connectorId:1,duration:300,chargingRateUnit:'A'},
        'composite-201-wrong-evse',{status:'Accepted',schedule:{...schedule,evseId:2}});
      assert.equal((await ops.status(adminId,unit.id,wrong.queued.operationId)).status,'REJECTED');
    }
    {
      // Certification workflows: TC_067, TC_023_2/3, TC_043_3/4/5 (1.6J); TC_B_06..B_09, TC_B_42/B_44 (2.0.1).
      const device=(await owner.query(`SELECT organization_id,station_id FROM charging_devices WHERE id=$1`,[unit.id])).rows[0];
      const userId=(await owner.query('SELECT id FROM users ORDER BY created_at LIMIT 1')).rows[0].id;
      const tag=()=>`T${randomBytes(6).toString('hex')}`;
      const addToken=async(idTag:string,type:string,issuer:string|null,status:string,validUntil:string|null)=>{
        const id=randomUUID();
        await owner.query(`INSERT INTO charging_tokens(id,user_id,token_uid_hash,token_type,issuer_organization_id,status,valid_until)
          VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,userId,createHash('sha256').update(idTag).digest('hex'),type,issuer,status,validUntil]);
        return id;
      };
      if(version==='1.6J'){
        const criteria={connectorId:1,chargingProfilePurpose:'TxDefaultProfile',stackLevel:2};
        const byCriteria=await issue('PROFILE_CLEAR',criteria,'tc067-clear-criteria',{status:'Accepted'});
        assert.deepEqual(byCriteria.frame.slice(2),['ClearChargingProfile',criteria]);
        const clearAll=await issue('PROFILE_CLEAR',{all:true},'tc067-clear-all',{status:'Accepted'});
        assert.deepEqual(clearAll.frame.slice(2),['ClearChargingProfile',{}]);
        console.log('PASS 1.6J TC_067_CSMS clear by id, by criteria and all remaining profiles');
        const expiry=new Date(Date.now()+3_600_000).toISOString();
        const [a,b,c]=[tag(),tag(),tag()];
        for(const id of [a,b,c])await addToken(id,'RFID',device.organization_id,'ACTIVE',null);
        const full=await issue('SEND_LOCAL_LIST',{listVersion:1,updateType:'Full',entries:[{idTag:a,expiryDate:expiry},{idTag:b,expiryDate:expiry}]},
          'tc043-full',{status:'Accepted'});
        assert.deepEqual(full.frame.slice(2),['SendLocalList',{listVersion:1,updateType:'Full',localAuthorizationList:[
          {idTag:a,idTagInfo:{status:'Accepted',expiryDate:expiry}},{idTag:b,idTagInfo:{status:'Accepted',expiryDate:expiry}}]}]);
        assert.equal((await ops.status(adminId,unit.id,full.queued.operationId)).status,'ACKNOWLEDGED');
        const diff=await issue('SEND_LOCAL_LIST',{listVersion:2,updateType:'Differential',entries:[{idTag:c,expiryDate:expiry},{idTag:a,remove:true}]},
          'tc043-differential',{status:'Accepted'});
        assert.deepEqual(diff.frame.slice(2),['SendLocalList',{listVersion:2,updateType:'Differential',localAuthorizationList:[
          {idTag:c,idTagInfo:{status:'Accepted',expiryDate:expiry}},{idTag:a}]}]);
        const failed=await issue('SEND_LOCAL_LIST',{listVersion:3,updateType:'Full',entries:[{idTag:a,expiryDate:expiry}]},
          'tc043-failed',{status:'Failed'});
        const failedStatus=await ops.status(adminId,unit.id,failed.queued.operationId);
        assert.equal(failedStatus.status,'REJECTED');
        assert.ok(failedStatus.events.some(e=>(e.data as {status?:string}).status==='Failed'));
        const mismatch=await issue('SEND_LOCAL_LIST',{listVersion:1,updateType:'Differential',entries:[{idTag:c,remove:true}]},
          'tc043-mismatch',{status:'VersionMismatch'});
        assert.equal((await ops.status(adminId,unit.id,mismatch.queued.operationId)).status,'REJECTED');
        // Only explicitly named, active, organization-issued RFID tokens may leave the CSMS.
        const [appTag,foreignTag,revokedTag,lapsedTag,unknownTag]=[tag(),tag(),tag(),tag(),tag()];
        await addToken(appTag,'APP',device.organization_id,'ACTIVE',null);
        await addToken(foreignTag,'RFID',null,'ACTIVE',null);
        await addToken(revokedTag,'RFID',device.organization_id,'REVOKED',null);
        await addToken(lapsedTag,'RFID',device.organization_id,'ACTIVE',new Date(Date.now()-60_000).toISOString());
        const before=(await owner.query('SELECT count(*)::int n FROM charger_commands WHERE charging_device_id=$1',[unit.id])).rows[0].n;
        for(const bad of [appTag,foreignTag,revokedTag,lapsedTag,unknownTag])
          await assert.rejects(ops.enqueue(adminId,unit.id,'SEND_LOCAL_LIST',`tc043-bad-${bad}`,
            {listVersion:9,updateType:'Full',entries:[{idTag:bad,expiryDate:expiry}]}),{code:'OCPP_LOCAL_LIST_TOKEN_NOT_AUTHORIZED'});
        await assert.rejects(ops.enqueue(adminId,unit.id,'SEND_LOCAL_LIST','tc043-too-long',
          {listVersion:9,updateType:'Full',entries:[{idTag:a,expiryDate:new Date(Date.now()+400*86_400_000).toISOString()}]}),
          {code:'OCPP_LOCAL_LIST_TOKEN_NOT_AUTHORIZED'});
        assert.equal((await owner.query('SELECT count(*)::int n FROM charger_commands WHERE charging_device_id=$1',[unit.id])).rows[0].n,before);
        console.log('PASS 1.6J TC_043_3/4/5_CSMS SendLocalList Full, Differential, Failed and authorized-token gate');
        // TC_023_2/3_CSMS: the exact refusal reason for a known token.
        const connector=(await owner.query('SELECT id,evse_id FROM connectors WHERE charging_device_id=$1 ORDER BY connector_number LIMIT 1',[unit.id])).rows[0];
        const known=async(idTag:string,status:string,validUntil:string|null)=>{
          const tokenId=await addToken(idTag,'RFID',device.organization_id,status,validUntil);
          const authorizationId=randomUUID();
          await owner.query(`INSERT INTO charging_authorizations(id,user_id,charging_token_id,organization_id,station_id,
            charging_device_id,evse_id,connector_id,authorization_method,status,authorized_at,expires_at)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,'RFID','EXPIRED',now()-interval '2 hours',now()-interval '1 hour')`,
          [authorizationId,userId,tokenId,device.organization_id,device.station_id,unit.id,connector.evse_id,connector.id]);
          await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,charging_device_id,evse_id,
            connector_id,charging_token_id,authorization_id,status,start_source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'CANCELLED','APP')`,
          [randomUUID(),device.organization_id,userId,device.station_id,unit.id,connector.evse_id,connector.id,tokenId,authorizationId]);
        };
        const [expiredTag,blockedTag,laterTag]=[tag(),tag(),tag()];
        await known(expiredTag,'ACTIVE',new Date(Date.now()-60_000).toISOString());
        await known(blockedTag,'REVOKED',null);
        await known(laterTag,'ACTIVE',new Date(Date.now()+3_600_000).toISOString());
        const authorize=async(idTag:string)=>((await exchange(ws,[2,`authorize-${idTag}`,'Authorize',{idTag}]))[2] as
          {idTagInfo:{status:string}}).idTagInfo.status;
        assert.equal(await authorize(expiredTag),'Expired');
        assert.equal(await authorize(blockedTag),'Blocked');
        assert.equal(await authorize(laterTag),'Invalid');
        assert.equal(await authorize(unknownTag),'Invalid');
        // A token this charger has never seen is not classified, even if it exists elsewhere.
        assert.equal(await authorize(foreignTag),'Invalid');
        // Preconfigured tokens of this tenant that were never used on the charger.
        const [freshExpired,freshBlocked,freshValid]=[tag(),tag(),tag()];
        await addToken(freshExpired,'RFID',device.organization_id,'ACTIVE',new Date(Date.now()-60_000).toISOString());
        await addToken(freshBlocked,'RFID',device.organization_id,'REVOKED',null);
        await addToken(freshValid,'RFID',device.organization_id,'ACTIVE',new Date(Date.now()+3_600_000).toISOString());
        assert.equal(await authorize(freshExpired),'Expired');
        assert.equal(await authorize(freshBlocked),'Blocked');
        assert.equal(await authorize(freshValid),'Invalid');
        console.log('PASS 1.6J TC_023_2/TC_023_3_CSMS Authorize reports Expired and Blocked for tenant tokens only');
        const all=await issue('CONFIG_READ_ALL',{},'tc019-1-read-all',{configurationKey:[
          {key:'HeartbeatInterval',readonly:false,value:'300'},{key:'AuthorizeRemoteTxRequests',readonly:false,value:'true'},
          {key:'AuthorizationKey',readonly:false,value:'123456'},{key:'VendorSecret',readonly:false,value:'do-not-store'}]});
        assert.deepEqual(all.frame.slice(2),['GetConfiguration',{}]);
        const allResult=JSON.stringify((await ops.status(adminId,unit.id,all.queued.operationId)).events);
        assert.match(allResult,/VendorSecret/);
        assert.match(allResult,/"value":"300"/);
        assert.doesNotMatch(allResult,/do-not-store|123456/);
        console.log('PASS 1.6J TC_019_1_CSMS retrieve-all GetConfiguration without storing secrets');
      }else{
        const readKeys=['OfflineThreshold','AuthorizeRemoteStart','ItemsPerMessageGetVariables','BytesPerMessageGetReport'] as const;
        const targets=[{component:{name:'OCPPCommCtrlr'},variable:{name:'OfflineThreshold'}},
          {component:{name:'AuthCtrlr'},variable:{name:'AuthorizeRemoteStart'}},
          {component:{name:'DeviceDataCtrlr'},variable:{name:'ItemsPerMessage',instance:'GetVariables'}},
          {component:{name:'DeviceDataCtrlr'},variable:{name:'BytesPerMessage',instance:'GetReport'}}];
        const read=await issue('CONFIG_READ',{keys:[...readKeys]},'tcb06-read',{getVariableResult:targets.map((t,i)=>
          ({...t,attributeStatus:'Accepted',attributeValue:['600','true','4','4096'][i]}))});
        assert.deepEqual(read.frame.slice(2),['GetVariables',{getVariableData:targets}]);
        const readResult=(await ops.status(adminId,unit.id,read.queued.operationId)).events
          .map(e=>(e.data as {result?:Array<{variable:string;value?:string}>}).result).find(Boolean)!;
        assert.deepEqual(readResult.map(r=>r.value),['600','true','4','4096']);
        const write=await issue('CONFIG_WRITE',{key:'OfflineThreshold',value:123},'tcb09-write',{setVariableResult:[
          {attributeStatus:'Accepted',component:{name:'OCPPCommCtrlr'},variable:{name:'OfflineThreshold'}}]});
        assert.deepEqual(write.frame.slice(2),['SetVariables',{setVariableData:[{component:{name:'OCPPCommCtrlr'},
          variable:{name:'OfflineThreshold'},attributeValue:'123'}]}]);
        await assert.rejects(ops.enqueue(adminId,unit.id,'CONFIG_WRITE','tcb10-auth-write',
          {key:'AuthorizeRemoteStart',value:0}),{code:'INVALID_OCPP_OPERATOR_REQUEST'});
        console.log('PASS 2.0.1 TC_B_06/B_07/B_08/B_09_CSMS device-model read and OfflineThreshold write');
        const profileWire={configurationSlot:2,connectionData:{ocppVersion:'OCPP20',ocppTransport:'JSON',
          ocppCsmsUrl:`wss://ocpp-fixture.example.test/ocpp/${encodeURIComponent(fixtureDevice.name)}`,
          messageTimeout:30,securityProfile:2,ocppInterface:'Wired0'}};
        const accepted=await issue('SET_NETWORK_PROFILE',{configurationSlot:2},'tcb42-accepted',{status:'Accepted'});
        assert.deepEqual(accepted.frame.slice(2),['SetNetworkProfile',profileWire]);
        assert.equal((await ops.status(adminId,unit.id,accepted.queued.operationId)).status,'ACKNOWLEDGED');
        const failed=await issue('SET_NETWORK_PROFILE',{configurationSlot:2},'tcb44-failed',{status:'Failed'});
        const failedStatus=await ops.status(adminId,unit.id,failed.queued.operationId);
        assert.equal(failedStatus.status,'REJECTED');
        assert.ok(failedStatus.events.some(e=>(e.data as {status?:string}).status==='Failed'));
        for(const unsafe of [{securityProfile:1},{ocppCsmsUrl:'ws://evil.example.test/ocpp/x'}])
          await assert.rejects(ops.enqueue(adminId,unit.id,'SET_NETWORK_PROFILE',`tcb42-unsafe-${Object.keys(unsafe)[0]}`,
            {configurationSlot:2,...unsafe}),{code:'INVALID_OCPP_OPERATOR_REQUEST'});
        console.log('PASS 2.0.1 TC_B_42/TC_B_44_CSMS SetNetworkProfile keeps Security Profile 2 and the CSMS endpoint');
      }
    }
    await config.capability(adminId,unit.id,{capabilityKey:'certificateSigning',isSupported:true});
    const peer=operatorFixtures[version==='1.6J'?'2.0.1':'1.6J']!;
    const badCsr=await exchange(ws,[2,'other-station-csr','SignCertificate',{csr:peer.csr}]);
    assert.deepEqual(badCsr[2],{status:'Rejected'});
    const altered=Buffer.from(fixtureDevice.csr.replace(/-----[^-]+-----|\s/g,''),'base64');
    altered[altered.length-1]=altered[altered.length-1]!^1;
    const alteredCsr='-----BEGIN CERTIFICATE REQUEST-----\n'+altered.toString('base64')+
      '\n-----END CERTIFICATE REQUEST-----\n';
    assert.deepEqual((await exchange(ws,[2,'tampered-station-csr','SignCertificate',{
      csr:alteredCsr}]))[2],{status:'Rejected'});
    const goodCsr=await exchange(ws,[2,'own-station-csr','SignCertificate',{csr:fixtureDevice.csr}]);
    assert.deepEqual(goodCsr[2],{status:'Accepted'});
    const request=await ops.certificateRequest(adminId,unit.id);
    assert.equal(request.csr,fixtureDevice.csr);
    const suffix=version.replaceAll('.','');
    const signed=await issue('CERT_SIGNED',{requestId:request.requestId,artifactId:`cert-${suffix}`},
      'certificate-delivery',{status:'Accepted'});
    assert.equal(signed.frame[2],'CertificateSigned');
    if(version==='2.0.1'){
      const installRoot=async(certificateType:'CSMSRootCertificate'|'ManufacturerRootCertificate',
        response:'Accepted'|'Failed',key:string)=>{
        const installed=await issue('CERT_INSTALL',{artifactId:`root-${suffix}`,certificateType},key,{status:response});
        assert.deepEqual(installed.frame.slice(2),['InstallCertificate',{certificateType,certificate:fixtureDevice.root}]);
        const result=await ops.status(adminId,unit.id,installed.queued.operationId);
        assert.equal(result.status,response==='Accepted'?'ACKNOWLEDGED':'REJECTED');
        assert.ok(result.completedAt);
        assert.ok(result.events.some(e=>(e.data as {status?:string}).status===response));
        assert.doesNotMatch(JSON.stringify(result),/BEGIN CERTIFICATE/);
      };
      await installRoot('CSMSRootCertificate','Accepted','oca-csms-root-install');
      await installRoot('ManufacturerRootCertificate','Accepted','oca-manufacturer-root-install');
      await installRoot('CSMSRootCertificate','Failed','oca-csms-root-failed');
      const certificateRemovals=[
        {hashAlgorithm:'SHA256',reply:'Accepted'},
        {hashAlgorithm:'SHA384',reply:'Accepted'},
        {hashAlgorithm:'SHA512',reply:'Accepted'},
        {hashAlgorithm:'SHA256',reply:'Failed'},
      ] as const;
      for(const {hashAlgorithm,reply} of certificateRemovals){
        const key=`${hashAlgorithm}-${reply}`;
        await installRoot('CSMSRootCertificate','Accepted',`oca-root-install-${key}`);
        const fixtureHash={
          hashAlgorithm,issuerNameHash:createHash(hashAlgorithm).update('fixture-issuer').digest('hex'),
          issuerKeyHash:createHash(hashAlgorithm).update('fixture-key').digest('hex'),
          serialNumber:'10',
        };
        const listed=await issue('CERT_LIST',{certificateType:'CSMSRootCertificate'},`oca-root-list-${key}`,{
          status:'Accepted',certificateHashDataChain:[{
            certificateType:'CSMSRootCertificate',certificateHashData:fixtureHash,
          }],
        });
        assert.deepEqual(listed.frame.slice(2),['GetInstalledCertificateIds',{certificateType:['CSMSRootCertificate']}]);
        const inventoryResult=await ops.status(adminId,unit.id,listed.queued.operationId);
        const item=inventoryResult.events.flatMap(e=>(e.data as {
          result?:Array<{certificateType:string;certificateHashData:typeof fixtureHash}>
        }).result??[]).find(entry=>entry.certificateType==='CSMSRootCertificate');
        assert.deepEqual(item?.certificateHashData,fixtureHash);
        const deleted=await issue('CERT_DELETE',item!.certificateHashData,`oca-root-delete-${key}`,{status:reply});
        assert.deepEqual(deleted.frame.slice(2),['DeleteCertificate',{certificateHashData:fixtureHash}]);
        const result=await ops.status(adminId,unit.id,deleted.queued.operationId);
        assert.equal(result.status,reply==='Accepted'?'ACKNOWLEDGED':'REJECTED');
        assert.ok(result.completedAt);
        assert.ok(result.events.some(e=>(e.data as {status?:string}).status===reply));
      }
      console.log('PASS TC_M_01/02/05/20/21_CSMS install and delete certificate outcomes');
      const chain={hashAlgorithm:'SHA256',issuerNameHash:'a'.repeat(64),issuerKeyHash:'b'.repeat(64),serialNumber:'10'};
      const manufacturer=await issue('CERT_LIST',{certificateType:'ManufacturerRootCertificate'},'manufacturer-root',{
        status:'Accepted',certificateHashDataChain:[{certificateType:'ManufacturerRootCertificate',certificateHashData:chain}],
      });
      assert.deepEqual(manufacturer.frame.slice(2),['GetInstalledCertificateIds',
        {certificateType:['ManufacturerRootCertificate']}]);
      const inventory=await issue('CERT_LIST',{all:true},'all-certificates',{status:'Accepted',
        certificateHashDataChain:[{certificateType:'ManufacturerRootCertificate',certificateHashData:chain,
          customData:{vendorId:'discard-fixture-metadata'}}]});
      assert.deepEqual(inventory.frame.slice(2),['GetInstalledCertificateIds',{}]);
      const recorded=await ops.status(adminId,unit.id,inventory.queued.operationId);
      assert.ok(recorded.events.some(e=>(e.data as {status?:string}).status==='Accepted'));
      assert.doesNotMatch(JSON.stringify(recorded),/discard-fixture-metadata/);
      const empty=await issue('CERT_LIST',{certificateType:'V2GCertificateChain'},'missing-certificates',
        {status:'NotFound'});
      assert.deepEqual(empty.frame.slice(2),['GetInstalledCertificateIds',{certificateType:['V2GCertificateChain']}]);
      const emptyInventory=await ops.status(adminId,unit.id,empty.queued.operationId);
      assert.equal(emptyInventory.status,'ACKNOWLEDGED');
      assert.ok(emptyInventory.events.some(e=>(e.data as {status?:string}).status==='NotFound'));
    }else{
      const rootHash=(hashAlgorithm:'SHA256'|'SHA384'|'SHA512')=>({
        hashAlgorithm,issuerNameHash:createHash(hashAlgorithm).update('fixture-issuer').digest('hex'),
        issuerKeyHash:createHash(hashAlgorithm).update('fixture-key').digest('hex'),
        serialNumber:'10',
      });
      for(const [type,key] of [
        ['ManufacturerRootCertificate','manufacturer'],
        ['CentralSystemRootCertificate','central-system'],
      ] as const){
        const installed=await issue('CERT_INSTALL',{artifactId:`root-${suffix}`,
          certificateType:type},`oca-16-${key}-install`,{status:'Accepted'});
        assert.deepEqual(installed.frame.slice(2),['InstallCertificate',{
          certificateType:type,certificate:fixtureDevice.root}]);
        assert.equal((await ops.status(adminId,unit.id,installed.queued.operationId)).status,
          'ACKNOWLEDGED');
        const listed=await issue('CERT_LIST',{certificateType:type},`oca-16-${key}-list`,{
          status:'Accepted',certificateHashData:[rootHash('SHA256')]});
        assert.deepEqual(listed.frame.slice(2),['GetInstalledCertificateIds',{
          certificateType:type}]);
        assert.ok((await ops.status(adminId,unit.id,listed.queued.operationId)).events.some(e=>
          (e.data as {result?:Array<{serialNumber?:string}>}).result?.[0]?.serialNumber==='10'));
      }
      for(const algorithm of ['SHA256','SHA384','SHA512'] as const){
        const key=`oca-16-delete-${algorithm}`;
        await issue('CERT_INSTALL',{artifactId:`root-${suffix}`,
          certificateType:'CentralSystemRootCertificate'},`${key}-install`,{status:'Accepted'});
        const listed=await issue('CERT_LIST',{certificateType:'CentralSystemRootCertificate'},
          `${key}-list`,{status:'Accepted',certificateHashData:[rootHash(algorithm)]});
        const hash=(await ops.status(adminId,unit.id,listed.queued.operationId)).events
          .flatMap(e=>(e.data as {result?:Array<ReturnType<typeof rootHash>>}).result??[])[0];
        assert.deepEqual(hash,rootHash(algorithm));
        const deleted=await issue('CERT_DELETE',hash,`${key}-delete`,{status:'Accepted'});
        assert.deepEqual(deleted.frame.slice(2),['DeleteCertificate',{certificateHashData:hash}]);
        const empty=await issue('CERT_LIST',{certificateType:'CentralSystemRootCertificate'},
          `${key}-relist`,{status:'NotFound'});
        assert.equal((await ops.status(adminId,unit.id,empty.queued.operationId)).status,
          'ACKNOWLEDGED');
      }
      await assert.rejects(ops.enqueue(adminId,unit.id,'CERT_LIST','unsupported-cert-all',{all:true}),
        {code:'INVALID_OCPP_OPERATOR_REQUEST'});
      console.log('PASS internal 1.6J certificate install/list/delete SHA256 SHA384 SHA512 fixture cases');
    }
    const fw=await issue('FIRMWARE',{artifactId:`fw-${suffix}`,retrieveAt:new Date(Date.now()+4000).toISOString()},
      'firmware-fixture',{status:'Accepted'});
    assert.equal(fw.frame[2],version==='1.6J'?'SignedUpdateFirmware':'UpdateFirmware');
    const fwNotification=version==='1.6J'?'SignedFirmwareStatusNotification':'FirmwareStatusNotification';
    const portStatus=async(id:string,state:'Available'|'Unavailable'|'Occupied',port=1,connectorId=1)=>{
      const timestamp=(await fixtureReceiptTime()).toISOString();
      assert.equal((await exchange(ws,[2,id,'StatusNotification',version==='1.6J'
        ?{connectorId:port,errorCode:'NoError',status:state,timestamp}
        :{evseId:port,connectorId,connectorStatus:state,timestamp}]))[0],3);
    };
    const available=(id:string,port=1)=>portStatus(id,'Available',port);
    const firmwareRequestId=fw.frame[3].requestId as number;
    assert.equal((await exchange(ws,[2,'firmware-foreign-status',fwNotification,
      {requestId:firmwareRequestId+1,status:'Installed'}]))[0],3);
    assert.equal((await ops.status(adminId,unit.id,fw.queued.operationId)).completedAt,null);
    assert.equal((await exchange(ws,[2,'firmware-own-status',fwNotification,
      {requestId:firmwareRequestId,status:'Installed'}]))[0],3);
    assert.ok((await ops.status(adminId,unit.id,fw.queued.operationId)).completedAt);
    let failedAt:Date|null=null;
    const failed=await issue('FIRMWARE',{artifactId:`fw-${suffix}`,retrieveAt:new Date(Date.now()+4000).toISOString()},
      'firmware-failed-before-ack',{status:'Accepted'},async(frame,operationId)=>{
        assert.equal((await exchange(ws,[2,'firmware-before-ack',fwNotification,
          {requestId:frame[3].requestId,status:'InstallationFailed'}]))[0],3);
        const terminal=await ops.status(adminId,unit.id,operationId);
        assert.equal(terminal.errorCode,'OPERATOR_DEVICE_REPORTED_FAILURE');
        failedAt=terminal.completedAt;
        assert.ok(failedAt);
      });
    const failedId=failed.queued.operationId;
    const terminal=await ops.status(adminId,unit.id,failedId);
    assert.equal(terminal.errorCode,'OPERATOR_DEVICE_REPORTED_FAILURE');
    assert.deepEqual(terminal.completedAt,failedAt);
    assert.equal(terminal.events.filter(e=>(e.data as {status?:string}).status==='Accepted').length,1);
    const firmwareSentAt=(await owner.query<{sent_at:Date}>(
      'SELECT sent_at FROM charger_commands WHERE id=$1',[failedId])).rows[0]!.sent_at;
    for(let attempt=0;attempt<160;attempt++){
      const passed=(await owner.query<{passed:boolean}>(
        "SELECT clock_timestamp()>=$1::timestamptz+interval '3 seconds' AS passed",
        [firmwareSentAt])).rows[0]!.passed;
      if(passed)break;
      if(attempt===159)throw new Error('Disposable firmware recovery clock did not advance');
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    const observedAt=(await fixtureReceiptTime()).toISOString();
    const verification={observedAt,evidenceReference:'fixture-firmware-recovery',firmwareVersion:'safe-1.0',
      verifiedNoPendingUpdate:true};
    await assert.rejects(ops.reconcile(adminId,unit.id,failedId,'FIRMWARE',verification),
      {code:'OCPP_OPERATOR_RECOVERY_UNVERIFIED'});
    await assert.rejects(ops.enqueue(adminId,unit.id,'RESET','firmware-retry-blocked',
      {mode:version==='1.6J'?'Soft':'OnIdle'}),{code:'OCPP_OPERATOR_PENDING'});
    const rebooted=once(ws,'close');
    ws.terminate();await rebooted;
    ws=await opened(connect(name,protocol,unit.password));
    assert.equal((await exchange(ws,bootFrame))[0],3);
    await assert.rejects(ops.reconcile(adminId,unit.id,failedId,'FIRMWARE',verification),
      {code:'OCPP_OPERATOR_RECOVERY_UNVERIFIED'});
    await available('firmware-recovery-available');
    await assert.rejects(ops.reconcile(adminId,unit.id,failedId,'FIRMWARE',{...verification,firmwareVersion:'wrong'}),
      {code:'OCPP_OPERATOR_RECOVERY_UNVERIFIED'});
    assert.deepEqual(await ops.reconcile(adminId,unit.id,failedId,'FIRMWARE',verification),{operationId:failedId,reconciled:true});
    const recovered=await ops.status(adminId,unit.id,failedId);
    assert.equal(recovered.errorCode,'OPERATOR_DEVICE_REPORTED_FAILURE');
    assert.deepEqual(recovered.completedAt,failedAt);
    const log=await issue('LOG',{destinationId:`log-${suffix}`,logType:'SecurityLog'},'secure-log-fixture',
      {status:'Accepted',filename:'approved-upload.log'});
    assert.equal(log.frame[2],'GetLog');
    assert.equal((await exchange(ws,[2,'operator-log-status','LogStatusNotification',
      {requestId:log.frame[3].requestId,status:'Uploaded'}]))[0],3);
    const logStatus=await ops.status(adminId,unit.id,log.queued.operationId);
    assert.ok(logStatus.completedAt);
    assert.equal(JSON.stringify(logStatus).includes('private-fixture-url'),false);
    if(version==='1.6J'){
      const expiredDestination=`expired-diagnostics-${suffix}`;
      const expired=await issue('DIAGNOSTICS',{destinationId:expiredDestination},'expired-diagnostics',
        {fileName:'expired-fixture.log'});
      const target=expired.queued.operationId;
      const statusInquiry={message:'DiagnosticsStatusNotification',diagnosticOperationId:target,
        destinationId:expiredDestination};
      assert.equal((await exchange(ws,[2,'unsolicited-idle','DiagnosticsStatusNotification',{status:'Idle'}]))[0],3);
      assert.equal((await ops.status(adminId,unit.id,target)).completedAt,null);
      await assert.rejects(ops.enqueue(adminId,unit.id,'TRIGGER','wrong-diagnostic-destination',
        {...statusInquiry,destinationId:`diagnostics-${suffix}`}),{code:'OCPP_DIAGNOSTIC_RECOVERY_UNVERIFIED'});
      const originalDestination=(await owner.query(`SELECT command_payload->'diagnosticDestination' destination
        FROM charger_commands WHERE id=$1`,[target])).rows[0].destination;
      await owner.query(`UPDATE charger_commands SET command_payload=jsonb_set(command_payload,
        '{diagnosticDestination,digest}',to_jsonb(repeat('0',64))) WHERE id=$1`,[target]);
      await assert.rejects(ops.enqueue(adminId,unit.id,'TRIGGER','replaced-diagnostic-destination',statusInquiry),
        {code:'OCPP_DIAGNOSTIC_RECOVERY_UNVERIFIED'});
      await owner.query(`UPDATE charger_commands SET command_payload=command_payload-'diagnosticDestination'
        WHERE id=$1`,[target]);
      await assert.rejects(ops.enqueue(adminId,unit.id,'TRIGGER','unverified-legacy-diagnostic',statusInquiry),
        {code:'OCPP_DIAGNOSTIC_RECOVERY_UNVERIFIED'});
      await owner.query(`UPDATE charger_commands SET command_payload=jsonb_set(command_payload,
        '{diagnosticDestination}',$2::jsonb) WHERE id=$1`,[target,JSON.stringify(originalDestination)]);
      await issue('TRIGGER',statusInquiry,'rejected-diagnostic-observation',{status:'Rejected'},
        async()=>{await exchange(ws,[2,'rejected-observation-idle','DiagnosticsStatusNotification',{status:'Idle'}]);});
      assert.equal((await ops.status(adminId,unit.id,target)).completedAt,null);
      await issue('TRIGGER',statusInquiry,'uploading-diagnostic-observation',{status:'Accepted'},
        async()=>{await exchange(ws,[2,'active-diagnostic-upload','DiagnosticsStatusNotification',{status:'Uploading'}]);});
      assert.equal((await ops.status(adminId,unit.id,target)).completedAt,null);
      await issue('TRIGGER',statusInquiry,'unexpired-diagnostic-observation',{status:'Accepted'},
        async()=>{await exchange(ws,[2,'before-expiry-idle','DiagnosticsStatusNotification',{status:'Idle'}]);});
      assert.equal((await ops.status(adminId,unit.id,target)).completedAt,null);
      await owner.query(`UPDATE charger_commands SET command_payload=jsonb_set(command_payload,
        '{diagnosticDestination,expiresAt}','"2000-01-01T00:00:00Z"') WHERE id=$1`,[target]);
      const probe=await issue('TRIGGER',statusInquiry,'idle-diagnostic-observation',{status:'Accepted'});
      assert.deepEqual(probe.frame.slice(2),['TriggerMessage',{requestedMessage:'DiagnosticsStatusNotification'}]);
      assert.equal((await ops.status(adminId,unit.id,target)).completedAt,null);
      assert.equal((await exchange(ws,[2,'fresh-idle','DiagnosticsStatusNotification',{status:'Idle'}]))[0],3);
      const retired=await ops.status(adminId,unit.id,target);
      assert.ok(retired.completedAt);
      assert.equal(retired.status,'UNKNOWN');
      assert.equal(retired.errorCode,'OPERATOR_DIAGNOSTICS_INCONCLUSIVE');
      assert.ok(retired.events.some(e=>(e.data as {status?:string;diagnosticProbeId?:string}).status==='Inconclusive'&&
        (e.data as {diagnosticProbeId?:string}).diagnosticProbeId===probe.queued.operationId));
      assert.doesNotMatch(JSON.stringify(retired),/expired-fixture-url/);
      assert.ok(retired.events.some(e=>(e.data as {result?:{fileName?:string}}).result?.fileName===
        'expired-fixture.log'));
      console.log('PASS OCPP 1.6J authenticated diagnostic Idle reconciles only the expired matching attempt');
      const destinationId=`diagnostics-${suffix}`;
      const failedDiagnostics=await issue('DIAGNOSTICS',{destinationId},'private-diagnostics-failed',
        {fileName:'diagnostics-fixture.log'});
      assert.equal(failedDiagnostics.frame[2],'GetDiagnostics');
      assert.equal(failedDiagnostics.frame[3].location,'https://logs.example.test/private-fixture-url/');
      const failedDiagnosticsId=failedDiagnostics.queued.operationId;
      const acknowledged=await ops.status(adminId,unit.id,failedDiagnosticsId);
      assert.equal(acknowledged.status,'ACKNOWLEDGED');
      assert.equal(acknowledged.completedAt,null);
      await assert.rejects(ops.enqueue(adminId,unit.id,'TRIGGER','unknown-destination-expiry',
        {message:'DiagnosticsStatusNotification',diagnosticOperationId:failedDiagnosticsId,destinationId}),
      {code:'OCPP_DIAGNOSTIC_RECOVERY_UNVERIFIED'});
      await assert.rejects(ops.enqueue(adminId,unit.id,'DIAGNOSTICS','retry-before-terminal',{destinationId}),
        {code:'OCPP_OPERATOR_PENDING'});
      assert.equal((await exchange(ws,[2,'diagnostics-upload-failed','DiagnosticsStatusNotification',
        {status:'UploadFailed'}]))[0],3);
      const failedStatus=await ops.status(adminId,unit.id,failedDiagnosticsId);
      assert.ok(failedStatus.completedAt,'UploadFailed must close the acknowledged diagnostic operation');
      assert.equal(failedStatus.errorCode,'OPERATOR_DEVICE_REPORTED_FAILURE');
      assert.ok(failedStatus.events.some(e=>(e.data as {status?:string}).status==='UploadFailed'));
      assert.doesNotMatch(JSON.stringify(failedStatus),/private-fixture-url/);
      assert.ok(failedStatus.events.some(e=>(e.data as {result?:{fileName?:string}}).result?.fileName===
        'diagnostics-fixture.log'));

      const retry=await issue('DIAGNOSTICS',{destinationId},'private-diagnostics-retry',
        {fileName:'../private-do-not-disclose.log'});
      const retryAcknowledged=await ops.status(adminId,unit.id,retry.queued.operationId);
      assert.equal(retryAcknowledged.status,'ACKNOWLEDGED');
      assert.equal(retryAcknowledged.completedAt,null);
      assert.doesNotMatch(JSON.stringify(retryAcknowledged),/private-do-not-disclose/);
      assert.ok(retryAcknowledged.events.some(e=>
        (e.data as {result?:{filenameUsable?:boolean}}).result?.filenameUsable===false));
      assert.equal((await exchange(ws,[2,'diagnostics-uploaded','DiagnosticsStatusNotification',
        {status:'Uploaded'}]))[0],3);
      const retriedStatus=await ops.status(adminId,unit.id,retry.queued.operationId);
      assert.ok(retriedStatus.completedAt);
      assert.equal(retriedStatus.errorCode,null);
      console.log('PASS OCPP 1.6J diagnostic upload failure closes the operation and admits one retry');
    }else{
      const diagnostics=await issue('LOG',{destinationId:`log-${suffix}`,logType:'DiagnosticsLog'},
        'private-diagnostics',{status:'Accepted',filename:'diagnostics-fixture.log'});
      assert.equal(diagnostics.frame[3].logType,'DiagnosticsLog');
      assert.equal((await exchange(ws,[2,'operator-diagnostics-status','LogStatusNotification',
        {requestId:diagnostics.frame[3].requestId,status:'Uploaded'}]))[0],3);
      const diagnosticStatus=await ops.status(adminId,unit.id,diagnostics.queued.operationId);
      assert.ok(diagnosticStatus.completedAt);
      assert.doesNotMatch(JSON.stringify(diagnosticStatus),/private-fixture-url|diagnostics-fixture.log/);
    }
    const rotateReply=(accepted:boolean)=>version==='1.6J'?{status:accepted?'Accepted':'Rejected'}:
      {setVariableResult:[{attributeStatus:accepted?'Accepted':'Rejected',
        component:{name:'SecurityCtrlr'},variable:{name:'BasicAuthPassword'}}]};
    const rejectedRotation=await issue('ROTATE',{},'reject-rotation',rotateReply(false));
    assert.equal((await ops.status(adminId,unit.id,rejectedRotation.queued.operationId)).status,'REJECTED');
    assert.equal((await exchange(ws,[2,'operator-heart','Heartbeat',{}]))[0],3);
    const rotated=await issue('ROTATE',{},'accept-rotation',rotateReply(true));
    const wire=rotated.frame[3];
    const password=version==='1.6J'?String(wire.value):
      (wire.setVariableData as Array<{attributeValue:string}>)[0]!.attributeValue;
    const status=await ops.status(adminId,unit.id,rotated.queued.operationId);
    assert.equal(status.status,'ACKNOWLEDGED');
    assert.equal(JSON.stringify(status).includes(password),false);
    const basicPassword=(value:string)=>version==='1.6J'?Buffer.from(value,'hex'):value;
    const closed=once(ws,'close');
    ws.terminate();await closed;
    await rejected(connect(name,protocol,unit.password),401);
    if(version==='1.6J'){
      assert.match(password,/^[0-9a-f]{40}$/);
      await rejected(connect(name,protocol,password),401);
    }
    ws=await opened(connect(name,protocol,basicPassword(password)));
    assert.equal((await exchange(ws,[2,'rotated-heart','Heartbeat',{}]))[0],3);
    const reconnect=await ops.status(adminId,unit.id,rotated.queued.operationId);
    assert.ok(reconnect.events.some(e=>(e.data as {status?:string}).status==='CredentialReconnectVerified'));
    const lost=await ops.enqueue(adminId,unit.id,'ROTATE','lost-rotation-response',{});
    const outbound=nextOperatorFrame(ws);
    const dispatched=outbox.dispatch(lost.operationId);
    const wireAfterLoss=JSON.parse((await outbound)[0].toString())[3] as typeof wire;
    const installed=version==='1.6J'?String(wireAfterLoss.value):
      (wireAfterLoss.setVariableData as Array<{attributeValue:string}>)[0]!.attributeValue;
    const gone=once(ws,'close');ws.terminate();await gone;
    assert.equal(await dispatched,true);
    assert.equal((await ops.status(adminId,unit.id,lost.operationId)).status,'UNKNOWN');
    ws=await opened(connect(name,protocol,basicPassword(installed)));
    assert.equal((await exchange(ws,[2,'recovered-rotation-heart','Heartbeat',{}]))[0],3);
    assert.equal((await ops.status(adminId,unit.id,lost.operationId)).status,'ACKNOWLEDGED');
    await rejected(connect(name,protocol,basicPassword(password)),401);
    const abandoned=await ops.enqueue(adminId,unit.id,'ROTATE','rotation-operator-rollback',{});
    const rotationFrame=nextOperatorFrame(ws);
    const abandonedDispatch=outbox.dispatch(abandoned.operationId);
    const abandonedWire=JSON.parse((await rotationFrame)[0].toString())[3] as typeof wire;
    const abandonedPassword=version==='1.6J'?String(abandonedWire.value):
      (abandonedWire.setVariableData as Array<{attributeValue:string}>)[0]!.attributeValue;
    const abandonedSocket=once(ws,'close');ws.terminate();await abandonedSocket;
    assert.equal(await abandonedDispatch,true);
    assert.equal((await ops.status(adminId,unit.id,abandoned.operationId)).status,'UNKNOWN');
    const rollback={observedAt:(await fixtureReceiptTime()).toISOString(),evidenceReference:'rotation-rollback-verified',
      verifiedCredentialRollback:true};
    ws=await opened(connect(name,protocol,basicPassword(installed)));
    assert.equal((await exchange(ws,[2,'verified-rollback-heart','Heartbeat',{}]))[0],3);
    await assert.rejects(ops.reconcile(adminId,unit.id,abandoned.operationId,'ROTATE',rollback),
      {code:'OCPP_OPERATOR_RECOVERY_UNVERIFIED'});
    await available('credential-recovery-available');
    await ops.reconcile(adminId,unit.id,abandoned.operationId,'ROTATE',rollback);
    const rollbackState=await ops.status(adminId,unit.id,abandoned.operationId);
    assert.equal(rollbackState.status,'UNKNOWN');
    assert.ok(rollbackState.completedAt);
    await rejected(connect(name,protocol,basicPassword(abandonedPassword)),401);
    await config.capability(adminId,unit.id,{capabilityKey:'remoteStart',isSupported:true});
    const spareEvse=version==='1.6J'?evse:
      await config.addEvse(adminId,unit.id,{evseUid:`${name}-spare`,numericId:2});
    const spareConnector=await config.addConnector(adminId,unit.id,{evseId:spareEvse.id,
      connectorNumber:version==='1.6J'?2:1,standard:'IEC_62196_T2',powerType:'AC_3_PHASE'});
    await available('spare-initial-status',2);
    if(version==='1.6J'){
      const before=(await owner.query(`SELECT count(*)::int AS n FROM charger_commands
        WHERE charging_device_id=$1 AND command_type='OPERATOR_TRIGGER'`,[unit.id])).rows[0].n;
      await assert.rejects(ops.enqueue(adminId,unit.id,'TRIGGER','accepted-boot-trigger',
        {message:'BootNotification'}),/BootNotification/);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_commands
        WHERE charging_device_id=$1 AND command_type='OPERATOR_TRIGGER'`,[unit.id])).rows[0].n,before);
    }
    const sibling=version==='2.0.1'?await config.addConnector(adminId,unit.id,{evseId:evse.id,
      connectorNumber:2,standard:'IEC_62196_T2',powerType:'AC_3_PHASE'}):undefined;
    if(sibling)await portStatus('sibling-initial-status','Available',1,2);
    if(sibling)await assert.rejects(ops.enqueue(adminId,unit.id,'AVAILABILITY','missing-connector-scope',
      {port:1,connectorId:99,state:'Inoperative'}),{code:'OCPP_PORT_NOT_FOUND'});
    if(version==='2.0.1'){
      const txId=`offline-unapproved-${fixture}`;
      const attempted=await exchange(ws,[2,'unapproved-offline-start','TransactionEvent',{
        eventType:'Started',offline:true,triggerReason:'CablePluggedIn',
        timestamp:(await fixtureReceiptTime()).toISOString(),seqNo:0,evse:{id:1,connectorId:1},
        transactionInfo:{transactionId:txId},idToken:{idToken:'unenrolled',type:'NoAuthorization'},
      }]);
      assert.ok(attempted[0]===4||(attempted[2] as {idTokenInfo?:{status:string}}).idTokenInfo?.status==='Invalid');
      assert.equal((await owner.query('SELECT count(*)::int AS n FROM charging_sessions WHERE protocol_transaction_id=$1',
        [txId])).rows[0].n,0);
    }
    if(version==='2.0.1'){
      const unlocked=await issue('UNLOCK',{evseId:1,connectorId:1},'oca-unlock-idle',{status:'Unlocked'});
      assert.deepEqual(unlocked.frame.slice(2),['UnlockConnector',{evseId:1,connectorId:1}]);
      assert.equal((await ops.status(adminId,unit.id,unlocked.queued.operationId)).status,'ACKNOWLEDGED');
      for(const outcome of ['Accepted','Rejected'] as const){
        const cleared=await issue('CLEAR_CACHE',{},`oca-clear-cache-${outcome}`,{status:outcome});
        assert.deepEqual(cleared.frame.slice(2),['ClearCache',{}]);
        assert.equal((await ops.status(adminId,unit.id,cleared.queued.operationId)).status,
          outcome==='Accepted'?'ACKNOWLEDGED':'REJECTED');
      }
      const heartbeatTrigger=await issue('TRIGGER',{message:'Heartbeat'},'oca-trigger-heartbeat',{status:'Accepted'});
      assert.deepEqual(heartbeatTrigger.frame.slice(2),['TriggerMessage',{requestedMessage:'Heartbeat'}]);
      const pulse=await exchange(ws,[2,'oca-trigger-heartbeat-reply','Heartbeat',{}]);
      assert.equal(pulse[0],3);
      assert.ok(Number.isFinite(Date.parse((pulse[2] as {currentTime:string}).currentTime)));
      const unsupported=await issue('TRIGGER',{message:'Heartbeat'},'oca-trigger-unsupported',{status:'NotImplemented'});
      const unsupportedStatus=await ops.status(adminId,unit.id,unsupported.queued.operationId);
      assert.equal(unsupportedStatus.status,'REJECTED');
      assert.ok(unsupportedStatus.events.some(e=>(e.data as {status?:string}).status==='NotImplemented'));
      const unsupportedCallError=await issue('TRIGGER',{message:'Heartbeat'},
        'oca-trigger-callerror',undefined,async frame=>{
          ws.send(JSON.stringify([4,frame[1],'NotSupported','Unsupported by station',{}]));
        });
      const rejectedCallError=await ops.status(adminId,unit.id,
        unsupportedCallError.queued.operationId);
      assert.equal(rejectedCallError.status,'REJECTED');
      assert.equal(rejectedCallError.errorCode,'OPERATOR_UNSUPPORTED');
      assert.ok(rejectedCallError.completedAt);
      const meterTrigger=await issue('TRIGGER',{message:'MeterValues',port:1},'oca-trigger-meter',{status:'Accepted'});
      assert.deepEqual(meterTrigger.frame.slice(2),['TriggerMessage',{requestedMessage:'MeterValues',evse:{id:1}}]);
      const measuredAt=(await fixtureReceiptTime()).toISOString();
      assert.deepEqual(await exchange(ws,[2,'oca-trigger-meter-reading','MeterValues',{evseId:1,
        meterValue:[{timestamp:measuredAt,sampledValue:[{value:100,context:'Trigger'}]}],
      }]),[3,'oca-trigger-meter-reading',{}]);
      assert.equal((await owner.query('SELECT count(*)::int AS n FROM meter_values WHERE charging_device_id=$1',
        [unit.id])).rows[0].n,0);

      const notifyAvailability=async(messageId:string,state:string)=>{
        const timestamp=(await fixtureReceiptTime()).toISOString();
        const answer=await exchange(ws,[2,messageId,'NotifyEvent',{generatedAt:timestamp,seqNo:0,eventData:[
          {eventId:1,timestamp,trigger:'Delta',eventNotificationType:'HardWiredNotification',actualValue:state,
            component:{name:'Connector',evse:{id:1,connectorId:1}},variable:{name:'AvailabilityState'}},
          {eventId:2,timestamp,trigger:'Delta',eventNotificationType:'CustomMonitor',actualValue:'opaque-vendor-text',
            component:{name:'VendorSpecific'},variable:{name:'OpaqueValue'}},
        ]}]);
        assert.deepEqual(answer,[3,messageId,{}]);
        const auditMessageId='sha256:'+createHash('sha256').update(messageId).digest('hex').slice(0,16);
        const entry=(await owner.query(`SELECT payload FROM charger_events
          WHERE charging_device_id=$1 AND action='NotifyEvent' AND message_id=$2`,[unit.id,auditMessageId])).rows[0]?.payload;
        assert.equal(entry?.eventCount,2);
        assert.deepEqual(entry?.availability,[{eventId:1,timestamp,component:'Connector',evseId:1,connectorId:1,
          reportedState:state}]);
        assert.doesNotMatch(JSON.stringify(entry),/opaque-vendor-text/);
      };
      const connectorStatus=async(id:string)=>(await owner.query('SELECT current_status FROM connectors WHERE id=$1',[id]))
        .rows[0]?.current_status;
      for(const state of ['Available','Occupied'] as const){
        const triggered=await issue('TRIGGER',{message:'StatusNotification',port:1},`oca-trigger-${state}`,{status:'Accepted'});
        assert.deepEqual(triggered.frame.slice(2),['TriggerMessage',{requestedMessage:'StatusNotification',evse:{id:1}}]);
        await portStatus(`oca-status-${state}`,state);
        await notifyAvailability(`oca-event-${state}`,state);
        assert.equal(await connectorStatus(operatorConnector.id),state==='Available'?'AVAILABLE':'UNKNOWN');
      }
      await portStatus('oca-clear-occupied','Available');
      await portStatus('oca-initial-sibling','Available',1,2);
      await portStatus('oca-initial-spare','Available',2);
      for(const scope of [0,1,2] as const){
        const port=scope===0?0:1, connectorId=scope===2?1:undefined;
        for(const state of ['Inoperative','Operative'] as const){
          const changed=await issue('AVAILABILITY',{port,connectorId,state},`oca-idle-${scope}-${state}`,{status:'Accepted'});
          assert.deepEqual(changed.frame.slice(2),['ChangeAvailability',{operationalStatus:state,
            ...(port?{evse:{id:port,...(connectorId?{connectorId}:{})}}:{})}]);
          const next=state==='Operative'?'Available':'Unavailable';
          const before=state==='Operative'?'UNAVAILABLE':'AVAILABLE';
          await notifyAvailability(`oca-idle-event-${scope}-${state}`,next);
          assert.equal(await connectorStatus(operatorConnector.id),before);
          await portStatus(`oca-idle-port-${scope}-${state}`,next);
          if(scope!==2)await portStatus(`oca-idle-sibling-${scope}-${state}`,next,1,2);
          if(scope===0)await portStatus(`oca-idle-spare-${scope}-${state}`,next,2);
          assert.equal(await connectorStatus(operatorConnector.id),next.toUpperCase());
          assert.equal(await connectorStatus(sibling!.id),scope===2?'AVAILABLE':next.toUpperCase());
          assert.equal(await connectorStatus(spareConnector.id),scope===0?next.toUpperCase():'AVAILABLE');
        }
      }
      console.log('PASS 2.0.1 CSMS cache outcomes, scoped triggers and reported availability at station, EVSE and connector scope');
    }
    const scheduledCases:Array<{kind:'AVAILABILITY'|'RESET';scope:number;connectorId?:number;
      immediate?:boolean;lostAck?:boolean}>=version==='1.6J'
      ?[{kind:'AVAILABILITY',scope:0}]:[{kind:'AVAILABILITY',scope:1,connectorId:1},
        {kind:'AVAILABILITY',scope:1,connectorId:1,lostAck:true},
        {kind:'AVAILABILITY',scope:1},{kind:'AVAILABILITY',scope:0},{kind:'RESET',scope:0},
        {kind:'RESET',scope:0,immediate:true}];
    for(const {kind,scope,connectorId,immediate,lostAck} of scheduledCases){
      const selected=immediate?'immediate':lostAck?'lost-ack':`${kind.toLowerCase()}-${scope}-${connectorId??0}`;
      const started=await app.get(OcppCustomerStartService).requestStart(customer,{
        connectorId:operatorConnector.id,idempotencyKey:`control-start-${selected}`});
      const startOutbound=nextOperatorFrame(ws);
      const dispatchStart=outbox.dispatch(started.commandId);
      const call=JSON.parse((await startOutbound)[0].toString());
      ws.send(JSON.stringify([3,call[1],{status:'Accepted'}]));
      assert.equal(await dispatchStart,true);
      const txId=`ctrl-${selected}-${fixture}`;
      const physical=await exchange(ws,version==='1.6J'
        ?[2,`start-${selected}`,'StartTransaction',{connectorId:1,idTag:call[3].idTag,meterStart:0,
          timestamp:(await fixtureReceiptTime()).toISOString()}]
        :[2,`start-${selected}`,'TransactionEvent',{eventType:'Started',triggerReason:'RemoteStart',
          seqNo:0,timestamp:(await fixtureReceiptTime()).toISOString(),evse:{id:1,connectorId:1},
          idToken:call[3].idToken,transactionInfo:{transactionId:txId,remoteStartId:call[3].remoteStartId},
          meterValue:[{timestamp:(await fixtureReceiptTime()).toISOString(),
            sampledValue:[{value:0,context:'Transaction.Begin'}]}]}]);
      assert.equal(physical[0],3);
      let endSequence=1;
      if(version==='2.0.1'&&kind==='RESET'&&!immediate){
        for(const port of [1,undefined]){
          const trigger=await issue('TRIGGER',{message:'TransactionEvent',...(port?{port}:{})},
            `active-tx-trigger-${port??0}`,{status:'Accepted'});
          assert.deepEqual(trigger.frame.slice(2),['TriggerMessage',{requestedMessage:'TransactionEvent',
            ...(port?{evse:{id:port}}:{})}]);
          const triggerAt=(await fixtureReceiptTime()).toISOString();
          assert.equal((await exchange(ws,[2,`active-trigger-${port??0}`,'TransactionEvent',{
            eventType:'Updated',timestamp:triggerAt,triggerReason:'Trigger',seqNo:endSequence++,
            evse:{id:1,connectorId:1},transactionInfo:{transactionId:txId,chargingState:'Charging'},
            meterValue:[{timestamp:triggerAt,sampledValue:[{value:500,context:'Trigger'}]}],
          }]))[0],3);
        }
        await assert.rejects(ops.enqueue(adminId,unit.id,'UNLOCK','unsafe-active-unlock',
          {evseId:1,connectorId:1}),{code:'OCPP_CHARGER_BUSY'});
      }
      for(const mode of version==='1.6J'?['Hard','Soft']:['Immediate'])
        await assert.rejects(ops.enqueue(adminId,unit.id,'RESET',`interrupt-${mode}`,{mode}),{code:'OCPP_CHARGER_BUSY'});
      if(version==='2.0.1'){
        // CustomerInformation shares the idle guard: no command is created during a session.
        const commandsBefore=(await owner.query(`SELECT count(*)::int AS n FROM charger_commands
          WHERE charging_device_id=$1 AND command_type='OPERATOR_CUSTOMER_INFO'`,[unit.id])).rows[0].n;
        await assert.rejects(ops.enqueue(adminId,unit.id,'CUSTOMER_INFO','active-session-customer-info',
          {report:true,clear:false,customerIdentifier:'cust-active'}),{code:'OCPP_CHARGER_BUSY'});
        assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_commands
          WHERE charging_device_id=$1 AND command_type='OPERATOR_CUSTOMER_INFO'`,[unit.id])).rows[0].n,commandsBefore);
        console.log('PASS CustomerInformation is refused while a charging session is active');
      }
      if(immediate){
        await assert.rejects(ops.enqueue(adminId,unit.id,'RESET','unverified-reset',
          {mode:'Immediate',confirmActiveReset:true}),{code:'OCPP_RESET_CAPABILITY_REQUIRED'});
        await config.capability(adminId,unit.id,{capabilityKey:'immediateReset',isSupported:true});
        const revoked=await ops.enqueue(adminId,unit.id,'RESET','revoked-reset',
          {mode:'Immediate',confirmActiveReset:true});
        await config.capability(adminId,unit.id,{capabilityKey:'immediateReset',isSupported:false});
        assert.equal(await outbox.dispatch(revoked.operationId),true);
        const rejectedReset=await ops.status(adminId,unit.id,revoked.operationId);
        assert.equal(rejectedReset.sentAt,null);
        assert.equal(rejectedReset.status,'REJECTED');
        await config.capability(adminId,unit.id,{capabilityKey:'immediateReset',isSupported:true});
      }
      const body=kind==='RESET'?(immediate?{mode:'Immediate',confirmActiveReset:true}:{mode:'OnIdle'}):
        {port:scope,state:'Inoperative',...(connectorId?{connectorId}:{})};
      const control=await issue(kind,body,`scheduled-${selected}`,lostAck?undefined:{status:immediate?'Accepted':'Scheduled'});
      assert.deepEqual(control.frame.slice(2),kind==='RESET'?['Reset',{type:immediate?'Immediate':'OnIdle'}]:
        version==='1.6J'?['ChangeAvailability',{connectorId:0,type:'Inoperative'}]:
          ['ChangeAvailability',{operationalStatus:'Inoperative',
            ...(scope?{evse:{id:scope,...(connectorId?{connectorId}:{})}}:{})}]);
      if(kind==='AVAILABILITY'&&scope===0)await portStatus(`spare-unavailable-${selected}`,'Unavailable',2);
      if(kind==='AVAILABILITY'&&sibling&&!connectorId)
        await portStatus(`sibling-unavailable-${selected}`,'Unavailable',1,2);
      if(lostAck){
        assert.equal((await ops.status(adminId,unit.id,control.queued.operationId)).status,'UNKNOWN');
        await portStatus('unavailable-before-buffered-end','Unavailable');
      }
      assert.equal((await owner.query('SELECT current_status FROM connectors WHERE id=$1',
        [spareConnector.id])).rows[0].current_status,kind==='AVAILABILITY'&&scope===0?'UNAVAILABLE':'AVAILABLE');
      assert.equal((await ops.status(adminId,unit.id,control.queued.operationId)).completedAt,null);
      assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
        [started.sessionId])).rows[0].status,'CHARGING');
      const endedAt=(await fixtureReceiptTime()).toISOString();
      if(immediate)assert.equal((await owner.query('SELECT count(*)::int AS n FROM invoices WHERE charging_session_id=$1',
        [started.sessionId])).rows[0].n,0);
      const endFrame=version==='1.6J'
        ?[2,`end-${selected}`,'StopTransaction',{transactionId:(physical[2] as {transactionId:number}).transactionId,
          timestamp:endedAt,meterStop:1000,reason:'Local'}]
        :[2,`end-${selected}`,'TransactionEvent',{eventType:'Ended',triggerReason:immediate?'ResetCommand':'EVCommunicationLost',
          seqNo:endSequence,timestamp:endedAt,evse:{id:1,connectorId:1},transactionInfo:{transactionId:txId,
            ...(immediate?{chargingState:'EVConnected'}:{}),stoppedReason:immediate?'ImmediateReset':'EVDisconnected'},
          meterValue:[{timestamp:endedAt,sampledValue:[{value:1000,context:'Transaction.End'}]}]}];
      const ended=await exchange(ws,endFrame);
      assert.equal(ended[0],3);
      assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
        [started.sessionId])).rows[0].status,'COMPLETED');
      if(!lostAck)assert.equal((await ops.status(adminId,unit.id,control.queued.operationId)).completedAt,null);
      if(kind==='RESET'){
        await available(`available-before-${selected}`);
        assert.equal((await ops.status(adminId,unit.id,control.queued.operationId)).completedAt,null);
        const resetSocket=once(ws,'close');ws.terminate();await resetSocket;
        ws=await opened(connect(name,protocol,basicPassword(installed)));
        assert.equal((await exchange(ws,[2,`boot-${selected}`,'BootNotification',{reason:immediate?'RemoteReset':'ScheduledReset',
          chargingStation:{model:'Test',vendorName:'Test',firmwareVersion:'safe-1.0'}}]))[0],3);
        if(immediate)await portStatus('occupied-after-immediate','Occupied');
        else await available('available-after-reset');
        assert.equal((await ops.status(adminId,unit.id,control.queued.operationId)).completedAt,null);
        await available(`spare-after-${selected}`,2);
        if(sibling)await portStatus(`sibling-after-${selected}`,'Available',1,2);
      }else{
        if(!lostAck)await portStatus(`down-after-stop-${selected}`,'Unavailable');
        assert.equal((await owner.query('SELECT current_status FROM connectors WHERE id=$1',
          [operatorConnector.id])).rows[0].current_status,'UNAVAILABLE');
        if(sibling&&connectorId)assert.equal((await owner.query('SELECT current_status FROM connectors WHERE id=$1',
          [sibling.id])).rows[0].current_status,'AVAILABLE');
      }
      assert.ok((await ops.status(adminId,unit.id,control.queued.operationId)).completedAt);
      if(lostAck){
        const alerts=(await owner.query(`SELECT event_type,payload FROM outbox_events WHERE aggregate_id=$1
          AND event_type IN ('OCPP_COMMAND_RECONCILIATION_REQUIRED','CHARGING_RECONCILIATION_RESOLVED')
          ORDER BY occurred_at`,[control.queued.operationId])).rows;
        assert.deepEqual(alerts.map(r=>r.event_type),['OCPP_COMMAND_RECONCILIATION_REQUIRED','CHARGING_RECONCILIATION_RESOLVED']);
        assert.equal(alerts[1].payload.reason,'OPERATOR_CONTROL_EFFECT_VERIFIED');
        assert.equal((await ops.status(adminId,unit.id,control.queued.operationId)).status,'UNKNOWN');
      }
      if(immediate){
        assert.equal((await exchange(ws,endFrame))[0],3);
        assert.equal((await owner.query('SELECT energy_kwh::text AS energy FROM charging_sessions WHERE id=$1',
          [started.sessionId])).rows[0].energy,'1.000000');
        const accrual=app.get((await import('../dist/modules/charging/charging-invoice-accrual.service.js')).ChargingInvoiceAccrualService);
        const first=await accrual.accrue(started.sessionId);
        assert.deepEqual(await accrual.accrue(started.sessionId),first);
        assert.equal((await owner.query('SELECT count(*)::int AS n FROM invoices WHERE charging_session_id=$1',
          [started.sessionId])).rows[0].n,1);
        console.log('PASS TC_B_22_CSMS simulated Immediate Reset: Ended with final meter, authenticated RemoteReset boot, and one invoice after replay');
      }
      if(kind==='AVAILABILITY'){
        await issue('AVAILABILITY',{...body,state:'Operative'},`restore-${selected}`,{status:'Accepted'});
        await available(`available-${selected}`);
        if(sibling&&!connectorId)await portStatus(`sibling-available-${selected}`,'Available',1,2);
        if(scope===0)await available('spare-available-after-operative',2);
      }
      console.log(`PASS ${version} ${selected} scheduled during charging, held through physical stop and confirmed by charger evidence`);
    }
    if(version==='2.0.1'){
      const idleImmediate=await issue('RESET',{mode:'Immediate'},'idle-immediate-without-active-override',
        {status:'Accepted'});
      assert.equal((await ops.status(adminId,unit.id,idleImmediate.queued.operationId)).completedAt,null);
      const gone=once(ws,'close');ws.terminate();await gone;
      ws=await opened(connect(name,protocol,basicPassword(installed)));
      assert.equal((await exchange(ws,[2,'idle-immediate-boot','BootNotification',{
        reason:'RemoteReset',chargingStation:{model:'Test',vendorName:'Test',firmwareVersion:'safe-1.0'},
      }]))[0],3);
      await available('idle-immediate-available');
      await available('idle-immediate-spare',2);
      if(sibling)await portStatus('idle-immediate-sibling','Available',1,2);
      assert.ok((await ops.status(adminId,unit.id,idleImmediate.queued.operationId)).completedAt);
    }
    if(version==='1.6J'){
      for(const mode of ['Hard','Soft'] as const){
        const idleReset=await issue('RESET',{mode},`idle-reset-${mode}`,{status:'Accepted'});
        assert.deepEqual(idleReset.frame.slice(2),['Reset',{type:mode}]);
        const offline=once(ws,'close');ws.terminate();await offline;
        ws=await opened(connect(name,protocol,basicPassword(installed)));
        assert.equal((await exchange(ws,bootFrame))[0],3);
        await available(`idle-${mode}-connector`);
        await available(`idle-${mode}-spare`,2);
        assert.equal((await exchange(ws,[2,`idle-${mode}-controller`,'StatusNotification',{
          connectorId:0,status:'Available',errorCode:'NoError',timestamp:(await fixtureReceiptTime()).toISOString(),
        }]))[0],3);
      }
      console.log('PASS 1.6J idle Hard and Soft Reset with authenticated reboot and controller/connector status');
      const currentCredential=app.get(OcppAdmissionState).connection(unit.id)?.credentialId;
      assert.ok(currentCredential);
      const rebootRotation=await issue('ROTATE',{},'rotation-reboot-required',
        {status:'RebootRequired'});
      const rebootPending=await ops.status(adminId,unit.id,rebootRotation.queued.operationId);
      assert.equal(rebootPending.status,'UNKNOWN');
      assert.equal(rebootPending.errorCode,'CREDENTIAL_REBOOT_REQUIRED');
      assert.equal((await owner.query(`SELECT revoked_at FROM charger_credentials WHERE id=$1`,
        [currentCredential])).rows[0].revoked_at,null);
      const stagedId=(await owner.query(`SELECT command_payload->>'credentialId' AS id
        FROM charger_commands WHERE id=$1`,[rebootRotation.queued.operationId])).rows[0].id;
      assert.equal((await owner.query(`SELECT revoked_at FROM charger_credentials WHERE id=$1`,
        [stagedId])).rows[0].revoked_at,null);
      const replacementPassword=Buffer.from(String(rebootRotation.frame[3].value),'hex');
      const beforeReconnect=once(ws,'close');ws.terminate();await beforeReconnect;
      ws=await opened(connect(name,protocol,replacementPassword));
      assert.equal((await exchange(ws,[2,'reboot-rotation-reconnect','Heartbeat',{}]))[0],3);
      assert.equal((await ops.status(adminId,unit.id,rebootRotation.queued.operationId)).status,'ACKNOWLEDGED');
      assert.notEqual((await owner.query(`SELECT revoked_at FROM charger_credentials WHERE id=$1`,
        [currentCredential])).rows[0].revoked_at,null);
      let reserved=(await owner.query(`SELECT count(*)::int AS n FROM charger_credentials
        WHERE charging_device_id=$1 AND revoked_at IS NULL
          AND (valid_until IS NULL OR valid_until>now())`,[unit.id])).rows[0].n as number;
      while(reserved++<8)await config.provisionCredential(adminId,unit.id,{});
      await assert.rejects(config.provisionCredential(adminId,unit.id,{}),
        {code:'CHARGER_CREDENTIAL_LIMIT'});
    }
    if(version==='2.0.1'){
      const oldCredential=app.get(OcppAdmissionState).connection(unit.id)?.credentialId;
      assert.ok(oldCredential);
      const rebootRotation=await issue('ROTATE',{},'rotation-201-reboot-required',
        {setVariableResult:[{attributeStatus:'RebootRequired',component:{name:'securityctrlr'},
          variable:{name:'basicauthpassword'}}]});
      const pending=await ops.status(adminId,unit.id,rebootRotation.queued.operationId);
      assert.equal(pending.status,'UNKNOWN');
      assert.equal(pending.errorCode,'CREDENTIAL_REBOOT_REQUIRED');
      const stagedId=(await owner.query(`SELECT command_payload->>'credentialId' AS id
        FROM charger_commands WHERE id=$1`,[rebootRotation.queued.operationId])).rows[0].id;
      assert.equal((await owner.query(`SELECT revoked_at FROM charger_credentials WHERE id=$1`,
        [stagedId])).rows[0].revoked_at,null);
      assert.equal((await owner.query(`SELECT revoked_at FROM charger_credentials WHERE id=$1`,
        [oldCredential])).rows[0].revoked_at,null);
      const newPassword=(rebootRotation.frame[3].setVariableData as Array<{
        attributeValue:string}>)[0]!.attributeValue;
      const gone=once(ws,'close');ws.terminate();await gone;
      ws=await opened(connect(name,protocol,newPassword));
      assert.equal((await exchange(ws,[2,'rotation-201-reboot-reconnect','Heartbeat',{}]))[0],3);
      assert.equal((await ops.status(adminId,unit.id,rebootRotation.queued.operationId)).status,
        'ACKNOWLEDGED');
      await rejected(connect(name,protocol,basicPassword(installed)),401);
        // TC_C_39 and TC_C_47..49: account group and Master Pass, online authorization only.
        const {accountGroupId}=await import('../dist/modules/ocpp/ocpp-group-id.js');
        const grpDevice=(await owner.query('SELECT organization_id,station_id FROM charging_devices WHERE id=$1',[unit.id])).rows[0] as {organization_id:string;station_id:string};
        const sha=(v:string)=>createHash('sha256').update(v).digest('hex');
        const fx=randomBytes(4).toString('hex');
        const now=()=>new Date().toISOString();
        const mkUser=async()=>{const id=randomUUID();
          await owner.query("INSERT INTO users(id,first_name,email,status) VALUES ($1,'Group user',$2,'ACTIVE')",[id,`group-${id}@example.test`]);return id;};
        const tokenRow=async(user:string,value:string,type:string,opts:{status?:string;until?:string;issuer?:string|null}={})=>{
          const id=randomUUID();
          await owner.query(`INSERT INTO charging_tokens(id,user_id,token_uid_hash,token_type,issuer_organization_id,status,valid_until)
            VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,user,sha(value),type,opts.issuer===undefined?grpDevice.organization_id:opts.issuer,opts.status??'ACTIVE',opts.until??null]);
          return id;};
        const seqs=new Map<string,number>();
        const txEvent=async(body:Record<string,unknown>)=>{
          const txn=(body.transactionInfo as {transactionId:string}).transactionId,seqNo=seqs.get(txn)??0;
          seqs.set(txn,seqNo+1);
          return (await exchange(ws,[2,`grp-tx-${randomUUID().slice(0,8)}`,'TransactionEvent',{timestamp:now(),seqNo,...body}]))[2] as
            {idTokenInfo?:{status:string;groupIdToken?:{idToken:string;type:string}}};};
        const authorizeInfo=async(value:string,type='ISO14443')=>((await exchange(ws,[2,`grp-auth-${randomUUID().slice(0,8)}`,'Authorize',
          {idToken:{idToken:value,type}}]))[2] as {idTokenInfo:{status:string;groupIdToken?:{idToken:string;type:string}}}).idTokenInfo;
        const startBody=(txn:string,evseNo:number,token:string)=>({eventType:'Started',triggerReason:'Authorized',
          transactionInfo:{transactionId:txn,chargingState:'EVConnected'},evse:{id:evseNo,connectorId:1},
          idToken:{idToken:token,type:'ISO14443'}});
        const stopBody=(txn:string,evseNo:number,token:string)=>({eventType:'Updated',triggerReason:'StopAuthorized',
          transactionInfo:{transactionId:txn,chargingState:'Charging'},evse:{id:evseNo,connectorId:1},idToken:{idToken:token,type:'ISO14443'}});
        const claim=(txn:string,evseNo:number,token:string)=>({eventType:'Ended',triggerReason:'StopAuthorized',
          transactionInfo:{transactionId:txn,stoppedReason:'MasterPass',chargingState:'EVConnected'},evse:{id:evseNo,connectorId:1},
          idToken:{idToken:token,type:'ISO14443'}});
        const portOf=async(evseNo:number)=>{
          const id=randomUUID(),cid=randomUUID();
          await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,evse_uid,evse_numeric_id,status)
            VALUES($1,$2,$3,$4,$5,$6,'AVAILABLE')`,[id,grpDevice.organization_id,grpDevice.station_id,unit.id,`group-evse-${evseNo}-${fx}`,evseNo]);
          await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,evse_id,connector_number,
            connector_standard,power_type,current_status) VALUES($1,$2,$3,$4,$5,1,'IEC_62196_T2','AC_3_PHASE','AVAILABLE')`,
          [cid,grpDevice.organization_id,grpDevice.station_id,unit.id,id]);
          return {id,cid};};
        // An online-authorized session: its APP token plus the owner's RFID card.
        const openSession=async(evseNo:number,start:boolean,sameUser?:string)=>{
          const user=sameUser??await mkUser(),port=await portOf(evseNo);
          const app=`grpA${evseNo}-${fx}`,card=`grpB${evseNo}-${fx}`,txn=`grp-tx${evseNo}-${fx}`;
          const tokenId=await tokenRow(user,app,'APP');
          await tokenRow(user,card,'RFID');
          const authorization=randomUUID(),session=randomUUID();
          await owner.query(`INSERT INTO charging_authorizations(id,user_id,charging_token_id,organization_id,station_id,charging_device_id,
            evse_id,connector_id,authorization_method,status,authorized_at,expires_at)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,'APP','AUTHORIZED',now()-interval '5 minutes',now()+interval '1 hour')`,
          [authorization,user,tokenId,grpDevice.organization_id,grpDevice.station_id,unit.id,port.id,port.cid]);
          await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,
            charging_token_id,authorization_id,status,start_source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'START_REQUESTED','APP')`,
          [session,grpDevice.organization_id,user,grpDevice.station_id,unit.id,port.id,port.cid,tokenId,authorization]);
          if(start)assert.equal((await txEvent(startBody(txn,evseNo,app))).idTokenInfo?.status,'Accepted');
          return {user,app,card,txn,session,authorization};};
        const status=async(id:string)=>(await owner.query('SELECT status FROM charging_sessions WHERE id=$1',[id])).rows[0].status as string;
        // Group-ID (C09): same tenant and account.
        const g1=await openSession(91,false);
        const group={idToken:accountGroupId(grpDevice.organization_id,g1.user),type:'Central'};
        assert.deepEqual(await authorizeInfo(g1.card),{status:'Invalid'});
        assert.deepEqual(await authorizeInfo(g1.app),{status:'Accepted',groupIdToken:group});
        // The group token never starts: Started with the card is refused and the session stays unstarted.
        assert.notEqual((await txEvent(startBody(g1.txn,91,g1.card))).idTokenInfo?.status,'Accepted');
        assert.equal(await status(g1.session),'START_REQUESTED');
        assert.deepEqual((await txEvent(startBody(g1.txn,91,g1.app))).idTokenInfo,{status:'Accepted',groupIdToken:group});
        assert.equal(await status(g1.session),'CHARGING');
        // A replayed or second Started with the card is never accepted, even once charging.
        assert.notEqual((await txEvent(startBody(g1.txn,91,g1.card))).idTokenInfo?.status,'Accepted');
        assert.deepEqual(await authorizeInfo(g1.card),{status:'Accepted',groupIdToken:group});
        // Many more tokens on the account must not push the card or session token out of the lookup.
        for(let i=0;i<25;i++)await tokenRow(g1.user,`grpMany${i}-${fx}`,'APP');
        assert.deepEqual(await authorizeInfo(g1.app),{status:'Accepted',groupIdToken:group});
        assert.deepEqual((await txEvent(stopBody(g1.txn,91,g1.card))).idTokenInfo,{status:'Accepted',groupIdToken:group});
        console.log('PASS 2.0.1 TC_C_39_CSMS (steps 4, 7, 9) same-account RFID group is stop-only, never before a session has started');
        // Negative group cases.
        const stranger=await mkUser(),strangerCard=`grpX-${fx}`;
        await tokenRow(stranger,strangerCard,'RFID');
        const expired=`grpE-${fx}`,revoked=`grpR-${fx}`,foreign=`grpF-${fx}`,appOnly=`grpP-${fx}`;
        await tokenRow(g1.user,expired,'RFID',{until:new Date(Date.now()-60_000).toISOString()});
        await tokenRow(g1.user,revoked,'RFID',{status:'REVOKED'});
        const otherOrg=randomUUID();
        await owner.query(`INSERT INTO organizations(id,name,slug,country_code,default_currency,default_timezone,status)
          VALUES ($1,'Group other tenant',$2,'IN','INR','Asia/Kolkata','ACTIVE')`,[otherOrg,`group-other-${fx}`]);
        await tokenRow(g1.user,foreign,'RFID',{issuer:otherOrg});
        await tokenRow(g1.user,appOnly,'APP');
        for(const [label,value] of [['other account',strangerCard],['expired',expired],['revoked',revoked],
          ['other tenant issuer',foreign],['app token',appOnly],['unknown',`grpU-${fx}`]] as const){
          assert.deepEqual(await authorizeInfo(value),{status:'Invalid'},`Authorize ${label}`);
          assert.deepEqual((await txEvent(stopBody(g1.txn,91,value))).idTokenInfo,{status:'Invalid'},`StopAuthorized ${label}`);
        }
        // A backdated charger timestamp cannot revive an expired card.
        assert.deepEqual((await txEvent({...stopBody(g1.txn,91,expired),
          timestamp:new Date(Date.now()-120_000).toISOString()})).idTokenInfo,{status:'Invalid'});
        // Another account's session on this charger cannot be stopped by this account's card.
        const g2=await openSession(92,true);
        assert.deepEqual((await txEvent(stopBody(g2.txn,92,g1.card))).idTokenInfo,{status:'Invalid'});
        // The session owner's online authorization must still be current.
        await owner.query("UPDATE charging_authorizations SET expires_at=now()-interval '1 minute' WHERE id=$1",[g1.authorization]);
        assert.deepEqual((await txEvent(stopBody(g1.txn,91,g1.card))).idTokenInfo,{status:'Invalid'});
        await owner.query("UPDATE charging_authorizations SET expires_at=now()+interval '1 hour' WHERE id=$1",[g1.authorization]);
        // Master Pass is charger-specific capability data; a claimed reason alone proves nothing.
        const masterToken=`masterpass-${fx}`,lapsedMaster=`lapsed-${fx}`;
        assert.deepEqual(await authorizeInfo(masterToken),{status:'Invalid'});
        await owner.query(`INSERT INTO charger_capabilities(id,charging_device_id,capability_key,is_supported,configuration,verified_at)
          VALUES($1,$2,'masterPass',true,$3,now())`,[randomUUID(),unit.id,JSON.stringify({groupIdToken:`MASTER-${fx}`,tokens:[
            {hash:sha(masterToken),validUntil:new Date(Date.now()+3_600_000).toISOString()},
            {hash:sha(lapsedMaster),validUntil:new Date(Date.now()-60_000).toISOString()}]})]);
        const master={idToken:`MASTER-${fx}`,type:'Central'};
        assert.deepEqual(await authorizeInfo(lapsedMaster),{status:'Invalid'});
        // No master authorization on this connection yet: a MasterPass claim carries no master group.
        const g3=await openSession(93,true);
        const unproven=await txEvent(claim(g3.txn,93,g3.app));
        assert.equal(unproven.idTokenInfo?.groupIdToken?.idToken===master.idToken,false);
        assert.equal(await status(g3.session),'COMPLETED');
        // TC_C_47/48: the master token is authorized online, can never start, and stops by reason MasterPass.
        assert.deepEqual(await authorizeInfo(masterToken),{status:'Accepted',groupIdToken:master});
        assert.notEqual((await txEvent(startBody(`grp-master-start-${fx}`,91,masterToken))).idTokenInfo?.status,'Accepted');
        assert.deepEqual((await txEvent(claim(g1.txn,91,masterToken))).idTokenInfo,{status:'Accepted',groupIdToken:master});
        assert.equal(await status(g1.session),'COMPLETED');
        console.log('PASS 2.0.1 TC_C_47/TC_C_48_CSMS master token authorized online, never starts, and stops by reason MasterPass');
        // TC_C_49: after a verified master authorization the session's own token also receives the group.
        assert.deepEqual((await txEvent(claim(g2.txn,92,g2.app))).idTokenInfo,{status:'Accepted',groupIdToken:master});
        assert.equal(await status(g2.session),'COMPLETED');
        // The earlier authorization dies with the token it was granted to.
        const g4=await openSession(94,true);
        await owner.query(`UPDATE charger_capabilities SET configuration=$2 WHERE charging_device_id=$1 AND capability_key='masterPass'`,
          [unit.id,JSON.stringify({groupIdToken:`MASTER-${fx}`,tokens:[{hash:sha(`other-${fx}`),validUntil:new Date(Date.now()+3_600_000).toISOString()}]})]);
        assert.notEqual((await txEvent(claim(g4.txn,94,g4.app))).idTokenInfo?.groupIdToken?.idToken,master.idToken);
        await owner.query(`UPDATE charger_capabilities SET configuration=$2 WHERE charging_device_id=$1 AND capability_key='masterPass'`,
          [unit.id,JSON.stringify({groupIdToken:`MASTER-${fx}`,tokens:[{hash:sha(masterToken),validUntil:new Date(Date.now()+3_600_000).toISOString()}]})]);
        // A reconnect ends the master authorization; the new socket has to authorize again.
        assert.equal((await authorizeInfo(masterToken)).status,'Accepted');
        const dropped=once(ws,'close');ws.terminate();await dropped;
        ws=await opened(connect(name,protocol,newPassword));
        assert.equal((await exchange(ws,[2,`grp-reconnect-${fx}`,'Heartbeat',{}]))[0],3);
        const g5=await openSession(95,true);
        assert.notEqual((await txEvent(claim(g5.txn,95,g5.app))).idTokenInfo?.groupIdToken?.idToken,master.idToken);
        // Two stoppable sessions of one account on this charger do not lock out its card.
        const g6=await openSession(96,true);
        await openSession(97,true,g6.user);
        assert.equal((await authorizeInfo(g6.card)).status,'Accepted');
        // Charger isolation: without this charger's configuration the same token is unknown.
        await owner.query("DELETE FROM charger_capabilities WHERE charging_device_id=$1 AND capability_key='masterPass'",[unit.id]);
        assert.deepEqual(await authorizeInfo(masterToken),{status:'Invalid'});
        console.log('PASS 2.0.1 TC_C_49_CSMS Master Pass group needs a verified master authorization and charger-specific configuration');
    }
    ws.terminate();
    process.env.OCPP_COMMAND_WORKER_ENABLED='false';
    console.log(`PASS ${version} station CSR, signed firmware, private log correlation and credential rotation recovery`);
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
  assert.equal((await exchange(v16, [2, 'preboot-security', 'SecurityEventNotification',
    securityEvent]))[2], 'ProtocolError');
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
  await verifySecurityAndVendorResponses(v16, device16, '1.6J');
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
  for(const length of [36,37,100]){
    const id='m'.repeat(length);
    const result=await exchange(v16,[2,id,'Heartbeat',{}]);
    assert.equal(result[0],length===36?3:4);
    if(length>36)assert.equal(result[2],'ProtocolError');
  }
  const missingStartMeter={connectorId:1,transactionId:-1,
    meterValue:[{timestamp:new Date().toISOString(),sampledValue:[
      {value:'458.1',measurand:'Energy.Active.Import.Register',unit:'Wh',location:'Outlet'},
      {value:'459.2',measurand:'Energy.Active.Import.Register',unit:'Wh',location:'Inlet'},
      {value:'460.3',measurand:'Energy.Active.Import.Register',unit:'Wh',location:'Cable'}]}]};
  assert.equal((await exchange(v16,[2,'no-start-conf-meter','MeterValues',missingStartMeter]))[0],3);
  for(const [id,payload] of [
    ['minus-one-negative-connector',{...missingStartMeter,connectorId:-1}],
    ['minus-one-empty-meter',{...missingStartMeter,meterValue:[]}],
    ['minus-one-empty-samples',{...missingStartMeter,meterValue:[{
      timestamp:new Date().toISOString(),sampledValue:[]}]}],
  ] as const)assert.equal((await exchange(v16,[2,id,'MeterValues',payload]))[2],
    'PropertyConstraintViolation');
  assert.equal((await exchange(v16,[2,'no-start-conf-stop','StopTransaction',{
    transactionId:-1,meterStop:458,timestamp:new Date().toISOString()}]))[0],3);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_events
    WHERE charging_device_id=$1 AND message_id IN ('no-start-conf-meter','no-start-conf-stop')`,
  [device16])).rows[0].n,2);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charging_session_events
    WHERE charging_session_id=$1 AND event_type='TRANSACTION_ENDED'`,
  [activeSession16])).rows[0].n,0);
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
  assert.equal((await exchange(v16,[2,'assigned-multiple-locations-16','MeterValues',{
    connectorId:1,transactionId:42,meterValue:[{timestamp:new Date().toISOString(),
      sampledValue:[
        {value:'1600',unit:'Wh',location:'Outlet'},
        {value:'1650',unit:'Wh',location:'Inlet'},
        {value:'1700',unit:'Wh',location:'Cable'},
      ]}],
  }]))[0],3);
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM meter_values
    WHERE charging_session_id=$1`,[activeSession16])).rows[0].count,2);
  assert.equal((await exchange(v16,[2,'decrease-meter-16','MeterValues',{
    connectorId:1,transactionId:42,meterValue:[{timestamp:new Date().toISOString(),
      sampledValue:[{value:'100',unit:'Wh'}]}],
  }]))[2],'PropertyConstraintViolation');

  assert.equal((await exchange(v16,[2,'orphan-meter-16','MeterValues',{
    connectorId:1, transactionId:123456,
    meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:'500',unit:'Wh'}]}],
  }]))[2],'PropertyConstraintViolation');
  assert.equal((await exchange(v16,[2,'orphan-power-16','MeterValues',{
    connectorId:1,transactionId:123456,
    meterValue:[{timestamp:new Date().toISOString(),
      sampledValue:[{value:'7',measurand:'Power.Active.Import',unit:'kW'}]}],
  }]))[2],'PropertyConstraintViolation');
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
    connectorId:2,idTag:authorizedToken,meterStart:200,timestamp:beginAt16,
    reservationId:0,
  };
  assertRefusedStart(await exchange(resumed16,[2,'start-wrong-reservation-16',
    'StartTransaction',{...startPayload16,reservationId:9402}]));
  const started16 = await exchange(resumed16,[2,'start-authorized-16','StartTransaction',startPayload16]);
  assert.equal(started16[0],3);
  const transaction16 = (started16[2] as {transactionId:number}).transactionId;
  assert.ok(transaction16 > 0);
  assert.equal((await owner.query('SELECT status,protocol_transaction_id FROM charging_sessions WHERE id=$1',
    [session16])).rows[0].status,'CHARGING');
  const signedRange16=(await owner.query('SELECT started_at FROM charging_sessions WHERE id=$1',[session16])).rows[0];
  const stopAt16=new Date(Date.now()+1000);
  const stopPayload16={
    transactionId:transaction16,meterStop:1450,
    timestamp:stopAt16.toISOString(),reason:'Local',idTag:authorizedToken,
    transactionData:[{timestamp:new Date().toISOString(),sampledValue:[
      {value:'900',measurand:'Energy.Active.Import.Register',unit:'Wh',
        context:'Sample.Periodic'},
      {value:'7',measurand:'Power.Active.Import',unit:'kW'},
      {value:JSON.stringify(fixtureSignedMeter(200,1450,signedRange16.started_at,stopAt16)),format:'SignedData',context:'Transaction.End'},
    ]},{timestamp:beginAt16,sampledValue:[{value:'200.125',unit:'Wh',context:'Transaction.Begin'}]}],
  };
  const interrupted16 = once(resumed16,'close');
  resumed16.terminate();
  await interrupted16;
  resumed16 = await opened(connect(identity16,'ocpp1.6'));
  // The first CALL after transport loss is the buffered physical stop.
  // A new BootNotification is not required for an already registered device.
  const end16 = await exchange(resumed16,[2,'stop-authorized-16','StopTransaction',stopPayload16]);
  assert.equal(end16[0],3);
  assert.deepEqual(end16[2],{idTagInfo:{status:'Accepted'}});
  assert.deepEqual((await owner.query(`SELECT payload->'signedMeterSignatures' AS signatures
    FROM charger_events WHERE charging_device_id=$1 AND message_id='stop-authorized-16'`,[device16]))
    .rows[0].signatures,[{meterIndex:0,sampleIndex:2,status:'SIGNATURE_VERIFIED'}]);
  assert.equal((await owner.query(`SELECT payload #>> '{signedMeterBinding,status}' AS status
    FROM charger_events WHERE charging_device_id=$1 AND message_id='stop-authorized-16'`,[device16]))
    .rows[0].status,'TRANSACTION_REGISTER_VERIFIED');
  const ended16 = (await owner.query(`SELECT status,energy_kwh::text AS energy,
    start_meter_wh::text AS opening FROM charging_sessions WHERE id=$1`,
    [session16])).rows[0];
  assert.equal(ended16.status,'COMPLETED');
  assert.equal(ended16.opening,'200.000000');
  assert.equal(Number(ended16.energy),1.25);
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM meter_values
    WHERE charging_session_id=$1`,[session16])).rows[0].count,4);
  assert.equal((await exchange(resumed16,[2,'stop-repeated-16','StopTransaction',
    stopPayload16]))[0],3);
  assertAcknowledged(await exchange(resumed16,[2,'stop-conflict-16','StopTransaction',
    {...stopPayload16,meterStop:1451}]));
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM charging_session_events
    WHERE charging_session_id=$1 AND event_type='TRANSACTION_ENDED'`,[session16])).rows[0].count,1);
  // A persisted reply must survive socket replacement and token revocation.
  resumed16.close();
  await once(resumed16,'close');
  let replay16=await opened(connect(identity16,'ocpp1.6'));
  assert.equal((await exchange(replay16,[2,'boot-replay-16','BootNotification',
    {chargePointVendor:'Fixture',chargePointModel:'Model 16'}]))[0],3);
  await owner.query("UPDATE charging_tokens SET status='REVOKED' WHERE id=$1",[tokenId]);
  assert.deepEqual(await exchange(replay16,[2,'start-authorized-16','StartTransaction',startPayload16]),started16);
  assert.deepEqual(await exchange(replay16,[2,'start-retransmitted-16','StartTransaction',
    startPayload16]),[3,'start-retransmitted-16',started16[2]]);
  assert.equal((await exchange(replay16,[2,'start-authorized-16','StartTransaction',
    {...startPayload16,meterStart:201}]))[2],'ProtocolError');
  await owner.query("UPDATE charging_tokens SET status='ACTIVE' WHERE id=$1",[tokenId]);
  // Transaction 42 already produced a verified 1500 Wh sample before the
  // reconnect. Give this fixture the same ownership links as a live session.
  const disputeAuthorization=randomUUID();
  await owner.query(`INSERT INTO charging_authorizations(id,user_id,charging_token_id,organization_id,
    station_id,charging_device_id,evse_id,connector_id,authorization_method,status,authorized_at,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'APP','AUTHORIZED',now()-interval '5 minutes',now()+interval '1 hour')`,
  [disputeAuthorization,customer,tokenId,organization,station,device16,evse16,connector16]);
  await owner.query(`UPDATE charging_sessions SET authorization_id=$2,charging_token_id=$3
    WHERE id=$1`,[activeSession16,disputeAuthorization,tokenId]);
  const disputedStop={transactionId:42,meterStop:1499,timestamp:new Date().toISOString(),
    idTag:'private-stop-tag'};
  // A refused start keeps one answer across sockets and creates no session.
  const sessionCount=async()=>(await owner.query(`SELECT count(*)::int AS n FROM charging_sessions
    WHERE charging_device_id=$1`,[device16])).rows[0].n;
  const sessionsBefore=await sessionCount();
  const unknownStart={connectorId:2,idTag:'unknown-refused-card',meterStart:0,timestamp:new Date().toISOString()};
  const refused=await exchange(replay16,[2,'refused-start-16','StartTransaction',unknownStart]);
  assertRefusedStart(refused);
  const otherSocket=await opened(connect(identity16,'ocpp1.6'));
  assert.equal((await exchange(otherSocket,[2,'boot-refused-16','BootNotification',
    {chargePointVendor:'Fixture',chargePointModel:'Model 16'}]))[0],3);
  assert.deepEqual(await exchange(otherSocket,[2,'refused-start-16','StartTransaction',unknownStart]),refused);
  assert.equal(await sessionCount(),sessionsBefore);
  const refusedId=(refused[2] as {transactionId:number}).transactionId;
  const refusedStop={transactionId:refusedId,meterStop:1,timestamp:new Date().toISOString()};
  // Unpersisted evidence is never acknowledged; the identical CALL succeeds once storage recovers.
  await owner.query(`CREATE FUNCTION fixture_block_audit() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN IF NEW.message_id LIKE 'unpersisted-%' THEN RAISE EXCEPTION 'fixture storage failure'; END IF; RETURN NEW; END $$`);
  await owner.query(`CREATE TRIGGER fixture_block_audit BEFORE INSERT ON charger_events
    FOR EACH ROW EXECUTE FUNCTION fixture_block_audit()`);
  const blocked:Array<[string,string,unknown]>=[['unpersisted-start','StartTransaction',unknownStart],
    ['unpersisted-stop','StopTransaction',refusedStop]];
  for(const [id,action,body] of blocked)
    assert.equal((await exchange(otherSocket,[2,id,action,body]))[2],'InternalError');
  await owner.query('DROP TRIGGER fixture_block_audit ON charger_events');
  await owner.query('DROP FUNCTION fixture_block_audit()');
  assertRefusedStart(await exchange(otherSocket,[2,...blocked[0]!]));
  assertAcknowledged(await exchange(otherSocket,[2,...blocked[1]!]));
  assertAcknowledged(await exchange(otherSocket,[2,'refused-stop-16','StopTransaction',refusedStop]));
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_events WHERE charging_device_id=$1
    AND processing_status='REJECTED' AND message_id IN ('refused-start-16','refused-stop-16','unpersisted-stop')`,
  [device16])).rows[0].n,3);
  // OCPP-J 4.1.3: an unknown message type is ignored and the connection keeps working.
  otherSocket.send(JSON.stringify([5,'unknown-type-16','Anything',{}]));
  assert.equal((await exchange(otherSocket,[2,'after-unknown-16','Heartbeat',{}]))[0],3);
  const otherClosed=once(otherSocket,'close');otherSocket.close();await otherClosed;
  console.log('PASS 1.6J refused transactions: stable replay, durable before acknowledgement, no session, unknown type ignored');
  // The second socket replaced the first one.
  replay16=await opened(connect(identity16,'ocpp1.6'));
  assert.equal((await exchange(replay16,[2,'boot-after-refused-16','BootNotification',
    {chargePointVendor:'Fixture',chargePointModel:'Model 16'}]))[0],3);
  assertAcknowledged(await exchange(replay16,[2,'unowned-stop','StopTransaction',{
    ...disputedStop,transactionId:12345,
  }]));
  assert.deepEqual(await exchange(replay16,[2,'disputed-stop','StopTransaction',disputedStop]),
    [3,'disputed-stop',{idTagInfo:{status:'Invalid'}}]);
  assert.deepEqual(await exchange(replay16,[2,'disputed-stop-replay','StopTransaction',disputedStop]),
    [3,'disputed-stop-replay',{idTagInfo:{status:'Invalid'}}]);
  assertAcknowledged(await exchange(replay16,[2,'disputed-stop-changed','StopTransaction',{
    ...disputedStop,meterStop:1501,
  }]));
  assert.deepEqual((await owner.query(`SELECT status,end_meter_wh,energy_kwh
    FROM charging_sessions WHERE id=$1`,[activeSession16])).rows[0],
  {status:'COMPLETED',end_meter_wh:null,energy_kwh:null});
  assert.deepEqual((await owner.query(`SELECT processing_status,payload->'response'->>'diagnosticReason' reason,
    payload->'frame'->>'idTag' idtag FROM charger_events WHERE charging_device_id=$1 AND message_id='disputed-stop'`,
  [device16])).rows[0],{processing_status:'PROCESSED',reason:'METER_REGISTER_DECREASED',idtag:'[REDACTED]'});
  await app.get(ChargingReconciliationService).recoverMissingMeters();
  assert.deepEqual((await owner.query(`SELECT
    (SELECT count(*)::int FROM charging_session_events WHERE charging_session_id=$1 AND event_type='TRANSACTION_ENDED') ends,
    (SELECT count(*)::int FROM outbox_events WHERE aggregate_id=$1 AND event_type='CHARGING_METER_RECONCILIATION_REQUIRED'
      AND payload->>'reason'='METER_REGISTER_DECREASED') alerts,
    (SELECT count(*)::int FROM invoices WHERE charging_session_id=$1) invoices,
    (SELECT count(*)::int FROM wallet_transactions WHERE charging_session_id=$1) debits`,[activeSession16])).rows[0],
  {ends:1,alerts:1,invoices:0,debits:0});
  console.log('PASS 1.6J owned disputed stop acknowledged once with audited billing hold and no invoice or debit');

  let v201 = await opened(connect(identity201,'ocpp2.0.1'));
  assert.equal(v201.protocol,'ocpp2.0.1');
  assert.equal((await exchange(v201, [2, 'preboot-security', 'SecurityEventNotification',
    securityEvent201]))[2], 'ProtocolError');
  const boot201 = await exchange(v201,[2,'boot-201','BootNotification',{
    chargingStation:{model:'Model 201',vendorName:'Fixture'},reason:'PowerUp',
  }]);
  assert.equal(boot201[0],3);
  assert.equal((boot201[2] as {status:string}).status,'Accepted');
  await verifySecurityAndVendorResponses(v201, device201, '2.0.1');
  assert.equal((await exchange(v201,[2,'heart-201','Heartbeat',{}]))[0],3);
  for(const length of [36,37,100]){
    const id='n'.repeat(length);
    const result=await exchange(v201,[2,id,'Heartbeat',{}]);
    assert.equal(result[0],length===36?3:4);
    if(length>36)assert.equal(result[2],'ProtocolError');
  }
  const customData = { vendorId: 'test-vendor', fixtureData: 'conformance-test' };
  assert.equal((await exchange(v201,[2,'status-201','StatusNotification',
    {evseId:1,connectorId:1,connectorStatus:'Occupied',timestamp:new Date().toISOString(),
      customData}]))[0],3);
  assert.equal((await exchange(v201,[2,'missing-201','StatusNotification',
    {evseId:99,connectorId:1,connectorStatus:'Available',timestamp:new Date().toISOString()}]))[2],
    'PropertyConstraintViolation');
  const meter201 = [2,'active-meter-201','TransactionEvent',{
    eventType:'Updated',timestamp:new Date().toISOString(),triggerReason:'MeterValuePeriodic',
    seqNo:1,transactionInfo:{transactionId:'tx-active-201',customData},evse:{id:1,connectorId:1},
    customData,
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


  // The fixture customer now holds organization-issued RFID cards (SendLocalList cases above),
  // so every Accepted answer for that account must carry exactly its C09 group.
  const {accountGroupId:customerGroupId}=await import('../dist/modules/ocpp/ocpp-group-id.js');
  const customerAccepted={status:'Accepted',groupIdToken:{idToken:customerGroupId(organization,customer),type:'Central'}};
  assert.deepEqual((await exchange(v201,[2,'authorize-good-201','Authorize',{
    idToken:{idToken:authorizedToken,type:'Central'},
  }]))[2],{idTokenInfo:customerAccepted});
  const cacheToken=`unknown-cache-${fixture}`;
  const cachedAuthorization={
    eventType:'Updated',timestamp:new Date().toISOString(),triggerReason:'Authorized',seqNo:0,
    transactionInfo:{transactionId:'fixture-cached-invalid',chargingState:'EVConnected'},
    evse:{id:3,connectorId:1},idToken:{idToken:cacheToken,type:'ISO14443'},
  };
  for(const messageId of ['oca-cache-invalid','oca-cache-invalid-replay']){
    assert.deepEqual(await exchange(v201,[2,messageId,'TransactionEvent',cachedAuthorization]),
      [3,messageId,{idTokenInfo:{status:'Invalid'}}]);
  }
  const cacheAudit=await owner.query(`SELECT payload,processing_status,error FROM charger_events
    WHERE charging_device_id=$1 AND action='TransactionEvent'
    AND payload #>> '{frame,transactionInfo,transactionId}'='fixture-cached-invalid'`,[device201]);
  assert.equal(cacheAudit.rowCount,1);
  assert.equal(cacheAudit.rows[0].processing_status,'REJECTED');
  assert.equal(cacheAudit.rows[0].error,'INVALID_CACHED_TOKEN');
  assert.doesNotMatch(JSON.stringify(cacheAudit.rows[0].payload),new RegExp(cacheToken));
  const knownCachedAuthorization={...cachedAuthorization,
    transactionInfo:{...cachedAuthorization.transactionInfo,transactionId:'fixture-cached-known'},
    idToken:{idToken:extra201Tokens[0]!,type:'Central'}};
  assert.deepEqual(await exchange(v201,[2,'fixture-cache-known','TransactionEvent',knownCachedAuthorization]),
    [3,'fixture-cache-known',{}]);
  assert.equal((await owner.query(`SELECT processing_status FROM charger_events
    WHERE charging_device_id=$1 AND message_id='fixture-cache-known'`,[device201])).rows[0].processing_status,'PENDING');
  assert.equal((await owner.query(`SELECT status FROM charging_sessions WHERE id=$1`,
    [extra201Sessions[0]])).rows[0].status,'START_REQUESTED');
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM charging_sessions
    WHERE charging_device_id=$1 AND protocol_transaction_id IN ('fixture-cached-invalid','fixture-cached-known')`,
    [device201])).rows[0].count,0);
  console.log('PASS TC_C_20_CSMS rejects and safely replays an unknown cached token before a session');
  for(const index of [1,5]){
    assert.deepEqual((await exchange(v201,[2,`authorize-evse-${index+3}-201`,'Authorize',{
      idToken:{idToken:extra201Tokens[index]!,type:'Central'},
    }]))[2],{idTokenInfo:customerAccepted});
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
      now()+interval '30 minutes','{"ocppReservationId":9401}'::jsonb,0,'INR')`,
  [reservation201,organization,customer,station,device201,extraEvse201,
    extraConnector201,`RES-${fixture}`]);
  await owner.query('UPDATE charging_sessions SET reservation_id=$1 WHERE id=$2',
    [reservation201,session201]);
  const timestamp201 = new Date().toISOString();
  assertRefusedStart(await exchange(v201,[2,'wrong-remote-id-201','TransactionEvent',{
    eventType:'Started',timestamp:timestamp201,triggerReason:'RemoteStart',seqNo:0,
    transactionInfo:{transactionId:'tx-wrong-201',remoteStartId:78},evse:{id:2,connectorId:1},
    idToken:{idToken:authorizedToken,type:'Central'},
  }]));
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
  assertRefusedStart(await exchange(v201,[2,'wrong-reservation-start-201','TransactionEvent',{
    eventType:'Started',timestamp:timestamp201,triggerReason:'RemoteStart',seqNo:0,
    transactionInfo:{transactionId:'tx-wrong-reservation-201',remoteStartId:77},
    evse:{id:2,connectorId:1},reservationId:9402,
    idToken:{idToken:authorizedToken,type:'Central'},
  }]));
  assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
    [session201])).rows[0].status,'START_REQUESTED');
  const started201 = await exchange(v201,[2,'start-authorized-201','TransactionEvent',{
    eventType:'Started',timestamp:timestamp201,triggerReason:'RemoteStart',seqNo:0,
    transactionInfo:{transactionId:'tx-authorized-201',remoteStartId:77},evse:{id:2,connectorId:1},
    reservationId:9401,
    idToken:{idToken:authorizedToken,type:'Central'},
    meterValue:[{timestamp:timestamp201,sampledValue:[{value:100,context:'Transaction.Begin'}]}],
  }]);
  assert.equal(started201[0],3);
  assert.deepEqual(started201[2],{idTokenInfo:customerAccepted});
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
      reservationId:9401,
      evse:{id:2,connectorId:1},idToken:{idToken:authorizedToken,type:'Central'},
      meterValue:[{timestamp:timestamp201,
        sampledValue:[{value:100,context:'Transaction.Begin'}]}],
    }]))[2],{idTokenInfo:customerAccepted});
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
    update201]))[2],{idTokenInfo:customerAccepted});
  assert.deepEqual((await exchange(v201,[2,'updated-replayed','TransactionEvent',
    update201]))[2],{idTokenInfo:customerAccepted});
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
  const signedRange201=(await owner.query('SELECT started_at FROM charging_sessions WHERE id=$1',[session201])).rows[0];
  const stopAt201=new Date(Date.now()+1000);
  const signedMeterValue = fixtureSignedMeter(100,1350,signedRange201.started_at,stopAt201,true);
  const tamperedSignedMeter = {...signedMeterValue, signedMeterData:Buffer.from(
    Buffer.from(signedMeterValue.signedMeterData,'base64').toString().replace('1350','1351')).toString('base64')};
  const unrelatedSpki = generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey
    .export({type:'spki',format:'der'}).toString('base64');
  const spoofedMeterKey = {...signedMeterValue,
    publicKey:Buffer.from(`oca:base64:asn1:${unrelatedSpki}`).toString('base64')};
  const endPayload201 = {
    eventType:'Ended',timestamp:stopAt201.toISOString(),
    triggerReason:'EVDeparted',seqNo:3,
    transactionInfo:{transactionId:'tx-authorized-201',stoppedReason:'EVDisconnected'},
    evse:{id:2,connectorId:1},
    meterValue:[{timestamp:new Date(Date.now()+1000).toISOString(),
      sampledValue:[{value:1350,context:'Transaction.End',signedMeterValue},
        {value:1350,context:'Transaction.End',phase:'L1',signedMeterValue:tamperedSignedMeter},
        {value:1350,context:'Transaction.End',phase:'L2',signedMeterValue:spoofedMeterKey}]}],
  };
  const ended201 = await exchange(v201,[2,'end-authorized-201','TransactionEvent',endPayload201]);
  assert.equal(ended201[0],3);
  const settled201 = (await owner.query(
    'SELECT status,energy_kwh::text AS energy FROM charging_sessions WHERE id=$1',
    [session201])).rows[0];
  assert.equal(settled201.status,'COMPLETED');
  assert.equal(Number(settled201.energy),1.25);
  assert.equal((await exchange(v201,[2,'end-replayed-201','TransactionEvent',endPayload201]))[0],3);
  const signedAudit=await owner.query(`SELECT payload #>
    '{frame,meterValue,0,sampledValue,0,signedMeterValue}' AS signed,
    payload #>> '{frame,idToken,idToken}' AS token,payload->'signedMeterSignatures' AS signatures,
    payload #>> '{signedMeterBinding,status}' AS binding
    FROM charger_events WHERE charging_device_id=$1 AND action='TransactionEvent'
      AND message_id='end-authorized-201' AND processing_status='PROCESSED'`,[device201]);
  assert.equal(signedAudit.rowCount,1);
  assert.deepEqual(signedAudit.rows[0].signed,signedMeterValue);
  assert.deepEqual(signedAudit.rows[0].signatures,[
    {meterIndex:0,sampleIndex:0,status:'SIGNATURE_VERIFIED'},
    {meterIndex:0,sampleIndex:1,status:'INVALID_SIGNATURE'},
    {meterIndex:0,sampleIndex:2,status:'CARRIED_KEY_MISMATCH'},
  ]);
  assert.equal(signedAudit.rows[0].token,null);
  assert.equal(signedAudit.rows[0].binding,'SIGNED_BOUNDARIES_UNVERIFIED');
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
  assert.equal((await exchange(v201,[2,'optional-unsent-start-201','TransactionEvent',{
    eventType:'Started',timestamp:new Date().toISOString(),
    triggerReason:'CablePluggedIn',seqNo:0,
    transactionInfo:{transactionId:'tx-optional-unsent-201'},
  }]))[0],4);
  assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
    [meterlessSession])).rows[0].status,'START_REQUESTED');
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
  const lifecycleForRetry=app.get(OcppLifecycleService);
  const originalEvent201=lifecycleForRetry.event201.bind(lifecycleForRetry);
  let failedOnce=false;
  lifecycleForRetry.event201=async(...args:Parameters<typeof originalEvent201>)=>{
    if(!failedOnce){failedOnce=true;throw new Error('Disposable pre-commit storage failure');}
    return originalEvent201(...args);
  };
  try{
    assert.equal((await exchange(v201,[2,'optional-end-201','TransactionEvent',
      optionalEndPayload]))[2],'InternalError');
  }finally{lifecycleForRetry.event201=originalEvent201;}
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
  // Attach before awaiting the frame: a slow run can expire the queued command first.
  const timedOut = assert.rejects(
    gateway.sendCommand(device201,'2.0.1','Reset',{type:'Immediate'},60),/timed out/i);
  const [timeoutData] = await Promise.all([timeoutFrame, timedOut]);
  const timeoutCommand = JSON.parse(timeoutData[0].toString());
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
  assert.deepEqual(await exchange(replacement, [2, securityEventId, 'SecurityEventNotification',
    securityEvent]), [3, securityEventId, {}]);
  await verifySecurityAudit(device16, '1.6J');
  assert.equal(gateway.isLocalChargerReady(device16, '1.6J'), false);
  assert.equal((await exchange(replacement,[2,'heartbeat-reconnected','Heartbeat',{}]))[0],3);
  const v201Displaced=once(v201,'close');
  const resumed201=await opened(connect(identity201,'ocpp2.0.1'));
  await v201Displaced;
  assert.deepEqual(await exchange(resumed201, [2, securityEventId, 'SecurityEventNotification',
    securityEvent201]), [3, securityEventId, {}]);
  await verifySecurityAudit(device201, '2.0.1');
  assert.equal(gateway.isLocalChargerReady(device201, '2.0.1'), false);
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
  await verifyReusedMessageIds(owner,url,fixtureSecret,await hashChargerPassword(fixtureSecret));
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
