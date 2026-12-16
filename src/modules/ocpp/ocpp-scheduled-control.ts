import { Prisma } from '../../generated/prisma/client.js';
import { currentAvailableConnectorReceipt, currentUnavailableConnectorReceipt } from './connector-start-eligibility.js';

/** Only verified physical charging can continue under a scheduled control. */
export function unsafeScheduledControlSessions(device:Prisma.Sql){
  return Prisma.sql`EXISTS (SELECT 1 FROM charging_sessions s WHERE s.charging_device_id=${device}
    AND s.status IN ('PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED')
    AND (s.status<>'CHARGING' OR s.started_at IS NULL OR s.stopped_at IS NOT NULL
      OR NULLIF(s.protocol_transaction_id,'') IS NULL))`;
}

/** Called while the device lifecycle lock is held. A CALLRESULT alone never
 * completes a scheduled control or changes a connector's charging state. */
export async function completeScheduledControls(tx:Prisma.TransactionClient,deviceId:string){
  await tx.$executeRaw`
    UPDATE charger_commands job SET completed_at=clock_timestamp(),updated_at=clock_timestamp()
    FROM charging_devices d
    WHERE job.charging_device_id=d.id AND d.id=${deviceId}::uuid
      AND job.status IN ('ACKNOWLEDGED','UNKNOWN') AND job.sent_at IS NOT NULL AND job.completed_at IS NULL
      AND job.command_payload->>'scheduledControl'='true'
      AND job.command_type IN ('OPERATOR_RESET','OPERATOR_AVAILABILITY')
      AND NOT EXISTS (SELECT 1 FROM charging_sessions s WHERE s.charging_device_id=d.id
        AND s.status IN ('PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED'))
      AND NOT EXISTS (SELECT 1 FROM charger_events e WHERE e.charging_device_id=d.id
        AND e.action='LateStartIncident' AND e.processing_status='PENDING')
      AND EXISTS (SELECT 1 FROM connectors c WHERE c.charging_device_id=d.id)
      AND NOT EXISTS (SELECT 1 FROM connectors c JOIN evses e ON e.id=c.evse_id
        WHERE c.charging_device_id=d.id
          AND (job.command_type='OPERATOR_RESET' OR job.command_payload->>'controlPort'='0'
            OR job.command_payload->>'controlPort'=
              CASE WHEN d.protocol_version='1.6J' THEN c.connector_number::text ELSE e.evse_numeric_id::text END)
          AND (job.command_payload->>'controlConnector' IS NULL
            OR job.command_payload->>'controlConnector'=c.connector_number::text)
          AND CASE WHEN job.command_type='OPERATOR_AVAILABILITY'
            THEN (${currentUnavailableConnectorReceipt}>=job.sent_at) IS NOT TRUE
            ELSE (${currentAvailableConnectorReceipt}>=(SELECT b.received_at FROM charger_events b
              JOIN ocpp_connection_leases l ON l.charging_device_id=d.id
              WHERE b.charging_device_id=d.id AND b.action='BootNotification' AND b.direction='IN'
                AND b.processing_status='PROCESSED' AND b.received_at>=job.sent_at
                AND b.payload->>'connectionEpoch'=l.epoch::text
                AND b.payload->>'reason'='ScheduledReset' AND l.expires_at>clock_timestamp()
              ORDER BY b.received_at DESC,b.id DESC LIMIT 1)) IS NOT TRUE END)`;
}
