import { MAX_METER_CLOCK_SKEW_MS } from './transaction-evidence.js';

export interface StatusEvidence {
  connectorNumber: number;
  evseNumericId?: number;
  status: string;
  errorCode: string | null;
  info: string | null;
  reportedAt: Date;
}

export class InvalidStatusEvidenceError extends Error {}

export function reportedTime(timestamp?: string): Date {
  const time = timestamp ? new Date(timestamp) : new Date();
  if (Number.isNaN(time.getTime()) || time.getTime() > Date.now() + MAX_METER_CLOCK_SKEW_MS) {
    throw new InvalidStatusEvidenceError('Invalid status timestamp');
  }
  return time;
}
