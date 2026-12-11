import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { ApiException } from '../../common/api-exception.js';
import { PrismaService } from '../../database/prisma.service.js';
import { lockDeviceLifecycle } from './device-lifecycle-lock.js';
import { pendingStartDeadline } from './pending-start-timeout.js';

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
      occurred_at:{gte:alert.occurred_at}},select:{id:true}});
    if(!prior)await tx.outboxEvent.create({data:{
      aggregate_type:'CHARGING_SESSION',aggregate_id:sessionId,
      event_type:'CHARGING_RECONCILIATION_RESOLVED',
      payload:{sessionId,reason,alertId:alert.id},occurred_at:new Date(),
    }});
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
        JOIN charger_commands c ON c.charging_session_id=s.id
        WHERE s.status='START_REQUESTED' AND s.protocol_transaction_id IS NULL
          AND c.command_type='REMOTE_START' AND c.status='ACKNOWLEDGED'
          AND c.acknowledged_at IS NOT NULL
          AND c.acknowledged_at + (CASE
            WHEN (c.command_payload->>'connectionTimeoutSeconds') ~ '^[1-9][0-9]{0,4}$'
            THEN (c.command_payload->>'connectionTimeoutSeconds')::integer
            ELSE 0 END * interval '1 second')<=now()
          AND (c.command_payload->>'connectionTimeoutSeconds') ~ '^[1-9][0-9]{0,4}$'
          AND (CASE WHEN (c.command_payload->>'connectionTimeoutSeconds') ~
            '^[1-9][0-9]{0,4}$' THEN (c.command_payload->>'connectionTimeoutSeconds')::integer
            ELSE 0 END) BETWEEN 1 AND 86400
        ORDER BY s.created_at,s.id LIMIT ${limit}`);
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
        const device=await tx.chargingDevice.findUnique({where:{id:session.charging_device_id},
          select:{connection_status:true,last_connected_at:true,last_heartbeat_at:true}});
        if(!device || device.connection_status!=='CONNECTED'||
            !device.last_connected_at || device.last_connected_at>command.sent_at! ||
            !device.last_heartbeat_at ||
            Date.now()-device.last_heartbeat_at.getTime()>180_000)return false;
        const port=await tx.connector.findUnique({where:{id:session.connector_id},
          select:{current_status:true,last_status_at:true}});
        if(port?.current_status!=='AVAILABLE'||!port.last_status_at||
            port.last_status_at<deadline)return false;
        const closing=await tx.connectorStatusHistory.findFirst({where:{
          connector_id:session.connector_id,status:'AVAILABLE',source:'OCPP',
          recorded_at:{gte:deadline},created_at:{gte:command.sent_at!}},
          orderBy:{created_at:'desc'},select:{id:true}});
        if(!closing)return false;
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
    evidenceReference:string,observedAt:Date):Promise<{sessionId:string;status:'CANCELLED'}>{
    if(!evidenceReference.trim() || !Number.isFinite(observedAt.getTime()) ||
        observedAt>new Date())throw new ApiException('INVALID_RECOVERY_EVIDENCE',
      'Verified charger evidence reference and time required',400);
    return this.prisma.withVerifiedPlatformTransaction(actorId,async tx=>{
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
      if(!session || session.status!=='START_REQUESTED'||session.protocol_transaction_id)
        throw new ApiException('START_OUTCOME_CHANGED',
          'Physical start or terminal outcome requires separate reconciliation',409);
      const command=await tx.chargerCommand.findFirst({where:{
        charging_session_id:sessionId,command_type:'REMOTE_START',sent_at:{not:null}},
        select:{sent_at:true},orderBy:{requested_at:'desc'}});
      const port=await tx.connector.findUnique({where:{id:session.connector_id},
        select:{current_status:true,last_status_at:true}});
      const device=await tx.chargingDevice.findUnique({where:{id:session.charging_device_id},
        select:{connection_status:true,last_connected_at:true}});
      const physical=await tx.chargingSessionEvent.findFirst({where:{
        charging_session_id:sessionId,event_type:'TRANSACTION_STARTED'},select:{id:true}});
      const active=await tx.chargingSession.findFirst({where:{
        evse_id:session.evse_id,status:{in:['CHARGING','STOP_REQUESTED']}},
        select:{id:true}});
      const currentStatus=device?.last_connected_at ?
        await tx.connectorStatusHistory.findFirst({where:{
          connector_id:session.connector_id,status:'AVAILABLE',source:'OCPP',
          recorded_at:{gte:observedAt},
          created_at:{gte:device.last_connected_at}},
          select:{id:true}}):null;
      if(!command?.sent_at||observedAt<command.sent_at||!device ||
          device.connection_status!=='CONNECTED'||
          !device.last_connected_at||!port ||port.current_status!=='AVAILABLE'||
          !port.last_status_at||port.last_status_at<observedAt ||physical||
          active||!currentStatus)
        throw new ApiException('RECOVERY_NOT_VERIFIED',
          'Charger must confirm no active transaction on this connector',409);
      await this.finalize(tx,session,'CANCELLED','OPERATOR_VERIFIED_NO_TRANSACTION','SYSTEM');
      await tx.auditLog.create({data:{actor_user_id:actorId,
        organization_id:session.organization_id,action:'CHARGING_START_RECONCILED',
        resource_type:'CHARGING_SESSION',resource_id:sessionId,
        after_data:{outcome:'NO_TRANSACTION',evidenceReference,
          observedAt:observedAt.toISOString()},occurred_at:new Date()}});
      return {sessionId,status:'CANCELLED'};
    });
  }
}
