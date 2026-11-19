import { ApiException } from './api-exception.js';

const supported = new Set(Intl.supportedValuesOf('currency'));

export function assertIsoCurrency(value: string | undefined): void {
  if (value && !supported.has(value)) {
    throw new ApiException('INVALID_CURRENCY', 'Unsupported ISO 4217 currency', 400);
  }
}
