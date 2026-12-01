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
      const [lease, commands, reconciliations, stalled, missingMeters, uninvoiced] = await Promise.all([
        tx.$queryRaw<Array<{ active: bigint; expired: bigint }>>`
          SELECT count(*) FILTER (WHERE expires_at > now()) AS active,
                 count(*) FILTER (WHERE expires_at <= now()) AS expired
          FROM ocpp_connection_leases
        `,
        tx.chargerCommand.groupBy({ by: ['status'],
          where: { status: { in: ['UNKNOWN','PENDING'] } }, _count: { _all: true } }),
        tx.outboxEvent.aggregate({where:{
          event_type:{in:['OCPP_COMMAND_RECONCILIATION_REQUIRED',
            'CHARGING_RECONCILIATION_REQUIRED',
            'CHARGING_METER_RECONCILIATION_REQUIRED',
            'OCPP_SEQUENCE_GAP_DETECTED']},published_at:null,
        },_count:{_all:true},_min:{occurred_at:true}}),
        tx.chargingSession.count({where: {
          status:{in:['START_REQUESTED','STOP_REQUESTED']},
          updated_at:{lt:new Date(Date.now()-180_000)},
        }}),
        tx.chargingSession.count({where:{
          status:'COMPLETED',
          OR:[{start_meter_wh:null},{end_meter_wh:null},{energy_kwh:null}],
        }}),
        tx.chargingSession.count({where:{
          status:'COMPLETED',invoices:{none:{}},
        }}),
      ]);
      const toCount = (status: string) =>
        commands.find(x => x.status === status)?._count._all ?? 0;
      return {
        activeGatewayLeases: Number(lease[0]?.active ?? 0n),
        expiredGatewayLeases: Number(lease[0]?.expired ?? 0n),
        connectedDevices: Number(lease[0]?.active ?? 0n),
        unknownCommands: toCount('UNKNOWN'), pendingCommands: toCount('PENDING'),
        reconciliationBacklog: reconciliations._count._all,
        oldestReconciliationPendingAgeSeconds:reconciliations._min.occurred_at ?
          Math.max(0,Math.floor((Date.now()-reconciliations._min.occurred_at.getTime())/1000)) : null,
        stalledChargingSessions: stalled,
        completedUnbilledMeterSessions: missingMeters,
        completedUninvoicedSessions: uninvoiced,
        sampledAt: new Date().toISOString(),
      };
    });
  }
}
