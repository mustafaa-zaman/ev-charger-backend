import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainToInstance, type ClassConstructor } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CONNECTOR_STANDARDS, connectorStandard, sameConnectorStandard,
  storedConnectorStandards } from '../src/common/connector-standard.js';
import { AdminConnectorCreateDto,
  AdminConnectorUpdateDto } from '../src/modules/admin/admin-config.dto.js';
import { StationListQueryDto } from '../src/modules/stations/stations.dto.js';
import { CreateVehicleDto, UpdateVehicleDto } from '../src/modules/vehicles/vehicles.dto.js';
import { vehicleConnectorMatches } from '../src/modules/vehicles/vehicle-compatibility.js';

const aliases = [['TYPE1', 'IEC_62196_T1'], ['Type 1', 'IEC_62196_T1'], ['TYPE2', 'IEC_62196_T2'],
  ['Type 2', 'IEC_62196_T2'], ['type2', 'IEC_62196_T2'], ['CCS2', 'IEC_62196_T2_COMBO'],
  [' ccs2 ', 'IEC_62196_T2_COMBO'], ['CHAdeMO', 'CHADEMO'], ['NACS', 'SAE_J3400'],
  ['iec_60309_2_SINGLE_16', 'IEC_60309_2_single_16'], ['bharat ac-001', 'Bharat AC-001'],
  ['Bharat DC-001', 'Bharat DC-001']] as const;
const unsupported = ['', ' ', 'CCS', 'TYPE', 'TYPE4', 'IEC_62196', 'Bharat', 'constructor', 2, null, ['CCS2']];

test('all 42 OCPI 2.3.0 identifiers are accepted unchanged', () => {
  assert.equal(CONNECTOR_STANDARDS.length, 42);
  assert.equal(new Set(CONNECTOR_STANDARDS).size, 42);
  for (const standard of CONNECTOR_STANDARDS) assert.equal(connectorStandard(standard), standard);
});

test('legacy spellings, casing and whitespace resolve to one identifier', () => {
  for (const [spelling, standard] of aliases) assert.equal(connectorStandard(spelling), standard);
});

test('every connector input shares the same validation and normalization', () => {
  const inputs: Array<[string, (value: unknown) => { errors: number; result: unknown }]> = [
    ['connector create', value => check(AdminConnectorCreateDto, { standard: value,
      evseId: '7d9f0ab3-6a2c-4f0e-9c8a-0d2f7c1f0c11', connectorNumber: 1, powerType: 'DC' },
    dto => dto.standard)],
    ['connector update', value => check(AdminConnectorUpdateDto, { standard: value },
      dto => dto.standard)],
    ['vehicle create', value => check(CreateVehicleDto, { brand: 'A', model: 'B',
      connectors: [{ connectorStandard: value, chargingType: 'AC' }] },
    dto => dto.connectors?.[0]?.connectorStandard)],
    ['vehicle update', value => check(UpdateVehicleDto,
      { connectors: [{ connectorStandard: value, chargingType: 'AC' }] },
      dto => dto.connectors?.[0]?.connectorStandard)],
    ['station filter', value => check(StationListQueryDto, { connectorStandard: value },
      dto => dto.connectorStandard)],
  ];
  function check<T extends object>(type: ClassConstructor<T>, body: object, read: (dto: T) => unknown) {
    const dto = plainToInstance(type, body);
    return { errors: validateSync(dto).length, result: read(dto) };
  }
  for (const [name, input] of inputs) {
    for (const [spelling, standard] of aliases)
      assert.deepEqual(input(spelling), { errors: 0, result: standard }, `${name}: ${spelling}`);
    for (const value of unsupported) {
      // An omitted or null query filter has always meant "no filter".
      if (name === 'station filter' && value === null) continue;
      assert.equal(input(value).errors, 1, `${name}: ${String(value)}`);
    }
  }
});

test('vehicle compatibility ignores spelling but never joins different standards or AC with DC', () => {
  const matches = (vehicle: string, charging_type: string, port: string, power_type: string) =>
    vehicleConnectorMatches([{ connector_standard: vehicle, charging_type }],
      { connector_standard: port, power_type });
  assert.equal(matches('Type 2', 'AC', 'IEC_62196_T2', 'AC_3_PHASE'), true);
  assert.equal(matches('IEC_62196_T2', 'AC', 'type2', 'AC_1_PHASE'), true);
  assert.equal(matches('CCS2', 'DC', 'IEC_62196_T2_COMBO', 'DC'), true);
  assert.equal(matches('Type 2', 'DC', 'IEC_62196_T2', 'AC_3_PHASE'), false);
  assert.equal(matches('Type 2', 'AC', 'IEC_62196_T2', 'DC'), false);
  assert.equal(matches('Type 2', 'AC', 'IEC_62196_T1', 'AC_1_PHASE'), false);
  assert.equal(sameConnectorStandard('IEC_62196_T2', 'CCS2'), false);
  assert.equal(sameConnectorStandard('TESLA_S', 'NACS'), false);
  assert.equal(sameConnectorStandard('Bharat DC-001', 'GBT_DC'), false);
  // A historical value outside the list keeps matching exactly itself.
  assert.equal(sameConnectorStandard('Custom plug', 'Custom plug'), true);
  assert.equal(sameConnectorStandard('Custom plug', 'custom plug'), false);
});

test('station filters look for every known stored spelling', () => {
  const stored = storedConnectorStandards('IEC_62196_T2');
  for (const spelling of ['IEC_62196_T2', 'TYPE2', 'type2', 'Type 2']) assert.ok(stored.includes(spelling));
  assert.equal(stored.includes('CCS2'), false);
  assert.deepEqual(storedConnectorStandards('CCS2'), storedConnectorStandards('IEC_62196_T2_COMBO'));
});
