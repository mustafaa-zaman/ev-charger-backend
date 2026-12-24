import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calendarDate, operatingTime } from '../src/modules/stations/station-hour-response.js';

test('local operating times and calendar dates retain their own wire formats', () => {
  assert.equal(operatingTime('09:30'), '09:30:00');
  assert.equal(operatingTime('09:30:15'), '09:30:15');
  assert.equal(operatingTime(null), null);
  assert.equal(calendarDate(new Date('2027-12-31T00:00:00.000Z')), '2027-12-31');
  assert.equal(calendarDate(null), null);
});
