/** Regression cases for OCTT CSMS test cases, run by verify-ocpp-websocket.ts against its
 * disposable database and live gateway. Charging sessions are started from the app because
 * local start authorization is not supported, so a pass here is not an OCTT pass.
 * NotifyEvent steps are omitted. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { on, once } from 'node:events';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type pg from 'pg';
import WebSocket from 'ws';

type Version = '1.6J' | '2.0.1';
type Call = [number, string, string, Record<string, unknown>];

export async function runCertificationCases(harness: {
  app: NestFastifyApplication; owner: pg.Client; url: string; fixture: string;
  organization: string; station: string; adminId: string;
  opened: (ws: WebSocket) => Promise<WebSocket>;
  exchange: (ws: WebSocket, frame: unknown) => Promise<unknown[]>;
}): Promise<void> {
  const { app, owner, url, fixture, organization, station, adminId, opened, exchange } = harness;
  const { AdminConfigurationService } = await import('../dist/modules/admin/admin-configuration.service.js');
  const { ChargingReconciliationService } =
    await import('../dist/modules/charging/charging-reconciliation.service.js');
  const { OcppCommandOutbox } = await import('../dist/modules/ocpp/ocpp-command-outbox.service.js');
  const { OcppCustomerStartService } = await import('../dist/modules/ocpp/ocpp-customer-start.service.js');
  const { OcppCustomerStopService } = await import('../dist/modules/ocpp/ocpp-customer-stop.service.js');
  const { OcppPendingStartService } = await import('../dist/modules/ocpp/ocpp-pending-start.service.js');
  const { ReservationsService } = await import('../dist/modules/reservations/reservations.service.js');
  const config = app.get(AdminConfigurationService);
  process.env.OCPP_COMMAND_WORKER_ENABLED = 'true';

  const scalar = async (sql: string, id: string): Promise<unknown> =>
    Object.values((await owner.query(sql, [id])).rows[0] as Record<string, unknown>)[0];
  const sessionStatus = (id: string) => scalar('SELECT status FROM charging_sessions WHERE id=$1', id);
  const now = () => new Date().toISOString();
  const pause = () => new Promise(resolve => setTimeout(resolve, 10));
  let serial = 0;

  function socket(identity: string, protocols: string | string[], password: string, user = identity) {
    const authorization = 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64');
    return new WebSocket(`${url}/ocpp/${identity}`, protocols, { headers: { authorization } });
  }

  /** A freshly commissioned, booted and Available charger with its own customer. */
  async function charger(version: Version) {
    const protocol = version === '1.6J' ? 'ocpp1.6' : 'ocpp2.0.1';
    const identity = `cert-${++serial}-${fixture}`;
    const registered = await config.provisionCharger(adminId,
      { stationId: station, identity, protocolVersion: version });
    const password = registered.password!;
    const evse = await config.addEvse(adminId, registered.id, { evseUid: identity, numericId: 1 });
    const connector = await config.addConnector(adminId, registered.id, {
      evseId: evse.id, connectorNumber: 1, standard: 'IEC_62196_T2', powerType: 'AC_3_PHASE' });
    await config.commissionCharger(adminId, registered.id);
    for (const capabilityKey of ['remoteStart', 'remoteStop', 'reserveNow', 'cancelReservation'])
      await config.capability(adminId, registered.id, { capabilityKey, isSupported: true });
    const user = randomUUID();
    await owner.query("INSERT INTO users(id,first_name,email,status) VALUES($1,'Certification',$2,'ACTIVE')",
      [user, `${identity}@example.test`]);
    const unit = { id: registered.id, version, protocol, identity, password, evse: evse.id,
      connector: connector.id, user, ws: await opened(socket(identity, protocol, password)) };
    const boot = async () => {
      const reply = await send(unit, 'BootNotification', version === '1.6J'
        ? { chargePointVendor: 'Fixture', chargePointModel: 'Certification' }
        : { chargingStation: { vendorName: 'Fixture', model: 'Certification' }, reason: 'PowerUp' });
      assert.equal((reply as { status: string }).status, 'Accepted');
    };
    // The server compares database-clock receipts with the connect time, and that clock can
    // step backwards (seen in Docker on macOS). Backdate the connect time before boot so these
    // cases do not depend on it. This removes that condition here; it does not fix it.
    for (let attempt = 0; await scalar('SELECT connection_status FROM charging_devices WHERE id=$1',
      unit.id) !== 'CONNECTED'; attempt++) {
      assert.ok(attempt < 200, 'Charger connection was not recorded');
      await pause();
    }
    await owner.query(`UPDATE charging_devices
      SET last_connected_at=last_connected_at-interval '1 minute' WHERE id=$1`, [unit.id]);
    await boot();
    await status(unit, 'Available');
    return Object.assign(unit, { boot });
  }
  type Unit = { id: string; version: Version; protocol: string; identity: string;
    password: string; evse: string; connector: string; user: string; ws: WebSocket };

  /** Sends a CALL and requires a CALLRESULT. */
  async function send(unit: Unit, action: string, payload: unknown): Promise<unknown> {
    const reply = await exchange(unit.ws, [2, `cert-${++serial}`, action, payload]);
    assert.equal(reply[0], 3, `${action}: ${JSON.stringify(reply)}`);
    return reply[2];
  }
  async function status(unit: Unit, state: string, errorCode = 'NoError', connectorId = 1) {
    await pause();
    await send(unit, 'StatusNotification', unit.version === '1.6J'
      ? { connectorId, errorCode, status: state, timestamp: now() }
      : { evseId: 1, connectorId, connectorStatus: state, timestamp: now() });
  }
  /** The gateway reads ConnectionTimeOut from the charger after boot; the socket replies. */
  async function timeoutRecorded(unit: Unit) {
    for (let attempt = 0; await scalar(`SELECT vendor_configuration->'ocppConnectionTimeout'
      ->>'seconds' FROM charging_devices WHERE id=$1`, unit.id) !== '45'; attempt++) {
      assert.ok(attempt < 200, 'Charger timeout setting was not recorded');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  /** Dispatches one queued command and answers it as the charger would. */
  async function answer(unit: Unit, commandId: string, result: string): Promise<Call> {
    const messages = on(unit.ws, 'message', { signal: AbortSignal.timeout(5_000) });
    const dispatched = app.get(OcppCommandOutbox).dispatch(commandId);
    let call: Call | undefined;
    for await (const [raw] of messages) {
      const frame = JSON.parse(String(raw)) as Call;
      if (frame[0] === 2 && !['GetConfiguration', 'GetVariables'].includes(frame[2])) call = frame;
      if (call) break;
    }
    assert.ok(call);
    unit.ws.send(JSON.stringify([3, call[1], { status: result }]));
    await dispatched;
    return call;
  }
  async function remoteStart(unit: Unit, result = 'Accepted') {
    const { sessionId } = await app.get(OcppCustomerStartService).requestStart(unit.user,
      { connectorId: unit.connector, idempotencyKey: `cert-start-${++serial}-${fixture}` });
    const commandId = String(await scalar(`SELECT id FROM charger_commands
      WHERE charging_session_id=$1 AND command_type='REMOTE_START'`, sessionId));
    const call = await answer(unit, commandId, result);
    const idTag = unit.version === '1.6J' ? String(call[3].idTag)
      : (call[3].idToken as { idToken: string }).idToken;
    return { sessionId, commandId, call, idTag };
  }
  async function authorize(unit: Unit, idTag: string): Promise<string> {
    const reply = await send(unit, 'Authorize', unit.version === '1.6J'
      ? { idTag } : { idToken: { idToken: idTag, type: 'Central' } }) as
      { idTagInfo?: { status: string }; idTokenInfo?: { status: string } };
    return (reply.idTagInfo ?? reply.idTokenInfo)!.status;
  }
  async function start16(unit: Unit, idTag: string, extra: Record<string, unknown> = {}) {
    await pause();
    return await send(unit, 'StartTransaction', { connectorId: 1, idTag, meterStart: 0,
      timestamp: now(), ...extra }) as { transactionId: number; idTagInfo: { status: string } };
  }
  async function stop16(unit: Unit, transactionId: number, reason: string) {
    await pause();
    await send(unit, 'StopTransaction',
      { transactionId, meterStop: 1000, reason, timestamp: now() });
  }
  async function charging16() {
    const unit = await charger('1.6J');
    const started = await remoteStart(unit);
    await status(unit, 'Preparing');
    const { transactionId, idTagInfo } = await start16(unit, started.idTag);
    assert.equal(idTagInfo.status, 'Accepted');
    await status(unit, 'Charging');
    return { unit, ...started, transactionId };
  }
  async function event201(unit: Unit, transactionId: string, seqNo: number, eventType: string,
    triggerReason: string, extra: Record<string, unknown> = {}, info: Record<string, unknown> = {}) {
    await pause();
    return send(unit, 'TransactionEvent', { eventType, triggerReason, seqNo, timestamp: now(),
      transactionInfo: { transactionId, ...info }, evse: { id: 1, connectorId: 1 }, ...extra });
  }
  async function started201() {
    const unit = await charger('2.0.1');
    const remote = await remoteStart(unit);
    const transactionId = `cert-tx-${++serial}`;
    await pause();
    await send(unit, 'TransactionEvent', { eventType: 'Started', triggerReason: 'RemoteStart',
      seqNo: 0, timestamp: now(), evse: { id: 1, connectorId: 1 },
      transactionInfo: { transactionId, remoteStartId: remote.call[3].remoteStartId },
      idToken: remote.call[3].idToken, meterValue: [{ timestamp: now(),
        sampledValue: [{ value: 0, context: 'Transaction.Begin' }] }] });
    assert.equal(await sessionStatus(remote.sessionId), 'CHARGING');
    return { unit, ...remote, transactionId };
  }
  const passed = (cases: string) => console.log(`PASS certification ${cases}`);

  // Handshake: TC_088, TC_B_58 and TC_A_02.
  for (const version of ['1.6J', '2.0.1'] as const) {
    const unit = await charger(version);
    unit.ws.close();
    await once(unit.ws, 'close');
    await assert.rejects(opened(socket(unit.identity, 'ocpp0.1', unit.password)),
      /Unexpected server response: 400/);
    const offered = await opened(socket(unit.identity, ['ocpp0.1', unit.protocol], unit.password));
    assert.equal(offered.protocol, unit.protocol);
    offered.close();
    await once(offered, 'close');
    if (version === '2.0.1') await assert.rejects(
      opened(socket(unit.identity, unit.protocol, unit.password, `${unit.identity}Invalid`)),
      /Unexpected server response: 401/);
  }
  passed('TC_088, TC_B_58, TC_A_02 handshake');

  { // TC_005_1
    const { unit, sessionId, transactionId } = await charging16();
    await status(unit, 'SuspendedEV');
    await stop16(unit, transactionId, 'EVDisconnected');
    await status(unit, 'Finishing');
    await status(unit, 'Available');
    assert.equal(await sessionStatus(sessionId), 'COMPLETED');
    unit.ws.close();
  }
  { // TC_032_1
    const { unit, sessionId, transactionId } = await charging16();
    const lost = once(unit.ws, 'close');
    unit.ws.terminate();
    await lost;
    unit.ws = await opened(socket(unit.identity, unit.protocol, unit.password));
    await unit.boot();
    await status(unit, 'Available', 'NoError', 0);
    await status(unit, 'Finishing');
    await stop16(unit, transactionId, 'PowerLoss');
    assert.equal(await sessionStatus(sessionId), 'COMPLETED');
    unit.ws.close();
  }
  passed('TC_005_1, TC_032_1 stop reasons');

  { // TC_024
    const unit = await charger('1.6J');
    const { sessionId, idTag } = await remoteStart(unit);
    assert.equal(await authorize(unit, idTag), 'Accepted');
    await status(unit, 'Preparing');
    await status(unit, 'Faulted', 'ConnectorLockFailure');
    assert.equal(await scalar('SELECT current_status FROM connectors WHERE id=$1', unit.connector),
      'FAULTED');
    assert.equal(await sessionStatus(sessionId), 'START_REQUESTED');
    unit.ws.close();
  }
  passed('TC_024 lock failure');

  { // TC_011_2
    const unit = await charger('1.6J');
    await timeoutRecorded(unit);
    const { sessionId, commandId, idTag } = await remoteStart(unit);
    assert.equal(await authorize(unit, idTag), 'Accepted');
    await status(unit, 'Preparing');
    // As in the main script: keep the real dispatch, shorten only the recorded timeout.
    await owner.query(`UPDATE charger_commands SET command_payload=jsonb_set(
      command_payload,'{connectionTimeoutSeconds}','1'::jsonb) WHERE id=$1`, [commandId]);
    await owner.query(`UPDATE charging_devices SET vendor_configuration=jsonb_set(
      vendor_configuration,'{ocppConnectionTimeout,seconds}','1'::jsonb) WHERE id=$1`, [unit.id]);
    // Age the acknowledgement past the timeout instead of waiting for it.
    await owner.query(`UPDATE charger_commands
      SET acknowledged_at=acknowledged_at-interval '5 seconds' WHERE id=$1`, [commandId]);
    await status(unit, 'Available');
    await app.get(OcppPendingStartService).recoverTimedOut();
    assert.equal(await sessionStatus(sessionId), 'FAILED');
    unit.ws.close();
  }
  passed('TC_011_2 start timeout');

  { // TC_026
    const unit = await charger('1.6J');
    const { sessionId, commandId } = await remoteStart(unit, 'Rejected');
    await app.get(ChargingReconciliationService).reconcileRejected();
    assert.equal(await scalar('SELECT status FROM charger_commands WHERE id=$1', commandId), 'REJECTED');
    assert.equal(await sessionStatus(sessionId), 'FAILED');
    unit.ws.close();
  }
  { // TC_028
    const { unit, sessionId } = await charging16();
    const { commandId } = await app.get(OcppCustomerStopService).requestStop(unit.user, sessionId,
      `cert-stop-${fixture}`);
    const call = await answer(unit, commandId, 'Rejected');
    assert.equal(call[2], 'RemoteStopTransaction');
    await app.get(ChargingReconciliationService).reconcileRejected();
    assert.equal(await scalar('SELECT status FROM charger_commands WHERE id=$1', commandId), 'REJECTED');
    assert.equal(await sessionStatus(sessionId), 'CHARGING');
    unit.ws.close();
  }
  passed('TC_026, TC_028 rejected remote commands');

  { // TC_037_3
    const unit = await charger('1.6J');
    await status(unit, 'Preparing');
    const refused = await start16(unit, 'unknown-offline-tag');
    assert.equal(refused.idTagInfo.status, 'Invalid');
    await status(unit, 'Charging');
    await stop16(unit, refused.transactionId, 'DeAuthorized');
    await status(unit, 'Finishing');
    await status(unit, 'Available');
    assert.equal(await scalar(`SELECT count(*)::int FROM charging_sessions
      WHERE charging_device_id=$1`, unit.id), 0);
    unit.ws.close();
  }
  passed('TC_037_3 offline invalid idTag');

  { // TC_C_07
    const unit = await charger('2.0.1');
    const { sessionId, idTag } = await remoteStart(unit);
    assert.equal(await authorize(unit, idTag), 'Accepted');
    await owner.query(`UPDATE charging_tokens SET valid_until=now()-interval '1 minute'
      WHERE id=(SELECT charging_token_id FROM charging_sessions WHERE id=$1)`, [sessionId]);
    await pause();
    assert.equal(await authorize(unit, idTag), 'Invalid');
    unit.ws.close();
  }
  passed('TC_C_07 expired token');

  { // TC_F_04
    const { unit, transactionId } = await started201();
    await event201(unit, transactionId, 1, 'Updated', 'EVConnectTimeout');
    unit.ws.close();
  }
  { // TC_E_39
    const { unit, sessionId, transactionId } = await started201();
    await event201(unit, transactionId, 1, 'Ended', 'EVConnectTimeout', {},
      { stoppedReason: 'Timeout' });
    assert.equal(await sessionStatus(sessionId), 'COMPLETED');
    unit.ws.close();
  }
  passed('TC_F_04, TC_E_39 connection timeout events');

  for (const context of ['Sample.Clock', 'Sample.Periodic']) { // TC_J_03, TC_J_10
    const { unit, sessionId, transactionId } = await started201();
    await pause();
    const interim = { timestamp: now(), sampledValue: [{ value: 400, context }] };
    await pause();
    const closing = { timestamp: now(),
      sampledValue: [{ value: 1000, context: 'Transaction.End' }] };
    await event201(unit, transactionId, 1, 'Ended', 'EVDeparted',
      { meterValue: [interim, closing] }, { stoppedReason: 'EVDisconnected' });
    assert.equal(await sessionStatus(sessionId), 'COMPLETED');
    assert.equal(Number(await scalar('SELECT energy_kwh FROM charging_sessions WHERE id=$1',
      sessionId)), 1);
    unit.ws.close();
  }
  passed('TC_J_03, TC_J_10 meter values at transaction end');

  // Reservations: TC_046, TC_047, TC_048_1 and TC_048_2.
  await owner.query(`INSERT INTO organization_settings(
    id,organization_id,public_station_listing,reservation_enabled) VALUES($1,$2,true,true)
    ON CONFLICT (organization_id) DO UPDATE SET reservation_enabled=true`,
  [randomUUID(), organization]);
  await owner.query(`INSERT INTO reservation_policies(id,organization_id,station_id,enabled,
    max_duration_minutes,max_advance_days,grace_period_minutes,cancellation_cutoff_minutes,
    no_show_behavior,reservation_fee,currency,status,slot_minutes,late_cancellation_fee,no_show_fee)
    VALUES($1,$2,$3,true,30,30,10,0,'CREDIT',0,'INR','ACTIVE',5,0,0)`,
  [randomUUID(), organization, station]);
  async function reserve(result: string, beforeDispatch?: (unit: Unit) => Promise<void>) {
    const unit = await charger('1.6J');
    const startsAt = new Date(Math.ceil((Date.now() + 20_000) / 300_000) * 300_000);
    const booking = await app.get(ReservationsService).create(unit.user, { evseId: unit.evse,
      startsAt: startsAt.toISOString(), endsAt: new Date(startsAt.getTime() + 300_000).toISOString(),
      idempotencyKey: `cert-reserve-${++serial}-${fixture}` });
    await beforeDispatch?.(unit);
    const commandId = String(await scalar(`SELECT id FROM charger_commands
      WHERE idempotency_key=$1`, `RESERVE:${booking.id}`));
    const call = await answer(unit, commandId, result);
    assert.equal(call[2], 'ReserveNow');
    return { unit, id: booking.id, commandId, call };
  }
  const bookingStatus = (id: string) => scalar('SELECT status FROM reservations WHERE id=$1', id);
  { // TC_046
    const { unit, id, call } = await reserve('Accepted');
    await status(unit, 'Reserved');
    await owner.query("UPDATE reservations SET starts_at=now()-interval '10 seconds' WHERE id=$1", [id]);
    const { sessionId, idTag } = await remoteStart(unit);
    assert.equal(idTag, call[3].idTag);
    const { idTagInfo } = await start16(unit, idTag, { reservationId: call[3].reservationId });
    assert.equal(idTagInfo.status, 'Accepted');
    assert.equal(await sessionStatus(sessionId), 'CHARGING');
    assert.equal(await bookingStatus(id), 'ACTIVE');
    unit.ws.close();
  }
  { // TC_047, PARTIAL: no wait for the expiry date, so expiry behaviour is not exercised and
    // the ReserveNow connectorId, idTag and expiryDate are not checked. Status handling only.
    const { unit, id } = await reserve('Accepted');
    assert.equal(await bookingStatus(id), 'CONFIRMED');
    await status(unit, 'Reserved');
    await status(unit, 'Available');
    assert.equal(await scalar('SELECT current_status FROM connectors WHERE id=$1', unit.connector),
      'AVAILABLE');
    unit.ws.close();
  }
  for (const result of ['Faulted', 'Occupied']) { // TC_048_1, TC_048_2
    const { unit, id, commandId } = await reserve(result,
      result === 'Occupied' ? unit => status(unit, 'Preparing') : undefined);
    assert.equal(await scalar('SELECT status FROM charger_commands WHERE id=$1', commandId), 'REJECTED');
    assert.equal(await bookingStatus(id), 'EXPIRED');
    unit.ws.close();
  }
  passed('TC_046, TC_047 (partial: no expiry), TC_048_1, TC_048_2 reservations');
}
