import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { AdminStationClosureDto } from '../src/modules/admin/admin-config.dto.js';
import { CreateReservationDto } from '../src/modules/reservations/reservations.dto.js';

test('closure and reservation instants require an explicit timezone', () => {
  for (const dto of [AdminStationClosureDto, CreateReservationDto]) {
    const base = dto === AdminStationClosureDto ? {} :
      { idempotencyKey: 'reservation-key-123', evseId: '11111111-1111-4111-8111-111111111111' };
    for (const value of ['2027-01-01T10:00:00', '2027-01-01']) {
      assert.ok(validateSync(plainToInstance(dto, { ...base, startsAt: value,
        endsAt: '2027-01-01T11:00:00Z' })).some(e => e.property === 'startsAt'));
    }
    for (const value of ['2027-01-01T10:00:00Z', '2027-01-01T15:00:00+05:00']) {
      assert.equal(validateSync(plainToInstance(dto, { ...base, startsAt: value,
        endsAt: '2027-01-01T16:00:00+05:00' })).length, 0);
    }
  }
});
