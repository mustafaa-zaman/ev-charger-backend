import { createHash, randomUUID } from 'node:crypto';
import { ApiException } from '../../common/api-exception.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { fromInrPaise, inrPaise } from './payment-money.js';
import type { PaymentProvider, ProviderPayment } from './payment-provider.js';

type CheckoutState = { id: string; orderRecordId: string; receipt: string;
  amountMinor: number; orderId: string | null; existing: boolean; pending: boolean;
  status: string };

/** This workflow is constructed only by the non-production test-mode gate. */
export class PaymentCheckoutService {
  constructor(private readonly prisma: PrismaService,
    private readonly provider: PaymentProvider,
    private readonly publicKeyId: string) {}

  async assertDisposableDatabase() {
    const rows = await this.prisma.withPlatformTransaction(tx => tx.$queryRaw<
      Array<{ database_name: string; marker: string | null; role_name: string }>>`
      SELECT current_database() AS database_name,
        shobj_description(oid,'pg_database') AS marker,
        current_user AS role_name FROM pg_database WHERE datname=current_database()`);
    const row = rows[0];
    if (!row || !/^ev_charger_[a-z0-9_]+_verify(?:_[a-z0-9]+)?$/.test(
      row.database_name) || row.marker !== 'STOSHI_DISPOSABLE_PAYMENT_TEST' ||
      row.role_name !== 'ev_charger_app')
      throw new Error('Payment test mode requires a marked disposable database');
  }

  async createWalletTopup(userId: string, input: { amount: string; currency: string;
    idempotencyKey: string }) {
    if (this.provider.key !== 'RAZORPAY' || !this.publicKeyId.startsWith('rzp_test_') ||
      input.currency !== 'INR') throw new ApiException(
      'PAYMENT_METHOD_UNAVAILABLE', 'Payment method unavailable', 422);
    const value = new Prisma.Decimal(input.amount);
    if (!value.isFinite() || value.decimalPlaces() > 2 || value.lt(1) || value.gt(10_000))
      throw new ApiException('INVALID_TOPUP_AMOUNT', 'Use INR 1.00 to 10,000.00', 422);
    const amountMinor = inrPaise(value);
    const state: CheckoutState = await this.prisma.withPlatformTransaction(async tx => {
      await tx.$queryRaw`SELECT id FROM users WHERE id=${userId}::uuid FOR UPDATE`;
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
        return this.existingCheckoutState(existing);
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
        currency: 'INR', status: 'CREATING',
        reconcile_after: new Date(Date.now()+30_000) } });
      return { id: intent.id, orderRecordId, receipt, orderId: null, amountMinor,
        pending: false as const, existing: false as const, status: 'CREATING' };
    });
    return this.finishCheckout(state);
  }

  async createInvoiceCheckout(userId: string, input: { purpose: string;
    invoiceId: string; amount?: string; currency: string; idempotencyKey: string }) {
    if (this.provider.key !== 'RAZORPAY' || !this.publicKeyId.startsWith('rzp_test_') ||
      input.currency !== 'INR' || !['CHARGING', 'RESERVATION'].includes(input.purpose))
      throw new ApiException('PAYMENT_METHOD_UNAVAILABLE',
        'Payment method unavailable', 422);
    const state: CheckoutState = await this.prisma.withPlatformTransaction(async tx => {
      await tx.$queryRaw`SELECT id FROM users WHERE id=${userId}::uuid FOR UPDATE`;
      const user = await tx.user.findUnique({ where: { id: userId }, select: { status: true } });
      if (user?.status !== 'ACTIVE') throw new ApiException('USER_INACTIVE', 'User inactive', 403);
      await tx.$queryRaw`SELECT id FROM invoices WHERE id=${input.invoiceId}::uuid FOR UPDATE`;
      const invoice = await tx.invoice.findFirst({ where: { id: input.invoiceId,
        user_id: userId }, include: { invoice_settlements: {
          select: { amount_applied: true } }, credit_notes: { select: { amount: true } } } });
      if (!invoice) throw new ApiException('INVOICE_NOT_FOUND', 'Invoice not found', 404);
      if (invoice.currency !== input.currency || invoice.currency !== 'INR')
        throw new ApiException('PAYMENT_CURRENCY_MISMATCH', 'Invoice currency mismatch', 422);
      const existing = await tx.paymentIntent.findUnique({ where: {
        user_id_idempotency_key: { user_id: userId,
          idempotency_key: input.idempotencyKey } },
        include: { provider_orders: { where: { provider: this.provider.key },
          orderBy: { attempt_number: 'desc' }, take: 1 } } });
      if (existing) {
        if (existing.invoice_id !== invoice.id || existing.purpose !== input.purpose ||
          existing.currency !== invoice.currency || (input.amount &&
            !existing.amount.equals(new Prisma.Decimal(input.amount))))
          throw new ApiException('IDEMPOTENCY_CONFLICT',
            'Idempotency key belongs to another payment', 409);
        return this.existingCheckoutState(existing);
      }
      const unallocated = await tx.$queryRaw<Array<{ pending: boolean }>>`
        SELECT EXISTS (
          SELECT 1 FROM financial_ledger_entries e
          JOIN payments p ON p.id=e.payment_id
          JOIN payment_intents pi ON pi.id=p.payment_intent_id
          WHERE pi.invoice_id=${invoice.id}::uuid
            AND e.account_code='CUSTOMER_PAYMENT_UNALLOCATED'
            AND NOT EXISTS (SELECT 1 FROM invoice_settlements s WHERE s.payment_id=p.id)
        ) AS pending`;
      if (unallocated[0]?.pending) throw new ApiException(
        'PAYMENT_UNALLOCATED_RECONCILIATION_REQUIRED',
        'Captured invoice payment requires reconciliation', 409);
      if (!['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) || !invoice.issued_at ||
        (input.purpose === 'CHARGING' && !invoice.charging_session_id) ||
        (input.purpose === 'RESERVATION' && !invoice.reservation_id))
        throw new ApiException('INVOICE_NOT_PAYABLE', 'Invoice is not payable', 409);
      let due = new Prisma.Decimal(invoice.grand_total);
      for (const settlement of invoice.invoice_settlements)
        due = due.minus(settlement.amount_applied);
      for (const note of invoice.credit_notes) due = due.minus(note.amount);
      const amount = input.amount ? new Prisma.Decimal(input.amount) : due;
      if (!amount.isFinite() || amount.lte(0) || amount.gt(due) || amount.lt(1))
        throw new ApiException('INVALID_SETTLEMENT_AMOUNT',
          'Payment amount must be within the outstanding invoice balance', 422);
      // Issued six-decimal invoices are immutable. Until the owner approves a
      // rounding policy, only exact paise-sized allocations can use Razorpay.
      if (amount.decimalPlaces() > 2 ||
        !fromInrPaise(inrPaise(amount)).equals(amount))
        throw new ApiException('PAYMENT_ROUNDING_APPROVAL_REQUIRED',
          'Invoice amount cannot be collected in exact paise', 409);
      if (await tx.paymentIntent.findFirst({ where: { invoice_id: invoice.id,
        status: { in: ['PENDING', 'AUTHORIZED', 'RECONCILIATION_REQUIRED'] } },
        select: { id: true } })) throw new ApiException('PAYMENT_INVOICE_PENDING',
        'An invoice payment is already pending', 409);
      const intent = await tx.paymentIntent.create({ data: { user_id: userId,
        organization_id: invoice.organization_id, invoice_id: invoice.id,
        charging_session_id: invoice.charging_session_id,
        reservation_id: invoice.reservation_id,
        purpose: input.purpose, amount, currency: invoice.currency,
        status: 'PENDING', idempotency_key: input.idempotencyKey } });
      const orderRecordId = randomUUID();
      const receipt = `st${orderRecordId.replaceAll('-', '')}`;
      await tx.providerOrder.create({ data: { id: orderRecordId,
        payment_intent_id: intent.id, user_id: userId, provider: this.provider.key,
        attempt_number: 1, receipt, amount_minor: BigInt(inrPaise(amount)),
        currency: 'INR', status: 'CREATING',
        reconcile_after: new Date(Date.now()+30_000) } });
      return { id: intent.id, orderRecordId, receipt, orderId: null,
        amountMinor: inrPaise(amount), pending: false, existing: false,
        status: 'CREATING' };
    });
    return this.finishCheckout(state);
  }

  private async finishCheckout(state: CheckoutState) {
    if (state.existing) {
      const recovered = state.pending
        ? await this.reconcilePendingOrder(state.orderRecordId) : null;
      const orderId = recovered?.id ?? state.orderId;
      if (!orderId) throw new ApiException('PAYMENT_ORDER_RECONCILIATION_REQUIRED',
        'Payment order outcome is being reconciled', 409);
      return { intentId: state.id, provider: this.provider.key,
        keyId: this.publicKeyId, orderId, amountMinor: state.amountMinor,
        currency: 'INR', status: recovered?.status === 'paid'
          ? 'PAID' : state.pending ? 'CREATED' : state.status };
    }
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
      if (!current || (current.status !== 'CREATING' &&
        (current.status !== 'CREATED' || current.provider_order_id !== order.id)))
        throw new ApiException(
        'PAYMENT_ORDER_RECONCILIATION_REQUIRED', 'Payment order outcome is being reconciled', 409);
      if (current.status === 'CREATING') await tx.providerOrder.update({
        where: { id: current.id }, data: { provider_order_id: order.id,
          status: 'CREATED' } });
    });
    return { intentId: state.id, provider: this.provider.key,
      keyId: this.publicKeyId, orderId: order.id, amountMinor: state.amountMinor,
      currency: 'INR', status: 'CREATED' };
  }

  private existingCheckoutState(intent: { id: string; status: string; provider_orders: Array<{
    id: string; receipt: string; amount_minor: bigint; provider_order_id: string | null;
    status: string }> }): CheckoutState {
    const order = intent.provider_orders[0];
    if (!order || !['CREATING', 'CREATED', 'PAID'].includes(order.status) ||
      (order.status !== 'CREATING' && !order.provider_order_id))
      throw new ApiException('PAYMENT_ORDER_RECONCILIATION_REQUIRED',
        'Payment order outcome is being reconciled', 409);
    return { id: intent.id, orderRecordId: order.id, receipt: order.receipt,
      orderId: order.provider_order_id, amountMinor: Number(order.amount_minor),
      pending: order.status === 'CREATING', existing: true,
      status: intent.status === 'RECONCILIATION_REQUIRED'
        ? 'RECONCILIATION_REQUIRED' : order.status === 'PAID'
          ? 'PAID' : intent.status === 'AUTHORIZED' ? 'AUTHORIZED' : 'CREATED' };
  }

  /** Rebind an uncertain order only after an exact provider receipt lookup. */
  async reconcilePendingOrder(orderRecordId: string) {
    const pending = await this.prisma.withPlatformTransaction(tx =>
      tx.providerOrder.findUnique({ where: { id: orderRecordId },
        select: { id: true, receipt: true, status: true, amount_minor: true,
          currency: true, provider_order_id: true } }));
    if (!pending || pending.status !== 'CREATING') throw new ApiException(
      'PAYMENT_ORDER_RECONCILIATION_REQUIRED', 'Payment order outcome is being reconciled', 409);
    let matches;
    try { matches = await this.provider.findOrdersByReceipt(pending.receipt); }
    catch { throw new ApiException('PAYMENT_ORDER_RECONCILIATION_REQUIRED',
      'Payment order outcome is being reconciled', 503); }
    if (matches.length !== 1) throw new ApiException(
      'PAYMENT_ORDER_RECONCILIATION_REQUIRED', 'Payment order outcome is being reconciled', 409);
    const match = matches[0]!;
    if (match.amountMinor !== Number(pending.amount_minor) ||
      match.currency !== pending.currency ||
      !['created', 'attempted', 'paid'].includes(match.status))
      throw new ApiException('PAYMENT_PROVIDER_MISMATCH',
        'Payment provider order mismatch', 409);
    await this.prisma.withPlatformTransaction(async tx => {
      await tx.$queryRaw`SELECT id FROM provider_orders WHERE id=${orderRecordId}::uuid FOR UPDATE`;
      const current = await tx.providerOrder.findUniqueOrThrow({ where: { id: orderRecordId } });
      if (current.status === 'CREATING') await tx.providerOrder.update({
        where: { id: orderRecordId }, data: { provider_order_id: match.id,
          status: match.status === 'paid' ? 'PAID' : 'CREATED' } });
      else if (current.provider_order_id !== match.id) throw new ApiException(
        'PAYMENT_PROVIDER_MISMATCH', 'Payment provider order mismatch', 409);
    });
    return match;
  }

  async reconcileStaleOrders(): Promise<{ inspected: number; unresolved: number;
    backlog: number; unallocated: number }> {
    const candidates = await this.prisma.withPlatformTransaction(tx => tx.$queryRaw<
      Array<{ id: string; reconcile_attempts: number }>>`
      UPDATE provider_orders p SET reconcile_lease_until=now()+interval '2 minutes',
        reconcile_attempts=p.reconcile_attempts+1, updated_at=now()
      FROM (SELECT id FROM provider_orders
        WHERE status IN ('CREATING','CREATED','PAID')
          AND reconcile_after<=now()
          AND (reconcile_lease_until IS NULL OR reconcile_lease_until<now())
        ORDER BY reconcile_after,id FOR UPDATE SKIP LOCKED LIMIT 12) due
      WHERE p.id=due.id RETURNING p.id,p.reconcile_attempts`);
    let unresolved = 0;
    for (let start = 0; start < candidates.length; start += 4) {
      const group = candidates.slice(start, start + 4);
      await Promise.all(group.map(async candidate => {
        let errorCode: string | null = null;
        try {
          await this.reconcileOrder(candidate.id);
        } catch {
          unresolved++;
          errorCode = 'PROVIDER_OR_PAYMENT_UNRESOLVED';
        }
        const delay = Math.min(3_600_000,
          30_000 * 2 ** Math.min(candidate.reconcile_attempts, 7));
        await this.prisma.withPlatformTransaction(tx => tx.providerOrder.update({
          where: { id: candidate.id }, data: {
            reconcile_lease_until: null,
            reconcile_after: new Date(Date.now()+delay),
            reconcile_error_code: errorCode } }));
      }));
    }
    const counts = await this.prisma.withPlatformTransaction(async tx => {
      const backlog = await tx.providerOrder.count({ where: {
        status: { in: ['CREATING','CREATED','PAID'] },
        reconcile_error_code: { not: null } } });
      const unallocated = await tx.financialLedgerEntry.count({ where: {
        account_code: 'CUSTOMER_PAYMENT_UNALLOCATED', payment_id: { not: null } } });
      return { backlog, unallocated };
    });
    return { inspected: candidates.length, unresolved, ...counts };
  }

  private async reconcileOrder(orderRecordId: string) {
    let order = await this.prisma.withPlatformTransaction(tx => tx.providerOrder.findUniqueOrThrow({
      where: { id: orderRecordId } }));
    if (order.status === 'CREATING') {
      await this.reconcilePendingOrder(orderRecordId);
      order = await this.prisma.withPlatformTransaction(tx => tx.providerOrder.findUniqueOrThrow({
        where: { id: orderRecordId } }));
    }
    if (!order.provider_order_id) throw new Error('Provider order identity pending');
    const providerOrder = await this.provider.fetchOrder(order.provider_order_id);
    if (providerOrder.amountMinor !== Number(order.amount_minor) ||
      providerOrder.currency !== order.currency ||
      !['created','attempted','paid'].includes(providerOrder.status))
      throw new Error('Provider order mismatch');
    const payments = await this.provider.fetchPaymentsForOrder(order.provider_order_id);
    let captured = false;
    for (const listed of payments) {
      const payment = await this.provider.fetchPayment(listed.id);
      if (payment.orderId !== order.provider_order_id ||
        payment.amountMinor !== Number(order.amount_minor) ||
        payment.currency !== order.currency) throw new Error('Provider payment mismatch');
      if (payment.status === 'captured') captured = true;
      if (['captured','authorized','failed'].includes(payment.status))
        await this.applyVerifiedPayment(payment);
    }
    if (providerOrder.status === 'paid' && !captured)
      throw new Error('Paid order has no captured payment evidence');
    if (providerOrder.status === 'paid') await this.prisma.withPlatformTransaction(tx =>
      tx.providerOrder.update({ where: { id: orderRecordId }, data: { status: 'PAID' } }));
  }

  async confirmWalletTopup(userId: string, input: { intentId: string;
    paymentId: string; signature: string }) {
    return this.confirmPayment(userId, input, 'WALLET_TOPUP');
  }

  async confirmPayment(userId: string, input: { intentId: string;
    paymentId: string; signature: string }, expectedPurpose?: string) {
    const evidence = await this.prisma.withPlatformTransaction(async tx => {
      const intent = await tx.paymentIntent.findFirst({ where: { id: input.intentId,
        user_id: userId },
        include: { provider_orders: { where: { provider: this.provider.key,
          status: { in: ['CREATED', 'PAID'] } }, take: 1 } } });
      const stored = intent?.provider_orders[0];
      if (!intent || !stored?.provider_order_id ||
        (expectedPurpose && intent.purpose !== expectedPurpose)) throw new ApiException(
        'PAYMENT_ORDER_NOT_FOUND', 'Payment order not found', 404);
      return { purpose: intent.purpose, order: { id: stored.provider_order_id,
        amountMinor: Number(stored.amount_minor), currency: stored.currency } };
    });
    const order = evidence.order;
    if (!this.provider.verifyCheckout({ orderId: order.id, paymentId: input.paymentId,
      signature: input.signature })) throw new ApiException(
      'PAYMENT_SIGNATURE_INVALID', 'Payment signature invalid', 403);
    const payment = await this.provider.fetchPayment(input.paymentId);
    if (payment.orderId !== order.id || payment.amountMinor !== order.amountMinor ||
      payment.currency !== order.currency) throw new ApiException(
        'PAYMENT_PROVIDER_MISMATCH', 'Payment provider record mismatch', 409);
    if (payment.status === 'failed') return this.recordFailedPayment(userId,
      input.intentId, order, payment);
    if (payment.status === 'authorized') return this.recordAuthorizedPayment(
      userId, input.intentId, order, payment);
    if (payment.status !== 'captured') return { status: 'PENDING', credited: false };
    return evidence.purpose === 'WALLET_TOPUP'
      ? this.recordCapturedPayment(userId, input.intentId, order, payment)
      : this.recordCapturedInvoicePayment(userId, input.intentId, order, payment);
  }

  async acceptWebhook(rawBody: Buffer, signature: string, eventId: string) {
    if (rawBody.length > 1_000_000 || !/^[A-Za-z0-9_-]{1,255}$/.test(eventId) ||
      !this.provider.verifyWebhook(rawBody, signature)) throw new ApiException(
      'PAYMENT_WEBHOOK_INVALID', 'Payment webhook rejected', 403);
    let parsed: unknown;
    try { parsed = JSON.parse(rawBody.toString('utf8')); }
    catch { throw new ApiException('PAYMENT_WEBHOOK_INVALID', 'Payment webhook rejected', 400); }
    const event = parsed as { event?: unknown; payload?: { payment?: { entity?: { id?: unknown } } } };
    if (!event || !['payment.authorized', 'payment.captured', 'payment.failed'].includes(
      String(event.event)))
      return { status: 'IGNORED', credited: false };
    if (
      typeof event.payload?.payment?.entity?.id !== 'string' ||
      !/^pay_[A-Za-z0-9]+$/.test(event.payload.payment.entity.id))
      throw new ApiException('PAYMENT_WEBHOOK_INVALID', 'Payment webhook rejected', 400);
    const paymentId = event.payload.payment.entity.id;
    await this.prisma.withPlatformTransaction(async tx => {
      const saved = await tx.paymentWebhookEvent.upsert({ where: {
        provider_provider_event_id: { provider: this.provider.key,
          provider_event_id: eventId } }, create: { provider: this.provider.key,
          provider_event_id: eventId, event_type: String(event.event),
          payload: { paymentId }, signature_verified: true,
          processing_status: 'RECEIVED', received_at: new Date() }, update: {} });
      const payload = saved.payload && typeof saved.payload === 'object' &&
        !Array.isArray(saved.payload) ? saved.payload as {
          paymentId?: unknown; resultStatus?: unknown; credited?: unknown;
          settled?: unknown } : {};
      if (saved.event_type !== event.event || payload.paymentId !== paymentId ||
        !saved.signature_verified) throw new ApiException('PAYMENT_WEBHOOK_CONFLICT',
        'Payment webhook identity conflict', 409);
      return saved.id;
    });
    // A signed, sanitized receipt is committed before the provider is called.
    return { status: 'RECEIVED', credited: false };
  }

  private async applyVerifiedPayment(payment: ProviderPayment) {
    const state = await this.prisma.withPlatformTransaction(async tx => {
      const order = await tx.providerOrder.findFirst({ where: {
        provider: this.provider.key, provider_order_id: payment.orderId },
        include: { payment_intent: true } });
      if (!order || !['WALLET_TOPUP', 'CHARGING', 'RESERVATION'].includes(
        order.payment_intent.purpose)) throw new ApiException(
        'PAYMENT_ORDER_NOT_FOUND', 'Payment order not found', 404);
      return { userId: order.user_id, intentId: order.payment_intent_id,
        purpose: order.payment_intent.purpose,
        order: { id: payment.orderId, amountMinor: Number(order.amount_minor),
          currency: order.currency } };
    });
    if (payment.amountMinor !== state.order.amountMinor ||
      payment.currency !== state.order.currency) throw new ApiException(
      'PAYMENT_PROVIDER_MISMATCH', 'Payment provider record mismatch', 409);
    return payment.status === 'captured'
      ? state.purpose === 'WALLET_TOPUP'
        ? await this.recordCapturedPayment(state.userId, state.intentId,
          state.order, payment)
        : await this.recordCapturedInvoicePayment(state.userId, state.intentId,
          state.order, payment)
      : payment.status === 'authorized'
        ? this.recordAuthorizedPayment(state.userId, state.intentId,
          state.order, payment)
        : payment.status === 'failed'
          ? this.recordFailedPayment(state.userId, state.intentId,
            state.order, payment)
          : { status: 'PENDING', credited: false };
  }

  async processPendingWebhooks(): Promise<{ inspected: number; unresolved: number }> {
    const due = await this.prisma.withPlatformTransaction(tx => tx.$queryRaw<
      Array<{ id: string; payment_id: string; event_type: string; attempt_count: number }>>`
      UPDATE payment_webhook_events e SET processing_status='PROCESSING',
        processing_lease_until=now()+interval '45 seconds',
        attempt_count=e.attempt_count+1, updated_at=now()
      FROM (SELECT id FROM payment_webhook_events
        WHERE processing_status IN ('RECEIVED','PROCESSING')
          AND next_attempt_at<=now()
          AND (processing_lease_until IS NULL OR processing_lease_until<now())
        ORDER BY next_attempt_at,id FOR UPDATE SKIP LOCKED LIMIT 20) due
      WHERE e.id=due.id
      RETURNING e.id,e.payload->>'paymentId' AS payment_id,e.event_type,e.attempt_count`);
    let unresolved = 0;
    for (const event of due) {
      try {
        const payment = await this.provider.fetchPayment(event.payment_id);
        if (payment.status === 'created' || payment.status === 'other')
          throw new Error('PAYMENT_PROVIDER_PENDING');
        if (event.event_type === 'payment.captured' && payment.status !== 'captured')
          throw new Error('PAYMENT_CAPTURE_PENDING');
        const result = await this.applyVerifiedPayment(payment);
        await this.prisma.withPlatformTransaction(tx => tx.paymentWebhookEvent.update({
          where: { id: event.id }, data: { processing_status: 'PROCESSED',
            processed_at: new Date(), processing_lease_until: null,
            last_error_code: null,
            payload: { paymentId: event.payment_id, resultStatus: result.status,
              credited: result.credited,
              settled: 'settled' in result && typeof result.settled === 'boolean'
                ? result.settled : null } } }));
      } catch {
        unresolved++;
        const delay = Math.min(3_600_000,
          5_000 * 2 ** Math.min(event.attempt_count, 9));
        await this.prisma.withPlatformTransaction(tx => tx.paymentWebhookEvent.update({
          where: { id: event.id }, data: { processing_status: 'RECEIVED',
            processing_lease_until: null,
            next_attempt_at: new Date(Date.now()+delay),
            last_error_code: 'PROVIDER_OR_SETTLEMENT_UNRESOLVED' } }));
      }
    }
    return { inspected: due.length, unresolved };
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
          existing.provider_order_id !== order.id || existing.currency !== order.currency ||
          (existing.status === 'CAPTURED' &&
            !existing.amount_captured.equals(intent.amount)) ||
          !['FAILED', 'AUTHORIZED', 'CAPTURED'].includes(existing.status))
          throw new ApiException('PAYMENT_PROVIDER_MISMATCH',
            'Payment provider record mismatch', 409);
        if (existing.status === 'CAPTURED') {
          const credited = Boolean(await tx.walletTransaction.findFirst({ where: {
            topup_payment_id: existing.id, status: 'POSTED' }, select: { id: true } }));
          return { status: credited ? 'CAPTURED' : 'RECONCILIATION_REQUIRED', credited };
        }
      }
      if (intent.status === 'CAPTURED') {
        const extra = existing ?? await tx.payment.create({ data: {
          payment_intent_id: intent.id, user_id: userId,
          provider: this.provider.key, provider_payment_id: payment.id,
          provider_order_id: order.id, currency: 'INR', status: 'AUTHORIZED',
          amount_authorized: intent.amount, amount_captured: 0,
          authorized_at: new Date() } });
        await this.recordUnallocatedCapture(tx, extra.id, userId,
          intent.amount, intent.currency, null);
        await tx.payment.update({ where: { id: extra.id }, data: {
          status: 'CAPTURED', amount_captured: intent.amount,
          failure_code: null, failure_message: null,
          captured_at: new Date() } });
        return { status: 'RECONCILIATION_REQUIRED', credited: false };
      }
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

  private recordCapturedInvoicePayment(userId: string, intentId: string,
    order: { id: string; amountMinor: number; currency: string }, payment: ProviderPayment) {
    return this.prisma.withPlatformTransaction(async tx => {
      await tx.$queryRaw`SELECT id FROM payment_intents WHERE id=${intentId}::uuid FOR UPDATE`;
      const intent = await tx.paymentIntent.findFirst({ where: { id: intentId,
        user_id: userId, purpose: { in: ['CHARGING', 'RESERVATION'] },
        currency: 'INR' }, include: { provider_orders: {
          where: { provider_order_id: order.id } } } });
      if (!intent?.invoice_id || intent.provider_orders.length !== 1 ||
        !intent.amount.equals(fromInrPaise(order.amountMinor)) ||
        payment.orderId !== order.id || payment.amountMinor !== order.amountMinor ||
        payment.currency !== order.currency) throw new ApiException(
        'PAYMENT_PROVIDER_MISMATCH', 'Payment provider record mismatch', 409);
      await tx.$queryRaw`SELECT id FROM invoices WHERE id=${intent.invoice_id}::uuid FOR UPDATE`;
      const invoice = await tx.invoice.findFirst({ where: { id: intent.invoice_id,
        user_id: userId, organization_id: intent.organization_id!,
        currency: intent.currency }, include: { invoice_settlements: {
          select: { amount_applied: true, payment_id: true } },
        credit_notes: { select: { amount: true } } } });
      if (!invoice || invoice.charging_session_id !== intent.charging_session_id ||
        invoice.reservation_id !== intent.reservation_id) throw new ApiException(
        'PAYMENT_PROVIDER_MISMATCH', 'Payment invoice source mismatch', 409);
      const existing = await tx.payment.findFirst({ where: { provider: this.provider.key,
        provider_payment_id: payment.id } });
      if (existing && (existing.payment_intent_id !== intent.id ||
        existing.provider_order_id !== order.id || existing.currency !== order.currency ||
        (existing.status === 'CAPTURED' &&
          !existing.amount_captured.equals(intent.amount)) ||
        !['FAILED', 'AUTHORIZED', 'CAPTURED'].includes(existing.status))) throw new ApiException(
        'PAYMENT_PROVIDER_MISMATCH', 'Payment provider record mismatch', 409);
      if (existing?.status === 'CAPTURED' && invoice.invoice_settlements.some(
        settlement => settlement.payment_id === existing.id))
        return { status: 'CAPTURED', credited: false, settled: true };
      if (intent.status === 'CAPTURED' && existing?.status !== 'CAPTURED') {
        const extra = existing ?? await tx.payment.create({ data: {
          payment_intent_id: intent.id, user_id: userId,
          provider: this.provider.key, provider_payment_id: payment.id,
          provider_order_id: order.id, currency: 'INR', status: 'AUTHORIZED',
          amount_authorized: intent.amount, amount_captured: 0,
          authorized_at: new Date() } });
        await this.recordUnallocatedCapture(tx, extra.id, userId,
          intent.amount, intent.currency, invoice.organization_id);
        await tx.payment.update({ where: { id: extra.id }, data: {
          status: 'CAPTURED', amount_captured: intent.amount,
          failure_code: null, failure_message: null,
          captured_at: new Date() } });
        await tx.providerOrder.update({ where: { id: intent.provider_orders[0]!.id },
          data: { status: 'PAID' } });
        return { status: 'RECONCILIATION_REQUIRED', credited: false, settled: false };
      }
      const captured = existing ? existing.status === 'CAPTURED' ? existing
        : await tx.payment.update({ where: { id: existing.id }, data: {
          status: 'CAPTURED', amount_authorized: intent.amount,
          amount_captured: intent.amount, failure_code: null, failure_message: null,
          authorized_at: new Date(), captured_at: new Date() } })
        : await tx.payment.create({ data: { payment_intent_id: intent.id,
          user_id: userId, provider: this.provider.key, provider_payment_id: payment.id,
          provider_order_id: order.id, currency: 'INR', status: 'CAPTURED',
          amount_authorized: intent.amount, amount_captured: intent.amount,
          authorized_at: new Date(), captured_at: new Date() } });
      let due = new Prisma.Decimal(invoice.grand_total);
      for (const settlement of invoice.invoice_settlements)
        due = due.minus(settlement.amount_applied);
      for (const note of invoice.credit_notes) due = due.minus(note.amount);
      const canAllocate = ['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) &&
        due.gte(intent.amount);
      const previouslyUnallocated = await tx.financialLedgerEntry.findFirst({
        where: { payment_id: captured.id, account_code: 'CUSTOMER_PAYMENT_UNALLOCATED' },
        select: { id: true } });
      const allCaptured = await tx.payment.findMany({ where: {
        payment_intent_id: intent.id, status: 'CAPTURED' },
        orderBy: [{ created_at: 'asc' }, { id: 'asc' }], select: { id: true } });
      const alreadyAllocated = invoice.invoice_settlements.some(settlement =>
        allCaptured.some(candidate => candidate.id === settlement.payment_id));
      const mayAllocate = canAllocate && !previouslyUnallocated && !alreadyAllocated &&
        allCaptured[0]?.id === captured.id;
      if (!mayAllocate) {
        if (!previouslyUnallocated) await this.recordUnallocatedCapture(tx,
          captured.id, userId, intent.amount, invoice.currency, invoice.organization_id);
        await tx.paymentIntent.update({ where: { id: intent.id },
          data: { status: 'CAPTURED' } });
        await tx.providerOrder.update({ where: { id: intent.provider_orders[0]!.id },
          data: { status: 'PAID' } });
        return { status: 'RECONCILIATION_REQUIRED', credited: false, settled: false };
      }
      await tx.invoiceSettlement.create({ data: { invoice_id: invoice.id,
        user_id: userId, payment_id: captured.id, amount_applied: intent.amount,
        currency: invoice.currency, applied_at: new Date(),
        idempotency_key: `provider:${captured.id}` } });
      const group = randomUUID();
      await tx.financialLedgerEntry.createMany({ data: [
        { transaction_group_id: group,
          account_code: previouslyUnallocated
            ? 'CUSTOMER_PAYMENT_UNALLOCATED' : 'PAYMENT_CLEARING',
          user_id: userId, organization_id: invoice.organization_id,
          payment_id: captured.id, debit_amount: intent.amount,
          credit_amount: 0, currency: invoice.currency, posted_at: new Date() },
        { transaction_group_id: group, account_code: 'INVOICE_RECEIVABLE',
          user_id: userId, organization_id: invoice.organization_id,
          payment_id: captured.id, debit_amount: 0,
          credit_amount: intent.amount, currency: invoice.currency,
          posted_at: new Date() },
      ] });
      await tx.invoice.update({ where: { id: invoice.id }, data: {
        status: intent.amount.equals(due) ? 'PAID' : 'PARTIALLY_PAID' } });
      await tx.paymentIntent.update({ where: { id: intent.id },
        data: { status: 'CAPTURED' } });
      await tx.providerOrder.update({ where: { id: intent.provider_orders[0]!.id },
        data: { status: 'PAID' } });
      return { status: 'CAPTURED', credited: false, settled: true };
    });
  }

  private async recordUnallocatedCapture(tx: Prisma.TransactionClient,
    paymentId: string, userId: string, amount: Prisma.Decimal,
    currency: string, organizationId: string | null) {
    const prior = await tx.financialLedgerEntry.findFirst({ where: {
      payment_id: paymentId, account_code: 'CUSTOMER_PAYMENT_UNALLOCATED' },
      select: { id: true } });
    if (prior) return;
    const group = randomUUID();
    await tx.financialLedgerEntry.createMany({ data: [
      { transaction_group_id: group, account_code: 'PAYMENT_CLEARING',
        user_id: userId, organization_id: organizationId,
        payment_id: paymentId, debit_amount: amount,
        credit_amount: 0, currency, posted_at: new Date() },
      { transaction_group_id: group, account_code: 'CUSTOMER_PAYMENT_UNALLOCATED',
        user_id: userId, organization_id: organizationId,
        payment_id: paymentId, debit_amount: 0,
        credit_amount: amount, currency, posted_at: new Date() },
    ] });
  }

  private recordFailedPayment(userId: string, intentId: string,
    order: { id: string; amountMinor: number; currency: string }, payment: ProviderPayment) {
    return this.prisma.withPlatformTransaction(async tx => {
      await tx.$queryRaw`SELECT id FROM payment_intents WHERE id=${intentId}::uuid FOR UPDATE`;
      const intent = await tx.paymentIntent.findFirst({ where: { id: intentId,
        user_id: userId, purpose: { in: ['WALLET_TOPUP', 'CHARGING', 'RESERVATION'] },
        currency: 'INR' },
        include: { provider_orders: { where: { provider_order_id: order.id } } } });
      if (!intent || intent.provider_orders.length !== 1 ||
        !intent.amount.equals(fromInrPaise(order.amountMinor)) ||
        payment.orderId !== order.id || payment.amountMinor !== order.amountMinor ||
        payment.currency !== order.currency) throw new ApiException(
        'PAYMENT_PROVIDER_MISMATCH', 'Payment provider record mismatch', 409);
      const existing = await tx.payment.findFirst({ where: { provider: this.provider.key,
        provider_payment_id: payment.id } });
      if (existing && (existing.payment_intent_id !== intent.id ||
        existing.provider_order_id !== order.id || existing.currency !== order.currency))
        throw new ApiException(
        'PAYMENT_PROVIDER_MISMATCH', 'Payment provider record mismatch', 409);
      if (intent.status === 'CAPTURED' || existing?.status === 'CAPTURED')
        return { status: intent.status === 'RECONCILIATION_REQUIRED'
          ? 'RECONCILIATION_REQUIRED' : 'CAPTURED',
          credited: intent.purpose === 'WALLET_TOPUP' && intent.status === 'CAPTURED',
          ...(intent.purpose === 'WALLET_TOPUP' ? {} : { settled: intent.status === 'CAPTURED' }) };
      if (!existing) await tx.payment.create({ data: { payment_intent_id: intent.id,
        user_id: userId, provider: this.provider.key, provider_payment_id: payment.id,
        provider_order_id: order.id, currency: 'INR', status: 'FAILED',
        amount_captured: 0, failure_code: 'PROVIDER_FAILED' } });
      else if (existing.status !== 'FAILED') await tx.payment.update({
        where: { id: existing.id }, data: { status: 'FAILED',
          failure_code: 'PROVIDER_FAILED' } });
      // Razorpay can authorize an individually failed attempt later, and an
      // order may accept a different attempt. Failure is not order expiry.
      return { status: 'FAILED', credited: false };
    });
  }

  private recordAuthorizedPayment(userId: string, intentId: string,
    order: { id: string; amountMinor: number; currency: string }, payment: ProviderPayment) {
    return this.prisma.withPlatformTransaction(async tx => {
      await tx.$queryRaw`SELECT id FROM payment_intents WHERE id=${intentId}::uuid FOR UPDATE`;
      const intent = await tx.paymentIntent.findFirst({ where: { id: intentId,
        user_id: userId, currency: order.currency }, include: { provider_orders: {
          where: { provider_order_id: order.id } } } });
      if (!intent || intent.provider_orders.length !== 1 ||
        !intent.amount.equals(fromInrPaise(order.amountMinor)))
        throw new ApiException('PAYMENT_PROVIDER_MISMATCH',
          'Payment provider record mismatch', 409);
      const existing = await tx.payment.findFirst({ where: { provider: this.provider.key,
        provider_payment_id: payment.id } });
      if (existing && (existing.payment_intent_id !== intent.id ||
        existing.provider_order_id !== order.id || existing.currency !== order.currency))
        throw new ApiException('PAYMENT_PROVIDER_MISMATCH',
          'Payment provider record mismatch', 409);
      if (existing?.status === 'CAPTURED') return { status: 'CAPTURED', credited: false };
      if (existing) await tx.payment.update({ where: { id: existing.id }, data: {
        status: 'AUTHORIZED', amount_authorized: intent.amount,
        authorized_at: new Date(), failure_code: null } });
      else await tx.payment.create({ data: { payment_intent_id: intent.id,
        user_id: userId, provider: this.provider.key,
        provider_payment_id: payment.id, provider_order_id: order.id,
        currency: order.currency, status: 'AUTHORIZED',
        amount_authorized: intent.amount, amount_captured: 0,
        authorized_at: new Date() } });
      if (intent.status === 'PENDING') await tx.paymentIntent.update({
        where: { id: intent.id }, data: { status: 'AUTHORIZED' } });
      return { status: 'AUTHORIZED', credited: false };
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
      if (await tx.paymentIntent.findFirst({ where: { invoice_id: invoice.id,
        status: { in: ['PENDING', 'AUTHORIZED', 'RECONCILIATION_REQUIRED'] } },
        select: { id: true } })) throw new ApiException('PAYMENT_INVOICE_PENDING',
        'An invoice payment is already pending', 409);
      const unallocated = await tx.$queryRaw<Array<{ pending: boolean }>>`
        SELECT EXISTS (
          SELECT 1 FROM financial_ledger_entries e
          JOIN payments p ON p.id=e.payment_id
          JOIN payment_intents pi ON pi.id=p.payment_intent_id
          WHERE pi.invoice_id=${invoice.id}::uuid
            AND e.account_code='CUSTOMER_PAYMENT_UNALLOCATED'
            AND NOT EXISTS (SELECT 1 FROM invoice_settlements s WHERE s.payment_id=p.id)
        ) AS pending`;
      if (unallocated[0]?.pending) throw new ApiException(
        'PAYMENT_UNALLOCATED_RECONCILIATION_REQUIRED',
        'Captured invoice payment requires reconciliation', 409);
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
        idempotency_key: `invoice:${invoiceId}:${createHash('sha256')
          .update(input.idempotencyKey).digest('hex')}`,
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
