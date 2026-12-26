import type { Prisma } from '../../generated/prisma/client.js';
import { MAX_METER_CLOCK_SKEW_MS } from './transaction-evidence.js';

type Port = { id:string; charging_device_id:string;
  evse_id?:string;
  current_status:string; last_status_at:Date|null;
  evse:{status:string} };

/** Evidence must belong to the current socket, and a controller fault vetoes
 * both immediate starts and provisional future reservations. */
export async function connectorHardwareEvidenceSafe(tx:Prisma.TransactionClient,
  port:Port,version:string,connectedAt:Date|null,
  controllerCache?:Map<string,Promise<boolean>>):Promise<boolean>{
  const incident=await tx.chargerEvent.findFirst({where:{
    charging_device_id:port.charging_device_id,action:'LateStartIncident',
    processing_status:'PENDING',OR:[
      {payload:{path:['connectorId'],equals:port.id}},
      ...(port.evse_id ? [{payload:{path:['evseId'],equals:port.evse_id}}] : []),
    ],
  },select:{id:true}});
  if(incident)return false;
  if (!port.last_status_at || !connectedAt ||
      port.last_status_at.getTime()>Date.now()+MAX_METER_CLOCK_SKEW_MS) return false;
  // Charger timestamps order physical events; server receipt establishes that
  // the accepted frame belongs to this connection despite clock skew.
  const received=await tx.$queryRaw<Array<{created_at:Date}>>`
    SELECT created_at FROM connector_status_history
    WHERE connector_id=${port.id}::uuid AND recorded_at=${port.last_status_at}
      AND source='OCPP'
    ORDER BY created_at DESC LIMIT 1`;
  if(received[0]) {
    if(received[0].created_at<connectedAt)return false;
  } else {
    // Preserve the pre-existing direct-status fixture/legacy path only when
    // this connector has never received a hardware status history row.
    const history=await tx.$queryRaw<Array<{present:boolean}>>`
      SELECT EXISTS (SELECT 1 FROM connector_status_history
        WHERE connector_id=${port.id}::uuid) AS present`;
    if(history[0]?.present || port.last_status_at<connectedAt)return false;
  }
  if (['FAULTED','UNAVAILABLE'].includes(port.current_status) ||
      ['FAULTED','UNAVAILABLE'].includes(port.evse.status)) return false;
  if (version==='1.6J') {
    let ready=controllerCache?.get(port.charging_device_id);
    if(!ready){
      ready=tx.$queryRaw<Array<{status:string}>>`
        SELECT payload->>'status' AS status FROM charger_events
        WHERE charging_device_id=${port.charging_device_id}::uuid
          AND action='ControllerStatus' AND direction='IN'
        ORDER BY (payload->>'reportedAt')::timestamptz DESC,
          (payload->>'status'='AVAILABLE'), received_at DESC LIMIT 1`
        .then(controller=>!controller[0]||controller[0].status==='AVAILABLE');
      controllerCache?.set(port.charging_device_id,ready);
    }
    if(!await ready)return false;
  }
  return true;
}

/** Shared physical state veto for QR, admission, and the worker's final send gate. */
export async function connectorStartEligible(tx:Prisma.TransactionClient, port:Port,
  version:string, booked:boolean, connectedAt:Date|null):Promise<boolean> {
  if (!await connectorHardwareEvidenceSafe(tx,port,version,connectedAt)) return false;
  const state=port.current_status, evseState=port.evse.status;
  if (['CHARGING','SUSPENDED_EV','SUSPENDED_EVSE','FINISHING'].includes(state) ||
      ['CHARGING','SUSPENDED_EV','SUSPENDED_EVSE','FINISHING'].includes(evseState)) return false;
  if (version==='1.6J') {
    if (state==='PREPARING') return evseState==='PREPARING';
  }
  if (state==='AVAILABLE') return evseState==='AVAILABLE' ||
    (booked && evseState==='RESERVED');
  if (booked && state==='RESERVED')
    return evseState==='RESERVED' || evseState==='AVAILABLE';
  // OCPP 2.0.1 Occupied is stored as UNKNOWN. It cannot establish whether
  // cable insertion or an independent transaction made the port busy.
  return false;
}
