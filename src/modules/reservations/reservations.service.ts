import { Inject, Injectable } from '@nestjs/common';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { ReservationListQueryDto } from './reservations.dto.js';

const select = { id: true, station_id: true, evse_id: true, status: true,
  starts_at: true, ends_at: true, reservation_fee: true, currency: true, created_at: true } as const;
function response(r: { id: string; station_id: string; evse_id: string; status: string;
  starts_at: Date; ends_at: Date; reservation_fee: { toString(): string };
  currency: string; created_at: Date }) {
  return { id: r.id, stationId: r.station_id, evseId: r.evse_id, status: r.status,
    startsAt: r.starts_at, endsAt: r.ends_at, reservationFee: r.reservation_fee.toString(),
    currency: r.currency, createdAt: r.created_at };
}
@Injectable()
export class ReservationsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}
  async slots(stationId: string) {
    const station = await this.prisma.withAnonymousTransaction((tx) => tx.station.findFirst({
      where: { id: stationId, status: 'ACTIVE', is_public: true }, select: { id: true, organization_id: true } }));
    if (!station) throw new ApiException('STATION_NOT_FOUND', 'Station not found', 404);
    // Only a fixed capability query runs with platform context. No policy or
    // private organization fields are exposed to the anonymous caller.
    const enabled = await this.prisma.withPlatformTransaction(async (tx) => {
      const [setting, policy] = await Promise.all([
        tx.organizationSetting.findUnique({ where: { organization_id: station.organization_id },
          select: { reservation_enabled: true } }),
        tx.reservationPolicy.findUnique({ where: { organization_id: station.organization_id },
          select: { enabled: true, status: true } }),
      ]);
      return setting?.reservation_enabled === true && policy?.enabled === true && policy.status === 'ACTIVE';
    });
    return { stationId, reservable: false,
      reasonCode: enabled ? 'HARDWARE_RESERVATION_UNAVAILABLE' : 'RESERVATIONS_DISABLED', slots: [] };
  }
  create(): never {
    throw new ApiException('RESERVATION_INTEGRATION_UNAVAILABLE',
      'Hardware reservation confirmation is not available', 503);
  }
  async list(userId: string, query: ReservationListQueryDto) {
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const where = { user_id: userId };
      const total = await tx.reservation.count({ where });
      const rows = await tx.reservation.findMany({ where, select,
        orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
        skip: (query.page-1)*query.limit, take: query.limit });
      return paginated(rows.map(response), query.page, query.limit, total);
    });
  }
  async get(userId: string, id: string) {
    const row = await this.prisma.withRlsContext({ userId }, (tx) => tx.reservation.findFirst({
      where: { id, user_id: userId }, select }));
    if (!row) throw new ApiException('RESERVATION_NOT_FOUND', 'Reservation not found', 404);
    return response(row);
  }
  async cancel(userId: string, id: string): Promise<never> {
    await this.get(userId, id);
    throw new ApiException('RESERVATION_INTEGRATION_UNAVAILABLE',
      'Hardware cancellation and fee settlement are not available', 503);
  }
}
