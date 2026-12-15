import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { PaymentHistoryQueryDto } from './payments.dto.js';
import { env } from '../../config/env.js';
import { RazorpayAdapter } from './razorpay.adapter.js';
import { PaymentCheckoutService } from './payment-checkout.service.js';
import type { CreatePaymentIntentDto, ConfirmPaymentDto,
  WalletInvoiceSettlementDto } from './payments.dto.js';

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
export class PaymentsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentsService.name);
  private recoveryTimer?: ReturnType<typeof setInterval>;
  private recoveryRunning = false;
  private lastAlertAt = 0;
  private readonly checkout: PaymentCheckoutService | null;
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {
    this.checkout = env.PAYMENT_TEST_MODE_ENABLED === 'true' ?
      new PaymentCheckoutService(prisma, new RazorpayAdapter({
        keyId: env.RAZORPAY_TEST_KEY_ID!, keySecret: env.RAZORPAY_TEST_KEY_SECRET!,
        webhookSecret: env.RAZORPAY_TEST_WEBHOOK_SECRET!,
      }), env.RAZORPAY_TEST_KEY_ID!) : null;
  }
  async onModuleInit() {
    if (!this.checkout) return;
    await this.checkout.assertDisposableDatabase();
    this.recoveryTimer = setInterval(() => void this.reconcilePendingOrders(), 5_000);
    this.recoveryTimer.unref();
    void this.reconcilePendingOrders();
  }
  onModuleDestroy() {
    if (this.recoveryTimer) clearInterval(this.recoveryTimer);
  }
  private async reconcilePendingOrders() {
    if (!this.checkout || this.recoveryRunning) return;
    this.recoveryRunning = true;
    try {
      try {
        const events = await this.checkout.processPendingWebhooks();
        if (events.unresolved) this.logger.warn({
          message: 'Payment webhook processing deferred',
          inspected: events.inspected, unresolved: events.unresolved });
      } catch {
        this.logger.error({ message: 'Payment webhook worker failed' });
      }
      try {
        const result = await this.checkout.reconcileStaleOrders();
        if ((result.unresolved || result.backlog || result.unallocated) &&
          Date.now()-this.lastAlertAt>60_000) {
          this.lastAlertAt=Date.now();
          this.logger.warn({ message: 'Payment reconciliation requires attention',
            inspected: result.inspected, unresolved: result.unresolved,
            backlog: result.backlog, unallocated: result.unallocated });
        }
      } catch {
        this.logger.error({ message: 'Payment order worker failed' });
      }
    } finally { this.recoveryRunning = false; }
  }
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
  createIntent(userId: string, body: CreatePaymentIntentDto) {
    if (!this.checkout) throw new ApiException('PAYMENT_PROVIDER_UNAVAILABLE',
      'Verified payment provider is not configured', 503);
    if (body.purpose === 'WALLET_TOPUP') {
      if (!body.amount || body.invoiceId) throw new ApiException('INVALID_PAYMENT_INTENT',
        'Top-up requires an amount and no invoice', 422);
      return this.checkout.createWalletTopup(userId, { ...body, amount: body.amount });
    }
    if (!body.invoiceId) throw new ApiException('INVALID_PAYMENT_INTENT',
      'Invoice reference is required', 422);
    return this.checkout.createInvoiceCheckout(userId, { ...body, invoiceId: body.invoiceId });
  }
  confirm(userId: string, body: ConfirmPaymentDto) {
    if (!this.checkout) throw new ApiException('PAYMENT_PROVIDER_UNAVAILABLE',
      'Verified payment provider is not configured', 503);
    return this.checkout.confirmPayment(userId, body);
  }
  webhook(rawBody: Buffer | undefined, signature: string | undefined,
    eventId: string | undefined) {
    if (!this.checkout) throw new ApiException('PAYMENT_PROVIDER_UNAVAILABLE',
      'Verified payment provider is not configured', 503);
    if (!rawBody || !signature || !eventId) throw new ApiException(
      'PAYMENT_WEBHOOK_INVALID', 'Payment webhook rejected', 403);
    return this.checkout.acceptWebhook(rawBody, signature, eventId);
  }
  settleInvoiceFromWallet(userId: string, invoiceId: string,
    body: WalletInvoiceSettlementDto) {
    if (!this.checkout) throw new ApiException('PAYMENT_PROVIDER_UNAVAILABLE',
      'Wallet settlement is not enabled', 503);
    return this.checkout.settleInvoiceFromWallet(userId, invoiceId, body);
  }
}
