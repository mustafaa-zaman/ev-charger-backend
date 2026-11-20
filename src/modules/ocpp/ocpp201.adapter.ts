import { InvalidStatusEvidenceError, reportedTime, type StatusEvidence } from './status-evidence.js';

interface StatusNotification201 {
  evseId: number;
  connectorId: number;
  connectorStatus: string;
  timestamp: string;
}
const statuses: Record<string, string> = {
  Available: 'AVAILABLE', Occupied: 'UNKNOWN', Reserved: 'RESERVED',
  Unavailable: 'UNAVAILABLE', Faulted: 'FAULTED',
};

// Call only after the official OCPP 2.0.1 schema validates the payload.
export function normalizeStatus201(raw: unknown): StatusEvidence {
  const payload = raw as StatusNotification201;
  const status = statuses[payload.connectorStatus];
  if (!status || payload.evseId < 1 || payload.connectorId < 1) {
    throw new InvalidStatusEvidenceError('Unmapped 2.0.1 EVSE or connector');
  }
  return { evseNumericId: payload.evseId, connectorNumber: payload.connectorId,
    status, errorCode: null, info: null, reportedAt: reportedTime(payload.timestamp) };
}
