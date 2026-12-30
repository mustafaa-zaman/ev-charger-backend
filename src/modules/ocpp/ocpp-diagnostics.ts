import { createHash } from 'node:crypto';

export function diagnosticUntrustedIdentity(value:string):string {
  return `sha256:${createHash('sha256').update(value).digest('hex').slice(0,16)}`;
}

/** Charger-supplied protocol fields are never logged verbatim unless bounded and safe. */
export function diagnosticId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  // Numeric OCPP-J IDs are protocol correlation values, not credentials.
  if (/^[0-9]{1,20}$/.test(value)) return value;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))
    return value;
  return `sha256:${createHash('sha256').update(value).digest('hex').slice(0, 16)}`;
}

/** Metadata only: run before admission so even dropped or malformed frames are visible.
 * Never copy the charger-controlled payload or CALLERROR description into logs. */
export function diagnosticFrameEnvelope(raw: string): {
  frameType: string; ocppMessageId?: string; action?: string;
  evidence?: Record<string, string | number>;
} {
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return { frameType: 'INVALID' };
    const frameType = value[0] === 2 ? 'CALL' : value[0] === 3 ? 'CALLRESULT' :
      value[0] === 4 ? 'CALLERROR' : 'INVALID';
    return { frameType, ocppMessageId: diagnosticId(value[1]),
      ...(frameType === 'CALL' ? { action: diagnosticAction(value[2]),
        evidence: diagnosticFrameEvidence(value[3]) } : {}),
    };
  } catch {
    return { frameType: 'INVALID_JSON' };
  }
}

function diagnosticFrameEvidence(value: unknown): Record<string, string | number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const row = value as Record<string, unknown>;
  const result: Record<string, string | number> = {};
  for (const key of ['connectorId','evseId','seqNo','meterStart','meterStop']) {
    if (typeof row[key] === 'number' && Number.isSafeInteger(row[key]) && row[key] >= 0)
      result[key] = row[key];
  }
  for (const key of ['status','connectorStatus','errorCode','eventType','reason']) {
    if (typeof row[key] === 'string') result[key] = diagnosticCode(row[key]);
  }
  if (typeof row.timestamp === 'string' && /^\d{4}-\d{2}-\d{2}T[0-9:.+-]{8,25}Z?$/.test(row.timestamp))
    result.timestamp = row.timestamp;
  const transactionId = row.transactionId ??
    (row.transactionInfo && typeof row.transactionInfo === 'object' &&
      !Array.isArray(row.transactionInfo) ?
        (row.transactionInfo as Record<string, unknown>).transactionId : undefined);
  if (typeof transactionId === 'number' && Number.isSafeInteger(transactionId))
    result.transactionId = transactionId;
  else if (typeof transactionId === 'string')
    result.transactionId = diagnosticId(transactionId)!;
  if (Array.isArray(row.meterValue)) result.meterValueCount = row.meterValue.length;
  return result;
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
