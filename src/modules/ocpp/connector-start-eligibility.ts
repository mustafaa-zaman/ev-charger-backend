import { Prisma } from '../../generated/prisma/client.js';

export const OCPP_STATUS_EPOCH_PREFIX = 'ocpp-epoch:';

/** Current-socket status for a connector c and its charging device d. The
 * time comparison remains available for evidence written before epoch tagging. */
export const currentConnectorStatusEvidence = Prisma.sql`
  (COALESCE((SELECT CASE WHEN h.info LIKE ${OCPP_STATUS_EPOCH_PREFIX + '%'}
      THEN (h.info=${OCPP_STATUS_EPOCH_PREFIX} || lease.epoch::text) IS TRUE
      ELSE h.created_at>=d.last_connected_at END
    FROM connector_status_history h
    LEFT JOIN ocpp_connection_leases lease ON lease.charging_device_id=d.id
      AND lease.expires_at>clock_timestamp()
    WHERE h.connector_id=c.id AND h.recorded_at=c.last_status_at AND h.source='OCPP'
    ORDER BY ((h.info=${OCPP_STATUS_EPOCH_PREFIX} || lease.epoch::text) IS TRUE) DESC,
      (h.info LIKE ${OCPP_STATUS_EPOCH_PREFIX + '%'}) DESC NULLS LAST,
      h.created_at DESC LIMIT 1),
    c.last_status_at>=d.last_connected_at AND NOT EXISTS (
      SELECT 1 FROM connector_status_history h WHERE h.connector_id=c.id
    )))`;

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
      port.last_status_at.getTime()>Date.now()+60_000) return false;
  const evidence=await tx.$queryRaw<Array<{current:boolean}>>`
    SELECT ${currentConnectorStatusEvidence} AS current
    FROM connectors c JOIN charging_devices d ON d.id=c.charging_device_id
    WHERE c.id=${port.id}::uuid`;
  if(evidence[0]?.current!==true)return false;
  if (['FAULTED','UNAVAILABLE'].includes(port.current_status) ||
      ['FAULTED','UNAVAILABLE'].includes(port.evse.status)) return false;
  if (version==='1.6J') {
    let ready=controllerCache?.get(port.charging_device_id);
    if(!ready){
      ready=tx.$queryRaw<Array<{status:string}>>`
        SELECT payload->>'status' AS status FROM charger_events
        WHERE charging_device_id=${port.charging_device_id}::uuid
          AND action='ControllerStatus' AND direction='IN'
        ORDER BY (payload->>'reportedAt')::timestamptz DESC, received_at DESC LIMIT 1`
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
