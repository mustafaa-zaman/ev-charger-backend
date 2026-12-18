// A charger that restarts its message IDs after a reboot (OCPP-J errata 2025-04 §3.1 forbids it,
// STOSHI-TEST does it) must lose no evidence, and its exact retries must stay idempotent.
// Run by verify-ocpp-websocket.ts against its disposable database.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import WebSocket from 'ws';

type Version = '1.6J' | '2.0.1';
type Reply = [number, string, ...unknown[]];

export async function verifyReusedMessageIds(owner: pg.Client, url: string, secret: string,
  secretHash: string): Promise<void> {
  const rows = async <T>(sql: string, values: unknown[]) => (await owner.query(sql, values)).rows as T[];
  const count = async (sql: string, values: unknown[]) => Number((await rows<{ n: string }>(sql, values))[0]!.n);

  async function fixture(version: Version) {
    const [organization, station, user, device, evse, connector, token] =
      Array.from({ length: 7 }, randomUUID) as [string, string, string, string, string, string, string];
    const identity = `reuse-${device.slice(0, 12)}`, idTag = `reuse-${device.slice(24)}`;
    await owner.query(`INSERT INTO organizations(id,name,slug,country_code,default_currency,default_timezone,status)
      VALUES($1,'Reuse fixture',$2,'IN','INR','Asia/Kolkata','ACTIVE')`, [organization, identity]);
    await owner.query(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,country_code,latitude,longitude,timezone,status,opening_type,is_public)
      VALUES($1,$2,'Reuse station',$3,'Test Street','Delhi','IN',28.6,77.2,'Asia/Kolkata','ACTIVE','24_HOURS',true)`,
    [station, organization, identity]);
    await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,protocol_version,charge_point_identity,connection_status,security_profile,commissioned_at)
      VALUES($1,$2,$3,$4,$5,'DISCONNECTED',2,now())`, [device, organization, station, version, identity]);
    await owner.query(`INSERT INTO charger_credentials(id,charging_device_id,credential_type,secret_reference)
      VALUES($1,$2,'BASIC_AUTH',$3)`, [randomUUID(), device, secretHash]);
    await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,evse_uid,evse_numeric_id,status)
      VALUES($1,$2,$3,$4,'reuse-evse',1,'AVAILABLE')`, [evse, organization, station, device]);
    await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,evse_id,connector_number,connector_standard,power_type,current_status)
      VALUES($1,$2,$3,$4,$5,1,'IEC_62196_T2','AC_3_PHASE','AVAILABLE')`,
    [connector, organization, station, device, evse]);
    await owner.query("INSERT INTO users(id,first_name,email,status) VALUES($1,'Reuse',$2,'ACTIVE')",
      [user, `${identity}@example.test`]);
    await owner.query(`INSERT INTO charging_tokens(id,user_id,token_uid_hash,token_type,status)
      VALUES($1,$2,$3,'APP','ACTIVE')`, [token, user, createHash('sha256').update(idTag).digest('hex')]);

    let socket: WebSocket | undefined;
    const call = async (messageId: string, action: string, payload: unknown): Promise<Reply> => {
      const ws = socket!;
      const reply = new Promise<Reply>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`No reply to ${action} ${messageId}`)), 15_000);
        const listener = (raw: WebSocket.RawData) => {
          const frame = JSON.parse(raw.toString()) as Reply;
          if (Number(frame[0]) === 2 || frame[1] !== messageId) return;
          clearTimeout(timer); ws.off('message', listener); resolve(frame);
        };
        ws.on('message', listener);
      });
      ws.send(JSON.stringify([2, messageId, action, payload]));
      return reply;
    };
    const close = async () => {
      if (!socket) return;
      const closed = once(socket, 'close'); socket.close(); await closed; socket = undefined;
    };
    /** A reboot: a new socket on which the charger starts numbering from 1 again. */
    const reboot = async () => {
      await close();
      const ws = new WebSocket(`${url}/ocpp/${identity}`, version === '1.6J' ? 'ocpp1.6' : 'ocpp2.0.1',
        { headers: { authorization: `Basic ${Buffer.from(`${identity}:${secret}`).toString('base64')}` } });
      await once(ws, 'open');
      ws.on('message', (raw) => {
        const frame = JSON.parse(raw.toString()) as Reply;
        if (Number(frame[0]) === 2) ws.send(JSON.stringify([4, frame[1], 'NotSupported', '', {}]));
      });
      socket = ws;
      const boot = await call('1', 'BootNotification', version === '1.6J'
        ? { chargePointVendor: 'Fixture', chargePointModel: 'Reuse' }
        : { reason: 'PowerUp', chargingStation: { vendorName: 'Fixture', model: 'Reuse' } });
      assert.equal(boot[0], 3);
    };
    const newSession = async () => {
      const session = randomUUID(), authorization = randomUUID();
      await owner.query(`INSERT INTO charging_authorizations(id,user_id,charging_token_id,organization_id,station_id,charging_device_id,evse_id,connector_id,authorization_method,status,authorized_at,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'APP','AUTHORIZED',now()-interval '5 minutes',now()+interval '1 hour')`,
      [authorization, user, token, organization, station, device, evse, connector]);
      await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,charging_token_id,authorization_id,status,start_source)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'START_REQUESTED','APP')`,
      [session, organization, user, station, device, evse, connector, token, authorization]);
      return session;
    };
    /** Everything billing depends on, for one session. */
    const billing = async (session: string) => (await rows<Record<string, unknown>>(`SELECT s.status,
      s.end_meter_wh::float AS end_wh,s.energy_kwh::float AS kwh,
      (SELECT count(*)::int FROM meter_values WHERE charging_session_id=s.id) AS samples,
      (SELECT count(*)::int FROM charging_session_events WHERE charging_session_id=s.id
        AND event_type='TRANSACTION_ENDED') AS ends,
      (SELECT count(*)::int FROM outbox_events WHERE aggregate_id=s.id
        AND event_type='CHARGING_INVOICE_ACCRUAL_REQUESTED') AS accruals
      FROM charging_sessions s WHERE s.id=$1`, [session]))[0]!;
    const sessions = () => count('SELECT count(*) AS n FROM charging_sessions WHERE charging_device_id=$1', [device]);
    const evidence = () => count('SELECT count(*) AS n FROM charger_events WHERE charging_device_id=$1', [device]);
    return { device, idTag, call, reboot, close, newSession, billing, sessions, evidence };
  }

  const origin = Math.floor(Date.now() / 1000) * 1000 - 120_000;
  const at = (seconds: number) => new Date(origin + seconds * 1000).toISOString();
  const register = (seconds: number, wh: number, context: string) => [{ timestamp: at(seconds),
    sampledValue: [{ value: String(wh), unit: 'Wh', context, measurand: 'Energy.Active.Import.Register' }] }];

  // ---- OCPP 1.6J, including STOSHI-TEST transaction 4 ----
  const one = await fixture('1.6J');
  const startFrame = (seconds: number, meterStart: number) =>
    ({ connectorId: 1, idTag: one.idTag, meterStart, timestamp: at(seconds) });
  const transactionId = (reply: Reply) => (reply[2] as { transactionId: number }).transactionId;
  const accepted = (reply: Reply) => assert.equal(
    (reply[2] as { idTagInfo?: { status: string } }).idTagInfo?.status, 'Accepted', JSON.stringify(reply));

  // An earlier transaction leaves evidence under the message IDs that are reused later.
  await one.reboot();
  await one.newSession();
  const earlier = await one.call('164', 'StartTransaction', startFrame(0, 428));
  accepted(earlier);
  assert.equal((await one.call('2', 'StopTransaction',
    { transactionId: transactionId(earlier), meterStop: 458, timestamp: at(5), reason: 'PowerLoss' }))[0], 3);

  // Transaction 4: started, never stopped, then quarantined by an operator.
  await one.reboot();
  const stuck = await one.newSession();
  const fourth = await one.call('164', 'StartTransaction', startFrame(10, 458));
  accepted(fourth);
  assert.notEqual(transactionId(fourth), transactionId(earlier));
  await owner.query(`UPDATE charging_sessions SET status='FAILED',
    failure_code='TEST_TERMINAL_EVIDENCE_UNAVAILABLE' WHERE id=$1`, [stuck]);
  const before = await one.billing(stuck);
  const queuedStop = { transactionId: transactionId(fourth), meterStop: 458, timestamp: at(20) };
  await one.reboot();
  assert.deepEqual((await one.call('2', 'StopTransaction', queuedStop)).slice(0, 3), [3, '2', {}]);
  // Resent after another reboot with a new timestamp, as the physical charger did.
  await one.reboot();
  assert.deepEqual((await one.call('2', 'StopTransaction', { ...queuedStop, timestamp: at(25) }))[2], {});
  assert.deepEqual(await one.billing(stuck), before);
  assert.equal(await count(`SELECT count(*) AS n FROM charger_events WHERE charging_device_id=$1
    AND action='StopTransaction' AND processing_status='PENDING'`, [one.device]), 2);

  // The next charge reuses every ID and must still be recorded and billed.
  await one.reboot();
  const next = await one.newSession();
  const startNext = startFrame(30, 458);
  const started = await one.call('164', 'StartTransaction', startNext);
  accepted(started);
  const tx = transactionId(started);
  await one.reboot();
  assert.deepEqual(await one.call('164', 'StartTransaction', startNext), started);
  // Only the timestamp changed while the session runs: the same transaction, same answer.
  const sessionCount = await one.sessions();
  await one.reboot();
  assert.deepEqual(await one.call('164', 'StartTransaction', { ...startNext, timestamp: at(31) }), started);
  assert.equal(await one.sessions(), sessionCount);

  const sample = { connectorId: 1, transactionId: tx, meterValue: register(40, 500, 'Sample.Periodic') };
  await one.reboot();
  assert.equal((await one.call('166', 'MeterValues', sample))[0], 3);
  const sampled = await one.billing(next);
  await one.reboot();
  assert.equal((await one.call('166', 'MeterValues', sample))[0], 3);
  // A different reading for the same instant under the same ID is refused, not stored.
  await one.reboot();
  assert.equal((await one.call('166', 'MeterValues',
    { ...sample, meterValue: register(40, 900, 'Sample.Periodic') }))[2], 'PropertyConstraintViolation');
  assert.deepEqual(await one.billing(next), sampled);

  const stop = { transactionId: tx, meterStop: 600, timestamp: at(50), reason: 'Remote' };
  assert.equal((await one.call('2', 'StopTransaction', stop))[0], 3);
  const billed = await one.billing(next);
  assert.deepEqual([billed.status, billed.end_wh, billed.ends, billed.accruals], ['COMPLETED', 600, 1, 1]);
  await one.reboot();
  assert.equal((await one.call('2', 'StopTransaction', stop))[0], 3);
  for (const changed of [{ timestamp: at(55) }, { meterStop: 999 }]) {
    await one.reboot();
    assert.deepEqual((await one.call('2', 'StopTransaction', { ...stop, ...changed }))[2], {});
  }
  assert.deepEqual(await one.billing(next), billed);
  console.log('PASS 1.6J reused message IDs: transaction 4 stop acknowledged, next charge billed once, retries and conflicts safe');

  // ---- OCPP 2.0.1, on another tenant's charger using the same IDs ----
  const two = await fixture('2.0.1');
  const ourRows = await one.evidence();
  const event = (eventType: string, transaction: string, seqNo: number, seconds: number, wh: number,
    context: string) => ({ eventType, timestamp: at(seconds),
    triggerReason: eventType === 'Started' ? 'Authorized' : eventType === 'Ended' ? 'StopAuthorized' : 'MeterValuePeriodic',
    seqNo, transactionInfo: { transactionId: transaction }, evse: { id: 1, connectorId: 1 },
    meterValue: [{ timestamp: at(seconds), sampledValue: [{ value: wh, context }] }],
    ...(eventType === 'Started' ? { idToken: { idToken: two.idTag, type: 'Central' } } : {}) });
  const started201 = (reply: Reply) => assert.equal(
    (reply[2] as { idTokenInfo?: { status: string } }).idTokenInfo?.status, 'Accepted', JSON.stringify(reply));

  let ended: ReturnType<typeof event> | undefined, first: string | undefined, firstBilled: unknown;
  for (const [name, offset] of [['reuse-first', 0], ['reuse-second', 30]] as const) {
    await two.reboot();
    const session = await two.newSession();
    started201(await two.call('5', 'TransactionEvent', event('Started', name, 0, offset, 100, 'Transaction.Begin')));
    const updated = event('Updated', name, 1, offset + 10, 150, 'Sample.Periodic');
    assert.equal((await two.call('6', 'TransactionEvent', updated))[0], 3);
    const running = await two.billing(session);
    await two.reboot();
    assert.equal((await two.call('6', 'TransactionEvent', updated))[0], 3);
    await two.reboot();
    assert.equal((await two.call('6', 'TransactionEvent',
      event('Updated', name, 1, offset + 10, 900, 'Sample.Periodic')))[0], 4);
    assert.deepEqual(await two.billing(session), running);
    ended = event('Ended', name, 2, offset + 20, 200, 'Transaction.End');
    assert.equal((await two.call('2', 'TransactionEvent', ended))[0], 3);
    const billed201 = await two.billing(session);
    assert.deepEqual([billed201.status, billed201.end_wh, billed201.ends, billed201.accruals],
      ['COMPLETED', 200, 1, 1]);
    await two.reboot();
    assert.equal((await two.call('2', 'TransactionEvent', ended))[0], 3);
    assert.deepEqual(await two.billing(session), billed201);
    if (first) assert.deepEqual(await two.billing(first), firstBilled);
    else { first = session; firstBilled = billed201; }
  }
  assert.equal(await one.evidence(), ourRows);
  await one.close(); await two.close();
  console.log('PASS 2.0.1 reused message IDs: both transactions billed once, retries and conflicts safe, tenants isolated');
}
