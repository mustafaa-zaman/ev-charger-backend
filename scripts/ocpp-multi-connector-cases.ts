/** OCPP 1.6J charger with independent outputs, run by verify-ocpp-websocket.ts after the
 * certification cases, which create the station reservation policy used here.
 * 1.6J has no evseId on the wire: each independent output is one internal EVSE and the
 * charger only ever sees connectorId (1.6 edition 2, sections 2.2 and 3.8). */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type pg from 'pg';
import WebSocket from 'ws';

type Payload = Record<string, unknown>;

export async function runMultiConnectorCases(harness: {
  app: NestFastifyApplication; owner: pg.Client; url: string; fixture: string;
  station: string; adminId: string;
  opened: (ws: WebSocket) => Promise<WebSocket>;
  exchange: (ws: WebSocket, frame: unknown) => Promise<unknown[]>;
}): Promise<void> {
  const { app, owner, url, fixture, station, adminId, opened, exchange } = harness;
  const { AdminConfigurationService } = await import('../dist/modules/admin/admin-configuration.service.js');
  const { ChargingInvoiceAccrualService } =
    await import('../dist/modules/charging/charging-invoice-accrual.service.js');
  const { ChargingService } = await import('../dist/modules/charging/charging.service.js');
  const { OcppCommandOutbox } = await import('../dist/modules/ocpp/ocpp-command-outbox.service.js');
  const { OcppCustomerStartService } = await import('../dist/modules/ocpp/ocpp-customer-start.service.js');
  const { OcppCustomerStopService } = await import('../dist/modules/ocpp/ocpp-customer-stop.service.js');
  const { ReservationsService } = await import('../dist/modules/reservations/reservations.service.js');
  const config = app.get(AdminConfigurationService);
  process.env.OCPP_COMMAND_WORKER_ENABLED = 'true';

  let serial = 0;
  const key = () => `multi-${++serial}-${fixture}`;
  const now = () => new Date().toISOString();
  const pause = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (done: () => Promise<boolean>, message: string) => {
    for (let attempt = 0; !await done(); attempt++) {
      assert.ok(attempt < 200, message);
      await pause(25);
    }
  };

  /** Provisions through the management service: `layout[i]` lists the connectors of EVSE i+1. */
  async function charger(layout: number[][]) {
    const identity = key();
    const registered = await config.provisionCharger(adminId,
      { stationId: station, identity, protocolVersion: '1.6J' });
    const ports = new Map<number, { evseId: string; connectorId: string; qr: string }>();
    const evses: string[] = [];
    for (const [index, connectors] of layout.entries()) {
      const evse = await config.addEvse(adminId, registered.id,
        { evseUid: `${identity}-${index + 1}`, numericId: index + 1 });
      evses.push(evse.id);
      for (const connectorNumber of connectors) {
        const connector = await config.addConnector(adminId, registered.id, { evseId: evse.id,
          connectorNumber, standard: 'IEC_62196_T2', powerType: 'AC_3_PHASE' });
        const qr = await config.issueQr(adminId,
          { stationId: station, evseId: evse.id, connectorId: connector.id });
        ports.set(connectorNumber, { evseId: evse.id, connectorId: connector.id, qr: qr.code });
      }
    }
    await config.commissionCharger(adminId, registered.id);
    for (const capabilityKey of ['remoteStart', 'remoteStop', 'reserveNow', 'cancelReservation'])
      await config.capability(adminId, registered.id, { capabilityKey, isSupported: true });

    const calls: Array<{ action: string; payload: Payload }> = [];
    let ws: WebSocket;
    const send = async (action: string, payload: Payload) => {
      await pause();
      const reply = await exchange(ws, [2, key(), action, payload]);
      assert.equal(reply[0], 3, `${action}: ${JSON.stringify(reply)}`);
      return reply[2] as Payload;
    };
    const status = (connectorId: number, state: string) => send('StatusNotification',
      { connectorId, status: state, errorCode: state === 'Faulted' ? 'GroundFailure' : 'NoError',
        timestamp: now() });
    const connect = async () => {
      const authorization = 'Basic ' +
        Buffer.from(`${identity}:${registered.password}`).toString('base64');
      ws = await opened(new WebSocket(`${url}/ocpp/${identity}`, 'ocpp1.6',
        { headers: { authorization } }));
      ws.on('message', (raw: WebSocket.RawData) => {
        const [type, id, action, payload] =
          JSON.parse(raw.toString()) as [number, string, string, Payload];
        if (type !== 2 || action === 'GetConfiguration') return;
        calls.push({ action, payload });
        ws.send(JSON.stringify([3, id, { status: 'Accepted' }]));
      });
      await until(async () => (await owner.query(
        'SELECT connection_status FROM charging_devices WHERE id=$1',
        [registered.id])).rows[0].connection_status === 'CONNECTED', 'Connection was not recorded');
      // As in the certification cases: the Docker database clock can step backwards.
      await owner.query(`UPDATE charging_devices
        SET last_connected_at=last_connected_at-interval '1 minute' WHERE id=$1`, [registered.id]);
      await send('BootNotification', { chargePointVendor: 'Fixture', chargePointModel: 'Multi' });
      await status(0, 'Available');
    };
    const disconnect = async () => {
      const lost = once(ws, 'close');
      ws.terminate();
      await lost;
    };
    /** Sends one queued command over the socket and returns the CALL the charger received. */
    const deliver = async (commandId: string) => {
      const before = calls.length;
      await until(async () => {
        await app.get(OcppCommandOutbox).dispatch(commandId);
        return (await owner.query('SELECT status FROM charger_commands WHERE id=$1',
          [commandId])).rows[0].status === 'ACKNOWLEDGED';
      }, 'Command was not acknowledged');
      assert.equal(calls.length, before + 1);
      return calls.at(-1)!;
    };
    const port = (connectorNumber: number) => ports.get(connectorNumber)!;
    const request = (user: string, connectorNumber: number) =>
      app.get(OcppCustomerStartService).requestStart(user,
        { connectorId: port(connectorNumber).connectorId, idempotencyKey: key() });
    const start = async (connectorId: number, idTag: unknown, meterStart: number) =>
      await send('StartTransaction', { connectorId, idTag, meterStart, timestamp: now() }) as
        { transactionId: number; idTagInfo: { status: string } };
    const states = async () => (await owner.query(`SELECT c.connector_number AS port,
      c.current_status AS connector,e.status AS evse FROM connectors c JOIN evses e ON e.id=c.evse_id
      WHERE c.charging_device_id=$1 ORDER BY c.connector_number`, [registered.id])).rows;
    const canStart = async (user: string) => Promise.all([...ports.values()].map(async item =>
      (await app.get(ChargingService).resolveQr(user, item.qr)).canStart));
    await connect();
    for (const connectorNumber of ports.keys()) await status(connectorNumber, 'Available');
    return { id: registered.id, evses, port, send, status, connect, disconnect, deliver, request,
      start, states, canStart };
  }
  const customer = async () => {
    const user = randomUUID();
    await owner.query("INSERT INTO users(id,first_name,email,status) VALUES($1,'Multi',$2,'ACTIVE')",
      [user, `${key()}@example.test`]);
    return user;
  };
  const sessionStatuses = async (sessions: string[]) => {
    const rows = (await owner.query<{ id: string; status: string }>(
      'SELECT id,status FROM charging_sessions WHERE id=ANY($1::uuid[])', [sessions])).rows;
    return sessions.map(id => rows.find(row => row.id === id)?.status);
  };
  const row = (port: number, state: string) => ({ port, connector: state, evse: state });
  const users = [await customer(), await customer(), await customer()];
  const [first, second, third] = users as [string, string, string];

  { // Three independent outputs charge, stop and bill separately.
    const unit = await charger([[1], [2], [3]]);
    await assert.rejects(config.addEvse(adminId, unit.id, { evseUid: key(), numericId: 3 }),
      { code: 'EVSE_MAPPING_CONFLICT' });
    await assert.rejects(config.addConnector(adminId, unit.id, { evseId: unit.evses[1]!,
      connectorNumber: 1, standard: 'IEC_62196_T2', powerType: 'AC_3_PHASE' }),
    { code: 'CONNECTOR_MAPPING_CONFLICT' });
    assert.deepEqual(await unit.states(),
      [row(1, 'AVAILABLE'), row(2, 'AVAILABLE'), row(3, 'AVAILABLE')]);
    for (const connectorNumber of [1, 2, 3]) {
      const resolved = await app.get(ChargingService)
        .resolveQr(first, unit.port(connectorNumber).qr);
      assert.deepEqual([resolved.evseId, resolved.connectorId, resolved.canStart],
        [unit.port(connectorNumber).evseId, unit.port(connectorNumber).connectorId, true]);
    }
    console.log('PASS 1.6J three independent EVSEs provisioned, Available and resolved by QR');

    const requested = await Promise.all(users.map((user, index) => unit.request(user, index + 1)));
    const sessions = requested.map(item => item.sessionId);
    const tags: unknown[] = [], transactions: number[] = [];
    for (const [index, item] of requested.entries()) {
      const call = await unit.deliver(item.commandId);
      assert.equal(call.action, 'RemoteStartTransaction');
      assert.deepEqual(Object.keys(call.payload).sort(), ['connectorId', 'idTag']);
      assert.equal(call.payload.connectorId, index + 1);
      tags.push(call.payload.idTag);
    }
    // One customer's token never starts another connector.
    assert.equal((await unit.start(2, tags[0], 0)).idTagInfo.status, 'Invalid');
    assert.deepEqual(await sessionStatuses(sessions), sessions.map(() => 'START_REQUESTED'));
    for (const [index, idTag] of tags.entries()) {
      await unit.status(index + 1, 'Preparing');
      const reply = await unit.start(index + 1, idTag, (index + 1) * 10_000);
      assert.equal(reply.idTagInfo.status, 'Accepted');
      transactions.push(reply.transactionId);
      await unit.status(index + 1, 'Charging');
    }
    assert.equal(new Set(tags).size, 3);
    assert.equal(new Set(transactions).size, 3);
    assert.deepEqual(await sessionStatuses(sessions), ['CHARGING', 'CHARGING', 'CHARGING']);
    assert.deepEqual(await unit.states(), [row(1, 'CHARGING'), row(2, 'CHARGING'), row(3, 'CHARGING')]);
    const meter = (index: number, value: number) => unit.send('MeterValues', {
      connectorId: index + 1, transactionId: transactions[index]!,
      meterValue: [{ timestamp: now(), sampledValue: [{ value: String(value), unit: 'Wh' }] }] });
    const readings = async () => Promise.all(sessions.map(async id => (await owner.query(
      `SELECT array_agg(value::float ORDER BY value) AS values FROM meter_values
       WHERE charging_session_id=$1`, [id])).rows[0].values));
    for (const index of [0, 1, 2]) await meter(index, (index + 1) * 10_000 + 500);
    // A reading that names another connector's transaction is answered but never stored for it.
    await unit.send('MeterValues', { connectorId: 2, transactionId: transactions[0]!,
      meterValue: [{ timestamp: now(), sampledValue: [{ value: '99000', unit: 'Wh' }] }] });
    assert.deepEqual(await readings(), [[10_000, 10_500], [20_000, 20_500], [30_000, 30_500]]);
    await assert.rejects(unit.request(second, 1), { code: 'EVSE_BUSY' });
    console.log('PASS 1.6J three customers charge at once with separate tokens, transactions and meters');

    const stop = async (index: number) => {
      const { commandId } = await app.get(OcppCustomerStopService)
        .requestStop(users[index]!, sessions[index]!, key());
      const call = await unit.deliver(commandId);
      assert.deepEqual(call, { action: 'RemoteStopTransaction',
        payload: { transactionId: transactions[index] } });
      await unit.send('StopTransaction', { transactionId: transactions[index]!, reason: 'Remote',
        meterStop: (index + 1) * 11_000, timestamp: now() });
      await unit.status(index + 1, 'Finishing');
      await unit.status(index + 1, 'Available');
    };
    await stop(1);
    assert.deepEqual(await sessionStatuses(sessions), ['CHARGING', 'COMPLETED', 'CHARGING']);
    assert.deepEqual(await unit.states(), [row(1, 'CHARGING'), row(2, 'AVAILABLE'), row(3, 'CHARGING')]);
    assert.deepEqual(await unit.canStart(second), [false, true, false]);
    console.log('PASS 1.6J stopping connector 2 leaves connectors 1 and 3 charging');

    await unit.disconnect();
    await unit.connect();
    await unit.status(1, 'Charging');
    await unit.status(2, 'Available');
    await unit.status(3, 'Charging');
    assert.deepEqual(await sessionStatuses(sessions), ['CHARGING', 'COMPLETED', 'CHARGING']);
    await unit.status(0, 'Faulted');
    assert.deepEqual(await unit.canStart(second), [false, false, false]);
    assert.deepEqual(await sessionStatuses(sessions), ['CHARGING', 'COMPLETED', 'CHARGING']);
    await unit.status(0, 'Available');
    assert.deepEqual(await unit.canStart(second), [false, true, false]);
    await meter(0, 10_800);
    await meter(2, 31_000);
    await stop(0);
    await stop(2);
    assert.deepEqual(await sessionStatuses(sessions), ['COMPLETED', 'COMPLETED', 'COMPLETED']);
    assert.deepEqual(await unit.states(),
      [row(1, 'AVAILABLE'), row(2, 'AVAILABLE'), row(3, 'AVAILABLE')]);
    await unit.status(1, 'Faulted');
    assert.deepEqual(await unit.canStart(second), [false, true, true]);
    await unit.status(1, 'Available');
    assert.deepEqual(await unit.canStart(second), [true, true, true]);
    console.log('PASS 1.6J reconnect keeps both sessions; connector 0 faults block every port, one port fault only itself');

    for (const session of sessions)
      await app.get(ChargingInvoiceAccrualService, { strict: false }).accrue(session);
    assert.deepEqual((await owner.query(`SELECT i.user_id,s.connector_id,s.energy_kwh::float AS kwh,
      i.status,i.grand_total::float AS total FROM invoices i
      JOIN charging_sessions s ON s.id=i.charging_session_id
      WHERE s.id=ANY($1::uuid[]) ORDER BY s.energy_kwh`, [sessions])).rows,
    users.map((user, index) => ({ user_id: user, connector_id: unit.port(index + 1).connectorId,
      kwh: index + 1, status: 'ISSUED', total: (index + 1) * 10 })));
    console.log('PASS 1.6J three sessions issue three separate correct invoices');

    // Bookings and starts conflict per EVSE, not per charger.
    const startsAt = new Date(Math.ceil((Date.now() + 20_000) / 300_000) * 300_000);
    const book = (user: string, connectorNumber: number) => app.get(ReservationsService).create(user, {
      evseId: unit.port(connectorNumber).evseId, startsAt: startsAt.toISOString(),
      endsAt: new Date(startsAt.getTime() + 300_000).toISOString(), idempotencyKey: key() });
    const bookings: string[] = [];
    const bookingStatuses = async () => Promise.all(bookings.map(async id => (await owner.query(
      'SELECT status FROM reservations WHERE id=$1', [id])).rows[0].status));
    for (const [user, connectorNumber] of [[first, 1], [second, 2]] as const) {
      const booking = await book(user, connectorNumber);
      bookings.push(booking.id);
      const commandId = (await owner.query('SELECT id FROM charger_commands WHERE idempotency_key=$1',
        [`RESERVE:${booking.id}`])).rows[0].id as string;
      const call = await unit.deliver(commandId);
      assert.equal(call.action, 'ReserveNow');
      assert.equal(call.payload.connectorId, connectorNumber);
      assert.equal('evseId' in call.payload, false);
      assert.equal((await bookingStatuses()).at(-1), 'CONFIRMED');
      await unit.status(connectorNumber, 'Reserved');
      await assert.rejects(book(third, connectorNumber), { code: 'RESERVATION_SLOT_UNAVAILABLE' });
      await assert.rejects(unit.request(third, connectorNumber), { code: 'UPCOMING_RESERVATION' });
    }
    const cancelled = await app.get(ReservationsService).cancel(first, bookings[0]!) as
      { commandId: string };
    assert.equal((await unit.deliver(cancelled.commandId)).action, 'CancelReservation');
    await unit.status(1, 'Available');
    assert.deepEqual(await bookingStatuses(), ['CANCELLED', 'CONFIRMED']);
    assert.deepEqual(await unit.canStart(third), [true, false, true]);
    const raced = await Promise.allSettled([unit.request(third, 3), unit.request(first, 3)]);
    assert.equal(raced.filter(item => item.status === 'fulfilled').length, 1);
    for (const item of raced) if (item.status === 'rejected')
      assert.equal((item.reason as { code?: string }).code, 'EVSE_BUSY');
    await unit.disconnect();
    console.log('PASS 1.6J overlapping bookings allowed on different EVSEs, refused on the same EVSE, cancelled separately');
  }

  { // Connectors 1 and 2 share one output; connector 3 has its own.
    const unit = await charger([[1, 2], [3]]);
    const shared = await unit.request(first, 1);
    const call = await unit.deliver(shared.commandId);
    assert.equal(call.payload.connectorId, 1);
    await assert.rejects(unit.request(second, 2), { code: 'EVSE_BUSY' });
    await unit.status(1, 'Preparing');
    assert.equal((await unit.start(1, call.payload.idTag, 0)).idTagInfo.status, 'Accepted');
    await assert.rejects(unit.request(second, 2), { code: 'EVSE_BUSY' });
    assert.deepEqual(await unit.canStart(second), [false, false, true]);
    const separate = await unit.request(second, 3);
    const other = await unit.deliver(separate.commandId);
    assert.equal(other.payload.connectorId, 3);
    await unit.status(3, 'Preparing');
    assert.equal((await unit.start(3, other.payload.idTag, 0)).idTagInfo.status, 'Accepted');
    assert.deepEqual(await sessionStatuses([shared.sessionId, separate.sessionId]),
      ['CHARGING', 'CHARGING']);
    await unit.disconnect();
    console.log('PASS 1.6J connectors sharing one EVSE stay mutually exclusive beside an independent output');
  }
}
