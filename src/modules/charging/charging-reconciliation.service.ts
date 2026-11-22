import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';

/**
 * Produces a durable operator reconciliation signal for stalled sessions.
 * Never marks a physical session COMPLETED/FAILED on absence of heartbeat,
 * command timeout, or an HTTP acknowledgement.
 */
@Injectable()
export class ChargingReconciliationService {
  constructor(private readonly prisma: PrismaService) {}

  async scan(limit = 40): Promise<number> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError('Reconciliation batch size must be 1-100');
    }
    const now = Date.now();
    const candidates = await this.prisma.withPlatformTransaction((tx) =>
      tx.chargingSession.findMany({
        where: { OR: [
          { status: { in: ['START_REQUESTED','STOP_REQUESTED'] },
            updated_at: { lt: new Date(now - 120_000) } },
          { status: 'CHARGING', updated_at: { lt: new Date(now - 180_000) },
            connector: { evse: { charging_device: { OR: [
              { connection_status: { not: 'CONNECTED' } },
              { last_heartbeat_at: { lt: new Date(now - 180_000) } },
              { last_heartbeat_at: null },
            ] } } } },
        ] },
        select: { id:true },
        orderBy: [{updated_at:'asc'},{id:'asc'}],take:limit,
      }));
    let inserted = 0;
    for (const row of candidates) {
      const didInsert = await this.prisma.withPlatformTransaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM charging_sessions WHERE id = ${row.id}::uuid FOR UPDATE`;
        const session = await tx.chargingSession.findUnique({
          where: { id:row.id },
          select: { id:true,status:true,updated_at:true,charging_device_id:true },
        });
        if (!session) return false;
        const time = Date.now();
        const requestStalled = ['START_REQUESTED','STOP_REQUESTED'].includes(session.status) &&
          session.updated_at.getTime() < time - 120_000;
        const device = await tx.chargingDevice.findUnique({
          where:{id:session.charging_device_id},
          select:{connection_status:true,last_heartbeat_at:true},
        });
        if (!device) return false;
        const offline = device.connection_status !== 'CONNECTED' ||
          !device.last_heartbeat_at ||
          device.last_heartbeat_at.getTime() < time - 180_000;
        const chargingStalled = session.status === 'CHARGING' &&
          session.updated_at.getTime() < time - 180_000 && offline;
        if (!requestStalled && !chargingStalled) return false;
        const existing = await tx.outboxEvent.findFirst({
          where: { aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
            event_type:'CHARGING_RECONCILIATION_REQUIRED' },
          select:{id:true},
        });
        if (existing) return false;
        await tx.outboxEvent.create({ data:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
          event_type:'CHARGING_RECONCILIATION_REQUIRED',
          occurred_at:new Date(),payload:{ status:session.status,
            reason:requestStalled?'COMMAND_OUTCOME_UNCONFIRMED':'CHARGER_HEARTBEAT_MISSING' },
        } });
        return true;
      });
      if (didInsert) inserted++;
    }
    return inserted;
  }
}
