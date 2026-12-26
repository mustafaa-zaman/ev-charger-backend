import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { AdminChargerCredentialDto, AdminStationClosureDto,
  AdminTariffAssignmentDto, AdminTariffAssignmentUpdateDto } from '../src/modules/admin/admin-config.dto.js';
import { AdminPendingStartResolutionDto, AdminReservationPolicyDto } from '../src/modules/admin/admin.dto.js';
import { OrganizationReportQueryDto } from '../src/modules/organizations/organizations.dto.js';
import { isAbsoluteDateTime } from '../src/common/absolute-datetime.js';
import { CreateReservationDto } from '../src/modules/reservations/reservations.dto.js';

test('reservation policy requires at least one advance day', () => {
  const policy={enabled:true,feeMode:'FREE',reservationFee:'0',currency:'INR',
    slotMinutes:30,maxDurationMinutes:60,maxAdvanceDays:1,
    cancellationCutoffMinutes:0,gracePeriodMinutes:5,noShowBehavior:'EXPIRE',
    lateCancellationFee:'0',noShowFee:'0'};
  assert.equal(validateSync(plainToInstance(AdminReservationPolicyDto,policy)).length,0);
  assert.ok(validateSync(plainToInstance(AdminReservationPolicyDto,
    {...policy,maxAdvanceDays:0})).some(error=>error.property==='maxAdvanceDays'));
  assert.equal(validateSync(plainToInstance(AdminReservationPolicyDto,
    {...policy,maxAdvanceDays:30})).length,0);
});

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

test('all management absolute instants share strict UTC-offset validation', () => {
  const stationId = '11111111-1111-4111-8111-111111111111';
  const cases = [
    [AdminChargerCredentialDto, 'validUntil', {}],
    [AdminTariffAssignmentDto, 'validFrom', { stationId, tariffId: stationId }],
    [AdminTariffAssignmentDto, 'validTo', { stationId, tariffId: stationId }],
    [AdminTariffAssignmentUpdateDto, 'validFrom', {}],
    [AdminTariffAssignmentUpdateDto, 'validTo', {}],
    [AdminPendingStartResolutionDto, 'observedAt', { evidenceReference: 'verified-proof' }],
    [OrganizationReportQueryDto, 'from', {}],
    [OrganizationReportQueryDto, 'to', {}],
  ] as const;
  const valid = ['2028-02-29T10:15:30Z', '2028-02-29T15:45:30+05:30',
    '2028-02-29T05:15:30-05:00'];
  const invalid = ['2028-02-29T10:15:30', '2028-02-30T10:15:30Z',
    '2028-02-29T24:15:30Z', '2028-02-29T10:15:30+24:00',
    '2028-02-29T10:15:30+05:60', '2028-02-29'];
  for (const [dto, field, base] of cases) {
    for (const value of valid) {
      const errors = validateSync(plainToInstance(dto, { ...base, [field]: value }));
      assert.equal(errors.length, 0, `${dto.name}.${field}: ${value}`);
    }
    for (const value of invalid) {
      const errors = validateSync(plainToInstance(dto, { ...base, [field]: value }));
      assert.ok(errors.some(error => error.property === field),
        `${dto.name}.${field}: ${value}`);
    }
  }
  assert.equal(new Date(valid[0]).toISOString(), new Date(valid[1]).toISOString());
  assert.equal(new Date(valid[0]).toISOString(), new Date(valid[2]).toISOString());
  assert.ok(valid.every(isAbsoluteDateTime));
  assert.ok(invalid.every(value => !isAbsoluteDateTime(value)));
  assert.equal(validateSync(plainToInstance(AdminTariffAssignmentUpdateDto,
    { validFrom: null, validTo: null })).length, 0);
  assert.equal(validateSync(plainToInstance(AdminChargerCredentialDto, {})).length, 0);
  assert.equal(validateSync(plainToInstance(OrganizationReportQueryDto, {})).length, 0);
});
