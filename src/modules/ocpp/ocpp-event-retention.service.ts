import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';

@Injectable()
export class OcppEventRetentionService {
  constructor(private readonly prisma: PrismaService) {}

  cleanup(limit = 200): Promise<number> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500)
      throw new RangeError('Event cleanup batch size must be 1-500');
    return this.prisma.withPlatformTransaction(async (tx) => {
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
      if (simple) return simple;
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
    });
  }
}
