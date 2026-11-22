// Real database integration against a migrated disposable DB. No external hardware or payments.
import 'dotenv/config';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

if (process.env.DB_VERIFY_DATABASE !== 'ev_charger_charging_verify') {
  throw new Error('Use the disposable charging verification database');
}
const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl = new URL(process.env.DATABASE_URL!);
ownerUrl.pathname = appUrl.pathname = '/ev_charger_charging_verify';
const owner = new pg.Client({ connectionString: ownerUrl.toString() });
await owner.connect();
try {
  await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
  await owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ev_charger_app');
  const ids = {
    org: randomUUID(), user: randomUUID(), station: randomUUID(), device: randomUUID(),
    evse: randomUUID(), connector: randomUUID(), authorization: randomUUID(), session: randomUUID(),
  };
  await owner.query(`INSERT INTO users(id,first_name,email,status)
    VALUES ($1,'Synthetic Charger Customer','charge-verify@example.test','ACTIVE')`,[ids.user]);
  await owner.query(`INSERT INTO organizations(id,name,slug,country_code,default_currency,default_timezone,status)
    VALUES ($1,'Charging Fixture','charging-evidence-fixture','IN','INR','Asia/Kolkata','ACTIVE')`,[ids.org]);
  await owner.query(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,country_code,latitude,longitude,timezone,status,opening_type,is_public)
    VALUES ($1,$2,'Fixture Station','charging-evidence-station','Fixture St','Delhi','IN',28.6,77.2,'Asia/Kolkata','ACTIVE','24_HOURS',true)`,
    [ids.station,ids.org]);
  await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,protocol_version,charge_point_identity,connection_status)
    VALUES ($1,$2,$3,'1.6J','charging-evidence-device','CONNECTED')`,[ids.device,ids.org,ids.station]);
  await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,evse_uid,evse_numeric_id,status)
    VALUES ($1,$2,$3,$4,'charging-evse',1,'UNKNOWN')`,[ids.evse,ids.org,ids.station,ids.device]);
  await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,evse_id,connector_number,connector_standard,power_type,current_status)
    VALUES ($1,$2,$3,$4,$5,1,'IEC_62196_T2','AC_3_PHASE','UNKNOWN')`,
    [ids.connector,ids.org,ids.station,ids.device,ids.evse]);
  await owner.query(`INSERT INTO charging_authorizations(
    id,user_id,organization_id,station_id,charging_device_id,evse_id,connector_id,
    authorization_method,status,authorized_at,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,'APP','AUTHORIZED',now()-interval '1 minute',now()+interval '1 hour')`,
    [ids.authorization,ids.user,ids.org,ids.station,ids.device,ids.evse,ids.connector]);
  await owner.query(`INSERT INTO charging_sessions(
    id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,
    authorization_id,status,start_source)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'START_REQUESTED','APP')`,
    [ids.session,ids.org,ids.user,ids.station,ids.device,ids.evse,ids.connector,ids.authorization]);
  process.env.DATABASE_URL = appUrl.toString();
  const [{ PrismaService },{ ChargingEvidenceStore },{ SimulatorAdapter }] = await Promise.all([
    import('../dist/database/prisma.service.js'),
    import('../dist/modules/charging/charging-evidence.store.js'),
    import('../dist/modules/charging/simulator.adapter.js'),
  ]);
  const prisma = new PrismaService();
  try {
    const store = new ChargingEvidenceStore(prisma);
    const port = {
      organizationId:ids.org,stationId:ids.station,deviceId:ids.device,
      evseId:ids.evse,connectorId:ids.connector,
    };
    const simulator = new SimulatorAdapter((evidence) => store.ingest(evidence));
    assert.deepEqual((await simulator.capabilities(port)).pauseResume,false);
    const beginAck = await simulator.start({
      sessionId:ids.session,authorizationId:ids.authorization,commandId:randomUUID(),
      idempotencyKey:'verified-start',port,
    });
    assert.equal(beginAck.outcome,'ACCEPTED');
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',[ids.session])).rows[0].status,
      'START_REQUESTED'); // An ACK never proves charging.
    const transaction = await simulator.begin(port,100n);
    const started = await owner.query('SELECT status,protocol_transaction_id FROM charging_sessions WHERE id=$1',[ids.session]);
    assert.equal(started.rows[0].status,'CHARGING');
    assert.equal(started.rows[0].protocol_transaction_id,transaction);
    await simulator.meter(port,1100n);
    await assert.rejects(simulator.meter(port,900n),/Meter cannot decrease/);
    const stopAck = await simulator.stop({
      commandId:randomUUID(),sessionId:ids.session,protocolTransactionId:transaction,
      idempotencyKey:'verified-stop',port,
    });
    assert.equal(stopAck.outcome,'ACCEPTED');
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',[ids.session])).rows[0].status,
      'CHARGING'); // ACK alone cannot finish physical charging.
    await simulator.finish(port,2350n,'EVDisconnected');
    const final = (await owner.query(`SELECT status,energy_kwh::text AS energy,protocol_transaction_id,
      start_meter_wh::text AS initial,end_meter_wh::text AS final
      FROM charging_sessions WHERE id=$1`,[ids.session])).rows[0];
    assert.equal(final.status,'COMPLETED');
    assert.equal(Number(final.energy),2.25);
    assert.equal(Number(final.initial),100);
    assert.equal(Number(final.final),2350);
    assert.equal((await owner.query('SELECT count(*)::int AS count FROM meter_values WHERE charging_session_id=$1',
      [ids.session])).rows[0].count,3);
    assert.equal((await owner.query('SELECT count(*)::int AS count FROM charging_session_events WHERE charging_session_id=$1',
      [ids.session])).rows[0].count,3);
    assert.equal((await owner.query('SELECT count(*)::int AS count FROM payments')).rows[0].count,0);
    console.log('PASS simulator physical lifecycle persisted with financial separation');
  } finally {
    await prisma.onApplicationShutdown();
  }
} finally {
  await owner.end();
}
