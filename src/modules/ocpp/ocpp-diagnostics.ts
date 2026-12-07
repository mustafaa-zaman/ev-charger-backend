import { createHash } from 'node:crypto';

export function diagnosticUntrustedIdentity(value:string):string {
  return `sha256:${createHash('sha256').update(value).digest('hex').slice(0,16)}`;
}

/** Charger-supplied protocol fields are never logged verbatim unless bounded and safe. */
export function diagnosticId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))
    return value;
  return `sha256:${createHash('sha256').update(value).digest('hex').slice(0, 16)}`;
}

export function diagnosticAction(value: unknown): string {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9]{0,79}$/.test(value)
    ? value : '[invalid]';
}

export function diagnosticCode(value: unknown): string {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(value)
    ? value : 'INVALID_CODE';
}

export function diagnosticPort(payload: unknown): {
  evseNumericId?:number;connectorNumber?:number
} {
  if (!payload || typeof payload !== 'object') return {};
  const row=payload as {evseId?:unknown;connectorId?:unknown};
  const bounded=(value:unknown):value is number=>Number.isSafeInteger(value) &&
    (value as number)>=0 && (value as number)<=2_147_483_647;
  return {
    ...(bounded(row.evseId)?{evseNumericId:row.evseId}:{}),
    ...(bounded(row.connectorId)?{connectorNumber:row.connectorId}:{}),
  };
}
