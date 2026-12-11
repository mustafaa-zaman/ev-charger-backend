import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';

export interface OcppOperationsSnapshot {
  activeGatewayLeases: number;
  expiredGatewayLeases: number;
  connectedDevices: number;
  unknownCommands: number;
  pendingCommands: number;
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
      const lease=await tx.$queryRaw<Array<{ active: bigint; expired: bigint }>>`
          SELECT count(*) FILTER (WHERE expires_at > now()) AS active,
                 count(*) FILTER (WHERE expires_at <= now()) AS expired
          FROM ocpp_connection_leases
        `;
      const commands=await tx.chargerCommand.groupBy({ by: ['status'],
        where: { status: { in: ['UNKNOWN','PENDING'] } }, _count: { _all: true } });
      const reconciliations=await tx.$queryRaw<Array<{count:bigint;oldest:Date|null}>>`
        SELECT count(*) AS count,min(o.occurred_at) AS oldest
        FROM outbox_events o
        WHERE o.published_at IS NULL AND o.event_type IN
          ('OCPP_COMMAND_RECONCILIATION_REQUIRED','CHARGING_RECONCILIATION_REQUIRED',
           'CHARGING_METER_RECONCILIATION_REQUIRED','OCPP_SEQUENCE_GAP_DETECTED')
          AND NOT EXISTS (SELECT 1 FROM outbox_events resolved
            WHERE resolved.aggregate_type=o.aggregate_type
              AND resolved.aggregate_id=o.aggregate_id
              AND resolved.event_type='CHARGING_RECONCILIATION_RESOLVED'
              AND resolved.payload->>'alertId'=o.id::text)`;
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
      const toCount = (status: string) =>
        commands.find(x => x.status === status)?._count._all ?? 0;
      return {
        activeGatewayLeases: Number(lease[0]?.active ?? 0n),
        expiredGatewayLeases: Number(lease[0]?.expired ?? 0n),
        connectedDevices: Number(lease[0]?.active ?? 0n),
        unknownCommands: toCount('UNKNOWN'), pendingCommands: toCount('PENDING'),
        reconciliationBacklog: Number(reconciliations[0]?.count??0n),
        oldestReconciliationPendingAgeSeconds:reconciliations[0]?.oldest ?
          Math.max(0,Math.floor((Date.now()-reconciliations[0].oldest.getTime())/1000)) : null,
        stalledChargingSessions: stalled,
        completedUnbilledMeterSessions: missingMeters,
        completedUninvoicedSessions: uninvoiced,
        sampledAt: new Date().toISOString(),
      };
    });
  }
}
