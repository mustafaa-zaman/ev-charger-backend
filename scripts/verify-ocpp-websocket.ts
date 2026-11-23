// Real WebSocket frames against a freshly migrated, disposable database only.
import 'dotenv/config';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import WebSocket from 'ws';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';

if (!/^ev_charger_ocpp_verify(?:_[a-z0-9]+)?$/.test(process.env.DB_VERIFY_DATABASE ?? '')) {
  throw new Error('Use the disposable OCPP verification database');
}
const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl = new URL(process.env.DATABASE_URL!);
ownerUrl.pathname = appUrl.pathname = `/${process.env.DB_VERIFY_DATABASE}`;
const owner = new pg.Client({ connectionString: ownerUrl.toString() });
await owner.connect();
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
await owner.query(`INSERT INTO charger_credentials(id,charging_device_id,credential_type,secret_reference)
  VALUES ($1,$2,'BASIC_AUTH','env:OCPP_TEST_SECRET'),($3,$4,'BASIC_AUTH','env:OCPP_TEST_SECRET')`,
  [randomUUID(),device16,randomUUID(),device201]);
await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,evse_uid,evse_numeric_id,status)
  VALUES ($1,$3,$4,$5,'fixture-evse-16',1,'UNKNOWN'),($2,$3,$4,$6,'fixture-evse-201',1,'UNKNOWN')`,
  [evse16,evse201,organization,station,device16,device201]);
await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,evse_id,
    connector_number,connector_standard,power_type,current_status)
  VALUES ($1,$3,$4,$5,$6,1,'IEC_62196_T2','AC_3_PHASE','UNKNOWN'),
    ($2,$3,$4,$7,$8,1,'IEC_62196_T2','AC_3_PHASE','UNKNOWN')`,
  [connector16,connector201,organization,station,device16,evse16,device201,evse201]);
await owner.query("INSERT INTO users(id,first_name,email,status) VALUES ($1,'OCPP Customer','ocpp-customer@example.test','ACTIVE')", [customer]);
await owner.query(`INSERT INTO charging_sessions(
    id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,
    protocol_transaction_id,status,start_source,started_at,start_meter_wh)
  VALUES ($1,$3,$4,$5,$6,$7,$8,'42','CHARGING','APP',now()-interval '2 minutes',0),
         ($2,$3,$4,$5,$9,$10,$11,'tx-active-201','CHARGING','APP',now()-interval '2 minutes',0)`,
  [activeSession16, activeSession201, organization, customer, station,
    device16, evse16, connector16, device201, evse201, connector201]);
const authorizedToken = 'fixture-app-token';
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
process.env.OCPP_TEST_SECRET = 'fixture-secret-with-enough-entropy-12345';
process.env.DATABASE_URL = appUrl.toString();
const { AppModule } = await import('../dist/app.module.js');
const { OcppGatewayService } = await import('../dist/modules/ocpp/ocpp-gateway.service.js');
const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
await app.init();
app.get(OcppGatewayService).attach(app.getHttpServer());
await app.listen(0,'127.0.0.1');
const url = (await app.getUrl()).replace(/^http/, 'ws');
let appClosed = false;

function connect(name: string, protocol: string, secret = process.env.OCPP_TEST_SECRET!) {
  const authorization = 'Basic ' + Buffer.from(`${name}:${secret}`).toString('base64');
  const ws = new WebSocket(`${url}/ocpp/${name}`, protocol, { headers: { authorization } });
  return ws;
}
async function opened(ws: WebSocket): Promise<WebSocket> {
  await once(ws,'open');
  return ws;
}
async function exchange(ws: WebSocket, frame: unknown): Promise<unknown[]> {
  const reply = once(ws,'message');
  ws.send(JSON.stringify(frame));
  return JSON.parse((await reply)[0].toString());
}
async function rejected(ws: WebSocket, status: number) {
  await assert.rejects(opened(ws), new RegExp(`Unexpected server response: ${status}`));
}

try {
  await rejected(connect('unknown-device','ocpp1.6'),401);
  await rejected(connect(identity16,'ocpp2.0.1'),400);
  await rejected(connect(identity16,'ocpp1.6','wrong-secret'),401);

  const v16 = await opened(connect(identity16,'ocpp1.6'));
  const gateway = app.get(OcppGatewayService);
  assert.throws(() => gateway.sendCommand(device16, '1.6J', 'Reset', { type: 'Soft' }),
    /not ready/i);
  assert.equal(v16.protocol,'ocpp1.6');
  assert.equal((await exchange(v16,[2,'preboot','Heartbeat',{}]))[2],'ProtocolError');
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
      `${identity16}:${process.env.OCPP_TEST_SECRET}`).toString('base64') },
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
    {connectorId:0,errorCode:'NoError',status:'Available'}]))[2],'PropertyConstraintViolation');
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
  assert.equal((await exchange(v16,[2,'decrease-meter-16','MeterValues',{
    connectorId:1,transactionId:42,meterValue:[{timestamp:new Date().toISOString(),
      sampledValue:[{value:'100',unit:'Wh'}]}],
  }]))[2],'PropertyConstraintViolation');

  assert.equal((await exchange(v16,[2,'orphan-meter-16','MeterValues',{
    connectorId:1, transactionId:123456,
    meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:'500',unit:'Wh'}]}],
  }]))[2],'PropertyConstraintViolation');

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

  const resumed16 = await opened(connect(identity16,'ocpp1.6'));
  assert.equal((await exchange(resumed16,[2,'boot-new-16','BootNotification',
    {chargePointVendor:'Fixture',chargePointModel:'Model 16'}]))[0],3);

  assert.deepEqual((await exchange(resumed16,[2,'authorize-good-16','Authorize',
    {idTag:authorizedToken}]))[2],{idTagInfo:{status:'Accepted'}});
  assert.deepEqual((await exchange(resumed16,[2,'authorize-bad-16','Authorize',
    {idTag:'unregistered-token'}]))[2],{idTagInfo:{status:'Invalid'}});
  const beginAt16 = new Date().toISOString();
  const started16 = await exchange(resumed16,[2,'start-authorized-16','StartTransaction',{
    connectorId:2,idTag:authorizedToken,meterStart:200,timestamp:beginAt16,
  }]);
  assert.equal(started16[0],3);
  const transaction16 = (started16[2] as {transactionId:number}).transactionId;
  assert.ok(transaction16 > 0);
  assert.equal((await owner.query('SELECT status,protocol_transaction_id FROM charging_sessions WHERE id=$1',
    [session16])).rows[0].status,'CHARGING');
  const end16 = await exchange(resumed16,[2,'stop-authorized-16','StopTransaction',{
    transactionId:transaction16,meterStop:1450,
    timestamp:new Date(Date.now()+1000).toISOString(),reason:'Local',
  }]);
  assert.equal(end16[0],3);
  const ended16 = (await owner.query('SELECT status,energy_kwh::text AS energy FROM charging_sessions WHERE id=$1',
    [session16])).rows[0];
  assert.equal(ended16.status,'COMPLETED');
  assert.equal(Number(ended16.energy),1.25);

  const v201 = await opened(connect(identity201,'ocpp2.0.1'));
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
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM charger_events
    WHERE charging_device_id=$1 AND action='MeterValues'`,
    [device201])).rows[0].count,2);


  assert.deepEqual((await exchange(v201,[2,'authorize-good-201','Authorize',{
    idToken:{idToken:authorizedToken,type:'Central'},
  }]))[2],{idTokenInfo:{status:'Accepted'}});
  assert.deepEqual((await exchange(v201,[2,'authorize-bad-201','Authorize',{
    idToken:{idToken:'unregistered',type:'Central'},
  }]))[2],{idTokenInfo:{status:'Invalid'}});
  const timestamp201 = new Date().toISOString();
  const started201 = await exchange(v201,[2,'start-authorized-201','TransactionEvent',{
    eventType:'Started',timestamp:timestamp201,triggerReason:'RemoteStart',seqNo:0,
    transactionInfo:{transactionId:'tx-authorized-201'},evse:{id:2,connectorId:1},
    idToken:{idToken:authorizedToken,type:'Central'},
    meterValue:[{timestamp:timestamp201,sampledValue:[{value:100}]}],
  }]);
  assert.equal(started201[0],3);
  assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
    [session201])).rows[0].status,'CHARGING');
  // Two connectors are active on the same physical charger. An Updated
  // frame without EVSE/connector must resolve by transaction ID first.
  const update201={
    eventType:'Updated',timestamp:new Date().toISOString(),
    triggerReason:'MeterValuePeriodic',seqNo:1,
    transactionInfo:{transactionId:'tx-authorized-201'},
    meterValue:[{timestamp:new Date().toISOString(),
      sampledValue:[{value:900}]}],
  };
  assert.equal((await exchange(v201,[2,'updated-wrong-port','TransactionEvent',{
    ...update201,evse:{id:1,connectorId:1},
  }]))[2],'PropertyConstraintViolation');
  assert.equal((await exchange(v201,[2,'updated-missing-port','TransactionEvent',
    update201]))[0],3);
  assert.equal((await exchange(v201,[2,'updated-replayed','TransactionEvent',
    update201]))[0],3);
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM meter_values
    WHERE charging_session_id=$1`,[session201])).rows[0].count,2);
  const ended201 = await exchange(v201,[2,'end-authorized-201','TransactionEvent',{
    eventType:'Ended',timestamp:new Date(Date.now()+1000).toISOString(),
    triggerReason:'EVDeparted',seqNo:2,
    transactionInfo:{transactionId:'tx-authorized-201',stoppedReason:'EVDisconnected'},
    evse:{id:2,connectorId:1},
    meterValue:[{timestamp:new Date(Date.now()+1000).toISOString(),
      sampledValue:[{value:1350}]}],
  }]);
  assert.equal(ended201[0],3);
  const settled201 = (await owner.query(
    'SELECT status,energy_kwh::text AS energy FROM charging_sessions WHERE id=$1',
    [session201])).rows[0];
  assert.equal(settled201.status,'COMPLETED');
  assert.equal(Number(settled201.energy),1.25);
  // Optional fields are legitimately absent on some 2.0.1 chargers. The
  // persisted authorized session is unique; no unowned session is created.
  const meterlessSession=randomUUID();
  await owner.query(`INSERT INTO charging_sessions(
    id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,
    charging_token_id,authorization_id,status,start_source)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'START_REQUESTED','APP')`,
    [meterlessSession,organization,customer,station,device201,extraEvse201,
      extraConnector201,tokenId,auth201]);
  const optionalStart=await exchange(v201,[2,'optional-start-201','TransactionEvent',{
    eventType:'Started',timestamp:new Date().toISOString(),
    triggerReason:'CablePluggedIn',seqNo:0,
    transactionInfo:{transactionId:'tx-optional-201'},
  }]);
  assert.equal(optionalStart[0],3);
  assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
    [meterlessSession])).rows[0].status,'CHARGING');
  const optionalEnd=await exchange(v201,[2,'optional-end-201','TransactionEvent',{
    eventType:'Ended',timestamp:new Date(Date.now()+1000).toISOString(),
    triggerReason:'EVDeparted',seqNo:1,
    transactionInfo:{transactionId:'tx-optional-201'},
  }]);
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


  // Transaction lifecycle is deliberately held until session state persistence is implemented.
  assert.equal((await exchange(v201,[2,'orphan-meter-201','TransactionEvent',{
    eventType:'Updated', timestamp:new Date().toISOString(), triggerReason:'MeterValuePeriodic',
    seqNo:1, transactionInfo:{transactionId:'orphan-transaction'},
    evse:{id:1,connectorId:1},
    meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:500}]}],
  }]))[2],'PropertyConstraintViolation');
  assert.equal((await exchange(v201,[2,'unhandled-start-201','TransactionEvent',{
    eventType:'Started', timestamp:new Date().toISOString(), triggerReason:'CablePluggedIn',
    seqNo:0, transactionInfo:{transactionId:'unhandled-transaction'}, evse:{id:1,connectorId:1},
  }]))[2],'PropertyConstraintViolation');
  assert.equal((await exchange(v201,[2,'bad-201','BootNotification',{
    chargePointVendor:'Fixture',chargePointModel:'Wrong Version',
  }]))[2],'FormationViolation');

  const outbound201 = once(v201,'message');
  const accepted201 = gateway.sendCommand(device201, '2.0.1', 'Reset', {type:'OnIdle'});
  const command201 = JSON.parse((await outbound201)[0].toString());
  assert.equal(command201[2],'Reset');
  assert.equal(command201[3].type,'OnIdle');
  v201.send(JSON.stringify([3,command201[1],{status:'Scheduled'}]));
  assert.deepEqual(await accepted201,{status:'Scheduled'});
  assert.throws(() => gateway.sendCommand(device201,'2.0.1','RemoteStartTransaction',{}),
    /not permitted/i);
  assert.throws(() => gateway.sendCommand(device201,'2.0.1','Reset',{type:'Soft'}),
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
  const displaced = once(resumed16,'close');
  const pendingFrame = once(resumed16,'message');
  const pendingReplacement = gateway.sendCommand(device16,'1.6J','Reset',{type:'Soft'});
  // Attach the rejection handler *before* the replacement closes the old socket.
  const pendingReplacementAssertion = assert.rejects(pendingReplacement,/connection replaced/i);
  await pendingFrame;
  const replacement = await opened(connect(identity16,'ocpp1.6'));
  await pendingReplacementAssertion;
  await displaced;
  assert.equal((await exchange(replacement,[2,'boot-reconnected','BootNotification',
    {chargePointVendor:'Fixture',chargePointModel:'Model 16'}]))[0],3);
  const v201Displaced=once(v201,'close');
  const resumed201=await opened(connect(identity201,'ocpp2.0.1'));
  await v201Displaced;
  assert.equal((await exchange(resumed201,[2,'boot-reconnected-201','BootNotification',{
    chargingStation:{model:'Model 201',vendorName:'Fixture'},reason:'PowerUp',
  }]))[0],3);
  assert.equal((await exchange(resumed201,[2,'replayed-after-reconnect-201',
    'TransactionEvent',update201]))[0],3);
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM meter_values
    WHERE charging_session_id=$1`,[session201])).rows[0].count,3);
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
