import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { OcppLifecycleService } from '../src/modules/ocpp/ocpp-lifecycle.service.js';

const token = 'app-session-token';
const hash = createHash('sha256').update(token).digest('hex');
const session = { id: 's', user_id: 'u', organization_id: 'o', charging_device_id: 'd', status: 'CHARGING',
  charging_token: { token_uid_hash: hash, status: 'ACTIVE', valid_from: null, valid_until: null },
  authorization: { status: 'AUTHORIZED', authorized_at: new Date(Date.now() - 60_000),
    expires_at: new Date(Date.now() + 60_000) } };

function counted() {
  const queries: string[] = [];
  const model = (name: string, rows: unknown) => new Proxy({}, { get: (_t, op) => async () => {
    queries.push(`${name}.${String(op)}`); return rows; } });
  const tx = { chargingSession: model('session', [session]), chargingToken: model('token', null),
    chargerCapability: model('capability', null) };
  const prisma = { withPlatformTransaction: (work: (client: unknown) => unknown) => work(tx) };
  const service = new OcppLifecycleService(prisma as never, {} as never, {} as never);
  return { queries, service };
}
const identity = { id: 'd', organizationId: 'o', version: '2.0.1' as const, protocol: 'ocpp2.0.1' as const };

test('normal online Authorize costs the session lookup plus one group lookup', async () => {
  const { queries, service } = counted();
  assert.deepEqual(await service.authorizeInfo201(identity, { value: token, type: 'Central' }), { status: 'Accepted' });
  assert.deepEqual(queries, ['session.findMany', 'token.findFirst']);
});

test('normal transaction reauthorization costs the session lookup plus one group lookup', async () => {
  const { queries, service } = counted();
  assert.deepEqual(await service.authorizeTransactionInfo(identity, 'tx', { value: token, type: 'Central' },
    new Date()), { status: 'Accepted' });
  assert.deepEqual(queries, ['session.findMany', 'token.findFirst']);
});

test('a live reauthorization does not accept a token that has expired since the reported time', async () => {
  const { service } = counted();
  const valid_until = session.charging_token.valid_until;
  Object.assign(session.charging_token, { valid_until: new Date(Date.now() - 1_000) });
  try {
    assert.deepEqual(await service.authorizeTransactionInfo(identity, 'tx', { value: token, type: 'Central' },
      new Date(Date.now() - 30_000)), { status: 'Invalid' });
  } finally {
    Object.assign(session.charging_token, { valid_until });
  }
});
