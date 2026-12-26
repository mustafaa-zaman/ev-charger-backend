import type { Prisma } from '../../generated/prisma/client.js';

export async function queueCancelReservationCommand(tx:Prisma.TransactionClient,input:{
  organizationId:string;deviceId:string;protocolVersion:string;reservationId:string;
  ocppReservationId:number;endsAt:Date;idempotencyKey:string;
  requestedAt:Date;expiresAt:Date;outboxAt:Date;requestedByUserId?:string;
}):Promise<string>{
  const command=await tx.chargerCommand.create({data:{
    organization_id:input.organizationId,charging_device_id:input.deviceId,
    command_type:'CANCEL_RESERVATION',protocol_version:input.protocolVersion,
    command_payload:{action:'CancelReservation',reservationId:input.reservationId,
      ocppReservationId:input.ocppReservationId,connectorNumber:0,
      evseNumericId:null,expiresAt:input.endsAt.toISOString()},
    status:'PENDING',idempotency_key:input.idempotencyKey,
    ...(input.requestedByUserId?{requested_by_user_id:input.requestedByUserId}:{}),
    requested_at:input.requestedAt,expires_at:input.expiresAt,
  }});
  await tx.outboxEvent.create({data:{aggregate_type:'CHARGER_COMMAND',
    aggregate_id:command.id,event_type:'CHARGER_COMMAND_QUEUED',
    payload:{commandId:command.id,reservationId:input.reservationId},
    occurred_at:input.outboxAt}});
  return command.id;
}
