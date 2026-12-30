import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { ApiException } from '../../common/api-exception.js';
import { PrismaService } from '../../database/prisma.service.js';
import { ProviderOrderError, ProviderTemporaryError, type PaymentProvider, type ProviderOrder,
  type ProviderPayment } from './payment-provider.js';
import { configuredPaymentProvider } from './payment-provider.factory.js';
import { postOrganizationSettlement } from '../organization-finance/organization-ledger.js';

type Initiate = { purpose: 'WALLET_TOPUP' | 'INVOICE'; amount?: string; currency?: string;
  invoiceId?: string; idempotencyKey: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function due(invoice: { grand_total: Prisma.Decimal;
  invoice_settlements: Array<{ amount_applied: Prisma.Decimal }>;
  credit_notes: Array<{ amount: Prisma.Decimal }> }) {
  return invoice.invoice_settlements.reduce((remaining, row) => remaining.minus(row.amount_applied),
    invoice.credit_notes.reduce((remaining, row) => remaining.minus(row.amount), invoice.grand_total));
}
@Injectable()
export class PaymentCheckoutService implements OnModuleInit, OnModuleDestroy {
  private readonly active = configuredPaymentProvider();
  private readonly logger = new Logger(PaymentCheckoutService.name);
  private timer?: ReturnType<typeof setInterval>;
  private draining = false;
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}
  onModuleInit() {
    if (!this.active) return;
    this.timer = setInterval(() => void this.processPendingEvents(), 5_000);
    this.timer.unref();
    void this.processPendingEvents();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  providers() { return this.active ? [{ provider: this.active.key, enabled: true,
    checkoutKey: this.active.checkoutKey, mode: this.active.mode }] : []; }
  private selected(): PaymentProvider {
    if (!this.active) throw new ApiException('PAYMENT_PROVIDER_UNAVAILABLE', 'Payment provider unavailable', 503);
    return this.active;
  }
  private async providerRead<T>(request: () => Promise<T>): Promise<T> {
    try { return await request(); }
    catch (error) {
      if (error instanceof ProviderTemporaryError)
        throw new ApiException('PAYMENT_PROVIDER_UNAVAILABLE', 'Payment provider temporarily unavailable', 503);
      throw error;
    }
  }
  private checkout(intentId: string, paymentId: string, orderId: string, amount: Prisma.Decimal,
    currency: string,
    status = 'PENDING') {
    const selected = this.selected();
    return { paymentIntentId: intentId, paymentId, provider: selected.key,
      checkout: { key: selected.checkoutKey,
        order_id: orderId, amount: selected.toMinor(amount), currency }, status };
  }
  async initiate(userId: string, input: Initiate) {
    const selected = this.selected();
    if (input.purpose === 'INVOICE' && (!input.invoiceId || !uuid.test(input.invoiceId)))
      throw new ApiException('INVOICE_NOT_FOUND', 'Invoice not found', 404);
    if (input.purpose === 'INVOICE' && (input.amount || input.currency))
      throw new ApiException('PAYMENT_REQUEST_INVALID', 'Invoice amount and currency come from the invoice', 400);
    if (input.purpose === 'WALLET_TOPUP') {
      if (!input.currency || input.currency !== selected.currency ||
        !selected.supportsCurrency(input.currency) || !input.amount ||
        !/^(?!0(?:\.0{1,6})?$)(?:0|[1-9]\d{0,13})(?:\.\d{1,6})?$/.test(input.amount))
        throw new ApiException('PAYMENT_AMOUNT_INVALID', 'Valid top-up amount and currency required', 400);
      try { selected.toMinor(new Prisma.Decimal(input.amount)); }
      catch { throw new ApiException('PAYMENT_AMOUNT_INVALID', 'Valid top-up amount required', 400); }
    }
    const context = await this.prisma.withPaymentTransaction(async tx => {
      const user = await tx.user.findFirst({ where: { id: userId, status: 'ACTIVE' }, select: { id: true } });
      if (!user) throw new ApiException('USER_NOT_FOUND', 'User not found', 404);
      await tx.$queryRaw`SELECT id FROM users WHERE id=${userId}::uuid FOR NO KEY UPDATE`;
      let existing = await tx.paymentIntent.findUnique({
        where: { user_id_idempotency_key: { user_id: userId, idempotency_key: input.idempotencyKey } },
        include: { payments: true } });
      if (input.purpose === 'INVOICE') {
        const owned = await tx.invoice.findFirst({ where: { id: input.invoiceId, user_id: userId },
          select: { id: true } });
        if (!owned) throw new ApiException(existing ? 'IDEMPOTENCY_CONFLICT' : 'INVOICE_NOT_FOUND',
          existing ? 'Idempotency key reused' : 'Invoice not found', existing ? 409 : 404);
        await tx.$queryRaw`SELECT id FROM invoices WHERE id=${owned.id}::uuid FOR UPDATE`;
        if (existing) existing = await tx.paymentIntent.findUniqueOrThrow({ where: { id: existing.id },
          include: { payments: true } });
      }
      if (existing) {
        if ((input.purpose === 'WALLET_TOPUP' && (existing.purpose !== 'WALLET_TOPUP' ||
          existing.amount.toString() !== new Prisma.Decimal(input.amount ?? 0).toString() ||
          input.currency !== existing.currency || Boolean(input.invoiceId))) ||
          (input.purpose === 'INVOICE' && existing.purpose === 'WALLET_TOPUP'))
          throw new ApiException('IDEMPOTENCY_CONFLICT', 'Idempotency key reused', 409);
        if (input.purpose === 'INVOICE') {
          const invoice = await tx.invoice.findFirst({ where: { id: input.invoiceId, user_id: userId },
            include: { invoice_settlements: true, credit_notes: true } });
          if (!invoice || invoice.organization_id !== existing.organization_id ||
            invoice.charging_session_id !== existing.charging_session_id ||
            invoice.reservation_id !== existing.reservation_id)
            throw new ApiException('IDEMPOTENCY_CONFLICT', 'Idempotency key reused', 409);
          const alreadySettled = existing.status === 'CAPTURED' &&
            invoice.invoice_settlements.some(settlement => existing.payments.some(payment =>
              payment.id === settlement.payment_id && payment.status === 'CAPTURED'));
          if (existing.status === 'RECONCILIATION_REQUIRED')
            throw new ApiException('PAYMENT_RECONCILIATION_REQUIRED', 'Payment reconciliation required', 409);
          if (!alreadySettled && (!['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) ||
            invoice.currency !== existing.currency || invoice.currency !== selected.currency ||
            !selected.supportsCurrency(invoice.currency) ||
            !due(invoice).equals(existing.amount)))
            throw new ApiException('INVOICE_NOT_PAYABLE', 'Invoice amount or status changed', 409);
        }
        const marker = existing.payments.find(p => !p.provider_payment_id);
        if (!marker) throw new ApiException('PAYMENT_RECONCILIATION_REQUIRED', 'Payment reconciliation required', 409);
        if (marker.provider !== selected.key)
          throw new ApiException('PAYMENT_MODE_MISMATCH', 'Payment belongs to another credential mode', 409);
        if (marker.status === 'FAILED')
          throw new ApiException('PAYMENT_ORDER_REJECTED', 'Payment order rejected; start a new payment', 409);
        return { intent: existing, marker };
      }
      let amount: Prisma.Decimal;
      let currency = selected.currency;
      let walletId: string | null = null;
      let organizationId: string | null = null;
      let chargingSessionId: string | null = null;
      let reservationId: string | null = null;
      if (input.purpose === 'WALLET_TOPUP') {
        if (input.invoiceId) throw new ApiException('PAYMENT_REQUEST_INVALID', 'Top-up cannot reference an invoice', 400);
        amount = new Prisma.Decimal(input.amount!);
        const wallet = await tx.wallet.upsert({ where: { user_id_currency: { user_id: userId, currency } },
          create: { user_id: userId, currency, status: 'ACTIVE' }, update: {} });
        if (wallet.status !== 'ACTIVE') throw new ApiException('WALLET_UNAVAILABLE', 'Wallet unavailable', 409);
        walletId = wallet.id;
      } else {
        if (input.amount || input.currency)
          throw new ApiException('PAYMENT_REQUEST_INVALID', 'Invoice amount and currency come from the invoice', 400);
        const invoice = await tx.invoice.findFirst({ where: { id: input.invoiceId, user_id: userId },
          include: { invoice_settlements: true, credit_notes: true } });
        if (!invoice) throw new ApiException('INVOICE_NOT_FOUND', 'Invoice not found', 404);
        if (!['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) ||
          invoice.currency !== selected.currency || !selected.supportsCurrency(invoice.currency))
          throw new ApiException('INVOICE_NOT_PAYABLE', 'Invoice cannot be paid', 409);
        amount = due(invoice);
        if (amount.lte(0)) throw new ApiException('INVOICE_PAID', 'Invoice is already paid', 409);
        const pending = await tx.paymentIntent.findFirst({ where: { user_id: userId,
          organization_id: invoice.organization_id,
          charging_session_id: invoice.charging_session_id,
          reservation_id: invoice.reservation_id,
          status: { in: ['PENDING', 'AUTHORIZED', 'RECONCILIATION_REQUIRED'] } },
          include: { payments: true }, orderBy: { created_at: 'desc' } });
        if (pending) {
          const marker = pending.payments.find(p => !p.provider_payment_id);
          if (pending.status !== 'RECONCILIATION_REQUIRED' && marker &&
            marker.provider === selected.key && pending.currency === invoice.currency &&
            pending.amount.equals(amount))
            return { intent: pending, marker };
          throw new ApiException('INVOICE_PAYMENT_PENDING', 'Invoice payment requires reconciliation', 409);
        }
        organizationId = invoice.organization_id;
        chargingSessionId = invoice.charging_session_id;
        reservationId = invoice.reservation_id;
        currency = invoice.currency;
      }
      selected.toMinor(amount);
      const intent = await tx.paymentIntent.create({ data: { user_id: userId,
        organization_id: organizationId, charging_session_id: chargingSessionId,
        reservation_id: reservationId, wallet_id: walletId,
        purpose: input.purpose === 'WALLET_TOPUP' ? 'WALLET_TOPUP' :
          chargingSessionId ? 'CHARGING' : 'RESERVATION',
        amount, currency, status: 'PENDING', idempotency_key: input.idempotencyKey } });
      const marker = await tx.payment.create({ data: { payment_intent_id: intent.id,
        user_id: userId, provider: selected.key, currency, status: 'PENDING' } });
      return { intent, marker };
    });
    if (context.marker.provider_order_id)
      return this.checkout(context.intent.id, context.marker.id, context.marker.provider_order_id,
        context.intent.amount, context.intent.currency, context.intent.status);
    const claimed = await this.prisma.withPaymentTransaction(tx => tx.payment.updateMany({
      where: { id: context.marker.id, status: 'PENDING', provider_order_id: null },
      data: { status: 'REQUIRES_ACTION' } }));
    let order: ProviderOrder | undefined;
    let definitiveFailure = false;
    let searchedEmpty = false;
    if (claimed.count === 1) {
      try {
        order = await selected.createOrder({ amountMinor: selected.toMinor(context.intent.amount),
          currency: context.intent.currency, receipt: context.intent.id });
      } catch (error) { definitiveFailure = error instanceof ProviderOrderError && error.definitive; }
    }
    if (!order) {
      try {
        const matches = await selected.findOrdersByReceipt(context.intent.id);
        if (matches.length === 1) order = matches[0];
        searchedEmpty = matches.length === 0;
      } catch { /* Preserve the unresolved order marker for a later status request. */ }
    }
    // No checkout response can be returned until its order ID is stored. An older
    // unresolved marker with a successful empty lookup can therefore be retired
    // without creating a second order for this intent.
    if (!order && searchedEmpty && (definitiveFailure ||
      (context.marker.status === 'REQUIRES_ACTION' &&
        Date.now() - context.marker.updated_at.getTime() > 120_000))) {
      await this.prisma.withPaymentTransaction(async tx => {
        await tx.$queryRaw`SELECT id FROM payment_intents WHERE id=${context.intent.id}::uuid FOR UPDATE`;
        const marker = await tx.payment.updateMany({ where: { id: context.marker.id,
          status: 'REQUIRES_ACTION', provider_order_id: null,
          ...(!definitiveFailure ? { updated_at: { lt: new Date(Date.now() - 120_000) } } : {}) },
        data: { status: 'FAILED' } });
        const intent = marker.count === 1 ? await tx.paymentIntent.updateMany({
          where: { id: context.intent.id, status: 'PENDING' }, data: { status: 'FAILED' } }) : null;
        if (marker.count !== 1 || intent?.count !== 1)
          throw new ApiException('PAYMENT_ORDER_UNRESOLVED', 'Order state changed during recovery', 503);
      });
      this.logger.warn({ paymentId: context.marker.id, code: 'PAYMENT_ORDER_REJECTED', status: 'FAILED' });
      throw new ApiException('PAYMENT_ORDER_REJECTED', 'Payment order rejected; start a new payment', 409);
    }
    if (!order || order.receipt !== context.intent.id ||
      order.amountMinor !== selected.toMinor(context.intent.amount) || order.currency !== context.intent.currency) {
      this.logger.warn({ paymentId: context.marker.id, code: 'PAYMENT_ORDER_UNRESOLVED',
        status: 'REQUIRES_ACTION' });
      throw new ApiException('PAYMENT_ORDER_UNRESOLVED', 'Order creation is being reconciled; retry with the same idempotency key', 503);
    }
    await this.prisma.withPaymentTransaction(async tx => {
      if (context.intent.purpose !== 'WALLET_TOPUP') {
        const invoice = await tx.invoice.findFirst({ where: { user_id: context.intent.user_id,
          organization_id: context.intent.organization_id!,
          charging_session_id: context.intent.charging_session_id,
          reservation_id: context.intent.reservation_id }, select: { id: true } });
        if (!invoice) throw new ApiException('INVOICE_NOT_PAYABLE', 'Invoice cannot be paid', 409);
        await tx.$queryRaw`SELECT id FROM invoices WHERE id=${invoice.id}::uuid FOR UPDATE`;
        const payable = await tx.invoice.findUniqueOrThrow({ where: { id: invoice.id },
          include: { invoice_settlements: true, credit_notes: true } });
        if (!['ISSUED', 'PARTIALLY_PAID'].includes(payable.status) ||
          payable.currency !== context.intent.currency ||
          !due(payable).equals(context.intent.amount))
          throw new ApiException('INVOICE_NOT_PAYABLE', 'Invoice amount changed', 409);
      }
      await tx.$queryRaw`SELECT id FROM payment_intents WHERE id=${context.intent.id}::uuid FOR UPDATE`;
      const intent = await tx.paymentIntent.findUniqueOrThrow({ where: { id: context.intent.id } });
      const marker = await tx.payment.findUniqueOrThrow({ where: { id: context.marker.id } });
      if (intent.status !== 'PENDING' || marker.status === 'FAILED')
        throw new ApiException('PAYMENT_ORDER_REJECTED', 'Payment order is no longer payable', 409);
      if (marker.provider_order_id === order!.id) return;
      if (marker.provider_order_id || marker.status !== 'REQUIRES_ACTION')
        throw new ApiException('PAYMENT_ORDER_UNRESOLVED', 'Order requires reconciliation', 503);
      const saved = await tx.payment.updateMany({ where: { id: marker.id,
        status: 'REQUIRES_ACTION', provider_order_id: null }, data: { provider_order_id: order!.id } });
      if (saved.count !== 1)
        throw new ApiException('PAYMENT_ORDER_UNRESOLVED', 'Order requires reconciliation', 503);
    });
    return this.checkout(context.intent.id, context.marker.id, order.id,
      context.intent.amount, context.intent.currency);
  }
  async confirm(userId: string, input: { paymentId: string; orderId?: string; providerPaymentId?: string; signature?: string }) {
    if (!input.orderId && !input.providerPaymentId && !input.signature)
      return this.reconcile(userId, input.paymentId);
    if (!input.orderId || !input.providerPaymentId || !input.signature)
      throw new ApiException('PAYMENT_REQUEST_INVALID', 'Complete checkout result required', 400);
    const selected = this.selected();
    const marker = await this.prisma.withRlsContext({ userId }, tx => tx.payment.findFirst({
      where: { id: input.paymentId, user_id: userId, provider: selected.key,
        provider_payment_id: null }, include: { payment_intent: true } }));
    if (!marker || marker.provider_order_id !== input.orderId)
      throw new ApiException('PAYMENT_NOT_FOUND', 'Payment not found', 404);
    if (!selected.verifyCheckout(marker.provider_order_id, input.providerPaymentId, input.signature))
      throw new ApiException('PAYMENT_SIGNATURE_INVALID', 'Invalid payment signature', 400);
    const verified = await this.providerRead(() => selected.fetchPayment(input.providerPaymentId!));
    return this.applyPayment(verified);
  }
  async reconcile(userId: string, paymentId: string) {
    const selected = this.selected();
    const marker = await this.prisma.withRlsContext({ userId }, tx => tx.payment.findFirst({
      where: { id: paymentId, user_id: userId, provider: selected.key, provider_payment_id: null },
      include: { payment_intent: true } }));
    if (!marker) throw new ApiException('PAYMENT_NOT_FOUND', 'Payment not found', 404);
    if (marker.status === 'FAILED')
      throw new ApiException('PAYMENT_ORDER_REJECTED', 'Payment order rejected; start a new payment', 409);
    if (!marker.provider_order_id) {
      const matches = await this.providerRead(() => selected.findOrdersByReceipt(marker.payment_intent_id));
      if (matches.length !== 1) throw new ApiException('PAYMENT_ORDER_UNRESOLVED', 'Order reconciliation required', 503);
      if (matches[0]!.amountMinor !== selected.toMinor(marker.payment_intent.amount) ||
        matches[0]!.currency !== marker.payment_intent.currency)
        throw new ApiException('PAYMENT_PROVIDER_MISMATCH', 'Provider order mismatch', 409);
      await this.prisma.withPaymentTransaction(tx => tx.payment.update({
        where: { id: marker.id }, data: { provider_order_id: matches[0]!.id } }));
      marker.provider_order_id = matches[0]!.id;
    }
    const state = await this.providerRead(() => selected.fetchOrderState(marker.provider_order_id!));
    for (const payment of state.payments) await this.applyPayment(payment);
    const intent = await this.prisma.withRlsContext({ userId }, tx => tx.paymentIntent.findUniqueOrThrow({
      where: { id: marker.payment_intent_id }, select: { status: true } }));
    return { paymentId: marker.id, status: intent.status };
  }
  async applyPayment(verified: ProviderPayment) {
    const selected = this.selected();
    const { context, mayCapture } = await this.prisma.withPaymentTransaction(async tx => {
      const marker = await tx.payment.findFirst({ where: { provider: selected.key,
        provider_order_id: verified.orderId, provider_payment_id: null },
        include: { payment_intent: true } });
      if (!marker) throw new ApiException('PAYMENT_ORDER_UNKNOWN', 'Unknown payment order', 409);
      if (verified.amountMinor !== selected.toMinor(marker.payment_intent.amount) ||
        verified.currency !== marker.payment_intent.currency)
        throw new ApiException('PAYMENT_PROVIDER_MISMATCH', 'Provider amount or currency mismatch', 409);
      if (verified.status !== 'AUTHORIZED') return { context: marker, mayCapture: false };
      let payable = true;
      if (marker.payment_intent.purpose !== 'WALLET_TOPUP') {
        const invoiceRef = await tx.invoice.findFirst({ where: {
          user_id: marker.payment_intent.user_id,
          organization_id: marker.payment_intent.organization_id!,
          charging_session_id: marker.payment_intent.charging_session_id,
          reservation_id: marker.payment_intent.reservation_id }, select: { id: true } });
        if (invoiceRef) await tx.$queryRaw`SELECT id FROM invoices WHERE id=${invoiceRef.id}::uuid FOR UPDATE`;
        const invoice = invoiceRef ? await tx.invoice.findUnique({ where: { id: invoiceRef.id },
          include: { invoice_settlements: true, credit_notes: true } }) : null;
        payable = !!invoice && ['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) &&
          invoice.currency === marker.payment_intent.currency &&
          due(invoice).equals(marker.payment_intent.amount);
      }
      await tx.$queryRaw`SELECT id FROM payment_intents WHERE id=${marker.payment_intent_id}::uuid FOR UPDATE`;
      const intent = await tx.paymentIntent.findUniqueOrThrow({ where: { id: marker.payment_intent_id } });
      if (!payable && ['PENDING', 'AUTHORIZED'].includes(intent.status))
        await tx.paymentIntent.update({ where: { id: intent.id },
          data: { status: 'RECONCILIATION_REQUIRED' } });
      else if (payable && intent.status === 'PENDING')
        await tx.paymentIntent.update({ where: { id: intent.id }, data: { status: 'AUTHORIZED' } });
      return { context: marker, mayCapture: payable &&
        (intent.status === 'PENDING' || intent.status === 'AUTHORIZED') };
    });
    if (verified.status === 'AUTHORIZED' && mayCapture) {
      const originalId = verified.id;
      const originalOrderId = verified.orderId;
      try { verified = await selected.capturePayment(verified.id, verified.amountMinor, verified.currency); }
      catch { verified = await this.providerRead(() => selected.fetchPayment(verified.id)); }
      if (verified.id !== originalId || verified.orderId !== originalOrderId)
        throw new ApiException('PAYMENT_PROVIDER_MISMATCH', 'Provider capture mismatch', 409);
    }
    if (verified.status === 'REFUNDED_CAPTURED')
      throw new ApiException('PAYMENT_RECONCILIATION_REQUIRED',
        'Captured payment was refunded before allocation; reconcile provider funds', 409);
    return this.prisma.withPaymentTransaction(async tx => {
      const source = context.payment_intent;
      const invoiceRef = source.purpose === 'WALLET_TOPUP' ? null :
        await tx.invoice.findFirst({ where: { user_id: source.user_id,
          organization_id: source.organization_id!, charging_session_id: source.charging_session_id,
          reservation_id: source.reservation_id }, select: { id: true } });
      if (invoiceRef) await tx.$queryRaw`SELECT id FROM invoices WHERE id=${invoiceRef.id}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM payment_intents WHERE id=${context.payment_intent_id}::uuid FOR UPDATE`;
      const current = await tx.paymentIntent.findUniqueOrThrow({ where: { id: context.payment_intent_id } });
      let attempt = await tx.payment.findFirst({ where: { provider: selected.key,
        provider_payment_id: verified.id } });
      if (attempt && attempt.payment_intent_id !== current.id)
        throw new ApiException('PAYMENT_PROVIDER_MISMATCH', 'Payment belongs to another order', 409);
      if (verified.status === 'FAILED') {
        if (!attempt) attempt = await tx.payment.create({ data: { payment_intent_id: current.id,
          user_id: current.user_id, provider: selected.key, provider_payment_id: verified.id,
          provider_order_id: verified.orderId, amount_captured: 0, currency: current.currency,
          status: 'FAILED' } });
        else if (!['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(attempt.status)) attempt = await tx.payment.update({
          where: { id: attempt.id }, data: { status: 'FAILED' } });
        return { paymentId: attempt.id, status: attempt.status };
      }
      if (verified.status === 'AUTHORIZED') {
        if (!attempt) attempt = await tx.payment.create({ data: { payment_intent_id: current.id,
          user_id: current.user_id, provider: selected.key, provider_payment_id: verified.id,
          provider_order_id: verified.orderId, amount_authorized: current.amount,
          currency: current.currency, status: 'AUTHORIZED', authorized_at: new Date() } });
        else if (!['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(attempt.status)) attempt = await tx.payment.update({
          where: { id: attempt.id }, data: { status: 'AUTHORIZED',
            amount_authorized: current.amount, authorized_at: new Date() } });
        if (current.status === 'FAILED') await tx.paymentIntent.update({ where: { id: current.id },
          data: { status: 'RECONCILIATION_REQUIRED' } });
        return { paymentId: attempt.id, status: ['FAILED', 'RECONCILIATION_REQUIRED'].includes(current.status)
          ? 'RECONCILIATION_REQUIRED' : attempt.status };
      }
      if (verified.status !== 'CAPTURED') return { status: 'PENDING' };
      if (attempt && ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(attempt.status))
        return { paymentId: attempt.id, status: current.status === 'RECONCILIATION_REQUIRED'
          ? 'RECONCILIATION_REQUIRED' : attempt.status };
      if (current.status === 'CAPTURED')
        throw new ApiException('PAYMENT_RECONCILIATION_REQUIRED', 'Order already funded by another payment', 409);
      if (!attempt) attempt = await tx.payment.create({ data: { payment_intent_id: current.id,
        user_id: current.user_id, provider: selected.key, provider_payment_id: verified.id,
        provider_order_id: verified.orderId, amount_authorized: current.amount,
        amount_captured: current.amount, currency: current.currency, status: 'CAPTURED',
        authorized_at: new Date(), captured_at: new Date() } });
      else attempt = await tx.payment.update({ where: { id: attempt.id }, data: {
        amount_authorized: current.amount, amount_captured: current.amount,
        status: 'CAPTURED', captured_at: new Date() } });
      if (current.purpose === 'WALLET_TOPUP') {
        const existing = await tx.walletTransaction.findFirst({ where: { topup_payment_id: attempt.id, status: 'POSTED' } });
        if (!existing) {
          const movement = await tx.walletTransaction.create({ data: { wallet_id: current.wallet_id!,
            user_id: current.user_id, currency: current.currency, transaction_type: 'TOPUP',
            direction: 'CREDIT', amount: current.amount, topup_payment_id: attempt.id,
            idempotency_key: `topup:${attempt.id}`, status: 'POSTED' } });
          const group = randomUUID();
          await tx.financialLedgerEntry.createMany({ data: [
            { transaction_group_id: group, account_code: 'PAYMENT_CLEARING',
              user_id: current.user_id, payment_id: attempt.id, debit_amount: current.amount,
              currency: current.currency, posted_at: new Date() },
            { transaction_group_id: group, account_code: 'CUSTOMER_WALLET_LIABILITY',
              user_id: current.user_id, wallet_transaction_id: movement.id,
              credit_amount: current.amount, currency: current.currency, posted_at: new Date() },
          ] });
        }
      } else {
        const invoice = invoiceRef ? await tx.invoice.findUnique({ where: { id: invoiceRef.id },
          include: { invoice_settlements: true, credit_notes: true } }) : null;
        if (!invoice || !['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) ||
          invoice.currency !== current.currency || !due(invoice).equals(current.amount)) {
          await tx.paymentIntent.update({ where: { id: current.id },
            data: { status: 'RECONCILIATION_REQUIRED' } });
          return { paymentId: attempt.id, status: 'RECONCILIATION_REQUIRED' };
        }
        const allocated = await tx.invoiceSettlement.findFirst({ where: { payment_id: attempt.id } });
        if (!allocated) {
          const settlement = await tx.invoiceSettlement.create({ data: { invoice_id: invoice.id, user_id: current.user_id,
            payment_id: attempt.id, currency: current.currency, amount_applied: current.amount,
            applied_at: new Date(), idempotency_key: `payment:${attempt.id}` } });
          const group = randomUUID();
          await tx.financialLedgerEntry.createMany({ data: [
            { transaction_group_id: group, account_code: 'PAYMENT_CLEARING',
              user_id: current.user_id, organization_id: current.organization_id,
              payment_id: attempt.id, debit_amount: current.amount,
              currency: current.currency, posted_at: new Date() },
            { transaction_group_id: group, account_code: 'INVOICE_RECEIVABLE',
              user_id: current.user_id, organization_id: current.organization_id,
              payment_id: attempt.id, credit_amount: current.amount,
              currency: current.currency, posted_at: new Date() },
          ] });
          await tx.invoice.update({ where: { id: invoice.id },
            data: { status: due(invoice).equals(current.amount) ? 'PAID' : 'PARTIALLY_PAID' } });
          await postOrganizationSettlement(tx, settlement.id);
        }
      }
      await tx.paymentIntent.update({ where: { id: current.id }, data: { status: 'CAPTURED' } });
      return { paymentId: attempt.id, status: 'CAPTURED' };
    });
  }
  async webhook(raw: Buffer, signature: string, eventId: string) {
    const selected = this.selected();
    if (!selected.verifyWebhook(raw, signature))
      throw new ApiException('PAYMENT_SIGNATURE_INVALID', 'Invalid webhook signature', 400);
    if (!eventId || eventId.length > 255) throw new ApiException('PAYMENT_EVENT_INVALID', 'Invalid event', 400);
    let payload: Record<string, unknown>;
    try { payload = JSON.parse(raw.toString('utf8')) as Record<string, unknown>; }
    catch { throw new ApiException('PAYMENT_EVENT_INVALID', 'Invalid event', 400); }
    const event = selected.parseWebhook(payload).event;
    await this.prisma.withPaymentTransaction(tx => tx.paymentWebhookEvent.upsert({
      where: { provider_provider_event_id: { provider: selected.key, provider_event_id: eventId } },
      create: { provider: selected.key, provider_event_id: eventId, event_type: event,
        payload: payload as Prisma.InputJsonValue, signature_verified: true,
        processing_status: 'RECEIVED', received_at: new Date() }, update: {} }));
    return { received: true };
  }
  async processPendingEvents() {
    if (!this.active || this.draining) return;
    this.draining = true;
    try {
      // Keep the stale lease reset and pending read in one transaction. Six
      // attempts and the existing 30-second cooldown still bound provider calls.
      const rows = await this.prisma.withPaymentTransaction(async tx => {
        await tx.$executeRaw`UPDATE payment_webhook_events
          SET processing_status = CASE
              WHEN processing_status = 'PROCESSING_6' THEN 'NEEDS_REVIEW'
              WHEN processing_status = 'PROCESSING' THEN 'RETRY_1'
              ELSE replace(processing_status, 'PROCESSING_', 'RETRY_') END,
            processed_at = CASE WHEN processing_status = 'PROCESSING_6'
              THEN now() ELSE processed_at END,
            updated_at = now()
          WHERE provider = ${this.active!.key}
            AND (processing_status = 'PROCESSING' OR
              processing_status ~ '^PROCESSING_[1-6]$')
            AND updated_at < ${new Date(Date.now() - 60_000)}`;
        return tx.paymentWebhookEvent.findMany({
          where: { provider: this.active!.key, OR: [
            { processing_status: 'RECEIVED' },
            { processing_status: { in: ['RETRY', 'RETRY_1', 'RETRY_2', 'RETRY_3',
              'RETRY_4', 'RETRY_5'] }, updated_at: { lt: new Date(Date.now() - 30_000) } },
          ] },
          orderBy: [{ updated_at: 'asc' }, { id: 'asc' }], take: 20 });
      });
      for (const row of rows) {
        const previousAttempt = row.processing_status === 'RECEIVED' ? 0 :
          row.processing_status === 'RETRY' ? 0 : Number(row.processing_status.split('_')[1]);
        const attempt = previousAttempt + 1;
        const claim = await this.prisma.withPaymentTransaction(tx => tx.paymentWebhookEvent.updateMany({
          where: { id: row.id, processing_status: row.processing_status },
          data: { processing_status: `PROCESSING_${attempt}`, updated_at: new Date() } }));
        if (!claim.count) continue;
        let status = 'PROCESSED';
        try { await this.processEvent(row.payload as Record<string, unknown>); }
        catch (error) {
          const code = error instanceof ApiException ? error.code : 'PAYMENT_PROCESSING_FAILED';
          status = error instanceof ApiException && ['PAYMENT_ORDER_UNKNOWN', 'PAYMENT_NOT_FOUND',
            'PAYMENT_PROVIDER_MISMATCH', 'PAYMENT_RECONCILIATION_REQUIRED'].includes(error.code)
            ? 'NEEDS_REVIEW' : attempt === 6 ? 'NEEDS_REVIEW' : `RETRY_${attempt}`;
          this.logger.warn({ eventId: row.provider_event_id, code, status });
        }
        await this.prisma.withPaymentTransaction(tx => tx.paymentWebhookEvent.updateMany({
          where: { id: row.id, processing_status: `PROCESSING_${attempt}` },
          data: { processing_status: status, updated_at: new Date(),
            ...(!status.startsWith('RETRY') ? { processed_at: new Date() } : {}) } }));
      }
    } catch { this.logger.warn({ code: 'PAYMENT_EVENT_DRAIN_FAILED' }); }
    finally { this.draining = false; }
  }
  private async processEvent(payload: Record<string, unknown>) {
    const selected = this.selected();
    const event = selected.parseWebhook(payload);
    if (event.kind === 'payment') {
      if (event.providerId) await this.applyPayment(await selected.fetchPayment(event.providerId));
    } else if (event.kind === 'refund') {
      if (event.providerId) {
        const refund = await selected.fetchRefund(event.providerId);
        const status = refund.status;
        await this.prisma.withPaymentTransaction(async tx => {
          const source = await tx.payment.findFirst({ where: { provider: selected.key,
            provider_payment_id: refund.paymentId } });
          if (!source) throw new ApiException('PAYMENT_NOT_FOUND', 'Refund payment not found', 409);
          if (refund.currency !== source.currency)
            throw new ApiException('PAYMENT_PROVIDER_MISMATCH', 'Refund currency mismatch', 409);
          const funded = await tx.walletTransaction.count({ where: { topup_payment_id: source.id,
            status: 'POSTED' } });
          const allocated = await tx.invoiceSettlement.count({ where: { payment_id: source.id } });
          if (!['CAPTURED', 'PARTIALLY_REFUNDED'].includes(source.status) || funded || allocated)
            throw new ApiException('PAYMENT_RECONCILIATION_REQUIRED', 'Refund requires accounting reconciliation', 409);
          await tx.$queryRaw`SELECT id FROM payments WHERE id=${source.id}::uuid FOR UPDATE`;
          const existing = await tx.refund.findFirst({ where: { provider: selected.key,
            provider_refund_id: refund.id } });
          const reserved = await tx.refund.aggregate({ where: { payment_id: source.id,
            status: { in: ['PROCESSING', 'SUCCEEDED'] },
            ...(existing ? { id: { not: existing.id } } : {}) }, _sum: { amount: true } });
          if (refund.amountMinor <= 0 || (reserved._sum.amount ?? new Prisma.Decimal(0))
            .plus(selected.fromMinor(refund.amountMinor)).gt(source.amount_captured))
            throw new ApiException('PAYMENT_RECONCILIATION_REQUIRED', 'Refund exceeds captured funds', 409);
          if (!existing) await tx.refund.create({ data: {
            payment_id: source.id, provider: selected.key, provider_refund_id: refund.id,
            amount: selected.fromMinor(refund.amountMinor), currency: source.currency,
            status, idempotency_key: `provider:${refund.id}`,
            ...(status === 'SUCCEEDED' ? { processed_at: new Date() } : {}) } });
          else if (existing.status !== 'SUCCEEDED') await tx.refund.update({
            where: { id: existing.id }, data: { status,
              ...(status === 'SUCCEEDED' ? { processed_at: new Date() } : {}) } });
          if (status === 'SUCCEEDED') {
            const totals = await tx.refund.aggregate({ where: { payment_id: source.id,
              status: 'SUCCEEDED' }, _sum: { amount: true } });
            const refunded = totals._sum.amount ?? new Prisma.Decimal(0);
            await tx.payment.update({ where: { id: source.id }, data: {
              status: refunded.gte(source.amount_captured) ? 'REFUNDED' : 'PARTIALLY_REFUNDED' } });
          }
        });
      }
    }
  }
  async settleInvoice(userId: string, invoiceId: string, idempotencyKey: string) {
    const open = await this.prisma.withRlsContext({ userId }, async tx => {
      const invoice = await tx.invoice.findFirst({ where: { id: invoiceId, user_id: userId },
        select: { status: true, organization_id: true, charging_session_id: true,
          reservation_id: true } });
      if (!invoice) return { previous: null, payable: null, intents: [] };
      const previous = await tx.invoiceSettlement.findFirst({ where: {
        invoice_id: invoiceId, user_id: userId, idempotency_key: idempotencyKey } });
      if (previous) return { previous: { invoiceId, settlementId: previous.id,
        status: invoice.status }, payable: true, intents: [] };
      if (!['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status))
        return { previous: null, payable: false, intents: [] };
      const intents = await tx.paymentIntent.findMany({ where: { user_id: userId,
        organization_id: invoice.organization_id, charging_session_id: invoice.charging_session_id,
        reservation_id: invoice.reservation_id,
        status: { in: ['PENDING', 'AUTHORIZED', 'RECONCILIATION_REQUIRED', 'FAILED'] } },
        include: { payments: true } });
      return { previous: null, payable: true, intents: intents.map(intent => ({ intent,
        marker: intent.payments.find(payment => !payment.provider_payment_id) })) };
    });
    if (open.previous) return open.previous;
    if (open.payable === null)
      throw new ApiException('INVOICE_NOT_FOUND', 'Invoice not found', 404);
    if (open.payable === false)
      throw new ApiException('INVOICE_NOT_PAYABLE', 'Invoice cannot be paid', 409);
    const safe = new Map<string, { status: string; markerId: string; markerStatus: string;
      orderId: string | null }>();
    for (const { intent, marker } of open.intents) {
      if (!marker || !this.active || marker.provider !== this.active.key)
        throw new ApiException('PAYMENT_MODE_MISMATCH', 'Payment belongs to another credential mode', 409);
      let orderId = marker.provider_order_id;
      if (!orderId) {
        let matches: ProviderOrder[];
        try { matches = await this.active.findOrdersByReceipt(intent.id); }
        catch { throw new ApiException('PAYMENT_PROVIDER_UNAVAILABLE', 'Order recovery unavailable', 503); }
        if (matches.length > 1)
          throw new ApiException('PAYMENT_ORDER_UNRESOLVED', 'Multiple provider orders require reconciliation', 503);
        if (matches.length === 0) {
          if (marker.status === 'PENDING' || marker.status === 'FAILED' ||
            marker.status === 'REQUIRES_ACTION' &&
            Date.now() - marker.updated_at.getTime() > 120_000)
            safe.set(intent.id, { status: intent.status, markerId: marker.id,
              markerStatus: marker.status, orderId: null });
          continue;
        }
        const recovered = matches[0]!;
        if (recovered.receipt !== intent.id || recovered.amountMinor !== this.active.toMinor(intent.amount) ||
          recovered.currency !== intent.currency)
          throw new ApiException('PAYMENT_PROVIDER_MISMATCH', 'Provider order mismatch', 409);
        await this.prisma.withPaymentTransaction(async tx => {
          await tx.$queryRaw`SELECT id FROM invoices WHERE id=${invoiceId}::uuid FOR UPDATE`;
          const current = await tx.paymentIntent.findUniqueOrThrow({ where: { id: intent.id } });
          const saved = await tx.payment.updateMany({ where: { id: marker.id,
            status: marker.status, provider_order_id: null },
            data: { provider_order_id: recovered.id } });
          if (current.status !== intent.status || saved.count !== 1)
            throw new ApiException('INVOICE_PAYMENT_PENDING', 'Payment state changed during recovery', 409);
        });
        orderId = recovered.id;
      }
      let state;
      try { state = await this.active.fetchOrderState(orderId); }
      catch { throw new ApiException('PAYMENT_PROVIDER_UNAVAILABLE', 'Payment status unavailable', 503); }
      if (state.order.id !== orderId || state.order.receipt !== intent.id ||
        state.order.amountMinor !== this.active.toMinor(intent.amount) || state.order.currency !== intent.currency)
        throw new ApiException('PAYMENT_PROVIDER_MISMATCH', 'Provider order mismatch', 409);
      for (const payment of state.payments.filter(attempt => attempt.status === 'CAPTURED'))
        await this.applyPayment(payment);
      if (intent.status !== 'RECONCILIATION_REQUIRED' &&
        ['created', 'attempted'].includes(state.order.status) &&
        state.payments.every(payment => payment.status === 'FAILED'))
        safe.set(intent.id, { status: intent.status, markerId: marker.id,
          markerStatus: marker.status, orderId });
    }
    const result = await this.prisma.withPaymentTransaction(async tx => {
      await tx.$queryRaw`SELECT id FROM invoices WHERE id=${invoiceId}::uuid FOR UPDATE`;
      const invoice = await tx.invoice.findFirst({ where: { id: invoiceId, user_id: userId },
        include: { invoice_settlements: true, credit_notes: true } });
      if (!invoice) throw new ApiException('INVOICE_NOT_FOUND', 'Invoice not found', 404);
      const previous = await tx.invoiceSettlement.findFirst({ where: { invoice_id: invoiceId, idempotency_key: idempotencyKey } });
      if (previous) return { invoiceId, settlementId: previous.id, status: invoice.status };
      if (!['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status))
        throw new ApiException('INVOICE_NOT_PAYABLE', 'Invoice cannot be paid', 409);
      const pending = await tx.paymentIntent.findMany({ where: { user_id: userId,
        organization_id: invoice.organization_id, charging_session_id: invoice.charging_session_id,
        reservation_id: invoice.reservation_id,
        status: { in: ['PENDING', 'AUTHORIZED', 'RECONCILIATION_REQUIRED', 'FAILED'] } },
        include: { payments: true } });
      for (const intent of pending) {
        const verified = safe.get(intent.id);
        const marker = intent.payments.find(payment => !payment.provider_payment_id);
        if (!verified || !marker || verified.status !== intent.status ||
          verified.markerId !== marker.id || verified.markerStatus !== marker.status ||
          verified.orderId !== marker.provider_order_id ||
          intent.status === 'RECONCILIATION_REQUIRED')
          throw new ApiException('INVOICE_PAYMENT_PENDING',
            'Resume or reconcile the existing payment before wallet settlement', 409);
        if (intent.status !== 'FAILED') {
          const retired = await tx.paymentIntent.updateMany({ where: { id: intent.id,
            status: intent.status }, data: { status: 'FAILED' } });
          if (retired.count !== 1) throw new ApiException('INVOICE_PAYMENT_PENDING',
            'Payment changed during wallet settlement', 409);
        }
        if (!marker.provider_order_id && marker.status !== 'FAILED') {
          const retired = await tx.payment.updateMany({ where: { id: marker.id,
            status: marker.status, provider_order_id: null }, data: { status: 'FAILED' } });
          if (retired.count !== 1) throw new ApiException('INVOICE_PAYMENT_PENDING',
            'Order creation changed during wallet settlement', 409);
        }
      }
      const amount = due(invoice);
      if (amount.isZero()) {
        await tx.invoice.update({ where: { id: invoiceId }, data: { status: 'CREDITED' } });
        return { alreadyCredited: true };
      }
      if (amount.lt(0))
        throw new ApiException('INVOICE_RECONCILIATION_REQUIRED', 'Invoice adjustments exceed total', 409);
      await tx.$queryRaw`SELECT id FROM wallets WHERE user_id=${userId}::uuid
        AND currency=${invoice.currency} FOR UPDATE`;
      const wallet = await tx.wallet.findUnique({ where: { user_id_currency: {
        user_id: userId, currency: invoice.currency } } });
      if (!wallet || wallet.status !== 'ACTIVE' || wallet.balance_cached.lt(amount))
        throw new ApiException('WALLET_INSUFFICIENT', 'Insufficient wallet balance', 409);
      const movement = await tx.walletTransaction.create({ data: { wallet_id: wallet.id,
        user_id: userId, currency: invoice.currency,
        transaction_type: invoice.charging_session_id ? 'CHARGING' : 'RESERVATION',
        direction: 'DEBIT', amount, charging_session_id: invoice.charging_session_id,
        reservation_id: invoice.reservation_id,
        idempotency_key: `invoice:${invoiceId}:${createHash('sha256').update(idempotencyKey).digest('hex')}`,
        status: 'POSTED' } });
      const settlement = await tx.invoiceSettlement.create({ data: { invoice_id: invoiceId,
        user_id: userId, wallet_transaction_id: movement.id, amount_applied: amount,
        currency: invoice.currency, applied_at: new Date(), idempotency_key: idempotencyKey } });
      const group = randomUUID();
      await tx.financialLedgerEntry.createMany({ data: [
        { transaction_group_id: group, account_code: 'CUSTOMER_WALLET_LIABILITY',
          user_id: userId, organization_id: invoice.organization_id,
          wallet_transaction_id: movement.id, debit_amount: amount,
          currency: invoice.currency, posted_at: new Date() },
        { transaction_group_id: group, account_code: 'INVOICE_RECEIVABLE',
          user_id: userId, organization_id: invoice.organization_id,
          wallet_transaction_id: movement.id, credit_amount: amount,
          currency: invoice.currency, posted_at: new Date() },
      ] });
      await tx.invoice.update({ where: { id: invoiceId }, data: { status: 'PAID' } });
      await postOrganizationSettlement(tx, settlement.id);
      return { invoiceId, settlementId: settlement.id, status: 'PAID' };
    });
    if ('alreadyCredited' in result)
      throw new ApiException('INVOICE_PAID', 'Invoice is already credited', 409);
    return result;
  }
}
