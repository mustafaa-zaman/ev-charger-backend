import type { OcppVersion } from './schema-validator.js';

export interface ChargerIdentity {
  id: string;
  organizationId: string;
  version: OcppVersion;
  protocol: 'ocpp1.6' | 'ocpp2.0.1';
  credentialId?: string;
  connectionEpoch?: bigint;
}
