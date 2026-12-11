import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { ChargerEvidence } from './contract.js';
import { decideChargingTransition, type LifecycleInput, type ChargingStatus } from './lifecycle.js';
import { projectedEvseStatus } from '../ocpp/evse-status-projection.js';
import { lockDeviceLifecycle } from '../ocpp/device-lifecycle-lock.js';
import type { VerifiedTelemetrySample } from '../ocpp/transaction-evidence.js';

export class UnmatchedChargingEvidenceError extends Error {}

// Internal hardware evidence persistence. Must be called only from a trusted,
// authenticated OCPP adapter or the explicitly selected synthetic simulator.
@Injectable()
export class ChargingEvidenceStore {
  constructor(private readonly prisma: PrismaService) {}

  async ingest(evidence: ChargerEvidence): Promise<void> {
    if (!evidence.eventKey || evidence.eventKey.length > 200 ||
        !Number.isFinite(evidence.occurredAt.getTime()) ||
        (evidence.meterMeasuredAt && !Number.isFinite(evidence.meterMeasuredAt.getTime()))) {
      throw new UnmatchedChargingEvidenceError('Invalid evidence key or timestamp');
    }
    const meter = 'meterWh' in evidence && evidence.meterWh !== undefined ?
      this.parseWh(evidence.meterWh) : undefined;
    const telemetry=evidence.telemetry??[];
    for(const sample of telemetry){
      if(!Number.isFinite(sample.reportedAt.getTime())||
          sample.reportedAt.getTime()>Date.now()+5*60_000||
          !sample.value.isFinite()||sample.value.lt(0))
        throw new UnmatchedChargingEvidenceError('Invalid electrical telemetry');
    }
    await this.prisma.withPlatformTransaction(async (tx) => {
      // StatusNotification uses the same device lock before projecting this
      // EVSE. Acquire it before the session row to keep lock order consistent.
      await lockDeviceLifecycle(tx,evidence.port.deviceId);
      await tx.$queryRaw`SELECT id FROM charging_sessions WHERE id = ${evidence.sessionId}::uuid FOR UPDATE`;
      const session = await tx.chargingSession.findUnique({
        where: { id: evidence.sessionId },
        select: { id: true, user_id: true, status: true, organization_id: true, station_id: true,
          charging_device_id: true, evse_id: true, connector_id: true,
          authorization_id: true, charging_token_id: true,
          reservation_id: true,
          protocol_transaction_id: true, started_at: true, start_meter_wh: true },
      });
      if (!session || session.organization_id !== evidence.port.organizationId ||
          session.station_id !== evidence.port.stationId ||
          session.charging_device_id !== evidence.port.deviceId ||
          session.evse_id !== evidence.port.evseId ||
          session.connector_id !== evidence.port.connectorId) {
        throw new UnmatchedChargingEvidenceError('Session or physical port does not match');
      }
      const prior = await tx.chargingSessionEvent.findMany({
        where: { charging_session_id: session.id, event_data: {
          path: ['eventKey'], equals: evidence.eventKey,
        } }, select: { event_data: true, occurred_at:true }, take: 2,
      });
      if (prior.length) {
        if (prior.length > 1) throw new UnmatchedChargingEvidenceError('Ambiguous evidence replay');
        const data = prior[0]!.event_data as Record<string, unknown>;
        if (data.type !== evidence.type || data.protocolTransactionId !==
          ('protocolTransactionId' in evidence ? evidence.protocolTransactionId ?? null : null) ||
          data.meterWh !== (meter?.toString() ?? null) ||
          (evidence.requestFingerprint && data.requestFingerprint !== evidence.requestFingerprint) ||
          prior[0]!.occurred_at.getTime() !== evidence.occurredAt.getTime()) {
          throw new UnmatchedChargingEvidenceError('Evidence key reused with changed data');
        }
        return;
      }
      const transactionId = 'protocolTransactionId' in evidence ?
        evidence.protocolTransactionId : undefined;
      const lateStart=evidence.type==='TRANSACTION_STARTED'&&
        ['CANCELLED','FAILED'].includes(session.status);
      if(lateStart){
        const cancelled=await tx.chargingSessionEvent.findFirst({where:{
          charging_session_id:session.id,event_type:{in:['START_CANCELLED','START_TIMED_OUT']},
        },select:{id:true}});
        const sent=await tx.chargerCommand.findFirst({where:{
          charging_session_id:session.id,command_type:'REMOTE_START',
          sent_at:{not:null},status:{in:['SENDING','ACKNOWLEDGED','UNKNOWN']},
        },select:{id:true}});
        if(!cancelled||!sent)throw new UnmatchedChargingEvidenceError(
          'Cancelled start lacks dispatched command recovery evidence');
      }
      if (evidence.type === 'TRANSACTION_STARTED') {
        if (!session.authorization_id) {
          throw new UnmatchedChargingEvidenceError('No approved session authorization');
        }
        const authorization = await tx.chargingAuthorization.findUnique({
          where: { id: session.authorization_id },
          select: { status: true, authorized_at: true, expires_at: true },
        });
        if (!authorization ||
            !(authorization.status === 'AUTHORIZED' ||
              lateStart && authorization.status === 'EXPIRED') ||
            !authorization.authorized_at || authorization.expires_at <= evidence.occurredAt) {
          throw new UnmatchedChargingEvidenceError('Session authorization is invalid');
        }
        if(session.charging_token_id){
          const token=await tx.chargingToken.findUnique({where:{id:session.charging_token_id},
            select:{status:true,valid_from:true,valid_until:true}});
          if(!token||!(token.status==='ACTIVE'||lateStart&&token.status==='REVOKED')||
             (token.valid_from!==null&&token.valid_from>evidence.occurredAt)||
             (token.valid_until!==null&&token.valid_until<=evidence.occurredAt))
            throw new UnmatchedChargingEvidenceError('Charging credential is revoked or expired');
        }
        if (session.protocol_transaction_id && session.protocol_transaction_id !== transactionId) {
          throw new UnmatchedChargingEvidenceError('Transaction identity conflict');
        }
        if(session.reservation_id){
          await tx.$queryRaw`SELECT id FROM reservations WHERE id=${session.reservation_id}::uuid FOR UPDATE`;
          const booking=await tx.reservation.findUnique({where:{id:session.reservation_id},
            select:{status:true,user_id:true,evse_id:true}});
          if(!booking||booking.status!=='CONFIRMED'||
             booking.user_id!==session.user_id||booking.evse_id!==session.evse_id)
            throw new UnmatchedChargingEvidenceError('Reservation is not confirmed for physical start');
          await tx.reservation.update({where:{id:session.reservation_id},
            data:{status:'ACTIVE'}});
          await tx.reservationEvent.create({data:{
            reservation_id:session.reservation_id,event_type:'RESERVATION_CONSUMED',
            previous_status:'CONFIRMED',new_status:'ACTIVE',
            event_data:{sessionId:session.id},occurred_at:evidence.occurredAt,
          }});
        }
      } else if (transactionId && session.protocol_transaction_id !== transactionId) {
        throw new UnmatchedChargingEvidenceError('Transaction identity conflict');
      }
      const input: LifecycleInput = evidence.type === 'PHYSICAL_FAILURE' ?
        { type: 'PHYSICAL_FAILURE', physicalOutcomeConfirmed: evidence.physicalOutcomeConfirmed } :
        { type: evidence.type };
      const decision = lateStart ?
        {status:'CHARGING' as ChargingStatus,changed:true,requiresReconciliation:true} :
        decideChargingTransition(session.status as ChargingStatus, input);
      const prev = await tx.meterValue.findFirst({
        where: { charging_session_id: session.id,
          measurand: 'Energy.Active.Import.Register' },
        select: { measured_at: true, value: true },
        orderBy: [{ measured_at: 'desc' }, { id: 'desc' }],
      });
      if (meter !== undefined && (meter.lt(0) ||
          (prev && (meter.lt(prev.value) ||
            (evidence.meterMeasuredAt ?? evidence.occurredAt) < prev.measured_at)) ||
          (session.start_meter_wh && meter.lt(session.start_meter_wh)))) {
        throw new UnmatchedChargingEvidenceError('Stale or decreasing energy reading');
      }
      // A valid OCPP transaction end does not necessarily contain a meter.
      // Physically complete the session but keep its billing evidence NULL
      // until a verified final register can be reconciled.
      const energyDifference=session.start_meter_wh !== null && meter !== undefined ?
        meter.minus(session.start_meter_wh) : undefined;
      const billableMeter=energyDifference!==undefined &&
        energyDifference.gte(0) && energyDifference.decimalPlaces()<=3;
      const updates: Prisma.ChargingSessionUpdateInput = { status: decision.status };
      if (evidence.type === 'TRANSACTION_STARTED') {
        updates.protocol_transaction_id = evidence.protocolTransactionId;
        updates.started_at = evidence.occurredAt;
        if(lateStart){updates.failure_code=null;updates.failure_reason=null;}
        if (meter !== undefined) updates.start_meter_wh = meter.toString();
      } else if (evidence.type === 'TRANSACTION_ENDED') {
        updates.stopped_at = evidence.occurredAt;
        updates.completed_at = evidence.occurredAt;
        // The charger-supplied Ended register is verified even when the
        // opening register is missing; persist it, but NEVER bill until
        // both boundaries are established from physical evidence.
        if (meter !== undefined) updates.end_meter_wh = meter.toString();
        if (billableMeter) {
          const energyWh=energyDifference!;
          if (energyWh.lt(0)) throw new UnmatchedChargingEvidenceError('Negative delivered energy');
          updates.end_meter_wh = meter!.toString();
          updates.energy_kwh = energyWh.div(1000);
        }
        if (session.started_at) {
          const duration = evidence.occurredAt.getTime() - session.started_at.getTime();
          if (duration < 0) throw new UnmatchedChargingEvidenceError('End predates start');
          updates.duration_seconds = BigInt(Math.floor(duration / 1000));
        }
      } else if (evidence.type === 'PHYSICAL_FAILURE' && evidence.physicalOutcomeConfirmed) {
        updates.failure_code = 'CONFIRMED_PHYSICAL_FAILURE';
        updates.failure_reason = evidence.reason;
      }
      await tx.chargingSession.update({ where: { id: session.id }, data: updates });
      if (evidence.type==='TRANSACTION_STARTED') {
        await tx.evse.update({where:{id:session.evse_id},data:{status:'CHARGING'}});
      } else if (evidence.type==='TRANSACTION_ENDED') {
        // A prior Available frame is usable only if its hardware timestamp
        // follows this physical end on the same connector.
        const projected=await projectedEvseStatus(tx,session.evse_id);
        await tx.evse.update({where:{id:session.evse_id},data:{status:projected}});
      }
      if(evidence.type==='TRANSACTION_ENDED' && session.reservation_id){
        const moved=await tx.reservation.updateMany({
          where:{id:session.reservation_id,status:'ACTIVE'},
          data:{status:'COMPLETED'},
        });
        if(moved.count){
          await tx.reservationEvent.create({data:{
            reservation_id:session.reservation_id,
            event_type:'RESERVATION_CHARGING_COMPLETED',
            previous_status:'ACTIVE',new_status:'COMPLETED',
            event_data:{sessionId:session.id},
            occurred_at:evidence.occurredAt,
          }});
          await tx.outboxEvent.create({data:{
            aggregate_type:'RESERVATION',aggregate_id:session.reservation_id,
            event_type:'RESERVATION_CONSUMED',
            payload:{reservationId:session.reservation_id,sessionId:session.id},
            occurred_at:new Date(),
          }});
        }
      }
      if (evidence.type === 'TRANSACTION_ENDED' && billableMeter) {
        await tx.outboxEvent.create({data:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
          event_type:'CHARGING_INVOICE_ACCRUAL_REQUESTED',
          occurred_at:new Date(),payload:{sessionId:session.id},
        }});
      }
      if (evidence.type==='TRANSACTION_ENDED' && !billableMeter) {
        await tx.outboxEvent.create({data:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
          event_type:'CHARGING_METER_RECONCILIATION_REQUIRED',
          payload:{sessionId:session.id,reason:'INCOMPLETE_FINAL_METER_EVIDENCE'},
          occurred_at:new Date(),
        }});
      }
      await tx.chargingSessionEvent.create({ data: {
        charging_session_id: session.id, organization_id: session.organization_id,
        event_type: evidence.type, previous_status: session.status,
        new_status: decision.status,
        event_data: { eventKey: evidence.eventKey, type: evidence.type,
          protocolTransactionId: transactionId ?? null, meterWh: meter?.toString() ?? null,
          requestFingerprint: evidence.requestFingerprint ?? null,
          sequenceNumber:evidence.sequenceNumber ?? null,
          protocolResponse:evidence.protocolResponse ?? null,
          protocolCallError:evidence.protocolCallError ?? null,
          requiresReconciliation: decision.requiresReconciliation,
          lateRecovery:lateStart} as Prisma.InputJsonValue,
        occurred_at: evidence.occurredAt, source: evidence.source,
      } });
      if (evidence.type==='TRANSACTION_STARTED' ||
          evidence.type==='TRANSACTION_ENDED') {
        if(lateStart)await tx.outboxEvent.create({data:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
          event_type:'CHARGING_LATE_START_RECOVERED',
          payload:{sessionId:session.id,protocolTransactionId:transactionId},
          occurred_at:new Date(),
        }});
        const alert=await tx.outboxEvent.findFirst({where:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
          event_type:'CHARGING_RECONCILIATION_REQUIRED'},
          orderBy:{occurred_at:'desc'},select:{id:true,occurred_at:true}});
        if(alert){
          const resolution=await tx.outboxEvent.findFirst({where:{
            aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
            event_type:'CHARGING_RECONCILIATION_RESOLVED',
            occurred_at:{gte:alert.occurred_at}},select:{id:true}});
          if(!resolution)await tx.outboxEvent.create({data:{
            aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
            event_type:'CHARGING_RECONCILIATION_RESOLVED',
            payload:{sessionId:session.id,alertId:alert.id,
              reason:evidence.type},occurred_at:new Date(),
          }});
        }
      }
      for(let i=0;i<telemetry.length;i++){
        const sample:VerifiedTelemetrySample=telemetry[i]!;
        await tx.meterValue.create({data:{
          organization_id:session.organization_id,charging_session_id:session.id,
          charging_device_id:session.charging_device_id,station_id:session.station_id,
          evse_id:session.evse_id,connector_id:session.connector_id,
          measured_at:sample.reportedAt,measurand:sample.measurand,
          value:sample.value.toString(),unit:sample.unit,source_protocol:evidence.source,
          context:sample.context??null,phase:sample.phase??null,
          source_message_key:`${evidence.eventKey}:telemetry:${i}`,
        }});
      }
      if (meter !== undefined) {
        await tx.meterValue.create({ data: {
          organization_id: session.organization_id, charging_session_id: session.id,
          charging_device_id: session.charging_device_id, station_id: session.station_id,
          evse_id: session.evse_id, connector_id: session.connector_id,
          measured_at: evidence.meterMeasuredAt ?? evidence.occurredAt,
          measurand: 'Energy.Active.Import.Register',
          value: meter.toString(), unit: 'Wh', source_protocol: evidence.source,
          source_message_key: evidence.eventKey,
        } });
      }
    });
  }

  private parseWh(value: string): Prisma.Decimal {
    if (!/^(0|[1-9]\d*)(?:\.\d+)?$/.test(value)) {
      throw new UnmatchedChargingEvidenceError('Invalid cumulative meter');
    }
    const meter=new Prisma.Decimal(value);
    if(meter.decimalPlaces()>6 || meter.gte('100000000000000'))
      throw new UnmatchedChargingEvidenceError('Cumulative meter exceeds storage precision');
    return meter;
  }
}
