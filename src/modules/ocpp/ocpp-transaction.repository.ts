import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { sanitizedOcppAudit } from './ocpp-audit.js';
import type { ChargerIdentity } from './ocpp.types.js';
import { fenceOcppEvidence, lockDeviceLifecycle } from './device-lifecycle-lock.js';
import { boundarySampleWithinEvent, MAX_METER_CLOCK_SKEW_MS, type PhysicalMeterSample,
  type VerifiedTelemetrySample } from './transaction-evidence.js';

export class UnmatchedTransactionEvidenceError extends Error {}
export class ContradictoryMeterHistoryError extends UnmatchedTransactionEvidenceError {}

export interface MeterEvidenceBatch {
  protocolTransactionId: string;
  connectorNumber?: number;
  evseNumericId?: number;
  samples: PhysicalMeterSample[];
  telemetry?: VerifiedTelemetrySample[];
}

// Persist only meter evidence for an already authorized, physically started session.
// This is not a transaction creator or remote start/stop orchestration service.
@Injectable()
export class OcppTransactionRepository {
  constructor(private readonly prisma: PrismaService) {}

  async forcedClosed(identity:ChargerIdentity,transactionId:string,
    connectorNumber?:number,evseNumericId?:number):Promise<boolean>{
    const rows=await this.prisma.withPlatformTransaction(tx=>
      tx.chargingSession.findMany({where:{organization_id:identity.organizationId,
        charging_device_id:identity.id,protocol_transaction_id:transactionId,
        status:'FAILED',failure_code:'OPERATOR_FORCE_CLOSED',
        ...(connectorNumber!==undefined||evseNumericId!==undefined?{connector:{
          ...(connectorNumber!==undefined?{connector_number:connectorNumber}:{}),
          ...(evseNumericId!==undefined?{evse:{evse_numeric_id:evseNumericId}}:{}),
        }}:{})},select:{id:true},take:2}));
    return rows.length===1;
  }

  async stageLateStartIncident(identity:ChargerIdentity,messageId:string,
    raw:unknown,sessionId:string,connectorId:string):Promise<void>{
    await this.prisma.withPlatformTransaction(async tx=>{
      await lockDeviceLifecycle(tx,identity.id);
      await fenceOcppEvidence(tx,identity.id,identity.connectionEpoch);
      const audit=sanitizedOcppAudit(raw) as Record<string,unknown>;
      const connector=await tx.connector.findUnique({where:{id:connectorId},
        select:{evse_id:true}});
      const prior=await tx.chargerEvent.findFirst({where:{
        charging_device_id:identity.id,action:'LateStartIncident',
        message_id:messageId,direction:'IN'},select:{payload:true}});
      if(prior){
        if((prior.payload as {fingerprint?:string}).fingerprint!==audit.fingerprint)
          throw new UnmatchedTransactionEvidenceError('Late start message conflict');
        return;
      }
      await tx.chargerEvent.create({data:{
        organization_id:identity.organizationId,charging_device_id:identity.id,
        protocol_version:identity.version,action:'LateStartIncident',
        message_id:messageId,direction:'IN',
        payload:{...audit,sessionId,connectorId,evseId:connector?.evse_id} as Prisma.InputJsonValue,
        received_at:new Date(),processing_status:'PENDING',
        error:'LATE_PHYSICAL_START_UNRESOLVED',
      }});
      await tx.outboxEvent.create({data:{
        aggregate_type:'CHARGING_SESSION',aggregate_id:sessionId,
        event_type:'CHARGING_RECONCILIATION_REQUIRED',
        payload:{sessionId,reason:'LATE_PHYSICAL_START_UNRESOLVED',
          chargerId:identity.id,connectorId,messageId},occurred_at:new Date(),
      }});
    });
  }

  /** A Stop dated before its start cannot close or price the session. Raise the
   * session's reconciliation alert, once, without touching the session itself. */
  async flagStopBeforeStart(identity:ChargerIdentity,sessionId:string):Promise<void>{
    await this.prisma.withPlatformTransaction(async tx=>{
      await lockDeviceLifecycle(tx,identity.id);
      await fenceOcppEvidence(tx,identity.id,identity.connectionEpoch);
      await tx.$queryRaw`SELECT id FROM charging_sessions WHERE id=${sessionId}::uuid FOR UPDATE`;
      await tx.$executeRaw`
        INSERT INTO outbox_events(id,aggregate_type,aggregate_id,event_type,payload,occurred_at)
        SELECT gen_random_uuid(),'CHARGING_SESSION',s.id,'CHARGING_RECONCILIATION_REQUIRED',
          jsonb_build_object('sessionId',s.id,'status',s.status,'reason','STOP_BEFORE_START'),
          clock_timestamp()
        FROM charging_sessions s
        WHERE s.id=${sessionId}::uuid AND s.status IN ('CHARGING','STOP_REQUESTED')
          AND NOT EXISTS (SELECT 1 FROM outbox_events a
            WHERE a.aggregate_type='CHARGING_SESSION' AND a.aggregate_id=s.id
              AND a.event_type='CHARGING_RECONCILIATION_REQUIRED'
              AND (a.payload->>'reason'='STOP_BEFORE_START' OR NOT EXISTS (
                SELECT 1 FROM outbox_events r
                WHERE r.aggregate_type=a.aggregate_type AND r.aggregate_id=a.aggregate_id
                  AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
                  AND r.payload->>'alertId'=a.id::text)))`;
    });
  }

  /** Persist authenticated but unowned 2.0.1 evidence until Started establishes
   * the pre-authorized session. A wrong port on an existing transaction is not staged. */
  async stageUnmatched201(identity:ChargerIdentity,messageId:string,raw:unknown,
    transactionId:string):Promise<boolean>{
    const seqNo=(raw as {seqNo?:unknown})?.seqNo;
    if(!Number.isSafeInteger(seqNo) || (seqNo as number)<0)
      throw new UnmatchedTransactionEvidenceError('Invalid pending sequence');
    return this.prisma.withPlatformTransaction(async tx=>{
      await fenceOcppEvidence(tx,identity.id,identity.connectionEpoch);
      const owned=await tx.chargingSession.findFirst({where:{
        charging_device_id:identity.id,organization_id:identity.organizationId,
        protocol_transaction_id:transactionId,
      },select:{id:true}});
      if(owned)return false;
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(
        hashtextextended(${identity.organizationId+':'+identity.id+':pending201:'+transactionId+':'+seqNo},0))) AS locked`;
      const audit=sanitizedOcppAudit(raw) as {fingerprint:string;canonicalFingerprint:string};
      const sequenceRows=await tx.chargerEvent.findMany({where:{
        organization_id:identity.organizationId,charging_device_id:identity.id,
        action:'TransactionEvent',direction:'IN',
        AND:[{payload:{path:['frame','transactionInfo','transactionId'],equals:transactionId}},
          {payload:{path:['frame','seqNo'],equals:seqNo as number}}],
      },select:{payload:true,processing_status:true},take:2});
      if(sequenceRows.length){
        if(sequenceRows.length!==1)
          throw new UnmatchedTransactionEvidenceError('Ambiguous pending sequence');
        const previous=sequenceRows[0]!.payload as {canonicalFingerprint?:string;fingerprint?:string};
        if(previous.canonicalFingerprint!==audit.canonicalFingerprint &&
            previous.fingerprint!==audit.fingerprint)
          throw new UnmatchedTransactionEvidenceError('Pending sequence payload conflict');
        return sequenceRows[0]!.processing_status==='PENDING';
      }
      const prior=await tx.chargerEvent.findFirst({where:{
        organization_id:identity.organizationId,charging_device_id:identity.id,
        action:'TransactionEvent',message_id:messageId,direction:'IN',
      },select:{payload:true,processing_status:true}});
      if(prior){
        const original=prior.payload as {canonicalFingerprint?:string;fingerprint?:string};
        if(original.canonicalFingerprint!==audit.canonicalFingerprint &&
            original.fingerprint!==audit.fingerprint)
          throw new UnmatchedTransactionEvidenceError('Pending event replay conflict');
        return prior.processing_status==='PENDING';
      }
      await tx.chargerEvent.create({data:{
        organization_id:identity.organizationId,charging_device_id:identity.id,
        protocol_version:identity.version,action:'TransactionEvent',message_id:messageId,
        direction:'IN',payload:audit,received_at:new Date(),processing_status:'PENDING',
        error:'WAITING_FOR_VERIFIED_STARTED',
      }});
      return true;
    });
  }

  async pending201(identity:ChargerIdentity,transactionId:string):Promise<Array<{
    id:string;messageId:string;frame:Record<string,unknown>;seqNo:number;
    canonicalFingerprint:string;tokenHash?:string;tokenType?:string;
  }>>{
    const rows=await this.prisma.withPlatformTransaction(tx=>tx.$queryRaw<Array<{
      id:string;message_id:string|null;payload:unknown;
    }>>`SELECT e.id,e.message_id,e.payload FROM charger_events e
      WHERE e.charging_device_id=${identity.id}::uuid
        AND e.organization_id=${identity.organizationId}::uuid
        AND e.action='TransactionEvent' AND e.direction='IN'
        AND e.processing_status='PENDING'
        AND e.payload #>> '{frame,transactionInfo,transactionId}'=${transactionId}
        AND NOT EXISTS(SELECT 1 FROM outbox_events o WHERE
          o.aggregate_type='CHARGER_EVENT' AND o.aggregate_id=e.id
          AND o.event_type='OCPP_PENDING_DEFERRED'
          AND o.occurred_at>now()-interval '5 minutes')
      ORDER BY e.received_at,e.id LIMIT 100`);
    return rows.flatMap(row=>{
      const audit=row.payload as {frame?:Record<string,unknown>;
        canonicalFingerprint?:string;credential?:{tokenHash:string;tokenType:string}};
      const frame=audit.frame;
      const seqNo=frame?.seqNo;
      return row.message_id && frame && typeof seqNo==='number' &&
        audit.canonicalFingerprint ?
        [{id:row.id,messageId:row.message_id,frame,seqNo,
          canonicalFingerprint:audit.canonicalFingerprint,
          ...(audit.credential?.tokenHash?{tokenHash:audit.credential.tokenHash,
            tokenType:audit.credential.tokenType}:{})}]:[];
    }).sort((a,b)=>a.seqNo-b.seqNo);
  }

  async recoverablePending201(limit=40):Promise<Array<{
    id:string;organizationId:string;transactionId:string;
  }>>{
    return this.prisma.withPlatformTransaction(tx=>tx.$queryRaw<Array<{
      id:string;organizationId:string;transactionId:string;
    }>>`SELECT e.charging_device_id AS id,e.organization_id AS "organizationId",
        e.payload #>> '{frame,transactionInfo,transactionId}' AS "transactionId"
      FROM charger_events e JOIN charging_sessions s
        ON s.charging_device_id=e.charging_device_id
        AND s.organization_id=e.organization_id
        AND s.protocol_transaction_id=e.payload #>> '{frame,transactionInfo,transactionId}'
      WHERE e.action='TransactionEvent' AND e.direction='IN'
        AND e.protocol_version='2.0.1' AND e.processing_status='PENDING'
        AND s.status IN ('CHARGING','STOP_REQUESTED','COMPLETED')
        AND NOT EXISTS(SELECT 1 FROM outbox_events o WHERE
          o.aggregate_type='CHARGER_EVENT' AND o.aggregate_id=e.id
          AND o.event_type='OCPP_PENDING_DEFERRED'
          AND o.occurred_at>now()-interval '5 minutes')
      GROUP BY e.charging_device_id,e.organization_id,
        e.payload #>> '{frame,transactionInfo,transactionId}'
      ORDER BY min(e.received_at),e.charging_device_id,
        e.payload #>> '{frame,transactionInfo,transactionId}'
      LIMIT ${limit}`);
  }

  async deferPending201(id:string,identity?:ChargerIdentity):Promise<void>{
    await this.prisma.withPlatformTransaction(async tx=>{
      if(identity)await fenceOcppEvidence(tx,identity.id,identity.connectionEpoch);
      await tx.$queryRaw`SELECT id FROM charger_events WHERE id=${id}::uuid FOR UPDATE`;
      const pending=await tx.chargerEvent.findUnique({where:{id},
        select:{processing_status:true}});
      if(!pending || pending.processing_status!=='PENDING')return;
      const recent=await tx.outboxEvent.findFirst({where:{
        aggregate_type:'CHARGER_EVENT',aggregate_id:id,event_type:'OCPP_PENDING_DEFERRED',
        occurred_at:{gt:new Date(Date.now()-5*60_000)},
      },select:{id:true}});
      if(recent)return;
      await tx.outboxEvent.create({data:{
        aggregate_type:'CHARGER_EVENT',aggregate_id:id,event_type:'OCPP_PENDING_DEFERRED',
        occurred_at:new Date(),payload:{reason:'REPLAY_REQUIRES_REVIEW'},
      }});
    });
  }

  /** A meterless Updated frame is still tied to an existing physical
   * transaction; don't acknowledge and lose an orphan transaction ID.
   */
  async recordUnmetered201(identity:ChargerIdentity,messageId:string,raw:unknown,
    transactionId:string,evseNumericId?:number,connectorNumber?:number,
    fromPending=false,response:Record<string,unknown>={}):Promise<void>{
    const matches=await this.prisma.withPlatformTransaction(tx=>
      tx.chargingSession.findMany({where:{
        organization_id:identity.organizationId,charging_device_id:identity.id,
        protocol_transaction_id:transactionId,
        OR:[{status:{in:['CHARGING','STOP_REQUESTED']}},
          {status:'FAILED',failure_code:'OPERATOR_FORCE_CLOSED'}],
        ...(connectorNumber!==undefined||evseNumericId!==undefined?
          {connector:{
            ...(connectorNumber!==undefined?{connector_number:connectorNumber}:{}),
            ...(evseNumericId!==undefined?{evse:{evse_numeric_id:evseNumericId}}:{}),
          }}:{})
      },select:{id:true},take:2}));
    if(matches.length!==1)throw new UnmatchedTransactionEvidenceError(
      'Unmatched 2.0.1 updated transaction');
    await this.prisma.withPlatformTransaction(async tx=>{
      await fenceOcppEvidence(tx,identity.id,identity.connectionEpoch);
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(
        hashtextextended(${identity.id+':TransactionEvent:'+messageId},0))) AS locked`;
      const previous=await tx.chargerEvent.findFirst({where:{
        charging_device_id:identity.id,action:'TransactionEvent',
        message_id:messageId,direction:'IN',
      },select:{id:true,payload:true,processing_status:true}});
      const audit={...(sanitizedOcppAudit(raw) as {fingerprint:string}),response};
      if(previous){
        if(fromPending){
          if(previous.processing_status==='PENDING')await tx.chargerEvent.update({
            where:{id:previous.id},data:{processing_status:'PROCESSED',processed_at:new Date(),
              payload:{...(previous.payload as Record<string,unknown>),response} as Prisma.InputJsonValue,
              error:null},
          });
          return;
        }
        if((previous.payload as {fingerprint?:string}).fingerprint !==audit.fingerprint)
          throw new UnmatchedTransactionEvidenceError('Unmetered message replay conflict');
        return;
      }
      await tx.chargerEvent.create({data:{
        organization_id:identity.organizationId,charging_device_id:identity.id,
        protocol_version:identity.version,action:'TransactionEvent',
        message_id:messageId,direction:'IN',payload:audit as Prisma.InputJsonValue,
        received_at:new Date(),processed_at:new Date(),processing_status:'PROCESSED',
      }});
    });
  }

  /** Standalone 2.0.1 MeterValues is valid even without an active charging
   * session. Unattributed station telemetry is audited but never billed.
   */
  async recordStandalone201(identity:ChargerIdentity,messageId:string,raw:unknown,
    evseNumericId:number,samples:PhysicalMeterSample[],telemetry:VerifiedTelemetrySample[]=[]):Promise<void>{
    if (evseNumericId>0 && (samples.length||telemetry.length)) {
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
          evseNumericId,samples,telemetry,
        });
        return;
      }
    }
    await this.recordUnattributedMeter(identity,messageId,raw);
  }

  /** A 1.6 connector-zero or transaction-less frame has no trustworthy
   * customer transaction identity. Retain the protected charger audit only. */
  async recordUnattributed16(identity:ChargerIdentity,messageId:string,raw:unknown,
    transactionId?:string):Promise<void>{
    if(transactionId && transactionId!=='-1'){
      const owned=await this.prisma.withPlatformTransaction(tx=>tx.chargingSession.findMany({
        where:{organization_id:identity.organizationId,charging_device_id:identity.id,
          protocol_transaction_id:transactionId},select:{id:true},take:2,
      }));
      if(owned.length!==1)throw new UnmatchedTransactionEvidenceError(
        'Unknown station-level transaction identity');
    }
    await this.recordUnattributedMeter(identity,messageId,raw);
  }

  /** -1 means StartTransaction.conf was not received. Preserve authenticated
   * terminal evidence without assigning it to a customer or settling billing. */
  async recordUnattributedStop16(identity:ChargerIdentity,messageId:string,raw:unknown):Promise<void>{
    await this.recordUnattributedMeter(identity,messageId,raw,'StopTransaction');
  }

  async recordUnmetered16(identity:ChargerIdentity,messageId:string,raw:unknown,
    transactionId:string,connectorNumber:number):Promise<void>{
    await this.recordUnattributedMeter(identity,messageId,raw,'MeterValues',async tx=>{
      const sessions=await tx.chargingSession.findMany({where:{
        organization_id:identity.organizationId,charging_device_id:identity.id,
        protocol_transaction_id:transactionId,
        connector:{connector_number:connectorNumber},
        OR:[{status:{in:['CHARGING','STOP_REQUESTED','COMPLETED']}},
          {status:'FAILED',failure_code:'OPERATOR_FORCE_CLOSED'}]},
        select:{id:true},take:2});
      if(sessions.length!==1)throw new UnmatchedTransactionEvidenceError(
        'Unknown transaction identity for meter telemetry');
    });
  }

  private async recordUnattributedMeter(identity:ChargerIdentity,messageId:string,
    raw:unknown,action='MeterValues',verify?:(tx:Prisma.TransactionClient)=>Promise<void>):
    Promise<void>{
    await this.prisma.withPlatformTransaction(async tx=>{
      await fenceOcppEvidence(tx,identity.id,identity.connectionEpoch);
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(
        hashtextextended(${identity.id+':'+action+':'+messageId},0))) AS locked`;
      if(verify)await verify(tx);
      await this.writeUnattributedMeter(tx,identity,messageId,raw,action);
    });
  }

  private async writeUnattributedMeter(tx:Prisma.TransactionClient,
    identity:ChargerIdentity,messageId:string,raw:unknown,action:string,
    prior?:{id:string;payload:Prisma.JsonValue;processing_status:string},
    fromPending=false,response:Record<string,unknown>={}):Promise<void>{
      const previous=prior??await tx.chargerEvent.findFirst({where:{
        charging_device_id:identity.id,action,
        message_id:messageId,direction:'IN',
      },select:{id:true,payload:true,processing_status:true}});
      const audit=sanitizedOcppAudit(raw);
      if(previous){
        if(fromPending&&previous.processing_status==='PENDING'){
          await tx.chargerEvent.update({where:{id:previous.id},data:{
            processing_status:'PROCESSED',processed_at:new Date(),error:null,
            payload: {
              ...(previous.payload as Record<string,unknown>),response,
            } as Prisma.InputJsonValue,
          }});
          return;
        }
        if((previous.payload as {fingerprint?:string}).fingerprint !==
            (audit as {fingerprint:string}).fingerprint) {
          throw new UnmatchedTransactionEvidenceError('Telemetry message replay conflict');
        }
        return;
      }
      await tx.chargerEvent.create({data:{
        organization_id:identity.organizationId,charging_device_id:identity.id,
        protocol_version:identity.version,action,
        message_id:messageId,direction:'IN',payload:audit,
        received_at:new Date(),processed_at:new Date(),processing_status:'PROCESSED',
      }});
  }

  /** A charger may flush a final MeterValues frame after StopTransaction.
   * Once billing has final boundaries, retain the authenticated frame as
   * transaction-correlated telemetry without changing any invoice or meter
   * boundary. An unknown transaction still fails closed. */
  async recordFinalizedTelemetry16(identity:ChargerIdentity,messageId:string,
    raw:unknown,transactionId:string,connectorNumber:number,
    telemetry:VerifiedTelemetrySample[]=[]):Promise<boolean>{
    const matches=await this.prisma.withPlatformTransaction(tx=>
      tx.chargingSession.findMany({where:{
        organization_id:identity.organizationId,charging_device_id:identity.id,
        protocol_transaction_id:transactionId,
        connector:{connector_number:connectorNumber},status:'COMPLETED',
        start_meter_wh:{not:null},end_meter_wh:{not:null},energy_kwh:{not:null},
      },select:{id:true},take:2}));
    if(matches.length!==1)return false;
    await this.prisma.withPlatformTransaction(async tx=>{
      await fenceOcppEvidence(tx,identity.id,identity.connectionEpoch);
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(
        hashtextextended(${identity.id+':MeterValues:'+messageId},0))) AS locked`;
      const session=await tx.chargingSession.findUnique({where:{id:matches[0]!.id},
        select:{status:true,protocol_transaction_id:true,energy_kwh:true,
          organization_id:true,station_id:true,evse_id:true,connector_id:true,
          connector:{select:{connector_number:true}}}});
      if(!session || session.status!=='COMPLETED' || session.energy_kwh===null ||
          session.protocol_transaction_id!==transactionId ||
          session.connector.connector_number!==connectorNumber)
        throw new UnmatchedTransactionEvidenceError('Finalized transaction changed');
      const previous=await tx.chargerEvent.findFirst({where:{
        charging_device_id:identity.id,action:'MeterValues',
        message_id:messageId,direction:'IN'},select:{payload:true}});
      const audit=sanitizedOcppAudit(raw) as Record<string,unknown>;
      if(previous){
        if((previous.payload as {fingerprint?:string}).fingerprint!==audit.fingerprint)
          throw new UnmatchedTransactionEvidenceError('Late telemetry replay conflict');
        return;
      }
      await tx.chargerEvent.create({data:{
        organization_id:identity.organizationId,charging_device_id:identity.id,
        protocol_version:identity.version,action:'MeterValues',message_id:messageId,
        direction:'IN',payload:{...audit,classification:'POST_STOP_TELEMETRY',
          sessionId:matches[0]!.id} as Prisma.InputJsonValue,
        received_at:new Date(),processed_at:new Date(),processing_status:'PROCESSED',
      }});
      for(let i=0;i<telemetry.length;i++){
        const sample=telemetry[i]!;
        await tx.meterValue.create({data:{
          organization_id:session.organization_id,charging_session_id:matches[0]!.id,
          charging_device_id:identity.id,station_id:session.station_id,
          evse_id:session.evse_id,connector_id:session.connector_id,
          measured_at:sample.reportedAt,measurand:sample.measurand,
          value:sample.value.toString(),unit:sample.unit,source_protocol:identity.version,
          context:sample.context??null,phase:sample.phase??null,
          source_message_key:`MeterValues:${messageId}:telemetry:${i}`,
        }});
      }
    });
    return true;
  }

  async recordMeterEvidence(identity: ChargerIdentity, messageId: string, action: string,
    raw: unknown, evidence: MeterEvidenceBatch, fromPending=false,
    response:Record<string,unknown>={}): Promise<void> {
    if (!evidence.protocolTransactionId ||
        (evidence.samples.length === 0 && !evidence.telemetry?.length)) {
      throw new UnmatchedTransactionEvidenceError('Transaction and cumulative meter evidence required');
    }
    await this.prisma.withPlatformTransaction(async (tx) => {
      await fenceOcppEvidence(tx,identity.id,identity.connectionEpoch);
      // Serialize replays across socket replacement and concurrent gateway requests.
      await tx.$queryRaw`SELECT 1 AS acquired FROM (SELECT pg_advisory_xact_lock(
        hashtextextended(${identity.id + ':' + action + ':' + messageId}, 0)
      )) AS locked`;
      const prior = await tx.chargerEvent.findFirst({
        where: { charging_device_id: identity.id, action, message_id: messageId, direction: 'IN' },
        select: { id:true,payload: true,processing_status:true },
      });
      if (prior && !(fromPending && prior.processing_status==='PENDING')) {
        if(fromPending)return;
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
        OR:[{status:{in:['CHARGING','STOP_REQUESTED','COMPLETED']}},
          {status:'FAILED',failure_code:'OPERATOR_FORCE_CLOSED'}],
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
          failure_code:true,
          started_at:true,stopped_at:true,
          end_meter_wh:true,energy_kwh:true } });
      if(current?.status==='FAILED'&&
          current.failure_code==='OPERATOR_FORCE_CLOSED'&&
          current.protocol_transaction_id===evidence.protocolTransactionId&&
          current.charging_device_id===identity.id&&current.connector_id===connectorId){
        await this.writeUnattributedMeter(tx,identity,messageId,raw,action,
          prior??undefined,fromPending,response);
        return;
      }
      const completed=current?.status==='COMPLETED';
      if (!current || !['CHARGING','STOP_REQUESTED','COMPLETED'].includes(current.status) ||
          (completed && (current.stopped_at===null ||
            current.energy_kwh!==null ||
            (current.start_meter_wh!==null && current.end_meter_wh!==null))) ||
          current.protocol_transaction_id !== evidence.protocolTransactionId ||
          current.charging_device_id !== identity.id || current.connector_id !== connectorId) {
        throw new UnmatchedTransactionEvidenceError('Session changed during ingestion');
      }
      const openingEvent=evidence.samples.length?await tx.chargingSessionEvent.findFirst({where:{
        charging_session_id:sessionId,event_type:'TRANSACTION_STARTED',
      },orderBy:{occurred_at:'asc'},select:{source:true,event_data:true}}):null;
      const openingData=openingEvent?.event_data as {meterLocation?:unknown}|undefined;
      const openingLocation=typeof openingData?.meterLocation==='string'?
        openingData.meterLocation:openingEvent?.source==='OCPP_1_6J'?'Outlet':undefined;
      // Keep every authenticated frame in charger_events, but only comparable
      // registers may enter the session's monotonic and billing meter stream.
      const ordered=evidence.samples.filter(sample=>!openingLocation||
        (sample.location??'Outlet')===openingLocation)
        .sort((a,b)=>a.reportedAt.getTime()-b.reportedAt.getTime());
      let previousBatch: PhysicalMeterSample | undefined;
      for (const sample of ordered) {
        if(sample.reportedAt.getTime()>Date.now()+MAX_METER_CLOCK_SKEW_MS)
          throw new UnmatchedTransactionEvidenceError('Future-dated meter sample');
        if(completed){
          // A late frame cannot be interpreted as a closing register just
          // because it happens to be the latest reading. Only explicit
          // transaction boundary evidence can recover an invoice.
          const context=sample.context;
          if(!['Transaction.Begin','Transaction.End'].includes(context??'') ||
            !current.started_at || !current.stopped_at ||
            !boundarySampleWithinEvent(sample.reportedAt,
              context==='Transaction.Begin'?current.started_at:current.stopped_at)) {
            throw new UnmatchedTransactionEvidenceError(
              'Late readings require explicit, in-session transaction boundary evidence');
          }
        } else {
          // Nearest stored registers on both sides of this sample, in one round trip.
          const [near]=await tx.$queryRaw<Array<{
            before:Prisma.Decimal|null;after:Prisma.Decimal|null}>>`
            SELECT (SELECT value FROM meter_values WHERE charging_session_id=${sessionId}::uuid
                AND measurand='Energy.Active.Import.Register'
                AND measured_at<=${sample.reportedAt}
                ORDER BY measured_at DESC,id DESC LIMIT 1) AS before,
              (SELECT value FROM meter_values WHERE charging_session_id=${sessionId}::uuid
                AND measurand='Energy.Active.Import.Register'
                AND measured_at>${sample.reportedAt}
                ORDER BY measured_at,id LIMIT 1) AS after`;
          const before=near?.before, after=near?.after;
          const lower=before ?? current.start_meter_wh ?? new Prisma.Decimal(0);
          if (sample.meterWh.lt(lower) || (after && sample.meterWh.gt(after)) ||
              (previousBatch && (sample.reportedAt.getTime()===previousBatch.reportedAt.getTime()
                ? !sample.meterWh.eq(previousBatch.meterWh) : sample.meterWh.lt(previousBatch.meterWh)))) {
            throw new ContradictoryMeterHistoryError('Contradictory meter history');
          }
        }
        previousBatch=sample;
      }
      const event = prior && fromPending ? await tx.chargerEvent.update({
        where:{id:prior.id},data:{processing_status:'PROCESSED',processed_at:new Date(),
          payload:{...(prior.payload as Record<string,unknown>),response} as Prisma.InputJsonValue,
          error:null},
      }) : await tx.chargerEvent.create({ data: {
        organization_id: identity.organizationId, charging_device_id: identity.id,
        protocol_version: identity.version, action, message_id: messageId, direction: 'IN',
        payload: {...(sanitizedOcppAudit(raw) as Record<string,unknown>),response} as Prisma.InputJsonValue,
        received_at: new Date(), processed_at: new Date(),
        processing_status: 'PROCESSED',
      } });
      const port={organization_id:current.organization_id,charging_session_id:sessionId,
        charging_device_id:identity.id,station_id:current.station_id,
        evse_id:current.evse_id,connector_id:connectorId,
        source_protocol:identity.version,raw_event_id:event.id};
      const rows=[
        ...ordered.map((sample,i)=>({...port,
          measured_at:sample.reportedAt,measurand:'Energy.Active.Import.Register',
          value:sample.meterWh.toString(),unit:'Wh',
          context:sample.context??null,phase:sample.phase??null,
          source_message_key:`${action}:${messageId}:${i}`})),
        ...(evidence.telemetry??[]).map((sample,i)=>({...port,
          measured_at:sample.reportedAt,measurand:sample.measurand,
          value:sample.value.toString(),unit:sample.unit,
          context:sample.context??null,phase:sample.phase??null,
          source_message_key:`${action}:${messageId}:telemetry:${i}`})),
      ];
      if(rows.length)await tx.meterValue.createMany({data:rows});
    });
  }
}
