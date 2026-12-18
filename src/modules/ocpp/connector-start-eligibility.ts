import { Prisma } from '../../generated/prisma/client.js';

export const OCPP_STATUS_EPOCH_PREFIX = 'ocpp-epoch:';

/** The accepted status row and its receipt time for connector c and device d.
 * Pre-epoch rows retain their connection-time check. */
const latestConnectorStatusReceipt = Prisma.sql`
  SELECT h.status,h.created_at,h.recorded_at,CASE WHEN h.info LIKE ${OCPP_STATUS_EPOCH_PREFIX + '%'}
      THEN (h.info=${OCPP_STATUS_EPOCH_PREFIX} || lease.epoch::text) IS TRUE
      ELSE h.created_at>=d.last_connected_at END AS is_current
    FROM connector_status_history h
    LEFT JOIN ocpp_connection_leases lease ON lease.charging_device_id=d.id
      AND lease.expires_at>clock_timestamp()
    WHERE h.connector_id=c.id AND h.recorded_at=c.last_status_at AND h.source='OCPP'
    ORDER BY ((h.info=${OCPP_STATUS_EPOCH_PREFIX} || lease.epoch::text) IS TRUE) DESC,
      (h.info LIKE ${OCPP_STATUS_EPOCH_PREFIX + '%'}) DESC NULLS LAST,
      h.created_at DESC LIMIT 1`;

export const currentConnectorStatusEvidence = Prisma.sql`
  (COALESCE((SELECT receipt.is_current FROM (${latestConnectorStatusReceipt}) receipt),
    c.last_status_at>=d.last_connected_at AND NOT EXISTS (
      SELECT 1 FROM connector_status_history h WHERE h.connector_id=c.id
    )))`;

/** Automatic release needs the received frame itself. Connector projections
 * without history cannot prove that Available arrived after a recovery deadline. */
export const currentAvailableConnectorReceipt = Prisma.sql`
  (SELECT receipt.created_at FROM (${latestConnectorStatusReceipt}) receipt
    WHERE receipt.is_current AND receipt.status='AVAILABLE')`;

/** A fresh Preparing report in the current uninterrupted run can supersede
 * a clock-drifted earlier report. Repeats of the same charger timestamp use
 * their first server receipt and cannot extend the timer. */
const latestPreparingTransition = Prisma.sql`
  SELECT min(h.created_at) AS created_at,latest.recorded_at FROM (
    SELECT p.created_at,p.recorded_at,lease.epoch FROM connector_status_history p
    JOIN ocpp_connection_leases lease ON lease.charging_device_id=d.id
      AND lease.expires_at>clock_timestamp()
    WHERE p.connector_id=c.id AND p.created_at>=cmd.sent_at
      AND p.created_at<=available.created_at AND p.status='PREPARING'
      AND p.source IN ('OCPP','OCPP_STALE')
      AND p.info=${OCPP_STATUS_EPOCH_PREFIX} || lease.epoch::text
      AND d.protocol_version='1.6J'
    -- A replay received after a fresh Preparing must not replace the newer
    -- charger transition. Equal charger timestamps retain the first receipt.
    ORDER BY p.recorded_at DESC,p.created_at ASC LIMIT 1
  ) latest JOIN connector_status_history h ON h.connector_id=c.id
    AND h.status='PREPARING' AND h.source IN ('OCPP','OCPP_STALE')
    AND h.info=${OCPP_STATUS_EPOCH_PREFIX} || latest.epoch::text
    AND h.recorded_at=latest.recorded_at
    AND h.created_at<=latest.created_at AND h.created_at>=cmd.sent_at
    AND h.created_at>COALESCE((SELECT max(other.created_at)
      FROM connector_status_history other WHERE other.connector_id=c.id
        AND other.created_at<latest.created_at AND other.created_at>=cmd.sent_at
        AND other.source IN ('OCPP','OCPP_STALE')
        AND other.info=${OCPP_STATUS_EPOCH_PREFIX} || latest.epoch::text
        AND other.status<>'PREPARING'),cmd.sent_at - interval '1 microsecond')
  GROUP BY latest.recorded_at`;

/** A queued frame can arrive after the timeout while describing an earlier
 * physical state. Require both server receipt and charger chronology. */
export const currentAvailableAfterStartTimeout = Prisma.sql`
  EXISTS (SELECT 1 FROM (${latestConnectorStatusReceipt}) available
    LEFT JOIN LATERAL (${latestPreparingTransition}) preparing ON true
    WHERE available.is_current AND available.status='AVAILABLE'
      AND available.created_at >= cmd.acknowledged_at +
        ((cmd.command_payload->>'connectionTimeoutSeconds')::integer * interval '1 second')
      AND available.created_at >= COALESCE(preparing.created_at,cmd.acknowledged_at) +
        ((cmd.command_payload->>'connectionTimeoutSeconds')::integer * interval '1 second')
      -- Without Preparing: the charger started its timer when the command
      -- arrived, before our ACK. Allow 10 s of clock lag, never pre-send.
      AND available.recorded_at >= COALESCE(preparing.recorded_at +
        ((cmd.command_payload->>'connectionTimeoutSeconds')::integer * interval '1 second'),
        GREATEST(date_trunc('second',cmd.sent_at), cmd.sent_at +
          (((cmd.command_payload->>'connectionTimeoutSeconds')::integer - 10) *
            interval '1 second'))))`;

export const currentUnavailableConnectorReceipt = Prisma.sql`
  (SELECT receipt.created_at FROM (${latestConnectorStatusReceipt}) receipt
    WHERE receipt.is_current AND receipt.status='UNAVAILABLE')`;

export const currentConnectorReceipt = Prisma.sql`
  (SELECT receipt.created_at FROM (${latestConnectorStatusReceipt}) receipt WHERE receipt.is_current)`;

/** Conflicting controller reports at one charger timestamp remain unsafe,
 * regardless of transport receipt order. A later healthy report clears them. */
export const controllerHardwareReady = Prisma.sql`
  COALESCE((SELECT bool_and((e.payload->>'status'='AVAILABLE') IS TRUE) FROM charger_events e
    WHERE e.charging_device_id=d.id AND e.action='ControllerStatus' AND e.direction='IN'
      AND (e.payload->>'reportedAt')::timestamptz=(
        SELECT max((latest.payload->>'reportedAt')::timestamptz) FROM charger_events latest
        WHERE latest.charging_device_id=d.id AND latest.action='ControllerStatus'
          AND latest.direction='IN')),true)`;

type Port = { id:string; charging_device_id:string;
  evse_id?:string;
  current_status:string; last_status_at:Date|null;
  evse:{status:string} };

/** Evidence must belong to the current socket, and a controller fault vetoes
 * both immediate starts and provisional future reservations. */
export async function connectorHardwareEvidenceSafe(tx:Prisma.TransactionClient,
  port:Port,version:string,connectedAt:Date|null,
  controllerCache?:Map<string,Promise<boolean>>):Promise<boolean>{
  if (!port.last_status_at || !connectedAt ||
      port.last_status_at.getTime()>Date.now()+60_000) return false;
  if (['FAULTED','UNAVAILABLE'].includes(port.current_status) ||
      ['FAULTED','UNAVAILABLE'].includes(port.evse.status)) return false;
  const cachedController=version==='1.6J' ? controllerCache?.get(port.charging_device_id) : undefined;
  const checkController=version==='1.6J' && !cachedController;
  const controllerReady=checkController ? controllerHardwareReady : Prisma.sql`true`;
  // Read the incident veto and current-epoch evidence in the same snapshot.
  // Both checks are needed again at the command's final-send transaction.
  const status=tx.$queryRaw<Array<{eligible:boolean;controller_ready:boolean}>>`
    SELECT c.id IS NOT NULL AND ${currentConnectorStatusEvidence} AND NOT EXISTS (
      SELECT 1 FROM charger_events e
      WHERE e.charging_device_id=d.id AND e.action='LateStartIncident'
        AND e.processing_status='PENDING'
        AND (e.payload->'connectorId'=to_jsonb(c.id) OR
          e.payload->'evseId'=to_jsonb(${port.evse_id ?? null}::uuid))
    ) AS eligible, ${controllerReady} AS controller_ready
    FROM charging_devices d LEFT JOIN connectors c ON c.charging_device_id=d.id AND c.id=${port.id}::uuid
    WHERE d.id=${port.charging_device_id}::uuid`;
  const results=Promise.resolve(status);
  if (checkController && controllerCache) {
    const projected=results.then(rows=>rows[0]?.controller_ready===true);
    // This caller awaits the same query directly. Only concurrent callers
    // reuse its projected result.
    void projected.catch(()=>{});
    controllerCache.set(port.charging_device_id,projected);
  }
  const [evidence]=await results;
  return evidence?.eligible===true &&
    (cachedController ? await cachedController : evidence.controller_ready)===true;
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
