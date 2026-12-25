import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';

@Injectable()
export class OcppEventRetentionService {
  private nextDetailedScanAt=0;
  private detailedBacklog=false;
  private detailedScanInFlight=false;
  constructor(private readonly prisma: PrismaService) {}

  async cleanup(limit = 200): Promise<number> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500)
      throw new RangeError('Event cleanup batch size must be 1-500');
    const runDetailed=!this.detailedScanInFlight&&
      (this.detailedBacklog||Date.now()>=this.nextDetailedScanAt);
    if(runDetailed){
      this.detailedScanInFlight=true;
      this.detailedBacklog=false;
      this.nextDetailedScanAt=Date.now()+60*60_000;
    }
    try{
      const removed=await this.prisma.withPlatformTransaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
        const simple = await tx.$executeRaw`
      WITH candidates AS (
        SELECT e.id FROM charger_events e
        WHERE e.received_at < now() - interval '10 days'
          AND e.processing_status = 'PROCESSED' AND e.direction = 'IN'
          AND e.action IN ('Heartbeat','StatusNotification')
          AND NOT EXISTS (SELECT 1 FROM meter_values m WHERE m.raw_event_id=e.id)
        ORDER BY e.received_at,e.id LIMIT ${limit}
        FOR UPDATE OF e SKIP LOCKED
      )
      DELETE FROM charger_events e USING candidates c WHERE e.id=c.id`;
        const detailed=runDetailed?await this.deleteDetailed(tx,limit):0;
        return {simple,detailed};
      });
      if(runDetailed&&removed.detailed===limit)this.detailedBacklog=true;
      return removed.simple+removed.detailed;
    }finally{
      if(runDetailed)this.detailedScanInFlight=false;
    }
  }

  protected deleteDetailed(tx:Prisma.TransactionClient,limit:number):Promise<number>{
    return tx.$executeRaw`
      WITH candidates AS (
        SELECT e.id FROM charger_events e
        WHERE e.received_at < now() - interval '10 days'
          AND e.processing_status = 'PROCESSED' AND e.direction = 'IN'
          AND e.action IN ('ControllerStatus','BootNotification')
          AND NOT EXISTS (SELECT 1 FROM meter_values m WHERE m.raw_event_id=e.id)
          AND (e.action <> 'ControllerStatus' OR e.id <> (
            SELECT newer.id FROM charger_events newer
            WHERE newer.charging_device_id=e.charging_device_id
              AND newer.action='ControllerStatus' AND newer.direction='IN'
              AND newer.processing_status='PROCESSED'
            ORDER BY newer.received_at DESC,newer.id DESC LIMIT 1))
          AND (e.action <> 'BootNotification' OR e.id <> (
            SELECT newer.id FROM charger_events newer
            WHERE newer.charging_device_id=e.charging_device_id
              AND newer.protocol_version=e.protocol_version
              AND newer.action='BootNotification' AND newer.direction='IN'
              AND newer.processing_status='PROCESSED'
            ORDER BY newer.received_at DESC,newer.id DESC LIMIT 1))
        ORDER BY e.received_at,e.id LIMIT ${limit}
        FOR UPDATE OF e SKIP LOCKED
      )
      DELETE FROM charger_events e USING candidates c WHERE e.id=c.id`;
  }
}
