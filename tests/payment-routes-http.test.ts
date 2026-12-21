import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { Prisma } from '../src/generated/prisma/client.js';
import type { PaymentProvider, ProviderOrder, ProviderPayment } from '../src/modules/payments/payment-provider.js';

const appUrl = new URL(process.env.DATABASE_URL ?? '');
const ownerUrl = new URL(process.env.PAYMENT_VERIFY_DATABASE_URL ?? '');
for (const url of [appUrl, ownerUrl]) {
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/ev_payment_test')
    throw new Error('Payment HTTP tests require isolated ev_payment_test URLs');
}

test('payment routes enforce ownership, signatures, input validation and one financial effect', async () => {
  process.env.NODE_ENV = 'test';
  process.env.AUTH_SIGNING_KEY_BASE64 = randomBytes(32).toString('base64');
  process.env.OTP_HASH_KEY_BASE64 = randomBytes(32).toString('base64');
  // The compiled app preserves decorator metadata used by class-validator.
  const { AppModule } = await import('../dist/app.module.js');
  const { PrismaService } = await import('../dist/database/prisma.service.js');
  const { SessionTokenService } = await import('../dist/modules/auth/session-tokens.js');
  const { PaymentCheckoutService } = await import('../dist/modules/payments/payment-checkout.service.js');
  const { HttpExceptionFilter } = await import('../dist/common/http-exception.filter.js');
  const { RejectNulPipe } = await import('../dist/common/reject-nul.pipe.js');
  const owner = new pg.Client({ connectionString: ownerUrl.toString() });
  await owner.connect();
  const app = await NestFactory.create<NestFastifyApplication>(AppModule,
    new FastifyAdapter(), { rawBody: true, logger: false });
  const ids = Array.from({ length: 9 }, () => randomUUID());
  const [userId, otherId, orgId, stationId, deviceId, evseId, connectorId, sessionId, invoiceId] = ids;
  const runId = randomUUID().replaceAll('-', '');
  const orders = new Map<string, ProviderOrder>();
  const payments = new Map<string, ProviderPayment>();
  const webhookSecret = 'isolated-webhook-secret';
  const checkoutSecret = 'isolated-checkout-secret';
  const provider: PaymentProvider = {
    key: `RZP_${runId.slice(0, 16)}`, checkoutKey: 'rzp_test_public', mode: 'test', currency: 'INR',
    supportsCurrency: currency => currency === 'INR',
    toMinor: amount => {
      const units = amount.mul(100);
      if (!units.isInteger() || units.lt(100)) throw new Error('Unsupported amount');
      return units.toNumber();
    },
    fromMinor: units => new Prisma.Decimal(units).div(100),
    parseWebhook: payload => ({ event: String(payload.event ?? ''), kind: 'ignored' }),
    createOrder: async input => {
      const order = { ...input, id: `order_${randomUUID().replaceAll('-', '')}`, status: 'created' };
      orders.set(order.id, order);
      return order;
    },
    findOrdersByReceipt: async receipt => [...orders.values()].filter(order => order.receipt === receipt),
    fetchOrderState: async id => {
      const attempts = [...payments.values()].filter(payment => payment.orderId === id);
      return { order: { ...orders.get(id)!, status: attempts.some(payment =>
        payment.status === 'CAPTURED') ? 'paid' : attempts.length ? 'attempted' : 'created' },
      payments: attempts };
    },
    fetchPayment: async id => payments.get(id)!,
    capturePayment: async id => payments.get(id)!,
    fetchRefund: async () => { throw new Error('not used'); },
    verifyCheckout: (orderId, paymentId, signature) => signature === createHmac('sha256',
      checkoutSecret).update(`${orderId}|${paymentId}`).digest('hex'),
    verifyWebhook: (raw, signature) => signature === createHmac('sha256', webhookSecret)
      .update(raw).digest('hex'),
  };
  const sessionsPrisma = new PrismaService();
  try {
    await owner.query(`INSERT INTO users(id,first_name,email,status) VALUES
      ($1,'Payment Owner',$3,'ACTIVE'),($2,'Other Owner',$4,'ACTIVE')`,
    [userId, otherId, `pay-http-${runId}@example.test`, `other-http-${runId}@example.test`]);
    await owner.query(`INSERT INTO organizations(id,name,slug,country_code,default_currency,
      default_timezone,status) VALUES($1,'Payment HTTP',$2,'IN','INR','Asia/Kolkata','ACTIVE')`,
    [orgId, `pay-http-${runId}`]);
    await owner.query(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,
      country_code,latitude,longitude,timezone,status,opening_type)
      VALUES($1,$2,'Payment HTTP',$3,'Street','Delhi','IN',28.6,77.2,'Asia/Kolkata','ACTIVE','24_HOURS')`,
    [stationId, orgId, `pay-http-station-${runId}`]);
    await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,
      protocol_version,charge_point_identity,connection_status)
      VALUES($1,$2,$3,'1.6J',$4,'DISCONNECTED')`,
    [deviceId, orgId, stationId, `pay-http-cp-${runId}`]);
    await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,
      evse_uid,status) VALUES($1,$2,$3,$4,'1','AVAILABLE')`, [evseId, orgId, stationId, deviceId]);
    await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,
      evse_id,connector_number,connector_standard,power_type,current_status)
      VALUES($1,$2,$3,$4,$5,1,'CCS2','DC','AVAILABLE')`,
    [connectorId, orgId, stationId, deviceId, evseId]);
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,status,start_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP')`,
    [sessionId, orgId, userId, stationId, deviceId, evseId, connectorId]);
    await owner.query(`INSERT INTO invoices(id,organization_id,user_id,charging_session_id,
      invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
      VALUES($1,$2,$3,$4,$5,'INR',7.123456,0,7.123456,'ISSUED','{}',now())`,
    [invoiceId, orgId, userId, sessionId, `PAY-HTTP-${runId}`]);
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useGlobalPipes(new RejectNulPipe(), new ValidationPipe({ whitelist: true,
      forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
    const checkout = app.get(PaymentCheckoutService);
    (checkout as unknown as { active: PaymentProvider }).active = provider;
    const sessions = new SessionTokenService(sessionsPrisma,
      Buffer.from(process.env.AUTH_SIGNING_KEY_BASE64, 'base64'));
    const token = (await sessions.issue(userId)).accessToken;
    const otherToken = (await sessions.issue(otherId)).accessToken;
    const call = (method: 'GET' | 'POST', path: string, payload?: object, accessToken?: string) =>
      app.inject({ method, url: `/api/v1${path}`, payload,
        headers: accessToken ? { authorization: `Bearer ${accessToken}` } : undefined });

    assert.equal((await call('GET', '/payments/providers')).statusCode, 401);
    const providers = await call('GET', '/payments/providers', undefined, token);
    assert.equal(providers.statusCode, 200);
    assert.equal(providers.json().data[0].checkoutKey, 'rzp_test_public');
    assert.equal(providers.body.includes(checkoutSecret), false);
    assert.equal(providers.body.includes(webhookSecret), false);

    for (const amount of ['0', '0.000000', '-1', 'abc', '0.0000001',
      '123456789012345.00', '0.50']) {
      const rejected = await call('POST', '/payments/intents', { purpose: 'WALLET_TOPUP',
        amount, currency: 'INR', idempotencyKey: `invalid-${amount}-${runId}` }, token);
      assert.equal(rejected.statusCode, 400, `${amount}: ${rejected.body}`);
    }

    const start = await call('POST', '/payments/intents', { purpose: 'WALLET_TOPUP',
      amount: '20.00', currency: 'INR', idempotencyKey: `http-${runId}` }, token);
    assert.equal(start.statusCode, 201, start.body);
    const { paymentId, checkout: options } = start.json().data;
    const providerPaymentId = `pay_${runId}`;
    payments.set(providerPaymentId, { id: providerPaymentId, orderId: options.order_id,
      amountMinor: 2000, currency: 'INR', status: 'CAPTURED' });
    const confirmation = { paymentId, orderId: options.order_id, providerPaymentId,
      signature: createHmac('sha256', checkoutSecret)
        .update(`${options.order_id}|${providerPaymentId}`).digest('hex') };
    assert.equal((await call('POST', '/payments/confirm', confirmation)).statusCode, 401);
    assert.equal((await call('POST', '/payments/confirm', confirmation, otherToken)).statusCode, 404);
    const invalidConfirm = await call('POST', '/payments/confirm', { paymentId: 'bad' }, token);
    assert.equal(invalidConfirm.statusCode, 400, invalidConfirm.body);
    assert.equal((await call('POST', '/payments/confirm', { ...confirmation,
      signature: '0'.repeat(64) }, token)).statusCode, 400);
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM wallet_transactions
      WHERE user_id=$1 AND transaction_type='TOPUP' AND status='POSTED'`,
    [userId])).rows[0].count, 0);
    const confirmed = await call('POST', '/payments/confirm', confirmation, token);
    assert.equal(confirmed.statusCode, 201, confirmed.body);
    assert.equal(confirmed.json().data.status, 'CAPTURED');
    assert.equal((await call('POST', '/payments/confirm', confirmation, token)).statusCode, 201);
    const credited = await owner.query(`SELECT count(*)::int AS count FROM wallet_transactions
      WHERE user_id=$1 AND transaction_type='TOPUP' AND status='POSTED'`, [userId]);
    assert.equal(credited.rows[0].count, 1);

    const eventId = `event_${runId}`;
    const raw = Buffer.from(JSON.stringify({ event: 'payment.captured',
      payload: { payment: { entity: { id: providerPaymentId } } } }));
    const signature = createHmac('sha256', webhookSecret).update(raw).digest('hex');
    const sendWebhook = (body: Buffer, signed: string) => app.inject({ method: 'POST',
      url: '/api/v1/payments/webhooks/razorpay', payload: body,
      headers: { 'content-type': 'application/json', 'x-razorpay-event-id': eventId,
        'x-razorpay-signature': signed } });
    assert.equal((await sendWebhook(raw, 'bad')).statusCode, 400);
    assert.equal((await app.inject({ method: 'POST',
      url: '/api/v1/payments/webhooks/razorpay', payload: raw,
      headers: { 'content-type': 'application/json', 'x-razorpay-signature': signature } })).statusCode, 400);
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM payment_webhook_events
      WHERE provider_event_id=$1`, [eventId])).rows[0].count, 0);
    assert.equal((await sendWebhook(raw, signature)).statusCode, 201);
    assert.equal((await sendWebhook(raw, signature)).statusCode, 201);
    await checkout.processPendingEvents();
    const events = await owner.query(`SELECT count(*)::int AS count FROM payment_webhook_events
      WHERE provider_event_id=$1`, [eventId]);
    assert.equal(events.rows[0].count, 1);
    const creditsAfterWebhook = await owner.query(`SELECT count(*)::int AS count FROM wallet_transactions
      WHERE user_id=$1 AND transaction_type='TOPUP' AND status='POSTED'`, [userId]);
    assert.equal(creditsAfterWebhook.rows[0].count, 1);

    assert.equal((await call('POST', `/invoices/${invoiceId}/settle`,
      { idempotencyKey: 'wallet' })).statusCode, 401);
    assert.equal((await call('POST', `/invoices/${invoiceId}/settle`,
      { idempotencyKey: 'wallet' }, otherToken)).statusCode, 404);
    assert.equal((await call('POST', '/invoices/bad/settle',
      { idempotencyKey: 'wallet' }, token)).statusCode, 400);
    assert.equal((await call('POST', `/invoices/${invoiceId}/settle`,
      { idempotencyKey: '' }, token)).statusCode, 400);
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM invoice_settlements
      WHERE invoice_id=$1`, [invoiceId])).rows[0].count, 0);
    const settled = await call('POST', `/invoices/${invoiceId}/settle`,
      { idempotencyKey: 'wallet' }, token);
    assert.equal(settled.statusCode, 201, settled.body);
    const replay = await call('POST', `/invoices/${invoiceId}/settle`,
      { idempotencyKey: 'wallet' }, token);
    assert.equal(replay.statusCode, 201);
    assert.equal(replay.json().data.settlementId, settled.json().data.settlementId);
    const effect = await owner.query(`SELECT w.balance_cached::text AS balance,
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=$2) AS settlements,
      (SELECT amount_applied::text FROM invoice_settlements WHERE invoice_id=$2) AS applied
      FROM wallets w WHERE w.user_id=$1`, [userId, invoiceId]);
    assert.equal(effect.rows[0].balance, '12.876544');
    assert.equal(effect.rows[0].settlements, 1);
    assert.equal(effect.rows[0].applied, '7.123456');
  } finally {
    await app.close();
    await sessionsPrisma.onApplicationShutdown();
    await owner.end();
  }
});
