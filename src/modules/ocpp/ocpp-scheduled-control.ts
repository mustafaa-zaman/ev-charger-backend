import { Prisma } from '../../generated/prisma/client.js';
import { currentAvailableConnectorReceipt, currentConnectorReceipt,
  currentUnavailableConnectorReceipt } from './connector-start-eligibility.js';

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
  const target=Prisma.sql`c.charging_device_id=d.id
    AND (job.command_type='OPERATOR_RESET' OR job.command_payload->>'controlPort'='0'
      OR job.command_payload->>'controlPort'=
        CASE WHEN d.protocol_version='1.6J' THEN c.connector_number::text ELSE e.evse_numeric_id::text END)
    AND (job.command_payload->>'controlConnector' IS NULL
      OR job.command_payload->>'controlConnector'=c.connector_number::text)`;
  await tx.$executeRaw`
    WITH completed AS (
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
      AND EXISTS (SELECT 1 FROM connectors c JOIN evses e ON e.id=c.evse_id WHERE ${target})
      AND NOT EXISTS (SELECT 1 FROM connectors c JOIN evses e ON e.id=c.evse_id
        WHERE ${target}
          AND CASE WHEN job.command_type='OPERATOR_AVAILABILITY'
            THEN (${currentUnavailableConnectorReceipt}>=job.sent_at) IS NOT TRUE
            ELSE ((CASE WHEN job.command_payload->>'activeImmediateReset'='true'
              THEN ${currentConnectorReceipt} ELSE ${currentAvailableConnectorReceipt} END)>=(SELECT
                CASE WHEN b.payload->>'reason'=CASE WHEN job.command_payload->>'activeImmediateReset'='true'
              THEN 'RemoteReset' ELSE 'ScheduledReset' END
                OR d.protocol_version='1.6J' THEN b.received_at END
              FROM charger_events b
              JOIN ocpp_connection_leases l ON l.charging_device_id=d.id
              WHERE b.charging_device_id=d.id AND b.action='BootNotification' AND b.direction='IN'
                AND b.processing_status='PROCESSED' AND b.received_at>=job.sent_at
                AND b.payload->>'connectionEpoch'=l.epoch::text
                AND l.expires_at>clock_timestamp()
              ORDER BY b.received_at DESC,b.id DESC LIMIT 1)) IS NOT TRUE END)
      RETURNING job.id
    )
    INSERT INTO outbox_events(id,aggregate_type,aggregate_id,event_type,payload,occurred_at)
    SELECT gen_random_uuid(),'CHARGER_COMMAND',c.id,'CHARGING_RECONCILIATION_RESOLVED',
      jsonb_build_object('alertId',a.id,'reason','OPERATOR_CONTROL_EFFECT_VERIFIED'),clock_timestamp()
    FROM completed c JOIN outbox_events a ON a.aggregate_type='CHARGER_COMMAND' AND a.aggregate_id=c.id
      AND a.event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'
    WHERE NOT EXISTS (SELECT 1 FROM outbox_events r WHERE r.aggregate_type=a.aggregate_type
      AND r.aggregate_id=c.id AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
      AND r.payload->>'alertId'=a.id::text)`;
}
