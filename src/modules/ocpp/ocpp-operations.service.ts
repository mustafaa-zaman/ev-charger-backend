import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';

export interface OcppOperationsSnapshot {
  activeGatewayLeases: number;
  expiredGatewayLeases: number;
  connectedDevices: number;
  unknownCommands: number;
  pendingCommands: number;
  reconciliationBacklog: number;
  stalledChargingSessions: number;
  sampledAt: string;
}

@Injectable()
export class OcppOperationsService {
  constructor(private readonly prisma: PrismaService) {}

  async snapshot(): Promise<OcppOperationsSnapshot> {
    return this.prisma.withPlatformTransaction(async (tx) => {
      const [lease, commands, reconciliations, stalled] = await Promise.all([
        tx.$queryRaw<Array<{ active: bigint; expired: bigint }>>`
          SELECT count(*) FILTER (WHERE expires_at > now()) AS active,
                 count(*) FILTER (WHERE expires_at <= now()) AS expired
          FROM ocpp_connection_leases
        `,
        tx.chargerCommand.groupBy({ by: ['status'],
          where: { status: { in: ['UNKNOWN','PENDING'] } }, _count: { _all: true } }),
        tx.outboxEvent.count({where:{
          event_type:{in:['OCPP_COMMAND_RECONCILIATION_REQUIRED',
            'CHARGING_RECONCILIATION_REQUIRED']},published_at:null,
        }}),
        tx.chargingSession.count({where: {
          status:{in:['START_REQUESTED','STOP_REQUESTED','CHARGING']},
          updated_at:{lt:new Date(Date.now()-180_000)},
        }}),
      ]);
      const toCount = (status: string) =>
        commands.find(x => x.status === status)?._count._all ?? 0;
      return {
        activeGatewayLeases: Number(lease[0]?.active ?? 0n),
        expiredGatewayLeases: Number(lease[0]?.expired ?? 0n),
        connectedDevices: Number(lease[0]?.active ?? 0n),
        unknownCommands: toCount('UNKNOWN'), pendingCommands: toCount('PENDING'),
        reconciliationBacklog: reconciliations, stalledChargingSessions: stalled,
        sampledAt: new Date().toISOString(),
      };
    });
  }
}
