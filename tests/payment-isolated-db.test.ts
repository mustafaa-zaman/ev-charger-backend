import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import Razorpay from 'razorpay';
import { Prisma } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { ApiException } from '../src/common/api-exception.js';
import { PaymentCheckoutService } from '../src/modules/payments/payment-checkout.service.js';
import { PaymentsService } from '../src/modules/payments/payments.service.js';
import { ProviderOrderError, ProviderTemporaryError, type PaymentProvider, type ProviderOrder, type ProviderPayment,
  type ProviderRefund } from '../src/modules/payments/payment-provider.js';
import { RazorpayAdapter } from '../src/modules/payments/razorpay.adapter.js';
import { InvoicesService } from '../src/modules/invoices/invoices.service.js';
import { invoiceDocumentSelect, invoicePdfData } from '../src/modules/invoices/invoice-document.js';
import { renderInvoicePdf } from '../src/modules/invoices/invoice-pdf.js';
import { ReservationsService } from '../src/modules/reservations/reservations.service.js';
import { OcppAdmissionState } from '../src/modules/ocpp/ocpp-admission-state.js';
import { OcppCommandOutbox } from '../src/modules/ocpp/ocpp-command-outbox.service.js';
import { UsersService } from '../src/modules/users/users.service.js';

const ownerUrl = process.env.PAYMENT_VERIFY_DATABASE_URL;
if (!ownerUrl || new URL(ownerUrl).hostname !== '127.0.0.1' ||
  new URL(ownerUrl).pathname !== '/ev_payment_test')
  throw new Error('PAYMENT_VERIFY_DATABASE_URL must point to the isolated ev_payment_test database');

test('isolated Postgres payment, wallet, invoice, webhook and isolation flow', async () => {
  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  const prisma = new PrismaService();
  const service = new PaymentCheckoutService(prisma);
  const histories = new PaymentsService(prisma);
  const orders = new Map<string, ProviderOrder>();
  const providerPayments = new Map<string, ProviderPayment>();
  const providerRefunds = new Map<string, ProviderRefund>();
  let created = 0;
  const runId = randomUUID().replace(/-/g, '');
  const providerKey = `RZP_${runId.slice(0, 16)}`;
  let ambiguous = false;
  let ambiguousNoOrder = false;
  let definitive = false;
  const adapter: PaymentProvider = {
    key: providerKey, checkoutKey: 'rzp_test_public', mode: 'test', currency: 'INR',
    supportsCurrency: currency => currency === 'INR',
    toMinor: amount => {
      const units = amount.mul(100);
      if (!units.isInteger() || !Number.isSafeInteger(units.toNumber()) || units.lt(100))
        throw new ApiException('PAYMENT_AMOUNT_UNSUPPORTED', 'Unsupported mock amount', 409);
      return units.toNumber();
    },
    fromMinor: units => new Prisma.Decimal(units).div(100),
    parseWebhook: payload => {
      const event = String(payload.event ?? '');
      const kind: 'payment' | 'refund' | 'ignored' = event.startsWith('payment.') ? 'payment' :
        event.startsWith('refund.') ? 'refund' : 'ignored';
      const entity = (payload.payload as Record<string, { entity?: { id?: unknown } }> | undefined)
        ?.[kind]?.entity;
      return { event, kind, providerId: typeof entity?.id === 'string' ? entity.id : undefined };
    },
    createOrder: async input => {
      created++;
      if (definitive) { definitive = false; throw new ProviderOrderError(true); }
      if (ambiguousNoOrder) { ambiguousNoOrder = false; throw new ProviderOrderError(false); }
      const order = { id: `order_${runId}${created}`, ...input, status: 'created' };
      orders.set(order.id, order);
      if (ambiguous) { ambiguous = false; throw new Error('lost response'); }
      return order;
    },
    findOrdersByReceipt: async receipt => [...orders.values()].filter(row => row.receipt === receipt),
    fetchOrderState: async id => {
      const payments = [...providerPayments.values()].filter(row => row.orderId === id);
      const existing = orders.get(id)!;
      return { order: { ...existing, status: payments.some(row =>
        row.status === 'CAPTURED' || row.status === 'REFUNDED_CAPTURED') ?
        'paid' : payments.length ? 'attempted' : 'created' }, payments };
    },
    fetchPayment: async id => providerPayments.get(id)!,
    capturePayment: async id => { const payment = providerPayments.get(id)!;
      payment.status = 'CAPTURED'; return payment; },
    fetchRefund: async id => providerRefunds.get(id)!,
    verifyCheckout: (orderId, paymentId, signature) => signature ===
      createHmac('sha256', 'checkout').update(`${orderId}|${paymentId}`).digest('hex'),
    verifyWebhook: (_raw, signature) => signature === 'valid',
  };
  (service as unknown as { active: PaymentProvider }).active = adapter;
  const userId = randomUUID(), otherUserId = randomUUID();
  try {
    await owner.query(`INSERT INTO users(id,first_name,email,status) VALUES
      ($1,'Pay',$3,'ACTIVE'),
      ($2,'Other',$4,'ACTIVE')`, [userId, otherUserId,
      `pay-${userId}@example.test`, `other-pay-${otherUserId}@example.test`]);
    const request = { purpose: 'WALLET_TOPUP' as const, amount: '500.00', currency: 'INR',
      idempotencyKey: randomUUID() };
    await assert.rejects(service.initiate(userId, { ...request, amount: '0.99' }),
      (error: { code?: string }) => error.code === 'PAYMENT_AMOUNT_INVALID');
    const topup = await service.initiate(userId, request);
    assert.equal(topup.checkout.amount, 50000);
    assert.equal((await service.initiate(userId, request)).checkout.order_id, topup.checkout.order_id);
    assert.equal(created, 1);
    await assert.rejects(service.initiate(userId, { ...request, amount: '400.00' }),
      (error: { code?: string }) => error.code === 'IDEMPOTENCY_CONFLICT');
    const failed = { id: `pay_failed${runId}`, orderId: topup.checkout.order_id,
      amountMinor: 50000, currency: 'INR', status: 'FAILED' as const };
    const captured = { ...failed, id: `pay_captured${runId}`, status: 'CAPTURED' as const };
    providerPayments.set(failed.id, failed);
    providerPayments.set(captured.id, captured);
    assert.equal((await service.applyPayment(failed)).status, 'FAILED');
    await assert.rejects(service.applyPayment({ ...captured, amountMinor: 49900 }),
      (error: { code?: string }) => error.code === 'PAYMENT_PROVIDER_MISMATCH');
    await assert.rejects(service.applyPayment({ ...captured, currency: 'USD' }),
      (error: { code?: string }) => error.code === 'PAYMENT_PROVIDER_MISMATCH');
    const transactionBeforeInitiateRace = prisma.withPaymentTransaction.bind(prisma);
    let initiateLocked!: () => void, releaseInitiate!: () => void;
    const initiated = new Promise<void>(resolve => { initiateLocked = resolve; });
    const initiateGate = new Promise<void>(resolve => { releaseInitiate = resolve; });
    let holdInitiate = true;
    prisma.withPaymentTransaction = async <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) =>
      transactionBeforeInitiateRace(async tx => {
        const result = await work(tx);
        if (holdInitiate) { initiateLocked(); await initiateGate; }
        return result;
      });
    try {
      const initiating = service.initiate(userId, request);
      await initiated;
      holdInitiate = false;
      const applying = service.applyPayment(captured);
      const appliedWhileInitiating = await Promise.race([applying,
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error('Payment application waited behind the user lock')), 3000))]);
      assert.equal(appliedWhileInitiating.status, 'CAPTURED');
      releaseInitiate();
      const [newCheckout, applied] = await Promise.all([initiating, applying]);
      assert.equal(newCheckout.checkout.amount, 50000);
      assert.equal(applied.status, 'CAPTURED');
      assert.equal((await owner.query(`SELECT count(*)::int AS credits FROM wallet_transactions
        WHERE user_id=$1 AND transaction_type='TOPUP' AND status='POSTED'`,
      [userId])).rows[0]?.credits, 1);
    } finally {
      releaseInitiate();
      prisma.withPaymentTransaction = transactionBeforeInitiateRace;
    }
    const simultaneous = await Promise.all([service.applyPayment(captured), service.applyPayment(captured)]);
    assert.deepEqual(simultaneous.map(result => result.status), ['CAPTURED', 'CAPTURED']);
    assert.equal((await service.applyPayment({ ...captured, status: 'FAILED' })).status, 'CAPTURED');
    const walletState = await owner.query(`SELECT w.balance_cached::text AS balance,
      (SELECT count(*)::int FROM wallet_transactions wt WHERE wt.wallet_id=w.id
       AND wt.transaction_type='TOPUP' AND wt.status='POSTED') AS credits
      FROM wallets w WHERE w.user_id=$1`, [userId]);
    assert.equal(walletState.rows[0]?.balance, '500.000000');
    assert.equal(walletState.rows[0]?.credits, 1);
    const attempts = await owner.query(`SELECT count(*)::int AS count FROM payments
      WHERE payment_intent_id=$1 AND provider_payment_id IS NOT NULL`, [topup.paymentIntentId]);
    assert.equal(attempts.rows[0]?.count, 2);
    const appRole = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await appRole.connect();
    try {
      for (const context of [{ admin: 'true', user: '' },
        { admin: 'false', user: userId }, { admin: 'false', user: otherUserId }]) {
        await appRole.query('BEGIN');
        await appRole.query(`SELECT set_config('app.is_platform_admin',$1,true),
          set_config('app.user_id',$2,true)`, [context.admin, context.user]);
        await assert.rejects(appRole.query(`INSERT INTO payments(id,payment_intent_id,user_id,
          provider,currency,status) VALUES($1,$2,$3,$4,'INR','PENDING')`,
        [randomUUID(), topup.paymentIntentId, userId, providerKey]), /row-level security policy/);
        await appRole.query('ROLLBACK');
      }
    } finally { await appRole.end(); }
    await assert.rejects(service.confirm(otherUserId, { paymentId: topup.paymentId,
      orderId: topup.checkout.order_id, providerPaymentId: captured.id,
      signature: createHmac('sha256','checkout').update(`${topup.checkout.order_id}|${captured.id}`).digest('hex') }),
    (error: { code?: string }) => error.code === 'PAYMENT_NOT_FOUND');
    await assert.rejects(service.confirm(userId, { paymentId: topup.paymentId,
      orderId: topup.checkout.order_id, providerPaymentId: captured.id, signature: 'bad' }),
    (error: { code?: string }) => error.code === 'PAYMENT_SIGNATURE_INVALID');
    const validSignature = createHmac('sha256','checkout')
      .update(`${topup.checkout.order_id}|${captured.id}`).digest('hex');
    const providerFetchBeforeOutage = adapter.fetchPayment;
    adapter.fetchPayment = async () => { throw new ProviderTemporaryError(); };
    await assert.rejects(service.confirm(userId, { paymentId: topup.paymentId,
      orderId: topup.checkout.order_id, providerPaymentId: captured.id, signature: validSignature }),
    (error: { code?: string; getStatus?: () => number }) =>
      error.code === 'PAYMENT_PROVIDER_UNAVAILABLE' && error.getStatus?.() === 503);
    adapter.fetchPayment = providerFetchBeforeOutage;
    const providerStateBeforeOutage = adapter.fetchOrderState;
    adapter.fetchOrderState = async () => { throw new ProviderTemporaryError(); };
    await assert.rejects(service.confirm(userId, { paymentId: topup.paymentId }),
      (error: { code?: string; getStatus?: () => number }) =>
        error.code === 'PAYMENT_PROVIDER_UNAVAILABLE' && error.getStatus?.() === 503);
    adapter.fetchOrderState = providerStateBeforeOutage;
    const webhook = Buffer.from(JSON.stringify({ event: 'payment.captured',
      payload: { payment: { entity: { id: captured.id } } } }));
    await assert.rejects(service.webhook(webhook, 'invalid', 'event_bad'),
      (error: { code?: string }) => error.code === 'PAYMENT_SIGNATURE_INVALID');
    await service.webhook(webhook, 'valid', `event_${runId}`);
    await service.webhook(webhook, 'valid', `event_${runId}`);
    await service.processPendingEvents();
    const eventCount = await owner.query(`SELECT count(*)::int AS count FROM payment_webhook_events
      WHERE provider_event_id=$1`, [`event_${runId}`]);
    assert.equal(eventCount.rows[0]?.count, 1);
    const originalTransaction = prisma.withPaymentTransaction.bind(prisma);
    let idleTransactions = 0;
    (prisma as unknown as { withPaymentTransaction: unknown }).withPaymentTransaction =
      (async (work: Parameters<typeof originalTransaction>[0]) => {
        idleTransactions++;
        return originalTransaction(work);
      }) as typeof prisma.withPaymentTransaction;
    await service.processPendingEvents();
    (prisma as unknown as { withPaymentTransaction: unknown }).withPaymentTransaction =
      originalTransaction;
    assert.equal(idleTransactions, 1, 'Idle webhook drain uses one payment transaction');
    const unknownId = `pay_unknown${runId}`;
    providerPayments.set(unknownId, { id: unknownId, orderId: `order_unknown${runId}`,
      amountMinor: 50000, currency: 'INR', status: 'CAPTURED' });
    const unknownEventId = `event_unknown${runId}`;
    await service.webhook(Buffer.from(JSON.stringify({ event: 'payment.captured',
      payload: { payment: { entity: { id: unknownId } } } })), 'valid', unknownEventId);
    await service.processPendingEvents();
    const unknownState = await owner.query(`SELECT processing_status FROM payment_webhook_events
      WHERE provider_event_id=$1`, [unknownEventId]);
    assert.equal(unknownState.rows[0]?.processing_status, 'NEEDS_REVIEW');
    const retryEventId = `event_retry${runId}`;
    const originalFetch = adapter.fetchPayment;
    let providerCalls = 0;
    adapter.fetchPayment = async () => { providerCalls++; throw new Error('temporary provider outage'); };
    await service.webhook(webhook, 'valid', retryEventId);
    await service.processPendingEvents();
    const pendingEvent = await owner.query(`SELECT processing_status FROM payment_webhook_events
      WHERE provider_event_id=$1`, [retryEventId]);
    assert.equal(pendingEvent.rows[0]?.processing_status, 'RETRY_1');
    await service.processPendingEvents();
    assert.equal(providerCalls, 1, 'Retry cooldown must avoid repeated provider calls');
    adapter.fetchPayment = originalFetch;
    await owner.query(`UPDATE payment_webhook_events SET updated_at=now()-interval '31 seconds'
      WHERE provider_event_id=$1`, [retryEventId]);
    await service.processPendingEvents();
    const retriedEvent = await owner.query(`SELECT processing_status FROM payment_webhook_events
      WHERE provider_event_id=$1`, [retryEventId]);
    assert.equal(retriedEvent.rows[0]?.processing_status, 'PROCESSED');
    const exhaustedId = `event_exhausted${runId}`;
    adapter.fetchPayment = async () => { providerCalls++; throw new Error('provider outage'); };
    await service.webhook(webhook, 'valid', exhaustedId);
    const beforeExhausted = providerCalls;
    for (let attempt = 1; attempt <= 6; attempt++) {
      if (attempt > 1) await owner.query(`UPDATE payment_webhook_events
        SET updated_at=now()-interval '31 seconds' WHERE provider_event_id=$1`, [exhaustedId]);
      await service.processPendingEvents();
      const state = await owner.query(`SELECT processing_status FROM payment_webhook_events
        WHERE provider_event_id=$1`, [exhaustedId]);
      assert.equal(state.rows[0]?.processing_status,
        attempt === 6 ? 'NEEDS_REVIEW' : `RETRY_${attempt}`);
    }
    assert.equal(providerCalls - beforeExhausted, 6);
    await service.processPendingEvents();
    assert.equal(providerCalls - beforeExhausted, 6, 'Exhausted events need operator review');
    adapter.fetchPayment = originalFetch;
    const staleLeaseId = `event_stale${runId}`;
    await service.webhook(webhook, 'valid', staleLeaseId);
    await owner.query(`UPDATE payment_webhook_events SET processing_status='PROCESSING_6',
      updated_at=now()-interval '61 seconds' WHERE provider_event_id=$1`, [staleLeaseId]);
    await service.processPendingEvents();
    const staleLease = await owner.query(`SELECT processing_status, processed_at IS NOT NULL AS reviewed
      FROM payment_webhook_events WHERE provider_event_id=$1`, [staleLeaseId]);
    assert.equal(staleLease.rows[0]?.processing_status, 'NEEDS_REVIEW');
    assert.equal(staleLease.rows[0]?.reviewed, true);
    const resumableLeaseId = `event_resumable${runId}`;
    await service.webhook(webhook, 'valid', resumableLeaseId);
    await owner.query(`UPDATE payment_webhook_events SET processing_status='PROCESSING_2',
      updated_at=now()-interval '61 seconds' WHERE provider_event_id=$1`, [resumableLeaseId]);
    await service.processPendingEvents();
    const cooledLease = await owner.query(`SELECT processing_status FROM payment_webhook_events
      WHERE provider_event_id=$1`, [resumableLeaseId]);
    assert.equal(cooledLease.rows[0]?.processing_status, 'RETRY_2');
    await owner.query(`UPDATE payment_webhook_events SET updated_at=now()-interval '31 seconds'
      WHERE provider_event_id=$1`, [resumableLeaseId]);
    await service.processPendingEvents();
    const resumedLease = await owner.query(`SELECT processing_status FROM payment_webhook_events
      WHERE provider_event_id=$1`, [resumableLeaseId]);
    assert.equal(resumedLease.rows[0]?.processing_status, 'PROCESSED');
    const supersededEventId = `event_superseded${runId}`;
    await service.webhook(webhook, 'valid', supersededEventId);
    const fetchBeforeSuperseded = adapter.fetchPayment;
    let firstFetchStarted!: () => void, releaseFirstFetch!: () => void;
    const firstFetchReady = new Promise<void>(resolve => { firstFetchStarted = resolve; });
    const firstFetchGate = new Promise<void>(resolve => { releaseFirstFetch = resolve; });
    let heldFirstFetch = false;
    let expiredFetchFailed = false;
    adapter.fetchPayment = async id => {
      if (!heldFirstFetch && id === captured.id) {
        heldFirstFetch = true;
        firstFetchStarted();
        await firstFetchGate;
        expiredFetchFailed = true;
        throw new Error('Expired worker failed after its claim was replaced');
      }
      return fetchBeforeSuperseded(id);
    };
    const oldDrain = service.processPendingEvents();
    await firstFetchReady;
    await owner.query(`UPDATE payment_webhook_events
      SET processing_status='RETRY_1',updated_at=now()-interval '31 seconds'
      WHERE provider_event_id=$1`, [supersededEventId]);
    const newerWorker = new PaymentCheckoutService(prisma);
    (newerWorker as unknown as { active: PaymentProvider }).active = adapter;
    await newerWorker.processPendingEvents();
    const newerResult = await owner.query(`SELECT processing_status FROM payment_webhook_events
      WHERE provider_event_id=$1`, [supersededEventId]);
    assert.equal(newerResult.rows[0]?.processing_status, 'PROCESSED',
      'The newer worker must persist success before the old worker fails');
    releaseFirstFetch();
    await oldDrain;
    assert.equal(expiredFetchFailed, true);
    adapter.fetchPayment = fetchBeforeSuperseded;
    const superseded = await owner.query(`SELECT processing_status FROM payment_webhook_events
      WHERE provider_event_id=$1`, [supersededEventId]);
    assert.equal(superseded.rows[0]?.processing_status, 'PROCESSED',
      'An expired worker must not replace the newer successful result');
    const databaseRetryId = `event_db_retry${runId}`;
    await service.webhook(webhook, 'valid', databaseRetryId);
    const originalPaymentTransaction = prisma.withPaymentTransaction.bind(prisma);
    (prisma as unknown as { withPaymentTransaction: unknown }).withPaymentTransaction = async () => {
      throw new Error('temporary database outage');
    };
    try { await service.processPendingEvents(); }
    finally {
      (prisma as unknown as { withPaymentTransaction: unknown }).withPaymentTransaction = originalPaymentTransaction;
    }
    const dbPending = await owner.query(`SELECT processing_status FROM payment_webhook_events
      WHERE provider_event_id=$1`, [databaseRetryId]);
    assert.equal(dbPending.rows[0]?.processing_status, 'RECEIVED');
    await service.processPendingEvents();
    const dbRecovered = await owner.query(`SELECT processing_status FROM payment_webhook_events
      WHERE provider_event_id=$1`, [databaseRetryId]);
    assert.equal(dbRecovered.rows[0]?.processing_status, 'PROCESSED');
    const fetchBeforePoison = adapter.fetchPayment;
    adapter.fetchPayment = async id => {
      if (id.startsWith('pay_poison')) throw new Error('provider still unavailable');
      return fetchBeforePoison(id);
    };
    for (let index = 0; index < 20; index++) {
      await service.webhook(Buffer.from(JSON.stringify({ event: 'payment.captured',
        payload: { payment: { entity: { id: `pay_poison${runId}${index}` } } } })),
      'valid', `event_poison${runId}${index}`);
    }
    const fairEventId = `event_fair${runId}`;
    await service.webhook(webhook, 'valid', fairEventId);
    await service.processPendingEvents();
    await service.processPendingEvents();
    adapter.fetchPayment = fetchBeforePoison;
    const fairEvent = await owner.query(`SELECT processing_status FROM payment_webhook_events
      WHERE provider_event_id=$1`, [fairEventId]);
    assert.equal(fairEvent.rows[0]?.processing_status, 'PROCESSED');
    adapter.fetchPayment = async id => id.startsWith('pay_poison') ? {
      id, orderId: `order_unknown${runId}`, amountMinor: 50000,
      currency: 'INR', status: 'FAILED' } : fetchBeforePoison(id);
    await owner.query(`UPDATE payment_webhook_events SET updated_at=now()-interval '31 seconds'
      WHERE provider=$1 AND processing_status='RETRY_1'`, [providerKey]);
    await service.processPendingEvents();
    await service.processPendingEvents();
    adapter.fetchPayment = fetchBeforePoison;
    assert.equal((await service.confirm(userId, { paymentId: topup.paymentId })).status, 'CAPTURED');
    const afterRefresh = await owner.query(`SELECT count(*)::int AS credits FROM wallet_transactions
      WHERE user_id=$1 AND transaction_type='TOPUP' AND status='POSTED'`, [userId]);
    assert.equal(afterRefresh.rows[0]?.credits, 1);
    ambiguous = true;
    const ambiguousRequest = { ...request, amount: '12.00', idempotencyKey: randomUUID() };
    const recovered = await service.initiate(userId, ambiguousRequest);
    assert.equal(recovered.checkout.amount, 1200);
    assert.equal(created, 2);
    const concurrentRequest = { ...request, amount: '25.00', idempotencyKey: randomUUID() };
    const concurrent = await Promise.all([service.initiate(userId, concurrentRequest),
      service.initiate(userId, concurrentRequest)]);
    assert.equal(concurrent[0]!.checkout.order_id, concurrent[1]!.checkout.order_id);
    assert.equal(created, 3);
    const uncertainCheckout = await service.initiate(userId, { purpose: 'WALLET_TOPUP',
      amount: '1.00', currency: 'INR', idempotencyKey: randomUUID() });
    const uncertainPayment = { id: `pay_uncertain${runId}`,
      orderId: uncertainCheckout.checkout.order_id, amountMinor: 100,
      currency: 'INR', status: 'AUTHORIZED' as const };
    const captureBeforeOutage = adapter.capturePayment;
    let captureAttempts = 0;
    adapter.capturePayment = async () => { captureAttempts++; throw new Error('Capture response lost'); };
    adapter.fetchPayment = async () => { throw new ProviderTemporaryError(); };
    await assert.rejects(service.applyPayment(uncertainPayment),
      (error: { code?: string; getStatus?: () => number }) =>
        error.code === 'PAYMENT_PROVIDER_UNAVAILABLE' && error.getStatus?.() === 503);
    assert.equal(captureAttempts, 1, 'Ambiguous capture must not be retried blindly');
    adapter.capturePayment = captureBeforeOutage;
    adapter.fetchPayment = providerFetchBeforeOutage;
    const uncertainState = await owner.query(`SELECT status FROM payment_intents WHERE id=$1`,
      [uncertainCheckout.paymentIntentId]);
    assert.equal(uncertainState.rows[0]?.status, 'AUTHORIZED');
    definitive = true;
    await assert.rejects(service.initiate(userId, { ...request, amount: '30.00',
      idempotencyKey: randomUUID() }), (error: { code?: string }) => error.code === 'PAYMENT_ORDER_REJECTED');
    const afterRejection = await service.initiate(userId, { ...request, amount: '30.00',
      idempotencyKey: randomUUID() });
    assert.equal(afterRejection.checkout.amount, 3000);
    ambiguousNoOrder = true;
    const lostRequest = { ...request, amount: '31.00', idempotencyKey: randomUUID() };
    await assert.rejects(service.initiate(userId, lostRequest),
      (error: { code?: string }) => error.code === 'PAYMENT_ORDER_UNRESOLVED');
    await owner.query(`UPDATE payments SET updated_at=now()-interval '3 minutes'
      WHERE payment_intent_id=(SELECT id FROM payment_intents WHERE user_id=$1 AND idempotency_key=$2)`,
    [userId, lostRequest.idempotencyKey]);
    await assert.rejects(service.initiate(userId, lostRequest),
      (error: { code?: string }) => error.code === 'PAYMENT_ORDER_REJECTED');
    const retired = await owner.query(`SELECT p.provider_order_id, pi.status
      FROM payment_intents pi JOIN payments p ON p.payment_intent_id=pi.id
      WHERE pi.user_id=$1 AND pi.idempotency_key=$2 AND p.provider_payment_id IS NULL`,
    [userId, lostRequest.idempotencyKey]);
    assert.equal(retired.rows[0]?.provider_order_id, null);
    assert.equal(retired.rows[0]?.status, 'FAILED');
    const renewed = await service.initiate(userId, { ...lostRequest, idempotencyKey: randomUUID() });
    assert.equal(renewed.checkout.amount, 3100);
    ambiguousNoOrder = true;
    const raceRequest = { ...request, amount: '32.00', idempotencyKey: randomUUID() };
    await assert.rejects(service.initiate(userId, raceRequest),
      (error: { code?: string }) => error.code === 'PAYMENT_ORDER_UNRESOLVED');
    const raceIntent = await owner.query(`SELECT pi.id, p.id AS marker_id FROM payment_intents pi
      JOIN payments p ON p.payment_intent_id=pi.id AND p.provider_payment_id IS NULL
      WHERE pi.user_id=$1 AND pi.idempotency_key=$2`, [userId, raceRequest.idempotencyKey]);
    const raceIntentId = raceIntent.rows[0]?.id as string;
    await owner.query(`UPDATE payments SET updated_at=now()-interval '3 minutes' WHERE id=$1`,
      [raceIntent.rows[0]?.marker_id]);
    const originalReceiptSearch = adapter.findOrdersByReceipt;
    let searchStarted!: () => void, releaseSearch!: () => void;
    const firstSearch = new Promise<void>(resolve => { searchStarted = resolve; });
    const searchGate = new Promise<void>(resolve => { releaseSearch = resolve; });
    let gated = false;
    adapter.findOrdersByReceipt = async receipt => {
      if (receipt === raceIntentId && !gated) {
        gated = true;
        searchStarted();
        await searchGate;
        return [];
      }
      return originalReceiptSearch(receipt);
    };
    const retiring = service.initiate(userId, raceRequest);
    await firstSearch;
    const savedOrder = { id: `order_saved${runId}`, amountMinor: 3200,
      currency: 'INR', receipt: raceIntentId, status: 'created' };
    orders.set(savedOrder.id, savedOrder);
    const recoveredRace = await service.initiate(userId, raceRequest);
    assert.equal(recoveredRace.checkout.order_id, savedOrder.id);
    releaseSearch();
    await assert.rejects(retiring,
      (error: { code?: string }) => error.code === 'PAYMENT_ORDER_UNRESOLVED');
    adapter.findOrdersByReceipt = originalReceiptSearch;
    const raceState = await owner.query(`SELECT pi.status, p.status AS marker_status,
      p.provider_order_id FROM payment_intents pi JOIN payments p ON p.payment_intent_id=pi.id
      WHERE pi.id=$1 AND p.provider_payment_id IS NULL`, [raceIntentId]);
    assert.equal(raceState.rows[0]?.status, 'PENDING');
    assert.equal(raceState.rows[0]?.marker_status, 'REQUIRES_ACTION');
    assert.equal(raceState.rows[0]?.provider_order_id, savedOrder.id);

    const orgId = randomUUID(), stationId = randomUUID(), deviceId = randomUUID();
    const evseId = randomUUID(), connectorId = randomUUID(), sessionId = randomUUID();
    const invoiceId = randomUUID(), secondSessionId = randomUUID(), secondInvoiceId = randomUUID();
    const changedSessionId = randomUUID(), changedInvoiceId = randomUUID();
    const racingSessionId = randomUUID(), racingInvoiceId = randomUUID();
    const walletSessionId = randomUUID(), walletInvoiceId = randomUUID();
    const voidSessionId = randomUUID(), voidInvoiceId = randomUUID();
    const providerSessionId = randomUUID(), providerInvoiceId = randomUUID();
    const fractionalSessionId = randomUUID(), fractionalInvoiceId = randomUUID();
    const failedSessionId = randomUUID(), failedInvoiceId = randomUUID();
    const fullRefundSessionId = randomUUID(), fullRefundInvoiceId = randomUUID();
    const partialRefundSessionId = randomUUID(), partialRefundInvoiceId = randomUUID();
    const fallbackRefundSessionId = randomUUID(), fallbackRefundInvoiceId = randomUUID();
    const gateSessionId = randomUUID(), gateInvoiceId = randomUUID();
    const noOrderSessionId = randomUUID(), noOrderInvoiceId = randomUUID();
    const inFlightSessionId = randomUUID(), inFlightInvoiceId = randomUUID();
    const atomicSessionId = randomUUID(), atomicInvoiceId = randomUUID();
    const smallSessionId = randomUUID(), smallInvoiceId = randomUUID();
    const receiptSessionId = randomUUID(), receiptInvoiceId = randomUUID();
    const publishSessionId = randomUUID(), publishInvoiceId = randomUUID();
    const creditedSessionId = randomUUID(), creditedInvoiceId = randomUUID();
    const currencySessionId = randomUUID(), currencyInvoiceId = randomUUID();
    const competingSessions = [randomUUID(), randomUUID()];
    const competingInvoices = [randomUUID(), randomUUID()];
    await owner.query(`INSERT INTO organizations(id,name,slug,country_code,default_currency,
      default_timezone,status) VALUES($1,'Payment fixture',$2,'IN','INR',
      'Asia/Kolkata','ACTIVE')`, [orgId, `payment-fixture-${orgId.slice(0,8)}`]);
    await owner.query(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,
      country_code,latitude,longitude,timezone,status,opening_type)
      VALUES($1,$2,'Payment station',$3,'Street','Delhi','IN',28.6,77.2,
      'Asia/Kolkata','ACTIVE','24_HOURS')`, [stationId, orgId, `payment-station-${stationId.slice(0,8)}`]);
    await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,
      protocol_version,charge_point_identity,connection_status)
      VALUES($1,$2,$3,'1.6J',$4,'DISCONNECTED')`,
      [deviceId, orgId, stationId, `payment-fixture-cp-${deviceId.slice(0,8)}`]);
    await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,
      evse_uid,status) VALUES($1,$2,$3,$4,'1','AVAILABLE')`, [evseId, orgId, stationId, deviceId]);
    await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,
      evse_id,connector_number,connector_standard,power_type,current_status)
      VALUES($1,$2,$3,$4,$5,1,'CCS2','DC','AVAILABLE')`,
      [connectorId, orgId, stationId, deviceId, evseId]);
    for (const [session, invoice, number, value] of [
      [sessionId, invoiceId, 'PAY-1', '7.00'],
      [secondSessionId, secondInvoiceId, 'PAY-2', '5.00'],
      [changedSessionId, changedInvoiceId, 'PAY-3', '4.00'],
      [racingSessionId, racingInvoiceId, 'PAY-4', '6.00'],
      [walletSessionId, walletInvoiceId, 'PAY-5', '5.00'],
      [voidSessionId, voidInvoiceId, 'PAY-6', '3.00'],
      [providerSessionId, providerInvoiceId, 'PAY-7', '5.00'],
      [fractionalSessionId, fractionalInvoiceId, 'PAY-8', '2.123456'],
      [failedSessionId, failedInvoiceId, 'PAY-9', '1.00'],
      [fullRefundSessionId, fullRefundInvoiceId, 'PAY-17', '2.00'],
      [partialRefundSessionId, partialRefundInvoiceId, 'PAY-18', '2.00'],
      [fallbackRefundSessionId, fallbackRefundInvoiceId, 'PAY-19', '2.00'],
      [gateSessionId, gateInvoiceId, 'PAY-10', '6.00'],
      [noOrderSessionId, noOrderInvoiceId, 'PAY-11', '2.00'],
      [inFlightSessionId, inFlightInvoiceId, 'PAY-12', '2.00'],
      [atomicSessionId, atomicInvoiceId, 'PAY-13', '2.00'],
      [smallSessionId, smallInvoiceId, 'PAY-14', '0.50'],
      [receiptSessionId, receiptInvoiceId, 'PAY-15', '2.00'],
      [publishSessionId, publishInvoiceId, 'PAY-16', '2.00'],
      [creditedSessionId, creditedInvoiceId, 'PAY-20', '2.00'],
      [currencySessionId, currencyInvoiceId, 'PAY-23', '2.00'],
      [competingSessions[0], competingInvoices[0], 'PAY-21', '300.00'],
      [competingSessions[1], competingInvoices[1], 'PAY-22', '300.00'],
    ]) {
      await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
        charging_device_id,evse_id,connector_id,status,start_source)
        VALUES($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP')`,
        [session, orgId, userId, stationId, deviceId, evseId, connectorId]);
      await owner.query(`INSERT INTO invoices(id,organization_id,user_id,charging_session_id,
        invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
        VALUES($1,$2,$3,$4,$5,'INR',$6,0,$6,'ISSUED','{}',now())`,
        [invoice, orgId, userId, session, number, value]);
    }
    const closureUserId = randomUUID(), closureSessionId = randomUUID(), closureInvoiceId = randomUUID();
    await owner.query(`INSERT INTO users(id,first_name,email,status) VALUES
      ($1,'Closure',$2,'ACTIVE')`, [closureUserId, `closure-${runId}@example.test`]);
    const closureService = new UsersService(prisma);
    let startLocked!: () => void, releaseStart!: () => void;
    const startHasLock = new Promise<void>(resolve => { startLocked = resolve; });
    const startGate = new Promise<void>(resolve => { releaseStart = resolve; });
    const starting = prisma.withPlatformTransaction(async tx => {
      await tx.$queryRaw`SELECT id FROM users WHERE id=${closureUserId}::uuid FOR NO KEY UPDATE`;
      startLocked();
      await startGate;
      await tx.$executeRaw`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
        charging_device_id,evse_id,connector_id,status,start_source)
        VALUES(${closureSessionId}::uuid,${orgId}::uuid,${closureUserId}::uuid,
        ${stationId}::uuid,${deviceId}::uuid,${evseId}::uuid,${connectorId}::uuid,'PENDING','APP')`;
    });
    await startHasLock;
    const closingDuringStart = closureService.requestClosure(closureUserId);
    try {
      const deadline = Date.now() + 3_000;
      let waiting = false;
      while (Date.now() < deadline) {
        const locks = await owner.query(`SELECT count(*)::int AS waiting FROM pg_locks
          WHERE NOT granted AND pid IN
          (SELECT pid FROM pg_stat_activity WHERE datname=current_database())`);
        if (locks.rows[0]?.waiting > 0) { waiting = true; break; }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal(waiting, true, 'closure must wait for the start user lock');
    } finally { releaseStart(); }
    await starting;
    await assert.rejects(closingDuringStart,
      (error: {code?: string}) => error.code === 'ACCOUNT_CLOSURE_ACTIVE_CHARGING');
    assert.equal((await owner.query('SELECT status FROM users WHERE id=$1',
      [closureUserId])).rows[0]?.status, 'ACTIVE');
    await owner.query(`UPDATE charging_sessions SET status='COMPLETED' WHERE id=$1`,
      [closureSessionId]);
    await owner.query(`INSERT INTO invoices(id,organization_id,user_id,charging_session_id,
      invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
      VALUES($1,$2,$3,$4,$5,'INR',5,0,5,'ISSUED','{}',now())`,
    [closureInvoiceId, orgId, closureUserId, closureSessionId, `PAY-CLOSE-${runId.slice(0,12)}`]);
    await assert.rejects(closureService.requestClosure(closureUserId),
      (error: {code?: string}) => error.code === 'ACCOUNT_CLOSURE_OUTSTANDING_INVOICE');
    await owner.query('DELETE FROM invoices WHERE id=$1', [closureInvoiceId]);
    await closureService.requestClosure(closureUserId);
    assert.equal((await owner.query('SELECT status FROM users WHERE id=$1',
      [closureUserId])).rows[0]?.status, 'CLOSED');
    const reservationService = new ReservationsService(prisma, new OcppAdmissionState());
    const cancellingId = randomUUID(), cancellingCommand = randomUUID();
    const cancellationInvoiceId = randomUUID();
    const reservationStart = new Date(Date.now() + 3_600_000);
    const reservationEnd = new Date(reservationStart.getTime() + 1_800_000);
    await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,reservation_code,status,starts_at,ends_at,
      policy_snapshot,reservation_fee,currency)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'CONFIRMED',$9,$10,$11,10,'INR')`,
    [cancellingId, orgId, userId, stationId, deviceId, evseId, connectorId,
      `CANCEL-${runId.slice(0,20)}`, reservationStart, reservationEnd,
      JSON.stringify({startsAt:reservationStart.toISOString(),cancellationCutoffMinutes:0,
        lateCancellationFee:'0'})]);
    await owner.query(`INSERT INTO invoices(id,organization_id,user_id,reservation_id,
      invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
      VALUES($1,$2,$3,$4,$5,'INR',10,0,10,'ISSUED','{}',now())`,
    [cancellationInvoiceId, orgId, userId, cancellingId,
      `PAY-CANCEL-${runId.slice(0,12)}`]);
    await owner.query(`INSERT INTO charger_commands(id,organization_id,charging_device_id,
      command_type,protocol_version,command_payload,status,idempotency_key,requested_at,expires_at)
      VALUES($1,$2,$3,'CANCEL_RESERVATION','1.6J',$4,'PENDING',$5,now(),now()+interval '1 minute')`,
    [cancellingCommand, orgId, deviceId,
      JSON.stringify({action:'CancelReservation',reservationId:cancellingId,
        ocppReservationId:17,connectorNumber:0,evseNumericId:null,
        expiresAt:reservationEnd.toISOString()}),`CANCEL_RES:${cancellingId}`]);
    const sentActions:string[]=[];
    const commandOutbox=new OcppCommandOutbox(prisma,{
      isLocalChargerReady:()=>true,
      isLocalLeaseValid:async()=>true,
      sendCommand:async (_device:string,_version:string,action:string)=>{
        sentActions.push(action);
        return {status:'Accepted'};
      },
    } as never);
    const transactionBeforeCancelRace = prisma.withPaymentTransaction.bind(prisma);
    const createOrderBeforeCancelRace=adapter.createOrder;
    let paymentLocked!:()=>void,releasePayment!:()=>void,commandFinished!:()=>void;
    const locked=new Promise<void>(resolve=>{paymentLocked=resolve;});
    const paymentGate=new Promise<void>(resolve=>{releasePayment=resolve;});
    const finished=new Promise<void>(resolve=>{commandFinished=resolve;});
    let held=false;
    adapter.createOrder=async input=>{
      await finished;
      return createOrderBeforeCancelRace(input);
    };
    prisma.withPaymentTransaction = async <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) =>
      transactionBeforeCancelRace(tx=>work(new Proxy(tx,{get(target,property,receiver){
        if(property!=='$queryRaw')return Reflect.get(target,property,receiver);
        return async (...args:unknown[])=>{
          const result=await Reflect.apply(Reflect.get(target,property,receiver),target,args);
          if(!held&&args.includes(cancellationInvoiceId)&&Array.isArray(args[0])&&
            args[0].some(part=>typeof part==='string'&&part.includes('FROM invoices'))){
            held=true;
            paymentLocked();
            await paymentGate;
          }
          return result;
        };
      }})));
    try {
      const initiating=service.initiate(userId,{purpose:'INVOICE',
        invoiceId:cancellationInvoiceId,idempotencyKey:randomUUID()})
        .then(value=>({value,error:null}),error=>({value:null,error}));
      await locked;
      const cancelling=commandOutbox.dispatch(cancellingCommand).finally(commandFinished);
      const deadline=Date.now()+2500;
      let waiting=false;
      while(Date.now()<deadline){
        const locks=await owner.query(`SELECT l.locktype FROM pg_locks l
          JOIN pg_stat_activity a ON a.pid=l.pid
          WHERE a.datname=current_database() AND NOT l.granted
            AND a.query LIKE '%FROM invoices%'`);
        if(locks.rows.length){waiting=true;break;}
        await new Promise(resolve=>setTimeout(resolve,20));
      }
      assert.equal(waiting,true,'Accepted cancellation must wait for the invoice row lock');
      releasePayment();
      assert.equal(await cancelling,true);
      const result=await initiating;
      assert.equal(result.value,null);
      assert.equal(result.error?.code,'INVOICE_NOT_PAYABLE');
      assert.deepEqual(sentActions,['CancelReservation']);
      const state=await owner.query(`SELECT r.status AS reservation_status,
        c.status AS command_status,i.status AS invoice_status,
        (SELECT count(*)::int FROM credit_notes WHERE invoice_id=i.id) AS notes,
        (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=i.id) AS settlements
        FROM reservations r JOIN charger_commands c ON c.id=$2
        JOIN invoices i ON i.reservation_id=r.id WHERE r.id=$1`,
      [cancellingId,cancellingCommand]);
      assert.deepEqual(state.rows[0],{reservation_status:'CANCELLED',
        command_status:'ACKNOWLEDGED',invoice_status:'CREDITED',notes:1,settlements:0});
    } finally {
      releasePayment();
      commandFinished();
      prisma.withPaymentTransaction = transactionBeforeCancelRace;
      adapter.createOrder=createOrderBeforeCancelRace;
    }
    const staffAdminId=randomUUID(),staffRoleId=randomUUID();
    await owner.query(`INSERT INTO users(id,first_name,email,status)
      VALUES($1,'Payment Race Admin',$2,'ACTIVE')`,
    [staffAdminId,`payment-race-admin-${runId}@example.test`]);
    await owner.query(`INSERT INTO roles(id,organization_id,key,name,scope,is_system)
      VALUES($1,NULL,'SUPER_ADMIN','Super Admin','PLATFORM',true)`,[staffRoleId]);
    await owner.query(`INSERT INTO user_platform_roles(user_id,role_id) VALUES($1,$2)`,
      [staffAdminId,staffRoleId]);
    const staffRace = async (method:'card'|'wallet') => {
      const bookingId=randomUUID(),feeInvoiceId=randomUUID();
      const startsAt=new Date(Date.now()+3_600_000);
      const endsAt=new Date(startsAt.getTime()+1_800_000);
      await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,
        charging_device_id,evse_id,connector_id,reservation_code,status,starts_at,
        ends_at,policy_snapshot,reservation_fee,currency)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'CONFIRMED',$9,$10,'{}',10,'INR')`,
      [bookingId,orgId,userId,stationId,deviceId,evseId,connectorId,
        `RACE-${bookingId.slice(0,20)}`,startsAt,endsAt]);
      await owner.query(`INSERT INTO invoices(id,organization_id,user_id,reservation_id,
        invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
        VALUES($1,$2,$3,$4,$5,'INR',10,0,10,'ISSUED','{}',now())`,
      [feeInvoiceId,orgId,userId,bookingId,`STAFF-RACE-${bookingId.slice(0,12)}`]);
      const walletBefore=await owner.query<{balance:string}>(`SELECT balance_cached::text AS balance
        FROM wallets WHERE user_id=$1 AND currency='INR'`,[userId]);
      const originalPayment=prisma.withPaymentTransaction.bind(prisma);
      const originalCreateOrder=adapter.createOrder;
      let paymentLocked!:()=>void,releasePaymentLock!:()=>void,staffDone!:()=>void;
      const locked=new Promise<void>(resolve=>{paymentLocked=resolve;});
      const paymentGate=new Promise<void>(resolve=>{releasePaymentLock=resolve;});
      const cancelled=new Promise<void>(resolve=>{staffDone=resolve;});
      let held=false;
      prisma.withPaymentTransaction=async <T>(work:(tx:Prisma.TransactionClient)=>Promise<T>)=>
        originalPayment(tx=>work(new Proxy(tx,{get(target,property,receiver){
          if(property!=='$queryRaw')return Reflect.get(target,property,receiver);
          return async (...args:unknown[])=>{
            const result=await Reflect.apply(Reflect.get(target,property,receiver),target,args);
            if(!held&&args.includes(feeInvoiceId)&&Array.isArray(args[0])&&
              args[0].some(part=>typeof part==='string'&&part.includes('FROM invoices'))){
              held=true;
              paymentLocked();
              await paymentGate;
            }
            return result;
          };
        }})));
      if(method==='card')adapter.createOrder=async input=>{
        await cancelled;
        return originalCreateOrder(input);
      };
      try{
        const paying=(method==='card'?
          service.initiate(userId,{purpose:'INVOICE',invoiceId:feeInvoiceId,
            idempotencyKey:randomUUID()}):
          service.settleInvoice(userId,feeInvoiceId,`staff-race-${bookingId}`))
          .then(value=>({value,error:null}),error=>({value:null,error}));
        await locked;
        const cancelling=reservationService.cancelForStaff(staffAdminId,bookingId,
          'Staff cancellation during payment')
          .then(value=>{staffDone();return {value,error:null};},
            error=>{staffDone();return {value:null,error};});
        const deadline=Date.now()+3_000;
        let blocked=false;
        while(Date.now()<deadline){
          const waits=await owner.query(`SELECT l.pid FROM pg_locks l
            JOIN pg_stat_activity a ON a.pid=l.pid
            WHERE a.datname=current_database() AND NOT l.granted
              AND a.query LIKE '%FROM invoices%'`);
          if(waits.rows.length){blocked=true;break;}
          await new Promise(resolve=>setTimeout(resolve,20));
        }
        assert.equal(blocked,true,`${method} staff cancellation must wait on invoice`);
        releasePaymentLock();
        const [payment,cancellation]=await Promise.all([paying,cancelling]);
        assert.equal(cancellation.error,null,`${method} cancellation must not deadlock`);
        assert.equal(cancellation.value?.status,'CANCELLED');
        const state=await owner.query(`SELECT r.status AS reservation_status,
          i.status AS invoice_status,
          (SELECT count(*)::int FROM credit_notes WHERE invoice_id=i.id) AS notes,
          (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=i.id) AS settlements,
          (SELECT count(*)::int FROM wallet_transactions
            WHERE reservation_id=r.id AND transaction_type='REFUND') AS refunds
          FROM reservations r JOIN invoices i ON i.reservation_id=r.id WHERE r.id=$1`,
        [bookingId]);
        assert.equal(state.rows[0]?.reservation_status,'CANCELLED');
        if(method==='card'){
          assert.equal(payment.value,null);
          assert.equal(payment.error?.code,'INVOICE_NOT_PAYABLE');
          assert.deepEqual(state.rows[0],{reservation_status:'CANCELLED',
            invoice_status:'CREDITED',notes:1,settlements:0,refunds:0});
        }else{
          assert.equal(payment.error,null,`wallet settlement must not deadlock`);
          assert.equal(payment.value?.status,'PAID');
          assert.deepEqual(state.rows[0],{reservation_status:'CANCELLED',
            invoice_status:'PAID',notes:0,settlements:1,refunds:1});
          const walletAfter=await owner.query<{balance:string}>(
            `SELECT balance_cached::text AS balance FROM wallets
              WHERE user_id=$1 AND currency='INR'`,[userId]);
          assert.equal(walletAfter.rows[0]?.balance,walletBefore.rows[0]?.balance);
        }
      }finally{
        releasePaymentLock();
        staffDone();
        prisma.withPaymentTransaction=originalPayment;
        adapter.createOrder=originalCreateOrder;
      }
    };
    await staffRace('card');
    await staffRace('wallet');
    console.log('PASS staff cancellation waits on invoice: card declines, wallet settles and refunds once');
    const noOrderIntentId = randomUUID();
    await owner.query(`INSERT INTO payment_intents(id,user_id,organization_id,
      charging_session_id,purpose,amount,currency,status,idempotency_key)
      VALUES($1,$2,$3,$4,'CHARGING',2,'INR','PENDING',$5)`,
    [noOrderIntentId, userId, orgId, noOrderSessionId, `no-order:${runId}`]);
    await owner.query(`INSERT INTO payments(id,payment_intent_id,user_id,provider,
      currency,status) VALUES($1,$2,$3,$4,'INR','PENDING')`,
    [randomUUID(), noOrderIntentId, userId, providerKey]);
    assert.equal((await service.settleInvoice(userId, noOrderInvoiceId, 'no-order-wallet')).status, 'PAID');
    const noOrderState = await owner.query(`SELECT pi.status, p.status AS marker_status
      FROM payment_intents pi JOIN payments p ON p.payment_intent_id=pi.id WHERE pi.id=$1`,
    [noOrderIntentId]);
    assert.equal(noOrderState.rows[0]?.status, 'FAILED');
    assert.equal(noOrderState.rows[0]?.marker_status, 'FAILED');
    const inFlightIntentId = randomUUID(), inFlightMarkerId = randomUUID();
    await owner.query(`INSERT INTO payment_intents(id,user_id,organization_id,
      charging_session_id,purpose,amount,currency,status,idempotency_key)
      VALUES($1,$2,$3,$4,'CHARGING',2,'INR','PENDING',$5)`,
    [inFlightIntentId, userId, orgId, inFlightSessionId, `in-flight:${runId}`]);
    await owner.query(`INSERT INTO payments(id,payment_intent_id,user_id,provider,
      currency,status) VALUES($1,$2,$3,$4,'INR','REQUIRES_ACTION')`,
    [inFlightMarkerId, inFlightIntentId, userId, providerKey]);
    await assert.rejects(service.settleInvoice(userId, inFlightInvoiceId, 'fresh-order-wallet'),
      (error: { code?: string }) => error.code === 'INVOICE_PAYMENT_PENDING');
    await owner.query(`UPDATE payments SET updated_at=now()-interval '3 minutes' WHERE id=$1`,
      [inFlightMarkerId]);
    assert.equal((await service.settleInvoice(userId, inFlightInvoiceId, 'aged-order-wallet')).status, 'PAID');
    const paidInvoiceKey = randomUUID();
    const invoiceCheckout = await service.initiate(userId, { purpose: 'INVOICE',
      invoiceId, idempotencyKey: paidInvoiceKey });
    assert.equal(invoiceCheckout.checkout.amount, 700);
    const resumed = await service.initiate(userId, { purpose: 'INVOICE',
      invoiceId, idempotencyKey: randomUUID() });
    assert.equal(resumed.checkout.order_id, invoiceCheckout.checkout.order_id);
    await service.applyPayment({ id: `pay_invoice${runId}`, orderId: invoiceCheckout.checkout.order_id,
      amountMinor: 700, currency: 'INR', status: 'CAPTURED' });
    const invoiceState = await owner.query(`SELECT status,
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=$1) AS settlements
      FROM invoices WHERE id=$1`, [invoiceId]);
    assert.equal(invoiceState.rows[0]?.status, 'PAID');
    assert.equal(invoiceState.rows[0]?.settlements, 1);
    const paidReplay = await service.initiate(userId, { purpose: 'INVOICE',
      invoiceId, idempotencyKey: paidInvoiceKey });
    assert.equal(paidReplay.checkout.order_id, invoiceCheckout.checkout.order_id);
    assert.equal(paidReplay.status, 'CAPTURED');
    await assert.rejects(service.settleInvoice(otherUserId, secondInvoiceId, 'wrong-owner'),
      (error: { code?: string }) => error.code === 'INVOICE_NOT_FOUND');
    const lateCheckout = await service.initiate(userId, { purpose: 'INVOICE',
      invoiceId: secondInvoiceId, idempotencyKey: randomUUID() });
    const reopened = await service.initiate(userId, { purpose: 'INVOICE',
      invoiceId: secondInvoiceId, idempotencyKey: randomUUID() });
    assert.equal(reopened.checkout.order_id, lateCheckout.checkout.order_id);
    const abandoned = await service.settleInvoice(userId, secondInvoiceId, 'abandoned-wallet');
    assert.equal(abandoned.status, 'PAID');
    assert.equal((await service.settleInvoice(userId, secondInvoiceId, 'abandoned-wallet')).settlementId,
      abandoned.settlementId);
    const retiredIntent = await owner.query(`SELECT status FROM payment_intents WHERE id=$1`,
      [lateCheckout.paymentIntentId]);
    assert.equal(retiredIntent.rows[0]?.status, 'FAILED');
    const lateAuthorized = { id: `pay_lateauth${runId}`, orderId: lateCheckout.checkout.order_id,
      amountMinor: 500, currency: 'INR', status: 'AUTHORIZED' as const };
    providerPayments.set(lateAuthorized.id, lateAuthorized);
    let authorizedTransactions = 0;
    (prisma as unknown as { withPaymentTransaction: unknown }).withPaymentTransaction =
      (async (work: Parameters<typeof originalTransaction>[0]) => {
        authorizedTransactions++;
        return originalTransaction(work);
      }) as typeof prisma.withPaymentTransaction;
    assert.equal((await service.applyPayment(lateAuthorized)).status, 'RECONCILIATION_REQUIRED');
    (prisma as unknown as { withPaymentTransaction: unknown }).withPaymentTransaction =
      originalTransaction;
    assert.equal(authorizedTransactions, 2, 'Authorized payment uses a gate and application transaction');
    assert.equal(providerPayments.get(lateAuthorized.id)?.status, 'AUTHORIZED',
      'Retired provider order must not be captured by this service');
    providerPayments.set(lateAuthorized.id, { ...lateAuthorized, status: 'CAPTURED' });
    assert.equal((await service.applyPayment(providerPayments.get(lateAuthorized.id)!)).status,
      'RECONCILIATION_REQUIRED');
    const lateState = await owner.query(`SELECT pi.status, p.status AS attempt_status,
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=$2) AS settlements
      FROM payment_intents pi JOIN payments p ON p.payment_intent_id=pi.id
      WHERE pi.id=$1 AND p.provider_payment_id=$3`,
    [lateCheckout.paymentIntentId, secondInvoiceId, lateAuthorized.id]);
    assert.equal(lateState.rows[0]?.status, 'RECONCILIATION_REQUIRED');
    assert.equal(lateState.rows[0]?.attempt_status, 'CAPTURED');
    assert.equal(lateState.rows[0]?.settlements, 1);
    assert.equal((await service.applyPayment(providerPayments.get(lateAuthorized.id)!)).status,
      'RECONCILIATION_REQUIRED');
    const providerCheckout = await service.initiate(userId, { purpose: 'INVOICE',
      invoiceId: providerInvoiceId, idempotencyKey: randomUUID() });
    const providerCapture = { id: `pay_provider${runId}`, orderId: providerCheckout.checkout.order_id,
      amountMinor: 500, currency: 'INR', status: 'CAPTURED' as const };
    providerPayments.set(providerCapture.id, providerCapture);
    await assert.rejects(service.settleInvoice(userId, providerInvoiceId, 'captured-wallet'),
      (error: { code?: string }) => error.code === 'INVOICE_NOT_PAYABLE');
    const providerState = await owner.query(`SELECT status,
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=$1) AS settlements
      FROM invoices WHERE id=$1`, [providerInvoiceId]);
    assert.equal(providerState.rows[0]?.status, 'PAID');
    assert.equal(providerState.rows[0]?.settlements, 1);
    const settled = await service.settleInvoice(userId, walletInvoiceId, 'wallet-settle');
    assert.equal(settled.status, 'PAID');
    assert.equal((await service.settleInvoice(userId, walletInvoiceId, 'wallet-settle')).settlementId,
      settled.settlementId);
    const afterSettle = await owner.query(`SELECT balance_cached::text AS balance FROM wallets WHERE user_id=$1`, [userId]);
    assert.equal(afterSettle.rows[0]?.balance, '486.000000');
    await owner.query(`INSERT INTO credit_notes(id,invoice_id,credit_note_number,amount,
      currency,reason,issued_at) VALUES(gen_random_uuid(),$1,$2,2,'INR','Full invoice adjustment',now())`,
    [creditedInvoiceId,`PAY-CREDIT-${runId}`]);
    await assert.rejects(service.settleInvoice(userId, creditedInvoiceId, 'credited-wallet'),
      (error: { code?: string; getStatus?: () => number }) =>
        error.code === 'INVOICE_PAID' && error.getStatus?.() === 409);
    const creditedState = await owner.query(`SELECT status,
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=$1) AS settlements,
      (SELECT count(*)::int FROM wallet_transactions WHERE charging_session_id=$2) AS movements
      FROM invoices WHERE id=$1`,[creditedInvoiceId,creditedSessionId]);
    assert.deepEqual(creditedState.rows[0],{status:'CREDITED',settlements:0,movements:0});
    const currencyKey = randomUUID();
    await service.initiate(userId, { purpose: 'INVOICE', invoiceId: currencyInvoiceId,
      idempotencyKey: currencyKey });
    await owner.query(`UPDATE invoices SET currency='PKR' WHERE id=$1`, [currencyInvoiceId]);
    await assert.rejects(service.initiate(userId, { purpose: 'INVOICE',
      invoiceId: currencyInvoiceId, idempotencyKey: currencyKey }),
      (error: { code?: string }) => error.code === 'INVOICE_NOT_PAYABLE');
    await assert.rejects(service.initiate(userId, { purpose: 'INVOICE',
      invoiceId: fractionalInvoiceId, idempotencyKey: randomUUID() }),
    (error: { code?: string }) => error.code === 'PAYMENT_AMOUNT_UNSUPPORTED');
    const fractional = await service.settleInvoice(userId, fractionalInvoiceId, 'fractional-wallet');
    assert.equal(fractional.status, 'PAID');
    const fractionalState = await owner.query(`SELECT w.balance_cached::text AS balance,
      s.amount_applied::text AS applied, wt.amount::text AS debited
      FROM wallets w JOIN invoice_settlements s ON s.invoice_id=$2
      JOIN wallet_transactions wt ON wt.id=s.wallet_transaction_id WHERE w.user_id=$1`,
    [userId, fractionalInvoiceId]);
    assert.equal(fractionalState.rows[0]?.applied, '2.123456');
    assert.equal(fractionalState.rows[0]?.debited, '2.123456');
    assert.equal(fractionalState.rows[0]?.balance, '483.876544');
    const rawProviderPayments = new Map<string, Record<string, unknown>>();
    const verifiedProvider = new RazorpayAdapter('rzp_test_public', 'test-secret', 'webhook-secret',
      { payments: { fetch: async (id: string) => rawProviderPayments.get(id) } } as unknown as Razorpay);
    const failedCheckout = await service.initiate(userId, { purpose: 'INVOICE',
      invoiceId: failedInvoiceId, idempotencyKey: randomUUID() });
    const uncapturedId = `pay_autorefund${runId}`;
    rawProviderPayments.set(uncapturedId, { id: uncapturedId,
      order_id: failedCheckout.checkout.order_id, amount: 100, currency: 'INR',
      status: 'refunded', captured: false, refund_status: 'full', amount_refunded: 100 });
    const uncapturedRefund = await verifiedProvider.fetchPayment(uncapturedId);
    assert.equal(uncapturedRefund.status, 'FAILED');
    providerPayments.set(uncapturedRefund.id, uncapturedRefund);
    assert.equal((await service.applyPayment(uncapturedRefund)).status, 'FAILED');
    assert.equal((await service.settleInvoice(userId, failedInvoiceId, 'failed-wallet')).status, 'PAID');
    const uncapturedState = await owner.query(`SELECT
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=$1) AS settlements,
      (SELECT count(*)::int FROM payments WHERE payment_intent_id=$2
        AND provider_payment_id=$3 AND status='FAILED') AS failed_attempts`,
    [failedInvoiceId, failedCheckout.paymentIntentId, uncapturedRefund.id]);
    assert.equal(uncapturedState.rows[0]?.settlements, 1);
    assert.equal(uncapturedState.rows[0]?.failed_attempts, 1);
    for (const [invoice, kind] of [[fullRefundInvoiceId, 'full'],
      [partialRefundInvoiceId, 'partial']] as const) {
      const checkout = await service.initiate(userId, { purpose: 'INVOICE',
        invoiceId: invoice, idempotencyKey: randomUUID() });
      const refundedId = `pay_${kind}refund${runId}`;
      rawProviderPayments.set(refundedId, { id: refundedId,
        order_id: checkout.checkout.order_id, amount: 200, currency: 'INR',
        status: kind === 'full' ? 'refunded' : 'captured', captured: true,
        refund_status: kind, amount_refunded: kind === 'full' ? 200 : 50 });
      const refunded = await verifiedProvider.fetchPayment(refundedId);
      assert.equal(refunded.status, 'REFUNDED_CAPTURED');
      providerPayments.set(refunded.id, refunded);
      await assert.rejects(service.applyPayment(refunded),
        (error: { code?: string }) => error.code === 'PAYMENT_RECONCILIATION_REQUIRED');
      await assert.rejects(service.settleInvoice(userId, invoice, `${kind}-refund-wallet`),
        (error: { code?: string }) => error.code === 'INVOICE_PAYMENT_PENDING');
      const eventId = `event_${kind}_captured_refund${runId}`;
      await service.webhook(Buffer.from(JSON.stringify({ event: 'payment.refunded',
        payload: { payment: { entity: { id: refunded.id } } } })), 'valid', eventId);
      await service.processPendingEvents();
      const state = await owner.query(`SELECT i.status,
        (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=$1) AS settlements,
        (SELECT count(*)::int FROM payments WHERE payment_intent_id=$2
          AND provider_payment_id=$3) AS recorded_attempts,
        (SELECT processing_status FROM payment_webhook_events WHERE provider_event_id=$4) AS event_status
        FROM invoices i WHERE i.id=$1`, [invoice, checkout.paymentIntentId, refunded.id, eventId]);
      assert.equal(state.rows[0]?.status, 'ISSUED');
      assert.equal(state.rows[0]?.settlements, 0);
      assert.equal(state.rows[0]?.recorded_attempts, 0);
      assert.equal(state.rows[0]?.event_status, 'NEEDS_REVIEW');
    }
    const beforeRefundedTopup = await owner.query(`SELECT balance_cached::text AS balance FROM wallets
      WHERE user_id=$1`, [userId]);
    const refundedTopup = await service.initiate(userId, { purpose: 'WALLET_TOPUP',
      amount: '3.00', currency: 'INR', idempotencyKey: randomUUID() });
    const refundedTopupId = `pay_topuprefunded${runId}`;
    rawProviderPayments.set(refundedTopupId, { id: refundedTopupId,
      order_id: refundedTopup.checkout.order_id, amount: 300, currency: 'INR',
      status: 'refunded', captured: true, refund_status: 'full', amount_refunded: 300 });
    await assert.rejects(service.applyPayment(await verifiedProvider.fetchPayment(refundedTopupId)),
    (error: { code?: string }) => error.code === 'PAYMENT_RECONCILIATION_REQUIRED');
    const afterRefundedTopup = await owner.query(`SELECT balance_cached::text AS balance,
      (SELECT count(*)::int FROM wallet_transactions WHERE user_id=$1
        AND transaction_type='TOPUP' AND status='POSTED') AS credits FROM wallets WHERE user_id=$1`,
    [userId]);
    assert.equal(afterRefundedTopup.rows[0]?.balance, beforeRefundedTopup.rows[0]?.balance);
    assert.equal(afterRefundedTopup.rows[0]?.credits, 1);
    const captureBeforeRefundEdge = adapter.capturePayment;
    const captureRefundCheckout = await service.initiate(userId, { purpose: 'WALLET_TOPUP',
      amount: '3.00', currency: 'INR', idempotencyKey: randomUUID() });
    const fallbackRefundCheckout = await service.initiate(userId, { purpose: 'INVOICE',
      invoiceId: fallbackRefundInvoiceId, idempotencyKey: randomUUID() });
    const captureRefundPayment: ProviderPayment = { id: `pay_capturereturn${runId}`,
      orderId: captureRefundCheckout.checkout.order_id, amountMinor: 300,
      currency: 'INR', status: 'AUTHORIZED' };
    const fallbackRefundPayment: ProviderPayment = { id: `pay_capturefetch${runId}`,
      orderId: fallbackRefundCheckout.checkout.order_id, amountMinor: 200,
      currency: 'INR', status: 'AUTHORIZED' };
    providerPayments.set(captureRefundPayment.id, captureRefundPayment);
    providerPayments.set(fallbackRefundPayment.id, fallbackRefundPayment);
    adapter.capturePayment = async (id, amountMinor, currency) => {
      if (id !== captureRefundPayment.id && id !== fallbackRefundPayment.id)
        return captureBeforeRefundEdge(id, amountMinor, currency);
      const refunded = { ...providerPayments.get(id)!, status: 'REFUNDED_CAPTURED' as const };
      providerPayments.set(id, refunded);
      if (id === fallbackRefundPayment.id) throw new Error('capture response lost');
      return refunded;
    };
    try {
      for (const [payment, checkout, invoiceId, eventId] of [
        [captureRefundPayment, captureRefundCheckout, null, `event_capture_return${runId}`],
        [fallbackRefundPayment, fallbackRefundCheckout, fallbackRefundInvoiceId,
          `event_capture_fetch${runId}`],
      ] as const) {
        await assert.rejects(service.applyPayment(payment),
          (error: { code?: string }) => error.code === 'PAYMENT_RECONCILIATION_REQUIRED');
        await assert.rejects(service.applyPayment(providerPayments.get(payment.id)!),
          (error: { code?: string }) => error.code === 'PAYMENT_RECONCILIATION_REQUIRED');
        await service.webhook(Buffer.from(JSON.stringify({ event: 'payment.refunded',
          payload: { payment: { entity: { id: payment.id } } } })), 'valid', eventId);
        await service.processPendingEvents();
        const state = await owner.query(`SELECT
          (SELECT balance_cached::text FROM wallets WHERE user_id=$1) AS balance,
          (SELECT count(*)::int FROM wallet_transactions WHERE user_id=$1
            AND transaction_type='TOPUP' AND status='POSTED') AS credits,
          (SELECT count(*)::int FROM payments WHERE payment_intent_id=$2
            AND provider_payment_id=$3) AS recorded_attempts,
          (SELECT processing_status FROM payment_webhook_events
            WHERE provider_event_id=$4) AS event_status,
          (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=$5) AS settlements`,
        [userId, checkout.paymentIntentId, payment.id, eventId, invoiceId]);
        assert.equal(state.rows[0]?.balance, beforeRefundedTopup.rows[0]?.balance);
        assert.equal(state.rows[0]?.credits, 1);
        assert.equal(state.rows[0]?.recorded_attempts, 0);
        assert.equal(state.rows[0]?.event_status, 'NEEDS_REVIEW');
        assert.equal(state.rows[0]?.settlements, 0);
      }
      await assert.rejects(service.settleInvoice(userId, fallbackRefundInvoiceId,
        'capture-fetch-refund-wallet'),
      (error: { code?: string }) => error.code === 'INVOICE_PAYMENT_PENDING');
      const invoiceState = await owner.query(`SELECT status FROM invoices WHERE id=$1`,
        [fallbackRefundInvoiceId]);
      assert.equal(invoiceState.rows[0]?.status, 'ISSUED');
    } finally { adapter.capturePayment = captureBeforeRefundEdge; }
    const changedKey = randomUUID();
    const changedCheckout = await service.initiate(userId, { purpose: 'INVOICE',
      invoiceId: changedInvoiceId, idempotencyKey: changedKey });
    await owner.query(`INSERT INTO credit_notes(id,invoice_id,credit_note_number,amount,
      currency,reason,issued_at) VALUES(gen_random_uuid(),$1,$2,1,'INR','Reduced amount due',now())`,
    [changedInvoiceId,`PAY-CHANGED-${runId}`]);
    await assert.rejects(service.initiate(userId, { purpose: 'INVOICE',
      invoiceId: changedInvoiceId, idempotencyKey: changedKey }),
    (error: { code?: string }) => error.code === 'INVOICE_NOT_PAYABLE');
    const changedAuthorized = { id: `pay_changed${runId}`,
      orderId: changedCheckout.checkout.order_id, amountMinor: 400,
      currency: 'INR', status: 'AUTHORIZED' as const };
    const captureBeforeChanged = adapter.capturePayment;
    let staleCaptureCalls = 0;
    adapter.capturePayment = async (id, amountMinor, currency) => {
      staleCaptureCalls++;
      return captureBeforeChanged(id, amountMinor, currency);
    };
    assert.equal((await service.applyPayment(changedAuthorized)).status,
      'RECONCILIATION_REQUIRED');
    assert.equal(staleCaptureCalls,0,'Stale invoice must not trigger manual capture');
    adapter.capturePayment = captureBeforeChanged;
    const changedCapture = await service.applyPayment({ id: `pay_changed${runId}`,
      orderId: changedCheckout.checkout.order_id, amountMinor: 400,
      currency: 'INR', status: 'CAPTURED' });
    assert.equal(changedCapture.status, 'RECONCILIATION_REQUIRED');
    const changedState = await owner.query(`SELECT pi.status AS intent_status, p.status AS attempt_status,
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=$2) AS settlements
      FROM payment_intents pi JOIN payments p ON p.payment_intent_id=pi.id
      WHERE pi.id=$1 AND p.provider_payment_id IS NOT NULL`,
    [changedCheckout.paymentIntentId, changedInvoiceId]);
    assert.equal(changedState.rows[0]?.intent_status, 'RECONCILIATION_REQUIRED');
    assert.equal(changedState.rows[0]?.attempt_status, 'CAPTURED');
    assert.equal(changedState.rows[0]?.settlements, 0);
    assert.equal((await service.applyPayment({ id: `pay_changed${runId}`,
      orderId: changedCheckout.checkout.order_id, amountMinor: 400,
      currency: 'INR', status: 'CAPTURED' })).status, 'RECONCILIATION_REQUIRED');
    const voidKey = randomUUID();
    const voidCheckout = await service.initiate(userId, { purpose: 'INVOICE',
      invoiceId: voidInvoiceId, idempotencyKey: voidKey });
    await owner.query(`UPDATE invoices SET status='VOID' WHERE id=$1`, [voidInvoiceId]);
    await assert.rejects(service.initiate(userId, { purpose: 'INVOICE',
      invoiceId: voidInvoiceId, idempotencyKey: voidKey }),
    (error: { code?: string }) => error.code === 'INVOICE_NOT_PAYABLE');
    const voidCapture = await service.applyPayment({ id: `pay_void${runId}`,
      orderId: voidCheckout.checkout.order_id, amountMinor: 300,
      currency: 'INR', status: 'CAPTURED' });
    assert.equal(voidCapture.status, 'RECONCILIATION_REQUIRED');
    const voidState = await owner.query(`SELECT pi.status AS intent_status, p.status AS attempt_status,
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=$2) AS settlements
      FROM payment_intents pi JOIN payments p ON p.payment_intent_id=pi.id
      WHERE pi.id=$1 AND p.provider_payment_id IS NOT NULL`,
    [voidCheckout.paymentIntentId, voidInvoiceId]);
    assert.equal(voidState.rows[0]?.intent_status, 'RECONCILIATION_REQUIRED');
    assert.equal(voidState.rows[0]?.attempt_status, 'CAPTURED');
    assert.equal(voidState.rows[0]?.settlements, 0);
    assert.equal((await service.applyPayment({ id: `pay_void${runId}`,
      orderId: voidCheckout.checkout.order_id, amountMinor: 300,
      currency: 'INR', status: 'CAPTURED' })).status, 'RECONCILIATION_REQUIRED');
    const gateCheckout = await service.initiate(userId, { purpose: 'INVOICE',
      invoiceId: gateInvoiceId, idempotencyKey: randomUUID() });
    const originalState = adapter.fetchOrderState;
    const originalCapture = adapter.capturePayment;
    let fetched!: () => void, releaseFetch!: () => void, captureStarted!: () => void;
    let releaseCapture!: () => void;
    const fetchObserved = new Promise<void>(resolve => { fetched = resolve; });
    const fetchGate = new Promise<void>(resolve => { releaseFetch = resolve; });
    const captureObserved = new Promise<void>(resolve => { captureStarted = resolve; });
    const captureGate = new Promise<void>(resolve => { releaseCapture = resolve; });
    adapter.fetchOrderState = async id => {
      const state = await originalState(id);
      if (id === gateCheckout.checkout.order_id) { fetched(); await fetchGate; }
      return state;
    };
    const gateWallet = service.settleInvoice(userId, gateInvoiceId, 'gated-wallet');
    await fetchObserved;
    const gatePayment = { id: `pay_gate${runId}`, orderId: gateCheckout.checkout.order_id,
      amountMinor: 600, currency: 'INR', status: 'AUTHORIZED' as const };
    providerPayments.set(gatePayment.id, gatePayment);
    adapter.capturePayment = async (id, amountMinor, currency) => {
      if (id === gatePayment.id) { captureStarted(); await captureGate; }
      return originalCapture(id, amountMinor, currency);
    };
    const gateCapture = service.applyPayment(gatePayment);
    await captureObserved;
    releaseFetch();
    await assert.rejects(gateWallet,
      (error: { code?: string }) => error.code === 'INVOICE_PAYMENT_PENDING');
    releaseCapture();
    assert.equal((await gateCapture).status, 'CAPTURED');
    adapter.fetchOrderState = originalState;
    adapter.capturePayment = originalCapture;
    const atomicCheckout = await service.initiate(userId, { purpose: 'INVOICE',
      invoiceId: atomicInvoiceId, idempotencyKey: randomUUID() });
    const atomicPayment = { id: `pay_atomic${runId}`, orderId: atomicCheckout.checkout.order_id,
      amountMinor: 200, currency: 'INR', status: 'AUTHORIZED' as const };
    let readPending!: () => void, releaseRead!: () => void;
    const pendingRead = new Promise<void>(resolve => { readPending = resolve; });
    const readGate = new Promise<void>(resolve => { releaseRead = resolve; });
    const transactionBeforeRace = prisma.withPaymentTransaction.bind(prisma);
    (prisma as unknown as { withPaymentTransaction: unknown }).withPaymentTransaction =
      (async (work: (tx: unknown) => Promise<unknown>) => transactionBeforeRace(async tx =>
        work(new Proxy(tx, { get(target, property, receiver) {
          if (property !== 'paymentIntent') return Reflect.get(target, property, receiver);
          return new Proxy(target.paymentIntent, { get(delegate, method, delegateReceiver) {
            if (method !== 'findMany') return Reflect.get(delegate, method, delegateReceiver);
            return async (args: { where?: { charging_session_id?: string } }) => {
              const rows = await delegate.findMany(args);
              if (args.where?.charging_session_id === atomicSessionId) {
                readPending(); await readGate;
              }
              return rows;
            };
          } });
        } })))) as unknown as typeof prisma.withPaymentTransaction;
    const atomicWallet = service.settleInvoice(userId, atomicInvoiceId, 'atomic-wallet');
    await pendingRead;
    let atomicCaptureCalls = 0;
    adapter.capturePayment = async id => {
      atomicCaptureCalls++;
      return id === atomicPayment.id ? atomicPayment : originalCapture(id, 0, 'INR');
    };
    const atomicCapture = service.applyPayment(atomicPayment);
    releaseRead();
    assert.equal((await atomicWallet).status, 'PAID');
    assert.equal((await atomicCapture).status, 'RECONCILIATION_REQUIRED');
    assert.equal(atomicCaptureCalls,0,'Retired order cannot be captured after wallet settlement');
    (prisma as unknown as { withPaymentTransaction: unknown }).withPaymentTransaction =
      transactionBeforeRace;
    adapter.capturePayment = originalCapture;
    const atomicState = await owner.query(`SELECT i.status,
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=$1) AS settlements
      FROM invoices i WHERE i.id=$1`, [atomicInvoiceId]);
    assert.equal(atomicState.rows[0]?.status, 'PAID');
    assert.equal(atomicState.rows[0]?.settlements, 1);
    await assert.rejects(service.initiate(userId, { purpose: 'INVOICE',
      invoiceId: smallInvoiceId, idempotencyKey: randomUUID() }),
    (error: { code?: string }) => error.code === 'PAYMENT_AMOUNT_UNSUPPORTED');
    assert.equal((await service.settleInvoice(userId, smallInvoiceId, 'small-wallet')).status, 'PAID');
    const smallAmount = await owner.query(`SELECT amount_applied::text AS applied
      FROM invoice_settlements WHERE invoice_id=$1`, [smallInvoiceId]);
    assert.equal(smallAmount.rows[0]?.applied, '0.500000');
    const receiptIntentId = randomUUID(), receiptMarkerId = randomUUID();
    await owner.query(`INSERT INTO payment_intents(id,user_id,organization_id,
      charging_session_id,purpose,amount,currency,status,idempotency_key)
      VALUES($1,$2,$3,$4,'CHARGING',2,'INR','PENDING',$5)`,
    [receiptIntentId, userId, orgId, receiptSessionId, `receipt:${runId}`]);
    await owner.query(`INSERT INTO payments(id,payment_intent_id,user_id,provider,
      currency,status) VALUES($1,$2,$3,$4,'INR','REQUIRES_ACTION')`,
    [receiptMarkerId, receiptIntentId, userId, providerKey]);
    const recoveredOrder = { id: `order_receipt${runId}`, receipt: receiptIntentId,
      amountMinor: 200, currency: 'INR', status: 'created' };
    orders.set(recoveredOrder.id, recoveredOrder);
    assert.equal((await service.settleInvoice(userId, receiptInvoiceId, 'receipt-wallet')).status, 'PAID');
    const recoveredMarker = await owner.query(`SELECT provider_order_id FROM payments WHERE id=$1`,
      [receiptMarkerId]);
    assert.equal(recoveredMarker.rows[0]?.provider_order_id, recoveredOrder.id);
    const originalCreateOrder = adapter.createOrder;
    let creationStarted!: () => void, releaseCreation!: () => void;
    const startedCreation = new Promise<void>(resolve => { creationStarted = resolve; });
    const creationGate = new Promise<void>(resolve => { releaseCreation = resolve; });
    adapter.createOrder = async input => {
      if (input.receipt !== publishIntentId) return originalCreateOrder(input);
      creationStarted();
      await creationGate;
      const order = { id: `order_retired${runId}`, ...input, status: 'created' };
      orders.set(order.id, order);
      return order;
    };
    const publishIntentId = randomUUID(), publishMarkerId = randomUUID();
    await owner.query(`INSERT INTO payment_intents(id,user_id,organization_id,
      charging_session_id,purpose,amount,currency,status,idempotency_key)
      VALUES($1,$2,$3,$4,'CHARGING',2,'INR','PENDING',$5)`,
    [publishIntentId, userId, orgId, publishSessionId, `publish:${runId}`]);
    await owner.query(`INSERT INTO payments(id,payment_intent_id,user_id,provider,
      currency,status) VALUES($1,$2,$3,$4,'INR','PENDING')`,
    [publishMarkerId, publishIntentId, userId, providerKey]);
    const publishing = service.initiate(userId, { purpose: 'INVOICE',
      invoiceId: publishInvoiceId, idempotencyKey: `publish:${runId}` });
    await startedCreation;
    await owner.query(`UPDATE payments SET updated_at=now()-interval '3 minutes' WHERE id=$1`,
      [publishMarkerId]);
    assert.equal((await service.settleInvoice(userId, publishInvoiceId, 'publish-wallet')).status, 'PAID');
    releaseCreation();
    await assert.rejects(publishing,
      (error: { code?: string }) => error.code === 'INVOICE_NOT_PAYABLE' ||
        error.code === 'PAYMENT_ORDER_REJECTED');
    adapter.createOrder = originalCreateOrder;
    const racingCheckout = await service.initiate(userId, { purpose: 'INVOICE',
      invoiceId: racingInvoiceId, idempotencyKey: randomUUID() });
    const racingPayment = { id: `pay_racing${runId}`, orderId: racingCheckout.checkout.order_id,
      amountMinor: 600, currency: 'INR', status: 'CAPTURED' as const };
    providerPayments.set(racingPayment.id, { ...racingPayment, status: 'PENDING' });
    await assert.rejects(service.settleInvoice(userId, racingInvoiceId, 'in-progress-wallet'),
      (error: { code?: string }) => error.code === 'INVOICE_PAYMENT_PENDING');
    providerPayments.set(racingPayment.id, { ...racingPayment, status: 'AUTHORIZED' });
    await assert.rejects(service.settleInvoice(userId, racingInvoiceId, 'authorized-wallet'),
      (error: { code?: string }) => error.code === 'INVOICE_PAYMENT_PENDING');
    assert.equal(providerPayments.get(racingPayment.id)?.status, 'AUTHORIZED');
    providerPayments.set(racingPayment.id, racingPayment);
    await Promise.allSettled([service.settleInvoice(userId, racingInvoiceId, 'racing-wallet'),
      service.applyPayment(racingPayment)]);
    await service.applyPayment(racingPayment);
    const racingState = await owner.query(`SELECT i.status,
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=$1) AS settlements,
      (SELECT count(*)::int FROM payments WHERE payment_intent_id=$2 AND
        provider_payment_id=$3 AND status='CAPTURED') AS captured
      FROM invoices i WHERE i.id=$1`, [racingInvoiceId, racingCheckout.paymentIntentId, racingPayment.id]);
    assert.equal(racingState.rows[0]?.status, 'PAID');
    assert.equal(racingState.rows[0]?.settlements, 1);
    assert.equal(racingState.rows[0]?.captured, 1);
    const fundedPayment = await owner.query(`SELECT id FROM payments
      WHERE payment_intent_id=$1 AND status='CAPTURED'`, [topup.paymentIntentId]);
    await assert.rejects(owner.query(`INSERT INTO refunds(payment_id,provider,amount,currency,status,idempotency_key)
      VALUES($1,$2,1,'INR','SUCCEEDED',$3)`,
    [fundedPayment.rows[0]?.id, providerKey, `guard:${runId}`]), /refund exceeds unallocated captured payment/);
    // A provider refund of unallocated captured money is permitted by the existing guard.
    const spareIntentId = randomUUID(), sparePaymentId = randomUUID();
    await owner.query(`INSERT INTO payment_intents(id,user_id,wallet_id,purpose,amount,
      currency,status,idempotency_key) SELECT $1,$2,id,'WALLET_TOPUP',2,'INR','CAPTURED',$3
      FROM wallets WHERE user_id=$2`, [spareIntentId, userId, `spare:${runId}`]);
    const spareProviderPaymentId = `pay_spare${runId}`;
    await owner.query(`INSERT INTO payments(id,payment_intent_id,user_id,provider,
      provider_payment_id,amount_captured,currency,status,captured_at)
      VALUES($1,$2,$3,$4,$5,2,'INR','CAPTURED',now())`,
      [sparePaymentId, spareIntentId, userId, providerKey, spareProviderPaymentId]);
    const refundId = `rfnd_${runId}`;
    providerRefunds.set(refundId, { id: refundId, paymentId: spareProviderPaymentId,
      amountMinor: 200, currency: 'INR', status: 'SUCCEEDED' });
    const refundBody = Buffer.from(JSON.stringify({ event: 'refund.processed',
      payload: { refund: { entity: { id: refundId } } } }));
    await service.webhook(refundBody, 'valid', `event_refund${runId}`);
    await service.webhook(refundBody, 'valid', `event_refund${runId}`);
    await service.processPendingEvents();
    const refunded = await owner.query(`SELECT p.status,
      (SELECT count(*)::int FROM refunds WHERE payment_id=p.id AND status='SUCCEEDED') AS refunds
      FROM payments p WHERE p.id=$1`, [sparePaymentId]);
    assert.equal(refunded.rows[0]?.status, 'REFUNDED');
    assert.equal(refunded.rows[0]?.refunds, 1);
    const expectedHistory = await owner.query<{ id: string }>(`SELECT p.id FROM payments p
      JOIN payment_intents pi ON pi.id=p.payment_intent_id
      WHERE p.user_id=$1 AND NOT (p.provider_payment_id IS NULL
        AND p.status='REQUIRES_ACTION' AND pi.status='CAPTURED')
      ORDER BY p.created_at DESC,p.id ASC`, [userId]);
    const visiblePayments: Awaited<ReturnType<typeof histories.history>>['data'] = [];
    for (let page = 1; page <= Math.ceil(expectedHistory.rows.length / 2); page++) {
      const result = await histories.history(userId, { page, limit: 2, sortOrder: 'desc' });
      assert.equal(result.meta.total, expectedHistory.rows.length);
      assert.equal(result.meta.totalPages, Math.ceil(expectedHistory.rows.length / 2));
      visiblePayments.push(...result.data);
    }
    assert.deepEqual(visiblePayments.map(row => row.id), expectedHistory.rows.map(row => row.id));
    assert.ok(!visiblePayments.some(row => row.id === topup.paymentId));
    assert.ok(visiblePayments.some(row => row.paymentIntentId === topup.paymentIntentId &&
      row.status === 'FAILED'));
    assert.ok(visiblePayments.some(row => row.id === raceIntent.rows[0]?.marker_id &&
      row.status === 'REQUIRES_ACTION'));
    assert.ok(visiblePayments.some(row => row.id === sparePaymentId && row.status === 'REFUNDED'));
    const failedMarker = await owner.query<{ id: string }>(`SELECT p.id FROM payments p
      JOIN payment_intents pi ON pi.id=p.payment_intent_id
      WHERE pi.user_id=$1 AND pi.idempotency_key=$2 AND pi.status='FAILED'`,
    [userId, lostRequest.idempotencyKey]);
    assert.ok(visiblePayments.some(row => row.id === failedMarker.rows[0]?.id));
    const markerDetail = await histories.get(userId, topup.paymentId);
    assert.equal(markerDetail.status, 'REQUIRES_ACTION');
    assert.equal(markerDetail.paymentIntentStatus, 'CAPTURED');
    assert.deepEqual(markerDetail.attempts.map(row => row.status), ['FAILED', 'CAPTURED']);
    assert.equal((await histories.history(otherUserId, { page: 1, limit: 2,
      sortOrder: 'desc' })).meta.total, 0);
    await assert.rejects(histories.get(otherUserId, topup.paymentId),
      (error: { code?: string }) => error.code === 'PAYMENT_NOT_FOUND');
    for (const [paymentId, eventName] of [[captured.id, 'funded'], [failed.id, 'automatic']]) {
      const blockedRefundId = `rfnd_${eventName}${runId}`;
      const blockedEventId = `event_${eventName}${runId}`;
      providerRefunds.set(blockedRefundId, { id: blockedRefundId, paymentId,
        amountMinor: 100, currency: 'INR', status: 'SUCCEEDED' });
      await service.webhook(Buffer.from(JSON.stringify({ event: 'refund.processed',
        payload: { refund: { entity: { id: blockedRefundId } } } })), 'valid', blockedEventId);
      await service.processPendingEvents();
      const blocked = await owner.query(`SELECT processing_status FROM payment_webhook_events
        WHERE provider_event_id=$1`, [blockedEventId]);
      assert.equal(blocked.rows[0]?.processing_status, 'NEEDS_REVIEW');
    }
    const pkrProvider: PaymentProvider = {
      ...adapter, key: `MOCK_PKR_${runId.slice(0, 12)}`, checkoutKey: 'mock_public', currency: 'PKR',
      supportsCurrency: currency => currency === 'PKR',
      toMinor: amount => {
        const units = amount.mul(100);
        if (!units.isInteger() || !Number.isSafeInteger(units.toNumber()) || units.lt(1))
          throw new ApiException('PAYMENT_AMOUNT_UNSUPPORTED', 'Unsupported mock amount', 409);
        return units.toNumber();
      },
      fromMinor: units => new Prisma.Decimal(units).div(100),
      parseWebhook: payload => ({ event: String(payload.kind ?? ''),
        kind: payload.kind === 'mock.payment' ? 'payment' :
          payload.kind === 'mock.refund' ? 'refund' : 'ignored',
        providerId: typeof payload.id === 'string' ? payload.id : undefined }),
    };
    (service as unknown as { active: PaymentProvider }).active = pkrProvider;
    assert.equal(pkrProvider.toMinor(new Prisma.Decimal('2.12')), 212);
    assert.equal(pkrProvider.fromMinor(212).toString(), '2.12');
    assert.throws(() => pkrProvider.toMinor(new Prisma.Decimal('2.123456')));
    await assert.rejects(service.initiate(userId, { purpose: 'WALLET_TOPUP', amount: '1.001',
      currency: 'PKR', idempotencyKey: randomUUID() }),
    (error: { code?: string }) => error.code === 'PAYMENT_AMOUNT_INVALID');
    await assert.rejects(service.initiate(userId, { purpose: 'WALLET_TOPUP', amount: '2.00',
      currency: 'INR', idempotencyKey: randomUUID() }),
    (error: { code?: string }) => error.code === 'PAYMENT_AMOUNT_INVALID');
    const pkrSupportsCurrency = pkrProvider.supportsCurrency;
    pkrProvider.supportsCurrency = () => true;
    const mismatchKey = `mismatched-currency:${runId}`;
    try {
      await assert.rejects(service.initiate(userId, { purpose: 'WALLET_TOPUP', amount: '2.00',
        currency: 'INR', idempotencyKey: mismatchKey }),
      (error: { code?: string }) => error.code === 'PAYMENT_AMOUNT_INVALID');
    } finally { pkrProvider.supportsCurrency = pkrSupportsCurrency; }
    const mismatchedIntent = await owner.query(`SELECT count(*)::int AS count FROM payment_intents
      WHERE user_id=$1 AND idempotency_key=$2`, [userId, mismatchKey]);
    assert.equal(mismatchedIntent.rows[0]?.count, 0);
    await assert.rejects(service.reconcile(userId, topup.paymentId),
    (error: { code?: string }) => error.code === 'PAYMENT_NOT_FOUND');
    await assert.rejects(service.initiate(userId, { purpose: 'INVOICE', invoiceId: partialRefundInvoiceId,
      idempotencyKey: randomUUID() }),
    (error: { code?: string }) => error.code === 'INVOICE_NOT_PAYABLE');
    const pkrTopup = await service.initiate(userId, { purpose: 'WALLET_TOPUP', amount: '10.00',
      currency: 'PKR', idempotencyKey: randomUUID() });
    assert.equal(pkrTopup.checkout.currency, 'PKR');
    assert.equal(pkrTopup.checkout.amount, 1000);
    const pkrPayment: ProviderPayment = { id: `mock_pay_${runId}`, orderId: pkrTopup.checkout.order_id,
      amountMinor: 1000, currency: 'PKR', status: 'CAPTURED' };
    providerPayments.set(pkrPayment.id, pkrPayment);
    const pkrSignature = createHmac('sha256', 'checkout')
      .update(`${pkrPayment.orderId}|${pkrPayment.id}`).digest('hex');
    assert.equal((await service.confirm(userId, { paymentId: pkrTopup.paymentId,
      orderId: pkrPayment.orderId, providerPaymentId: pkrPayment.id, signature: pkrSignature })).status, 'CAPTURED');
    await service.webhook(Buffer.from(JSON.stringify({ kind: 'mock.payment', id: pkrPayment.id })),
      'valid', `mock_event_${runId}`);
    await service.processPendingEvents();
    const pkrWallet = await owner.query(`SELECT balance_cached::text AS balance FROM wallets
      WHERE user_id=$1 AND currency='PKR'`, [userId]);
    assert.equal(pkrWallet.rows[0]?.balance, '10.000000');
    const pkrSession = randomUUID(), pkrInvoice = randomUUID();
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,status,start_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP')`,
    [pkrSession, orgId, userId, stationId, deviceId, evseId, connectorId]);
    await owner.query(`INSERT INTO invoices(id,organization_id,user_id,charging_session_id,
      invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
      VALUES($1,$2,$3,$4,$5,'PKR',2.123456,0,2.123456,'ISSUED','{}',now())`,
    [pkrInvoice, orgId, userId, pkrSession, `PAY-PKR-${runId.slice(0, 12)}`]);
    await assert.rejects(service.initiate(userId, { purpose: 'INVOICE', invoiceId: pkrInvoice,
      idempotencyKey: randomUUID() }),
    (error: { code?: string }) => error.code === 'PAYMENT_AMOUNT_UNSUPPORTED');
    assert.equal((await service.settleInvoice(userId, pkrInvoice, 'mock-wallet')).status, 'PAID');
    assert.equal((await service.settleInvoice(userId, pkrInvoice, 'mock-wallet')).status, 'PAID');
    const pkrSettled = await owner.query(`SELECT w.balance_cached::text AS balance,
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=$2) AS settlements
      FROM wallets w WHERE w.user_id=$1 AND w.currency='PKR'`, [userId, pkrInvoice]);
    assert.equal(pkrSettled.rows[0]?.balance, '7.876544');
    assert.equal(pkrSettled.rows[0]?.settlements, 1);
    const pkrRefundCheckout = await service.initiate(userId, { purpose: 'WALLET_TOPUP',
      amount: '2.00', currency: 'PKR', idempotencyKey: randomUUID() });
    const pkrRefundedPaymentId = `mock_refunded_${runId}`;
    providerPayments.set(pkrRefundedPaymentId, { id: pkrRefundedPaymentId,
      orderId: pkrRefundCheckout.checkout.order_id, amountMinor: 200,
      currency: 'PKR', status: 'REFUNDED_CAPTURED' });
    await service.webhook(Buffer.from(JSON.stringify({ kind: 'mock.payment', id: pkrRefundedPaymentId })),
      'valid', `mock_refund_event_${runId}`);
    await service.processPendingEvents();
    const pkrRefundState = await owner.query(`SELECT
      (SELECT processing_status FROM payment_webhook_events WHERE provider_event_id=$1) AS event_status,
      (SELECT balance_cached::text FROM wallets WHERE user_id=$2 AND currency='PKR') AS balance`,
    [`mock_refund_event_${runId}`, userId]);
    assert.equal(pkrRefundState.rows[0]?.event_status, 'NEEDS_REVIEW');
    assert.equal(pkrRefundState.rows[0]?.balance, '7.876544');
    const pkrSpareIntent = randomUUID(), pkrSparePayment = randomUUID();
    const pkrSpareProviderPayment = `mock_spare_${runId}`;
    await owner.query(`INSERT INTO payment_intents(id,user_id,wallet_id,purpose,amount,
      currency,status,idempotency_key) SELECT $1,$2,id,'WALLET_TOPUP',2,'PKR','CAPTURED',$3
      FROM wallets WHERE user_id=$2 AND currency='PKR'`,
    [pkrSpareIntent, userId, `mock-spare:${runId}`]);
    await owner.query(`INSERT INTO payments(id,payment_intent_id,user_id,provider,
      provider_payment_id,amount_captured,currency,status,captured_at)
      VALUES($1,$2,$3,$4,$5,2,'PKR','CAPTURED',now())`,
    [pkrSparePayment, pkrSpareIntent, userId, pkrProvider.key, pkrSpareProviderPayment]);
    const pkrRefundId = `mock_rfnd_${runId}`;
    providerRefunds.set(pkrRefundId, { id: pkrRefundId, paymentId: pkrSpareProviderPayment,
      amountMinor: 75, currency: 'PKR', status: 'SUCCEEDED' });
    await service.webhook(Buffer.from(JSON.stringify({ kind: 'mock.refund', id: pkrRefundId })),
      'valid', `mock_refund_posted_${runId}`);
    await service.processPendingEvents();
    const pkrRefundPosted = await owner.query(`SELECT amount::text AS amount FROM refunds
      WHERE provider=$1 AND provider_refund_id=$2`, [pkrProvider.key, pkrRefundId]);
    assert.equal(pkrRefundPosted.rows[0]?.amount, '0.750000');
    const isolatedEventId = `razorpay_idle_${runId}`;
    await owner.query(`INSERT INTO payment_webhook_events(id,provider,provider_event_id,
      event_type,payload,signature_verified,processing_status,received_at)
      VALUES($1,$2,$3,'payment.captured','{}',true,'RECEIVED',now())`,
    [randomUUID(), providerKey, isolatedEventId]);
    await service.processPendingEvents();
    const isolatedEvent = await owner.query(`SELECT processing_status FROM payment_webhook_events
      WHERE provider_event_id=$1`, [isolatedEventId]);
    assert.equal(isolatedEvent.rows[0]?.processing_status, 'RECEIVED');
    const pkrDirectSession = randomUUID(), pkrDirectInvoice = randomUUID();
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,status,start_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP')`,
    [pkrDirectSession, orgId, userId, stationId, deviceId, evseId, connectorId]);
    await owner.query(`INSERT INTO invoices(id,organization_id,user_id,charging_session_id,
      invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
      VALUES($1,$2,$3,$4,$5,'PKR',2,0,2,'ISSUED','{}',now())`,
    [pkrDirectInvoice, orgId, userId, pkrDirectSession, `PAY-PKR-DIRECT-${runId.slice(0, 12)}`]);
    const pkrDirectCheckout = await service.initiate(userId, { purpose: 'INVOICE',
      invoiceId: pkrDirectInvoice, idempotencyKey: randomUUID() });
    assert.equal(pkrDirectCheckout.checkout.amount, 200);
    assert.equal(pkrDirectCheckout.checkout.currency, 'PKR');
    const pkrDirectPayment: ProviderPayment = { id: `mock_invoice_${runId}`,
      orderId: pkrDirectCheckout.checkout.order_id, amountMinor: 200,
      currency: 'PKR', status: 'CAPTURED' };
    providerPayments.set(pkrDirectPayment.id, pkrDirectPayment);
    assert.equal((await service.confirm(userId, { paymentId: pkrDirectCheckout.paymentId })).status,
      'CAPTURED');
    assert.equal((await service.confirm(userId, { paymentId: pkrDirectCheckout.paymentId })).status,
      'CAPTURED');
    await service.webhook(Buffer.from(JSON.stringify({ kind: 'mock.payment', id: pkrDirectPayment.id })),
      'valid', `mock_direct_event_${runId}`);
    await service.processPendingEvents();
    const pkrDirectState = await owner.query(`SELECT i.status,
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=$1) AS settlements
      FROM invoices i WHERE i.id=$1`, [pkrDirectInvoice]);
    assert.equal(pkrDirectState.rows[0]?.status, 'PAID');
    assert.equal(pkrDirectState.rows[0]?.settlements, 1);
    const fractionalTopup = await service.initiate(userId, { purpose: 'WALLET_TOPUP',
      amount: '0.50', currency: 'PKR', idempotencyKey: randomUUID() });
    assert.equal(fractionalTopup.checkout.amount, 50);
    const fractionalPayment: ProviderPayment = { id: `mock_fractional_${runId}`,
      orderId: fractionalTopup.checkout.order_id, amountMinor: 50,
      currency: 'PKR', status: 'CAPTURED' };
    providerPayments.set(fractionalPayment.id, fractionalPayment);
    assert.equal((await service.confirm(userId, { paymentId: fractionalTopup.paymentId })).status,
      'CAPTURED');
    await service.webhook(Buffer.from(JSON.stringify({ kind: 'mock.payment', id: fractionalPayment.id })),
      'valid', `mock_fractional_event_${runId}`);
    await service.processPendingEvents();
    const pkrFractionalState = await owner.query(`SELECT balance_cached::text AS balance,
      (SELECT count(*)::int FROM wallet_transactions WHERE user_id=$1 AND currency='PKR'
        AND transaction_type='TOPUP' AND status='POSTED') AS credits
      FROM wallets WHERE user_id=$1 AND currency='PKR'`, [userId]);
    assert.equal(pkrFractionalState.rows[0]?.balance, '8.376544');
    assert.equal(pkrFractionalState.rows[0]?.credits, 2);
    const taxedSession = randomUUID(), taxedInvoice = randomUUID();
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,status,start_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP')`,
    [taxedSession, orgId, userId, stationId, deviceId, evseId, connectorId]);
    await owner.query(`INSERT INTO invoices(id,organization_id,user_id,charging_session_id,
      invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
      VALUES($1,$2,$3,$4,$5,'PKR',1,0.18,1.18,'ISSUED',$6,now())`,
    [taxedInvoice, orgId, userId, taxedSession,
      `PAY-TAX-${runId.slice(0, 12)}`, JSON.stringify({legal:{supplierName:'Tax Supplier'}})]);
    await owner.query(`INSERT INTO invoice_items(id,invoice_id,description,item_type,
      quantity,unit_price,tax_rate,tax_amount,line_total)
      VALUES($1,$2,'Taxed charging','ENERGY',1,1,0.18,0.18,1.18)`,
    [randomUUID(), taxedInvoice]);
    const walletTaxSettlement = await service.settleInvoice(userId, taxedInvoice,
      'taxed-wallet-settlement');
    assert.equal(walletTaxSettlement.status, 'PAID');
    assert.equal((await service.settleInvoice(userId, taxedInvoice,
      'taxed-wallet-settlement')).settlementId, walletTaxSettlement.settlementId);
    const taxedState = await owner.query(`SELECT i.status,
      (SELECT balance_cached::text FROM wallets WHERE user_id=$2 AND currency='PKR') AS balance,
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=$1) AS settlements
      FROM invoices i WHERE i.id=$1`, [taxedInvoice, userId]);
    assert.deepEqual(taxedState.rows[0], {
      status:'PAID', balance:'7.196544', settlements:1,
    });
    const documentRow = await prisma.withPlatformTransaction(tx =>
      tx.invoice.findFirstOrThrow({where:{id:taxedInvoice},select:invoiceDocumentSelect}));
    const pdfData = invoicePdfData(documentRow);
    assert.deepEqual([pdfData.subtotal,pdfData.tax,pdfData.total],
      ['1.000000','0.180000','1.180000']);
    assert.match((await renderInvoicePdf(pdfData)).toString('latin1'), /^%PDF-/);
    const taxedDetail = await new InvoicesService(prisma).get(userId, taxedInvoice);
    assert.equal(new Prisma.Decimal(taxedDetail.outstandingAmount).toFixed(6), '0.000000');
    const beforeCompeting = await owner.query(`SELECT balance_cached::numeric AS balance
      FROM wallets WHERE user_id=$1 AND currency='INR'`,[userId]);
    const competing = await Promise.allSettled(competingInvoices.map((invoice,index) =>
      service.settleInvoice(userId,invoice,`competing-wallet-${index}`)));
    assert.equal(competing.filter(row => row.status === 'fulfilled').length,1);
    assert.equal(competing.filter(row => row.status === 'rejected' &&
      (row.reason as { code?: string }).code === 'WALLET_INSUFFICIENT').length,1);
    const competingState = await owner.query(`SELECT balance_cached::numeric AS balance FROM wallets
      WHERE user_id=$1 AND currency='INR'`,[userId]);
    assert.equal(new Prisma.Decimal(competingState.rows[0]?.balance).toFixed(6),
      new Prisma.Decimal(beforeCompeting.rows[0]?.balance).minus(300).toFixed(6));
    const competingSettlements = await owner.query(`SELECT count(*)::int AS count FROM invoice_settlements
      WHERE invoice_id=ANY($1::uuid[])`,[competingInvoices]);
    assert.equal(competingSettlements.rows[0]?.count,1);
    const noShowReservation = randomUUID(), noShowInvoice = randomUUID();
    await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,reservation_code,status,starts_at,ends_at,
      policy_snapshot,reservation_fee,currency)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'CONFIRMED',now()-interval '30 minutes',
        now()+interval '10 minutes',$9,10,'INR')`,
    [noShowReservation, orgId, userId, stationId, deviceId, evseId, connectorId,
      `NOSHOW-${runId.slice(0,20)}`, JSON.stringify({gracePeriodMinutes:0,
        noShowBehavior:'CREDIT'})]);
    await owner.query(`INSERT INTO invoices(id,organization_id,user_id,reservation_id,
      invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
      VALUES($1,$2,$3,$4,$5,'INR',10,0,10,'ISSUED','{}',now())`,
    [noShowInvoice, orgId, userId, noShowReservation, `PAY-NS-${runId.slice(0,12)}`]);
    const waitForInvoiceLocks = async (expected: number) => {
      const deadline = Date.now() + 1500;
      while (Date.now() < deadline) {
        const result = await owner.query(`SELECT count(*)::int AS waiting FROM pg_locks
          WHERE NOT granted AND
          pid IN (SELECT pid FROM pg_stat_activity WHERE datname=current_database())`);
        if (result.rows[0]?.waiting >= expected) return;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw new Error(`Expected ${expected} invoice-lock waiters`);
    };
    await owner.query('BEGIN');
    let invoiceHeld = true;
    try {
      await owner.query('SELECT id FROM invoices WHERE id=$1 FOR UPDATE', [noShowInvoice]);
      const settlement = service.settleInvoice(userId, noShowInvoice, 'no-show-race-wallet');
      await waitForInvoiceLocks(1);
      const sweeping = reservationService.reconcile();
      await waitForInvoiceLocks(2);
      await owner.query('COMMIT');
      invoiceHeld = false;
      assert.equal((await settlement).status, 'PAID');
      assert.equal(await sweeping, 1);
    } finally {
      if (invoiceHeld) await owner.query('ROLLBACK');
    }
    const noShowState = await owner.query(`SELECT r.status AS reservation_status,
      i.status AS invoice_status,
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=i.id) AS settlements,
      (SELECT count(*)::int FROM credit_notes WHERE invoice_id=i.id) AS credits
      FROM reservations r JOIN invoices i ON i.reservation_id=r.id WHERE r.id=$1`,
    [noShowReservation]);
    assert.deepEqual(noShowState.rows[0], {
      reservation_status:'NO_SHOW', invoice_status:'PAID', settlements:1, credits:0,
    });
    const noShowRefund=await owner.query(`SELECT amount::text AS amount FROM wallet_transactions
      WHERE reservation_id=$1 AND transaction_type='REFUND' AND status='POSTED'`,
    [noShowReservation]);
    assert.deepEqual(noShowRefund.rows,[{amount:'10.000000'}]);
    (service as unknown as {active: PaymentProvider}).active=adapter;
    const refundFunding=await service.initiate(userId,{purpose:'WALLET_TOPUP',amount:'200.00',
      currency:'INR',idempotencyKey:randomUUID()});
    await service.applyPayment({id:`pay_refund_funding_${runId}`,
      orderId:refundFunding.checkout.order_id,amountMinor:20000,
      currency:'INR',status:'CAPTURED'});
    const refundFixture=async(label:string,paid:number,retained:number,walletPaid:boolean)=>{
      const reservationId=randomUUID(),invoiceId=randomUUID(),commandId=randomUUID();
      const startsAt=new Date(Date.now()+60*60_000);
      const endsAt=new Date(startsAt.getTime()+30*60_000);
      await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,
        charging_device_id,evse_id,connector_id,reservation_code,status,starts_at,ends_at,
        policy_snapshot,reservation_fee,currency)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'CONFIRMED',$9,$10,$11,50,'INR')`,
      [reservationId,orgId,userId,stationId,deviceId,evseId,connectorId,
        `${label}-${runId.slice(0,12)}`,startsAt,endsAt,
        JSON.stringify({startsAt:startsAt.toISOString(),cancellationCutoffMinutes:retained?120:0,
          lateCancellationFee:String(retained)})]);
      await owner.query(`INSERT INTO invoices(id,organization_id,user_id,reservation_id,
        invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
        VALUES($1,$2,$3,$4,$5,'INR',50,0,50,'ISSUED','{}',now())`,
      [invoiceId,orgId,userId,reservationId,`${label}-INV-${runId.slice(0,12)}`]);
      if(walletPaid){
        assert.equal((await service.settleInvoice(userId,invoiceId,`${label}-wallet-key`)).status,'PAID');
      }else{
        const intentId=randomUUID(),paymentId=randomUUID();
        await owner.query(`INSERT INTO payment_intents(id,user_id,organization_id,purpose,
          reservation_id,amount,currency,status,idempotency_key)
          VALUES($1,$2,$3,'RESERVATION',$4,$5,'INR','CAPTURED',$6)`,
        [intentId,userId,orgId,reservationId,paid,`${label}-intent`]);
        await owner.query(`INSERT INTO payments(id,payment_intent_id,user_id,provider,
          amount_authorized,amount_captured,currency,status,authorized_at,captured_at)
          VALUES($1,$2,$3,'test',$4,$4,'INR','CAPTURED',now(),now())`,
        [paymentId,intentId,userId,paid]);
        await owner.query(`INSERT INTO invoice_settlements(id,invoice_id,user_id,payment_id,
          amount_applied,currency,applied_at,idempotency_key)
          VALUES($1,$2,$3,$4,$5,'INR',now(),$6)`,
        [randomUUID(),invoiceId,userId,paymentId,paid,`${label}-settlement`]);
        await owner.query('UPDATE invoices SET status=$2 WHERE id=$1',
          [invoiceId,paid===50?'PAID':'PARTIALLY_PAID']);
      }
      await owner.query(`INSERT INTO charger_commands(id,organization_id,charging_device_id,
        command_type,protocol_version,command_payload,status,idempotency_key,requested_at,expires_at)
        VALUES($1,$2,$3,'CANCEL_RESERVATION','1.6J',$4,'PENDING',$5,now(),now()+interval '1 minute')`,
      [commandId,orgId,deviceId,JSON.stringify({action:'CancelReservation',
        reservationId,ocppReservationId:41,connectorNumber:0,evseNumericId:null,
        expiresAt:endsAt.toISOString()}),`CANCEL_RES:${reservationId}`]);
      const attempts=await Promise.all([commandOutbox.dispatch(commandId),
        commandOutbox.dispatch(commandId)]);
      assert.equal(attempts.filter(Boolean).length,1);
      assert.equal(await commandOutbox.dispatch(commandId),false);
      const financial=await owner.query(`SELECT r.status AS reservation_status,
        i.status AS invoice_status,i.grand_total::text AS total,
        COALESCE((SELECT SUM(amount) FROM credit_notes WHERE invoice_id=i.id),0)::text AS credit,
        COALESCE((SELECT SUM(amount_applied) FROM invoice_settlements
          WHERE invoice_id=i.id),0)::text AS paid,
        COALESCE((SELECT SUM(amount) FROM wallet_transactions WHERE reservation_id=r.id
          AND transaction_type='REFUND' AND status='POSTED'),0)::text AS refunded,
        (SELECT count(*)::int FROM wallet_transactions WHERE reservation_id=r.id
          AND transaction_type='REFUND' AND status='POSTED') AS refunds
        FROM reservations r JOIN invoices i ON i.reservation_id=r.id WHERE r.id=$1`,
      [reservationId]);
      return financial.rows[0];
    };
    assert.deepEqual(await refundFixture('card-full',50,10,false),{
      reservation_status:'CANCELLED',invoice_status:'PAID',total:'50.000000',
      credit:'0',paid:'50.000000',refunded:'40.000000',refunds:1});
    assert.deepEqual(await refundFixture('card-partial',20,10,false),{
      reservation_status:'CANCELLED',invoice_status:'CREDITED',total:'50.000000',
      credit:'30.000000',paid:'20.000000',refunded:'10.000000',refunds:1});
    assert.deepEqual(await refundFixture('wallet-full',50,0,true),{
      reservation_status:'CANCELLED',invoice_status:'PAID',total:'50.000000',
      credit:'0',paid:'50.000000',refunded:'50.000000',refunds:1});
    const refundLedger=await owner.query(`SELECT transaction_group_id,
      SUM(debit_amount)::text AS debit,SUM(credit_amount)::text AS credit
      FROM financial_ledger_entries WHERE transaction_group_id IN
        (SELECT transaction_group_id FROM financial_ledger_entries
          WHERE account_code='RESERVATION_REFUND_EXPENSE')
      GROUP BY transaction_group_id HAVING SUM(debit_amount)<>SUM(credit_amount)`);
    assert.equal(refundLedger.rows.length,0);
  } finally {
    await prisma.onApplicationShutdown();
    await owner.end();
  }
});
