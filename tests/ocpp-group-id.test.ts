import assert from 'node:assert/strict';
import test from 'node:test';
import { OcppSchemaValidator } from '../src/modules/ocpp/schema-validator.js';
import { accountGroupId, masterPassTokenValid, parseMasterPass } from '../src/modules/ocpp/ocpp-group-id.js';

const org = '00000000-0000-4000-8000-0000000000a1';
const user = '00000000-0000-4000-8000-0000000000b1';

test('account group ids are opaque, stable, schema-valid and bound to tenant and account', () => {
  const id = accountGroupId(org, user);
  assert.equal(id, accountGroupId(org, user));
  assert.match(id, /^G[a-f0-9]{35}$/);
  assert.equal(id.includes(user), false);
  assert.notEqual(id, accountGroupId('00000000-0000-4000-8000-0000000000a2', user));
  assert.notEqual(id, accountGroupId(org, '00000000-0000-4000-8000-0000000000b2'));
  const schemas = new OcppSchemaValidator();
  const info = { idTokenInfo: { status: 'Accepted', groupIdToken: { idToken: id, type: 'Central' } } };
  schemas.validate('2.0.1', 'Authorize', 'Response', info);
  schemas.validate('2.0.1', 'TransactionEvent', 'Response', info);
});

test('Master Pass configuration is strict, hashed and expiring', () => {
  const hash = 'a'.repeat(64), future = new Date(Date.now() + 60_000).toISOString();
  const config = parseMasterPass({ groupIdToken: 'MASTER-1', tokens: [{ hash, validUntil: future }] });
  assert.ok(config);
  assert.equal(masterPassTokenValid(config, hash, new Date()), true);
  assert.equal(masterPassTokenValid(config, 'b'.repeat(64), new Date()), false);
  assert.equal(masterPassTokenValid(config, hash, new Date(Date.now() + 120_000)), false);
  for (const bad of [null, {}, { groupIdToken: 'x'.repeat(37), tokens: [] },
    { groupIdToken: 'MASTER-1', tokens: [{ hash: 'plain-token', validUntil: future }] },
    { groupIdToken: 'MASTER-1', tokens: [{ hash }] },
    { groupIdToken: 'MASTER-1', tokens: [], extra: true },
    { groupIdToken: 'MASTER-1', tokens: Array.from({ length: 21 }, () => ({ hash, validUntil: future })) }])
    assert.equal(parseMasterPass(bad), null);
});
