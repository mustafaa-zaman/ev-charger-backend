import { createHash } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import { OcppDeviceRepository } from './ocpp-device.repository.js';
import { PrismaService } from '../../database/prisma.service.js';
import { ChargingEvidenceStore, UnmatchedChargingEvidenceError } from '../charging/charging-evidence.store.js';
import type { ChargerEvidence, ChargingPort } from '../charging/contract.js';
import type { ChargerIdentity } from './ocpp.types.js';
import { InvalidMeterEvidenceError, normalizeTransactionEvent201 } from './transaction-evidence.js';

type SessionMatch = {
  id: string;
  organization_id: string;
  station_id: string;
  charging_device_id: string;
  evse_id: string;
  connector_id: string;
  protocol_transaction_id: string | null;
  status: string;
  charging_token: {
    token_uid_hash: string;
    status: string;
    valid_from: Date | null;
    valid_until: Date | null;
  } | null;
  authorization: {
    status: string;
    authorized_at: Date | null;
    expires_at: Date;
  } | null;
};
type TokenIdentity = { value: string; type: string };

export class OcppLifecycleRejectedError extends Error {}

function safeMeter(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) throw new InvalidMeterEvidenceError('Invalid meter register');
  return String(value);
}
function timestamp(raw: string): Date {
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime())) throw new InvalidMeterEvidenceError('Invalid transaction timestamp');
  return date;
}
function portOf(session: SessionMatch): ChargingPort {
  return {
    organizationId: session.organization_id, stationId: session.station_id,
    deviceId: session.charging_device_id, evseId: session.evse_id,
    connectorId: session.connector_id,
  };
}

/**
 * Incoming physical transaction evidence is never allowed to create an
 * unowned session. A pre-existing funded/authorized START_REQUESTED session,
 * unique physical port and an active registered token are mandatory.
 *
 * Outbound remote start/stop and payment capture remain independently gated.
 */
@Injectable()
export class OcppLifecycleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly evidence: ChargingEvidenceStore,
    @Optional() private readonly devices?: OcppDeviceRepository,
  ) {}

  private async matches(identity: ChargerIdentity, options: {
    connectorNumber?: number;
    evseNumericId?: number;
    protocolTransactionId?: string;
    states: string[];
  }): Promise<SessionMatch[]> {
    return this.prisma.withPlatformTransaction((tx) => tx.chargingSession.findMany({
      where: {
        charging_device_id: identity.id, organization_id: identity.organizationId,
        status: { in: options.states },
        ...(options.protocolTransactionId !== undefined ?
          { protocol_transaction_id: options.protocolTransactionId } : {}),
        ...(options.connectorNumber !== undefined ? {
          connector: { connector_number: options.connectorNumber,
            ...(options.evseNumericId !== undefined ?
              { evse: { evse_numeric_id: options.evseNumericId } } : {}),
          },
        } : options.evseNumericId !== undefined ?
          { connector: { evse: { evse_numeric_id: options.evseNumericId } } } : {}),
      },
      select: {
        id: true, organization_id: true, station_id: true, charging_device_id: true,
        evse_id: true, connector_id: true, protocol_transaction_id: true, status: true,
        charging_token: { select: {
          token_uid_hash: true, status: true, valid_from: true, valid_until: true,
        } },
        authorization: { select: {
          status: true, authorized_at: true, expires_at: true,
        } },
      },
      take: 3,
    }));
  }

  private authorized(session: SessionMatch, token: TokenIdentity, at: Date): boolean {
    if (!token.value || !['RFID','APP','OTHER','Central','ISO14443','ISO15693','KeyCode'].includes(token.type) ||
        !session.charging_token || !session.authorization) return false;
    const hash = createHash('sha256').update(token.value).digest('hex');
    return session.charging_token.token_uid_hash === hash &&
      session.charging_token.status === 'ACTIVE' &&
      (!session.charging_token.valid_from || session.charging_token.valid_from <= at) &&
      (!session.charging_token.valid_until || session.charging_token.valid_until > at) &&
      session.authorization.status === 'AUTHORIZED' &&
      session.authorization.authorized_at !== null &&
      session.authorization.authorized_at <= at &&
      session.authorization.expires_at > at;
  }

  async authorize(identity: ChargerIdentity, token: TokenIdentity): Promise<boolean> {
    const now = new Date();
    const sessions = await this.matches(identity, { states: ['START_REQUESTED', 'CHARGING', 'STOP_REQUESTED'] });
    return sessions.some((s) => this.authorized(s, token, now));
  }

  private one(sessions: SessionMatch[]): SessionMatch {
    if (sessions.length !== 1) throw new OcppLifecycleRejectedError('Ambiguous or missing charging session');
    return sessions[0]!;
  }

  async start16(identity: ChargerIdentity, messageId: string, payload: {
    connectorId: number; idTag: string; meterStart: number; timestamp: string;
  }): Promise<{ transactionId: number; idTagInfo: { status: 'Accepted' | 'Invalid' } }> {
    const startedAt = timestamp(payload.timestamp);
    const meterWh = safeMeter(payload.meterStart);
    if (!Number.isInteger(payload.connectorId) || payload.connectorId < 1) {
      throw new OcppLifecycleRejectedError('Invalid OCPP connector');
    }
    const eventKey = `${identity.id}:StartTransaction:${messageId}`;
    const previous = await this.prisma.withPlatformTransaction((tx) => tx.chargingSessionEvent.findMany({
      where: { event_type: 'TRANSACTION_STARTED',
        event_data: { path: ['eventKey'], equals: eventKey },
      }, select: { charging_session_id: true }, take: 2,
    }));
    if (previous.length) {
      const session = this.one(await this.matches(identity, { states: ['CHARGING', 'STOP_REQUESTED', 'COMPLETED'],
        connectorNumber: payload.connectorId }));
      if (previous.length !== 1 || previous[0]!.charging_session_id !== session.id ||
          !session.protocol_transaction_id ||
          !this.authorized(session, { value: payload.idTag, type: 'APP' }, startedAt)) {
        throw new OcppLifecycleRejectedError('Start replay does not match the original transaction');
      }
      const transactionId = Number(session.protocol_transaction_id);
      if (!Number.isSafeInteger(transactionId)) throw new OcppLifecycleRejectedError('Invalid stored transaction ID');
      return { transactionId, idTagInfo: { status: 'Accepted' } };
    }
    const session = this.one(await this.matches(identity, {
      states: ['START_REQUESTED'], connectorNumber: payload.connectorId,
    }));
    if (!this.authorized(session, { value: payload.idTag, type: 'APP' }, startedAt)) {
      throw new OcppLifecycleRejectedError('Start not authorized');
    }
    const sequence = await this.prisma.withPlatformTransaction((tx) =>
      tx.$queryRaw<Array<{ id: number }>>`SELECT nextval('ocpp16_transaction_id_seq')::integer AS id`);
    const transactionId = sequence[0]?.id;
    if (!transactionId || !Number.isSafeInteger(transactionId)) {
      throw new OcppLifecycleRejectedError('No usable protocol transaction ID');
    }
    await this.evidence.ingest({
      eventKey, sessionId: session.id, port: portOf(session), occurredAt: startedAt,
      source: 'OCPP_1_6J', type: 'TRANSACTION_STARTED',
      protocolTransactionId: String(transactionId), meterWh,
    });
    await this.devices?.recordTransaction(identity,'StartTransaction',messageId,payload);
    return { transactionId, idTagInfo: { status: 'Accepted' } };
  }

  async stop16(identity: ChargerIdentity, messageId: string, payload: {
    transactionId: number; meterStop: number; timestamp: string;
  }): Promise<Record<string, never>> {
    const endedAt = timestamp(payload.timestamp);
    const meterWh = safeMeter(payload.meterStop);
    if (!Number.isSafeInteger(payload.transactionId) || payload.transactionId < 1) {
      throw new OcppLifecycleRejectedError('Invalid transaction ID');
    }
    const session = this.one(await this.matches(identity, {
      states: ['CHARGING', 'STOP_REQUESTED', 'COMPLETED'],
      protocolTransactionId: String(payload.transactionId),
    }));
    if (!session.authorization || !session.charging_token) {
      throw new OcppLifecycleRejectedError('Unowned transaction');
    }
    await this.evidence.ingest({
      eventKey: `${identity.id}:StopTransaction:${messageId}`,
      sessionId: session.id, port: portOf(session), occurredAt: endedAt,
      source: 'OCPP_1_6J', type: 'TRANSACTION_ENDED',
      protocolTransactionId: String(payload.transactionId), meterWh,
    });
    await this.devices?.recordTransaction(identity,'StopTransaction',messageId,payload);
    return {};
  }

  async event201(identity: ChargerIdentity, messageId: string, payload:
    Parameters<typeof normalizeTransactionEvent201>[0] & {
      idToken?: { idToken: string; type: string };
    }): Promise<Record<string, never>> {
    const normalized = normalizeTransactionEvent201(payload);
    if (normalized.eventType === 'Updated') {
      throw new OcppLifecycleRejectedError('Updated handled by metering ingestion');
    }
    // The official OCPP 2.0.1 schema does not require EVSE, connector,
    // idToken or a meterValue on every Started/Ended event. Resolve only an
    // unambiguous pre-authorized persisted session; never create an orphan.
    const startedOrEndedAt = timestamp(payload.timestamp);
    const meterSample = normalized.eventType === 'Started'
      ? normalized.samples[0] : normalized.samples.at(-1);
    let session: SessionMatch;
    if (normalized.eventType === 'Started') {
      const candidates = await this.matches(identity, {
        states:['START_REQUESTED'],
        connectorNumber: normalized.connectorNumber,
        evseNumericId: normalized.evseNumericId,
      });
      let matching = candidates;
      if (normalized.remoteStartId !== undefined) {
        matching = [];
        for (const candidate of candidates) {
          const command = await this.prisma.withPlatformTransaction(tx =>
            tx.chargerCommand.findFirst({where:{
              charging_session_id:candidate.id,command_type:'REMOTE_START',
              command_payload:{path:['remoteStartId'],equals:normalized.remoteStartId},
              status:{in:['PENDING','SENDING','ACKNOWLEDGED']},
            },select:{id:true}}));
          if (command) matching.push(candidate);
        }
      }
      session = this.one(matching);
      const auth=session.authorization, credential=session.charging_token;
      if (!auth || auth.status !== 'AUTHORIZED' || !auth.authorized_at ||
          auth.authorized_at > startedOrEndedAt || auth.expires_at <= startedOrEndedAt ||
          !credential || credential.status !== 'ACTIVE' ||
          (credential.valid_from && credential.valid_from > startedOrEndedAt) ||
          (credential.valid_until && credential.valid_until <= startedOrEndedAt)) {
        throw new OcppLifecycleRejectedError('Transaction start is not authorized');
      }
      if (payload.idToken && !this.authorized(session, {
        value:payload.idToken.idToken,type:payload.idToken.type,
      },startedOrEndedAt)) {
        throw new OcppLifecycleRejectedError('Transaction start token mismatch');
      }
      // If the port is omitted, a unique device-wide session or matching
      // remoteStartId is required; this.one() rejects ambiguous candidates.
    } else {
      session=this.one(await this.matches(identity,{
        states:['CHARGING','STOP_REQUESTED','COMPLETED'],
        protocolTransactionId:normalized.transactionId,
        connectorNumber:normalized.connectorNumber,
        evseNumericId:normalized.evseNumericId,
      }));
      if (!session.authorization || !session.charging_token) {
        throw new OcppLifecycleRejectedError('Unowned transaction');
      }
    }
    const evidence: ChargerEvidence = {
      eventKey: `${identity.id}:TransactionEvent:${messageId}`,
      sessionId: session.id, port: portOf(session), occurredAt: startedOrEndedAt,
      source: 'OCPP_2_0_1',
      type: normalized.eventType === 'Started' ? 'TRANSACTION_STARTED' : 'TRANSACTION_ENDED',
      protocolTransactionId: normalized.transactionId,
      ...(meterSample ? {meterWh:meterSample.meterWh.toString()} : {}),
    };
    try {
      await this.evidence.ingest(evidence);
    } catch (error) {
      if (error instanceof UnmatchedChargingEvidenceError) {
        throw new OcppLifecycleRejectedError(error.message);
      }
      throw error;
    }
    await this.devices?.recordTransaction(identity,'TransactionEvent',messageId,payload);
    return {};
  }
}
