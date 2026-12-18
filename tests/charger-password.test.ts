import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateChargerPassword, hashChargerPassword,
  isChargerPasswordHash, verifyChargerPassword } from '../src/modules/ocpp/charger-password.js';

test('new 1.6J passwords are 20-byte keys and existing longer credentials still verify', async()=>{
  const password=generateChargerPassword('1.6J');
  assert.match(password,/^[A-Za-z0-9_-]{20}$/);
  const onTheCharger=Buffer.from(password).toString('hex');
  assert.equal(onTheCharger.length,40);
  assert.equal(await verifyChargerPassword(Buffer.from(onTheCharger,'hex'),await hashChargerPassword(password)),true);
  // A credential issued before this change (43 characters) is untouched and keeps working.
  const existing='A'.repeat(43);
  assert.equal(await verifyChargerPassword(Buffer.from(existing),await hashChargerPassword(existing)),true);
});

test('charger passwords are unique, salted, and never stored as plaintext', async()=>{
  const first=generateChargerPassword('2.0.1'),second=generateChargerPassword('2.0.1');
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
