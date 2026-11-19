import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { ChargingListQueryDto } from './charging.dto.js';

const sessionSelect = { id: true, station_id: true, connector_id: true,
  vehicle_id: true, status: true, started_at: true, stopped_at: true,
  energy_kwh: true, duration_seconds: true, created_at: true } as const;
function session(r: { id: string; station_id: string; connector_id: string;
  vehicle_id: string | null; status: string; started_at: Date | null;
  stopped_at: Date | null; energy_kwh: { toString(): string } | null;
  duration_seconds: bigint | null; created_at: Date }) {
  return { id: r.id, stationId: r.station_id, connectorId: r.connector_id,
    vehicleId: r.vehicle_id, status: r.status, startedAt: r.started_at,
    stoppedAt: r.stopped_at, energyKwh: r.energy_kwh?.toString() ?? null,
    durationSeconds: r.duration_seconds?.toString() ?? null, createdAt: r.created_at };
}
@Injectable()
export class ChargingService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}
  async resolveQr(code: string) {
    const hash = createHash('sha256').update(code).digest('hex');
    const row = await this.prisma.withAnonymousTransaction((tx) => tx.qrCode.findFirst({
      where: { public_code_hash: hash, status: 'ACTIVE', revoked_at: null,
        station: { is_public: true, status: 'ACTIVE' } },
      select: { station_id: true, evse_id: true, connector_id: true },
    }));
    if (!row) throw new ApiException('QR_CODE_NOT_FOUND', 'QR code not found or inactive', 404);
    return { stationId: row.station_id, evseId: row.evse_id,
      connectorId: row.connector_id, canStart: false };
  }
  start(): never {
    throw new ApiException('CHARGING_INTEGRATION_UNAVAILABLE',
      'Charging start is disabled until a charger target is approved', 503);
  }
  async stop(userId: string, id: string): Promise<never> {
    await this.get(userId, id);
    throw new ApiException('CHARGING_INTEGRATION_UNAVAILABLE',
      'Charging stop is disabled until a charger target is approved', 503);
  }
  async list(userId: string, query: ChargingListQueryDto) {
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const where = { user_id: userId };
      const total = await tx.chargingSession.count({ where });
      const rows = await tx.chargingSession.findMany({ where, select: sessionSelect,
        orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
        skip: (query.page-1)*query.limit, take: query.limit });
      return paginated(rows.map(session), query.page, query.limit, total);
    });
  }
  async get(userId: string, id: string) {
    const row = await this.prisma.withRlsContext({ userId }, (tx) => tx.chargingSession.findFirst({
      where: { id, user_id: userId }, select: sessionSelect }));
    if (!row) throw new ApiException('CHARGING_SESSION_NOT_FOUND', 'Charging session not found', 404);
    return session(row);
  }
  async meterValues(userId: string, id: string, query: ChargingListQueryDto) {
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const own = await tx.chargingSession.findFirst({ where: { id, user_id: userId }, select: { id: true } });
      if (!own) throw new ApiException('CHARGING_SESSION_NOT_FOUND', 'Charging session not found', 404);
      const where = { charging_session_id: id };
      const total = await tx.meterValue.count({ where });
      const rows = await tx.meterValue.findMany({ where, select: { id: true,
        measured_at: true, measurand: true, value: true, unit: true, source_protocol: true },
        orderBy: [{ measured_at: 'asc' }, { id: 'asc' }],
        skip: (query.page-1)*query.limit, take: query.limit });
      return paginated(rows.map((m) => ({ id: m.id, measuredAt: m.measured_at,
        measurand: m.measurand, value: m.value.toString(), unit: m.unit,
        sourceProtocol: m.source_protocol })), query.page, query.limit, total);
    });
  }
  async events(userId: string, id: string, query: ChargingListQueryDto) {
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const own = await tx.chargingSession.findFirst({ where: { id, user_id: userId }, select: { id: true } });
      if (!own) throw new ApiException('CHARGING_SESSION_NOT_FOUND', 'Charging session not found', 404);
      const where = { charging_session_id: id };
      const total = await tx.chargingSessionEvent.count({ where });
      const rows = await tx.chargingSessionEvent.findMany({ where,
        select: { id: true, event_type: true, previous_status: true, new_status: true,
          occurred_at: true, source: true },
        orderBy: [{ occurred_at: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.limit, take: query.limit });
      return paginated(rows.map((event) => ({ id: event.id, eventType: event.event_type,
        previousStatus: event.previous_status, newStatus: event.new_status,
        occurredAt: event.occurred_at, source: event.source })), query.page, query.limit, total);
    });
  }
  async summary(userId: string, id: string) {
    const owned = await this.get(userId, id);
    const intent = await this.prisma.withRlsContext({ userId }, (tx) => tx.paymentIntent.findFirst({
      where: { user_id: userId, charging_session_id: id }, select: { status: true },
      orderBy: { created_at: 'desc' } }));
    return { ...owned, paymentStatus: intent?.status ?? null, paymentSettled: null };
  }
}
