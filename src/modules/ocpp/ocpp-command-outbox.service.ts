import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { OcppGatewayService } from './ocpp-gateway.service.js';
import { OcppCommandNotSentError, OcppCommandPreconditionError } from './ocpp-command-router.js';
import type { OcppVersion } from './schema-validator.js';
import { validOcpp16TransactionId } from './ocpp16-transaction-id.js';
import { organizationBillingSettings } from '../charging/billing-settings.js';
import { connectorStartEligible } from './connector-start-eligibility.js';
import { env } from '../../config/env.js';
import { commandKey, decryptToken, encryptToken, type EncryptionEnvelope } from './ocpp-command-encryption.js';
import { withDatabaseWorkload } from '../../database/database-admission.js';
import { OcppOperatorService } from './ocpp-operator.service.js';
import { canObserveStop16, isOperatorType, operatorTypes, stopObservationTypes } from './ocpp-operator-commands.js';
import { unsafeScheduledControlSessions } from './ocpp-scheduled-control.js';
import { lockDeviceLifecycle } from './device-lifecycle-lock.js';

export { decryptToken, encryptToken } from './ocpp-command-encryption.js';
export { UnsafeOcppCommandError } from './ocpp-command-encryption.js';
import { UnsafeOcppCommandError } from './ocpp-command-encryption.js';

type CommandKind = 'REMOTE_START' | 'REMOTE_STOP';
type PreparedCommand = {
  action: string;
  connectorNumber?: number;
  evseNumericId?: number;
  protocolTransactionId?: string;
  encryptedToken?: EncryptionEnvelope;
  tokenFingerprint?: string;
  remoteStartId?: number;
  deferredBilling?: boolean;
  connectionTimeoutSeconds?: number;
  connectionTimeoutVerifiedAt?: string;
  chargingProfile?:Prisma.InputJsonObject;
};

/**
 * Internal remote-start envelope for a deliberately deferred-billing session.
 * The raw charger credential never appears in HTTP responses or command JSON.
 */
export function prepareDeferredBillingStartCommand(input: {
  commandId: string; sessionId: string; version: OcppVersion; token: string;
  connectorNumber: number; evseNumericId: number | null; remoteStartId?: number;
}) {
  if (!/^[a-f0-9]{20}$/.test(input.token) || input.connectorNumber < 1 ||
      (input.version === '2.0.1' && (!input.evseNumericId || !input.remoteStartId))) {
    throw new UnsafeOcppCommandError('Invalid deferred-billing session command target');
  }
  return {
    action: input.version === '1.6J' ? 'RemoteStartTransaction' : 'RequestStartTransaction',
    connectorNumber: input.connectorNumber,
    ...(input.evseNumericId ? {evseNumericId:input.evseNumericId} : {}),
    ...(input.remoteStartId ? {remoteStartId:input.remoteStartId} : {}),
    tokenFingerprint: createHash('sha256').update(input.token).digest('hex'),
    encryptedToken: encryptToken(input.token, `${input.commandId}:${input.sessionId}`),
    deferredBilling: true,
  };
}

@Injectable()
export class OcppCommandOutbox {
  private readonly logger = new Logger(OcppCommandOutbox.name);
  private readonly dispatchingDevices=new Map<string, {stop:boolean;persistingResponse:boolean}>();

  private dispatchCapacity() {
    const limit=env.OCPP_MAX_CONCURRENT_CHARGERS;
    let wire=0, ordinaryWire=0, ordinaryTotal=0;
    for(const command of this.dispatchingDevices.values()){
      if(!command.stop)ordinaryTotal++;
      if(command.persistingResponse)continue;
      wire++;
      if(!command.stop)ordinaryWire++;
    }
    // Free the wire slot after a matched response. Keep the device owned
    // until persistence finishes, and bound the combined work independently.
    // Both budgets leave room for a Stop when ordinary work saturates them.
    return {
      total:Math.min(limit-wire,2*limit-this.dispatchingDevices.size),
      ordinary:Math.min(limit-1-ordinaryWire,2*limit-1-ordinaryTotal),
    };
  }
  constructor(private readonly prisma: PrismaService,
    private readonly gateway: OcppGatewayService,
    private readonly operator: OcppOperatorService) {}

  // Internal orchestration only. A public caller must never be permitted to
  // send arbitrary commands or supply arbitrary charger IDs.
  async enqueue(input: {
    sessionId: string;
    action: CommandKind;
    idempotencyKey: string;
    requestedByUserId: string;
    token?: string;
  }): Promise<string> {
    if (!/^[a-zA-Z0-9:_-]{8,120}$/.test(input.idempotencyKey)) {
      throw new UnsafeOcppCommandError('Invalid scoped idempotency key');
    }
    // Fail closed if the encryption key is missing (even for stop), so all
    // command envelopes use an unambiguous deployment security contract.
    commandKey();
    const now = new Date();
    return this.prisma.withPlatformTransaction(async (tx) => {
      // Serialize duplicate/competing command requests for the same session.
      await tx.$queryRaw`SELECT id FROM charging_sessions
        WHERE id = ${input.sessionId}::uuid FOR UPDATE`;
      const session = await tx.chargingSession.findUnique({ where: { id: input.sessionId },
        select: { id: true, organization_id: true, user_id: true, charging_device_id: true,
          connector_id: true, protocol_transaction_id: true, status: true,
          charging_token_id:true,authorization_id:true,
          },
      });
      if (!session || session.user_id !== input.requestedByUserId ||
          (input.action === 'REMOTE_START' ? session.status !== 'START_REQUESTED' :
            session.status !== 'STOP_REQUESTED')) {
        throw new UnsafeOcppCommandError('No owned session in the required command state');
      }
      const device = await tx.chargingDevice.findUnique({
        where: { id: session.charging_device_id },
        select: { protocol_version: true, commissioned_at: true, connection_status: true,
          security_profile: true, last_heartbeat_at: true,
          station: {select:{status:true,organization:{select:{status:true}}}},
        },
      });
      if (!device || !device.commissioned_at || device.security_profile !== 2 ||
          (input.action==='REMOTE_START' &&
            (device.station.status !== 'ACTIVE' || device.station.organization.status !== 'ACTIVE')) ||
          device.connection_status !== 'CONNECTED' || !device.last_heartbeat_at ||
          now.getTime() - device.last_heartbeat_at.getTime() > 180_000 ||
          (device.protocol_version !== '1.6J' && device.protocol_version !== '2.0.1')) {
        throw new UnsafeOcppCommandError('Charger not verified and ready');
      }
      const capability = await tx.chargerCapability.findFirst({ where: {
        charging_device_id: session.charging_device_id,
        capability_key: input.action === 'REMOTE_START' ? 'remoteStart' : 'remoteStop',
        is_supported: true, verified_at: { not: null },
      }, select: { id: true } });
      if (!capability) throw new UnsafeOcppCommandError('Remote command capability is not verified');
      const token=session.charging_token_id?await tx.chargingToken.findUnique({
        where:{id:session.charging_token_id},select:{token_uid_hash:true,status:true,
          valid_from:true,valid_until:true}}):null;
      const auth=session.authorization_id?await tx.chargingAuthorization.findUnique({
        where:{id:session.authorization_id},select:{status:true,authorized_at:true,
          expires_at:true}}):null;
      if (input.action === 'REMOTE_START') {
        const tokenFingerprint = input.token ?
          createHash('sha256').update(input.token).digest('hex') : '';
        if (!auth || auth.status !== 'AUTHORIZED' || !auth.authorized_at ||
            auth.authorized_at > now || auth.expires_at <= now ||
            !token || token.status !== 'ACTIVE' || token.token_uid_hash !== tokenFingerprint ||
            (token.valid_from && token.valid_from > now) ||
            (token.valid_until && token.valid_until <= now)) {
          throw new UnsafeOcppCommandError('Funding/authorization or registered token missing');
        }
        // An authorization token is not a payment authorization. Fail closed
        // until a provider-backed charging intent exists for this exact session.
        const intent = await tx.paymentIntent.findFirst({
          where: {
            charging_session_id: session.id, user_id: session.user_id,
            organization_id: session.organization_id, purpose: 'CHARGING',
            status: 'AUTHORIZED', expires_at: { gt: now },
          },
          select: { id: true, amount: true },
        });
        if (!intent || !(await tx.payment.findFirst({
          where: { payment_intent_id: intent.id, user_id: session.user_id,
            status: 'AUTHORIZED', authorized_at: { not: null },
            amount_authorized: { gte: intent.amount } },
          select: { id: true },
        }))) {
          throw new UnsafeOcppCommandError('Verified, unexpired payment hold is required');
        }
      } else if (!session.protocol_transaction_id) {
        throw new UnsafeOcppCommandError('Physical transaction ID required before stop');
      }
      const idempotency = `${input.action}:${input.idempotencyKey}`;
      const existing = await tx.chargerCommand.findFirst({ where: {
        charging_device_id: session.charging_device_id, idempotency_key: idempotency,
      }, select: { id:true,charging_session_id:true,command_type:true,command_payload:true } });
      if (existing) {
        const previous = existing.command_payload as Record<string, unknown>;
        const hash = input.token ? createHash('sha256').update(input.token).digest('hex') : undefined;
        if (existing.charging_session_id !== session.id || existing.command_type !== input.action ||
            (hash !== undefined && previous.tokenFingerprint !== hash)) {
          throw new UnsafeOcppCommandError('Idempotency key reused for different action or session');
        }
        return existing.id;
      }
      const other = await tx.chargerCommand.findFirst({ where: {
        charging_session_id: session.id, command_type: input.action,
        status: { in: ['PENDING', 'SENDING', 'ACKNOWLEDGED', 'UNKNOWN'] },
      }, select:{id:true} });
      if (other) throw new UnsafeOcppCommandError(
        'Another unresolved or acknowledged command already exists for this action and session');
      if (input.action === 'REMOTE_START' && device.protocol_version === '1.6J' &&
          (!input.token || input.token.length > 20)) {
        throw new UnsafeOcppCommandError('OCPP 1.6 remote token exceeds protocol limit');
      }
      const commandId = randomUUID();
      const version = device.protocol_version as OcppVersion;
      const payload: PreparedCommand = {
        action: version === '1.6J'
          ? (input.action === 'REMOTE_START' ? 'RemoteStartTransaction' : 'RemoteStopTransaction')
          : (input.action === 'REMOTE_START' ? 'RequestStartTransaction' : 'RequestStopTransaction'),
      };
      if (input.action === 'REMOTE_START') {
        const port=await tx.connector.findUnique({where:{id:session.connector_id},
          select:{connector_number:true,evse:{select:{evse_numeric_id:true}}}});
        if(!port)throw new UnsafeOcppCommandError('Session connector missing');
        payload.connectorNumber = port.connector_number;
        payload.evseNumericId = port.evse.evse_numeric_id ?? undefined;
        payload.tokenFingerprint = createHash('sha256').update(input.token!).digest('hex');
        payload.encryptedToken = encryptToken(input.token!, `${commandId}:${session.id}`);
        if (version === '2.0.1') {
          const number = await tx.$queryRaw<Array<{ id: number }>>`
            SELECT nextval('ocpp201_remote_start_id_seq')::integer AS id`;
          if (!number[0]?.id) throw new UnsafeOcppCommandError('Remote start identifier exhausted');
          payload.remoteStartId = number[0].id;
        }
      } else {
        payload.protocolTransactionId = session.protocol_transaction_id!;
        if (version === '1.6J' &&
            !validOcpp16TransactionId(session.protocol_transaction_id!)) {
          throw new UnsafeOcppCommandError('Invalid 1.6 physical transaction ID');
        }
      }
      await tx.chargerCommand.create({ data: {
        id: commandId, organization_id: session.organization_id,
        charging_device_id: session.charging_device_id,
        charging_session_id: session.id, command_type: input.action, protocol_version: version,
        command_payload: payload as unknown as Prisma.InputJsonValue,
        status: 'PENDING', idempotency_key: idempotency,
        requested_by_user_id: session.user_id, requested_at: now,
        expires_at: new Date(now.getTime() + 30_000),
      } });
      await tx.outboxEvent.create({ data: {
        aggregate_type: 'CHARGER_COMMAND', aggregate_id: commandId,
        event_type: 'CHARGER_COMMAND_QUEUED',
        payload: { commandId }, occurred_at: now,
      } });
      return commandId;
    });
  }

  /**
   * A worker dispatches only commands for chargers booted on THIS process.
   * Unknown outcomes are fenced and reconciled rather than replayed.
   */
  async drainLocalPending(limit = 16, waitForCompletion = true,
    onCapacityReleased?: () => void): Promise<number> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 64) {
      throw new RangeError('Worker batch size must be 1-64');
    }
    const localDeviceIds = this.gateway.readyLocalDeviceIds()
      .filter(id=>!this.dispatchingDevices.has(id));
    if (!localDeviceIds.length) return 0;
    const {total:available,ordinary}=this.dispatchCapacity();
    if (!waitForCompletion && available<=0) return 0;
    const devices=Prisma.join(localDeviceIds.map(id=>Prisma.sql`${id}::uuid`));
    const perDevice=waitForCompletion?Math.max(1,Math.ceil(limit/localDeviceIds.length)):1;
    const batchSize=waitForCompletion?limit:Math.min(limit,available);
    const normalSlots=waitForCompletion?limit:ordinary;
    const rows=await this.prisma.withPlatformTransaction(tx=>tx.$queryRaw<Array<{
      id:string;charging_device_id:string;protocol_version:string;command_type:string;
    }>>`WITH pending AS (
        SELECT c.id,c.charging_device_id,c.protocol_version,c.command_type,c.requested_at,
          row_number() OVER (PARTITION BY c.charging_device_id
            ORDER BY (c.command_type='REMOTE_STOP') DESC,c.requested_at,c.id) AS rn
        FROM charger_commands c
        JOIN charging_devices d ON d.id=c.charging_device_id
          AND d.organization_id=c.organization_id AND d.protocol_version=c.protocol_version
        JOIN stations st ON st.id=d.station_id AND st.organization_id=d.organization_id
        JOIN organizations org ON org.id=d.organization_id
        LEFT JOIN charging_sessions s ON s.id=c.charging_session_id
          AND s.charging_device_id=c.charging_device_id AND s.organization_id=c.organization_id
        LEFT JOIN reservations r ON r.id=CASE
          WHEN pg_input_is_valid(c.command_payload->>'reservationId','uuid')
            THEN (c.command_payload->>'reservationId')::uuid END
          AND r.charging_device_id=c.charging_device_id AND r.organization_id=c.organization_id
        WHERE c.status='PENDING' AND c.charging_device_id IN (${devices})
          AND (${normalSlots}>0 OR c.command_type='REMOTE_STOP')
          AND c.protocol_version IN ('1.6J','2.0.1')
          AND d.commissioned_at IS NOT NULL AND d.security_profile=2 AND d.connection_status='CONNECTED'
          AND c.requested_at<=statement_timestamp() AND c.expires_at>statement_timestamp()
          AND CASE
            WHEN NOT (c.command_payload ? 'sendNotBefore') THEN true
            WHEN pg_input_is_valid(c.command_payload->>'sendNotBefore','timestamptz')
              THEN (c.command_payload->>'sendNotBefore')::timestamptz<=statement_timestamp()
            ELSE false END
          AND (
            (c.command_type='REMOTE_START' AND s.status='START_REQUESTED'
              AND st.status='ACTIVE' AND org.status='ACTIVE'
              AND d.last_heartbeat_at>statement_timestamp()-interval '180 seconds')
            OR (c.command_type='REMOTE_STOP' AND s.status='STOP_REQUESTED'
              AND s.started_at IS NOT NULL AND s.stopped_at IS NULL
              AND s.protocol_transaction_id=c.command_payload->>'protocolTransactionId')
            OR (c.command_type='RESERVE' AND r.status='PENDING' AND r.ends_at>statement_timestamp()
              AND st.status='ACTIVE' AND org.status='ACTIVE')
            OR (c.command_type='CANCEL_RESERVATION' AND r.status IN ('CONFIRMED','NO_SHOW'))
            OR (c.command_type IN (${Prisma.join(operatorTypes)})
              AND st.status='ACTIVE' AND org.status='ACTIVE'
              AND ((c.command_type='OPERATOR_PROFILE_TX' AND s.status='CHARGING')
                OR (c.command_type<>'OPERATOR_PROFILE_TX' AND
                  CASE WHEN c.protocol_version='1.6J' AND c.command_type IN (${Prisma.join(stopObservationTypes)})
                      AND c.command_payload ? 'stopRecoverySessionId'
                    THEN ${canObserveStop16(Prisma.sql`d.id`,Prisma.sql`c.command_payload->>'stopRecoverySessionId'`,
                      Prisma.sql`c.command_payload->>'stopRecoveryPort'`)}
                    WHEN c.command_type IN ('OPERATOR_RESET','OPERATOR_AVAILABILITY')
                      AND c.command_payload->>'canSchedule'='true'
                    OR c.command_type='OPERATOR_TRIGGER' AND c.command_payload->>'observeTransaction'='true'
                    THEN NOT ${unsafeScheduledControlSessions(Prisma.sql`d.id`)}
                    ELSE NOT EXISTS (SELECT 1 FROM charging_sessions active
                      WHERE active.charging_device_id=d.id AND active.status IN ('PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED'))
                  END
              AND NOT EXISTS (SELECT 1 FROM reservations active
                WHERE active.charging_device_id=d.id AND active.status IN ('PENDING','CONFIRMED','ACTIVE')))))
          )
      ), last_work AS (
        SELECT charging_device_id,max(updated_at) AS processed_at
        FROM charger_commands WHERE status<>'PENDING'
          AND charging_device_id IN (${devices}) GROUP BY charging_device_id
      ), ranked AS (
        SELECT p.*,
          row_number() OVER (ORDER BY
            CASE WHEN p.requested_at<=statement_timestamp()-interval '2 seconds' THEN 0
              WHEN p.command_type='REMOTE_STOP' THEN 1 ELSE 2 END,
            CASE WHEN p.requested_at<=statement_timestamp()-interval '2 seconds'
              THEN p.requested_at END,
            w.processed_at NULLS FIRST,p.rn,p.requested_at,p.id) AS priority
        FROM pending p LEFT JOIN last_work w ON w.charging_device_id=p.charging_device_id
        WHERE p.rn<=${perDevice}
      ), limited AS (
        SELECT ranked.*,row_number() OVER (PARTITION BY (command_type='REMOTE_STOP')
          ORDER BY priority) AS class_rank FROM ranked
      )
      SELECT id,charging_device_id,protocol_version,command_type FROM limited
      WHERE command_type='REMOTE_STOP' OR class_rank<=${normalSlots}
      ORDER BY priority
      LIMIT ${batchSize}`);
    let total = 0;
    for (const row of rows) {
      if (total >= batchSize) break;
      const version = row.protocol_version as OcppVersion;
      const stop = row.command_type === 'REMOTE_STOP';
      const capacity=this.dispatchCapacity();
      if ((version === '1.6J' || version === '2.0.1') &&
          !this.dispatchingDevices.has(row.charging_device_id) &&
          capacity.total>0 && (stop || capacity.ordinary>0) &&
          this.gateway.isLocalChargerReady(row.charging_device_id, version)) {
        const slot={stop,persistingResponse:false};
        this.dispatchingDevices.set(row.charging_device_id, slot);
        let progressed = false;
        const dispatch=withDatabaseWorkload(stop?'stop':'dispatch', () => this.dispatch(row.id,()=>{
          slot.persistingResponse=true;
          if(!waitForCompletion)onCapacityReleased?.();
        }))
          .then(result => { progressed = result; }).finally(() => {
            this.dispatchingDevices.delete(row.charging_device_id);
            // An empty claim or temporary DB failure gets the polling fallback.
            if (progressed && !waitForCompletion) onCapacityReleased?.();
          });
        if(waitForCompletion)await dispatch;
        else void dispatch.catch((error:unknown)=>this.logger.error({
          message:'OCPP command dispatch task failed',commandId:row.id,
          chargerId:row.charging_device_id,
          errorType:error instanceof Error?error.name:'UnknownError',
        }));
        total++;
      }
    }
    return total;
  }

  /**
   * Claims a command *before* the network write. A crash between claim and
   * response leaves it in SENDING until reconcileExpired(), never auto-resends.
   */
  async dispatch(commandId: string, responseReceived?:()=>void): Promise<boolean> {
    const claim = await this.prisma.withPlatformTransaction(async (tx) => {
      const [row] = await tx.$queryRaw<Array<Prisma.ChargerCommandGetPayload<object>>>`
        SELECT * FROM charger_commands WHERE id = ${commandId}::uuid FOR UPDATE`;
      if (!row || row.status !== 'PENDING') return null;
      if (row.command_type==='RESERVE' || row.command_type==='CANCEL_RESERVATION')
        return {reservation:true} as const;
      if (isOperatorType(row.command_type)){
        if(!row.expires_at||row.expires_at<=new Date()||!this.gateway.isLocalChargerReady(
          row.charging_device_id,row.protocol_version as OcppVersion))return null;
        await tx.chargerCommand.update({where:{id:row.id},data:{status:'SENDING'}});
        return {reservation:false,row} as const;
      }
      if (!this.gateway.isLocalChargerReady(
        row.charging_device_id,row.protocol_version as OcppVersion)) return null;
      const now = new Date();
      if (row.expires_at && row.expires_at <= now) {
        await tx.chargerCommand.update({where:{id:row.id},data:{
          status:'UNKNOWN', error_code:'EXPIRED_BEFORE_SEND',
        }});
        await tx.outboxEvent.create({data:{
          aggregate_type:'CHARGER_COMMAND',aggregate_id:row.id,
          event_type:'OCPP_COMMAND_RECONCILIATION_REQUIRED',
          payload:{commandId:row.id,reason:'EXPIRED_BEFORE_SEND'},occurred_at:now,
        }});
        return null;
      }
      const session = row.charging_session_id ? await tx.chargingSession.findUnique({
        where:{id:row.charging_session_id},
        select:{status:true,protocol_transaction_id:true,organization_id:true,
          connector_id:true,reservation_id:true,charging_token_id:true,
          authorization_id:true,
        },
      }) : null;
      const payload = row.command_payload as PreparedCommand;
      const active = !!session &&
        session.organization_id === row.organization_id &&
        (row.command_type === 'REMOTE_START' ? session.status === 'START_REQUESTED' :
          session.status === 'STOP_REQUESTED' &&
          session.protocol_transaction_id === payload.protocolTransactionId);
      if (!active || !this.gateway.isLocalChargerReady(
        row.charging_device_id, row.protocol_version as OcppVersion)) {
        // State change or socket replacement before claim: never send.
        await tx.chargerCommand.update({where:{id:row.id},data:{
          status:'REJECTED',error_code:'COMMAND_PRECONDITION_CHANGED',
        }});
        return null;
      }
      if (row.command_type === 'REMOTE_START') {
        const port=session?.connector_id ? await tx.connector.findUnique({where:{id:session.connector_id},
            select:{id:true,evse_id:true,charging_device_id:true,connector_number:true,
              current_status:true,last_status_at:true,
              evse:{select:{status:true,evse_numeric_id:true}}}}) : null;
        const device=await tx.chargingDevice.findUnique({where:{id:row.charging_device_id},
            select:{last_connected_at:true,last_heartbeat_at:true,
              station:{select:{status:true,organization:{select:{status:true}}}}}});
        if (!port || !device || device.station.status!=='ACTIVE' ||
            device.station.organization.status!=='ACTIVE' ||
            !device.last_heartbeat_at ||
            now.getTime()-device.last_heartbeat_at.getTime()>180_000 ||
            !await connectorStartEligible(tx,port,
          row.protocol_version,!!session?.reservation_id,device.last_connected_at)) {
          await tx.chargerCommand.update({where:{id:row.id},data:{
            status:'REJECTED',error_code:'COMMAND_PRECONDITION_CHANGED',
          }});
          return null;
        }
        const token=session?.charging_token_id?await tx.chargingToken.findUnique({
          where:{id:session.charging_token_id},select:{token_uid_hash:true,status:true,
            valid_from:true,valid_until:true}}):null;
        const auth=session?.authorization_id?await tx.chargingAuthorization.findUnique({
          where:{id:session.authorization_id},select:{status:true,authorized_at:true,
            expires_at:true}}):null;
        const tokenFingerprint=payload.tokenFingerprint;
        if (!token || token.status !== 'ACTIVE' ||
            token.token_uid_hash !== tokenFingerprint ||
            (token.valid_from && token.valid_from > now) ||
            (token.valid_until && token.valid_until <= now) ||
            !auth || auth.status !== 'AUTHORIZED' ||
            !auth.authorized_at || auth.authorized_at > now || auth.expires_at <= now) {
          await tx.chargerCommand.update({where:{id:row.id},data:{
            status:'REJECTED',error_code:'AUTHORIZATION_NO_LONGER_VALID',
          }});
          return null;
        }
        if (payload.deferredBilling === true) {
          // Charging usage is billable later. Require an immutable tariff before
          // energizing, but do not misrepresent this as card authorization.
          const settings = await organizationBillingSettings(tx,row.organization_id);
          const approved = settings.deferredBillingEnabled &&
            !!(await tx.sessionTariffSnapshot.findUnique({
              where:{charging_session_id:row.charging_session_id!},
              select:{id:true},
            }));
          if (!approved) {
            await tx.chargerCommand.update({where:{id:row.id},data:{
              status:'REJECTED',error_code:'DEFERRED_BILLING_SNAPSHOT_MISSING',
            }});
            return null;
          }
        } else {
          const intent = await tx.paymentIntent.findFirst({
            where:{charging_session_id:row.charging_session_id!,purpose:'CHARGING',
              organization_id:row.organization_id,status:'AUTHORIZED',
              expires_at:{gt:now}},
            select:{id:true,amount:true},
          });
          const funded = intent && await tx.payment.findFirst({
            where:{payment_intent_id:intent.id,status:'AUTHORIZED',
              authorized_at:{not:null},amount_authorized:{gte:intent.amount}},
            select:{id:true},
          });
          if (!funded) {
            await tx.chargerCommand.update({where:{id:row.id},data:{
              status:'REJECTED',error_code:'FUNDING_HOLD_NO_LONGER_VALID',
            }});
            return null;
          }
  
        }
      }
      await tx.chargerCommand.update({where:{id:row.id},data:{
        status:'SENDING', sent_at:null,
      }});
      return {reservation:false,row} as const;
    });
    if (!claim) return false;
    if (claim.reservation) return this.dispatchReservation(commandId,responseReceived);
    const command=claim.row;
    if(isOperatorType(command.command_type))return this.operator.dispatch(command,this.gateway,responseReceived);
    const claimCommittedAtMs=Date.now();
    const payload = command.command_payload as PreparedCommand;
    const version = command.protocol_version as OcppVersion;
    let gatewayInvoked=false;
    try {
      let outbound: Record<string, unknown>;
      if (command.command_type === 'REMOTE_START') {
        if (!payload.encryptedToken || !command.charging_session_id) {
          throw new UnsafeOcppCommandError('Missing encrypted token');
        }
        const token = decryptToken(payload.encryptedToken,
          `${command.id}:${command.charging_session_id}`);
        outbound = version === '1.6J'
          ? {idTag:token,connectorId:payload.connectorNumber,
            ...(payload.chargingProfile?{chargingProfile:payload.chargingProfile}:{})}
          : {idToken:{idToken:token,type:'Central'},remoteStartId:payload.remoteStartId,
              evseId:payload.evseNumericId};
      } else {
        outbound = version === '1.6J'
          ? {transactionId:Number(payload.protocolTransactionId)}
          : {transactionId:payload.protocolTransactionId};
      }
      if (!await this.gateway.isLocalLeaseValid(command.charging_device_id, version, false)) {
        throw new UnsafeOcppCommandError('Local charger ownership lost before dispatch');
      }
      const profileUntil=version==='1.6J'&&payload.chargingProfile?.validTo;
      const profileDeadline=typeof profileUntil==='string'?Date.parse(profileUntil):Infinity;
      const deadline=Math.min(command.expires_at?.getTime()??0,profileDeadline);
      const dispatchTimeout=Math.min(15_000,deadline-Date.now());
      if(dispatchTimeout<50)throw new OcppCommandNotSentError(
        'Charger command expired before socket dispatch');
      gatewayInvoked=true;
      const result = await this.gateway.sendCommand(
        command.charging_device_id, version, payload.action, outbound, dispatchTimeout,
        {commandId:command.id,sessionId:command.charging_session_id??undefined,
          requestedAtMs:command.requested_at.getTime(),claimCommittedAtMs,
          dispatchDeadlineMs:deadline});
      responseReceived?.();
      const accepted = result.status === 'Accepted';
      await this.prisma.withPlatformTransaction(async (tx) => {
        // Pending-start deadlines and status receipt chronology use the DB
        // clock. An application/DB clock offset must not make an early status
        // appear to arrive after the charger timeout.
        await tx.$executeRaw`
          UPDATE charger_commands SET status=${accepted?'ACKNOWLEDGED':'REJECTED'},
            acknowledged_at=clock_timestamp(),updated_at=clock_timestamp(),
            error_code=CASE WHEN ${accepted} THEN error_code ELSE 'CHARGER_REJECTED' END
          WHERE id=${command.id}::uuid AND status='SENDING'`;
      });
    } catch (error) {
      const neverSent=!gatewayInvoked || error instanceof OcppCommandNotSentError;
      const precondition=command.command_type==='REMOTE_STOP' &&
        error instanceof OcppCommandPreconditionError;
      const reason=precondition?'COMMAND_PRECONDITION_CHANGED':
        neverSent?'EXPIRED_BEFORE_SEND':'COMMAND_OUTCOME_UNKNOWN';
      this.logger.warn({message:neverSent?'Remote charger command was not sent':
        'Remote charger command outcome requires reconciliation',
        chargerId:command.charging_device_id,commandId:command.id,
        sessionId:command.charging_session_id,action:payload.action,
        errorCode:reason,
        errorType:error instanceof Error?error.name:'UnknownError'});
      await this.prisma.withPlatformTransaction(async (tx) => {
        const updated = await tx.chargerCommand.updateMany({
          where:{id:command.id,status:'SENDING'},data:{
            status:precondition?'REJECTED':'UNKNOWN', error_code:reason,
            ...(neverSent?{sent_at:null}:{}),
          },
        });
        if (updated.count && !precondition) {
          await tx.outboxEvent.create({data:{
            aggregate_type:'CHARGER_COMMAND',aggregate_id:command.id,
            event_type:'OCPP_COMMAND_RECONCILIATION_REQUIRED',
            payload:{commandId:command.id,reason},
            occurred_at:new Date(),
          }});
        }
      });
    }
    return true;
  }

  /** Reservation commands reuse the existing encrypted command/outbox model.
   * ReserveNow is sent only close to booking start; future bookings must never
   * block a physical EVSE days in advance. Unknown outcomes never confirm.
   */
  private async dispatchReservation(commandId:string,responseReceived?:()=>void):Promise<boolean>{
    const row=await this.prisma.withPlatformTransaction(tx=>tx.chargerCommand.findUnique({
      where:{id:commandId},select:{id:true,charging_device_id:true,organization_id:true,
        command_type:true,command_payload:true,protocol_version:true,status:true,
        requested_at:true,expires_at:true},
    }));
    if(!row || row.status!=='PENDING')return false;
    const payload=row.command_payload as {
      reservationId:string;ocppReservationId:number;action:string;
      connectorNumber:number;evseNumericId:number|null;encryptedToken?:EncryptionEnvelope;
      expiresAt:string;sendNotBefore?:string;
    };
    if (!payload.reservationId || !['RESERVE','CANCEL_RESERVATION'].includes(row.command_type) ||
        payload.sendNotBefore && new Date(payload.sendNotBefore)>new Date())return false;
    const version=row.protocol_version as OcppVersion;
    if (!this.gateway.isLocalChargerReady(row.charging_device_id,version) ||
        !await this.gateway.isLocalLeaseValid(row.charging_device_id,version))return false;
    const claimed=await this.prisma.withPlatformTransaction(async tx=>{
      await lockDeviceLifecycle(tx,row.charging_device_id);
      await tx.$queryRaw`SELECT id FROM reservations WHERE id=${payload.reservationId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM charger_commands WHERE id=${commandId}::uuid FOR UPDATE`;
      const current=await tx.chargerCommand.findUnique({where:{id:commandId},
        select:{status:true}});
      const reservation=await tx.reservation.findUnique({
        where:{id:payload.reservationId},select:{status:true,ends_at:true}});
      if(row.command_type==='RESERVE'){
        const capabilities=await tx.chargerCapability.count({where:{
          charging_device_id:row.charging_device_id,
          capability_key:{in:['remoteStart','remoteStop','reserveNow','cancelReservation']},
          is_supported:true,verified_at:{not:null},
        }});
        const removed=await tx.reservationEvent.findFirst({where:{
          reservation_id:payload.reservationId,event_type:{in:[
            'CHARGER_RESERVATION_REMOVED','CHARGER_RESERVATION_EXPIRED']},
        },select:{id:true}});
        const device=await tx.chargingDevice.findUnique({where:{id:row.charging_device_id},
          select:{station:{select:{status:true,organization:{select:{status:true}}}}}});
        if(capabilities!==4 || removed || !device || device.station.status!=='ACTIVE' ||
            device.station.organization.status!=='ACTIVE'){
          await tx.chargerCommand.updateMany({where:{id:commandId,status:'PENDING'},
            data:{status:'REJECTED',error_code:'COMMAND_PRECONDITION_CHANGED'}});
          return false;
        }
      }
      if(current?.status!=='PENDING' || !reservation ||
          (row.command_type==='RESERVE' ? reservation.status!=='PENDING' ||
            reservation.ends_at<=new Date() : !['CONFIRMED','NO_SHOW'].includes(reservation.status)))return false;
      await tx.chargerCommand.update({where:{id:commandId},data:{
        status:'SENDING',sent_at:row.command_type==='RESERVE'?null:new Date(),
      }});
      return reservation.ends_at;
    });
    if(!claimed)return false;
    let gatewayInvoked=false;
    try{
      let wire:Record<string,unknown>;
      if(row.command_type==='RESERVE'){
        if(!payload.encryptedToken)throw new UnsafeOcppCommandError('Reservation token missing');
        const token=decryptToken(payload.encryptedToken,
          `${commandId}:${payload.reservationId}`);
        wire=version==='1.6J'?
          {connectorId:payload.connectorNumber,expiryDate:payload.expiresAt,
            idTag:token,reservationId:payload.ocppReservationId}:
          {id:payload.ocppReservationId,expiryDateTime:payload.expiresAt,
            idToken:{idToken:token,type:'Central'},
            ...(payload.evseNumericId?{evseId:payload.evseNumericId}:{})};
      }else{
        wire={reservationId:payload.ocppReservationId};
      }
      const remaining=row.expires_at?.getTime()??0;
      const reserveDeadline=row.command_type==='RESERVE'?
        Math.min(remaining,claimed.getTime()):remaining;
      const dispatchTimeout=row.command_type==='RESERVE'?
        Math.min(15_000,reserveDeadline-Date.now()):15_000;
      if(dispatchTimeout<50)throw new OcppCommandNotSentError(
        'Reservation command expired before socket dispatch');
      gatewayInvoked=true;
      const result=await this.gateway.sendCommand(row.charging_device_id,version,
        payload.action,wire,dispatchTimeout,{commandId,
          ...(row.command_type==='RESERVE'?{dispatchDeadlineMs:reserveDeadline}:{})});
      responseReceived?.();
      const accepted=result.status==='Accepted';
      await this.prisma.withPlatformTransaction(async tx=>{
        await lockDeviceLifecycle(tx,row.charging_device_id);
        await tx.$queryRaw`SELECT id FROM reservations WHERE id=${payload.reservationId}::uuid FOR UPDATE`;
        const reservation=await tx.reservation.findUnique({
          where:{id:payload.reservationId},
          select:{id:true,user_id:true,organization_id:true,status:true,
            station_id:true,ends_at:true,reservation_fee:true,currency:true,policy_snapshot:true},
        });
        const updated=await tx.chargerCommand.updateMany({
          where:{id:commandId,status:'SENDING'},data:{
            status:accepted?'ACKNOWLEDGED':'REJECTED',
            acknowledged_at:new Date(),...(accepted?{}:{error_code:'CHARGER_REJECTED'}),
          },
        });
        if(!updated.count || !reservation)return;
        const booking=row.command_type==='RESERVE';
        const stationChange=await tx.reservationEvent.findFirst({where:{
          reservation_id:reservation.id,event_type:{in:[
            'CHARGER_RESERVATION_REMOVED','CHARGER_RESERVATION_EXPIRED']},
        },select:{id:true}});
        const capabilities=booking && accepted ? await tx.chargerCapability.count({where:{
          charging_device_id:row.charging_device_id,
          capability_key:{in:['remoteStart','remoteStop','reserveNow','cancelReservation']},
          is_supported:true,verified_at:{not:null},
        }}):4;
        const [{replyAt}]=await tx.$queryRaw<Array<{replyAt:Date}>>`
          SELECT clock_timestamp() AS "replyAt"`;
        const tokenId=(reservation.policy_snapshot as {chargingTokenId?:unknown}).chargingTokenId;
        const token=booking&&accepted&&typeof tokenId==='string'?
          await tx.chargingToken.findUnique({where:{id:tokenId},select:{
            user_id:true,issuer_organization_id:true,status:true,valid_from:true,valid_until:true}}):null;
        const station=booking&&accepted?await tx.station.findUnique({
          where:{id:reservation.station_id},select:{status:true,
            organization:{select:{status:true}}}}):null;
        const customerEligible=!booking||!accepted||!!token&&
          token.user_id===reservation.user_id&&
          token.issuer_organization_id===reservation.organization_id&&
          token.status==='ACTIVE'&&(!token.valid_from||token.valid_from<=replyAt)&&
          (!token.valid_until||token.valid_until>replyAt)&&
          station?.status==='ACTIVE'&&station.organization.status==='ACTIVE';
        const withinWindow=reservation.ends_at>replyAt;
        const mayTransition=booking ? reservation.status==='PENDING' &&
          !stationChange && (!accepted || capabilities===4&&withinWindow&&customerEligible) :
          ['CONFIRMED','NO_SHOW'].includes(reservation.status) && !stationChange;
        if(!mayTransition){
          if(booking && accepted && reservation.status==='PENDING' && !stationChange)
            await tx.reservationEvent.create({data:{reservation_id:reservation.id,
              event_type:'CHARGER_REPLY_UNRESOLVED',previous_status:'PENDING',
              new_status:'PENDING',event_data:{commandId,reason:!withinWindow?
                'WINDOW_ENDED_BEFORE_ACCEPTANCE':capabilities!==4?'CAPABILITY_CHANGED':
                'CUSTOMER_ELIGIBILITY_CHANGED'},
              occurred_at:new Date()}});
          if(!stationChange)await tx.outboxEvent.create({data:{aggregate_type:'RESERVATION',
            aggregate_id:reservation.id,event_type:'RESERVATION_RECONCILIATION_REQUIRED',
            payload:{reservationId:reservation.id,commandId,
              reason:!withinWindow?'WINDOW_ENDED_BEFORE_ACCEPTANCE':
                capabilities!==4?'CAPABILITY_CHANGED':!customerEligible?
                  'CUSTOMER_ELIGIBILITY_CHANGED':'TERMINAL_BOOKING_PRECEDES_REPLY'},
            occurred_at:new Date()}});
          return;
        }
        const expected=booking?'PENDING':reservation.status;
        const next=booking?(accepted?'CONFIRMED':'EXPIRED'):
          (reservation.status==='NO_SHOW'?'NO_SHOW':accepted?'CANCELLED':'CONFIRMED');
        await tx.reservation.update({where:{id:reservation.id},data:{
          status:next,...(!booking && accepted && expected==='CONFIRMED'?
            {cancelled_at:new Date(),cancellation_reason:'CUSTOMER'}:{})
        }});
        if(booking && !accepted || !booking && accepted){
          const tokenId=(reservation.policy_snapshot as
            {chargingTokenId?:string}).chargingTokenId;
          if(tokenId)await tx.chargingToken.updateMany({
            where:{id:tokenId,status:'ACTIVE'},data:{status:'REVOKED'},
          });
        }
        await tx.reservationEvent.create({data:{
          reservation_id:reservation.id,
          event_type:booking?(accepted?'CHARGER_ACCEPTED':'CHARGER_REJECTED'):
            (accepted?'CANCELLATION_ACCEPTED':'CANCELLATION_REJECTED'),
          previous_status:expected,new_status:next,
          event_data:{commandId,ocppReservationId:payload.ocppReservationId},
          occurred_at:new Date(),
        }});
        if(booking && accepted && reservation.reservation_fee.gt(0)){
          // One reservation fee invoice. Existing invoices_reservation_uq
          // provides a second database-level idempotency boundary.
          const existing=await tx.invoice.findFirst({
            where:{reservation_id:reservation.id},select:{id:true}});
          if(!existing){
            const supplier=await tx.organization.findUnique({
              where:{id:reservation.organization_id},
              select:{name:true,legal_name:true}});
            if(!supplier)throw new Error('Reservation invoice supplier missing');
            const invoice=await tx.invoice.create({data:{
              organization_id:reservation.organization_id,user_id:reservation.user_id,
              reservation_id:reservation.id,
              invoice_number:`RES-${reservation.id}`,
              currency:reservation.currency,
              subtotal:reservation.reservation_fee,tax_total:0,
              grand_total:reservation.reservation_fee,status:'DRAFT',
              billing_snapshot:{
                source:'RESERVATION',
                legal:{supplierName:supplier.legal_name??supplier.name},
                policy:reservation.policy_snapshot,taxRatePercent:0},
            }});
            await tx.invoiceItem.create({data:{
              invoice_id:invoice.id,description:'Reservation fee',item_type:'RESERVATION',
              quantity:1,unit_price:reservation.reservation_fee,tax_rate:0,
              tax_amount:0,line_total:reservation.reservation_fee,
            }});
            // Existing RLS permits invoice_items insertion ONLY while the
            // parent invoice is DRAFT. Issue atomically after lines exist.
            await tx.invoice.update({where:{id:invoice.id},data:{
              status:'ISSUED',issued_at:new Date(),
            }});
            await tx.outboxEvent.create({data:{
              aggregate_type:'INVOICE',aggregate_id:invoice.id,
              event_type:'RESERVATION_INVOICE_ISSUED',
              payload:{reservationId:reservation.id,invoiceId:invoice.id},
              occurred_at:new Date(),
            }});
          }
        }
        if(!booking && accepted && reservation.status==='CONFIRMED'){
          const policy=reservation.policy_snapshot as {lateCancellationFee?:string;
            cancellationCutoffMinutes?:number;startsAt?:string};
          const invoice=await tx.invoice.findFirst({
            where:{reservation_id:reservation.id,status:{in:['ISSUED','PARTIALLY_PAID']}},
            select:{id:true,grand_total:true,currency:true}});
          if(invoice){
            const now=new Date(),cutoff=Number(policy.cancellationCutoffMinutes??0);
            // The policy depends on the customer's FIRST durable cancellation
            // request, not the charger's eventual response (or a later retry).
            const originalRequest=await tx.reservationEvent.findFirst({where:{
              reservation_id:reservation.id,event_type:'CANCELLATION_REQUESTED',
            },select:{occurred_at:true},orderBy:[{occurred_at:'asc'},{id:'asc'}]});
            const requestedAt=originalRequest?.occurred_at??row.requested_at;
            const onTime=!policy.startsAt ||
              requestedAt.getTime()<=new Date(policy.startsAt).getTime()-cutoff*60_000;
            const retained=onTime?new Prisma.Decimal(0):
              Prisma.Decimal.min(invoice.grand_total,
                new Prisma.Decimal(policy.lateCancellationFee??'0'));
            const credit=invoice.grand_total.minus(retained);
            if(credit.gt(0)&&!(await tx.creditNote.findFirst({
              where:{invoice_id:invoice.id},select:{id:true}}))){
              await tx.creditNote.create({data:{
                invoice_id:invoice.id,credit_note_number:`RES-CN-${reservation.id}`,
                amount:credit,currency:invoice.currency,
                reason:onTime?'Timely reservation cancellation':'Late cancellation adjustment',
                issued_at:now,
              }});
            }
          }
        }
        await tx.outboxEvent.create({data:{
          aggregate_type:'RESERVATION',aggregate_id:reservation.id,
          event_type:booking?(accepted?'RESERVATION_CONFIRMED':'RESERVATION_REJECTED'):
            (accepted?'RESERVATION_CANCELLED':'RESERVATION_CANCEL_REJECTED'),
          payload:{reservationId:reservation.id,commandId},occurred_at:new Date(),
        }});
      });
    }catch(error){
      const neverSent=!gatewayInvoked || error instanceof OcppCommandNotSentError;
      this.logger.warn({message:neverSent?'Reservation command was not sent':
        'Reservation command outcome uncertain',
        chargerId:row.charging_device_id,commandId,action:payload.action,
        errorCode:neverSent?'EXPIRED_BEFORE_SEND':'COMMAND_OUTCOME_UNKNOWN',
        errorType:error instanceof Error?error.name:'UnknownError'});
      await this.prisma.withPlatformTransaction(async tx=>{
        const updated=await tx.chargerCommand.updateMany({
          where:{id:commandId,status:'SENDING'},
          data:{status:'UNKNOWN',error_code:neverSent?'EXPIRED_BEFORE_SEND':'COMMAND_OUTCOME_UNKNOWN',
            ...(neverSent?{sent_at:null}:{})},
        });
        if(updated.count)await tx.outboxEvent.create({data:{
          aggregate_type:'CHARGER_COMMAND',aggregate_id:commandId,
          event_type:'OCPP_COMMAND_RECONCILIATION_REQUIRED',
          payload:{commandId,reservationId:payload.reservationId,
            reason:neverSent?'EXPIRED_BEFORE_SEND':'RESERVATION_COMMAND_OUTCOME_UNKNOWN'},
          occurred_at:new Date(),
        }});
      });
    }
    return true;
  }

  async reconcileExpired(): Promise<number> {
    return this.prisma.withPlatformTransaction(async (tx) => {
      const now = new Date();
      const staleSendingBefore = new Date(now.getTime()-60_000);
      const stale = await tx.chargerCommand.findMany({
        where: {OR:[
          {status:'SENDING',sent_at:{lt:staleSendingBefore}},
          {status:'SENDING',sent_at:null,updated_at:{lt:staleSendingBefore}},
          {status:'PENDING',expires_at:{lt:now}},
        ]},
        orderBy:[{requested_at:'asc'},{id:'asc'}],
        take:100,select:{id:true,status:true,sent_at:true,charging_device_id:true,
          charging_session_id:true,command_type:true,command_payload:true},
      });
      for (const row of stale) {
        const neverSent=row.sent_at===null;
        // PostgreSQL dispatch markers have microsecond precision. Recheck
        // the age and sent/unsent class in SQL rather than equating a marker
        // to the millisecond Date returned by the driver.
        const stillStale:Prisma.ChargerCommandWhereInput=row.status==='PENDING'
          ? {expires_at:{lt:now},sent_at:neverSent?null:{not:null}}
          : neverSent
            ? {sent_at:null,updated_at:{lt:staleSendingBefore}}
            : {sent_at:{lt:staleSendingBefore}};
        const updated = await tx.chargerCommand.updateMany({
          where:{id:row.id,status:row.status,...stillStale},data:{
            status:neverSent&&isOperatorType(row.command_type)?'REJECTED':'UNKNOWN',
            ...(neverSent&&isOperatorType(row.command_type)?{completed_at:now}:{}),
            error_code:neverSent?'EXPIRED_BEFORE_SEND':'SENDING_STALE'},
        });
        if(updated.count&&neverSent&&row.command_type==='OPERATOR_ROTATE'){
          const staged=(row.command_payload as {credentialId?:string}).credentialId;
          if(staged)await tx.chargerCredential.updateMany({where:{id:staged,
            charging_device_id:row.charging_device_id,revoked_at:null},data:{revoked_at:now}});
        }
        if (updated.count) this.logger.warn({
          message:'OCPP command expired without a resolved dispatch outcome',
          chargerId:row.charging_device_id,commandId:row.id,
          sessionId:row.charging_session_id,commandType:row.command_type,
          errorCode:neverSent?'EXPIRED_BEFORE_SEND':'SENDING_STALE'});
        if (updated.count) await tx.outboxEvent.create({data:{
          aggregate_type:'CHARGER_COMMAND',aggregate_id:row.id,
          event_type:'OCPP_COMMAND_RECONCILIATION_REQUIRED',
          payload:{commandId:row.id,reason:neverSent?
            'EXPIRED_BEFORE_SEND':'SENDING_STALE'},occurred_at:now,
        }});
      }
      return stale.length;
    });
  }
}
