import type { Prisma } from '../../generated/prisma/client.js';

/** Physical transaction evidence outranks a connector's last reported state. */
export async function projectedEvseStatus(tx:Prisma.TransactionClient,
  evseId:string):Promise<string>{
  const [ports,active,ended]=await Promise.all([
    tx.connector.findMany({where:{evse_id:evseId},select:{
      id:true,current_status:true,last_status_at:true}}),
    tx.chargingSession.findFirst({where:{evse_id:evseId,
      status:{in:['CHARGING','STOP_REQUESTED']}},select:{id:true}}),
    tx.chargingSession.findFirst({where:{evse_id:evseId,stopped_at:{not:null}},
      orderBy:[{stopped_at:'desc'},{id:'desc'}],
      select:{connector_id:true,stopped_at:true}}),
  ]);
  if(active)return 'CHARGING';
  if(ended?.stopped_at){
    const physical=ports.find(port=>port.id===ended.connector_id);
    if(!physical?.last_status_at || physical.last_status_at<=ended.stopped_at)
      return 'FINISHING';
    if(!['AVAILABLE','RESERVED'].includes(physical.current_status))
      return physical.current_status;
  }
  const states=ports.map(port=>port.current_status);
  return ['CHARGING','SUSPENDED_EV','SUSPENDED_EVSE','FINISHING','PREPARING',
    'RESERVED','AVAILABLE','FAULTED','UNAVAILABLE','UNKNOWN']
    .find(state=>states.includes(state))??'UNKNOWN';
}
