import { Inject, Injectable } from '@nestjs/common';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { PaymentHistoryQueryDto } from './payments.dto.js';

const paymentSelect = { id: true, payment_intent_id: true, provider: true, currency: true,
  status: true, amount_captured: true, amount_authorized: true, captured_at: true,
  created_at: true } as const;
function payment(row: { id: string; payment_intent_id: string; provider: string; currency: string;
  status: string; amount_captured: { toString(): string }; amount_authorized: { toString(): string } | null;
  captured_at: Date | null; created_at: Date }) {
  return { id: row.id, paymentIntentId: row.payment_intent_id, provider: row.provider,
    currency: row.currency, status: row.status, amountCaptured: row.amount_captured.toString(),
    amountAuthorized: row.amount_authorized?.toString() ?? null, capturedAt: row.captured_at,
    createdAt: row.created_at };
}
@Injectable()
export class PaymentsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}
  async methods(userId: string) {
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const rows = await tx.paymentMethod.findMany({ where: { user_id: userId, status: 'ACTIVE' },
        select: { id: true, provider: true, method_type: true, display_label: true,
          last_four: true, is_default: true, status: true }, orderBy: { created_at: 'desc' } });
      return rows.map((r) => ({ id: r.id, provider: r.provider, methodType: r.method_type,
        displayLabel: r.display_label, lastFour: r.last_four, isDefault: r.is_default, status: r.status }));
    });
  }
  async history(userId: string, query: PaymentHistoryQueryDto) {
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const total = await tx.payment.count({ where: { user_id: userId } });
      const rows = await tx.payment.findMany({ where: { user_id: userId }, select: paymentSelect,
        orderBy: [{ created_at: query.sortOrder }, { id: 'asc' }],
        skip: (query.page-1)*query.limit, take: query.limit });
      return paginated(rows.map(payment), query.page, query.limit, total);
    });
  }
  async get(userId: string, id: string) {
    const row = await this.prisma.withRlsContext({ userId }, (tx) => tx.payment.findFirst({
      where: { id, user_id: userId }, select: paymentSelect }));
    if (!row) throw new ApiException('PAYMENT_NOT_FOUND', 'Payment not found', 404);
    return payment(row);
  }
  createIntent(): never {
    throw new ApiException('PAYMENT_PROVIDER_UNAVAILABLE',
      'Verified payment provider is not configured', 503);
  }
}
