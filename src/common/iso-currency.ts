import { ApiException } from './api-exception.js';

const supported = new Set(Intl.supportedValuesOf('currency'));

export function assertIsoCurrency(value: string | undefined): void {
  if (value && !supported.has(value)) {
    throw new ApiException('INVALID_CURRENCY', 'Unsupported ISO 4217 currency', 400);
  }
}

// ISO 4217 minor units that differ from two decimals. Intl follows CLDR display
// rules instead and reports none for PKR.
const minorDigits = new Map<string, number>([
  ...['BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'UYI',
    'VND', 'VUV', 'XAF', 'XOF', 'XPF'].map(code => [code, 0] as const),
  ...['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'].map(code => [code, 3] as const),
  ...['CLF', 'UYW'].map(code => [code, 4] as const),
]);

/** Decimal places a bank transfer in this currency can carry. */
export function currencyMinorDigits(currency: string): number {
  return minorDigits.get(currency) ?? 2;
}
