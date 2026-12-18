import type { VerifiedTelemetrySample } from '../ocpp/transaction-evidence.js';

// Protocol-neutral boundary shared by the charging service, simulator and OCPP adapters.
export interface ChargingPort {
  organizationId: string;
  stationId: string;
  deviceId: string;
  evseId: string;
  connectorId: string;
}

export interface ChargerCapabilities {
  remoteStart: boolean;
  remoteStop: boolean;
  reservation: boolean;
  pauseResume: boolean;
}

export interface StartCommand {
  commandId: string;
  sessionId: string;
  authorizationId: string;
  idempotencyKey: string;
  port: ChargingPort;
}

export interface StopCommand {
  commandId: string;
  sessionId: string;
  protocolTransactionId: string;
  idempotencyKey: string;
  port: ChargingPort;
}

export type CommandAcknowledgement = {
  commandId: string;
  outcome: 'ACCEPTED' | 'REJECTED' | 'UNSUPPORTED';
  reason?: string;
};

interface ChargerEvidenceBase {
  connectionEpoch?: bigint;
  eventKey: string;
  sessionId: string;
  port: ChargingPort;
  occurredAt: Date;
  meterMeasuredAt?: Date;
  /** OCPP sampledValue location; an omitted location means Outlet. */
  meterLocation?: string;
  source: 'SIMULATOR' | 'OCPP_1_6J' | 'OCPP_2_0_1';
  /** Digest of the authenticated raw protocol request, never the credential itself. */
  requestFingerprint?: string;
  sequenceNumber?: number;
  protocolResponse?: Record<string,unknown>;
  protocolCallError?: string;
  telemetry?: VerifiedTelemetrySample[];
}

export type ChargerEvidence =
  | (ChargerEvidenceBase & {
      type: 'TRANSACTION_STARTED';
      protocolTransactionId: string;
      meterWh?: string;
    })
  | (ChargerEvidenceBase & {
      type: 'METER_READING';
      protocolTransactionId: string;
      meterWh: string;
    })
  | (ChargerEvidenceBase & {
      type: 'TRANSACTION_ENDED';
      protocolTransactionId: string;
      meterWh?: string;
      /** Authenticated and correlated OCPP 1.6 transactionData boundaries. */
      preciseMeter16?: { startWh?: string; startAt?: string; endAt?: string };
      /** Whole-Wh OCPP 1.6 StopTransaction without an explicit closing register. */
      integerMeterStop16?: true;
      /** Reason an authenticated stop is durable but its register is unusable for billing. */
      disputedMeter16?: 'INVALID_STOP_METER' | 'INVALID_EMBEDDED_METER' |
        'METER_REGISTER_DECREASED' | 'METER_TIMESTAMP_OUT_OF_ORDER';
      reason?: string;
    })
  | (ChargerEvidenceBase & {
      type: 'PHYSICAL_FAILURE';
      protocolTransactionId?: string;
      reason: string;
      physicalOutcomeConfirmed: boolean;
    });

export interface ChargerAdapter {
  capabilities(port: ChargingPort): Promise<ChargerCapabilities>;
  start(command: StartCommand): Promise<CommandAcknowledgement>;
  stop(command: StopCommand): Promise<CommandAcknowledgement>;
}

export type ChargerEvidenceSink = (evidence: ChargerEvidence) => Promise<void>;
