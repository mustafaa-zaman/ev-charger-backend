import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { ChargerEvidence } from './contract.js';
import { decideChargingTransition, type LifecycleInput, type ChargingStatus } from './lifecycle.js';
import { projectedEvseStatus } from '../ocpp/evse-status-projection.js';
import { fenceOcppEvidence, lockDeviceLifecycle } from '../ocpp/device-lifecycle-lock.js';
import { completeScheduledControls } from '../ocpp/ocpp-scheduled-control.js';
import type { VerifiedTelemetrySample } from '../ocpp/transaction-evidence.js';
import { normalizeMeterValues16, normalizeMeterValues201 } from '../ocpp/transaction-evidence.js';

export class UnmatchedChargingEvidenceError extends Error {
  constructor(message:string,readonly reasonCode?:
    'METER_REGISTER_DECREASED'|'METER_TIMESTAMP_OUT_OF_ORDER'|'STOP_BEFORE_START') {
    super(message);
  }
}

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
    // Optional electrical samples must not reject valid transaction boundaries
    // or cumulative energy that is used for final billing.
    const telemetry=(evidence.telemetry??[]).filter(sample=>
      Number.isFinite(sample.reportedAt.getTime())&&
      sample.reportedAt.getTime()<=Date.now()+5*60_000&&
      sample.value.isFinite()&&!sample.value.lt(0));
    await this.prisma.withPlatformTransaction(async (tx) => {
      // StatusNotification uses the same device lock before projecting this
      // EVSE. Acquire it before the session row to keep lock order consistent.
      await lockDeviceLifecycle(tx,evidence.port.deviceId);
      await fenceOcppEvidence(tx,evidence.port.deviceId,evidence.connectionEpoch);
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
          (typeof data.meterLocation==='string' && data.meterLocation !==
            (evidence.meterLocation??'Outlet')) ||
          (evidence.requestFingerprint && data.requestFingerprint !== evidence.requestFingerprint) ||
          prior[0]!.occurred_at.getTime() !== evidence.occurredAt.getTime()) {
          throw new UnmatchedChargingEvidenceError('Evidence key reused with changed data');
        }
        return;
      }
      const transactionId = 'protocolTransactionId' in evidence ?
        evidence.protocolTransactionId : undefined;
      if (evidence.type === 'TRANSACTION_STARTED') {
        if (!session.authorization_id) {
          throw new UnmatchedChargingEvidenceError('No approved session authorization');
        }
        const authorization = await tx.chargingAuthorization.findUnique({
          where: { id: session.authorization_id },
          select: { status: true, authorized_at: true, expires_at: true },
        });
        if (!authorization || authorization.status !== 'AUTHORIZED' ||
            !authorization.authorized_at || authorization.expires_at <= evidence.occurredAt) {
          throw new UnmatchedChargingEvidenceError('Session authorization is invalid');
        }
        if(session.charging_token_id){
          const token=await tx.chargingToken.findUnique({where:{id:session.charging_token_id},
            select:{status:true,valid_from:true,valid_until:true}});
          if(!token||token.status!=='ACTIVE'||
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
      const decision = decideChargingTransition(session.status as ChargingStatus, input);
      const openingEvent=evidence.type==='TRANSACTION_ENDED'&&session.start_meter_wh!==null?
        await tx.chargingSessionEvent.findFirst({where:{charging_session_id:session.id,
          event_type:'TRANSACTION_STARTED'},orderBy:{occurred_at:'asc'},
        select:{source:true,event_data:true}}):null;
      const openingData=openingEvent?.event_data as {meterLocation?:unknown}|undefined;
      const openingLocation=typeof openingData?.meterLocation==='string'?
        openingData.meterLocation:openingEvent?.source==='OCPP_1_6J'?'Outlet':undefined;
      const endingLocation=meter!==undefined?evidence.meterLocation??'Outlet':undefined;
      // A physically valid Ended frame can close the transaction, but an
      // Inlet register cannot price an Outlet opening (or vice versa).
      const locationMismatch=evidence.type==='TRANSACTION_ENDED'&&meter!==undefined&&
        session.start_meter_wh!==null&&
        (!openingLocation||!endingLocation||openingLocation!==endingLocation);
      const billableRegister=locationMismatch?undefined:meter;
      const precision=evidence.type==='TRANSACTION_ENDED'&&evidence.source==='OCPP_1_6J'?
        evidence.preciseMeter16:undefined;
      const preciseStart=precision?.startWh!==undefined?this.parseWh(precision.startWh):undefined;
      if(preciseStart && (session.start_meter_wh===null ||
          !preciseStart.floor().eq(session.start_meter_wh) || await tx.meterValue.findFirst({
            where:{charging_session_id:session.id,measurand:'Energy.Active.Import.Register',
              raw_event_id:{not:null},value:{lt:preciseStart}},select:{id:true},
          })))
        throw new UnmatchedChargingEvidenceError('Embedded opening register conflicts with recorded evidence',
          'METER_REGISTER_DECREASED');
      const opening=preciseStart??session.start_meter_wh;
      let prev = await tx.meterValue.findFirst({
        where: { charging_session_id: session.id,
          measurand: 'Energy.Active.Import.Register' },
        select: { measured_at: true, value: true },
        orderBy: [{ measured_at: 'desc' }, { id: 'desc' }],
      });
      if(evidence.type==='TRANSACTION_ENDED'&&session.start_meter_wh===null&&
          billableRegister!==undefined&&endingLocation){
        // With no opening boundary, periodic readings may belong to another
        // physical register. Compare only a proven matching register; an
        // ambiguous higher reading still blocks the claimed closing meter.
        const priorMeters=await tx.meterValue.findMany({where:{
          charging_session_id:session.id,measurand:'Energy.Active.Import.Register',
        },select:{id:true,measured_at:true,value:true,context:true,
          source_protocol:true,raw_event_id:true},orderBy:[
          {measured_at:'desc'},{id:'desc'},
        ]});
        const origins=await tx.chargerEvent.findMany({where:{id:{in:priorMeters.flatMap(
          row=>row.raw_event_id?[row.raw_event_id]:[])},
          charging_device_id:session.charging_device_id,
          organization_id:session.organization_id,processing_status:'PROCESSED',
        },select:{id:true,payload:true}});
        const rawById=new Map(origins.map(row=>[row.id,row.payload]));
        const locationOf=(row:typeof priorMeters[number]):string|undefined=>{
          if(!row.raw_event_id)return undefined;
          const raw=rawById.get(row.raw_event_id) as {frame?:{
            connectorId?:number;transactionId?:number;
            transactionInfo?:{transactionId?:string};meterValue?:unknown[];
          }}|undefined;
          if(!Array.isArray(raw?.frame?.meterValue))return undefined;
          try{
            const legacy=row.source_protocol==='1.6J'||row.source_protocol==='OCPP_1_6J';
            if((legacy?String(raw.frame.transactionId):raw.frame.transactionInfo?.transactionId)!==
                session.protocol_transaction_id)return undefined;
            const samples=legacy?
              normalizeMeterValues16({connectorId:raw.frame.connectorId??0,
                transactionId:raw.frame.transactionId,
                meterValue:raw.frame.meterValue as Parameters<typeof normalizeMeterValues16>[0]['meterValue']}).samples:
              normalizeMeterValues201({evseId:0,
                meterValue:raw.frame.meterValue as Parameters<typeof normalizeMeterValues201>[0]['meterValue']}).samples;
            const matches=samples.filter(sample=>sample.reportedAt.getTime()===row.measured_at.getTime()&&
              sample.meterWh.eq(row.value)&&(sample.context??null)===row.context);
            const locations=new Set(matches.map(sample=>sample.location??'Outlet'));
            return locations.size===1?[...locations][0]:undefined;
          }catch{return undefined;}
        };
        const integerStop16=evidence.source==='OCPP_1_6J'&&
          evidence.integerMeterStop16===true&&billableRegister.isInteger();
        const greater=(value:Prisma.Decimal)=>
          (integerStop16?value.floor():value).gt(billableRegister);
        const comparable=priorMeters.filter(row=>{
          const location=locationOf(row);
          if(!location&&greater(row.value))
            throw new UnmatchedChargingEvidenceError('Unverified earlier meter register',
              'METER_REGISTER_DECREASED');
          return location===endingLocation;
        });
        if(comparable.some(row=>greater(row.value)))
          throw new UnmatchedChargingEvidenceError('Decreasing energy reading','METER_REGISTER_DECREASED');
        prev=comparable[0]??null;
      }
      if (billableRegister !== undefined) {
        const measuredAt=evidence.meterMeasuredAt??evidence.occurredAt;
        const integerStop=evidence.type==='TRANSACTION_ENDED'&&evidence.source==='OCPP_1_6J'&&
          evidence.integerMeterStop16===true&&billableRegister.isInteger();
        // An integer-only 1.6 stop has whole-Wh resolution. Compare earlier
        // telemetry at that resolution while keeping the actual stop register for billing.
        const precedingRegister=integerStop?prev?.value.floor():prev?.value;
        if (prev && measuredAt < prev.measured_at) {
          // Buffering may put unchanged samples after the reported stop. Check
          // all later readings at their original precision for further energy.
          const canFollowStop=(precision?.endAt||integerStop)&&precedingRegister?.eq(billableRegister);
          const contradicts=canFollowStop?await tx.meterValue.findFirst({
            where:{charging_session_id:session.id,measurand:'Energy.Active.Import.Register',
              measured_at:{gt:measuredAt},value:{not:prev.value}},select:{id:true},
          }):true;
          if(contradicts)
            throw new UnmatchedChargingEvidenceError('Stale energy reading','METER_TIMESTAMP_OUT_OF_ORDER');
        }
        if (billableRegister.lt(0) || (precedingRegister && billableRegister.lt(precedingRegister)) ||
            (opening && billableRegister.lt(opening)))
          throw new UnmatchedChargingEvidenceError('Decreasing energy reading','METER_REGISTER_DECREASED');
      }
      // A valid OCPP transaction end does not necessarily contain a meter.
      // Physically complete the session but keep its billing evidence NULL
      // until a verified final register can be reconciled.
      const energyDifference=opening !== null && billableRegister !== undefined ?
        billableRegister.minus(opening) : undefined;
      const billableMeter=energyDifference!==undefined &&
        energyDifference.gte(0) && energyDifference.decimalPlaces()<=3;
      const updates: Prisma.ChargingSessionUpdateInput = { status: decision.status };
      if (evidence.type === 'TRANSACTION_STARTED') {
        updates.protocol_transaction_id = evidence.protocolTransactionId;
        updates.started_at = evidence.occurredAt;
        if (billableRegister !== undefined) updates.start_meter_wh = billableRegister.toString();
      } else if (evidence.type === 'TRANSACTION_ENDED') {
        updates.stopped_at = evidence.occurredAt;
        updates.completed_at = evidence.occurredAt;
        if(preciseStart)updates.start_meter_wh=preciseStart.toString();
        // The charger-supplied Ended register is verified even when the
        // opening register is missing; persist it, but NEVER bill until
        // both boundaries are established from physical evidence.
        if (billableRegister !== undefined) updates.end_meter_wh = billableRegister.toString();
        if (billableMeter) {
          const energyWh=energyDifference!;
          if (energyWh.lt(0)) throw new UnmatchedChargingEvidenceError('Negative delivered energy');
          updates.end_meter_wh = billableRegister!.toString();
          updates.energy_kwh = energyWh.div(1000);
        }
        if (session.started_at) {
          const duration = evidence.occurredAt.getTime() - session.started_at.getTime();
          if (duration < 0)
            throw new UnmatchedChargingEvidenceError('End predates start','STOP_BEFORE_START');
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
        const reason=locationMismatch?'METER_LOCATION_MISMATCH':
          energyDifference!==undefined && energyDifference.decimalPlaces()>3
            ?'UNSUPPORTED_METER_PRECISION':evidence.disputedMeter16??'INCOMPLETE_FINAL_METER_EVIDENCE';
        await tx.outboxEvent.create({data:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
          event_type:'CHARGING_METER_RECONCILIATION_REQUIRED',
          payload:{sessionId:session.id,reason},
          occurred_at:new Date(),
        }});
      }
      if(evidence.type==='TRANSACTION_ENDED'&&evidence.connectionEpoch!==undefined)
        await completeScheduledControls(tx,evidence.port.deviceId);
      await tx.chargingSessionEvent.create({ data: {
        charging_session_id: session.id, organization_id: session.organization_id,
        event_type: evidence.type, previous_status: session.status,
        new_status: decision.status,
        event_data: { eventKey: evidence.eventKey, type: evidence.type,
          protocolTransactionId: transactionId ?? null, meterWh: meter?.toString() ?? null,
          meterLocation:meter!==undefined?evidence.meterLocation??'Outlet':null,
          ...(locationMismatch?{meterLocationMismatch:true}:{}),
          ...(precision?{preciseMeter16:precision}:{}),
          ...(evidence.type==='TRANSACTION_ENDED'&&evidence.disputedMeter16?
            {disputedMeter16:evidence.disputedMeter16}:{}),
          requestFingerprint: evidence.requestFingerprint ?? null,
          sequenceNumber:evidence.sequenceNumber ?? null,
          protocolResponse:evidence.protocolResponse ?? null,
          protocolCallError:evidence.protocolCallError ?? null,
          requiresReconciliation: decision.requiresReconciliation} as Prisma.InputJsonValue,
        occurred_at: evidence.occurredAt, source: evidence.source,
      } });
      if(evidence.type==='TRANSACTION_STARTED' && transactionId){
        // A durable, correlated physical start resolves the warning for an
        // uncertain sent command. Keep the original command and alert intact.
        await tx.$executeRaw`
          INSERT INTO outbox_events(id,aggregate_type,aggregate_id,event_type,payload,occurred_at)
          SELECT gen_random_uuid(),a.aggregate_type,a.aggregate_id,
            'CHARGING_RECONCILIATION_RESOLVED',
            jsonb_build_object('sessionId',${session.id}::uuid,'commandId',c.id,
              'alertId',a.id,'reason','TRANSACTION_STARTED'),clock_timestamp()
          FROM charger_commands c JOIN outbox_events a ON
            a.aggregate_type='CHARGER_COMMAND' AND a.aggregate_id=c.id
            AND a.event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'
          WHERE c.charging_session_id=${session.id}::uuid
            AND c.charging_device_id=${evidence.port.deviceId}::uuid
            AND c.organization_id=${session.organization_id}::uuid
            AND c.command_type='REMOTE_START' AND c.status='UNKNOWN'
            AND c.sent_at IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM outbox_events r
              WHERE r.aggregate_type=a.aggregate_type AND r.aggregate_id=a.aggregate_id
                AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
                AND r.payload->>'alertId'=a.id::text)`;
      }
      if (evidence.type==='TRANSACTION_STARTED' ||
          evidence.type==='TRANSACTION_ENDED') {
        const alert=await tx.outboxEvent.findFirst({where:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
          event_type:'CHARGING_RECONCILIATION_REQUIRED'},
          orderBy:{occurred_at:'desc'},select:{id:true,occurred_at:true}});
        if(alert){
          const resolution=await tx.outboxEvent.findFirst({where:{
            aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
            event_type:'CHARGING_RECONCILIATION_RESOLVED',
            payload:{path:['alertId'],equals:alert.id}},select:{id:true}});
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
      if (billableRegister !== undefined) {
        await tx.meterValue.create({ data: {
          organization_id: session.organization_id, charging_session_id: session.id,
          charging_device_id: session.charging_device_id, station_id: session.station_id,
          evse_id: session.evse_id, connector_id: session.connector_id,
          measured_at: evidence.meterMeasuredAt ?? evidence.occurredAt,
          measurand: 'Energy.Active.Import.Register',
          value: billableRegister.toString(), unit: 'Wh', source_protocol: evidence.source,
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
