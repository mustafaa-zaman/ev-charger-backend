import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { ValidateBy } from 'class-validator';

/** OCPI 2.3.0 ConnectorType identifiers, exact casing, with a readable label. Listing a type
 * here is metadata only; it does not add support for another charging protocol. */
export const CONNECTOR_STANDARD_LABELS = {
  CHADEMO: 'CHAdeMO',
  CHAOJI: 'ChaoJi',
  DOMESTIC_A: 'Domestic A',
  DOMESTIC_B: 'Domestic B',
  DOMESTIC_C: 'Domestic C',
  DOMESTIC_D: 'Domestic D',
  DOMESTIC_E: 'Domestic E',
  DOMESTIC_F: 'Domestic F (Schuko)',
  DOMESTIC_G: 'Domestic G',
  DOMESTIC_H: 'Domestic H',
  DOMESTIC_I: 'Domestic I',
  DOMESTIC_J: 'Domestic J',
  DOMESTIC_K: 'Domestic K',
  DOMESTIC_L: 'Domestic L',
  DOMESTIC_M: 'Domestic M',
  DOMESTIC_N: 'Domestic N',
  DOMESTIC_O: 'Domestic O',
  GBT_AC: 'GB/T AC',
  GBT_DC: 'GB/T DC',
  IEC_60309_2_single_16: 'IEC 60309-2 single-phase 16 A',
  IEC_60309_2_three_16: 'IEC 60309-2 three-phase 16 A',
  IEC_60309_2_three_32: 'IEC 60309-2 three-phase 32 A',
  IEC_60309_2_three_64: 'IEC 60309-2 three-phase 64 A',
  IEC_62196_T1: 'Type 1 (SAE J1772)',
  IEC_62196_T1_COMBO: 'Combo Type 1 DC',
  IEC_62196_T2: 'Type 2 (Mennekes)',
  IEC_62196_T2_COMBO: 'CCS2 (Combo Type 2 DC)',
  IEC_62196_T3A: 'Type 3A',
  IEC_62196_T3C: 'Type 3C (Scame)',
  MCS: 'Megawatt Charging System (MCS)',
  NEMA_5_20: 'NEMA 5-20',
  NEMA_6_30: 'NEMA 6-30',
  NEMA_6_50: 'NEMA 6-50',
  NEMA_10_30: 'NEMA 10-30',
  NEMA_10_50: 'NEMA 10-50',
  NEMA_14_30: 'NEMA 14-30',
  NEMA_14_50: 'NEMA 14-50',
  PANTOGRAPH_BOTTOM_UP: 'Pantograph bottom-up',
  PANTOGRAPH_TOP_DOWN: 'Pantograph top-down',
  SAE_J3400: 'NACS (SAE J3400)',
  TESLA_R: 'Tesla Roadster',
  TESLA_S: 'Tesla Model S',
} as const;
export const CONNECTOR_STANDARDS = Object.keys(CONNECTOR_STANDARD_LABELS);

/** Spellings already used by the customer app, stored records or fixtures. */
const LEGACY_SPELLINGS: Record<string, readonly string[]> = {
  CHADEMO: ['CHAdeMO'],
  IEC_62196_T1: ['Type 1', 'Type1'],
  IEC_62196_T2: ['Type 2', 'Type2'],
  IEC_62196_T2_COMBO: ['CCS2'],
  SAE_J3400: ['NACS'],
  // Offered by the customer app but not OCPI connector types. Their plug is not verified,
  // so each is kept as it is and matches only itself.
  'Bharat AC-001': [],
  'Bharat DC-001': [],
};

const lookupKey = (value: string) => value.replace(/\s+/g, '').toUpperCase();
const BY_KEY = new Map([
  ...CONNECTOR_STANDARDS.map(standard => [lookupKey(standard), standard] as const),
  ...Object.entries(LEGACY_SPELLINGS).flatMap(([standard, spellings]) =>
    [standard, ...spellings].map(spelling => [lookupKey(spelling), standard] as const)),
]);

/** The one identifier for a known spelling, ignoring case and whitespace. */
export function connectorStandard(value: string): string | undefined {
  return BY_KEY.get(lookupKey(value));
}

/** Unknown historical values still match an identical value. */
export function sameConnectorStandard(first: string, second: string): boolean {
  return first === second ||
    (connectorStandard(first) ?? first) === (connectorStandard(second) ?? second);
}

/** Every known stored spelling, so SQL can filter without transforming each row. */
export function storedConnectorStandards(value: string): string[] {
  const standard = connectorStandard(value);
  if (!standard) return [value];
  return [...new Set([standard, ...LEGACY_SPELLINGS[standard] ?? []].flatMap(spelling =>
    [spelling, spelling.toUpperCase(), spelling.toLowerCase()]))];
}

/** Accepts any known spelling, passes on its one identifier and rejects everything else. */
export function IsConnectorStandard() {
  return applyDecorators(
    Transform(({ value }) => typeof value === 'string' ? connectorStandard(value) ?? value : value),
    ValidateBy({ name: 'isConnectorStandard', validator: {
      validate: (value: unknown) => typeof value === 'string' && connectorStandard(value) === value,
      defaultMessage: () => 'Must be a supported connector standard',
    } }),
  );
}

export const CONNECTOR_STANDARD_SCHEMA = {
  enum: CONNECTOR_STANDARDS,
  enumName: 'ConnectorStandard',
  enumSchema: { description: 'OCPI 2.3.0 connector types. Labels: ' +
    Object.entries(CONNECTOR_STANDARD_LABELS).map(([value, label]) => `${value} = ${label}`).join('; ') },
  description: 'Case and whitespace are ignored. Legacy values are also accepted: Type 1/TYPE1 ' +
    '(IEC_62196_T1), Type 2/TYPE2 (IEC_62196_T2), CCS2 (IEC_62196_T2_COMBO), NACS (SAE_J3400), ' +
    'and Bharat AC-001 and Bharat DC-001, which match only themselves.',
};
