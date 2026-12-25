import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { ApiException } from '../../common/api-exception.js';
import { OcppCustomerStopService } from '../ocpp/ocpp-customer-stop.service.js';
import { ReservationsService } from '../reservations/reservations.service.js';
import { lockDeviceLifecycle } from '../ocpp/device-lifecycle-lock.js';
import { connectorHardwareEvidenceSafe } from '../ocpp/connector-start-eligibility.js';

type Tx=Prisma.TransactionClient;

@Injectable()
export class StaffControlsService {
  constructor(@Inject(PrismaService) private readonly prisma:PrismaService,
    @Inject(OcppCustomerStopService) private readonly stop:OcppCustomerStopService,
    @Inject(ReservationsService) private readonly reservations:ReservationsService) {}

  remoteStop(actor:string,sessionId:string,key:string,reason:string,org?:string){
    return org?this.stop.requestStaffStop(actor,org,sessionId,key,reason):
      this.stop.requestPlatformStop(actor,sessionId,key,reason);
  }

  cancelReservation(actor:string,reservationId:string,reason:string,org?:string){
    return this.reservations.cancelForStaff(actor,reservationId,reason,org);
  }

  forceClose(actor:string,sessionId:string,reason:string,org?:string){
    const work=async(tx:Tx)=>{
      const reference=await tx.chargingSession.findFirst({where:{id:sessionId,
        ...(org?{organization_id:org}:{})},select:{charging_device_id:true}});
      if(!reference)throw new ApiException('CHARGING_SESSION_NOT_FOUND',
        'Charging session not found',404);
      await lockDeviceLifecycle(tx,reference.charging_device_id);
      await tx.$queryRaw`SELECT id FROM charging_sessions WHERE id=${sessionId}::uuid FOR UPDATE`;
      const session=await tx.chargingSession.findFirst({where:{id:sessionId,
        ...(org?{organization_id:org}:{})},select:{id:true,organization_id:true,
          charging_device_id:true,connector_id:true,evse_id:true,status:true,
          started_at:true,stopped_at:true,charging_token_id:true,
          reservation_id:true}});
      if(!session)throw new ApiException('CHARGING_SESSION_NOT_FOUND',
        'Charging session not found',404);
      if(!['CHARGING','STOP_REQUESTED'].includes(session.status)||session.stopped_at)
        throw new ApiException('CHARGING_NOT_ACTIVE','Session is not active',409);
      const [device,port]=await Promise.all([
        tx.chargingDevice.findUnique({where:{id:session.charging_device_id},
          select:{connection_status:true,last_heartbeat_at:true,
            last_connected_at:true,protocol_version:true}}),
        tx.connector.findUnique({where:{id:session.connector_id},
          select:{id:true,charging_device_id:true,evse_id:true,current_status:true,
            last_status_at:true,evse:{select:{status:true}}}}),
      ]);
      if(!device||!port)throw new ApiException('CHARGER_UNAVAILABLE',
        'Charger identity missing',409);
      const disconnected=device.connection_status==='DISCONNECTED';
      const freshAvailable=device.connection_status==='CONNECTED'&&
        !!device.last_heartbeat_at&&Date.now()-device.last_heartbeat_at.getTime()<=180_000&&
        port.current_status==='AVAILABLE'&&!!port.last_status_at&&
        !!session.started_at&&port.last_status_at>=session.started_at&&
        await connectorHardwareEvidenceSafe(tx,port,device.protocol_version,
          device.last_connected_at);
      if(!disconnected&&!freshAvailable)throw new ApiException(
        'PHYSICAL_STOP_REQUIRED',
        'Remote Stop or fresh Available evidence is required before force close',409);
      const now=new Date();
      await tx.chargingSession.update({where:{id:session.id},data:{
        status:'FAILED',failure_code:'OPERATOR_FORCE_CLOSED',failure_reason:reason}});
      if(session.reservation_id){
        const completed=await tx.reservation.updateMany({where:{
          id:session.reservation_id,status:'ACTIVE'},data:{status:'COMPLETED'}});
        if(completed.count)await tx.reservationEvent.create({data:{
          reservation_id:session.reservation_id,
          event_type:'RESERVATION_CHARGING_COMPLETED',previous_status:'ACTIVE',
          new_status:'COMPLETED',event_data:{sessionId:session.id,
            reason:'OPERATOR_FORCE_CLOSED'},occurred_at:now}});
      }
      await tx.evse.update({where:{id:session.evse_id},data:{
        status:freshAvailable?'AVAILABLE':'UNKNOWN'}});
      await tx.chargingSessionEvent.create({data:{
        organization_id:session.organization_id,charging_session_id:session.id,
        event_type:'OPERATOR_FORCE_CLOSED',previous_status:session.status,
        new_status:'FAILED',event_data:{reason,actorUserId:actor},
        occurred_at:now,source:'SYSTEM',
      }});
      await tx.outboxEvent.create({data:{aggregate_type:'CHARGING_SESSION',
        aggregate_id:session.id,event_type:'CHARGING_FORCE_CLOSED',
        payload:{sessionId:session.id},occurred_at:now}});
      await tx.auditLog.create({data:{organization_id:session.organization_id,
        actor_user_id:actor,action:'STAFF_CHARGING_FORCE_CLOSED',
        resource_type:'CHARGING_SESSION',resource_id:session.id,
        before_data:{status:session.status},
        after_data:{status:'FAILED',failureCode:'OPERATOR_FORCE_CLOSED',reason,
          evidence:freshAvailable?'FRESH_AVAILABLE':'DISCONNECTED'},occurred_at:now}});
      return {sessionId:session.id,status:'FAILED' as const,
        failureCode:'OPERATOR_FORCE_CLOSED'};
    };
    return org?this.prisma.withOrganizationTransaction(actor,org,
      'org.stations.manage',tx=>work(tx),{write:true}):
      this.prisma.withVerifiedPlatformTransaction(actor,work);
  }
}
