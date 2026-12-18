import { createHash } from 'node:crypto';
import { CUSTOMER_INFO_MAX_REPORT_EVENTS, customerReportSeqInRange } from './ocpp-customer-information.js';
import { Injectable } from '@nestjs/common';
import { performance } from 'node:perf_hooks';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { ChargerIdentity } from './ocpp.types.js';
import type { StatusEvidence } from './status-evidence.js';
import { InvalidStatusEvidenceError } from './status-evidence.js';
import { bindSignedMeterAudit, canonicalOcppFingerprint, sanitizedOcppAudit } from './ocpp-audit.js';
import { hasSignedMeterEnvelopes } from './ocmf-signature.js';
import { MAX_ACTIVE_CHARGER_CREDENTIALS } from './charger-password.js';
import { fenceOcppEvidence, lockDeviceLifecycle, StaleOcppConnectionError } from './device-lifecycle-lock.js';
import { diagnosticCode, diagnosticId } from './ocpp-diagnostics.js';
import { projectedEvseStatus } from './evse-status-projection.js';
import { connectorHardwareEvidenceSafe, connectorStartEligible, OCPP_STATUS_EPOCH_PREFIX } from
  './connector-start-eligibility.js';
import { connectionTimeoutMatches } from './pending-start-timeout.js';
import { completeScheduledControls } from './ocpp-scheduled-control.js';
import { assertRemoteStartProfile16 } from './ocpp-operator-commands.js';
import { OcppPayloadError } from './schema-validator.js';

const ACTIVE_EVIDENCE_GRACE_MS=24*60*60*1000;
export interface InventoryReportPart {
  requestId: number;
  seqNo: number;
  generatedAt: string;
  tbc?: boolean;
  reportData?: Array<{
    component: { name: string; instance?: string; evse?: { id: number; connectorId?: number } };
    variable: { name: string; instance?: string };
    variableAttribute: Array<{ type?: string; mutability?: string; persistent?: boolean; constant?: boolean }>;
  }>;
}
export interface RefusedStart16 { transactionId:number; idTagInfo:{status:'Invalid'} }
export const INVENTORY_REPORT_TIMEOUT_MS = 60_000;
export const MAX_INVENTORY_PARTS = 128;
interface MonitoringEventReport {
  generatedAt: string;
  seqNo: number;
  tbc?: boolean;
  eventData: Array<{
    eventId: number;
    timestamp: string;
    actualValue: string;
    component: { name: string; evse?: { id: number; connectorId?: number } };
    variable: { name: string };
  }>;
}
const AVAILABILITY_COMPONENTS = new Set(['ChargingStation', 'EVSE', 'Connector']);
const AVAILABILITY_VALUES = new Set(['Available', 'Occupied', 'Reserved', 'Unavailable', 'Faulted']);
const SECURITY_EVENT_TYPES = new Set([
  'FirmwareUpdated', 'FailedToAuthenticateAtCentralSystem', 'CentralSystemFailedToAuthenticate',
  'FailedToAuthenticateAtCsms', 'CsmsFailedToAuthenticate', 'SettingSystemTime',
  'StartupOfTheDevice', 'ResetOrReboot', 'SecurityLogWasCleared',
  'ReconfigurationOfSecurityParameters', 'MemoryExhaustion', 'InvalidMessages',
  'AttemptedReplayAttacks', 'TamperDetectionActivated', 'InvalidFirmwareSignature',
  'InvalidFirmwareSigningCertificate', 'InvalidCentralSystemCertificate',
  'InvalidChargePointCertificate', 'InvalidCsmsCertificate', 'InvalidChargingStationCertificate',
  'InvalidTLSVersion', 'InvalidTLSCipherSuite', 'MaintenanceLoginAccepted',
  'MaintenanceLoginFailed', 'DiscardedRenewedClientCertificate',
]);

type SampledFrame={transactionId?:number;transactionInfo?:{transactionId?:string};
  meterValue?:Array<{timestamp:string;sampledValue?:unknown}>};

/** Two readings of one transaction for the same instant that do not agree. */
function conflictingSamples(stored:unknown,incoming:unknown):boolean{
  const a=stored as SampledFrame|undefined,b=incoming as SampledFrame|undefined;
  const transaction=(frame?:SampledFrame)=>frame?.transactionId??frame?.transactionInfo?.transactionId;
  if(transaction(a)===undefined||transaction(a)!==transaction(b))return false;
  return !!a!.meterValue?.some(old=>b!.meterValue?.some(next=>
    Date.parse(old.timestamp)===Date.parse(next.timestamp)&&
    canonicalOcppFingerprint(old.sampledValue)!==canonicalOcppFingerprint(next.sampledValue)));
}

@Injectable()
export class OcppDeviceRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** A station's authenticated reservation removal is physical evidence, not
   * authority to decide a customer credit. Keep issued finance records intact. */
  async recordReservationStatus(identity:ChargerIdentity,messageId:string,
    report:{reservationId:number;reservationUpdateStatus:'Expired'|'Removed'}):Promise<void>{
    if(identity.connectionEpoch===undefined)
      throw new StaleOcppConnectionError('Charger connection epoch is missing');
    await this.prisma.withPlatformTransaction(async tx=>{
      await lockDeviceLifecycle(tx,identity.id);
      await fenceOcppEvidence(tx,identity.id,identity.connectionEpoch);
      const prior=await tx.chargerEvent.findFirst({where:{charging_device_id:identity.id,
        action:'ReservationStatusUpdate',message_id:messageId,direction:'IN'},
      select:{payload:true}});
      if(prior){
        const previous=prior.payload as {reservationId?:number;reservationUpdateStatus?:string};
        if(previous.reservationId!==report.reservationId||
            previous.reservationUpdateStatus!==report.reservationUpdateStatus)
          throw new OcppPayloadError('Reservation message ID reused with different content');
        return;
      }
      const matches=await tx.reservation.findMany({where:{organization_id:identity.organizationId,
        charging_device_id:identity.id,
        policy_snapshot:{path:['ocppReservationId'],equals:report.reservationId}},
      select:{id:true},take:2});
      const now=new Date();
      let result='UNMATCHED';
      if(matches.length===1){
        const reservationId=matches[0]!.id;
        await tx.$queryRaw`SELECT id FROM reservations WHERE id=${reservationId}::uuid FOR UPDATE`;
        const booking=await tx.reservation.findUnique({where:{id:reservationId},select:{
          status:true,policy_snapshot:true,organization_id:true,user_id:true}});
        if(booking){
          const eventType=report.reservationUpdateStatus==='Removed'?
            'CHARGER_RESERVATION_REMOVED':'CHARGER_RESERVATION_EXPIRED';
          const recorded=await tx.reservationEvent.findFirst({where:{reservation_id:reservationId,
            event_type:eventType},select:{id:true}});
          let hadActive=false;
          if(!recorded){
            const active=await tx.chargingSession.findFirst({where:{reservation_id:reservationId,
              status:{in:['PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED','COMPLETED']}},
            select:{id:true}});
            hadActive=!!active;
            const settled=booking.status==='CONFIRMED'&&!active;
            const next=settled?(report.reservationUpdateStatus==='Removed'?'CANCELLED':'EXPIRED'):
              booking.status;
            if(settled){
              await tx.reservation.update({where:{id:reservationId},data:{status:next,
                ...(next==='CANCELLED'?{cancelled_at:now,cancellation_reason:'CHARGER_REMOVED'}:{})}});
              const tokenId=(booking.policy_snapshot as {chargingTokenId?:string}).chargingTokenId;
              if(tokenId)await tx.chargingToken.updateMany({where:{id:tokenId,status:'ACTIVE'},
                data:{status:'REVOKED'}});
            }
            await tx.reservationEvent.create({data:{reservation_id:reservationId,
              event_type:eventType,previous_status:booking.status,new_status:next,
              event_data:{ocppReservationId:report.reservationId,
                ...(active?{sessionId:active.id,requiresReconciliation:true}:{})},occurred_at:now}});
            const invoice=await tx.invoice.findFirst({where:{reservation_id:reservationId,
              status:{in:['ISSUED','PARTIALLY_PAID','PAID']}},select:{id:true}});
            if(active||invoice||booking.status==='PENDING'||booking.status==='NO_SHOW'){
              const reason=active?'PHYSICAL_SESSION_UNRESOLVED':
                booking.status==='PENDING'?'RESERVE_COMMAND_UNRESOLVED':
                  'CHARGER_REMOVAL_FINANCE_REVIEW';
              const existing=await tx.outboxEvent.findFirst({where:{
                aggregate_type:'RESERVATION',aggregate_id:reservationId,
                event_type:'RESERVATION_RECONCILIATION_REQUIRED',
                payload:{path:['reason'],equals:reason}},orderBy:{occurred_at:'desc'},select:{id:true}});
              const resolved=existing&&await tx.outboxEvent.findFirst({where:{
                aggregate_type:'RESERVATION',aggregate_id:reservationId,
                event_type:'CHARGING_RECONCILIATION_RESOLVED',
                payload:{path:['alertId'],equals:existing.id}},select:{id:true}});
              if(!existing||resolved)await tx.outboxEvent.create({data:{aggregate_type:'RESERVATION',
                aggregate_id:reservationId,event_type:'RESERVATION_RECONCILIATION_REQUIRED',
                payload:{reservationId,reason},occurred_at:now}});
            }
          }
          result=recorded?'REPLAY':hadActive?'PHYSICAL_SESSION_UNRESOLVED':'MATCHED';
        }
      }else if(matches.length>1)result='AMBIGUOUS';
      await tx.chargerEvent.create({data:{organization_id:identity.organizationId,
        charging_device_id:identity.id,protocol_version:identity.version,
        action:'ReservationStatusUpdate',direction:'IN',message_id:messageId,
        payload:{reservationId:report.reservationId,
          reservationUpdateStatus:report.reservationUpdateStatus,
          connectionEpoch:identity.connectionEpoch?.toString(),result},
        received_at:now,processed_at:now,
        processing_status:result==='UNMATCHED'||result==='AMBIGUOUS'?'REJECTED':'PROCESSED',
        ...(result==='UNMATCHED'||result==='AMBIGUOUS'?{error:result}:{})}});
    });
  }

  async markStopDispatch(target:{
    deviceId:string;version:string;credentialId:string;epoch:bigint;commandId:string;
    sessionId:string;action:string;transactionId:string;
  }):Promise<boolean>{
    return this.prisma.withPlatformTransaction(async tx=>{
      await lockDeviceLifecycle(tx,target.deviceId);
      await fenceOcppEvidence(tx,target.deviceId,target.epoch);
      await tx.$queryRaw`SELECT id FROM charging_sessions
        WHERE id=${target.sessionId}::uuid FOR UPDATE`;
      return await tx.$executeRaw`
        UPDATE charger_commands c SET sent_at=clock_timestamp(),updated_at=clock_timestamp()
        FROM charging_sessions s, charging_devices d, charger_credentials cr, ocpp_connection_leases l
        WHERE c.id=${target.commandId}::uuid AND c.charging_session_id=s.id
          AND s.id=${target.sessionId}::uuid AND s.charging_device_id=d.id
          AND d.id=${target.deviceId}::uuid AND c.charging_device_id=d.id
          AND c.organization_id=s.organization_id AND s.organization_id=d.organization_id
          AND s.station_id=d.station_id AND s.user_id=c.requested_by_user_id
          AND c.command_type='REMOTE_STOP' AND c.protocol_version=d.protocol_version
          AND d.protocol_version=${target.version} AND d.commissioned_at IS NOT NULL
          AND d.security_profile=2 AND d.connection_status='CONNECTED'
          AND c.status='SENDING' AND c.sent_at IS NULL AND c.acknowledged_at IS NULL
          AND c.completed_at IS NULL AND c.expires_at>clock_timestamp()
          AND c.command_payload->>'action'=${target.action}
          AND c.command_payload->>'protocolTransactionId'=${target.transactionId}
          AND s.status='STOP_REQUESTED' AND s.started_at IS NOT NULL AND s.stopped_at IS NULL
          AND s.protocol_transaction_id=${target.transactionId}
          AND l.charging_device_id=d.id AND l.epoch=${target.epoch}
          AND l.expires_at>clock_timestamp()
          AND cr.id=${target.credentialId}::uuid AND cr.charging_device_id=d.id
          AND cr.credential_type='BASIC_AUTH' AND cr.revoked_at IS NULL
          AND (cr.valid_from IS NULL OR cr.valid_from<=clock_timestamp())
          AND (cr.valid_until IS NULL OR cr.valid_until>clock_timestamp() OR (
            s.created_at<=cr.valid_until AND
            cr.valid_until>=clock_timestamp()-${ACTIVE_EVIDENCE_GRACE_MS}::bigint*interval '1 millisecond'))
          AND NOT EXISTS (SELECT 1 FROM charging_session_events e
            WHERE e.charging_session_id=s.id AND e.event_type='TRANSACTION_ENDED')
          AND NOT EXISTS (SELECT 1 FROM charger_commands newer
            WHERE newer.charging_session_id=s.id AND newer.command_type='REMOTE_STOP'
              AND (newer.requested_at,newer.id)>(c.requested_at,c.id))`===1;
    });
  }

  async connectionTimeoutProbeAllowed(deviceId:string):Promise<boolean>{
    return this.prisma.withPlatformTransaction(async tx=>!await tx.chargingSession.findFirst({
      where:{charging_device_id:deviceId,status:{in:['START_REQUESTED','CHARGING','STOP_REQUESTED']}},
      select:{id:true},
    }));
  }

  async inventoryProbeState(deviceId: string): Promise<'READY'|'BUSY'|'DISABLED'> {
    return this.prisma.withPlatformTransaction(async tx => {
      const [row] = await tx.$queryRaw<Array<{ enabled: boolean; idle: boolean }>>`
        SELECT EXISTS (SELECT 1 FROM charger_capabilities
          WHERE charging_device_id=${deviceId}::uuid AND capability_key='fullInventoryOnBoot'
            AND is_supported AND verified_at IS NOT NULL) AS enabled,
          NOT EXISTS (SELECT 1 FROM charging_sessions
            WHERE charging_device_id=${deviceId}::uuid
              AND status IN ('START_REQUESTED','CHARGING','STOP_REQUESTED'))
          AND NOT EXISTS (SELECT 1 FROM charger_commands
            WHERE charging_device_id=${deviceId}::uuid AND status IN ('PENDING','SENDING')) AS idle`;
      return !row?.enabled ? 'DISABLED' : row.idle ? 'READY' : 'BUSY';
    });
  }

  async beginInventoryReport(identity: ChargerIdentity, requestId: number) {
    return this.prisma.withPlatformTransaction(async tx => {
      await fenceOcppEvidence(tx, identity.id, identity.connectionEpoch);
      // A crashed gateway cannot record an interruption. Close incomplete
      // predecessor requests when a successor actually begins a report.
      await tx.$executeRaw`
        UPDATE charger_events SET processing_status='REJECTED',
          error=CASE WHEN (payload->>'deadline')::timestamptz<=clock_timestamp()
            THEN 'INVENTORY_TIMEOUT' ELSE 'INVENTORY_INTERRUPTED' END,
          processed_at=clock_timestamp(),updated_at=clock_timestamp()
        WHERE charging_device_id=${identity.id}::uuid AND direction='OUT'
          AND action='GetBaseReport' AND processing_status='PENDING'`;
      const [clock] = await tx.$queryRaw<Array<{ received: Date; deadline: Date }>>`
        SELECT now AS received, now + (${INVENTORY_REPORT_TIMEOUT_MS}::integer * interval '1 millisecond') AS deadline
        FROM (SELECT clock_timestamp() AS now) receipt`;
      const request = await tx.chargerEvent.create({ data: {
        ...this.event(identity, 'GetBaseReport', '', { requestId, reportBase: 'FullInventory',
          connectionEpoch: identity.connectionEpoch?.toString(), deadline: clock!.deadline.toISOString() }),
        message_id: null, direction: 'OUT', received_at: clock!.received,
        processing_status: 'PENDING', processed_at: null,
      }, select: { id: true } });
      return { id: request.id, deadline: clock!.deadline };
    });
  }

  async rejectInventoryReport(identity: ChargerIdentity, reportId: string,
    reason: 'INVENTORY_TIMEOUT'|'INVENTORY_INTERRUPTED'|'INVENTORY_REJECTED'|'INVENTORY_UNAVAILABLE') {
    return this.prisma.withPlatformTransaction(tx => tx.chargerEvent.updateMany({ where: {
      id: reportId, charging_device_id: identity.id, action: 'GetBaseReport', direction: 'OUT',
      processing_status: 'PENDING', payload: { path: ['connectionEpoch'],
        equals: identity.connectionEpoch?.toString() ?? '' },
    }, data: { processing_status: 'REJECTED', processed_at: new Date(), error: reason } }));
  }

  async recordInventoryPart(identity: ChargerIdentity, reportId: string, messageId: string,
    part: InventoryReportPart): Promise<boolean> {
    // Inventory can include passwords, certificates, personal settings and arbitrary
    // vendor data. Keep the device model descriptors and omit attribute values.
    const items = part.reportData?.map(({ component, variable, variableAttribute }) => ({
      component: { name: diagnosticCode(component.name),
        ...(component.instance ? { instance: diagnosticId(component.instance) } : {}),
        ...(component.evse ? { evseId: component.evse.id, connectorId: component.evse.connectorId } : {}) },
      variable: { name: diagnosticCode(variable.name),
        ...(variable.instance ? { instance: diagnosticId(variable.instance) } : {}) },
      attributes: variableAttribute.map(attribute => ({
        type: attribute.type ?? 'Actual', mutability: attribute.mutability,
        persistent: attribute.persistent, constant: attribute.constant,
      })),
    })) ?? [];
    return this.prisma.withPlatformTransaction(async tx => {
      await fenceOcppEvidence(tx, identity.id, identity.connectionEpoch);
      const [request] = await tx.$queryRaw<Array<{ valid: boolean }>>`
        WITH pending AS MATERIALIZED (
          SELECT payload FROM charger_events
          WHERE id=${reportId}::uuid AND charging_device_id=${identity.id}::uuid
            AND direction='OUT' AND action='GetBaseReport' AND processing_status='PENDING'
            AND payload->>'connectionEpoch'=${identity.connectionEpoch?.toString() ?? ''}
            AND payload->>'requestId'=${String(part.requestId)}
          FOR UPDATE
        ) SELECT (payload->>'deadline')::timestamptz > clock_timestamp() AS valid FROM pending`;
      if (!request?.valid) return false;
      await tx.chargerEvent.create({ data: this.event(identity, 'NotifyReport', diagnosticId(messageId)!, {
        reportBase: 'FullInventory', requestId: part.requestId, seqNo: part.seqNo,
        generatedAt: part.generatedAt, tbc: part.tbc === true,
        reportId, connectionEpoch: identity.connectionEpoch?.toString(), items,
      }) });
      if (part.tbc !== true) await tx.chargerEvent.update({ where: { id: reportId }, data: {
        processing_status: 'PROCESSED', processed_at: new Date(),
      } });
      return true;
    });
  }

  async connectionTimeoutProbeStartedAt(deviceId:string,epoch:bigint):Promise<Date>{
    return this.prisma.withPlatformTransaction(async tx=>{
      await fenceOcppEvidence(tx,deviceId,epoch);
      const [clock]=await tx.$queryRaw<Array<{startedAt:Date}>>`
        SELECT clock_timestamp() AS "startedAt"`;
      return clock!.startedAt;
    });
  }

  async recordConnectionTimeout(deviceId:string,epoch:bigint,seconds:number,
    probeStartedAt:Date):Promise<boolean>{
    return this.prisma.withPlatformTransaction(async tx=>{
      await fenceOcppEvidence(tx,deviceId,epoch);
      return await tx.$executeRaw`
        WITH receipt AS MATERIALIZED (SELECT clock_timestamp() AS verified_at)
        UPDATE charging_devices d SET vendor_configuration=jsonb_set(
          d.vendor_configuration,'{ocppConnectionTimeout}',
          jsonb_build_object('seconds',${seconds}::integer, 'verifiedAt',
            to_char(receipt.verified_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')),true)
        FROM receipt WHERE d.id=${deviceId}::uuid AND d.last_connected_at<=receipt.verified_at
          AND (d.vendor_configuration->>'ocppConnectionTimeoutInvalidatedAt' IS NULL OR
            (d.vendor_configuration->>'ocppConnectionTimeoutInvalidatedAt')::timestamptz
              < ${probeStartedAt}::timestamptz)`===1;
    });
  }

  /** Final new-work admission at the serialized socket boundary. A queued
   * SENDING command has no sent_at marker until every check below succeeds. */
  async commandTargetHardwareReady(deviceId:string,version:string,action:string,
    commandId?:string,options?:{markDispatch?:boolean;wireTokenHash?:string;
      fence?:{credentialId:string;epoch:bigint;sessionId:string}}):Promise<boolean>{
    if(!commandId)return false;
    return this.prisma.withPlatformTransaction(async tx=>{
      if(action==='ReserveNow')await lockDeviceLifecycle(tx,deviceId);
      const fence=options?.fence;
      type Booking = {status:string|null;ends_at:Date|null;connector_id:string|null};
      let lockedBooking: Booking|undefined;
      if(fence){
        await lockDeviceLifecycle(tx,deviceId);
        await fenceOcppEvidence(tx,deviceId,fence.epoch);
        // Reservation cancellation and settlement lock the booking before its
        // token. Acquire the same order before sharing the token/auth rows.
        const [authorized]=await tx.$queryRaw<Booking[]>`
          WITH work AS MATERIALIZED (
            SELECT id,charging_device_id,organization_id,station_id,reservation_id,
              charging_token_id,authorization_id FROM charging_sessions
            WHERE id=${fence.sessionId}::uuid AND charging_device_id=${deviceId}::uuid
              AND status='START_REQUESTED' FOR UPDATE
          ), booking AS MATERIALIZED (
            SELECT r.id,r.status,r.ends_at,r.connector_id FROM reservations r
            JOIN work ON work.reservation_id=r.id FOR SHARE OF r
          )
          SELECT b.status,b.ends_at,b.connector_id FROM charger_credentials c
          JOIN charging_devices d ON d.id=c.charging_device_id
          JOIN stations s ON s.id=d.station_id AND s.organization_id=d.organization_id
          JOIN organizations o ON o.id=d.organization_id
          JOIN work ON work.charging_device_id=d.id
            AND work.organization_id=d.organization_id AND work.station_id=s.id
          LEFT JOIN booking b ON b.id=work.reservation_id
          JOIN charging_tokens token ON token.id=work.charging_token_id
          JOIN charging_authorizations auth ON auth.id=work.authorization_id
          WHERE c.id=${fence.credentialId}::uuid AND d.id=${deviceId}::uuid
            AND (work.reservation_id IS NULL OR b.id IS NOT NULL)
            AND c.credential_type='BASIC_AUTH' AND c.revoked_at IS NULL
            AND (c.valid_from IS NULL OR c.valid_from<=clock_timestamp())
            AND (c.valid_until IS NULL OR c.valid_until>clock_timestamp())
            AND s.status='ACTIVE' AND o.status='ACTIVE'
          FOR SHARE OF c,s,o,token,auth`;
        if (!authorized)return false;
        lockedBooking=authorized;
      }
      const command=await tx.chargerCommand.findUnique({where:{id:commandId},select:{
          organization_id:true,charging_device_id:true,charging_session_id:true,
          command_type:true,command_payload:true,status:true,expires_at:true,
          requested_by_user_id:true,sent_at:true,
        }});
      const device=await tx.chargingDevice.findUnique({where:{id:deviceId},select:{
          organization_id:true,station_id:true,protocol_version:true,
          commissioned_at:true,security_profile:true,last_connected_at:true,
          last_heartbeat_at:true,vendor_configuration:true,
          station:{select:{status:true,organization:{select:{status:true}}}},
        }});
      const now=new Date();
      if(!command||!device||command.charging_device_id!==deviceId||
          (fence && command.charging_session_id!==fence.sessionId)||
          command.organization_id!==device.organization_id||
          command.status!=='SENDING'||!command.expires_at||command.expires_at<=now||
          device.protocol_version!==version||
          !device.commissioned_at||device.security_profile!==2||
          device.station.status!=='ACTIVE'||
          device.station.organization.status!=='ACTIVE'||
          !device.last_heartbeat_at||
          now.getTime()-device.last_heartbeat_at.getTime()>180_000)return false;
      let profileValidUntil:Date|null=null;
      let reservationValidUntil:Date|null=null;
      const finalize=async(eligible:boolean)=>{
        if(!eligible)return false;
        if(!options?.markDispatch)return true;
        // The update rechecks expiry after all reads, immediately before the
        // router attempts its socket write. No queued start has sent_at set.
        if(fence){
          return await tx.$executeRaw`
            UPDATE charger_commands c SET sent_at=clock_timestamp(),updated_at=clock_timestamp()
            WHERE c.id=${commandId}::uuid AND c.status='SENDING' AND c.sent_at IS NULL
              AND c.acknowledged_at IS NULL AND c.completed_at IS NULL AND c.expires_at>clock_timestamp()
              AND (${profileValidUntil}::timestamptz IS NULL OR
                ${profileValidUntil}::timestamptz>clock_timestamp())
              AND (${reservationValidUntil}::timestamptz IS NULL OR
                ${reservationValidUntil}::timestamptz>clock_timestamp())
              AND EXISTS (SELECT 1 FROM ocpp_connection_leases l
                WHERE l.charging_device_id=${deviceId}::uuid AND l.epoch=${fence.epoch}
                  AND l.expires_at>clock_timestamp())
              AND EXISTS (SELECT 1 FROM charger_credentials k
                WHERE k.id=${fence.credentialId}::uuid AND k.revoked_at IS NULL
                  AND (k.valid_until IS NULL OR k.valid_until>clock_timestamp()))
              AND EXISTS (SELECT 1 FROM charging_sessions s
                JOIN charging_tokens t ON t.id=s.charging_token_id
                JOIN charging_authorizations a ON a.id=s.authorization_id
                WHERE s.id=c.charging_session_id AND s.status='START_REQUESTED'
                  AND t.status='ACTIVE' AND (t.valid_until IS NULL OR t.valid_until>clock_timestamp())
                  AND a.status='AUTHORIZED' AND a.expires_at>clock_timestamp()
                  AND (s.reservation_id IS NULL OR EXISTS (SELECT 1 FROM reservations b
                    WHERE b.id=s.reservation_id AND b.status='CONFIRMED'
                      AND b.ends_at>clock_timestamp())))`===1;
        }
        return await tx.$executeRaw`
          UPDATE charger_commands SET sent_at=clock_timestamp(),updated_at=clock_timestamp()
          WHERE id=${commandId}::uuid AND status='SENDING' AND sent_at IS NULL
            AND acknowledged_at IS NULL AND completed_at IS NULL
            AND expires_at>clock_timestamp()
            AND (${reservationValidUntil}::timestamptz IS NULL OR
              ${reservationValidUntil}::timestamptz>clock_timestamp())`===1;
      };
      if(action==='RemoteStartTransaction'||action==='RequestStartTransaction'){
        if(command.command_type!=='REMOTE_START'||!command.charging_session_id)return false;
        const capabilities=await tx.chargerCapability.count({where:{
          charging_device_id:deviceId,capability_key:{in:['remoteStart','remoteStop']},
          is_supported:true,verified_at:{not:null}}});
        if(capabilities!==2)return false;
        const session=await tx.chargingSession.findUnique({
          where:{id:command.charging_session_id},select:{
            user_id:true,organization_id:true,station_id:true,charging_device_id:true,
            status:true,reservation_id:true,charging_token_id:true,
            authorization_id:true,connector_id:true,
          }});
        if(!session)return false;
        const token=session.charging_token_id?await tx.chargingToken.findUnique({
          where:{id:session.charging_token_id},select:{token_uid_hash:true,
            status:true,valid_from:true,valid_until:true}}):null;
        const authorization=session.authorization_id?
          await tx.chargingAuthorization.findUnique({
            where:{id:session.authorization_id},select:{charging_token_id:true,
              status:true,authorized_at:true,expires_at:true}}):null;
        const reservation=session.reservation_id ? lockedBooking ?? (await tx.$queryRaw<Booking[]>`
          SELECT status,ends_at,connector_id FROM reservations
          WHERE id=${session.reservation_id}::uuid`)[0] : null;
        const port=await tx.connector.findUnique({where:{id:session.connector_id},
          select:{id:true,evse_id:true,charging_device_id:true,connector_number:true,
            current_status:true,last_status_at:true,
            evse:{select:{evse_numeric_id:true,status:true}}}});
        const target=command.command_payload as {
          connectorNumber?:unknown;evseNumericId?:unknown;tokenFingerprint?:unknown;
          connectionTimeoutSeconds?:unknown;connectionTimeoutVerifiedAt?:unknown;
          chargingProfile?:unknown};
        let profileValid=true;
        if(version==='1.6J'&&target.chargingProfile!==undefined){
          try{
            if(!port)profileValid=false;
            else {
              assertRemoteStartProfile16(port.connector_number,target.chargingProfile);
              const validTo=(target.chargingProfile as {validTo?:string}).validTo;
              if(validTo)profileValidUntil=new Date(validTo);
            }
          }catch{profileValid=false;}
        }
        const timeoutValid=target.connectionTimeoutSeconds===undefined ||
          connectionTimeoutMatches(device.vendor_configuration,device.last_connected_at,
            target.connectionTimeoutSeconds,target.connectionTimeoutVerifiedAt);
        return finalize(!!port&&session.user_id===command.requested_by_user_id&&
          !!token&&token.status==='ACTIVE'&&
          (!token.valid_from||token.valid_from<=now)&&
          (!token.valid_until||token.valid_until>now)&&
          target.tokenFingerprint===token.token_uid_hash&&
          profileValid&&
          (!options?.markDispatch||options.wireTokenHash===token.token_uid_hash)&&
          !!authorization&&authorization.status==='AUTHORIZED'&&
          authorization.charging_token_id===session.charging_token_id&&
          !!authorization.authorized_at&&authorization.authorized_at<=now&&
          authorization.expires_at>now&&
          (!session.reservation_id||!!reservation&&
            reservation.status==='CONFIRMED'&&
            !!reservation.ends_at&&reservation.ends_at>now&&
            (!reservation.connector_id||
              reservation.connector_id===port.id))&&
          session.organization_id===command.organization_id&&
          session.station_id===device.station_id&&
          session.charging_device_id===deviceId&&
          session.status==='START_REQUESTED'&&
          target.connectorNumber===port.connector_number&&
          (version==='1.6J'||
            target.evseNumericId===port.evse.evse_numeric_id)&&
          timeoutValid&&
          await connectorStartEligible(tx,port,version,
            !!session.reservation_id,device.last_connected_at));
      }
      if(action!=='ReserveNow'||command.command_type!=='RESERVE')return false;
      const reservationCapabilities=await tx.chargerCapability.count({where:{
        charging_device_id:deviceId,
        capability_key:{in:['remoteStart','remoteStop','reserveNow','cancelReservation']},
        is_supported:true,verified_at:{not:null},
      }});
      if(reservationCapabilities!==4)return false;
      const payload=command.command_payload as {
        reservationId?:unknown;connectorNumber?:unknown;evseNumericId?:unknown};
      if(typeof payload.reservationId!=='string'||
          !/^[0-9a-f-]{36}$/i.test(payload.reservationId))return false;
      const reservation=await tx.reservation.findUnique({
        where:{id:payload.reservationId},select:{
          user_id:true,organization_id:true,station_id:true,charging_device_id:true,
          status:true,ends_at:true,policy_snapshot:true,
          connector:{select:{id:true,evse_id:true,charging_device_id:true,
            connector_number:true,current_status:true,last_status_at:true,
            evse:{select:{evse_numeric_id:true,status:true}}}},
        }});
      reservationValidUntil=reservation?.ends_at??null;
      const removed=await tx.reservationEvent.findFirst({where:{
        reservation_id:payload.reservationId,event_type:{in:[
          'CHARGER_RESERVATION_REMOVED','CHARGER_RESERVATION_EXPIRED']},
      },select:{id:true}});
      const port=reservation?.connector;
      const tokenId=(reservation?.policy_snapshot as {chargingTokenId?:unknown}|undefined)?.chargingTokenId;
      const token=typeof tokenId==='string'?await tx.chargingToken.findUnique({
        where:{id:tokenId},select:{user_id:true,issuer_organization_id:true,
          token_uid_hash:true,status:true,valid_from:true,valid_until:true}}):null;
      return finalize(!removed&&!!reservation&&!!token&&token.user_id===reservation.user_id&&
        token.issuer_organization_id===reservation.organization_id&&
        token.status==='ACTIVE'&&
        (!token.valid_from||token.valid_from<=now)&&
        (!token.valid_until||token.valid_until>now)&&
        (!options?.markDispatch||options.wireTokenHash===token.token_uid_hash)&&
        command.requested_by_user_id===reservation.user_id&&
        reservation.organization_id===command.organization_id&&
        reservation.station_id===device.station_id&&
        reservation.charging_device_id===deviceId&&
        reservation.status==='PENDING'&&reservation.ends_at>now&&!!port&&
        payload.connectorNumber===port.connector_number&&
        (version==='1.6J'||payload.evseNumericId===port.evse.evse_numeric_id)&&
        ['AVAILABLE','PREPARING','CHARGING','SUSPENDED_EV','SUSPENDED_EVSE','FINISHING']
          .includes(port.current_status)&&
        ['AVAILABLE','PREPARING','CHARGING','SUSPENDED_EV','SUSPENDED_EVSE','FINISHING']
          .includes(port.evse.status)&&
        await connectorHardwareEvidenceSafe(tx,port,version,device.last_connected_at));
    });
  }

  findRegistered(chargePointIdentity: string) {
    const now=new Date();
    return this.prisma.withPlatformTransaction((tx) => tx.chargingDevice.findUnique({
      where: { charge_point_identity: chargePointIdentity },
      select: { id: true, organization_id: true, protocol_version: true, security_profile: true,
        last_connected_at:true,
        commissioned_at: true,
        charger_credentials: { where:{credential_type:'BASIC_AUTH',revoked_at:null,
          OR:[{valid_from:null},{valid_from:{lte:now}}],
          AND:[{OR:[{valid_until:null},{valid_until:{gt:now}}]}]},
          orderBy:{created_at:'desc'},take:MAX_ACTIVE_CHARGER_CREDENTIALS+1,
          select: { id:true,credential_type: true, secret_reference: true,
            valid_from: true, valid_until: true, revoked_at: true } },
      },
    }));
  }

  async connectionAuthorized(deviceId:string,credentialId:string,
    allowEvidenceRecovery=false):Promise<boolean>{
    return this.prisma.withPlatformTransaction(tx=>
      this.connectionAuthorizedIn(tx,deviceId,credentialId,allowEvidenceRecovery));
  }

  async connectionAuthorizedIn(tx:Prisma.TransactionClient,deviceId:string,credentialId:string,
    allowEvidenceRecovery:boolean):Promise<boolean>{
      const device=await tx.chargingDevice.findUnique({where:{id:deviceId},select:{
        commissioned_at:true,security_profile:true,
        station:{select:{status:true,organization:{select:{status:true}}}}}});
      if(!device?.commissioned_at||device.security_profile!==2)return false;
      const operational=device.station.status==='ACTIVE'&&
        device.station.organization.status==='ACTIVE';
      const credential=await tx.chargerCredential.findFirst({where:{id:credentialId,
        charging_device_id:deviceId,credential_type:'BASIC_AUTH',revoked_at:null,
        OR:[{valid_from:null},{valid_from:{lte:new Date()}}]},
        select:{id:true,valid_until:true}});
      if(!credential)return false;
      const valid=!credential.valid_until||credential.valid_until>new Date();
      if(operational&&valid)return true;
      if(!allowEvidenceRecovery || !valid &&
          Date.now()-credential.valid_until!.getTime()>ACTIVE_EVIDENCE_GRACE_MS)return false;
      const activePhysical=await tx.chargingSession.findFirst({where:{
        charging_device_id:deviceId,
        ...(valid?{}:{created_at:{lte:credential.valid_until!}}),
        OR:[
          {status:{in:['CHARGING','STOP_REQUESTED']}},
          {status:'START_REQUESTED',charger_commands:{some:{
            command_type:'REMOTE_START',sent_at:{not:null},
            status:{in:['SENDING','ACKNOWLEDGED','UNKNOWN']}}}},
          {status:'COMPLETED',end_meter_wh:null,
            completed_at:{gte:new Date(Date.now()-ACTIVE_EVIDENCE_GRACE_MS)}},
        ],
      },select:{id:true}});
      if(activePhysical)return true;
      if(!operational)return false;
      // An expired credential on an otherwise active site may also close
      // hardware-backed reservations created before its expiry.
      const sessions=await tx.chargingSession.count({where:{charging_device_id:deviceId,
          status:{in:['PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED']},
          created_at:{lte:credential.valid_until!}}});
      const reservations=await tx.reservation.count({where:{charging_device_id:deviceId,
          status:{in:['PENDING','CONFIRMED','ACTIVE']},
          created_at:{lte:credential.valid_until!}}});
      return sessions>0||reservations>0;
  }

  async markConnected(id: string): Promise<void> {
    await this.prisma.withPlatformTransaction(async (tx) => {
      await tx.chargingDevice.update({ where: { id }, data: {
        connection_status: 'CONNECTED', last_connected_at: new Date(),
      } });
    });
  }

  async markDisconnected(ids: string[]): Promise<void> {
    if (!ids.length) return;
    await this.prisma.withPlatformTransaction(async (tx) => {
      await tx.chargingDevice.updateMany({ where: { id: { in: ids } },
        data: { connection_status: 'DISCONNECTED' } });
    });
  }

  async recordBoot(identity: ChargerIdentity, messageId: string, payload: unknown): Promise<void> {
    await this.prisma.withPlatformTransaction(async (tx) => {
      await fenceOcppEvidence(tx,identity.id,identity.connectionEpoch);
      const [receipt]=await tx.$queryRaw<Array<{at:Date}>>`SELECT clock_timestamp() AS at`;
      await tx.chargerEvent.create({data:{...this.event(identity,'BootNotification',messageId,{
        ...payload as Record<string,unknown>,connectionEpoch:identity.connectionEpoch?.toString(),
      }),received_at:receipt!.at}});
    });
  }

  async hasAcceptedBoot(identity: ChargerIdentity): Promise<boolean> {
    return this.prisma.withPlatformTransaction(async tx => {
      const rows = await tx.$queryRaw<Array<{ accepted: boolean }>>`
        SELECT EXISTS (
          SELECT 1 FROM charger_events e
          JOIN charging_devices d ON d.id = e.charging_device_id
            AND d.organization_id = e.organization_id
          WHERE e.charging_device_id = ${identity.id}::uuid
            AND e.organization_id = ${identity.organizationId}::uuid
            AND e.protocol_version = ${identity.version}
            AND e.action = 'BootNotification' AND e.direction = 'IN'
            AND e.processing_status = 'PROCESSED'
            AND e.received_at >= d.commissioned_at
        ) AS accepted`;
      return rows[0]?.accepted === true;
    });
  }

  private async writeProtocolActivity(tx:Prisma.TransactionClient,
    deviceId:string,epoch:bigint):Promise<boolean>{
    return await tx.$executeRaw`
      WITH owned AS MATERIALIZED (
        SELECT charging_device_id,expires_at FROM ocpp_connection_leases
        WHERE charging_device_id=${deviceId}::uuid AND epoch=${epoch}
        FOR SHARE
      )
      UPDATE charging_devices d SET last_heartbeat_at=clock_timestamp(),updated_at=clock_timestamp()
      FROM owned WHERE d.id=owned.charging_device_id AND d.connection_status='CONNECTED'
        AND owned.expires_at>clock_timestamp()`===1;
  }

  async recordProtocolActivity(deviceId:string,epoch:bigint):Promise<boolean>{
    return this.prisma.withPlatformTransaction(tx=>this.writeProtocolActivity(tx,deviceId,epoch));
  }

  async recordHeartbeat(identity: ChargerIdentity, messageId: string, payload: unknown,
    epoch:bigint):Promise<boolean>{
    return this.prisma.withPlatformTransaction(async (tx) => {
      if(!await this.writeProtocolActivity(tx,identity.id,epoch))return false;
      await tx.chargerEvent.create({ data: this.event(identity, 'Heartbeat', messageId, payload) });
      return true;
    });
  }

  async recordStatus(identity: ChargerIdentity, messageId: string, raw: unknown,
    evidence: StatusEvidence,receivedAtTick=performance.now()): Promise<void> {
    await this.prisma.withPlatformTransaction(async (tx) => {
      await lockDeviceLifecycle(tx,identity.id);
      await fenceOcppEvidence(tx,identity.id,identity.connectionEpoch);
      const [clock]=await tx.$queryRaw<Array<{at:Date}>>`SELECT clock_timestamp() AS at`;
      // Translate the transport's monotonic arrival into a conservative
      // database-clock receipt. Waiting for the lifecycle lock cannot turn a
      // pre-deadline frame into evidence of a post-deadline physical state.
      const elapsed=Math.max(0,performance.now()-receivedAtTick);
      const receivedAt=new Date(clock!.at.getTime()-elapsed);
      if (evidence.connectorNumber === 0) {
        if (identity.version !== '1.6J' ||
            !['AVAILABLE','UNAVAILABLE','FAULTED'].includes(evidence.status))
          throw new InvalidStatusEvidenceError('Invalid controller status');
        const controllerRaw=raw as {info?:string;vendorErrorCode?:string};
        await tx.chargerEvent.create({data:{...this.event(identity,'ControllerStatus',messageId,{
          connectorId:0,status:evidence.status,errorCode:evidence.errorCode,
          reportedAt:evidence.reportedAt.toISOString(),
          ...(controllerRaw.vendorErrorCode?{
            vendorErrorFingerprint:diagnosticId(controllerRaw.vendorErrorCode)}:{}),
          ...(controllerRaw.info?{infoFingerprint:diagnosticId(controllerRaw.info)}:{}),
        }),received_at:receivedAt}});
        return;
      }
      const matching = await tx.connector.findMany({ where: {
        charging_device_id: identity.id, connector_number: evidence.connectorNumber,
        ...(evidence.evseNumericId === undefined ? {} : { evse: { evse_numeric_id: evidence.evseNumericId } }),
      }, select: { id: true, evse_id:true, organization_id: true }, take: 2 });
      if (matching.length !== 1) throw new InvalidStatusEvidenceError('Unmapped connector');
      const connector = matching[0]!;
      await tx.$queryRaw`SELECT id FROM evses WHERE id=${connector.evse_id}::uuid FOR UPDATE`;
      const current=await tx.connector.findUnique({where:{id:connector.id},
        select:{last_status_at:true,current_status:true}});
      const later=await tx.chargingSession.findFirst({where:{evse_id:connector.evse_id,
        status:{in:['CHARGING','STOP_REQUESTED']}},select:{id:true}});
      // Some 1.6 chargers report Finishing then Available in wire order with
      // the same timestamp. Accept only this terminal progression, and never
      // let an equal-time frame replace an active physical transaction.
      const sameTimeFinish=!!current?.last_status_at &&
        evidence.reportedAt.getTime()===current.last_status_at.getTime() &&
        current.current_status==='FINISHING' && evidence.status==='AVAILABLE' && !later;
      // When a device reuses one timestamp for conflicting statuses, retain
      // the more restrictive fault evidence until a genuinely newer report.
      const sameTimeSafety=!!current?.last_status_at &&
        evidence.reportedAt.getTime()===current.last_status_at.getTime() &&
        (evidence.status==='FAULTED' && current.current_status!=='FAULTED' ||
          evidence.status==='UNAVAILABLE' &&
          !['FAULTED','UNAVAILABLE'].includes(current.current_status));
      const newer=!current?.last_status_at || evidence.reportedAt>current.last_status_at ||
        sameTimeFinish || sameTimeSafety;
      const reported=raw as {status?:string;connectorStatus?:string};
      await tx.chargerEvent.create({ data: {...this.event(identity, 'StatusNotification', messageId,{
        connectorId:evidence.connectorNumber,
        ...(evidence.evseNumericId?{evseId:evidence.evseNumericId}:{}),
        status:evidence.status,reportedStatus:reported.status??reported.connectorStatus,
        errorCode:evidence.errorCode,reportedAt:evidence.reportedAt.toISOString(),
      }),received_at:receivedAt} });
      const epochMarker = identity.connectionEpoch === undefined ? null :
        OCPP_STATUS_EPOCH_PREFIX + identity.connectionEpoch;
      await tx.$executeRaw`
        INSERT INTO connector_status_history
          (id,organization_id,connector_id,status,error_code,info,source,recorded_at,created_at)
        VALUES (gen_random_uuid(),${connector.organization_id}::uuid,${connector.id}::uuid,
          ${evidence.status},${evidence.errorCode},${epochMarker},${newer ? 'OCPP' : 'OCPP_STALE'},
          ${evidence.reportedAt},${receivedAt})`;
      if (newer) {
        await tx.connector.update({ where: { id: connector.id },
          data: { current_status: evidence.status, last_status_at: evidence.reportedAt } });
        const projected=await projectedEvseStatus(tx,connector.evse_id);
        await tx.evse.update({where:{id:connector.evse_id},data:{status:projected}});
        await completeScheduledControls(tx,identity.id);
      }
    });
  }

  /** Device-model notifications are diagnostic. StatusNotification remains the physical state input. */
  async recordMonitoringEvents(identity: ChargerIdentity, messageId: string,
    payload: MonitoringEventReport): Promise<void> {
    const availability = payload.eventData.slice(0, 64)
      .filter(e => e.variable.name === 'AvailabilityState' &&
        AVAILABILITY_COMPONENTS.has(e.component.name) && AVAILABILITY_VALUES.has(e.actualValue))
      .map(e => ({eventId:e.eventId, timestamp:e.timestamp, component:e.component.name,
        evseId:e.component.evse?.id ?? null, connectorId:e.component.evse?.connectorId ?? null,
        reportedState:e.actualValue}));
    const event = this.event(identity, 'NotifyEvent', diagnosticId(messageId)!, {
      generatedAt:payload.generatedAt, sequence:payload.seqNo, continued:payload.tbc === true,
      eventCount:payload.eventData.length, availability,
    });
    await this.prisma.withPlatformTransaction(async tx => {
      await fenceOcppEvidence(tx, identity.id, identity.connectionEpoch);
      await tx.chargerEvent.create({data:event});
    });
  }

  /** Confirms receipt only after the authenticated lease owner's event is durable. */
  async recordSecurityEvent(identity: ChargerIdentity, messageId: string,
    payload: { type: string; timestamp: string; techInfo?: string }): Promise<void> {
    const fingerprint = canonicalOcppFingerprint({ type: payload.type, timestamp: payload.timestamp });
    // Vendor fields and arbitrary technical text can carry credentials or PII.
    const event = this.event(identity, 'SecurityEventNotification', diagnosticId(messageId)!, {
      type: SECURITY_EVENT_TYPES.has(payload.type) ? payload.type : 'VendorSpecific',
      timestamp: payload.timestamp,
      hasTechnicalInformation: payload.techInfo !== undefined,
      fingerprint,
    });
    await this.prisma.withPlatformTransaction(async tx => {
      await fenceOcppEvidence(tx, identity.id, identity.connectionEpoch);
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtextextended(
        ${`${identity.id}:security-event:${event.message_id}`}, 0))) AS locked`;
      const prior = await tx.chargerEvent.findFirst({ where: {
        organization_id: identity.organizationId, charging_device_id: identity.id,
        protocol_version: identity.version, direction: 'IN', action: event.action,
        message_id: event.message_id, payload: { path: ['fingerprint'], equals: fingerprint },
      }, select: { id: true } });
      if (!prior) await tx.chargerEvent.create({ data: event });
    });
  }

  /** Audit an authenticated notification the CSMS does not act on. Only a
   * canonical digest and a numeric request id are kept: bodies can carry vehicle
   * identifiers, certificates or free text. */
  async recordUnmanagedNotification(identity: ChargerIdentity, messageId: string,
    action: string, payload: unknown): Promise<void> {
    const fingerprint = canonicalOcppFingerprint(payload);
    const requestId = (payload as { requestId?: unknown })?.requestId;
    const event = this.event(identity, action, diagnosticId(messageId)!, {
      fingerprint,
      ...(Number.isSafeInteger(requestId) ? { requestId } : {}),
    });
    await this.prisma.withPlatformTransaction(async tx => {
      await fenceOcppEvidence(tx, identity.id, identity.connectionEpoch);
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtextextended(
        ${`${identity.id}:notification:${action}:${event.message_id}`}, 0))) AS locked`;
      const prior = await tx.chargerEvent.findFirst({ where: {
        organization_id: identity.organizationId, charging_device_id: identity.id,
        protocol_version: identity.version, direction: 'IN', action,
        message_id: event.message_id,
        payload: { path: ['fingerprint'], equals: fingerprint },
      }, select: { id: true } });
      if (!prior) await tx.chargerEvent.create({ data: event });
    });
  }

  /** N09/N10 report part. The part is bound to the exact acknowledged
   * CustomerInformation operation of this authenticated charger and tenant by
   * request id; anything else is audited as uncorrelated and completes nothing.
   * Customer data is reduced to a digest used only to compare repeated parts. */
  async recordCustomerInformationReport(identity: ChargerIdentity, messageId: string,
    payload: { requestId: number; seqNo: number; tbc?: boolean; data: string }): Promise<void> {
    const tbc = payload.tbc === true;
    const digest = canonicalOcppFingerprint({ seqNo: payload.seqNo, tbc, data: payload.data });
    const id = diagnosticId(messageId)!;
    await this.prisma.withPlatformTransaction(async tx => {
      await fenceOcppEvidence(tx, identity.id, identity.connectionEpoch);
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtextextended(
        ${`${identity.id}:customer-information:${payload.requestId}`}, 0))) AS locked`;
      const prior = await tx.chargerEvent.findFirst({ where: {
        organization_id: identity.organizationId, charging_device_id: identity.id,
        protocol_version: identity.version, direction: 'IN',
        action: 'NotifyCustomerInformation', message_id: id }, select: { id: true } });
      if (prior) return;
      const operation = await tx.chargerCommand.findFirst({ where: {
        organization_id: identity.organizationId, charging_device_id: identity.id,
        command_type: 'OPERATOR_CUSTOMER_INFO', protocol_version: '2.0.1',
        status: { in: ['SENDING', 'ACKNOWLEDGED'] }, sent_at: { not: null },
        command_payload: { path: ['requestId'], equals: payload.requestId },
      }, orderBy: { requested_at: 'desc' }, select: { id: true } });
      if (!operation) {
        await tx.chargerEvent.create({ data: this.event(identity, 'NotifyCustomerInformation', id,
          { requestId: payload.requestId, seqNo: payload.seqNo, correlated: false }) });
        return;
      }
      // Rows per operation are capped below, so this read is always the complete set.
      const earlier = (await tx.chargerEvent.findMany({ where: {
        organization_id: identity.organizationId, charging_device_id: identity.id,
        action: 'NotifyCustomerInformation',
        payload: { path: ['operationId'], equals: operation.id } },
      orderBy: [{ received_at: 'asc' }, { id: 'asc' }], take: CUSTOMER_INFO_MAX_REPORT_EVENTS,
      select: { payload: true } })).map(x => x.payload as { seqNo?: number; digest?: string });
      // An identical repeat (same seqNo, tbc and data) is idempotent.
      if (earlier.some(x => x.digest === digest)) return;
      // Beyond the cap nothing more is stored; the status read reports the anomaly.
      if (earlier.length >= CUSTOMER_INFO_MAX_REPORT_EVENTS) return;
      const inRange = customerReportSeqInRange(payload.seqNo);
      const repeated = inRange && earlier.some(x => x.seqNo === payload.seqNo);
      await tx.chargerEvent.create({ data: this.event(identity, 'NotifyCustomerInformation', id, {
        operationId: operation.id, requestId: payload.requestId, correlated: true, tbc,
        empty: payload.data === '', digest,
        // An out-of-range sequence number is flagged, never stored or expanded.
        ...(inRange ? { seqNo: payload.seqNo } : { outOfRange: true }),
        ...(repeated ? { conflict: true } : {}) }) });
    });
  }

  /** Protected transaction audit. No raw charger idTag/idToken is stored. */
  async recordTransaction(identity: ChargerIdentity, action:string,
    messageId:string, raw:unknown, fromPending=false,
    response:Record<string,unknown>={},status:'PROCESSED'|'REJECTED'|'PENDING'='PROCESSED'):Promise<void> {
    const protectedPayload={...(sanitizedOcppAudit(raw,identity.id) as {
      fingerprint:string;canonicalFingerprint:string}),response};
    await this.prisma.withPlatformTransaction(async tx=>{
      await fenceOcppEvidence(tx,identity.id,identity.connectionEpoch);
      await tx.$queryRaw`SELECT 1 FROM (
        SELECT pg_advisory_xact_lock(hashtextextended(
          ${identity.id+':audit:'+action+':'+messageId},0))
      ) AS locked`;
      const old=await tx.chargerEvent.findFirst({where:{
        charging_device_id:identity.id,action,message_id:messageId,direction:'IN',
      },select:{id:true,payload:true,processing_status:true}});
      const body=raw as {transactionId?:number;eventType?:string;transactionInfo?:{transactionId:string}};
      const transactionId=action==='StopTransaction'&&typeof body.transactionId==='number'
        ?String(body.transactionId):body.eventType==='Ended'?body.transactionInfo?.transactionId:undefined;
      const binding=transactionId&&status==='PROCESSED'&&hasSignedMeterEnvelopes(raw)
        ?await this.bindMeterTransaction(tx,identity,transactionId,raw):undefined;
      if (old) {
        if(fromPending){
          if(old.processing_status==='PENDING')await tx.chargerEvent.update({where:{id:old.id},
            data:{processing_status:status,processed_at:status==='PENDING'?null:new Date(),
              payload:{...(old.payload as Record<string,unknown>),response,
                ...(binding?{signedMeterBinding:binding}:{})} as Prisma.InputJsonValue,
              error:status==='REJECTED'?'INVALID_TRANSACTION_BOUNDARY':
                status==='PENDING'?'QUARANTINED_TERMINAL_EVIDENCE':null}});
          return;
        }
        const previous=old.payload as {fingerprint?:string;canonicalFingerprint?:string};
        if (previous.canonicalFingerprint!==protectedPayload.canonicalFingerprint &&
            previous.fingerprint!==protectedPayload.fingerprint)
          throw new Error('Raw OCPP event replay mismatch');
        if(binding && !(old.payload as {signedMeterBinding?:unknown}).signedMeterBinding)
          await tx.chargerEvent.update({where:{id:old.id},data:{payload:{
            ...(old.payload as Prisma.InputJsonObject),signedMeterBinding:binding}}});
        return;
      }
      await tx.chargerEvent.create({data:{
        organization_id:identity.organizationId,charging_device_id:identity.id,
        protocol_version:identity.version,action,message_id:messageId,
        direction:'IN',payload:{...protectedPayload,...(binding?{signedMeterBinding:binding}:{})} as Prisma.InputJsonValue,
        received_at:new Date(),
        processed_at:status==='PENDING'?null:new Date(),processing_status:status,
        ...(status==='REJECTED'?{error:'INVALID_OR_UNAUTHORIZED_TRANSACTION_EVIDENCE'}:
          status==='PENDING'?{error:'QUARANTINED_TERMINAL_EVIDENCE'}:{}),
      }});
    });
  }

  /** The key under which a transaction frame's evidence is stored. The wire reply keeps the
   * charger's message ID. OCPP-J errata 2025-04 §3.1 forbids reusing an ID after a reconnect,
   * but a charger that does so must not have new evidence mistaken for a replay: different
   * content gets a key derived from it, and identical content keeps resolving to the same key.
   * Where reuse cannot be told apart from conflicting evidence, the wire ID is kept, so the
   * existing replay checks refuse it. */
  async evidenceMessageId(identity:ChargerIdentity,action:string,messageId:string,raw:unknown):Promise<string>{
    const audit=sanitizedOcppAudit(raw,identity.id) as
      {fingerprint:string;canonicalFingerprint:string;frame?:unknown};
    const derived=`${messageId}~${audit.canonicalFingerprint.slice(-32)}`;
    return this.prisma.withPlatformTransaction(async tx=>{
      // Earlier frames with this wire ID are stored under it or under a key derived from it.
      const sameWireId=(key:string|null|undefined)=>key===messageId||!!key?.startsWith(`${messageId}~`);
      const rows=(await tx.chargerEvent.findMany({where:{organization_id:identity.organizationId,
        charging_device_id:identity.id,action,direction:'IN',
        OR:[{message_id:messageId},{message_id:{startsWith:`${messageId}~`}}]},
        select:{message_id:true,payload:true}})).filter(row=>sameWireId(row.message_id));
      if(rows.some(row=>row.message_id===derived))return derived;
      const stored=rows.map(row=>row.payload as
        {fingerprint?:string;canonicalFingerprint?:string;frame?:unknown});
      if(!stored.length||stored.some(old=>old.canonicalFingerprint===audit.canonicalFingerprint||
          old.fingerprint===audit.fingerprint))return messageId;
      if(stored.some(old=>conflictingSamples(old.frame,audit.frame)))return messageId;
      if(action!=='StartTransaction')return derived;
      // A start resent with only a new timestamp, while its session is still running, is not
      // a new transaction: keep its original key so the replay check refuses it as before.
      const start=raw as {connectorId:number;idTag:string;meterStart:number};
      const running=await tx.chargingSessionEvent.findMany({where:{
        organization_id:identity.organizationId,event_type:'TRANSACTION_STARTED',
        charging_session:{charging_device_id:identity.id,status:{in:['CHARGING','STOP_REQUESTED']},
          connector:{connector_number:start.connectorId},
          charging_token:{token_uid_hash:createHash('sha256').update(start.idTag).digest('hex')}},
      },select:{event_data:true}});
      const prefix=`${identity.id}:StartTransaction:`;
      for(const event of running){
        const data=event.event_data as {eventKey?:string;meterWh?:string};
        const key=data.eventKey?.startsWith(prefix)?data.eventKey.slice(prefix.length):undefined;
        if(sameWireId(key)&&data.meterWh===String(start.meterStart))return key!;
      }
      return derived;
    });
  }

  /** The stored answer to a refused 1.6J start, so an exact replay cannot change it. */
  async refusedStart16(identity:ChargerIdentity,messageId:string,raw:unknown):Promise<RefusedStart16|null>{
    const old=await this.prisma.withPlatformTransaction(tx=>tx.chargerEvent.findFirst({where:{
      charging_device_id:identity.id,action:'StartTransaction',message_id:messageId,
      direction:'IN',processing_status:'REJECTED',
    },select:{payload:true}}));
    const stored=old?.payload as {canonicalFingerprint?:string;response?:Partial<RefusedStart16>}|undefined;
    const answer=stored?.response;
    // Only the protocol fields go back on the wire; the stored diagnostic reason stays internal.
    return answer?.idTagInfo && answer.transactionId!==undefined &&
      stored?.canonicalFingerprint===canonicalOcppFingerprint(raw)
      ?{transactionId:answer.transactionId,idTagInfo:answer.idTagInfo}:null;
  }

  /** OCPP 1.6 §4.8: a refused start is still answered, with a transaction ID that no session
   * uses. The answer exists only once the evidence that explains it is durable. */
  async refuseStart16(identity:ChargerIdentity,messageId:string,raw:unknown,
    diagnosticReason:string):Promise<RefusedStart16>{
    const audit=sanitizedOcppAudit(raw,identity.id) as {fingerprint:string;canonicalFingerprint:string};
    return this.prisma.withPlatformTransaction(async tx=>{
      await fenceOcppEvidence(tx,identity.id,identity.connectionEpoch);
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtextextended(
        ${identity.id+':audit:StartTransaction:'+messageId},0))) AS locked`;
      const old=await tx.chargerEvent.findFirst({where:{charging_device_id:identity.id,
        action:'StartTransaction',message_id:messageId,direction:'IN',
      },select:{id:true,payload:true,processing_status:true}});
      const previous=old?.payload as {fingerprint?:string;canonicalFingerprint?:string}|undefined;
      if(previous && previous.canonicalFingerprint!==audit.canonicalFingerprint &&
          previous.fingerprint!==audit.fingerprint)
        throw new Error('Raw OCPP event replay mismatch');
      // A replay of a start that was once accepted keeps the ID the charger already holds.
      const accepted=await tx.chargingSessionEvent.findFirst({where:{
        organization_id:identity.organizationId,event_type:'TRANSACTION_STARTED',
        event_data:{path:['eventKey'],equals:`${identity.id}:StartTransaction:${messageId}`},
      },select:{charging_session:{select:{protocol_transaction_id:true}}}});
      let transactionId=Number(accepted?.charging_session.protocol_transaction_id);
      if(!Number.isSafeInteger(transactionId)||transactionId<1){
        const [next]=await tx.$queryRaw<Array<{id:number}>>`
          SELECT nextval('ocpp16_transaction_id_seq')::integer AS id`;
        transactionId=next!.id;
      }
      const response:RefusedStart16={transactionId,idTagInfo:{status:'Invalid'}};
      if(old?.processing_status==='PROCESSED')return response;
      const data={payload:{...audit,response:{...response,diagnosticReason}} as Prisma.InputJsonValue,
        processing_status:'REJECTED' as const,processed_at:new Date(),
        error:'INVALID_OR_UNAUTHORIZED_TRANSACTION_EVIDENCE'};
      if(old)await tx.chargerEvent.update({where:{id:old.id},data});
      else await tx.chargerEvent.create({data:{...data,organization_id:identity.organizationId,
        charging_device_id:identity.id,protocol_version:identity.version,action:'StartTransaction',
        message_id:messageId,direction:'IN',received_at:new Date()}});
      return response;
    });
  }

  private async bindMeterTransaction(tx:Prisma.TransactionClient,identity:ChargerIdentity,
    transactionId:string,raw:unknown){
    const matches=await tx.chargingSession.findMany({where:{charging_device_id:identity.id,
      organization_id:identity.organizationId,protocol_transaction_id:transactionId,status:'COMPLETED'},
      select:{id:true,connector_id:true,started_at:true,stopped_at:true,start_meter_wh:true,end_meter_wh:true,
        charging_token:{select:{token_uid_hash:true}}},take:2});
    const row=matches.length===1?matches[0]:undefined;
    if(!row?.started_at||!row.stopped_at||row.start_meter_wh===null||row.end_meter_wh===null)
      return {status:'SIGNED_BOUNDARIES_UNVERIFIED'};
    return {sessionId:row.id,status:bindSignedMeterAudit(raw,identity.id,{connectorId:row.connector_id,
      tokenHash:row.charging_token?.token_uid_hash??null,startedAt:row.started_at,stoppedAt:row.stopped_at,
      startWh:row.start_meter_wh.toString(),stopWh:row.end_meter_wh.toString()})};
  }

  private event(identity: ChargerIdentity, action: string, messageId: string, payload: unknown) {
    return { organization_id: identity.organizationId, charging_device_id: identity.id,
      protocol_version: identity.version, action, message_id: messageId, direction: 'IN',
      payload: payload as Prisma.InputJsonValue,
      received_at: new Date(), processed_at: new Date(), processing_status: 'PROCESSED' };
  }
}
