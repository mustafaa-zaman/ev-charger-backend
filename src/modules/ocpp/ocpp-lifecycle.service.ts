import { createHash } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { OcppDeviceRepository } from './ocpp-device.repository.js';
import { PrismaService } from '../../database/prisma.service.js';
import { ChargingEvidenceStore, UnmatchedChargingEvidenceError } from '../charging/charging-evidence.store.js';
import { persistedBoundaryMeasuredAt } from '../charging/persisted-boundary.js';
import type { ChargerEvidence, ChargingPort } from '../charging/contract.js';
import type { ChargerIdentity } from './ocpp.types.js';
import { boundarySamplesChronological, InvalidMeterEvidenceError,
  MAX_METER_CLOCK_SKEW_MS, normalizeMeterValues16, normalizeTransactionEvent201,
  preciseBoundary16, transactionBoundary201 } from './transaction-evidence.js';
import { ContradictoryMeterHistoryError, OcppTransactionRepository } from './ocpp-transaction.repository.js';
import { canonicalOcppFingerprint } from './ocpp-audit.js';
import { fenceOcppEvidence } from './device-lifecycle-lock.js';
import { accountGroupId, masterPassTokenValid, parseMasterPass, type MasterPassConfig } from './ocpp-group-id.js';

type SessionMatch = {
  id: string;
  user_id: string;
  organization_id: string;
  station_id: string;
  charging_device_id: string;
  evse_id: string;
  connector_id: string;
  reservation_id: string | null;
  protocol_transaction_id: string | null;
  status: string;
  failure_code: string | null;
  started_at: Date | null;
  start_meter_wh: Prisma.Decimal | null;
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
type IdTokenInfo = { status: 'Accepted' | 'Invalid'; groupIdToken?: { idToken: string; type: 'Central' } };
const TOKEN_TYPES = ['RFID','APP','OTHER','Central','ISO14443','ISO15693','KeyCode'];
const MASTER_PASS_WINDOW_MS = 120_000;
type StopToken = { user_id: string; status: string; token_type: string; issuer_organization_id: string | null;
  valid_from: Date | null; valid_until: Date | null } | null;

const dispatchedStart: Prisma.ChargerCommandWhereInput = {
  command_type: 'REMOTE_START', sent_at: { not: null },
  OR: [
    { status: { in: ['SENDING', 'ACKNOWLEDGED'] } },
    { status: 'UNKNOWN', error_code: {
      notIn: ['EXPIRED_BEFORE_SEND', 'COMMAND_PRECONDITION_CHANGED'],
    } },
  ],
};

export class OcppLifecycleRejectedError extends Error {}
export class LateStartReconciliationError extends OcppLifecycleRejectedError {}

function safeMeter(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) throw new InvalidMeterEvidenceError('Invalid meter register');
  return String(value);
}
function timestamp(raw: string): Date {
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime())) throw new InvalidMeterEvidenceError('Invalid transaction timestamp');
  if(date.getTime()>Date.now()+MAX_METER_CLOCK_SKEW_MS)
    throw new InvalidMeterEvidenceError('Transaction timestamp is in the future');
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
    private readonly transactions: OcppTransactionRepository,
    @Optional() private readonly devices?: OcppDeviceRepository,
  ) {}

  private async matches(identity: ChargerIdentity, options: {
    connectorNumber?: number;
    evseNumericId?: number;
    protocolTransactionId?: string;
    tokenHash?: string;
    userId?: string;
    remoteStartId?: number;
    requireDispatchedStart?: boolean;
    dispatchedBy?: Date;
    states: string[];
  }): Promise<SessionMatch[]> {
    const startCommand=options.requireDispatchedStart||options.remoteStartId!==undefined
      ?{...dispatchedStart,
        ...(options.dispatchedBy?{sent_at:{lte:options.dispatchedBy}}:{}),
        ...(options.remoteStartId!==undefined?{
          command_payload:{path:['remoteStartId'],equals:options.remoteStartId},
        }:{}),
      }:undefined;
    return this.prisma.withPlatformTransaction((tx) => tx.chargingSession.findMany({
      where: {
        charging_device_id: identity.id, organization_id: identity.organizationId,
        status: { in: options.states },
        ...(options.tokenHash ? { charging_token: { token_uid_hash: options.tokenHash } } : {}),
        ...(options.userId ? { user_id: options.userId } : {}),
        ...(startCommand ? { charger_commands: { some: startCommand } } : {}),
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
        id: true, user_id: true, organization_id: true, station_id: true, charging_device_id: true,
        evse_id: true, connector_id: true, reservation_id:true,
        protocol_transaction_id: true, status: true, failure_code:true,
        started_at:true,start_meter_wh:true,
        charging_token: { select: {
          token_uid_hash: true, status: true, valid_from: true, valid_until: true,
        } },
        authorization: { select: {
          status: true, authorized_at: true, expires_at: true,
        } },
      },
      take: 2,
    }));
  }

  private authorized(session: SessionMatch, token: TokenIdentity, at: Date): boolean {
    if (!token.value || !TOKEN_TYPES.includes(token.type) ||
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

  private lateAuthorized(session:SessionMatch,tokenHash:string,at:Date):boolean{
    return ['CANCELLED','FAILED'].includes(session.status) && !!session.charging_token &&
      session.charging_token.token_uid_hash===tokenHash &&
      (session.charging_token.status==='REVOKED' ||
        (session.reservation_id!==null && session.charging_token.status==='ACTIVE')) &&
      (!session.charging_token.valid_from || session.charging_token.valid_from<=at) &&
      (!session.charging_token.valid_until || session.charging_token.valid_until>at) &&
      !!session.authorization && session.authorization.status==='EXPIRED' &&
      !!session.authorization.authorized_at &&
      session.authorization.authorized_at<=at && session.authorization.expires_at>at;
  }

  private authorizedDigest(session:SessionMatch,tokenHash:string,tokenType:string,at:Date):boolean{
    if(!TOKEN_TYPES.includes(tokenType) ||
        !session.charging_token || !session.authorization)return false;
    return session.charging_token.token_uid_hash===tokenHash &&
      session.charging_token.status==='ACTIVE' &&
      (!session.charging_token.valid_from || session.charging_token.valid_from<=at) &&
      (!session.charging_token.valid_until || session.charging_token.valid_until>at) &&
      session.authorization.status==='AUTHORIZED' &&
      !!session.authorization.authorized_at && session.authorization.authorized_at<=at &&
      session.authorization.expires_at>at;
  }

  /** A recovery socket belongs to the charger; admission still belongs to
   * the exact session. A sent_at marker can mean an in-flight send, so it is
   * retained as potentially dispatched unless a pre-send failure was proven. */
  private async startAdmissionAllowed(identity: ChargerIdentity,
    session: SessionMatch): Promise<boolean> {
    const [device, credential] = await this.prisma.withPlatformTransaction(async tx => {
      const device=await tx.chargingDevice.findUnique({ where: { id: session.charging_device_id },
        select: { station_id: true, organization_id: true,
          station: { select: { status: true,
            organization: { select: { status: true } } } } },
      });
      const credential=identity.credentialId ? await tx.chargerCredential.findUnique({
        where: { id: identity.credentialId },
        select: { charging_device_id: true, valid_until: true, revoked_at: true },
      }) : null;
      return [device,credential] as const;
    });
    if (!device || device.organization_id !== session.organization_id ||
        device.station_id !== session.station_id) return false;
    if (device.station.status === 'ACTIVE' &&
        device.station.organization.status === 'ACTIVE' &&
        (!identity.credentialId || credential?.charging_device_id === identity.id &&
          !credential.revoked_at &&
          (!credential.valid_until || credential.valid_until > new Date()))) return true;
    const command = await this.prisma.withPlatformTransaction(tx =>
      tx.chargerCommand.findFirst({ where: {
        ...dispatchedStart, charging_session_id: session.id,
        charging_device_id: session.charging_device_id,
        organization_id: session.organization_id,
      }, select: { id: true } }));
    return !!command;
  }

  async authorize(identity: ChargerIdentity, token: TokenIdentity): Promise<boolean> {
    if (!token.value || !TOKEN_TYPES.includes(token.type)) return false;
    const now = new Date();
    const tokenHash = createHash('sha256').update(token.value).digest('hex');
    const sessions = await this.matches(identity, {
      states: ['START_REQUESTED', 'CHARGING', 'STOP_REQUESTED'], tokenHash,
    });
    return sessions.length === 1 && this.authorized(sessions[0]!, token, now) &&
      (sessions[0]!.status !== 'START_REQUESTED' ||
        await this.startAdmissionAllowed(identity, sessions[0]!));
  }

  /** OCPP 1.6J reports why a presented idTag is refused (TC_023_2/3). Only a token issued
   * by this charger's tenant, or already used on this charger, can be classified, so a
   * charger cannot probe other tenants' tokens. Classification never accepts a token. */
  async authorizeStatus16(identity: ChargerIdentity, token: TokenIdentity):
      Promise<'Accepted'|'Invalid'|'Expired'|'Blocked'> {
    if (await this.authorize(identity, token)) return 'Accepted';
    if (!token.value) return 'Invalid';
    const now = new Date();
    const hash = createHash('sha256').update(token.value).digest('hex');
    const t = await this.prisma.withPlatformTransaction(tx => tx.chargingToken.findFirst({
      where: { token_uid_hash: hash, OR: [
        { issuer_organization_id: identity.organizationId },
        { charging_sessions: { some: { charging_device_id: identity.id,
          organization_id: identity.organizationId } } },
      ] },
      select: { status: true, valid_until: true },
    }));
    if (!t) return 'Invalid';
    if (t.status === 'REVOKED') return 'Blocked';
    if (t.status === 'ACTIVE' && t.valid_until && t.valid_until <= now) return 'Expired';
    return 'Invalid';
  }

  /** Master Pass tokens are charger-specific data in the existing capability row. They are
   * honoured only on a connection whose credential is currently fully authorized. */
  private async masterPass(identity: ChargerIdentity): Promise<MasterPassConfig | null> {
    const row = await this.prisma.withPlatformTransaction(tx => tx.chargerCapability.findFirst({
      where: { charging_device_id: identity.id, capability_key: 'masterPass', is_supported: true,
        verified_at: { not: null } }, select: { configuration: true } }));
    const config = row ? parseMasterPass(row.configuration) : null;
    if (!config || !identity.credentialId || identity.connectionEpoch === undefined ||
        !await this.devices?.connectionAuthorized(identity.id, identity.credentialId)) {
      this.masterAuthorized.delete(identity.id);
      return null;
    }
    return config;
  }

  /** An account has a group only when it holds a standing RFID card next to another active
   * token of the same tenant. App session tokens alone never form a group, so ordinary
   * online sessions keep their original wire responses. Every lookup is an exact existence
   * check, so the answer does not depend on how many tokens the account holds. */
  private async accountGroup(identity: ChargerIdentity, userId: string, ownHash: string,
      at: Date): Promise<IdTokenInfo['groupIdToken']> {
    const eligible = {
      user_id: userId, status: 'ACTIVE', token_type: { in: ['APP', 'RFID', 'OTHER'] },
      OR: [{ issuer_organization_id: null }, { issuer_organization_id: identity.organizationId }],
      AND: [{ OR: [{ valid_from: null }, { valid_from: { lte: at } }] },
        { OR: [{ valid_until: null }, { valid_until: { gt: at } }] }],
    } satisfies Prisma.ChargingTokenWhereInput;
    return this.prisma.withPlatformTransaction(async tx => {
      // Card first: an account without one (ordinary app charging) costs a single query.
      const card = await tx.chargingToken.findFirst({
        where: { ...eligible, token_type: 'RFID' }, select: { id: true } });
      if (!card) return undefined;
      const own = await tx.chargingToken.findFirst({
        where: { ...eligible, token_uid_hash: ownHash }, select: { token_type: true } });
      if (!own || own.token_type === 'RFID' && !await tx.chargingToken.findFirst({
        where: { ...eligible, token_uid_hash: { not: ownHash } }, select: { id: true } })) return undefined;
      return { idToken: accountGroupId(identity.organizationId, userId), type: 'Central' as const };
    });
  }

  private stopToken(tokenHash: string) {
    return this.prisma.withPlatformTransaction(tx => tx.chargingToken.findUnique({
      where: { token_uid_hash: tokenHash }, select: { user_id: true, status: true, token_type: true,
        issuer_organization_id: true, valid_from: true, valid_until: true } }));
  }

  /** A different valid token of the session owner may only stop. It never starts, and
   * the session's own online authorization must still be current. */
  private async accountStopAllowed(identity: ChargerIdentity, session: SessionMatch,
      tokenHash: string, known?: StopToken): Promise<boolean> {
    const at = new Date();
    if (!session.charging_token || !['CHARGING', 'STOP_REQUESTED'].includes(session.status) ||
        session.organization_id !== identity.organizationId ||
        !this.authorizedDigest(session, session.charging_token.token_uid_hash, 'APP', at)) return false;
    const token = known ?? await this.stopToken(tokenHash);
    return !!token && token.user_id === session.user_id && token.status === 'ACTIVE' &&
      token.token_type === 'RFID' &&
      (token.issuer_organization_id === null || token.issuer_organization_id === identity.organizationId) &&
      (!token.valid_from || token.valid_from <= at) && (!token.valid_until || token.valid_until > at);
  }

  /** The last master token authorized per charger, bound to that connection and credential. */
  private readonly masterAuthorized = new Map<string, { epoch: bigint; credentialId: string;
    hash: string; groupIdToken: string; until: number }>();

  /** The earlier master Authorize still counts only while the same connection, credential,
   * group and token are all current. */
  private masterWindowActive(identity: ChargerIdentity, config: MasterPassConfig): boolean {
    const entry = this.masterAuthorized.get(identity.id);
    if (!entry) return false;
    const active = entry.epoch === identity.connectionEpoch && entry.credentialId === identity.credentialId &&
      entry.until > Date.now() && entry.groupIdToken === config.groupIdToken &&
      masterPassTokenValid(config, entry.hash, new Date());
    // A stale, revoked or reconfigured authorization is forgotten, never revived.
    if (!active) this.masterAuthorized.delete(identity.id);
    return active;
  }

  /** OCPP 2.0.1 Authorize (C01, C09, C16): online authorization only. */
  async authorizeInfo201(identity: ChargerIdentity, token: TokenIdentity): Promise<IdTokenInfo> {
    if (!token.value || !TOKEN_TYPES.includes(token.type)) return { status: 'Invalid' };
    const at = new Date(), hash = createHash('sha256').update(token.value).digest('hex');
    const owned = await this.matches(identity, { states: ['START_REQUESTED', 'CHARGING', 'STOP_REQUESTED'], tokenHash: hash });
    if (owned.length === 1 && this.authorized(owned[0]!, token, at) &&
        (owned[0]!.status !== 'START_REQUESTED' || await this.startAdmissionAllowed(identity, owned[0]!))) {
      const group = await this.accountGroup(identity, owned[0]!.user_id, hash, at);
      return { status: 'Accepted', ...(group ? { groupIdToken: group } : {}) };
    }
    const master = await this.masterPass(identity);
    if (master && masterPassTokenValid(master, hash, at)) {
      this.masterAuthorized.set(identity.id, { epoch: identity.connectionEpoch!,
        credentialId: identity.credentialId!, hash, groupIdToken: master.groupIdToken,
        until: Date.now() + MASTER_PASS_WINDOW_MS });
      return { status: 'Accepted', groupIdToken: { idToken: master.groupIdToken, type: 'Central' } };
    }
    const row = await this.stopToken(hash);
    if (!row) return { status: 'Invalid' };
    // Another token of the account may only stop, so a session that has not started never counts.
    for (const session of await this.matches(identity, { states: ['CHARGING', 'STOP_REQUESTED'], userId: row.user_id })) {
      if (!await this.accountStopAllowed(identity, session, hash, row)) continue;
      const group = await this.accountGroup(identity, row.user_id, hash, at);
      if (group) return { status: 'Accepted', groupIdToken: group };
    }
    return { status: 'Invalid' };
  }

  /** TransactionEvent authorization is scoped to the exact physical
   * transaction. Charger-wide Authorize must not accept another EVSE's token. */
  async authorizeTransactionInfo(identity: ChargerIdentity, transactionId: string,
      token: TokenIdentity, at: Date, evseNumericId?: number, connectorNumber?: number): Promise<IdTokenInfo> {
    if (!Number.isFinite(at.getTime()) || !transactionId) return { status: 'Invalid' };
    const sessions = await this.matches(identity, {
      states: ['CHARGING', 'STOP_REQUESTED', 'COMPLETED'],
      protocolTransactionId: transactionId, evseNumericId, connectorNumber,
    });
    if (sessions.length !== 1) return { status: 'Invalid' };
    return this.transactionTokenInfo(identity, sessions[0]!, token.value ? createHash('sha256')
      .update(token.value).digest('hex') : '', this.authorized(sessions[0]!, token, at), at);
  }

  /** The response to a token presented in a TransactionEvent, with the C09/C16 group. */
  private async transactionTokenInfo(identity: ChargerIdentity, session: SessionMatch, hash: string,
      own: boolean, at: Date, event: { starting?: boolean; masterStop?: boolean } = {}): Promise<IdTokenInfo> {
    // A live stop or reauthorization needs a token that is valid now, not only at the
    // charger-reported time. Start and end evidence keeps its historical reconciliation.
    if (!event.starting && !event.masterStop && session.status !== 'COMPLETED') {
      const token = session.charging_token, now = new Date();
      own = own && !!token && token.status === 'ACTIVE' && (!token.valid_from || token.valid_from <= now) &&
        (!token.valid_until || token.valid_until > now);
      at = now;
    }
    if (event.masterStop) {
      const master = await this.masterPass(identity);
      // A claimed stoppedReason is never proof: either the presented token is a valid master
      // token for this charger, or a master token was authorized on this same connection.
      if (master && (masterPassTokenValid(master, hash, new Date()) || own && this.masterWindowActive(identity, master)))
        return { status: 'Accepted', groupIdToken: { idToken: master.groupIdToken, type: 'Central' } };
    }
    if (!hash) return { status: 'Invalid' };
    if (own || !event.starting && await this.accountStopAllowed(identity, session, hash)) {
      const group = await this.accountGroup(identity, session.user_id, hash, at);
      return { status: 'Accepted', ...(group ? { groupIdToken: group } : {}) };
    }
    return { status: 'Invalid' };
  }

  async authorizeTransactionDigest(identity:ChargerIdentity,transactionId:string,
    tokenHash:string,tokenType:string,at:Date,evseNumericId?:number,
    connectorNumber?:number):Promise<boolean>{
    if(!Number.isFinite(at.getTime()) || !transactionId)return false;
    const sessions=await this.matches(identity,{
      states:['CHARGING','STOP_REQUESTED','COMPLETED'],
      protocolTransactionId:transactionId,evseNumericId,connectorNumber,
    });
    return sessions.length===1 && this.authorizedDigest(sessions[0]!,tokenHash,tokenType,at);
  }

  private one(sessions: SessionMatch[]): SessionMatch {
    if (sessions.length !== 1) throw new OcppLifecycleRejectedError('Ambiguous or missing charging session');
    return sessions[0]!;
  }

  private async verifyReportedReservation(identity:ChargerIdentity,session:SessionMatch,
    reportedId:number|undefined):Promise<void>{
    // Some chargers send 0 when no reservation applies.
    if(reportedId===undefined||reportedId===0&&!session.reservation_id)return;
    if(!Number.isSafeInteger(reportedId)||reportedId<1||!session.reservation_id)
      throw new OcppLifecycleRejectedError('Reported reservation does not match the authorized session');
    const booking=await this.prisma.withPlatformTransaction(tx=>tx.reservation.findUnique({
      where:{id:session.reservation_id!},select:{organization_id:true,
        charging_device_id:true,policy_snapshot:true},
    }));
    const snapshot=booking?.policy_snapshot as {ocppReservationId?:unknown}|undefined;
    if(booking?.organization_id!==identity.organizationId ||
        booking?.charging_device_id!==identity.id ||
        snapshot?.ocppReservationId!==reportedId)
      throw new OcppLifecycleRejectedError('Reported reservation does not match the authorized session');
  }

  /** A StartTransaction resent under the same wire ID with only a new charger timestamp while
   * its transaction runs. The audit frame keeps every field except the idTag, which is stored
   * redacted; the session's token hash is checked by the caller. */
  private async sameStartExceptTimestamp(identity: ChargerIdentity, messageId: string,
    payload: Record<string, unknown>): Promise<boolean> {
    const audit = await this.prisma.withPlatformTransaction(tx => tx.chargerEvent.findFirst({
      where: { charging_device_id: identity.id, organization_id: identity.organizationId,
        action: 'StartTransaction', message_id: messageId, direction: 'IN' },
      select: { payload: true } }));
    const stored = (audit?.payload as { frame?: Record<string, unknown> } | undefined)?.frame;
    if (!stored || typeof stored !== 'object') return false;
    const withoutTime = (value: Record<string, unknown>) => {
      const copy = { ...value };
      delete copy.timestamp;
      return copy;
    };
    return canonicalOcppFingerprint(withoutTime(stored)) ===
      canonicalOcppFingerprint(withoutTime({ ...payload, idTag: '[REDACTED]' }));
  }

  async start16(identity: ChargerIdentity, messageId: string, payload: {
    connectorId: number; idTag: string; meterStart: number; timestamp: string;
    reservationId?: number;
  }): Promise<{ transactionId: number; idTagInfo: { status: 'Accepted' | 'Invalid' } }> {
    const startedAt = timestamp(payload.timestamp);
    const meterWh = safeMeter(payload.meterStart);
    if (!Number.isInteger(payload.connectorId) || payload.connectorId < 1) {
      throw new OcppLifecycleRejectedError('Invalid OCPP connector');
    }
    const eventKey = `${identity.id}:StartTransaction:${messageId}`;
    const requestFingerprint = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const previous = await this.prisma.withPlatformTransaction((tx) => tx.chargingSessionEvent.findMany({
      where: { event_type: 'TRANSACTION_STARTED',
        event_data: { path: ['eventKey'], equals: eventKey },
      }, select: { charging_session_id: true, event_data: true }, take: 2,
    }));
    if (previous.length) {
      if (previous.length !== 1) throw new OcppLifecycleRejectedError('Ambiguous start replay');
      const session = await this.prisma.withPlatformTransaction(tx => tx.chargingSession.findUnique({
        where: {id:previous[0]!.charging_session_id},
        select: {id:true,organization_id:true,station_id:true,charging_device_id:true,
          evse_id:true,connector_id:true,protocol_transaction_id:true,status:true,
          connector:{select:{connector_number:true}},
          charging_token:{select:{token_uid_hash:true}},
        },
      }));
      const original = previous[0]!.event_data as {requestFingerprint?:string;meterWh?:string};
      const legacyAudit = !original.requestFingerprint ? await this.prisma.withPlatformTransaction(tx =>
        tx.chargerEvent.findFirst({where:{charging_device_id:identity.id,
          action:'StartTransaction',message_id:messageId,direction:'IN'},
        select:{payload:true}})) : null;
      const storedFingerprint = original.requestFingerprint ??
        (legacyAudit?.payload as {fingerprint?:string}|undefined)?.fingerprint;
      if (!session || session.organization_id!==identity.organizationId ||
          session.charging_device_id!==identity.id ||
          session.connector.connector_number!==payload.connectorId ||
          !['CHARGING','STOP_REQUESTED','COMPLETED'].includes(session.status) ||
          !session.protocol_transaction_id || original.meterWh!==meterWh ||
          session.charging_token?.token_uid_hash !== createHash('sha256').update(payload.idTag).digest('hex') ||
          (storedFingerprint!==requestFingerprint &&
            !await this.sameStartExceptTimestamp(identity,messageId,payload))) {
        throw new OcppLifecycleRejectedError('Start replay does not match the original transaction');
      }
      const transactionId = Number(session.protocol_transaction_id);
      if (!Number.isSafeInteger(transactionId)) throw new OcppLifecycleRejectedError('Invalid stored transaction ID');
      return { transactionId, idTagInfo: { status: 'Accepted' } };
    }
    const tokenHash=createHash('sha256').update(payload.idTag).digest('hex');
    const historical=await this.prisma.withPlatformTransaction(tx=>tx.chargingSessionEvent.findMany({
      where:{event_type:'TRANSACTION_STARTED',occurred_at:startedAt,
        event_data:{path:['meterWh'],equals:meterWh},
        charging_session:{charging_device_id:identity.id,
          organization_id:identity.organizationId,
          connector:{connector_number:payload.connectorId},
          charging_token:{token_uid_hash:tokenHash}}},
      select:{event_data:true,charging_session_id:true},take:2,
    }));
    if(historical.length){
      const outstanding=await this.matches(identity,{
        states:['START_REQUESTED'],connectorNumber:payload.connectorId,
      });
      if(historical.length!==1 || outstanding.length)
        throw new OcppLifecycleRejectedError('Ambiguous physical start replay');
      const data=historical[0]!.event_data as {requestFingerprint?:string};
      const original=await this.prisma.withPlatformTransaction(tx=>tx.chargingSession.findUnique({
        where:{id:historical[0]!.charging_session_id},
        select:{protocol_transaction_id:true,status:true},
      }));
      if(data.requestFingerprint!==requestFingerprint ||
          !original?.protocol_transaction_id ||
          !['CHARGING','STOP_REQUESTED','COMPLETED'].includes(original.status))
        throw new OcppLifecycleRejectedError('Conflicting physical start replay');
      const transactionId=Number(original.protocol_transaction_id);
      if(!Number.isSafeInteger(transactionId)||transactionId<1)
        throw new OcppLifecycleRejectedError('Invalid stored transaction ID');
      await this.devices?.recordTransaction(identity,'StartTransaction',messageId,payload);
      return {transactionId,idTagInfo:{status:'Accepted'}};
    }
    const pending=await this.matches(identity,{
      states:['START_REQUESTED'],connectorNumber:payload.connectorId,tokenHash});
    const late=pending.length===0;
    const session=this.one(late?await this.matches(identity,{
      states:['CANCELLED','FAILED'],connectorNumber:payload.connectorId,tokenHash,
      requireDispatchedStart:true}):pending);
    if (late) {
      if (!this.lateAuthorized(session,tokenHash,startedAt))
        throw new OcppLifecycleRejectedError('Delayed start evidence is not authorized');
      await this.transactions.stageLateStartIncident(identity,messageId,payload,
        session.id,session.connector_id);
      throw new LateStartReconciliationError(
        'Late physical start awaits connector reconciliation');
    }
    await this.verifyReportedReservation(identity,session,payload.reservationId);
    if (!await this.startAdmissionAllowed(identity, session)) {
      throw new OcppLifecycleRejectedError('Start not eligible for recovery');
    }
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
      connectionEpoch:identity.connectionEpoch,
      source: 'OCPP_1_6J', type: 'TRANSACTION_STARTED',
      protocolTransactionId: String(transactionId), meterWh, meterLocation:'Outlet',requestFingerprint,
    });
    await this.devices?.recordTransaction(identity,'StartTransaction',messageId,payload);
    return { transactionId, idTagInfo: { status: 'Accepted' } };
  }

  async stop16(identity: ChargerIdentity, messageId: string, payload: {
    transactionId: number; meterStop: number; timestamp: string;
    idTag?: string; reason?: string; transactionData?: unknown[];
  }): Promise<{idTagInfo?:{status:'Accepted'|'Invalid'}}> {
    const endedAt = timestamp(payload.timestamp);
    if (!Number.isSafeInteger(payload.transactionId) || payload.transactionId < 1) {
      throw new OcppLifecycleRejectedError('Invalid transaction ID');
    }
    const session = this.one(await this.matches(identity, {
      states: ['CHARGING', 'STOP_REQUESTED', 'COMPLETED', 'FAILED'],
      protocolTransactionId: String(payload.transactionId),
    }));
    if(session.status==='FAILED' &&
        session.failure_code!=='TEST_TERMINAL_EVIDENCE_UNAVAILABLE')
      throw new OcppLifecycleRejectedError('Failed transaction is not a quarantined test session');
    if (!session.authorization || !session.charging_token) {
      throw new OcppLifecycleRejectedError('Unowned transaction');
    }
    const stoppingTokenAccepted = payload.idTag === undefined ? undefined :
      session.charging_token.token_uid_hash ===
      createHash('sha256').update(payload.idTag).digest('hex');
    const response=stoppingTokenAccepted===undefined?{}:{
      idTagInfo:{status:stoppingTokenAccepted?'Accepted' as const:'Invalid' as const},
    };
    const startedAt=session.started_at;
    if(!startedAt||endedAt<startedAt)
      throw new UnmatchedChargingEvidenceError('End predates start','STOP_BEFORE_START');
    const requestFingerprint=canonicalOcppFingerprint(payload);
    if(session.status==='FAILED'){
      // An owner-quarantined test session may still deliver its real terminal
      // frame. Preserve the authenticated frame for operator review without
      // reopening the session, using its meter for billing, or creating an invoice.
      safeMeter(payload.meterStop);
      await this.devices?.recordTransaction(identity,'StopTransaction',messageId,payload,
        false,{...response,diagnosticReason:'QUARANTINED_TERMINAL_EVIDENCE'},'PENDING');
      await this.prisma.withPlatformTransaction(async tx=>{
        await fenceOcppEvidence(tx,identity.id,identity.connectionEpoch);
        await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtextextended(
          ${session.id+':quarantined-stop:'+messageId},0))) AS locked`;
        const event=await tx.chargerEvent.findFirst({where:{
          charging_device_id:identity.id,organization_id:identity.organizationId,
          action:'StopTransaction',message_id:messageId,direction:'IN',
        },select:{id:true}});
        if(!event)throw new OcppLifecycleRejectedError('Terminal evidence was not persisted');
        const prior=await tx.outboxEvent.findFirst({where:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
          event_type:'CHARGING_RECONCILIATION_REQUIRED',
          payload:{path:['messageId'],equals:messageId},
        },select:{id:true}});
        if(!prior)await tx.outboxEvent.create({data:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
          event_type:'CHARGING_RECONCILIATION_REQUIRED',occurred_at:new Date(),
          payload:{sessionId:session.id,chargerId:identity.id,connectorId:session.connector_id,
            eventId:event.id,messageId,reason:'QUARANTINED_TERMINAL_EVIDENCE',billingHeld:true},
        }});
      });
      return response;
    }
    const termination={
      eventKey:`${identity.id}:StopTransaction:${messageId}`,
      connectionEpoch:identity.connectionEpoch,
      sessionId:session.id,port:portOf(session),occurredAt:endedAt,
      source:'OCPP_1_6J',type:'TRANSACTION_ENDED',
      protocolTransactionId:String(payload.transactionId),requestFingerprint,
      ...(payload.reason?{reason:payload.reason}:{}),
    } as const;
    if(session.status==='COMPLETED'){
      const recorded=await this.prisma.withPlatformTransaction(tx=>tx.chargingSessionEvent.findFirst({where:{
        charging_session_id:session.id,event_type:'TRANSACTION_ENDED',source:'OCPP_1_6J',
      },select:{event_data:true,occurred_at:true}}));
      const original=recorded?.event_data as {requestFingerprint?:string;disputedMeter16?:string}|undefined;
      if(recorded&&original?.disputedMeter16){
        if(original.requestFingerprint!==requestFingerprint||+recorded.occurred_at!==+endedAt)
          throw new OcppLifecycleRejectedError('Conflicting completed transaction evidence');
        await this.devices?.recordTransaction(identity,'StopTransaction',messageId,payload,false,
          {...response,diagnosticReason:original.disputedMeter16});
        return response;
      }
    }
    try{
      const reportedStopWh = safeMeter(payload.meterStop);
      const connector=payload.transactionData?.length?await this.prisma.withPlatformTransaction(tx=>
        tx.connector.findUnique({where:{id:session.connector_id},select:{connector_number:true}})):null;
      if(payload.transactionData?.length&&!connector)
        throw new OcppLifecycleRejectedError('Stop transaction connector not found');
      const embedded=connector?normalizeMeterValues16({
        connectorId:connector.connector_number,transactionId:payload.transactionId,
        meterValue:payload.transactionData as Parameters<typeof normalizeMeterValues16>[0]['meterValue'],
      }).samples:[];
      const comparable=embedded.filter(sample=>(sample.location??'Outlet')==='Outlet');
      if(comparable.length && session.start_meter_wh===null)
        throw new InvalidMeterEvidenceError('Stop transaction has no verified opening register');
      const preciseStart=comparable.length?preciseBoundary16(comparable,'Started',startedAt,
        session.start_meter_wh!.floor().toString()):undefined;
      const preciseEnd=preciseBoundary16(comparable,'Ended',endedAt,reportedStopWh);
      const integerStop=!preciseEnd;
      const meterWh=preciseEnd?.meterWh.toString()??reportedStopWh;
      // With no explicit closing sample, price the two OCPP integer registers.
      // Keep an embedded opening or periodic sample as evidence, not a substitute register.
      const preciseMeter16=preciseEnd?{
        ...(preciseStart?{startWh:preciseStart.meterWh.toString(),startAt:preciseStart.reportedAt.toISOString()}:{}),
        endAt:preciseEnd.reportedAt.toISOString(),
      }:undefined;
      if(preciseStart&&preciseEnd&&(preciseStart.reportedAt>preciseEnd.reportedAt ||
          (preciseStart.location!==undefined&&preciseEnd.location!==undefined&&
            preciseStart.location!==preciseEnd.location)))
        throw new InvalidMeterEvidenceError('Embedded transaction boundaries conflict');
      if(comparable.some(sample=>sample.reportedAt<startedAt || sample.reportedAt>endedAt ||
          (integerStop?sample.meterWh.floor():sample.meterWh).gt(meterWh) ||
          (preciseStart && sample.meterWh.lt(preciseStart.meterWh))))
        throw new InvalidMeterEvidenceError('Stop transaction data conflicts with boundary');
      if (session.status === 'COMPLETED') {
        const {completed,original}=await this.prisma.withPlatformTransaction(async tx=>{
          const completed=await tx.chargingSession.findUnique({
            where:{id:session.id},select:{stopped_at:true,start_meter_wh:true,end_meter_wh:true},
          });
          const recorded=preciseStart||preciseEnd?await tx.chargingSessionEvent.findFirst({where:{
            charging_session_id:session.id,event_type:'TRANSACTION_ENDED',source:'OCPP_1_6J',
          },select:{event_data:true}}):null;
          const original=(recorded?.event_data as {preciseMeter16?:typeof preciseMeter16}|undefined)?.preciseMeter16;
          return {completed,original};
        });
        if (!completed?.stopped_at || completed.stopped_at.getTime() !== endedAt.getTime() ||
            completed.end_meter_wh?.toString() !== meterWh ||
            (preciseStart && (preciseEnd || original?.startAt) &&
              !completed.start_meter_wh?.eq(preciseStart.meterWh)) ||
            (original && (original.startAt!==preciseStart?.reportedAt.toISOString() ||
              original.endAt!==preciseEnd?.reportedAt.toISOString()))) {
          throw new OcppLifecycleRejectedError('Conflicting completed transaction evidence');
        }
        await this.devices?.recordTransaction(identity,'StopTransaction',messageId,payload);
        return response;
      }
      if(connector&&embedded.length){
        await this.transactions.recordMeterEvidence(identity,messageId,
          'StopTransaction',payload,{
            protocolTransactionId:String(payload.transactionId),
            connectorNumber:connector.connector_number,samples:embedded,
          });
      }
      await this.evidence.ingest({
        ...termination,meterWh,
        meterLocation:preciseEnd?.location??'Outlet',
        ...(integerStop?{integerMeterStop16:true as const}:{}),
        ...(preciseEnd?{meterMeasuredAt:preciseEnd.reportedAt}:{}),
        ...(preciseMeter16?{preciseMeter16}:{}),
      });
    }catch(error){
      // OCPP 1.6 §4.10 treats StopTransaction as notification of an end. An
      // authenticated, correlated end can close the session with billing held.
      // Lease, transaction, chronology and persistence failures still fail normally.
      const reason=error instanceof UnmatchedChargingEvidenceError?error.reasonCode:
        error instanceof ContradictoryMeterHistoryError?'METER_REGISTER_DECREASED':
        error instanceof InvalidMeterEvidenceError?'INVALID_EMBEDDED_METER':undefined;
      if(session.status==='COMPLETED'||!reason||reason==='STOP_BEFORE_START')throw error;
      const disputedMeter16=Number.isSafeInteger(payload.meterStop)&&payload.meterStop>=0?
        reason:'INVALID_STOP_METER';
      await this.evidence.ingest({...termination,disputedMeter16});
      await this.devices?.recordTransaction(identity,'StopTransaction',messageId,payload,false,
        {...response,diagnosticReason:disputedMeter16});
      return response;
    }
    await this.devices?.recordTransaction(identity,'StopTransaction',messageId,payload);
    return response;
  }

  private async replayPhysical201(identity:ChargerIdentity,messageId:string,
    payload:Parameters<typeof normalizeTransactionEvent201>[0],
    normalized:ReturnType<typeof normalizeTransactionEvent201>,
    fromPending=false,originalFingerprint?:string):
    Promise<{idTokenInfo?:{status:'Accepted'|'Invalid'}}|undefined>{
    const eventType=normalized.eventType==='Started'?'TRANSACTION_STARTED':'TRANSACTION_ENDED';
    const rows=await this.prisma.withPlatformTransaction(tx=>tx.chargingSessionEvent.findMany({
      where:{organization_id:identity.organizationId,source:'OCPP_2_0_1',event_type:eventType,
        charging_session:{charging_device_id:identity.id},
        AND:[{event_data:{path:['protocolTransactionId'],equals:normalized.transactionId}},
          {event_data:{path:['sequenceNumber'],equals:normalized.sequenceNumber}}]},
      select:{charging_session_id:true,event_data:true},take:2,
    }));
    if(!rows.length)return undefined;
    if(rows.length!==1)throw new OcppLifecycleRejectedError('Ambiguous physical transaction replay');
    const original=rows[0]!.event_data as {requestFingerprint?:string;
      protocolResponse?:{idTokenInfo?:{status:'Accepted'|'Invalid'}};
      protocolCallError?:string};
    if(original.requestFingerprint!==(originalFingerprint??canonicalOcppFingerprint(payload)) ||
        !original.protocolResponse)
      throw new OcppLifecycleRejectedError('Conflicting or incomplete physical replay');
    const session=await this.prisma.withPlatformTransaction(tx=>tx.chargingSession.findFirst({
      where:{id:rows[0]!.charging_session_id,organization_id:identity.organizationId,
        charging_device_id:identity.id,protocol_transaction_id:normalized.transactionId,
        ...(normalized.connectorNumber!==undefined||normalized.evseNumericId!==undefined?{
          connector:{
            ...(normalized.connectorNumber!==undefined?{connector_number:normalized.connectorNumber}:{}),
            ...(normalized.evseNumericId!==undefined?{evse:{evse_numeric_id:normalized.evseNumericId}}:{}),
          }}:{}),
      },select:{id:true},
    }));
    if(!session)throw new OcppLifecycleRejectedError('Physical replay port or ownership conflict');
    if(original.protocolCallError){
      await this.devices?.recordTransaction(identity,'TransactionEvent',messageId,payload,
        fromPending,{callError:{code:'PropertyConstraintViolation',
          description:'Request could not be processed'}},'REJECTED');
      throw new InvalidMeterEvidenceError(original.protocolCallError);
    }
    await this.devices?.recordTransaction(identity,'TransactionEvent',messageId,payload,
      fromPending,original.protocolResponse);
    return original.protocolResponse;
  }

  async event201(identity: ChargerIdentity, messageId: string, payload:
    Parameters<typeof normalizeTransactionEvent201>[0] & {
      idToken?: { idToken: string; type: string };
      offline?: boolean;
      reservationId?: number;
    }, fromPending=false, protectedAudit?:{
      canonicalFingerprint:string;tokenHash?:string;tokenType?:string;
    }): Promise<{idTokenInfo?:IdTokenInfo}> {
    const normalized = normalizeTransactionEvent201(payload);
    if (normalized.eventType === 'Updated') {
      throw new OcppLifecycleRejectedError('Updated handled by metering ingestion');
    }
    // The official OCPP 2.0.1 schema does not require EVSE, connector,
    // idToken or a meterValue on every Started/Ended event. Resolve only an
    // unambiguous pre-authorized persisted session; never create an orphan.
    const startedOrEndedAt = timestamp(payload.timestamp);
    let meterSample:ReturnType<typeof transactionBoundary201>;
    let boundaryError:InvalidMeterEvidenceError|undefined;
    try{
      meterSample=transactionBoundary201(normalized.samples,normalized.eventType,startedOrEndedAt);
    }catch(error){
      if(!(error instanceof InvalidMeterEvidenceError))throw error;
      boundaryError=error;
    }
    const replay=await this.replayPhysical201(identity,messageId,payload,normalized,
      fromPending,protectedAudit?.canonicalFingerprint);
    if(replay)return replay;
    let session: SessionMatch;
    if (normalized.eventType === 'Started') {
      // A queued start may recover a command the backend already dispatched.
      // Never bind a charger-local start to an undispatched session by port alone.
      if(payload.offline===true && normalized.remoteStartId===undefined && !payload.idToken)
        throw new OcppLifecycleRejectedError('Offline start lacks authorization correlation');
      const needsDispatch=payload.offline===true ||
        normalized.remoteStartId===undefined && !payload.idToken;
      let candidates = await this.matches(identity, {
        states:['START_REQUESTED'],
        connectorNumber: normalized.connectorNumber,
        evseNumericId: normalized.evseNumericId,
        ...(needsDispatch?{requireDispatchedStart:true,dispatchedBy:startedOrEndedAt}:{}),
        ...(normalized.remoteStartId !== undefined ? {remoteStartId:normalized.remoteStartId}:{}),
        ...(payload.idToken && normalized.remoteStartId===undefined ?
          {tokenHash:createHash('sha256').update(payload.idToken.idToken).digest('hex')}:{}),
      });
      if(!candidates.length && (normalized.remoteStartId!==undefined||payload.idToken))
        candidates=await this.matches(identity,{
          states:['CANCELLED','FAILED'],
          connectorNumber:normalized.connectorNumber,
          evseNumericId:normalized.evseNumericId,
          ...(normalized.remoteStartId!==undefined?
            {remoteStartId:normalized.remoteStartId}:{}),
          ...(payload.idToken?{tokenHash:createHash('sha256')
            .update(payload.idToken.idToken).digest('hex')}:{}),
          requireDispatchedStart:true,
          ...(payload.offline===true?{dispatchedBy:startedOrEndedAt}:{}),
        });
      session = this.one(candidates);
      const late=['CANCELLED','FAILED'].includes(session.status);
      if (late) {
        const tokenHash=payload.idToken ? createHash('sha256')
          .update(payload.idToken.idToken).digest('hex') : undefined;
        if (tokenHash && !this.lateAuthorized(session,tokenHash,startedOrEndedAt))
          throw new OcppLifecycleRejectedError('Delayed start evidence is not authorized');
        await this.transactions.stageLateStartIncident(identity,messageId,payload,
          session.id,session.connector_id);
        throw new LateStartReconciliationError(
          'Late physical start awaits connector reconciliation');
      }
      await this.verifyReportedReservation(identity,session,payload.reservationId);
      if (!await this.startAdmissionAllowed(identity, session)) {
        throw new OcppLifecycleRejectedError('Start not eligible for recovery');
      }
      const auth=session.authorization, credential=session.charging_token;
      const approved=!!auth && auth.status === 'AUTHORIZED' && !!auth.authorized_at &&
          auth.authorized_at <= startedOrEndedAt && auth.expires_at > startedOrEndedAt &&
          !!credential && credential.status === 'ACTIVE' &&
          (!credential.valid_from || credential.valid_from <= startedOrEndedAt) &&
          (!credential.valid_until || credential.valid_until > startedOrEndedAt);
      const matchingToken=!payload.idToken || this.authorized(session,
        {value:payload.idToken.idToken,type:payload.idToken.type},startedOrEndedAt);
      if((!approved || !matchingToken) && payload.idToken){
        const response={idTokenInfo:{status:'Invalid' as const}};
        await this.devices?.recordTransaction(identity,'TransactionEvent',messageId,payload,
          fromPending,response,'REJECTED');
        return response;
      }
      if (!auth || auth.status!=='AUTHORIZED' ||
          !auth.authorized_at ||
          auth.authorized_at > startedOrEndedAt || auth.expires_at <= startedOrEndedAt ||
          !credential || credential.status!=='ACTIVE' ||
          (credential.valid_from && credential.valid_from > startedOrEndedAt) ||
          (credential.valid_until && credential.valid_until <= startedOrEndedAt)) {
        throw new OcppLifecycleRejectedError('Transaction start is not authorized');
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
      if(meterSample && session.started_at &&
          meterSample.reportedAt.getTime()<session.started_at.getTime()-MAX_METER_CLOCK_SKEW_MS){
        boundaryError=new InvalidMeterEvidenceError('End boundary predates transaction start');
        meterSample=undefined;
      }
      if(meterSample && session.started_at && session.start_meter_wh){
        const openingAt=await this.prisma.withPlatformTransaction(tx=>
          persistedBoundaryMeasuredAt(tx,{
            sessionId:session.id,organizationId:session.organization_id,
            transactionId:normalized.transactionId,type:'TRANSACTION_STARTED',
            meterWh:session.start_meter_wh!,physicalAt:session.started_at!,
          }));
        if(!openingAt ||
          !boundarySamplesChronological(openingAt,meterSample.reportedAt)){
          boundaryError=new InvalidMeterEvidenceError('End boundary predates verified opening sample');
          meterSample=undefined;
        }
      }
    }
    const suppliedToken=payload.idToken && typeof payload.idToken==='object' &&
      typeof payload.idToken.idToken==='string' ? payload.idToken : undefined;
    const tokenStatus=protectedAudit?.tokenHash && protectedAudit.tokenType ?
      ['CANCELLED','FAILED'].includes(session.status)&&normalized.eventType==='Started'?
        this.lateAuthorized(session,protectedAudit.tokenHash,startedOrEndedAt):
        this.authorizedDigest(session,protectedAudit.tokenHash,protectedAudit.tokenType,
          startedOrEndedAt) : suppliedToken ?
      ['CANCELLED','FAILED'].includes(session.status)&&normalized.eventType==='Started'?
        this.lateAuthorized(session,createHash('sha256').update(suppliedToken.idToken)
          .digest('hex'),startedOrEndedAt):
        this.authorized(session,{value:suppliedToken.idToken,
          type:suppliedToken.type},startedOrEndedAt) : false;
    const suppliedHash = protectedAudit?.tokenHash ??
      (suppliedToken ? createHash('sha256').update(suppliedToken.idToken).digest('hex') : undefined);
    const response: { idTokenInfo?: IdTokenInfo } = suppliedHash === undefined ? {} : {
      idTokenInfo: ['CANCELLED','FAILED'].includes(session.status)
        ? { status: tokenStatus ? 'Accepted' as const : 'Invalid' as const }
        : await this.transactionTokenInfo(identity, session, suppliedHash, tokenStatus,
          startedOrEndedAt, { starting: normalized.eventType === 'Started',
            masterStop: normalized.eventType === 'Ended' && (payload as { transactionInfo?: { stoppedReason?: string } })
              .transactionInfo?.stoppedReason === 'MasterPass' }),
    };
    const evidence: ChargerEvidence = {
      eventKey: `${identity.id}:TransactionEvent:${messageId}`,
      connectionEpoch:identity.connectionEpoch,
      sessionId: session.id, port: portOf(session), occurredAt: startedOrEndedAt,
      source: 'OCPP_2_0_1',
      type: normalized.eventType === 'Started' ? 'TRANSACTION_STARTED' : 'TRANSACTION_ENDED',
      protocolTransactionId: normalized.transactionId,
      requestFingerprint:protectedAudit?.canonicalFingerprint ?? canonicalOcppFingerprint(payload),
      sequenceNumber:normalized.sequenceNumber,protocolResponse:response,
      telemetry:normalized.telemetry,
      ...(boundaryError?{protocolCallError:boundaryError.message}:{}),
      ...(meterSample ? {meterWh:meterSample.meterWh.toString()} : {}),
      ...(meterSample ? {meterMeasuredAt:meterSample.reportedAt} : {}),
      ...(meterSample ? {meterLocation:meterSample.location??'Outlet'} : {}),
    };
    try {
      await this.evidence.ingest(evidence);
    } catch (error) {
      if (error instanceof UnmatchedChargingEvidenceError) {
        throw new OcppLifecycleRejectedError(error.message);
      }
      throw error;
    }
    if(boundaryError){
      await this.devices?.recordTransaction(identity,'TransactionEvent',messageId,payload,
        fromPending,{callError:{code:'PropertyConstraintViolation',
          description:'Request could not be processed'}},'REJECTED');
      throw boundaryError;
    }
    await this.devices?.recordTransaction(identity,'TransactionEvent',messageId,payload,
      fromPending,response);
    return response;
  }
}
