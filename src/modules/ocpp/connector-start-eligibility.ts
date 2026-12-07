import type { Prisma } from '../../generated/prisma/client.js';

type Port = { id:string; charging_device_id:string; connector_number:number;
  current_status:string; last_status_at:Date|null;
  evse:{evse_numeric_id:number|null;status:string} };

/** Evidence must belong to the current socket, and a controller fault vetoes
 * both immediate starts and provisional future reservations. */
export async function connectorHardwareEvidenceSafe(tx:Prisma.TransactionClient,
  port:Port,version:string,connectedAt:Date|null):Promise<boolean>{
  if (!port.last_status_at || !connectedAt ||
      port.last_status_at<connectedAt ||
      port.last_status_at.getTime()>Date.now()) return false;
  if (['FAULTED','UNAVAILABLE'].includes(port.current_status) ||
      ['FAULTED','UNAVAILABLE'].includes(port.evse.status)) return false;
  if (version==='1.6J') {
    const controller=await tx.$queryRaw<Array<{status:string}>>`
      SELECT payload->>'status' AS status FROM charger_events
      WHERE charging_device_id=${port.charging_device_id}::uuid
        AND action='ControllerStatus' AND direction='IN'
      ORDER BY (payload->>'reportedAt')::timestamptz DESC, received_at DESC LIMIT 1`;
    if (controller[0] && controller[0].status!=='AVAILABLE') return false;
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
