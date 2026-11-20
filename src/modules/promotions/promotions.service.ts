import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import { assertIsoCurrency } from '../../common/iso-currency.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { PromotionListQueryDto, ValidateCouponDto } from './promotions.dto.js';

const select = { id: true, code: true, discount_type: true, discount_value: true,
  currency: true, valid_until: true, minimum_order_amount: true, total_redemption_limit: true,
  per_user_limit: true } as const;
function response(c: { id: string; code: string; discount_type: string;
  discount_value: { toString(): string }; currency: string | null; valid_until: Date }) {
  return { id: c.id, code: c.code, discountType: c.discount_type,
    discountValue: c.discount_value.toString(), currency: c.currency, validUntil: c.valid_until };
}
@Injectable()
export class PromotionsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}
  async list(query: PromotionListQueryDto) {
    return this.prisma.withAnonymousTransaction(async (tx) => {
      const now = new Date();
      const where = { is_public: true, status: 'ACTIVE', valid_from: { lte: now }, valid_until: { gt: now } };
      const total = await tx.coupon.count({ where });
      const rows = await tx.coupon.findMany({ where, select,
        orderBy: [{ valid_until: 'asc' }, { id: 'asc' }],
        skip: (query.page-1)*query.limit, take: query.limit });
      return paginated(rows.map(response), query.page, query.limit, total);
    });
  }
  async validate(userId: string, input: ValidateCouponDto) {
    assertIsoCurrency(input.currency);
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const station = await tx.station.findFirst({ where: { id: input.stationId,
        is_public: true, status: 'ACTIVE' }, select: { organization_id: true } });
      if (!station) throw new ApiException('STATION_NOT_FOUND', 'Station not found', 404);
      const now = new Date();
      const coupon = await tx.coupon.findFirst({ where: { organization_id: station.organization_id,
        code: input.code.trim(), is_public: true, status: 'ACTIVE',
        valid_from: { lte: now }, valid_until: { gt: now } }, select });
      if (!coupon) return { valid: false, reasonCode: 'COUPON_NOT_AVAILABLE', coupon: null, estimate: false };
      const fail = (reasonCode: string) => ({ valid: false, reasonCode,
        coupon: response(coupon), estimate: false });
      if (coupon.currency && input.currency !== coupon.currency) return fail('COUPON_CURRENCY_MISMATCH');
      if (coupon.minimum_order_amount && (!input.amount ||
        new Prisma.Decimal(input.amount).lt(coupon.minimum_order_amount))) return fail('COUPON_MINIMUM_NOT_MET');
      if (coupon.total_redemption_limit !== null || coupon.per_user_limit !== null) {
        const counts = await tx.$queryRaw<Array<{ total_count: bigint; user_count: bigint }>>`
          SELECT total_count, user_count
          FROM public.ev_public_coupon_redemption_counts(${coupon.id}::uuid, ${station.organization_id}::uuid)
        `;
        if (!counts[0]) return fail('COUPON_NOT_AVAILABLE');
        if (coupon.total_redemption_limit !== null &&
          counts[0].total_count >= BigInt(coupon.total_redemption_limit)) return fail('COUPON_LIMIT_REACHED');
        if (coupon.per_user_limit !== null &&
          counts[0].user_count >= BigInt(coupon.per_user_limit)) return fail('COUPON_USER_LIMIT_REACHED');
      }
      return { valid: true, reasonCode: null, coupon: response(coupon), estimate: false };
    });
  }
}
