import { Prisma } from '../../generated/prisma/client.js';
import { boundarySampleWithinEvent, rawSampleLocation } from '../ocpp/transaction-evidence.js';

/** Resolve a boundary only through its physical transaction event and the
 * meter row written by that same event. A periodic or unattributed reading
 * cannot stand in for a missing original measurement timestamp. */
export async function persistedBoundaryMeasuredAt(tx:Prisma.TransactionClient,
  input:{sessionId:string;organizationId:string;transactionId:string;
    type:'TRANSACTION_STARTED'|'TRANSACTION_ENDED';meterWh:Prisma.Decimal;
    physicalAt:Date;source?:'OCPP_1_6J'|'OCPP_2_0_1'}):Promise<Date|null>{
  const source=input.source??'OCPP_2_0_1';
  const events=await tx.chargingSessionEvent.findMany({where:{
    charging_session_id:input.sessionId,organization_id:input.organizationId,
    event_type:input.type,source,
    event_data:{path:['protocolTransactionId'],equals:input.transactionId},
  },select:{event_data:true,occurred_at:true},take:2});
  if(events.length!==1 ||
      events[0]!.occurred_at.getTime()!==input.physicalAt.getTime())return null;
  const data=events[0]!.event_data as {eventKey?:unknown;meterWh?:unknown};
  if(typeof data.eventKey!=='string'||typeof data.meterWh!=='string' ||
      !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(data.meterWh) ||
      !new Prisma.Decimal(data.meterWh).eq(input.meterWh))return null;
  const meters=await tx.meterValue.findMany({where:{
    charging_session_id:input.sessionId,organization_id:input.organizationId,
    source_message_key:data.eventKey,source_protocol:source,
    raw_event_id:null,measurand:'Energy.Active.Import.Register',unit:'Wh',
    value:input.meterWh,
  },select:{measured_at:true},take:2});
  if(meters.length!==1 ||
      !boundarySampleWithinEvent(meters[0]!.measured_at,events[0]!.occurred_at))
    return null;
  return meters[0]!.measured_at;
}

/** Processed raw frames behind persisted meter rows, and each row's register location. */
export async function meterRegisterLocations(tx:Prisma.TransactionClient,
  session:{organization_id:string;charging_device_id:string;protocol_transaction_id:string|null},
  meters:Array<{id:string;measured_at:Date;value:Prisma.Decimal;context:string|null;
    source_protocol:string;raw_event_id:string|null}>){
  const origins=await tx.chargerEvent.findMany({where:{
    id:{in:meters.flatMap(m=>m.raw_event_id?[m.raw_event_id]:[])},
    charging_device_id:session.charging_device_id,
    organization_id:session.organization_id,processing_status:'PROCESSED',
  },select:{id:true,action:true,payload:true}});
  const rawById=new Map(origins.map(origin=>[origin.id,origin.payload]));
  const locations=new Map(meters.map(m=>[m.id,m.raw_event_id?
    rawSampleLocation(rawById.get(m.raw_event_id),m.source_protocol,
      session.protocol_transaction_id,m):undefined]));
  return {origins,locations};
}
