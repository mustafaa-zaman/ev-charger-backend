import { Inject, Injectable } from '@nestjs/common';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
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
      const where: Prisma.PaymentWhereInput = { user_id: userId, NOT: {
        provider_payment_id: null,
        status: 'REQUIRES_ACTION',
        payment_intent: { status: 'CAPTURED' },
      } };
      const total = await tx.payment.count({ where });
      const rows = await tx.payment.findMany({ where, select: paymentSelect,
        orderBy: [{ created_at: query.sortOrder }, { id: 'asc' }],
        skip: (query.page-1)*query.limit, take: query.limit });
      return paginated(rows.map(payment), query.page, query.limit, total);
    });
  }
  async get(userId: string, id: string) {
    const row = await this.prisma.withRlsContext({ userId }, (tx) => tx.payment.findFirst({
      where: { id, user_id: userId }, include: {
        payment_intent: { select: { status: true } },
        refunds: { select: { id: true, amount: true, currency: true, status: true,
          processed_at: true, created_at: true } },
      } }));
    if (!row) throw new ApiException('PAYMENT_NOT_FOUND', 'Payment not found', 404);
    const attempts = row.provider_payment_id ? [] : await this.prisma.withRlsContext({ userId }, tx =>
      tx.payment.findMany({ where: { user_id: userId, payment_intent_id: row.payment_intent_id,
        provider: row.provider, provider_payment_id: { not: null } }, select: paymentSelect,
        orderBy: { created_at: 'asc' } }));
    return { ...payment(row), providerOrderId: row.provider_order_id,
      providerPaymentId: row.provider_payment_id,
      receipt: row.status === 'CAPTURED' ? {
        paymentId: row.id, providerPaymentId: row.provider_payment_id,
        amount: row.amount_captured.toString(), currency: row.currency,
        capturedAt: row.captured_at } : null,
      paymentIntentStatus: row.payment_intent.status,
      attempts: attempts.map(payment),
      refunds: row.refunds.map(refund => ({ id: refund.id, amount: refund.amount.toString(),
        currency: refund.currency, status: refund.status, processedAt: refund.processed_at,
        createdAt: refund.created_at })) };
  }
}
