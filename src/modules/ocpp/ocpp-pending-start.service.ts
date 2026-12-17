import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { ApiException } from '../../common/api-exception.js';
import { PrismaService } from '../../database/prisma.service.js';
import { lockDeviceLifecycle, lockLeaseGeneration } from './device-lifecycle-lock.js';
import { currentAvailableConnectorReceipt, currentAvailableAfterStartTimeout } from './connector-start-eligibility.js';
import { connectionTimeoutMatches, pendingStartDeadline } from './pending-start-timeout.js';

type Tx=Prisma.TransactionClient;
type StartCommand={id:string;status:string;sent_at:Date|null;
  acknowledged_at:Date|null;
  command_payload:Prisma.JsonValue;requested_at:Date};

@Injectable()
export class OcppPendingStartService {
  constructor(private readonly prisma:PrismaService){}

  private deadline(command:StartCommand):Date|null{
    const seconds=(command.command_payload as {connectionTimeoutSeconds?:unknown})
      .connectionTimeoutSeconds;
    return pendingStartDeadline(command.acknowledged_at??command.sent_at,
      typeof seconds==='number'?seconds:null);
  }

  private async resolveAlert(tx:Tx,sessionId:string,reason:string):Promise<void>{
    const alert=await tx.outboxEvent.findFirst({where:{
      aggregate_type:'CHARGING_SESSION',aggregate_id:sessionId,
      event_type:'CHARGING_RECONCILIATION_REQUIRED'},
      orderBy:{occurred_at:'desc'},select:{id:true,occurred_at:true}});
    if(!alert)return;
    const prior=await tx.outboxEvent.findFirst({where:{
      aggregate_type:'CHARGING_SESSION',aggregate_id:sessionId,
      event_type:'CHARGING_RECONCILIATION_RESOLVED',
      payload:{path:['alertId'],equals:alert.id}},select:{id:true}});
    if(!prior)await tx.outboxEvent.create({data:{
      aggregate_type:'CHARGING_SESSION',aggregate_id:sessionId,
      event_type:'CHARGING_RECONCILIATION_RESOLVED',
      payload:{sessionId,reason,alertId:alert.id},occurred_at:new Date(),
    }});
  }

  private async resolveStartCommandAlerts(tx:Tx,sessionId:string,reason:string):Promise<void>{
    await tx.$executeRaw`
      INSERT INTO outbox_events(id,aggregate_type,aggregate_id,event_type,payload,occurred_at)
      SELECT gen_random_uuid(),a.aggregate_type,a.aggregate_id,
        'CHARGING_RECONCILIATION_RESOLVED',
        jsonb_build_object('alertId',a.id,'commandId',c.id,
          'sessionId',${sessionId}::uuid,'reason',${reason}::text),clock_timestamp()
      FROM charger_commands c JOIN outbox_events a ON
        a.aggregate_type='CHARGER_COMMAND' AND a.aggregate_id=c.id
        AND a.event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'
      WHERE c.charging_session_id=${sessionId}::uuid AND c.command_type='REMOTE_START'
        AND NOT EXISTS (SELECT 1 FROM outbox_events r WHERE r.aggregate_type=a.aggregate_type
          AND r.aggregate_id=a.aggregate_id AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
          AND r.payload->>'alertId'=a.id::text)`;
  }

  private async finalize(tx:Tx,session:{id:string;organization_id:string;
    charging_token_id:string|null;authorization_id:string|null;
    reservation_id:string|null},status:'FAILED'|'CANCELLED',
    reason:string,source:'SYSTEM'|'APP'):Promise<void>{
    await tx.chargingSession.update({where:{id:session.id},data:{status,
      failure_code:reason,failure_reason:reason}});
    if(session.charging_token_id && !session.reservation_id)
      await tx.chargingToken.update({where:{id:session.charging_token_id},
        data:{status:'REVOKED'}});
    if(session.authorization_id)
      await tx.chargingAuthorization.update({where:{id:session.authorization_id},
        data:{status:'EXPIRED'}});
    await tx.chargingSessionEvent.create({data:{
      organization_id:session.organization_id,charging_session_id:session.id,
      event_type:status==='CANCELLED'?'START_CANCELLED':'START_TIMED_OUT',
      previous_status:'START_REQUESTED',new_status:status,
      event_data:{reason},occurred_at:new Date(),source,
    }});
    await this.resolveAlert(tx,session.id,reason);
  }

  async cancelCustomer(userId:string,sessionId:string):Promise<{
    sessionId:string;status:'CANCELLED'|'CANCELLATION_PENDING';
    pendingStartDeadline:Date|null}>{
    return this.prisma.withPlatformTransaction(async tx=>{
      const initial=await tx.chargingSession.findUnique({where:{id:sessionId},
        select:{charging_device_id:true,user_id:true}});
      if(!initial || initial.user_id!==userId)
        throw new ApiException('CHARGING_SESSION_NOT_FOUND','Charging session not found',404);
      await lockDeviceLifecycle(tx,initial.charging_device_id);
      await tx.$queryRaw`SELECT id FROM charging_sessions WHERE id=${sessionId}::uuid FOR UPDATE`;
      const session=await tx.chargingSession.findUnique({where:{id:sessionId},select:{
        id:true,user_id:true,organization_id:true,charging_device_id:true,
        status:true,protocol_transaction_id:true,charging_token_id:true,
        authorization_id:true,reservation_id:true,
      }});
      if(!session || session.user_id!==userId)
        throw new ApiException('CHARGING_SESSION_NOT_FOUND','Charging session not found',404);
      if(session.status==='CANCELLED')return {sessionId,status:'CANCELLED',
        pendingStartDeadline:null};
      if(session.status!=='START_REQUESTED' || session.protocol_transaction_id)
        throw new ApiException('CANCEL_NOT_PENDING',
          'Use Remote Stop after physical charging starts',409);
      const commands=await tx.chargerCommand.findMany({where:{
        charging_session_id:sessionId,command_type:'REMOTE_START'},
        select:{id:true,status:true,sent_at:true,acknowledged_at:true,command_payload:true,
          requested_at:true},orderBy:[{requested_at:'desc'},{id:'desc'}]});
      if(!commands.length)throw new ApiException('START_COMMAND_MISSING',
        'Start command requires operator reconciliation',409);
      // Lock each command before deciding it was never put on the wire. The
      // final socket gate writes sent_at under the same row lock.
      for(const command of commands){
        await tx.$queryRaw`SELECT id FROM charger_commands WHERE id=${command.id}::uuid FOR UPDATE`;
      }
      const current=await tx.chargerCommand.findMany({where:{
        charging_session_id:sessionId,command_type:'REMOTE_START'},
        select:{id:true,status:true,sent_at:true,error_code:true}});
      const mayHaveReached=current.some(c=>
        (['ACKNOWLEDGED','UNKNOWN'].includes(c.status) &&
          c.error_code!=='EXPIRED_BEFORE_SEND') ||
        !!c.sent_at && !(c.status==='REJECTED'&&c.error_code==='CHARGER_REJECTED'));
      if(!mayHaveReached){
        await tx.chargerCommand.updateMany({where:{
          charging_session_id:sessionId,command_type:'REMOTE_START',
          status:{in:['PENDING','SENDING']},sent_at:null},
          data:{status:'REJECTED',error_code:'CUSTOMER_CANCELLED_BEFORE_SEND'}});
        const physical=await tx.chargingSessionEvent.findFirst({where:{
          charging_session_id:sessionId,event_type:'TRANSACTION_STARTED'},select:{id:true}});
        if(!physical){
          await this.finalize(tx,session,'CANCELLED','CUSTOMER_CANCELLED_BEFORE_START','APP');
          await this.resolveStartCommandAlerts(tx,sessionId,'CUSTOMER_CANCELLED_BEFORE_SEND');
          return {sessionId,status:'CANCELLED',pendingStartDeadline:null};
        }
      }
      const requested=await tx.chargingSessionEvent.findFirst({where:{
        charging_session_id:sessionId,event_type:'START_CANCELLATION_REQUESTED'},
        select:{id:true}});
      if(!requested)await tx.chargingSessionEvent.create({data:{
        organization_id:session.organization_id,charging_session_id:sessionId,
        event_type:'START_CANCELLATION_REQUESTED',previous_status:'START_REQUESTED',
        new_status:'START_REQUESTED',event_data:{reason:'CUSTOMER_REQUEST'},
        occurred_at:new Date(),source:'APP',
      }});
      return {sessionId,status:'CANCELLATION_PENDING',
        pendingStartDeadline:this.deadline(commands[0]!)};
    });
  }

  /** Automatic release requires the charger's own timeout and a later
   * Available frame on the same uninterrupted connection. Timer alone never
   * releases a physical EVSE. Reconnect or missing configuration stays open. */
  async recoverTimedOut(limit=40):Promise<number>{
    const candidates=await this.prisma.withPlatformTransaction(tx=>
      tx.$queryRaw<Array<{id:string;charging_device_id:string}>>`
        SELECT s.id,s.charging_device_id FROM charging_sessions s
        JOIN charger_commands cmd ON cmd.charging_session_id=s.id
        JOIN connectors c ON c.id=s.connector_id
        JOIN charging_devices d ON d.id=s.charging_device_id
        WHERE s.status='START_REQUESTED' AND s.protocol_transaction_id IS NULL
          AND cmd.command_type='REMOTE_START' AND cmd.status='ACKNOWLEDGED'
          AND cmd.acknowledged_at IS NOT NULL
          AND cmd.acknowledged_at + (CASE
            WHEN (cmd.command_payload->>'connectionTimeoutSeconds') ~ '^[1-9][0-9]{0,4}$'
            THEN (cmd.command_payload->>'connectionTimeoutSeconds')::integer
            ELSE 0 END * interval '1 second')<=now()
          AND (cmd.command_payload->>'connectionTimeoutSeconds') ~ '^[1-9][0-9]{0,4}$'
          AND (CASE WHEN (cmd.command_payload->>'connectionTimeoutSeconds') ~
            '^[1-9][0-9]{0,4}$' THEN (cmd.command_payload->>'connectionTimeoutSeconds')::integer
            ELSE 0 END) BETWEEN 1 AND 86400
        ORDER BY CASE WHEN c.current_status='AVAILABLE'
          AND d.connection_status='CONNECTED'
          AND d.last_connected_at IS NOT NULL
          AND d.last_heartbeat_at>now()-interval '180 seconds'
          AND (d.vendor_configuration->'ocppConnectionTimeout'->>'seconds')=
            (cmd.command_payload->>'connectionTimeoutSeconds')
          AND (d.vendor_configuration->'ocppConnectionTimeout'->>'verifiedAt')=
            (cmd.command_payload->>'connectionTimeoutVerifiedAt')
          AND d.last_connected_at<=cmd.sent_at
          AND ${currentAvailableAfterStartTimeout}
          THEN 0 ELSE 1 END,s.created_at,s.id LIMIT ${limit}`);
    let recovered=0;
    for(const candidate of candidates){
      const done=await this.prisma.withPlatformTransaction(async tx=>{
        await lockDeviceLifecycle(tx,candidate.charging_device_id);
        await tx.$queryRaw`SELECT id FROM charging_sessions WHERE id=${candidate.id}::uuid FOR UPDATE`;
        const session=await tx.chargingSession.findUnique({where:{id:candidate.id},
          select:{id:true,organization_id:true,charging_device_id:true,
            status:true,protocol_transaction_id:true,charging_token_id:true,
            authorization_id:true,reservation_id:true,connector_id:true}});
        if(!session || session.status!=='START_REQUESTED'||
            session.protocol_transaction_id)return false;
        const command=await tx.chargerCommand.findFirst({where:{
          charging_session_id:session.id,command_type:'REMOTE_START',
          status:'ACKNOWLEDGED',sent_at:{not:null}},
          select:{id:true,status:true,sent_at:true,acknowledged_at:true,command_payload:true,
            requested_at:true},orderBy:{requested_at:'desc'}});
        if(!command)return false;
        const deadline=this.deadline(command);
        if(!deadline || deadline>new Date())return false;
        await lockLeaseGeneration(tx,session.charging_device_id);
        await tx.$queryRaw`SELECT epoch FROM ocpp_connection_leases
          WHERE charging_device_id=${session.charging_device_id}::uuid FOR SHARE`;
        const device=await tx.chargingDevice.findUnique({where:{id:session.charging_device_id},
          select:{connection_status:true,last_connected_at:true,last_heartbeat_at:true,
            vendor_configuration:true}});
        const payload=command.command_payload as {connectionTimeoutSeconds?:unknown;
          connectionTimeoutVerifiedAt?:unknown};
        if(!device || device.connection_status!=='CONNECTED'||
            !device.last_connected_at || device.last_connected_at>command.sent_at! ||
            !device.last_heartbeat_at ||
            Date.now()-device.last_heartbeat_at.getTime()>180_000||
            typeof payload.connectionTimeoutSeconds!=='number'||
            !connectionTimeoutMatches(device.vendor_configuration,device.last_connected_at,
              payload.connectionTimeoutSeconds,payload.connectionTimeoutVerifiedAt))return false;
        const [closing]=await tx.$queryRaw<Array<{eligible:boolean}>>`
          SELECT c.current_status='AVAILABLE' AND ${currentAvailableAfterStartTimeout}
            AS eligible
          FROM connectors c JOIN charging_devices d ON d.id=c.charging_device_id
          JOIN charger_commands cmd ON cmd.id=${command.id}::uuid
          WHERE c.id=${session.connector_id}::uuid AND d.id=${session.charging_device_id}::uuid`;
        if(closing?.eligible!==true)return false;
        const physical=await tx.chargingSessionEvent.findFirst({where:{
          charging_session_id:session.id,event_type:'TRANSACTION_STARTED'},
          select:{id:true}});
        if(physical)return false;
        const cancellation=await tx.chargingSessionEvent.findFirst({where:{
          charging_session_id:session.id,event_type:'START_CANCELLATION_REQUESTED'},
          select:{id:true}});
        await this.finalize(tx,session,cancellation?'CANCELLED':'FAILED',
          cancellation?'CUSTOMER_CANCELLED_AFTER_CHARGER_TIMEOUT':
            'CHARGER_CONNECTION_TIMEOUT','SYSTEM');
        return true;
      });
      if(done)recovered++;
    }
    return recovered;
  }

  /** A human must verify charger-side evidence when no safe automatic proof
   * exists. The guard and platform transaction verify SUPER_ADMIN separately. */
  async operatorResolve(actorId:string,sessionId:string,
    evidenceReference:string,observedAt:Date):Promise<{sessionId:string;status:'CANCELLED'|'FAILED'}>{
    if(!evidenceReference.trim() || !Number.isFinite(observedAt.getTime()))
      throw new ApiException('INVALID_RECOVERY_EVIDENCE',
      'Verified charger evidence reference and time required',400);
    return this.prisma.withVerifiedPlatformTransaction(actorId,async tx=>{
      const [receipt]=await tx.$queryRaw<Array<{valid:boolean}>>`
        SELECT ${observedAt}::timestamptz<=clock_timestamp() AS valid`;
      if(receipt?.valid!==true)throw new ApiException('INVALID_RECOVERY_EVIDENCE',
        'Verified charger evidence reference and time required',400);
      const initial=await tx.chargingSession.findUnique({where:{id:sessionId},
        select:{charging_device_id:true}});
      if(!initial)throw new ApiException('CHARGING_SESSION_NOT_FOUND',
        'Charging session not found',404);
      await lockDeviceLifecycle(tx,initial.charging_device_id);
      await tx.$queryRaw`SELECT id FROM charging_sessions WHERE id=${sessionId}::uuid FOR UPDATE`;
      const session=await tx.chargingSession.findUnique({where:{id:sessionId},
        select:{id:true,organization_id:true,charging_device_id:true,
          status:true,protocol_transaction_id:true,charging_token_id:true,
          authorization_id:true,reservation_id:true,connector_id:true,evse_id:true}});
      if(!session || !['START_REQUESTED','CANCELLED','FAILED'].includes(session.status)||
          session.protocol_transaction_id)
        throw new ApiException('START_OUTCOME_CHANGED',
          'Physical start or terminal outcome requires separate reconciliation',409);
      if(session.status!=='START_REQUESTED'){
        const alert=await tx.outboxEvent.findFirst({where:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:sessionId,
          event_type:'CHARGING_RECONCILIATION_REQUIRED'},
          orderBy:{occurred_at:'desc'},select:{id:true,occurred_at:true}});
        const resolved=alert && await tx.outboxEvent.findFirst({where:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:sessionId,
          event_type:'CHARGING_RECONCILIATION_RESOLVED',
          payload:{path:['alertId'],equals:alert.id}},select:{id:true}});
        if(!alert || resolved)throw new ApiException('START_OUTCOME_CHANGED',
          'No unresolved terminal start alert',409);
        if(session.status==='FAILED'){
          const incident=await tx.chargerEvent.findFirst({where:{
            charging_device_id:session.charging_device_id,action:'LateStartIncident',
            processing_status:'PENDING',
            AND:[{payload:{path:['sessionId'],equals:sessionId}},
              {payload:{path:['connectorId'],equals:session.connector_id}}],
          },select:{id:true}});
          if(!incident)throw new ApiException('START_OUTCOME_CHANGED',
            'No unresolved late-start incident for failed session',409);
        }
      }
      // A worker can still be awaiting the CALL response. Lock its durable
      // command before observing the physical no-transaction evidence so a
      // stale worker cannot create an unresolved alert after this closure.
      const commands=await tx.$queryRaw<Array<{id:string;status:string;sent_at:Date}>>`
        SELECT id,status,sent_at FROM charger_commands
        WHERE charging_session_id=${sessionId}::uuid AND command_type='REMOTE_START'
          AND sent_at IS NOT NULL
        ORDER BY requested_at DESC,id DESC FOR UPDATE`;
      const command=commands.length===1?commands[0]:undefined;
      await lockLeaseGeneration(tx,session.charging_device_id);
      await tx.$queryRaw`SELECT epoch FROM ocpp_connection_leases
        WHERE charging_device_id=${session.charging_device_id}::uuid FOR SHARE`;
      const physical=await tx.chargingSessionEvent.findFirst({where:{
        charging_session_id:sessionId,event_type:'TRANSACTION_STARTED'},select:{id:true}});
      const active=await tx.chargingSession.findFirst({where:{
        evse_id:session.evse_id,id:{not:sessionId},
        status:{in:['PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED']}},
        select:{id:true}});
      const [currentStatus]=await tx.$queryRaw<Array<{eligible:boolean;received_at:Date|null}>>`
        SELECT receipt.received_at,c.current_status='AVAILABLE' AND d.connection_status='CONNECTED' AND
          receipt.received_at >= ${observedAt}::timestamptz AND NOT EXISTS (
            SELECT 1 FROM charger_events e
            WHERE e.charging_device_id=d.id AND e.action='LateStartIncident'
              AND e.processing_status='PENDING'
              AND e.payload->>'sessionId'=${sessionId} AND e.payload->>'connectorId'=c.id::text
              AND e.received_at>receipt.received_at
          ) AS eligible
        FROM connectors c JOIN charging_devices d ON d.id=c.charging_device_id
        CROSS JOIN LATERAL (SELECT ${currentAvailableConnectorReceipt} AS received_at) receipt
        WHERE c.id=${session.connector_id}::uuid AND d.id=${session.charging_device_id}::uuid`;
      if(!command?.sent_at||observedAt<command.sent_at||physical||active||
          currentStatus?.eligible!==true||!currentStatus.received_at)
        throw new ApiException('RECOVERY_NOT_VERIFIED',
          'Charger must confirm no active transaction on this connector',409);
      if(command.status==='SENDING'){
        const changed=await tx.chargerCommand.updateMany({where:{id:command.id,
          status:'SENDING',sent_at:{not:null}},data:{status:'UNKNOWN',
          error_code:'OPERATOR_VERIFIED_NO_TRANSACTION'}});
        if(changed.count!==1)throw new ApiException('START_OUTCOME_CHANGED',
          'Command outcome changed during reconciliation',409);
        await tx.outboxEvent.create({data:{aggregate_type:'CHARGER_COMMAND',
          aggregate_id:command.id,event_type:'OCPP_COMMAND_RECONCILIATION_REQUIRED',
          payload:{commandId:command.id,reason:'OPERATOR_VERIFIED_NO_TRANSACTION'},
          occurred_at:new Date()}});
      }
      if(session.status==='START_REQUESTED')
        await this.finalize(tx,session,'CANCELLED','OPERATOR_VERIFIED_NO_TRANSACTION','SYSTEM');
      else await this.resolveAlert(tx,sessionId,
        session.status==='FAILED'?'OPERATOR_VERIFIED_HISTORICAL_FAILURE':
          'OPERATOR_VERIFIED_HISTORICAL_CANCEL');
      // Distinct delayed OCPP message IDs each have an immutable alert. The
      // verified no-transaction observation covers this incident set only.
      await tx.$executeRaw`
        INSERT INTO outbox_events(id,aggregate_type,aggregate_id,event_type,payload,occurred_at)
        SELECT gen_random_uuid(),a.aggregate_type,a.aggregate_id,
          'CHARGING_RECONCILIATION_RESOLVED',
          jsonb_build_object('alertId',a.id,'sessionId',${sessionId}::uuid,
            'messageId',e.message_id,'reason','OPERATOR_VERIFIED_NO_TRANSACTION'),clock_timestamp()
        FROM outbox_events a JOIN charger_events e ON
          e.charging_device_id=${session.charging_device_id}::uuid
          AND e.action='LateStartIncident' AND e.processing_status='PENDING'
          AND e.message_id=a.payload->>'messageId'
          AND e.payload->>'sessionId'=${sessionId}
          AND e.payload->>'connectorId'=${session.connector_id}
        WHERE a.aggregate_type='CHARGING_SESSION' AND a.aggregate_id=${sessionId}::uuid
          AND a.event_type='CHARGING_RECONCILIATION_REQUIRED'
          AND a.payload->>'reason'='LATE_PHYSICAL_START_UNRESOLVED'
          AND a.payload->>'chargerId'=${session.charging_device_id}
          AND a.payload->>'connectorId'=${session.connector_id}
          AND e.received_at<=${currentStatus.received_at!}::timestamptz
          AND NOT EXISTS (SELECT 1 FROM outbox_events r
            WHERE r.aggregate_type=a.aggregate_type AND r.aggregate_id=a.aggregate_id
              AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
              AND r.payload->>'alertId'=a.id::text)`;
      await this.resolveStartCommandAlerts(tx,sessionId,'OPERATOR_VERIFIED_NO_TRANSACTION');
      await tx.chargerEvent.updateMany({where:{
        charging_device_id:session.charging_device_id,action:'LateStartIncident',
        processing_status:'PENDING',
        AND:[{payload:{path:['sessionId'],equals:sessionId}},
          {payload:{path:['connectorId'],equals:session.connector_id}}],
      },data:{processing_status:'PROCESSED',processed_at:new Date(),error:null}});
      await tx.auditLog.create({data:{actor_user_id:actorId,
        organization_id:session.organization_id,action:'CHARGING_START_RECONCILED',
        resource_type:'CHARGING_SESSION',resource_id:sessionId,
        after_data:{outcome:'NO_TRANSACTION',evidenceReference,
          observedAt:observedAt.toISOString()},occurred_at:new Date()}});
      return {sessionId,status:session.status==='FAILED'?'FAILED':'CANCELLED'};
    });
  }
}
