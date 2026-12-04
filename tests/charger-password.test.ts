import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateChargerPassword, hashChargerPassword,
  isChargerPasswordHash, verifyChargerPassword } from '../src/modules/ocpp/charger-password.js';

test('charger passwords are unique, salted, and never stored as plaintext', async()=>{
  const first=generateChargerPassword(),second=generateChargerPassword();
  assert.notEqual(first,second);
  assert.match(first,/^[A-Za-z0-9_-]{43}$/);
  const a=await hashChargerPassword(first),b=await hashChargerPassword(first);
  assert.notEqual(a,b);
  assert.equal(isChargerPasswordHash(a),true);
  assert.equal(a.includes(first),false);
  assert.equal(await verifyChargerPassword(first,a),true);
  assert.equal(await verifyChargerPassword(second,a),false);
  assert.equal(await verifyChargerPassword(first,'env:ANY_APPLICATION_SECRET'),false);
  assert.equal(await verifyChargerPassword(first,'scrypt:v1:broken'),false);
});
