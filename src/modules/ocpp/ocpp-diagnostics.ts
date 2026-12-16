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

/** Record the meter boundary without copying idTag or embedded meter payloads. */
export function diagnosticStopBoundary(payload: unknown) {
  const input=payload as {transactionId?:unknown;meterStop?:unknown;timestamp?:unknown;
    transactionData?:unknown}|null;
  const timestamp=input?.timestamp;
  const time=typeof timestamp==='string'&&timestamp.length<=64?Date.parse(timestamp):NaN;
  return {
    transactionId:Number.isSafeInteger(input?.transactionId)?input?.transactionId:undefined,
    meterStop:typeof input?.meterStop==='number'&&Number.isFinite(input.meterStop)?input.meterStop:undefined,
    stopTimestamp:Number.isFinite(time)?new Date(time).toISOString():undefined,
    embeddedMeterBatches:Array.isArray(input?.transactionData)?input.transactionData.length:undefined,
  };
}

/** Prisma and PostgreSQL error codes are safe to record. Their messages are not. */
export function diagnosticDatabaseCodes(error: unknown) {
  const value=error as {code?:unknown;meta?:{code?:unknown}}|null;
  const code=(input:unknown)=>typeof input==='string'&&/^[0-9A-Z]{5}$/.test(input)?input:undefined;
  return {databaseCode:code(value?.code),databaseCauseCode:code(value?.meta?.code)};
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
