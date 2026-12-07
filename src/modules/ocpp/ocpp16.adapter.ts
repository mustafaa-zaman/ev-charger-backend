import { InvalidStatusEvidenceError, reportedTime, type StatusEvidence } from './status-evidence.js';

interface StatusNotification16 {
  connectorId: number;
  status: string;
  errorCode: string;
  info?: string;
  timestamp?: string;
}
const statuses: Record<string, string> = {
  Available: 'AVAILABLE', Preparing: 'PREPARING', Charging: 'CHARGING',
  SuspendedEVSE: 'SUSPENDED_EVSE', SuspendedEV: 'SUSPENDED_EV', Finishing: 'FINISHING',
  Reserved: 'RESERVED', Unavailable: 'UNAVAILABLE', Faulted: 'FAULTED',
};

// Call only after the official OCPP 1.6J schema validates the payload.
export function normalizeStatus16(raw: unknown): StatusEvidence {
  const payload = raw as StatusNotification16;
  const status = statuses[payload.status];
  // Connector zero describes the charge point, not a physical connector.
  if (!status || payload.connectorId < 0 ||
      (payload.connectorId === 0 && !['AVAILABLE','UNAVAILABLE','FAULTED'].includes(status)))
    throw new InvalidStatusEvidenceError('Invalid 1.6 controller or connector status');
  return { connectorNumber: payload.connectorId, status,
    errorCode: payload.errorCode === 'NoError' ? null : payload.errorCode,
    info: payload.info ?? null, reportedAt: reportedTime(payload.timestamp) };
}
