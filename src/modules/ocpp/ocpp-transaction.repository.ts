import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { sanitizedOcppAudit } from './ocpp-audit.js';
import type { ChargerIdentity } from './ocpp.types.js';
import type { PhysicalMeterSample } from './transaction-evidence.js';

export class UnmatchedTransactionEvidenceError extends Error {}

export interface MeterEvidenceBatch {
  protocolTransactionId: string;
  connectorNumber?: number;
  evseNumericId?: number;
  samples: PhysicalMeterSample[];
}

// Persist only meter evidence for an already authorized, physically started session.
// This is not a transaction creator or remote start/stop orchestration service.
@Injectable()
export class OcppTransactionRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** A meterless Updated frame is still tied to an existing physical
   * transaction; don't acknowledge and lose an orphan transaction ID.
   */
  async recordUnmetered201(identity:ChargerIdentity,messageId:string,raw:unknown,
    transactionId:string,evseNumericId?:number,connectorNumber?:number):Promise<void>{
    const matches=await this.prisma.withPlatformTransaction(tx=>
      tx.chargingSession.findMany({where:{
        organization_id:identity.organizationId,charging_device_id:identity.id,
        protocol_transaction_id:transactionId,
        status:{in:['CHARGING','STOP_REQUESTED']},
        ...(connectorNumber!==undefined||evseNumericId!==undefined?
          {connector:{
            ...(connectorNumber!==undefined?{connector_number:connectorNumber}:{}),
            ...(evseNumericId!==undefined?{evse:{evse_numeric_id:evseNumericId}}:{}),
          }}:{})
      },select:{id:true},take:2}));
    if(matches.length!==1)throw new UnmatchedTransactionEvidenceError(
      'Unmatched 2.0.1 updated transaction');
    await this.prisma.withPlatformTransaction(async tx=>{
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(
        hashtextextended(${identity.id+':TransactionEvent:'+messageId},0))) AS locked`;
      const previous=await tx.chargerEvent.findFirst({where:{
        charging_device_id:identity.id,action:'TransactionEvent',
        message_id:messageId,direction:'IN',
      },select:{payload:true}});
      const audit=sanitizedOcppAudit(raw);
      if(previous){
        if((previous.payload as {fingerprint?:string}).fingerprint !==
            (audit as {fingerprint:string}).fingerprint)
          throw new UnmatchedTransactionEvidenceError('Unmetered message replay conflict');
        return;
      }
      await tx.chargerEvent.create({data:{
        organization_id:identity.organizationId,charging_device_id:identity.id,
        protocol_version:identity.version,action:'TransactionEvent',
        message_id:messageId,direction:'IN',payload:audit,
        received_at:new Date(),processed_at:new Date(),processing_status:'PROCESSED',
      }});
    });
  }

  /** Standalone 2.0.1 MeterValues is valid even without an active charging
   * session. Unattributed station telemetry is audited but never billed.
   */
  async recordStandalone201(identity:ChargerIdentity,messageId:string,raw:unknown,
    evseNumericId:number,samples:PhysicalMeterSample[]):Promise<void>{
    if (evseNumericId>0 && samples.length) {
      const sessions=await this.prisma.withPlatformTransaction(tx=>
        tx.chargingSession.findMany({where:{
          charging_device_id:identity.id,organization_id:identity.organizationId,
          status:{in:['CHARGING','STOP_REQUESTED']},
          connector:{evse:{evse_numeric_id:evseNumericId}},
          protocol_transaction_id:{not:null},
        },select:{protocol_transaction_id:true},take:2}));
      if(sessions.length===1 && sessions[0]!.protocol_transaction_id){
        await this.recordMeterEvidence(identity,messageId,'MeterValues',raw,{
          protocolTransactionId:sessions[0]!.protocol_transaction_id!,
          evseNumericId,samples,
        });
        return;
      }
    }
    await this.prisma.withPlatformTransaction(async tx=>{
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(
        hashtextextended(${identity.id+':MeterValues:'+messageId},0))) AS locked`;
      const previous=await tx.chargerEvent.findFirst({where:{
        charging_device_id:identity.id,action:'MeterValues',
        message_id:messageId,direction:'IN',
      },select:{payload:true}});
      const audit=sanitizedOcppAudit(raw);
      if(previous){
        if((previous.payload as {fingerprint?:string}).fingerprint !==
            (audit as {fingerprint:string}).fingerprint) {
          throw new UnmatchedTransactionEvidenceError('Telemetry message replay conflict');
        }
        return;
      }
      await tx.chargerEvent.create({data:{
        organization_id:identity.organizationId,charging_device_id:identity.id,
        protocol_version:identity.version,action:'MeterValues',
        message_id:messageId,direction:'IN',payload:audit,
        received_at:new Date(),processed_at:new Date(),processing_status:'PROCESSED',
      }});
    });
  }

  async recordMeterEvidence(identity: ChargerIdentity, messageId: string, action: string,
    raw: unknown, evidence: MeterEvidenceBatch): Promise<void> {
    if (!evidence.protocolTransactionId || evidence.samples.length === 0) {
      throw new UnmatchedTransactionEvidenceError('Transaction and cumulative meter evidence required');
    }
    await this.prisma.withPlatformTransaction(async (tx) => {
      // Serialize replays across socket replacement and concurrent gateway requests.
      await tx.$queryRaw`SELECT 1 AS acquired FROM (SELECT pg_advisory_xact_lock(
        hashtextextended(${identity.id + ':' + action + ':' + messageId}, 0)
      )) AS locked`;
      const prior = await tx.chargerEvent.findFirst({
        where: { charging_device_id: identity.id, action, message_id: messageId, direction: 'IN' },
        select: { payload: true },
      });
      if (prior) {
        if ((prior.payload as {fingerprint?:string}).fingerprint !==
            (sanitizedOcppAudit(raw) as {fingerprint:string}).fingerprint) {
          throw new UnmatchedTransactionEvidenceError('OCPP message ID reused with different payload');
        }
        return;
      }
      // Transaction identity is authoritative for 2.0.1. A multi-connector
      // charger can omit EVSE/connector on Updated; supplied port fields
      // must match the already persisted session, never choose a new port.
      const sessions = await tx.chargingSession.findMany({where:{
        organization_id:identity.organizationId,charging_device_id:identity.id,
        protocol_transaction_id:evidence.protocolTransactionId,
        status:{in:['CHARGING','STOP_REQUESTED','COMPLETED']},
        ...(evidence.connectorNumber!==undefined||evidence.evseNumericId!==undefined?
          {connector:{
            ...(evidence.connectorNumber!==undefined?
              {connector_number:evidence.connectorNumber}:{}),
            ...(evidence.evseNumericId!==undefined?
              {evse:{evse_numeric_id:evidence.evseNumericId}}:{}),
          }}:{}),
      },select:{id:true,connector_id:true},take:2});
      if(sessions.length!==1)throw new UnmatchedTransactionEvidenceError(
        'No unique owned protocol transaction for meter evidence');
      const sessionId=sessions[0]!.id;
      const connectorId=sessions[0]!.connector_id;
      // Lock the authoritative session before checking monotonic meter values.
      await tx.$queryRaw`SELECT id FROM charging_sessions WHERE id = ${sessionId}::uuid FOR UPDATE`;
      const current = await tx.chargingSession.findUnique({ where: { id: sessionId },
        select: { status: true, start_meter_wh: true, organization_id: true,
          station_id: true, evse_id: true, connector_id: true,
          charging_device_id: true, protocol_transaction_id: true,
          started_at:true,stopped_at:true,start_meter_wh:true,
          end_meter_wh:true,energy_kwh:true } });
      const completed=current?.status==='COMPLETED';
      if (!current || !['CHARGING','STOP_REQUESTED','COMPLETED'].includes(current.status) ||
          (completed && (current.stopped_at===null ||
            current.energy_kwh!==null ||
            (current.start_meter_wh!==null && current.end_meter_wh!==null))) ||
          current.protocol_transaction_id !== evidence.protocolTransactionId ||
          current.charging_device_id !== identity.id || current.connector_id !== connectorId) {
        throw new UnmatchedTransactionEvidenceError('Session changed during ingestion');
      }
      const priorMeter = await tx.meterValue.findFirst({
        where: { charging_session_id: sessionId, measurand: 'Energy.Active.Import.Register' },
        orderBy: [{ measured_at: 'desc' }, { id: 'desc' }],
        select: { value: true, measured_at: true },
      });
      if ((priorMeter && !priorMeter.value.isInteger()) ||
          (current.start_meter_wh && !current.start_meter_wh.isInteger())) {
        throw new UnmatchedTransactionEvidenceError('Fractional Wh register is unsupported');
      }
      const ordered = [...evidence.samples].sort((a, b) => a.reportedAt.getTime() - b.reportedAt.getTime());
      let lastWh = priorMeter ? BigInt(priorMeter.value.toFixed(0)) :
        current.start_meter_wh ? BigInt(current.start_meter_wh.toFixed(0)) : 0n;
      let lastTime = priorMeter?.measured_at;
      const rawReadings=(raw as {meterValue?:Array<{
        timestamp:string;sampledValue:Array<{context?:string;measurand?:string}>
      }>}).meterValue??[];
      for (const sample of ordered) {
        if(completed){
          // A late frame cannot be interpreted as a closing register just
          // because it happens to be the latest reading. Only explicit
          // transaction boundary evidence can recover an invoice.
          const context=rawReadings.find(v=>new Date(v.timestamp).getTime()===sample.reportedAt.getTime())
            ?.sampledValue.find(v=>(v.measurand??'Energy.Active.Import.Register')===
              'Energy.Active.Import.Register')?.context;
          if(!['Transaction.Begin','Transaction.End'].includes(context??'') ||
            !current.started_at || !current.stopped_at ||
            sample.reportedAt < current.started_at || sample.reportedAt > current.stopped_at) {
            throw new UnmatchedTransactionEvidenceError(
              'Late readings require explicit, in-session transaction boundary evidence');
          }
        } else if (sample.meterWh < lastWh || (lastTime && sample.reportedAt < lastTime)) {
          throw new UnmatchedTransactionEvidenceError('Stale or decreasing meter evidence');
        }
        lastWh = sample.meterWh;
        lastTime = sample.reportedAt;
      }
      const event = await tx.chargerEvent.create({ data: {
        organization_id: identity.organizationId, charging_device_id: identity.id,
        protocol_version: identity.version, action, message_id: messageId, direction: 'IN',
        payload: sanitizedOcppAudit(raw), received_at: new Date(), processed_at: new Date(),
        processing_status: 'PROCESSED',
      } });
      for (let i = 0; i < ordered.length; i++) {
        const sample = ordered[i]!;
        await tx.meterValue.create({ data: {
          organization_id: current.organization_id, charging_session_id: sessionId,
          charging_device_id: identity.id, station_id: current.station_id,
          evse_id: current.evse_id, connector_id: connectorId,
          measured_at: sample.reportedAt, measurand: 'Energy.Active.Import.Register',
          value: sample.meterWh.toString(), unit: 'Wh', source_protocol: identity.version,
          context: rawReadings.find(v=>new Date(v.timestamp).getTime()===sample.reportedAt.getTime())
            ?.sampledValue.find(v=>(v.measurand??'Energy.Active.Import.Register')===
              'Energy.Active.Import.Register')?.context ?? null,
          source_message_key: `${action}:${messageId}:${i}`, raw_event_id: event.id,
        } });
      }
    });
  }
}
