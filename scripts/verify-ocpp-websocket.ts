// Real WebSocket frames against a freshly migrated, disposable database only.
import 'dotenv/config';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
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
  assert.equal(v16.protocol,'ocpp1.6');
  assert.equal((await exchange(v16,[2,'preboot','Heartbeat',{}]))[2],'ProtocolError');
  const boot16 = [2,'boot-16','BootNotification',{chargePointVendor:'Fixture',chargePointModel:'Model 16'}];
  const boot16Reply = await exchange(v16,boot16);
  assert.equal(boot16Reply[0],3);
  assert.equal((boot16Reply[2] as {status:string}).status,'Accepted');
  assert.deepEqual(await exchange(v16,boot16),boot16Reply);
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
  assert.equal((await exchange(v201,[2,'bad-201','BootNotification',{
    chargePointVendor:'Fixture',chargePointModel:'Wrong Version',
  }]))[2],'FormationViolation');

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
  const displaced = once(v16,'close');
  const replacement = await opened(connect(identity16,'ocpp1.6'));
  await displaced;
  assert.equal((await exchange(replacement,[2,'boot-reconnected','BootNotification',
    {chargePointVendor:'Fixture',chargePointModel:'Model 16'}]))[0],3);
  const closed = Promise.all([once(replacement,'close'),once(v201,'close')]);
  replacement.close(); v201.close();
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
} finally {
  if (!appClosed) await app.close();
  await owner.end();
}
