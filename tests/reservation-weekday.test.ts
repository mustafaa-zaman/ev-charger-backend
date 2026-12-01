import assert from 'node:assert/strict';
import test from 'node:test';
import { slotClock } from '../src/modules/reservations/reservations.service.js';

test('station-local weekday follows the database ISO 1–7 contract',()=>{
  assert.equal(slotClock(new Date('2024-01-01T06:00:00Z'),'Asia/Kolkata').weekday,1);
  assert.equal(slotClock(new Date('2024-01-07T06:00:00Z'),'Asia/Kolkata').weekday,7);
  assert.equal(slotClock(new Date('2024-01-07T23:00:00Z'),'Asia/Kolkata').weekday,1);
});
