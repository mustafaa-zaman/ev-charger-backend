import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { boundarySampleWithinEvent, boundarySamplesChronological,
  MAX_METER_CLOCK_SKEW_MS, normalizeMeterValues16,
  normalizeMeterValues201 } from '../ocpp/transaction-evidence.js';
import { persistedBoundaryMeasuredAt } from './persisted-boundary.js';

/**
 * Produces a durable operator reconciliation signal for stalled sessions.
 * Never marks a physical session COMPLETED/FAILED on absence of heartbeat,
 * command timeout, or an HTTP acknowledgement.
 */
@Injectable()
export class ChargingReconciliationService {
  constructor(private readonly prisma: PrismaService) {}

  private async resolveSessionAlert(tx:Prisma.TransactionClient,
    sessionId:string,reason:string,alertReason?:string):Promise<void>{
    const alert=await tx.outboxEvent.findFirst({where:{
      aggregate_type:'CHARGING_SESSION',aggregate_id:sessionId,
      event_type:'CHARGING_RECONCILIATION_REQUIRED',
      ...(alertReason?{payload:{path:['reason'],equals:alertReason}}:{})},
      orderBy:{occurred_at:'desc'},select:{id:true,occurred_at:true}});
    if(!alert)return;
    const resolved=await tx.outboxEvent.findFirst({where:{
      aggregate_type:'CHARGING_SESSION',aggregate_id:sessionId,
      event_type:'CHARGING_RECONCILIATION_RESOLVED',
      payload:{path:['alertId'],equals:alert.id}},select:{id:true}});
    if(!resolved)await tx.outboxEvent.create({data:{
      aggregate_type:'CHARGING_SESSION',aggregate_id:sessionId,
      event_type:'CHARGING_RECONCILIATION_RESOLVED',
      payload:{sessionId,alertId:alert.id,reason},occurred_at:new Date(),
    }});
  }

  private async resolveCompletedStopCommandAlerts(tx:Prisma.TransactionClient,
    commandIds:string[]):Promise<void>{
    if (commandIds.length===0) return;
    await tx.$executeRaw`
      INSERT INTO outbox_events (id,aggregate_type,aggregate_id,event_type,payload,occurred_at)
      SELECT gen_random_uuid(),a.aggregate_type,c.id,'CHARGING_RECONCILIATION_RESOLVED',
        jsonb_build_object('sessionId',c.charging_session_id,'commandId',c.id,
          'alertId',a.id,'reason',CASE WHEN c.error_code='EXPIRED_BEFORE_SEND'
            AND c.sent_at IS NULL THEN 'EXPIRED_BEFORE_SEND' ELSE 'TRANSACTION_ENDED' END),now()
      FROM outbox_events a JOIN charger_commands c ON c.id=a.aggregate_id
      WHERE c.id IN (${Prisma.join(commandIds.map(id=>Prisma.sql`${id}::uuid`))})
        AND a.aggregate_type='CHARGER_COMMAND'
        AND a.event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'
        AND NOT EXISTS (SELECT 1 FROM outbox_events r
          WHERE r.aggregate_type=a.aggregate_type AND r.aggregate_id=a.aggregate_id
            AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
            AND r.payload->>'alertId'=a.id::text)`;
  }

  private async resolveStartCommandAlerts(tx:Prisma.TransactionClient,
    commandIds:string[],reason:'TRANSACTION_STARTED'|'REMOTE_START_NEVER_SENT'|
      'TERMINAL_START_REJECTED'):Promise<void>{
    if(!commandIds.length)return;
    await tx.$executeRaw`
      INSERT INTO outbox_events(id,aggregate_type,aggregate_id,event_type,payload,occurred_at)
      SELECT gen_random_uuid(),a.aggregate_type,a.aggregate_id,'CHARGING_RECONCILIATION_RESOLVED',
        jsonb_build_object('alertId',a.id,'commandId',c.id,
          'sessionId',c.charging_session_id,'reason',${reason}::text),clock_timestamp()
      FROM charger_commands c JOIN outbox_events a ON
        a.aggregate_type='CHARGER_COMMAND' AND a.aggregate_id=c.id
        AND a.event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'
      WHERE c.id IN (${Prisma.join(commandIds.map(id=>Prisma.sql`${id}::uuid`))})
        AND NOT EXISTS (SELECT 1 FROM outbox_events r
          WHERE r.aggregate_type=a.aggregate_type AND r.aggregate_id=a.aggregate_id
            AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
            AND r.payload->>'alertId'=a.id::text)`;
  }

  async resolveStartedCommandAlerts(limit=40):Promise<void>{
    if(!Number.isInteger(limit)||limit<1||limit>100)
      throw new RangeError('Started command alert batch size must be 1-100');
    await this.prisma.withPlatformTransaction(async tx=>{
      const commands=await tx.$queryRaw<Array<{id:string}>>`
        SELECT c.id FROM charger_commands c JOIN charging_sessions s
          ON s.id=c.charging_session_id AND s.organization_id=c.organization_id
          AND s.charging_device_id=c.charging_device_id
        WHERE c.command_type='REMOTE_START' AND c.status='UNKNOWN'
          AND c.sent_at IS NOT NULL AND s.protocol_transaction_id IS NOT NULL
          AND s.status IN ('CHARGING','STOP_REQUESTED','COMPLETED')
          AND EXISTS (SELECT 1 FROM charging_session_events e
            WHERE e.charging_session_id=s.id AND e.organization_id=s.organization_id
              AND e.event_type='TRANSACTION_STARTED'
              AND e.event_data->>'protocolTransactionId'=s.protocol_transaction_id)
          AND EXISTS (SELECT 1 FROM outbox_events a
            WHERE a.aggregate_type='CHARGER_COMMAND' AND a.aggregate_id=c.id
              AND a.event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'
              AND NOT EXISTS (SELECT 1 FROM outbox_events r
                WHERE r.aggregate_type=a.aggregate_type AND r.aggregate_id=a.aggregate_id
                  AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
                  AND r.payload->>'alertId'=a.id::text))
        ORDER BY c.updated_at,c.id LIMIT ${limit} FOR UPDATE OF s SKIP LOCKED`;
      await this.resolveStartCommandAlerts(tx,commands.map(row=>row.id),'TRANSACTION_STARTED');
      // A terminal request with no physical transaction can close only a
      // proven-unsent or explicitly charger-rejected command warning. Sent
      // UNKNOWN outcomes remain open for operator/physical reconciliation.
      const terminal=await tx.$queryRaw<Array<{id:string}>>`
        SELECT c.id FROM charger_commands c JOIN charging_sessions s
          ON s.id=c.charging_session_id AND s.organization_id=c.organization_id
          AND s.charging_device_id=c.charging_device_id
        WHERE c.command_type='REMOTE_START' AND s.status IN ('CANCELLED','FAILED')
          AND s.protocol_transaction_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM charging_session_events e
            WHERE e.charging_session_id=s.id AND e.event_type='TRANSACTION_STARTED')
          AND NOT EXISTS (SELECT 1 FROM charger_events e
            WHERE e.charging_device_id=s.charging_device_id
              AND e.action='LateStartIncident' AND e.processing_status='PENDING'
              AND e.payload->>'sessionId'=s.id::text)
          AND ((c.status='REJECTED' AND c.error_code IN
            ('CHARGER_REJECTED','COMMAND_PRECONDITION_CHANGED',
              'AUTHORIZATION_NO_LONGER_VALID','FUNDING_HOLD_NO_LONGER_VALID',
              'DEFERRED_BILLING_SNAPSHOT_MISSING'))
            OR (c.status='UNKNOWN' AND c.sent_at IS NULL
              AND c.acknowledged_at IS NULL AND c.completed_at IS NULL
              AND c.error_code='EXPIRED_BEFORE_SEND'))
          AND EXISTS (SELECT 1 FROM outbox_events a
            WHERE a.aggregate_type='CHARGER_COMMAND' AND a.aggregate_id=c.id
              AND a.event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'
              AND NOT EXISTS (SELECT 1 FROM outbox_events r
                WHERE r.aggregate_type=a.aggregate_type AND r.aggregate_id=a.aggregate_id
                  AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
                  AND r.payload->>'alertId'=a.id::text))
        ORDER BY c.updated_at,c.id LIMIT ${limit} FOR UPDATE OF s SKIP LOCKED`;
      await this.resolveStartCommandAlerts(tx,terminal.map(row=>row.id),
        'TERMINAL_START_REJECTED');
    });
  }

  async resolveCompletedStopAlerts(limit=40):Promise<void>{
    if (!Number.isInteger(limit) || limit<1 || limit>100)
      throw new RangeError('Completed stop alert batch size must be 1-100');
    await this.prisma.withPlatformTransaction(async tx=>{
      // The existing evidence path owns physical completion. Settle the
      // command warning only when its exact transaction has a recorded end.
      const commands=await tx.$queryRaw<Array<{id:string}>>`
        SELECT c.id FROM charger_commands c
        JOIN charging_sessions s ON s.id=c.charging_session_id
          AND s.organization_id=c.organization_id AND s.charging_device_id=c.charging_device_id
        WHERE c.command_type='REMOTE_STOP' AND c.status='UNKNOWN'
          AND s.status='COMPLETED' AND s.stopped_at IS NOT NULL
          AND c.command_payload->>'protocolTransactionId'=s.protocol_transaction_id
          AND EXISTS (SELECT 1 FROM charging_session_events e
            WHERE e.charging_session_id=s.id AND e.event_type='TRANSACTION_ENDED'
              AND e.occurred_at=s.stopped_at
              AND e.event_data->>'protocolTransactionId'=s.protocol_transaction_id)
          AND EXISTS (SELECT 1 FROM outbox_events a
            WHERE a.aggregate_type='CHARGER_COMMAND' AND a.aggregate_id=c.id
              AND a.event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'
              AND NOT EXISTS (SELECT 1 FROM outbox_events r
                WHERE r.aggregate_type=a.aggregate_type AND r.aggregate_id=a.aggregate_id
                  AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
                  AND r.payload->>'alertId'=a.id::text))
        ORDER BY c.updated_at,c.id LIMIT ${limit} FOR UPDATE OF s SKIP LOCKED`;
      await this.resolveCompletedStopCommandAlerts(tx,commands.map(command=>command.id));
    });
  }

  /**
   * Safely release an abandoned pilot start ONLY when DB evidence proves that
   * its remote command was never sent. Unknown post-send outcomes are excluded
   * and continue through manual/charger-side reconciliation.
   */
  async recoverNeverSent(limit = 40): Promise<number> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError('Recovery batch size must be 1-100');
    }
    const neverSent = { sent_at:null,acknowledged_at:null,completed_at:null,OR: [
      { status:'UNKNOWN',error_code:'EXPIRED_BEFORE_SEND' },
      { status:'REJECTED',error_code:{in:[
        'COMMAND_PRECONDITION_CHANGED','AUTHORIZATION_NO_LONGER_VALID',
        'FUNDING_HOLD_NO_LONGER_VALID','DEFERRED_BILLING_SNAPSHOT_MISSING',
      ]} },
    ] };
    const candidates = await this.prisma.withPlatformTransaction(tx =>
      tx.chargingSession.findMany({
        where:{status:'START_REQUESTED',protocol_transaction_id:null,
          updated_at:{lt:new Date(Date.now()-120_000)},
          charger_commands:{some:{command_type:'REMOTE_START',...neverSent},
            none:{command_type:'REMOTE_START',NOT:neverSent}},
          charging_session_events:{none:{event_type:'TRANSACTION_STARTED'}}},
        select:{id:true},orderBy:[{updated_at:'asc'},{id:'asc'}],take:limit,
      }));
    let recovered=0;
    for (const {id} of candidates) {
      const changed = await this.prisma.withPlatformTransaction(async tx => {
        await tx.$queryRaw`SELECT id FROM charging_sessions WHERE id = ${id}::uuid FOR UPDATE`;
        const session=await tx.chargingSession.findUnique({where:{id},
          select:{id:true,organization_id:true,status:true,updated_at:true,
            protocol_transaction_id:true,charging_token_id:true,authorization_id:true,
            reservation_id:true,
            charger_commands:{select:{id:true,status:true,error_code:true,command_type:true,
              sent_at:true,acknowledged_at:true,completed_at:true}},
          }});
        if (!session || session.status !== 'START_REQUESTED' ||
            session.protocol_transaction_id !== null ||
            session.updated_at.getTime() >= Date.now()-120_000) return false;
        const commands=session.charger_commands.filter(c=>c.command_type==='REMOTE_START');
        if (commands.length===0 || commands.some(c=>
          c.sent_at!==null || c.acknowledged_at!==null || c.completed_at!==null ||
          !((c.status==='UNKNOWN' && c.error_code==='EXPIRED_BEFORE_SEND') ||
            (c.status==='REJECTED' && [
              'COMMAND_PRECONDITION_CHANGED','AUTHORIZATION_NO_LONGER_VALID',
              'FUNDING_HOLD_NO_LONGER_VALID',
              'DEFERRED_BILLING_SNAPSHOT_MISSING',
            ].includes(c.error_code ?? ''))))) {
          return false;
        }
        // A physical Started event is an absolute veto even if the session
        // projection is delayed or inconsistent.
        const physical=await tx.chargingSessionEvent.findFirst({where:{
          charging_session_id:id,event_type:'TRANSACTION_STARTED'},select:{id:true},
        });
        if (physical) return false;
        await tx.chargingSession.update({where:{id},data:{
          status:'FAILED',failure_code:'REMOTE_START_NEVER_SENT',
          failure_reason:'No remote command reached a charger',
        }});
        if (session.charging_token_id && !session.reservation_id) await tx.chargingToken.update({
          where:{id:session.charging_token_id},data:{status:'REVOKED'},
        });
        if (session.authorization_id) await tx.chargingAuthorization.update({
          where:{id:session.authorization_id},data:{status:'EXPIRED'},
        });
        const now=new Date();
        await tx.chargingSessionEvent.create({data:{
          organization_id:session.organization_id,charging_session_id:id,
          event_type:'START_REJECTED',previous_status:'START_REQUESTED',new_status:'FAILED',
          event_data:{reason:'REMOTE_START_NEVER_SENT'},occurred_at:now,source:'SYSTEM',
        }});
        await tx.outboxEvent.create({data:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:id,
          event_type:'CHARGING_UNSENT_START_RECOVERED',
          payload:{sessionId:id,reason:'REMOTE_START_NEVER_SENT'},occurred_at:now,
        }});
        await this.resolveSessionAlert(tx,id,'REMOTE_START_NEVER_SENT',
          'COMMAND_OUTCOME_UNCONFIRMED');
        await this.resolveStartCommandAlerts(tx,commands.map(command=>command.id),
          'REMOTE_START_NEVER_SENT');
        return true;
      });
      if (changed) recovered++;
    }
    return recovered;
  }

  /**
   * Restore stop retry eligibility after explicit rejection or proven
   * pre-dispatch expiration. Uncertain wire outcomes and physical completion
   * belong to the existing evidence path.
   */
  async reconcileRejected(limit = 40): Promise<number> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new RangeError('Rejected command batch size must be 1-100');
    // Keep completed history out of the batch in PostgreSQL. An older
    // rejection superseded by an unresolved retry cannot starve new work.
    const candidates = await this.prisma.withPlatformTransaction(tx =>
      tx.$queryRaw<Array<{id:string;charging_session_id:string;
        command_type:string;requested_at:Date;error_code:string}>>`
        SELECT c.id,c.charging_session_id,c.command_type,c.requested_at,c.error_code
        FROM charger_commands c
        JOIN charging_sessions s ON s.id=c.charging_session_id
        WHERE ((c.status='REJECTED' AND c.error_code='CHARGER_REJECTED')
          OR (c.command_type='REMOTE_STOP'
            AND ((c.status='UNKNOWN' AND c.error_code='EXPIRED_BEFORE_SEND')
              OR (c.status='REJECTED' AND c.error_code='COMMAND_PRECONDITION_CHANGED'))
            AND c.sent_at IS NULL
            AND c.acknowledged_at IS NULL AND c.completed_at IS NULL
            AND c.organization_id=s.organization_id
            AND c.charging_device_id=s.charging_device_id
            AND c.command_payload->>'protocolTransactionId'=s.protocol_transaction_id
            AND NOT EXISTS (SELECT 1 FROM charger_commands other
              WHERE other.charging_session_id=s.id AND other.id<>c.id
                AND other.command_type='REMOTE_STOP'
                AND (other.status IN ('PENDING','SENDING','ACKNOWLEDGED')
                  OR (other.status='UNKNOWN' AND (other.sent_at IS NOT NULL
                    OR other.acknowledged_at IS NOT NULL OR other.completed_at IS NOT NULL
                    OR other.error_code IS DISTINCT FROM 'EXPIRED_BEFORE_SEND'))))))
          AND ((c.command_type='REMOTE_START' AND s.status='START_REQUESTED'
                AND s.protocol_transaction_id IS NULL)
            OR (c.command_type='REMOTE_STOP' AND s.status='STOP_REQUESTED'
                AND s.protocol_transaction_id IS NOT NULL AND s.stopped_at IS NULL))
          AND NOT EXISTS (SELECT 1 FROM charging_session_events e
            WHERE e.charging_session_id=s.id
              AND e.event_data->>'eventKey'='rejected-command:'||c.id::text)
          AND NOT EXISTS (SELECT 1 FROM charging_session_events physical
            WHERE physical.charging_session_id=s.id
              AND physical.event_type=CASE WHEN c.command_type='REMOTE_START'
                THEN 'TRANSACTION_STARTED' ELSE 'TRANSACTION_ENDED' END)
          AND NOT EXISTS (SELECT 1 FROM charger_commands later
            WHERE later.charging_session_id=s.id
              AND later.command_type=c.command_type
              AND (later.requested_at,later.id)>(c.requested_at,c.id)
              AND (c.command_type='REMOTE_STOP' OR
                later.status IN ('PENDING','SENDING','ACKNOWLEDGED','UNKNOWN')))
        ORDER BY c.updated_at,c.id LIMIT ${limit}`);
    let changed=0;
    for (const command of candidates) {
      if (!command.charging_session_id) continue;
      const didChange=await this.prisma.withPlatformTransaction(async tx=>{
        const id=command.charging_session_id!;
        await tx.$queryRaw`SELECT id FROM charging_sessions WHERE id=${id}::uuid FOR UPDATE`;
        const session=await tx.chargingSession.findUnique({where:{id},
          select:{id:true,status:true,organization_id:true,protocol_transaction_id:true,
            charging_device_id:true,stopped_at:true,
            charging_token_id:true,authorization_id:true,reservation_id:true}});
        if (!session) return false;
        const expiredBeforeSend=command.error_code==='EXPIRED_BEFORE_SEND';
        const provenUnsent=expiredBeforeSend||command.error_code==='COMMAND_PRECONDITION_CHANGED';
        // A rejected earlier attempt must never revert a newer stop/start
        // command while the customer is already retrying.
        const newer=await tx.chargerCommand.findFirst({where:{
          charging_session_id:id,command_type:command.command_type,
          OR:[{requested_at:{gt:command.requested_at}},
            {requested_at:command.requested_at,id:{gt:command.id}}],
          ...(command.command_type==='REMOTE_STOP'?{}:
            {status:{in:['PENDING','SENDING','ACKNOWLEDGED','UNKNOWN']}}),
        },select:{id:true}});
        if (newer) return false;
        const isStart=command.command_type==='REMOTE_START';
        if (isStart ? session.status!=='START_REQUESTED' ||
            session.protocol_transaction_id!==null :
            session.status!=='STOP_REQUESTED' || !session.protocol_transaction_id ||
              session.stopped_at!==null) return false;
        if (provenUnsent) {
          const unsent=await tx.chargerCommand.findFirst({where:{
            id:command.id,charging_session_id:id,command_type:'REMOTE_STOP',
            charging_device_id:session.charging_device_id,organization_id:session.organization_id,
            status:expiredBeforeSend?'UNKNOWN':'REJECTED',error_code:command.error_code,sent_at:null,
            acknowledged_at:null,completed_at:null,
            command_payload:{path:['protocolTransactionId'],equals:session.protocol_transaction_id!},
          },select:{id:true}});
          if (!unsent) return false;
          const possibleDispatch=await tx.chargerCommand.findFirst({where:{
            charging_session_id:id,id:{not:command.id},command_type:'REMOTE_STOP',
            OR:[
              {status:{in:['PENDING','SENDING','ACKNOWLEDGED']}},
              {status:'UNKNOWN',OR:[{sent_at:{not:null}},{acknowledged_at:{not:null}},
                {completed_at:{not:null}},{error_code:null},{error_code:{not:'EXPIRED_BEFORE_SEND'}}]},
            ],
          },select:{id:true}});
          if (possibleDispatch) return false;
        }
        const physical=await tx.chargingSessionEvent.findFirst({where:{
          charging_session_id:id,event_type:isStart?'TRANSACTION_STARTED':'TRANSACTION_ENDED'},
          select:{id:true}});
        if (physical) return false;
        const target=isStart?'FAILED':'CHARGING',now=new Date();
        await tx.chargingSession.update({where:{id},data:{
          status:target,...(isStart?{
            failure_code:'CHARGER_REJECTED_START',
            failure_reason:'Charger explicitly rejected remote start',
          }:{})}});
        if (isStart && session.charging_token_id && !session.reservation_id) await tx.chargingToken.update({
          where:{id:session.charging_token_id},data:{status:'REVOKED'}});
        if (isStart && session.authorization_id) await tx.chargingAuthorization.update({
          where:{id:session.authorization_id},data:{status:'EXPIRED'}});
        await tx.chargingSessionEvent.create({data:{
          organization_id:session.organization_id,charging_session_id:id,
          event_type:isStart?'START_REJECTED':'STOP_REJECTED',
          previous_status:isStart?'START_REQUESTED':'STOP_REQUESTED',
          new_status:target,
          event_data:{eventKey:`rejected-command:${command.id}`,commandId:command.id,
            ...(provenUnsent?{reason:command.error_code}:{})},
          source:'SYSTEM',occurred_at:now,
        }});
        await tx.outboxEvent.create({data:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:id,
          event_type:'CHARGING_COMMAND_REJECTED',
          payload:{sessionId:id,commandId:command.id,action:command.command_type,
            newStatus:target},
          occurred_at:now,
        }});
        await this.resolveSessionAlert(tx,id,command.error_code,
          'COMMAND_OUTCOME_UNCONFIRMED');
        if (expiredBeforeSend) await this.resolveCompletedStopCommandAlerts(tx,[command.id]);
        return true;
      });
      if (didChange) changed++;
    }
    return changed;
  }

  /**
   * Recover incomplete, physically COMPLETED 2.0.1 sessions using only
   * authenticated, explicitly labeled Transaction.Begin/Transaction.End
   * cumulative register samples associated with THIS persisted transaction.
   * Unlabeled periodic samples, charger disconnects and out-of-order samples
   * cannot manufacture a start/end meter. An unresolved session stays
   * unbilled and visible in the operations reconciliation queue.
   */
  async recoverMissingMeters(limit=40):Promise<number>{
    if(!Number.isInteger(limit)||limit<1||limit>100)
      throw new RangeError('Meter reconciliation batch size must be 1-100');
    const candidates=await this.prisma.withPlatformTransaction(tx=>
      tx.$queryRaw<Array<{id:string}>>`
        SELECT s.id FROM charging_sessions s
        WHERE s.status='COMPLETED' AND s.started_at IS NOT NULL
          AND s.stopped_at IS NOT NULL AND s.protocol_transaction_id IS NOT NULL
          AND s.energy_kwh IS NULL
          AND (s.start_meter_wh IS NULL OR s.end_meter_wh IS NULL)
          AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.charging_session_id=s.id)
          AND (s.start_meter_wh IS NOT NULL OR EXISTS (
            SELECT 1 FROM meter_values m WHERE m.charging_session_id=s.id
              AND m.context='Transaction.Begin' AND m.raw_event_id IS NOT NULL
              AND m.measurand='Energy.Active.Import.Register' AND m.unit='Wh'
              AND m.source_protocol IN ('2.0.1','OCPP_2_0_1')))
          AND (s.end_meter_wh IS NOT NULL OR EXISTS (
            SELECT 1 FROM meter_values m WHERE m.charging_session_id=s.id
              AND m.context='Transaction.End' AND m.raw_event_id IS NOT NULL
              AND m.measurand='Energy.Active.Import.Register' AND m.unit='Wh'
              AND (m.source_protocol IN ('2.0.1','OCPP_2_0_1') OR
                (m.source_protocol='1.6J' AND m.measured_at=s.stopped_at
                  AND EXISTS (SELECT 1 FROM charger_events ce WHERE ce.id=m.raw_event_id
                    AND ce.action='MeterValues' AND ce.processing_status='PROCESSED')
                  AND EXISTS (SELECT 1 FROM charging_session_events e
                    WHERE e.charging_session_id=s.id AND e.event_type='TRANSACTION_ENDED'
                      AND e.source='OCPP_1_6J' AND e.event_data ? 'disputedMeter16')))))
          AND NOT EXISTS (SELECT 1 FROM outbox_events deferred
            WHERE deferred.aggregate_type='CHARGING_SESSION'
              AND deferred.aggregate_id=s.id
              AND deferred.event_type='CHARGING_METER_RECOVERY_DEFERRED'
              AND deferred.occurred_at>now()-interval '5 minutes'
              AND NOT EXISTS (SELECT 1 FROM meter_values newer
                WHERE newer.charging_session_id=s.id
                  AND newer.created_at>deferred.occurred_at))
        ORDER BY s.completed_at ASC,s.id ASC LIMIT ${limit}`);
    let recovered=0;
    for(const candidate of candidates){
      const changed=await this.prisma.withPlatformTransaction(async tx=>{
        await tx.$queryRaw`SELECT id FROM charging_sessions WHERE id=${candidate.id}::uuid FOR UPDATE`;
        const session=await tx.chargingSession.findUnique({where:{id:candidate.id},
          select:{id:true,status:true,organization_id:true,
            start_meter_wh:true,end_meter_wh:true,started_at:true,stopped_at:true,
            energy_kwh:true,duration_seconds:true,protocol_transaction_id:true,
            charging_device_id:true}});
        if(!session || session.status!=='COMPLETED' ||
          !session.started_at || !session.stopped_at ||
          !session.protocol_transaction_id || session.energy_kwh!==null) return false;
        const missingStart=session.start_meter_wh===null;
        const missingEnd=session.end_meter_wh===null;
        if(!missingStart && !missingEnd)return false;
        const disputedStop16=!missingStart&&missingEnd&&await tx.chargingSessionEvent.findFirst({where:{
          charging_session_id:session.id,source:'OCPP_1_6J',event_type:'TRANSACTION_ENDED',
          event_data:{path:['disputedMeter16'],string_contains:'METER'},
        },select:{id:true}});
        const meters=await tx.meterValue.findMany({where:{
          charging_session_id:session.id,
          charging_device_id:session.charging_device_id,
          measurand:'Energy.Active.Import.Register',unit:'Wh',
        },select:{id:true,value:true,context:true,measured_at:true,
          source_protocol:true,raw_event_id:true},orderBy:[
          {measured_at:'asc'},{id:'asc'},
        ]});
        const origins=await tx.chargerEvent.findMany({where:{
          id:{in:meters.flatMap(m=>m.raw_event_id?[m.raw_event_id]:[])},
          charging_device_id:session.charging_device_id,
          organization_id:session.organization_id,processing_status:'PROCESSED',
        },select:{id:true,payload:true}});
        const rawById=new Map(origins.map(origin=>[origin.id,origin.payload]));
        const locationFor=(m:typeof meters[number]):string|undefined=>{
          if(!m.raw_event_id)return undefined;
          const audit=rawById.get(m.raw_event_id) as {frame?:{
            transactionInfo?:{transactionId?:string};
            transactionId?:number;connectorId?:number;
            meterValue?:unknown[];
          }}|undefined;
          if(!Array.isArray(audit?.frame?.meterValue))return undefined;
          try{
            let samples;
            if(m.source_protocol==='1.6J'){
              const parsed=normalizeMeterValues16({connectorId:audit.frame.connectorId??0,
                transactionId:audit.frame.transactionId,
                meterValue:audit.frame.meterValue as Parameters<typeof normalizeMeterValues16>[0]['meterValue']});
              if(parsed.transactionId!==session.protocol_transaction_id)return undefined;
              samples=parsed.samples;
            }else{
              if(audit.frame.transactionInfo?.transactionId!==session.protocol_transaction_id)
                return undefined;
              const parsed=normalizeMeterValues201({evseId:0,
                meterValue:audit.frame.meterValue as Parameters<typeof normalizeMeterValues201>[0]['meterValue']});
              samples=parsed.samples;
            }
            const matches=samples.filter(sample=>
              sample.reportedAt.getTime()===m.measured_at.getTime() &&
              sample.meterWh.eq(m.value) && (sample.context??null)===m.context);
            const locations=new Set(matches.map(sample=>sample.location??'Outlet'));
            return locations.size===1?[...locations][0]:undefined;
          }catch{return undefined;}
        };
        const locationByMeter=new Map(meters.map(m=>[m.id,locationFor(m)]));
        const candidatesFor=(context:'Transaction.Begin'|'Transaction.End')=>{
          const boundaryAt=context==='Transaction.Begin'?session.started_at!:session.stopped_at!;
          const eligible=meters.filter(m=>m.context===context &&
            m.raw_event_id!==null &&
            locationByMeter.has(m.id) && locationByMeter.get(m.id)!==undefined &&
            (m.source_protocol==='2.0.1'||m.source_protocol==='OCPP_2_0_1') &&
            boundarySampleWithinEvent(m.measured_at,boundaryAt) &&
            m.value.gte(0));
          const distinct=[...new Set(eligible.map(m=>
            `${m.measured_at.getTime()}:${m.value.toString()}:${locationByMeter.get(m.id)}`))];
          return distinct.length===1?eligible[0]!:null;
        };
        const opening=missingStart?candidatesFor('Transaction.Begin'):null;
        let closing=missingEnd?candidatesFor('Transaction.End'):null;
        if(disputedStop16){
          const explicit=meters.filter(m=>m.source_protocol==='1.6J'&&m.context==='Transaction.End'&&
            +m.measured_at===+session.stopped_at!&&m.raw_event_id!==null&&m.value.gte(0));
          const origins=await tx.chargerEvent.findMany({where:{id:{in:explicit.map(m=>m.raw_event_id!)},
            charging_device_id:session.charging_device_id,organization_id:session.organization_id,
            action:'MeterValues',processing_status:'PROCESSED'},select:{id:true}});
          const verified=explicit.filter(m=>origins.some(origin=>origin.id===m.raw_event_id));
          closing=new Set(verified.map(m=>m.value.toString())).size===1?verified[0]!:null;
        }
        const start=missingStart?opening?.value??null:session.start_meter_wh;
        const end=missingEnd?closing?.value??null:session.end_meter_wh;
        if(start===null || end===null || end.lt(start))return false;
        const boundaries=await tx.chargingSessionEvent.findMany({where:{
          charging_session_id:session.id,event_type:{in:['TRANSACTION_STARTED','TRANSACTION_ENDED']},
        },select:{event_type:true,source:true,event_data:true},orderBy:{occurred_at:'asc'}});
        const persistedLocation=(type:'TRANSACTION_STARTED'|'TRANSACTION_ENDED')=>{
          const row=boundaries.find(item=>item.event_type===type);
          const data=row?.event_data as {meterLocation?:unknown;meterLocationMismatch?:unknown}|undefined;
          if(data?.meterLocationMismatch===true)return undefined;
          return typeof data?.meterLocation==='string'?data.meterLocation:
            row?.source==='OCPP_1_6J'?'Outlet':undefined;
        };
        const openingLocation=missingStart?opening&&locationByMeter.get(opening.id):
          persistedLocation('TRANSACTION_STARTED');
        const closingLocation=missingEnd?closing&&locationByMeter.get(closing.id):
          persistedLocation('TRANSACTION_ENDED');
        if(!openingLocation||openingLocation!==closingLocation)return false;
        if(meters.some(m=>m.raw_event_id && !locationByMeter.get(m.id)))return false;
        const comparableMeters=meters.filter(m=>m.raw_event_id===null ||
          locationByMeter.get(m.id)===openingLocation);
        const openingAt=missingStart?opening?.measured_at??null:
          await persistedBoundaryMeasuredAt(tx,{
            sessionId:session.id,organizationId:session.organization_id,
            transactionId:session.protocol_transaction_id,type:'TRANSACTION_STARTED',
            meterWh:start,physicalAt:session.started_at,
            ...(disputedStop16?{source:'OCPP_1_6J' as const}:{}),
          });
        const closingAt=missingEnd?closing?.measured_at??null:
          await persistedBoundaryMeasuredAt(tx,{
            sessionId:session.id,organizationId:session.organization_id,
            transactionId:session.protocol_transaction_id,type:'TRANSACTION_ENDED',
            meterWh:end,physicalAt:session.stopped_at,
          });
        if(!openingAt || !closingAt ||
          !boundarySamplesChronological(openingAt,closingAt))return false;
        if(comparableMeters.some(m=>m.value.lt(start) || m.value.gt(end) ||
          (disputedStop16 && m.measured_at>=closingAt && !m.value.eq(end)) ||
          m.measured_at.getTime()<session.started_at!.getTime()-MAX_METER_CLOCK_SKEW_MS ||
          m.measured_at.getTime()>session.stopped_at!.getTime()+MAX_METER_CLOCK_SKEW_MS))return false;
        // A prior invoice or issued settlement is never silently repriced.
        const invoice=await tx.invoice.findFirst({where:{
          charging_session_id:session.id,
        },select:{id:true}});
        if(invoice)return false;
        const energyWh=end.minus(start);
        if(energyWh.decimalPlaces()>3)return false;
        const duration=Math.floor((session.stopped_at.getTime()-
          session.started_at.getTime())/1000);
        if(duration<0)return false;
        await tx.chargingSession.update({where:{id:session.id},data:{
          ...(missingStart?{start_meter_wh:start.toString()}:{}),
          ...(missingEnd?{end_meter_wh:end.toString()}:{}),
          ...(session.duration_seconds===null?{duration_seconds:BigInt(duration)}:{}),
          energy_kwh:energyWh.div(1000),
        }});
        const now=new Date();
        await tx.chargingSessionEvent.create({data:{
          organization_id:session.organization_id,charging_session_id:session.id,
          event_type:'METER_EVIDENCE_RECOVERED',previous_status:'COMPLETED',
          new_status:'COMPLETED',source:'SYSTEM',occurred_at:now,
          event_data:{eventKey:`meter-recovered:${session.id}`,
            startWh:start.toString(),endWh:end.toString(),
            meterLocation:openingLocation,
            protocolTransactionId:session.protocol_transaction_id},
        }});
        await tx.outboxEvent.create({data:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
          event_type:'CHARGING_INVOICE_ACCRUAL_REQUESTED',occurred_at:now,
          payload:{sessionId:session.id,reason:'RECOVERED_VERIFIED_METERS'},
        }});
        await tx.$executeRaw`
          INSERT INTO outbox_events (id,aggregate_type,aggregate_id,event_type,payload,occurred_at)
          SELECT gen_random_uuid(),a.aggregate_type,a.aggregate_id,'CHARGING_RECONCILIATION_RESOLVED',
            jsonb_build_object('sessionId',a.aggregate_id,'alertId',a.id,'reason','RECOVERED_VERIFIED_METERS'),now()
          FROM outbox_events a
          WHERE a.aggregate_type='CHARGING_SESSION' AND a.aggregate_id=${session.id}::uuid
            AND a.event_type='CHARGING_METER_RECONCILIATION_REQUIRED'
            AND NOT EXISTS (SELECT 1 FROM outbox_events r
              WHERE r.aggregate_type=a.aggregate_type AND r.aggregate_id=a.aggregate_id
                AND r.event_type='CHARGING_RECONCILIATION_RESOLVED' AND r.payload->>'alertId'=a.id::text)`;
        return true;
      });
      if(changed)recovered++;
      else await this.prisma.withPlatformTransaction(async tx=>{
        await tx.$queryRaw`SELECT id FROM charging_sessions
          WHERE id=${candidate.id}::uuid FOR UPDATE`;
        const session=await tx.chargingSession.findUnique({where:{id:candidate.id},
          select:{status:true,energy_kwh:true}});
        if(!session||session.status!=='COMPLETED'||session.energy_kwh!==null)return;
        const recent=await tx.outboxEvent.findFirst({where:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:candidate.id,
          event_type:'CHARGING_METER_RECOVERY_DEFERRED',
          occurred_at:{gt:new Date(Date.now()-5*60_000)},
        },select:{id:true,occurred_at:true}});
        const fresh=recent&&await tx.meterValue.findFirst({where:{
          charging_session_id:candidate.id,created_at:{gt:recent.occurred_at},
        },select:{id:true}});
        if(!recent||fresh)await tx.outboxEvent.create({data:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:candidate.id,
          event_type:'CHARGING_METER_RECOVERY_DEFERRED',
          payload:{sessionId:candidate.id},occurred_at:new Date(),
        }});
      });
    }
    return recovered;
  }

  async scan(limit = 40): Promise<number> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError('Reconciliation batch size must be 1-100');
    }
    const now = Date.now();
    const candidates = await this.prisma.withPlatformTransaction((tx) =>
      tx.$queryRaw<Array<{id:string}>>`
        SELECT s.id FROM charging_sessions s
        JOIN charging_devices d ON d.id=s.charging_device_id
        WHERE ((s.status IN ('START_REQUESTED','STOP_REQUESTED')
                  AND s.updated_at<${new Date(now-120_000)})
          OR (s.status='CHARGING' AND s.updated_at<${new Date(now-180_000)}
            AND (d.connection_status<>'CONNECTED' OR d.last_heartbeat_at IS NULL
              OR d.last_heartbeat_at<${new Date(now-180_000)})))
          AND NOT EXISTS (SELECT 1 FROM outbox_events o
            WHERE o.aggregate_type='CHARGING_SESSION' AND o.aggregate_id=s.id
              AND o.event_type='CHARGING_RECONCILIATION_REQUIRED'
              AND NOT EXISTS (SELECT 1 FROM outbox_events resolved
                WHERE resolved.aggregate_type=o.aggregate_type
                  AND resolved.aggregate_id=o.aggregate_id
                  AND resolved.event_type='CHARGING_RECONCILIATION_RESOLVED'
                  AND resolved.payload->>'alertId'=o.id::text))
        ORDER BY s.updated_at,s.id LIMIT ${limit}`);
    let inserted = 0;
    for (const row of candidates) {
      const didInsert = await this.prisma.withPlatformTransaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM charging_sessions WHERE id = ${row.id}::uuid FOR UPDATE`;
        const session = await tx.chargingSession.findUnique({
          where: { id:row.id },
          select: { id:true,status:true,updated_at:true,charging_device_id:true },
        });
        if (!session) return false;
        const time = Date.now();
        const requestStalled = ['START_REQUESTED','STOP_REQUESTED'].includes(session.status) &&
          session.updated_at.getTime() < time - 120_000;
        const device = await tx.chargingDevice.findUnique({
          where:{id:session.charging_device_id},
          select:{connection_status:true,last_heartbeat_at:true},
        });
        if (!device) return false;
        const offline = device.connection_status !== 'CONNECTED' ||
          !device.last_heartbeat_at ||
          device.last_heartbeat_at.getTime() < time - 180_000;
        const chargingStalled = session.status === 'CHARGING' &&
          session.updated_at.getTime() < time - 180_000 && offline;
        if (!requestStalled && !chargingStalled) return false;
        const existing = await tx.outboxEvent.findFirst({
          where: { aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
            event_type:'CHARGING_RECONCILIATION_REQUIRED' },
          orderBy:{occurred_at:'desc'},select:{id:true,occurred_at:true},
        });
        if(existing){
          const resolved=await tx.outboxEvent.findFirst({where:{
            aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
            event_type:'CHARGING_RECONCILIATION_RESOLVED',
            payload:{path:['alertId'],equals:existing.id}},select:{id:true}});
          if(!resolved)return false;
        }
        await tx.outboxEvent.create({ data:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
          event_type:'CHARGING_RECONCILIATION_REQUIRED',
          occurred_at:new Date(),payload:{ status:session.status,
            reason:requestStalled?'COMMAND_OUTCOME_UNCONFIRMED':'CHARGER_HEARTBEAT_MISSING' },
        } });
        return true;
      });
      if (didInsert) inserted++;
    }
    return inserted;
  }
}
