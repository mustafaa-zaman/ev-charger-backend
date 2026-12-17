import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';

export async function countOpenOcppCommands(tx:Prisma.TransactionClient) {
  const [row]=await tx.$queryRaw<Array<{pending:bigint;unknown:bigint}>>`
    SELECT count(*) FILTER (WHERE c.status='PENDING') AS pending,
           count(*) FILTER (WHERE c.status='UNKNOWN') AS unknown
    FROM charger_commands c
    WHERE c.status IN ('PENDING','UNKNOWN')
      AND NOT (c.status='UNKNOWN' AND c.command_type IN ('OPERATOR_FIRMWARE','OPERATOR_ROTATE')
        AND c.command_payload->>'operatorReconciled' IS NOT DISTINCT FROM 'true')
      AND NOT (c.status='UNKNOWN' AND c.command_type IN ('OPERATOR_RESET','OPERATOR_AVAILABILITY')
        AND c.completed_at IS NOT NULL AND c.command_payload->>'scheduledControl' IS NOT DISTINCT FROM 'true')
      AND NOT (c.status='UNKNOWN' AND c.command_type='REMOTE_STOP'
        AND c.error_code IS NOT DISTINCT FROM 'EXPIRED_BEFORE_SEND'
        AND c.sent_at IS NULL AND c.acknowledged_at IS NULL AND c.completed_at IS NULL
        AND EXISTS (SELECT 1 FROM outbox_events r
          WHERE r.aggregate_type='CHARGER_COMMAND' AND r.aggregate_id=c.id
            AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
            AND r.payload->>'reason'='EXPIRED_BEFORE_SEND'))
      AND NOT (c.status='UNKNOWN' AND c.command_type='REMOTE_STOP'
        AND EXISTS (SELECT 1 FROM charging_sessions s
          JOIN charging_session_events e ON e.charging_session_id=s.id
            AND e.event_type='TRANSACTION_ENDED' AND e.occurred_at=s.stopped_at
            AND e.event_data->>'protocolTransactionId'=s.protocol_transaction_id
          JOIN outbox_events a ON a.aggregate_type='CHARGER_COMMAND'
            AND a.aggregate_id=c.id AND a.event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'
          JOIN outbox_events r ON r.aggregate_type=a.aggregate_type
            AND r.aggregate_id=a.aggregate_id
            AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
            AND r.payload->>'alertId'=a.id::text
            AND r.payload->>'reason'='TRANSACTION_ENDED'
          WHERE s.id=c.charging_session_id AND s.status='COMPLETED'
            AND c.command_payload->>'protocolTransactionId'=s.protocol_transaction_id)
        AND NOT EXISTS (SELECT 1 FROM outbox_events open_alert
          WHERE open_alert.aggregate_type='CHARGER_COMMAND'
            AND open_alert.aggregate_id=c.id
            AND open_alert.event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'
            AND NOT EXISTS (SELECT 1 FROM outbox_events closed
              WHERE closed.aggregate_type=open_alert.aggregate_type
                AND closed.aggregate_id=open_alert.aggregate_id
                AND closed.event_type='CHARGING_RECONCILIATION_RESOLVED'
                AND closed.payload->>'alertId'=open_alert.id::text)))
      AND NOT (c.status='UNKNOWN' AND c.command_type='REMOTE_START'
        AND c.sent_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM outbox_events a JOIN outbox_events r ON
          r.aggregate_type=a.aggregate_type AND r.aggregate_id=a.aggregate_id
          AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
          AND r.payload->>'alertId'=a.id::text
          AND r.payload->>'reason'='TRANSACTION_STARTED'
          WHERE a.aggregate_type='CHARGER_COMMAND' AND a.aggregate_id=c.id
            AND a.event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'))
      AND NOT (c.status='UNKNOWN' AND c.command_type='RESERVE'
        AND c.sent_at IS NULL AND c.acknowledged_at IS NULL AND c.completed_at IS NULL
        AND EXISTS (SELECT 1 FROM outbox_events a JOIN outbox_events r ON
          r.aggregate_type=a.aggregate_type AND r.aggregate_id=a.aggregate_id
          AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
          AND r.payload->>'alertId'=a.id::text
          AND r.payload->>'reason'='RESERVE_COMMAND_PROVEN_NOT_SENT'
          WHERE a.aggregate_type='CHARGER_COMMAND' AND a.aggregate_id=c.id
            AND a.event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'))
      AND NOT (c.status='UNKNOWN' AND c.command_type='REMOTE_START'
        AND c.sent_at IS NULL AND c.acknowledged_at IS NULL AND c.completed_at IS NULL
        AND EXISTS (SELECT 1 FROM outbox_events r
          WHERE r.aggregate_type='CHARGER_COMMAND' AND r.aggregate_id=c.id
            AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
            AND r.payload->>'reason'='REMOTE_START_NEVER_SENT'))
      AND NOT (c.status='UNKNOWN' AND c.command_type='REMOTE_START'
        AND EXISTS (SELECT 1 FROM charging_sessions s
          JOIN outbox_events a ON a.aggregate_type='CHARGER_COMMAND'
            AND a.aggregate_id=c.id
            AND a.event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'
          JOIN outbox_events r ON r.aggregate_type=a.aggregate_type
            AND r.aggregate_id=a.aggregate_id
            AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
            AND r.payload->>'alertId'=a.id::text
          WHERE s.id=c.charging_session_id AND s.status IN ('CANCELLED','FAILED')
            AND s.protocol_transaction_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM charging_session_events e
              WHERE e.charging_session_id=s.id AND e.event_type='TRANSACTION_STARTED')
            AND NOT EXISTS (SELECT 1 FROM outbox_events open_alert
              WHERE open_alert.aggregate_type='CHARGER_COMMAND'
                AND open_alert.aggregate_id=c.id
                AND open_alert.event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'
                AND NOT EXISTS (SELECT 1 FROM outbox_events closed
                  WHERE closed.aggregate_type=open_alert.aggregate_type
                    AND closed.aggregate_id=open_alert.aggregate_id
                    AND closed.event_type='CHARGING_RECONCILIATION_RESOLVED'
                    AND closed.payload->>'alertId'=open_alert.id::text))
            AND ((r.payload->>'reason'='CUSTOMER_CANCELLED_BEFORE_SEND'
                AND c.sent_at IS NULL AND c.acknowledged_at IS NULL)
              OR r.payload->>'reason'='OPERATOR_VERIFIED_NO_TRANSACTION')))`;
  return {pendingCommands:Number(row?.pending??0n),unknownCommands:Number(row?.unknown??0n)};
}

export async function countOpenReconciliationAlerts(tx:Prisma.TransactionClient) {
  const [row]=await tx.$queryRaw<Array<{count:bigint;oldest:Date|null}>>`
    SELECT count(*) AS count,min(o.occurred_at) AS oldest
    FROM outbox_events o
    WHERE o.published_at IS NULL AND o.event_type IN
      ('OCPP_COMMAND_RECONCILIATION_REQUIRED','CHARGING_RECONCILIATION_REQUIRED',
       'CHARGING_METER_RECONCILIATION_REQUIRED','OCPP_SEQUENCE_GAP_DETECTED',
       'RESERVATION_RECONCILIATION_REQUIRED')
      AND NOT EXISTS (SELECT 1 FROM outbox_events resolved
        WHERE resolved.aggregate_type=o.aggregate_type
          AND resolved.aggregate_id=o.aggregate_id
          AND resolved.event_type='CHARGING_RECONCILIATION_RESOLVED'
          AND resolved.payload->>'alertId'=o.id::text)`;
  return {count:Number(row?.count??0n),oldest:row?.oldest??null};
}

export interface OcppOperationsSnapshot {
  activeGatewayLeases: number;
  expiredGatewayLeases: number;
  connectedDevices: number;
  unknownCommands: number;
  pendingCommands: number;
  oldestPendingChargingCommandAgeMs: number | null;
  reconciliationBacklog: number;
  oldestReconciliationPendingAgeSeconds: number | null;
  stalledChargingSessions: number;
  completedUnbilledMeterSessions: number;
  completedUninvoicedSessions: number;
  sampledAt: string;
}

@Injectable()
export class OcppOperationsService {
  constructor(private readonly prisma: PrismaService) {}

  async snapshot(): Promise<OcppOperationsSnapshot> {
    return this.prisma.withPlatformTransaction(async (tx) => {
      // A Prisma interactive transaction owns one pg client. Submit its
      // statements sequentially; concurrent client.query() is deprecated.
      const lease=await tx.$queryRaw<Array<{ active: bigint; expired: bigint;
        oldest_pending_charging_at: Date | null }>>`
          SELECT count(*) FILTER (WHERE expires_at > now()) AS active,
                 count(*) FILTER (WHERE expires_at <= now()) AS expired,
                 (SELECT min(c.requested_at) FROM charger_commands c
                   WHERE c.status='PENDING' AND c.command_type IN ('REMOTE_START','REMOTE_STOP')
                     AND c.requested_at<=now() AND c.expires_at>now()) AS oldest_pending_charging_at
          FROM ocpp_connection_leases
        `;
      const commands=await countOpenOcppCommands(tx);
      const reconciliations=await countOpenReconciliationAlerts(tx);
      const stalled=await tx.chargingSession.count({where: {
          status:{in:['START_REQUESTED','STOP_REQUESTED']},
          updated_at:{lt:new Date(Date.now()-180_000)},
        }});
      const missingMeters=await tx.chargingSession.count({where:{
          status:'COMPLETED',
          OR:[{start_meter_wh:null},{end_meter_wh:null},{energy_kwh:null}],
        }});
      const uninvoiced=await tx.chargingSession.count({where:{
          status:'COMPLETED',invoices:{none:{}},
        }});
      return {
        activeGatewayLeases: Number(lease[0]?.active ?? 0n),
        expiredGatewayLeases: Number(lease[0]?.expired ?? 0n),
        connectedDevices: Number(lease[0]?.active ?? 0n),
        ...commands,
        oldestPendingChargingCommandAgeMs:lease[0]?.oldest_pending_charging_at ?
          Math.max(0,Date.now()-lease[0].oldest_pending_charging_at.getTime()) : null,
        reconciliationBacklog: reconciliations.count,
        oldestReconciliationPendingAgeSeconds:reconciliations.oldest ?
          Math.max(0,Math.floor((Date.now()-reconciliations.oldest.getTime())/1000)) : null,
        stalledChargingSessions: stalled,
        completedUnbilledMeterSessions: missingMeters,
        completedUninvoicedSessions: uninvoiced,
        sampledAt: new Date().toISOString(),
      };
    });
  }
}
