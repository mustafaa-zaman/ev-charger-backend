// Real PostgreSQL state transitions with a deterministic Razorpay test transport.
import 'dotenv/config';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { Test } from '@nestjs/testing';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';

const db = process.env.DB_VERIFY_DATABASE;
if (!/^ev_charger_payments_checkout_verify(?:_[a-z0-9]+)?$/.test(db ?? ''))
  throw new Error('Use only a disposable payment checkout verification database');
const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl = new URL(process.env.DATABASE_URL!);
ownerUrl.pathname = appUrl.pathname = `/${db}`;
if (ownerUrl.hostname !== '127.0.0.1' || appUrl.hostname !== '127.0.0.1')
  throw new Error('Payment checkout verification requires local PostgreSQL');
const owner = new pg.Client({ connectionString: ownerUrl.toString() });
await owner.connect();
const userId = randomUUID(), otherUserId = randomUUID();
const keyId = 'rzp_test_checkout_fixture';
const keySecret = 'disposable-checkout-signature-key';
try {
  await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
  await owner.query('GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA public TO ev_charger_app');
  await owner.query(`INSERT INTO users(id,first_name,email,status) VALUES
    ($1,'Checkout','checkout@example.test','ACTIVE'),
    ($2,'Other','other-checkout@example.test','ACTIVE')`, [userId,otherUserId]);
  process.env.DATABASE_URL = appUrl.toString();
  process.env.PAYMENT_TEST_MODE_ENABLED = 'true';
  process.env.RAZORPAY_TEST_KEY_ID = keyId;
  process.env.RAZORPAY_TEST_KEY_SECRET = keySecret;
  process.env.RAZORPAY_TEST_WEBHOOK_SECRET = 'disposable-webhook-key';
  process.env.AUTH_SIGNING_KEY_BASE64 = randomBytes(32).toString('base64');
  process.env.OTP_HASH_KEY_BASE64 = randomBytes(32).toString('base64');
  process.env.OCPP_PUBLIC_WSS_BASE_URL = 'wss://ocpp-fixture.example.test';
  const [{ PrismaService }, { PaymentCheckoutService }, { RazorpayAdapter }] = await Promise.all([
    import('../src/database/prisma.service.js'),
    import('../src/modules/payments/payment-checkout.service.js'),
    import('../src/modules/payments/razorpay.adapter.js'),
  ]);
  let fetchedStatus = 'authorized';
  let createCalls = 0;
  const transport = (async (url: string | URL | Request, options?: RequestInit) => {
    const path = String(url);
    if (path.endsWith('/orders') && options?.method === 'POST') {
      createCalls++;
      const body = JSON.parse(String(options.body));
      return Response.json({ id: 'order_checkout123', amount: body.amount,
        currency: body.currency, status: 'created' });
    }
    if (path.endsWith('/payments/pay_checkout123')) return Response.json({
      id: 'pay_checkout123', order_id: 'order_checkout123', amount: 1234,
      currency: 'INR', status: fetchedStatus });
    throw new Error('Unexpected provider request');
  }) as typeof fetch;
  const prisma = new PrismaService();
  const workflow = new PaymentCheckoutService(prisma,
    new RazorpayAdapter({ keyId, keySecret, webhookSecret: 'disposable-webhook-key' }, transport),
    keyId);
  try {
    const request = { amount: '12.34', currency: 'INR', idempotencyKey: randomUUID() };
    const checkout = await workflow.createWalletTopup(userId, request);
    assert.equal(checkout.amountMinor, 1234);
    assert.equal(checkout.orderId, 'order_checkout123');
    assert.deepEqual(await workflow.createWalletTopup(userId, request), checkout);
    assert.equal(createCalls, 1);
    await assert.rejects(workflow.createWalletTopup(userId, { ...request, amount: '15.00' }),
      (error: Error & { code?: string }) => error.code === 'IDEMPOTENCY_CONFLICT');
    await assert.rejects(workflow.createWalletTopup(userId, { ...request,
      idempotencyKey: randomUUID(), amount: '0.001' }),
      (error: Error & { code?: string }) => error.code === 'INVALID_TOPUP_AMOUNT');
    const signature = createHmac('sha256', keySecret)
      .update('order_checkout123|pay_checkout123').digest('hex');
    const confirmation = { intentId: checkout.intentId,
      paymentId: 'pay_checkout123', signature };
    await assert.rejects(workflow.confirmWalletTopup(otherUserId, confirmation),
      (error: Error & { code?: string }) => error.code === 'PAYMENT_ORDER_NOT_FOUND');
    await assert.rejects(workflow.confirmWalletTopup(userId, {
      ...confirmation, signature: '0'.repeat(64) }),
      (error: Error & { code?: string }) => error.code === 'PAYMENT_SIGNATURE_INVALID');
    assert.deepEqual(await workflow.confirmWalletTopup(userId, confirmation),
      { status: 'AUTHORIZED', credited: false });
    const before = await owner.query('SELECT balance_cached::text AS balance FROM wallets WHERE user_id=$1',
      [userId]);
    assert.equal(before.rows[0]?.balance, '0.000000');
    fetchedStatus = 'captured';
    const confirmed = await Promise.all([
      workflow.confirmWalletTopup(userId, confirmation),
      workflow.confirmWalletTopup(userId, confirmation),
    ]);
    assert.deepEqual(confirmed, [{ status: 'CAPTURED', credited: true },
      { status: 'CAPTURED', credited: true }]);
    const proof = await owner.query(`SELECT w.balance_cached::text AS balance,
      (SELECT count(*)::int FROM wallet_transactions WHERE wallet_id=w.id AND status='POSTED') AS credits,
      (SELECT count(*)::int FROM payments WHERE user_id=w.user_id AND status='CAPTURED') AS captures,
      (SELECT count(*)::int FROM financial_ledger_entries WHERE user_id=w.user_id) AS ledger_entries
      FROM wallets w WHERE w.user_id=$1`, [userId]);
    assert.deepEqual(proof.rows[0], { balance: '12.340000', credits: 1,
      captures: 1, ledger_entries: 2 });
    const eventId = 'evt_checkout123';
    const raw = Buffer.from(JSON.stringify({ event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_checkout123',
        customer_email: 'must-not-persist@example.test' } } } }));
    const webhookSignature = createHmac('sha256', 'disposable-webhook-key')
      .update(raw).digest('hex');
    await assert.rejects(workflow.acceptWebhook(Buffer.from(raw.toString() + ' '),
      webhookSignature, eventId),
    (error: Error & { code?: string }) => error.code === 'PAYMENT_WEBHOOK_INVALID');
    assert.deepEqual(await workflow.acceptWebhook(raw, webhookSignature, eventId),
      { status: 'CAPTURED', credited: true });
    assert.deepEqual(await workflow.acceptWebhook(raw, webhookSignature, eventId),
      { status: 'CAPTURED', credited: true });
    const webhook = await owner.query(`SELECT processing_status,payload::text AS payload
      FROM payment_webhook_events WHERE provider_event_id=$1`, [eventId]);
    assert.equal(webhook.rowCount, 1);
    assert.equal(webhook.rows[0]?.processing_status, 'PROCESSED');
    assert.equal(webhook.rows[0]?.payload.includes('must-not-persist'), false);
    const customerDb = new pg.Client({ connectionString: appUrl.toString() });
    await customerDb.connect();
    try {
      await customerDb.query('BEGIN');
      await customerDb.query('SELECT set_config($1,$2,true)', ['app.user_id',userId]);
      assert.equal((await customerDb.query('SELECT count(*)::int AS n FROM payment_webhook_events'))
        .rows[0]?.n,0);
      await assert.rejects(customerDb.query(`INSERT INTO payment_webhook_events(provider,
        provider_event_id,event_type,payload,signature_verified,processing_status,received_at)
        VALUES('RAZORPAY','evt_forged','payment.captured','{}',true,'PROCESSED',now())`),
      (error: Error & { code?: string }) => error.code === '42501');
      await customerDb.query('ROLLBACK');
    } finally { await customerDb.end(); }
    const [{ AppModule }, { SessionTokenService }, { HttpExceptionFilter },
      { RejectNulPipe }] = await Promise.all([
      import('../src/app.module.js'), import('../src/modules/auth/session-tokens.js'),
      import('../src/common/http-exception.filter.js'),
      import('../src/common/reject-nul.pipe.js'),
    ]);
    const tokenService = new SessionTokenService(prisma,
      Buffer.from(process.env.AUTH_SIGNING_KEY_BASE64!, 'base64'));
    const ownerToken = (await tokenService.issue(userId)).accessToken;
    const otherToken = (await tokenService.issue(otherUserId)).accessToken;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = transport;
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter(),
      { rawBody: true });
    try {
      app.setGlobalPrefix('api');
      app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
      app.useGlobalPipes(new RejectNulPipe(), new ValidationPipe({
        whitelist: true, forbidNonWhitelisted: true, transform: true }));
      app.useGlobalFilters(new HttpExceptionFilter());
      await app.init(); await app.getHttpAdapter().getInstance().ready();
      const topupUrl = '/api/v1/payments/intents';
      const confirmUrl = '/api/v1/payments/confirm';
      const topupBody = { purpose: 'WALLET_TOPUP', ...request };
      const anonymous = await app.inject({ method: 'POST', url: topupUrl, payload: topupBody });
      assert.equal(anonymous.statusCode, 401);
      const badAmount = await app.inject({ method: 'POST', url: topupUrl,
        payload: { ...topupBody, amount: '0.001' },
        headers: { authorization: `Bearer ${ownerToken}` } });
      assert.equal(badAmount.statusCode, 422);
      const ownerCheckout = await app.inject({ method: 'POST', url: topupUrl,
        payload: topupBody, headers: { authorization: `Bearer ${ownerToken}` } });
      assert.equal(ownerCheckout.statusCode, 201, ownerCheckout.body);
      assert.equal(ownerCheckout.json().data.orderId, checkout.orderId);
      const foreign = await app.inject({ method: 'POST', url: confirmUrl,
        payload: confirmation, headers: { authorization: `Bearer ${otherToken}` } });
      assert.equal(foreign.statusCode, 404, foreign.body);
      const ownerConfirmed = await app.inject({ method: 'POST', url: confirmUrl,
        payload: confirmation, headers: { authorization: `Bearer ${ownerToken}` } });
      assert.equal(ownerConfirmed.statusCode, 201, ownerConfirmed.body);
      assert.equal(ownerConfirmed.json().data.status, 'CAPTURED');
      const noSignature = await app.inject({ method: 'POST',
        url: '/api/v1/payments/webhooks/razorpay', payload: raw.toString(),
        headers: { 'content-type': 'application/json' } });
      assert.equal(noSignature.statusCode, 403, noSignature.body);
      const signed = await app.inject({ method: 'POST',
        url: '/api/v1/payments/webhooks/razorpay', payload: raw.toString(),
        headers: { 'content-type': 'application/json',
          'x-razorpay-signature': webhookSignature, 'x-razorpay-event-id': eventId } });
      assert.equal(signed.statusCode, 201, signed.body);
      assert.equal(signed.json().data.status, 'CAPTURED');
    } finally { await app.close(); globalThis.fetch = originalFetch; }
  } finally { await prisma.onApplicationShutdown(); }
  console.log('PASS: test checkout idempotency, ownership, signature, capture-only credit and balanced ledger');
} finally { await owner.end(); }
