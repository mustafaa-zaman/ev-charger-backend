import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { OcppLifecycleService } from '../src/modules/ocpp/ocpp-lifecycle.service.js';
import { OcppDeviceRepository } from '../src/modules/ocpp/ocpp-device.repository.js';
import { sanitizedOcppAudit } from '../src/modules/ocpp/ocpp-audit.js';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const identity16 = { id: 'd', organizationId: 'o', version: '1.6J' as const, protocol: 'ocpp1.6J' as const };

const original = { connectorId: 1, idTag: 'TAG-1', meterStart: 0, timestamp: new Date(Date.now() - 120_000).toISOString() };
const later = new Date(Date.now() - 60_000).toISOString();
const originalFingerprint = createHash('sha256').update(JSON.stringify(original)).digest('hex');

const runningSession = {
  id: 's', organization_id: 'o', station_id: 'st', charging_device_id: 'd', evse_id: 'e',
  connector_id: 'c', protocol_transaction_id: '42', status: 'CHARGING',
  connector: { connector_number: 1 }, charging_token: { token_uid_hash: sha('TAG-1') },
};

/** A lifecycle whose replay lookups see one accepted, running start stored with the given audit frame. */
function replayService(storedFrame: unknown, eventData: Record<string, unknown> = {
  eventKey: 'd:StartTransaction:m1', requestFingerprint: originalFingerprint, meterWh: '0',
}) {
  const tx = {
    chargingSessionEvent: { findMany: async () => [{ charging_session_id: 's', event_data: eventData }] },
    chargingSession: { findUnique: async () => runningSession },
    chargerEvent: { findFirst: async () => ({ payload: storedFrame }) },
  };
  const prisma = { withPlatformTransaction: (work: (client: unknown) => unknown) => work(tx) };
  return new OcppLifecycleService(prisma as never, {} as never, {} as never);
}

const storedOriginal = sanitizedOcppAudit(original, 'd');

test('a timestamp-only StartTransaction retransmit of a running transaction keeps its accepted answer', async () => {
  const service = replayService(storedOriginal);
  const retransmit = { ...original, timestamp: later };
  assert.deepEqual(await service.start16(identity16, 'm1', retransmit),
    { transactionId: 42, idTagInfo: { status: 'Accepted' } });
});

test('a retransmit that also adds a reservation is still refused as a different start', async () => {
  const service = replayService(storedOriginal);
  await assert.rejects(service.start16(identity16, 'm1',
    { ...original, timestamp: later, reservationId: 9 }),
  /Start replay does not match/);
});

test('a retransmit with a different idTag is refused even when only the timestamp is otherwise unchanged', async () => {
  const service = replayService(storedOriginal);
  await assert.rejects(service.start16(identity16, 'm1',
    { ...original, idTag: 'TAG-2', timestamp: later }),
  /Start replay does not match/);
});

test('a legacy replay without a stored frame cannot be matched on timestamp alone', async () => {
  const service = replayService(undefined, {
    eventKey: 'd:StartTransaction:m1', meterWh: '0', requestFingerprint: originalFingerprint,
  });
  await assert.rejects(service.start16(identity16, 'm1',
    { ...original, timestamp: later }),
  /Start replay does not match/);
});

function notificationRepository() {
  const rows: Array<{ payload: { fingerprint: string } }> = [];
  const lookups: unknown[] = [];
  const tx = {
    $queryRaw: async () => [],
    chargerEvent: {
      findFirst: async (args: { where: { payload: { equals: string } } }) => {
        lookups.push(args.where);
        return rows.find(row => row.payload.fingerprint === args.where.payload.equals) ? { id: 'x' } : null;
      },
      create: async (args: { data: { payload: { fingerprint: string } } }) => { rows.push({ payload: args.data.payload }); },
    },
  };
  const prisma = { withPlatformTransaction: (work: (client: unknown) => unknown) => work(tx) };
  return { repository: new OcppDeviceRepository(prisma as never), rows, lookups };
}

const identity201 = { id: 'd', organizationId: 'o', version: '2.0.1' as const, protocol: 'ocpp2.0.1' as const,
  connectionEpoch: undefined };

test('an identical unmanaged 2.0.1 notification under a reused message ID is stored once', async () => {
  const { repository, rows } = notificationRepository();
  const body = { requestId: 7, evseId: 1 };
  await repository.recordUnmanagedNotification(identity201 as never, 'm9', 'NotifyEVChargingNeeds', body);
  await repository.recordUnmanagedNotification(identity201 as never, 'm9', 'NotifyEVChargingNeeds', body);
  assert.equal(rows.length, 1);
});

test('a different unmanaged 2.0.1 body under a reused message ID is recorded, not treated as a replay', async () => {
  const { repository, rows, lookups } = notificationRepository();
  await repository.recordUnmanagedNotification(identity201 as never, 'm9', 'NotifyEVChargingNeeds',
    { requestId: 7, evseId: 1 });
  await repository.recordUnmanagedNotification(identity201 as never, 'm9', 'NotifyEVChargingNeeds',
    { requestId: 7, evseId: 2 });
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0]!.payload.fingerprint, rows[1]!.payload.fingerprint);
  assert.ok(lookups.every(where => JSON.stringify(where).includes('"fingerprint"')));
});
