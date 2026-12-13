import { randomUUID } from 'node:crypto';
import { ApiException } from '../../common/api-exception.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { fromInrPaise, inrPaise } from './payment-money.js';
import type { PaymentProvider, ProviderPayment } from './payment-provider.js';

/** This workflow is constructed only by the non-production test-mode gate. */
export class PaymentCheckoutService {
  constructor(private readonly prisma: PrismaService,
    private readonly provider: PaymentProvider,
    private readonly publicKeyId: string) {}

  async createWalletTopup(userId: string, input: { amount: string; currency: string;
    idempotencyKey: string }) {
    if (this.provider.key !== 'RAZORPAY' || !this.publicKeyId.startsWith('rzp_test_') ||
      input.currency !== 'INR') throw new ApiException(
      'PAYMENT_METHOD_UNAVAILABLE', 'Payment method unavailable', 422);
    const value = new Prisma.Decimal(input.amount);
    if (!value.isFinite() || value.decimalPlaces() > 2 || value.lt(1) || value.gt(10_000))
      throw new ApiException('INVALID_TOPUP_AMOUNT', 'Use INR 1.00 to 10,000.00', 422);
    const amountMinor = inrPaise(value);
    const state = await this.prisma.withPlatformTransaction(async tx => {
      const user = await tx.user.findUnique({ where: { id: userId }, select: { status: true } });
      if (user?.status !== 'ACTIVE') throw new ApiException('USER_INACTIVE', 'User inactive', 403);
      const existing = await tx.paymentIntent.findUnique({ where: { user_id_idempotency_key: {
        user_id: userId, idempotency_key: input.idempotencyKey } },
        include: { provider_orders: { where: { provider: this.provider.key },
          orderBy: { attempt_number: 'desc' }, take: 1 } } });
      if (existing) {
        if (existing.purpose !== 'WALLET_TOPUP' || existing.currency !== 'INR' ||
          !existing.amount.equals(value)) throw new ApiException(
          'IDEMPOTENCY_CONFLICT', 'Idempotency key belongs to another payment', 409);
        const order = existing.provider_orders[0];
        if (!order || !order.provider_order_id || !['CREATED', 'PAID'].includes(order.status))
          throw new ApiException('PAYMENT_ORDER_RECONCILIATION_REQUIRED',
            'Payment order outcome is being reconciled', 409);
        return { id: existing.id, orderId: order.provider_order_id,
          amountMinor: Number(order.amount_minor), existing: true as const };
      }
      const wallet = await tx.wallet.upsert({ where: { user_id_currency: {
        user_id: userId, currency: 'INR' } }, create: { user_id: userId,
        currency: 'INR', status: 'ACTIVE' }, update: {}, select: { id: true, status: true } });
      if (wallet.status !== 'ACTIVE') throw new ApiException(
        'WALLET_UNAVAILABLE', 'Wallet unavailable', 409);
      const intent = await tx.paymentIntent.create({ data: { user_id: userId,
        purpose: 'WALLET_TOPUP', wallet_id: wallet.id, amount: value,
        currency: 'INR', status: 'PENDING', idempotency_key: input.idempotencyKey } });
      const orderRecordId = randomUUID();
      const receipt = `st${orderRecordId.replaceAll('-', '')}`;
      await tx.providerOrder.create({ data: { id: orderRecordId,
        payment_intent_id: intent.id, user_id: userId, provider: this.provider.key,
        attempt_number: 1, receipt, amount_minor: BigInt(amountMinor),
        currency: 'INR', status: 'CREATING' } });
      return { id: intent.id, orderRecordId, receipt, amountMinor, existing: false as const };
    });
    if (state.existing) return { intentId: state.id, provider: this.provider.key,
      keyId: this.publicKeyId, orderId: state.orderId, amountMinor: state.amountMinor,
      currency: 'INR', status: 'CREATED' };
    let order;
    try {
      order = await this.provider.createOrder({ amountMinor: state.amountMinor,
        currency: 'INR', receipt: state.receipt });
    } catch {
      // The provider may have created an order before a network timeout. Do not retry blindly.
      throw new ApiException('PAYMENT_ORDER_RECONCILIATION_REQUIRED',
        'Payment order outcome is being reconciled', 503);
    }
    await this.prisma.withPlatformTransaction(async tx => {
      const current = await tx.providerOrder.findUnique({ where: { id: state.orderRecordId } });
      if (!current || current.status !== 'CREATING') throw new ApiException(
        'PAYMENT_ORDER_RECONCILIATION_REQUIRED', 'Payment order outcome is being reconciled', 409);
      await tx.providerOrder.update({ where: { id: current.id }, data: {
        provider_order_id: order.id, status: 'CREATED' } });
    });
    return { intentId: state.id, provider: this.provider.key,
      keyId: this.publicKeyId, orderId: order.id, amountMinor: state.amountMinor,
      currency: 'INR', status: 'CREATED' };
  }

  async confirmWalletTopup(userId: string, input: { intentId: string;
    paymentId: string; signature: string }) {
    const order = await this.prisma.withPlatformTransaction(async tx => {
      const intent = await tx.paymentIntent.findFirst({ where: { id: input.intentId,
        user_id: userId, purpose: 'WALLET_TOPUP' },
        include: { provider_orders: { where: { provider: this.provider.key,
          status: { in: ['CREATED', 'PAID'] } }, take: 1 } } });
      const stored = intent?.provider_orders[0];
      if (!intent || !stored?.provider_order_id) throw new ApiException(
        'PAYMENT_ORDER_NOT_FOUND', 'Payment order not found', 404);
      return { id: stored.provider_order_id, amountMinor: Number(stored.amount_minor),
        currency: stored.currency };
    });
    if (!this.provider.verifyCheckout({ orderId: order.id, paymentId: input.paymentId,
      signature: input.signature })) throw new ApiException(
      'PAYMENT_SIGNATURE_INVALID', 'Payment signature invalid', 403);
    const payment = await this.provider.fetchPayment(input.paymentId);
    if (payment.orderId !== order.id || payment.amountMinor !== order.amountMinor ||
      payment.currency !== order.currency) throw new ApiException(
        'PAYMENT_PROVIDER_MISMATCH', 'Payment provider record mismatch', 409);
    if (payment.status === 'failed') return this.recordFailedPayment(userId,
      input.intentId, order, payment);
    if (payment.status !== 'captured') return { status: payment.status === 'authorized'
      ? 'AUTHORIZED' : 'PENDING', credited: false };
    return this.recordCapturedPayment(userId, input.intentId, order, payment);
  }

  async acceptWebhook(rawBody: Buffer, signature: string, eventId: string) {
    if (rawBody.length > 1_000_000 || !/^[A-Za-z0-9_-]{1,255}$/.test(eventId) ||
      !this.provider.verifyWebhook(rawBody, signature)) throw new ApiException(
      'PAYMENT_WEBHOOK_INVALID', 'Payment webhook rejected', 403);
    let parsed: unknown;
    try { parsed = JSON.parse(rawBody.toString('utf8')); }
    catch { throw new ApiException('PAYMENT_WEBHOOK_INVALID', 'Payment webhook rejected', 400); }
    const event = parsed as { event?: unknown; payload?: { payment?: { entity?: { id?: unknown } } } };
    if (!event || !['payment.captured', 'payment.failed'].includes(String(event.event)))
      return { status: 'IGNORED', credited: false };
    if (
      typeof event.payload?.payment?.entity?.id !== 'string' ||
      !/^pay_[A-Za-z0-9]+$/.test(event.payload.payment.entity.id))
      throw new ApiException('PAYMENT_WEBHOOK_INVALID', 'Payment webhook rejected', 400);
    const paymentId = event.payload.payment.entity.id;
    await this.prisma.withPlatformTransaction(async tx => {
      await tx.paymentWebhookEvent.upsert({ where: {
        provider_provider_event_id: { provider: this.provider.key,
          provider_event_id: eventId } }, create: { provider: this.provider.key,
          provider_event_id: eventId, event_type: String(event.event),
          payload: { paymentId }, signature_verified: true,
          processing_status: 'RECEIVED', received_at: new Date() }, update: {} });
    });
    const payment = await this.provider.fetchPayment(paymentId);
    if (payment.status !== 'captured' && payment.status !== 'failed')
      return { status: 'PENDING', credited: false };
    const state = await this.prisma.withPlatformTransaction(async tx => {
      const order = await tx.providerOrder.findFirst({ where: {
        provider: this.provider.key, provider_order_id: payment.orderId },
        include: { payment_intent: true } });
      if (!order || order.payment_intent.purpose !== 'WALLET_TOPUP') throw new ApiException(
        'PAYMENT_ORDER_NOT_FOUND', 'Payment order not found', 404);
      return { userId: order.user_id, intentId: order.payment_intent_id,
        order: { id: payment.orderId, amountMinor: Number(order.amount_minor),
          currency: order.currency } };
    });
    if (payment.amountMinor !== state.order.amountMinor ||
      payment.currency !== state.order.currency) throw new ApiException(
      'PAYMENT_PROVIDER_MISMATCH', 'Payment provider record mismatch', 409);
    const result = payment.status === 'captured'
      ? await this.recordCapturedPayment(state.userId, state.intentId,
        state.order, payment)
      : await this.recordFailedPayment(state.userId, state.intentId,
        state.order, payment);
    await this.prisma.withPlatformTransaction(async tx => {
      await tx.paymentWebhookEvent.update({ where: { provider_provider_event_id: {
        provider: this.provider.key, provider_event_id: eventId } },
        data: { processing_status: 'PROCESSED', processed_at: new Date() } });
    });
    return result;
  }

  private recordCapturedPayment(userId: string, intentId: string,
    order: { id: string; amountMinor: number; currency: string }, payment: ProviderPayment) {
    return this.prisma.withPlatformTransaction(async tx => {
      await tx.$queryRaw`SELECT id FROM payment_intents WHERE id=${intentId}::uuid FOR UPDATE`;
      const intent = await tx.paymentIntent.findFirst({ where: { id: intentId,
        user_id: userId, purpose: 'WALLET_TOPUP', currency: 'INR' },
        include: { provider_orders: { where: { provider_order_id: order.id } } } });
      if (!intent || !intent.wallet_id || intent.provider_orders.length !== 1 ||
        !intent.amount.equals(fromInrPaise(order.amountMinor))) throw new ApiException(
        'PAYMENT_PROVIDER_MISMATCH', 'Payment provider record mismatch', 409);
      const existing = await tx.payment.findFirst({ where: { provider: this.provider.key,
        provider_payment_id: payment.id } });
      if (existing) {
        if (existing.payment_intent_id !== intent.id ||
          !['FAILED', 'CAPTURED'].includes(existing.status))
          throw new ApiException('PAYMENT_PROVIDER_MISMATCH',
            'Payment provider record mismatch', 409);
        if (existing.status === 'CAPTURED') return { status: 'CAPTURED', credited: true };
      }
      if (intent.status === 'CAPTURED') throw new ApiException('PAYMENT_ALREADY_CAPTURED',
        'Payment intent already captured', 409);
      const captured = existing ? await tx.payment.update({ where: { id: existing.id },
        data: { status: 'CAPTURED', amount_authorized: intent.amount,
          amount_captured: intent.amount, failure_code: null, failure_message: null,
          authorized_at: new Date(), captured_at: new Date() } })
        : await tx.payment.create({ data: { payment_intent_id: intent.id,
          user_id: userId, provider: this.provider.key, provider_payment_id: payment.id,
          provider_order_id: order.id, currency: 'INR', status: 'CAPTURED',
          amount_authorized: intent.amount, amount_captured: intent.amount,
          authorized_at: new Date(), captured_at: new Date() } });
      const movement = await tx.walletTransaction.create({ data: {
        wallet_id: intent.wallet_id, user_id: userId, currency: 'INR',
        transaction_type: 'TOPUP', direction: 'CREDIT', amount: intent.amount,
        topup_payment_id: captured.id, idempotency_key: `topup:${captured.id}`,
        status: 'POSTED' } });
      const group = randomUUID();
      await tx.financialLedgerEntry.createMany({ data: [
        { transaction_group_id: group, account_code: 'PAYMENT_CLEARING',
          user_id: userId, payment_id: captured.id, debit_amount: intent.amount,
          credit_amount: 0, currency: 'INR', posted_at: new Date() },
        { transaction_group_id: group, account_code: 'CUSTOMER_WALLET_LIABILITY',
          user_id: userId, wallet_transaction_id: movement.id, debit_amount: 0,
          credit_amount: intent.amount, currency: 'INR', posted_at: new Date() },
      ] });
      await tx.paymentIntent.update({ where: { id: intent.id }, data: { status: 'CAPTURED' } });
      await tx.providerOrder.update({ where: { id: intent.provider_orders[0]!.id },
        data: { status: 'PAID' } });
      return { status: 'CAPTURED', credited: true };
    });
  }

  private recordFailedPayment(userId: string, intentId: string,
    order: { id: string; amountMinor: number; currency: string }, payment: ProviderPayment) {
    return this.prisma.withPlatformTransaction(async tx => {
      await tx.$queryRaw`SELECT id FROM payment_intents WHERE id=${intentId}::uuid FOR UPDATE`;
      const intent = await tx.paymentIntent.findFirst({ where: { id: intentId,
        user_id: userId, purpose: 'WALLET_TOPUP', currency: 'INR' },
        include: { provider_orders: { where: { provider_order_id: order.id } } } });
      if (!intent || intent.provider_orders.length !== 1 ||
        !intent.amount.equals(fromInrPaise(order.amountMinor)) ||
        payment.orderId !== order.id || payment.amountMinor !== order.amountMinor ||
        payment.currency !== order.currency) throw new ApiException(
        'PAYMENT_PROVIDER_MISMATCH', 'Payment provider record mismatch', 409);
      const existing = await tx.payment.findFirst({ where: { provider: this.provider.key,
        provider_payment_id: payment.id } });
      if (existing && existing.payment_intent_id !== intent.id) throw new ApiException(
        'PAYMENT_PROVIDER_MISMATCH', 'Payment provider record mismatch', 409);
      if (intent.status === 'CAPTURED' || existing?.status === 'CAPTURED')
        return { status: 'CAPTURED', credited: true };
      if (!existing) await tx.payment.create({ data: { payment_intent_id: intent.id,
        user_id: userId, provider: this.provider.key, provider_payment_id: payment.id,
        provider_order_id: order.id, currency: 'INR', status: 'FAILED',
        amount_captured: 0, failure_code: 'PROVIDER_FAILED' } });
      await tx.paymentIntent.update({ where: { id: intent.id },
        data: { status: 'FAILED' } });
      return { status: 'FAILED', credited: false };
    });
  }

  async settleInvoiceFromWallet(userId: string, invoiceId: string,
    input: { amount?: string; idempotencyKey: string }) {
    return this.prisma.withPlatformTransaction(async tx => {
      const preview = await tx.invoice.findFirst({ where: { id: invoiceId,
        user_id: userId }, select: { currency: true } });
      if (!preview) throw new ApiException('INVOICE_NOT_FOUND', 'Invoice not found', 404);
      const wallet = await tx.wallet.findUnique({ where: { user_id_currency: {
        user_id: userId, currency: preview.currency } } });
      // Wallet posting triggers lock wallet before invoice settlement guards lock
      // the invoice. Match that order to avoid a cross-workflow deadlock.
      if (wallet) await tx.$queryRaw`SELECT id FROM wallets WHERE id=${wallet.id}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM invoices WHERE id=${invoiceId}::uuid FOR UPDATE`;
      const invoice = await tx.invoice.findFirst({ where: { id: invoiceId, user_id: userId },
        include: { invoice_settlements: { select: { amount_applied: true,
          idempotency_key: true, wallet_transaction_id: true } },
        credit_notes: { select: { amount: true } } } });
      if (!invoice) throw new ApiException('INVOICE_NOT_FOUND', 'Invoice not found', 404);
      if (invoice.currency !== preview.currency) throw new ApiException(
        'INVOICE_CHANGED', 'Invoice changed during settlement', 409);
      const existing = invoice.invoice_settlements.find(s =>
        s.idempotency_key === input.idempotencyKey);
      if (existing) {
        if (!existing.wallet_transaction_id || (input.amount &&
          !existing.amount_applied.equals(new Prisma.Decimal(input.amount))))
          throw new ApiException('IDEMPOTENCY_CONFLICT',
            'Idempotency key belongs to another settlement', 409);
        return { invoiceId, amountApplied: existing.amount_applied.toFixed(6),
          status: invoice.status, idempotent: true };
      }
      if (!['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status)) throw new ApiException(
        'INVOICE_NOT_PAYABLE', 'Invoice is not payable', 409);
      let due = new Prisma.Decimal(invoice.grand_total);
      for (const s of invoice.invoice_settlements) due = due.minus(s.amount_applied);
      for (const note of invoice.credit_notes) due = due.minus(note.amount);
      const amount = input.amount ? new Prisma.Decimal(input.amount) : due;
      if (!amount.isFinite() || amount.decimalPlaces() > 6 || amount.lte(0) || amount.gt(due))
        throw new ApiException('INVALID_SETTLEMENT_AMOUNT',
          'Settlement must be positive and no greater than amount due', 422);
      if (!wallet || wallet.status !== 'ACTIVE') throw new ApiException(
        'WALLET_UNAVAILABLE', 'Wallet unavailable', 409);
      const lockedWallet = await tx.wallet.findUniqueOrThrow({ where: { id: wallet.id },
        select: { balance_cached: true, status: true } });
      if (lockedWallet.status !== 'ACTIVE') throw new ApiException(
        'WALLET_UNAVAILABLE', 'Wallet unavailable', 409);
      const activeHolds = await tx.walletHold.aggregate({ where: { wallet_id: wallet.id,
        status: 'ACTIVE' }, _sum: { amount: true } });
      const available = lockedWallet.balance_cached.minus(activeHolds._sum.amount ?? 0);
      if (amount.gt(available)) throw new ApiException('WALLET_INSUFFICIENT_BALANCE',
        'Insufficient available wallet balance', 409);
      const movement = await tx.walletTransaction.create({ data: {
        wallet_id: wallet.id, user_id: userId, currency: invoice.currency,
        transaction_type: invoice.charging_session_id ? 'CHARGING' : 'RESERVATION',
        direction: 'DEBIT', amount,
        charging_session_id: invoice.charging_session_id,
        reservation_id: invoice.reservation_id,
        idempotency_key: `invoice:${invoiceId}:${input.idempotencyKey}`,
        status: 'POSTED' } });
      await tx.invoiceSettlement.create({ data: { invoice_id: invoice.id,
        user_id: userId, wallet_transaction_id: movement.id,
        amount_applied: amount, currency: invoice.currency,
        applied_at: new Date(), idempotency_key: input.idempotencyKey } });
      const group = randomUUID();
      await tx.financialLedgerEntry.createMany({ data: [
        { transaction_group_id: group, account_code: 'CUSTOMER_WALLET_LIABILITY',
          user_id: userId, organization_id: invoice.organization_id,
          wallet_transaction_id: movement.id, debit_amount: amount,
          credit_amount: 0, currency: invoice.currency, posted_at: new Date() },
        { transaction_group_id: group, account_code: 'INVOICE_RECEIVABLE',
          user_id: userId, organization_id: invoice.organization_id,
          wallet_transaction_id: movement.id, debit_amount: 0,
          credit_amount: amount, currency: invoice.currency, posted_at: new Date() },
      ] });
      const status = amount.equals(due) ? 'PAID' : 'PARTIALLY_PAID';
      await tx.invoice.update({ where: { id: invoice.id }, data: { status } });
      return { invoiceId, amountApplied: amount.toFixed(6), status, idempotent: false };
    });
  }
}
