import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { ApiException } from '../../common/api-exception.js';
import { Prisma } from '../../generated/prisma/client.js';
import { validOcpp16TransactionId } from './ocpp16-transaction-id.js';
import { OcppCommandWorker } from './ocpp-command-worker.service.js';
import { withDatabaseWorkload } from '../../database/database-admission.js';

/**
 * Authenticated stop requests are accepted only for already physically active,
 * owned sessions. The DB status update, durable OCPP command, and outbox event
 * are one transaction. A charger ACK never completes physical charging.
 */
@Injectable()
export class OcppCustomerStopService {
  constructor(private readonly prisma: PrismaService,
    @Optional() private readonly worker?: OcppCommandWorker) {}

  async requestStop(userId: string, sessionId: string, key: string): Promise<{
    sessionId: string; commandId: string; status: 'STOP_REQUESTED';
  }> {
    return this.stop(userId,sessionId,key);
  }

  async requestStaffStop(actor:string,organizationId:string,sessionId:string,
    key:string,reason:string){
    return this.stop(actor,sessionId,key,organizationId,reason);
  }
  async requestPlatformStop(actor:string,sessionId:string,key:string,reason:string){
    return this.stop(actor,sessionId,key,undefined,reason,true);
  }

  private async stop(userId:string,sessionId:string,key:string,
    organizationId?:string,reason?:string,platformStaff=false):Promise<{
      sessionId:string;commandId:string;status:'STOP_REQUESTED'}>{
    if (process.env.OCPP_COMMAND_WORKER_ENABLED !== 'true') {
      throw new ApiException('CHARGING_INTEGRATION_UNAVAILABLE',
        'Remote stop is not enabled on a verified persistent charger gateway',503);
    }
    if (!/^[A-Za-z0-9:_-]{8,120}$/.test(key)) {
      throw new ApiException('INVALID_IDEMPOTENCY_KEY','Invalid stop request key',400);
    }
    const scope=`REMOTE_STOP:${key}`;
    const work=async (tx:Prisma.TransactionClient) => {
      const [session]=await tx.$queryRaw<Array<{id:string;user_id:string;organization_id:string;
        charging_device_id:string;status:string;protocol_transaction_id:string|null;
        stopped_at:Date|null;end_meter_wh:Prisma.Decimal|null}>>`
        SELECT id,user_id,organization_id,charging_device_id,status,protocol_transaction_id,
          stopped_at,end_meter_wh
        FROM charging_sessions WHERE id=${sessionId}::uuid FOR UPDATE`;
      if (!session || (organizationId ? session.organization_id!==organizationId :
          !platformStaff && session.user_id !== userId)) {
        throw new ApiException('CHARGING_SESSION_NOT_FOUND','Charging session not found',404);
      }
      const previous=await tx.chargerCommand.findFirst({
        where:{charging_device_id:session.charging_device_id,idempotency_key:scope},
        select:{id:true,charging_session_id:true,command_type:true,command_payload:true},
      });
      if (previous) {
        const original=previous.command_payload as {protocolTransactionId?:string};
        if (previous.charging_session_id !== session.id ||
            previous.command_type !== 'REMOTE_STOP' ||
            original.protocolTransactionId !== session.protocol_transaction_id) {
          throw new ApiException('IDEMPOTENCY_CONFLICT','Stop request key used for a different command',409);
        }
        return {sessionId:session.id,commandId:previous.id,status:'STOP_REQUESTED' as const};
      }
      if (!['CHARGING','STOP_REQUESTED'].includes(session.status) ||
          !session.protocol_transaction_id || session.stopped_at || session.end_meter_wh !== null) {
        throw new ApiException('CHARGING_NOT_ACTIVE','No active physical charging transaction to stop',409);
      }
      if (session.status === 'STOP_REQUESTED') {
        const latest = await tx.chargerCommand.findFirst({where:{
          charging_session_id:session.id,command_type:'REMOTE_STOP'},
          orderBy:[{requested_at:'desc'},{id:'desc'}],
          select:{status:true,requested_at:true}});
        if (!latest || ['PENDING','SENDING'].includes(latest.status) ||
            Date.now() - latest.requested_at.getTime() < 30_000)
          throw new ApiException('STOP_RETRY_NOT_READY',
            'Wait for the previous Stop attempt before retrying',409);
      }
      const [device]=await tx.$queryRaw<Array<{protocol_version:string;commissioned_at:Date|null;
        security_profile:number|null;stop_supported:boolean}>>`
        SELECT d.protocol_version,d.commissioned_at,d.security_profile,
          EXISTS (SELECT 1 FROM charger_capabilities c WHERE c.charging_device_id=d.id
            AND c.capability_key='remoteStop' AND c.is_supported AND c.verified_at IS NOT NULL)
            AS stop_supported
        FROM charging_devices d WHERE d.id=${session.charging_device_id}::uuid`;
      if (!device || !device.commissioned_at || device.security_profile !== 2 ||
          !['1.6J','2.0.1'].includes(device.protocol_version)) {
        throw new ApiException('CHARGER_UNAVAILABLE','Charger control not approved',503);
      }
      if (!device.stop_supported) throw new ApiException('STOP_UNSUPPORTED','Remote stop not verified for charger',503);
      if (device.protocol_version === '1.6J' &&
          !validOcpp16TransactionId(session.protocol_transaction_id)) {
        throw new ApiException('INVALID_CHARGER_TRANSACTION','Physical transaction ID invalid',409);
      }
      const now=new Date();
      const command=await tx.chargerCommand.create({data:{
        organization_id:session.organization_id,charging_device_id:session.charging_device_id,
        charging_session_id:session.id,command_type:'REMOTE_STOP',
        protocol_version:device.protocol_version,idempotency_key:scope,
        command_payload:{
          action:device.protocol_version==='1.6J'?'RemoteStopTransaction':'RequestStopTransaction',
          protocolTransactionId:session.protocol_transaction_id,
        } as Prisma.InputJsonValue,
        status:'PENDING',requested_by_user_id:userId,
        requested_at:now,expires_at:new Date(now.getTime()+30_000),
      }});
      await tx.chargingSession.update({
        where:{id:session.id},data:{status:'STOP_REQUESTED'},
      });
      await tx.chargingSessionEvent.create({data:{
        organization_id:session.organization_id,charging_session_id:session.id,
        event_type:'STOP_REQUESTED',previous_status:session.status,new_status:'STOP_REQUESTED',
        event_data:{eventKey:`user-stop:${command.id}`,commandId:command.id},
        occurred_at:now,source:'APP',
      }});
      await tx.outboxEvent.create({data:{
        aggregate_type:'CHARGER_COMMAND',aggregate_id:command.id,
        event_type:'CHARGER_COMMAND_QUEUED',payload:{commandId:command.id},
        occurred_at:now,
      }});
      if(reason)await tx.auditLog.create({data:{
        organization_id:session.organization_id,actor_user_id:userId,
        action:'STAFF_REMOTE_STOP_REQUESTED',resource_type:'CHARGING_SESSION',
        resource_id:session.id,before_data:{status:session.status},
        after_data:{status:'STOP_REQUESTED',commandId:command.id,reason},
        occurred_at:now,
      }});
      return {sessionId:session.id,commandId:command.id,status:'STOP_REQUESTED' as const};
    };
    const result=await withDatabaseWorkload('stop', () => organizationId?
      this.prisma.withOrganizationTransaction(userId,organizationId,
        'org.stations.manage',tx=>work(tx),{write:true}):platformStaff?
      this.prisma.withVerifiedPlatformTransaction(userId,work):
      this.prisma.withPlatformTransaction(work));
    this.worker?.notifyCommitted();
    return result;
  }
}
