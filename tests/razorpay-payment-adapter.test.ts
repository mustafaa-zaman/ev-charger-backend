import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import Razorpay from 'razorpay';
import { Prisma } from '../src/generated/prisma/client.js';
import { RazorpayAdapter } from '../src/modules/payments/razorpay.adapter.js';
import { ProviderTemporaryError } from '../src/modules/payments/payment-provider.js';

const key = 'rzp_test_public';
const secret = 'test-api-secret';
const webhookSecret = 'test-webhook-secret';
function client(overrides: Record<string, unknown> = {}) {
  return { orders: {
    create: async (input: Record<string, unknown>) => ({ id: 'order_123', ...input, status: 'created' }),
    all: async () => ({ items: [
      { id: 'order_456', amount: 50000, currency: 'INR', receipt: 'receipt_1234', status: 'created' },
      { id: 'order_123', amount: 50000, currency: 'INR', receipt: 'receipt_123', status: 'created' },
    ] }),
    fetch: async () => ({ id: 'order_123', amount: 50000, currency: 'INR',
      receipt: 'receipt_123', status: 'attempted', attempts: 2 }),
    fetchPayments: async () => ({ items: [
      { id: 'pay_failed', order_id: 'order_123', amount: 50000, currency: 'INR', status: 'failed' },
      { id: 'pay_success', order_id: 'order_123', amount: 50000, currency: 'INR', status: 'captured' },
    ] }),
  }, payments: {
    fetch: async () => ({ id: 'pay_success', order_id: 'order_123', amount: 50000,
      currency: 'INR', status: 'captured' }),
    capture: async () => ({ id: 'pay_success', order_id: 'order_123', amount: 50000,
      currency: 'INR', status: 'captured' }),
  }, refunds: { fetch: async () => ({ id: 'rfnd_123', payment_id: 'pay_success',
    amount: 12500, currency: 'INR', status: 'processed' }) }, ...overrides } as unknown as Razorpay;
}
function adapter(sdk = client()) { return new RazorpayAdapter(key, secret, webhookSecret, sdk); }

test('uses official SDK order methods, validates amount, and recovers exact receipt', async () => {
  const gateway = adapter();
  assert.equal((await gateway.createOrder({ amountMinor: 50000, currency: 'INR',
    receipt: 'receipt_123' })).id, 'order_123');
  assert.deepEqual((await gateway.findOrdersByReceipt('receipt_123')).map(row => row.id), ['order_123']);
  const mismatch = adapter(client({ orders: { create: async () => ({ id: 'order_123',
    amount: 40000, currency: 'INR', receipt: 'receipt_123', status: 'created' }) } }));
  await assert.rejects(mismatch.createOrder({ amountMinor: 50000, currency: 'INR',
    receipt: 'receipt_123' }), /mismatch/);
});

test('uses official SDK payment and refund methods and maps provider statuses', async () => {
  const gateway = adapter();
  const state = await gateway.fetchOrderState('order_123');
  assert.equal(state.order.status, 'attempted');
  assert.deepEqual(state.payments.map(row => row.status),
    ['FAILED', 'CAPTURED']);
  const incomplete = adapter(client({ orders: {
    fetch: async () => ({ id: 'order_123', amount: 50000, currency: 'INR',
      receipt: 'receipt_123', status: 'attempted', attempts: 2 }),
    fetchPayments: async () => ({ items: [
      { id: 'pay_failed', order_id: 'order_123', amount: 50000,
        currency: 'INR', status: 'failed' },
    ] }),
  } }));
  await assert.rejects(incomplete.fetchOrderState('order_123'), /incomplete/);
  assert.equal((await gateway.fetchPayment('pay_success')).status, 'CAPTURED');
  assert.equal((await gateway.capturePayment('pay_success', 50000, 'INR')).status, 'CAPTURED');
  assert.equal((await gateway.fetchRefund('rfnd_123')).status, 'SUCCEEDED');
});

test('classifies provider outages without treating definitive client errors as temporary', async () => {
  for (const failure of [{ statusCode: 503 }, { statusCode: 429 },
    { code: 'ETIMEDOUT' }, new TypeError('SDK transport response unavailable')]) {
    const gateway = adapter(client({ payments: { fetch: async () => { throw failure; } } }));
    await assert.rejects(gateway.fetchPayment('pay_success'), ProviderTemporaryError);
  }
  const rejected = adapter(client({ payments: { fetch: async () => {
    throw { statusCode: 400 };
  } } }));
  await assert.rejects(rejected.fetchPayment('pay_success'), /Payment provider request failed/);
});

test('distinguishes uncaptured refunds from full and partial captured refunds', async () => {
  const uncaptured = { id: 'pay_uncaptured', order_id: 'order_123', amount: 50000,
    currency: 'INR', status: 'refunded', captured: false, refund_status: 'full',
    amount_refunded: 50000 };
  const full = { ...uncaptured, id: 'pay_full', captured: true };
  const partial = { ...uncaptured, id: 'pay_partial', status: 'captured', captured: true,
    refund_status: 'partial', amount_refunded: 12500 };
  const records = new Map([uncaptured, full, partial].map(row => [row.id, row]));
  const gateway = adapter(client({ payments: { fetch: async (id: string) => records.get(id) },
    orders: { fetch: async () => ({ id: 'order_123', amount: 50000, currency: 'INR',
      receipt: 'receipt_123', status: 'paid', attempts: 1 }),
    fetchPayments: async () => ({ items: [full] }) } }));
  assert.equal((await gateway.fetchPayment('pay_uncaptured')).status, 'FAILED');
  assert.equal((await gateway.fetchPayment('pay_full')).status, 'REFUNDED_CAPTURED');
  assert.equal((await gateway.fetchPayment('pay_partial')).status, 'REFUNDED_CAPTURED');
  const state = await gateway.fetchOrderState('order_123');
  assert.equal(state.order.status, 'paid');
  assert.deepEqual(state.payments.map(row => row.status), ['REFUNDED_CAPTURED']);
  const ambiguous = adapter(client({ payments: { fetch: async () =>
    ({ ...uncaptured, captured: undefined }) } }));
  await assert.rejects(ambiguous.fetchPayment('pay_uncaptured'), /Ambiguous provider refund state/);
});

test('uses SDK signature utilities with the stored order and original webhook body', () => {
  const gateway = adapter();
  const checkout = createHmac('sha256', secret).update('order_123|pay_success').digest('hex');
  assert.equal(gateway.verifyCheckout('order_123', 'pay_success', checkout), true);
  assert.equal(gateway.verifyCheckout('order_123', 'pay_failed', checkout), false);
  const raw = Buffer.from('{ "event" : "payment.captured" }');
  const signature = createHmac('sha256', webhookSecret).update(raw).digest('hex');
  assert.equal(gateway.verifyWebhook(raw, signature), true);
  assert.equal(gateway.verifyWebhook(Buffer.from(JSON.stringify(JSON.parse(raw.toString()))), signature), false);
  assert.equal(gateway.verifyCheckout('bad-order', 'pay_success', checkout), false);
  assert.equal(gateway.verifyCheckout('order_123', 'bad-payment', checkout), false);
});

test('keeps Razorpay INR precision and interprets only Razorpay webhook fields', () => {
  const gateway = adapter();
  assert.equal(gateway.currency, 'INR');
  assert.equal(gateway.toMinor(new Prisma.Decimal('2.12')), 212);
  assert.equal(gateway.fromMinor(212).toString(), '2.12');
  assert.throws(() => gateway.toMinor(new Prisma.Decimal('2.123456')));
  assert.throws(() => gateway.toMinor(new Prisma.Decimal('0.99')));
  assert.deepEqual(gateway.parseWebhook({ event: 'payment.captured',
    payload: { payment: { entity: { id: 'pay_success' } } } }),
  { event: 'payment.captured', kind: 'payment', providerId: 'pay_success' });
  assert.deepEqual(gateway.parseWebhook({ event: 'refund.processed',
    payload: { refund: { entity: { id: 'rfnd_123' } } } }),
  { event: 'refund.processed', kind: 'refund', providerId: 'rfnd_123' });
});

test('bounds SDK network waits and treats a network error as an unresolved order', async () => {
  const real = new RazorpayAdapter(key, secret, webhookSecret);
  const internal = (real as unknown as { sdk: { api: { rq: { defaults: { timeout: number } } } } }).sdk;
  assert.equal(internal.api.rq.defaults.timeout, 10_000);
  const failing = adapter(client({ orders: { create: async () => { throw new Error('ECONNRESET secret'); } } }));
  await assert.rejects(failing.createOrder({ amountMinor: 50000, currency: 'INR',
    receipt: 'receipt_123' }), (error: Error & { definitive?: boolean }) =>
    error.message === 'Payment provider order request failed' && error.definitive === false);
});

test('classifies SDK order rejection separately from ambiguous throttling', async () => {
  for (const [statusCode, definitive] of [[400, true], [401, true], [429, false], [500, false]] as const) {
    const gateway = adapter(client({ orders: { create: async () => { throw { statusCode }; } } }));
    await assert.rejects(gateway.createOrder({ amountMinor: 50000, currency: 'INR',
      receipt: 'receipt_123' }), (error: Error & { definitive?: boolean }) =>
      error.message === 'Payment provider order request failed' && error.definitive === definitive);
  }
});

test('actual SDK timeout leaves one order and recovers it through receipt lookup', async () => {
  let creates = 0;
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.method === 'POST' && request.url === '/v1/orders') {
      creates++;
      setTimeout(() => response.end(JSON.stringify({ id: 'order_timeout', amount: 50000,
        currency: 'INR', receipt: 'receipt_timeout', status: 'created' })), 100);
    } else if (request.method === 'GET' && request.url?.startsWith('/v1/orders?')) {
      response.end(JSON.stringify({ items: [{ id: 'order_timeout', amount: 50000,
        currency: 'INR', receipt: 'receipt_timeout', status: 'created' }] }));
    } else { response.statusCode = 404; response.end('{}'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const gateway = new RazorpayAdapter(key, secret, webhookSecret);
    const internal = (gateway as unknown as { sdk: { api: { rq: { defaults: {
      baseURL: string; timeout: number } } } } }).sdk;
    internal.api.rq.defaults.baseURL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    internal.api.rq.defaults.timeout = 20;
    await assert.rejects(gateway.createOrder({ amountMinor: 50000, currency: 'INR',
      receipt: 'receipt_timeout' }), (error: Error & { definitive?: boolean }) =>
      error.message === 'Payment provider order request failed' && error.definitive === false);
    internal.api.rq.defaults.timeout = 1_000;
    assert.equal((await gateway.findOrdersByReceipt('receipt_timeout'))[0]?.id, 'order_timeout');
    assert.equal(creates, 1);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('namespaces test and live records by credential mode', () => {
  assert.equal(adapter().key, 'RAZORPAY_TEST');
  assert.equal(new RazorpayAdapter('rzp_live_public', secret, webhookSecret, client()).key,
    'RAZORPAY_LIVE');
});

test('production configuration rejects test credentials before payments can run', () => {
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module',
    '-e', "import('./src/config/env.ts')"], { cwd: process.cwd(), encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://example:example@127.0.0.1:5432/example',
      OCPP_PUBLIC_WSS_BASE_URL: 'wss://ocpp.example.test',
      RAZORPAY_KEY_ID: 'rzp_test_public', RAZORPAY_KEY_SECRET: 'test-only',
      RAZORPAY_WEBHOOK_SECRET: 'test-only' } });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Razorpay test credentials cannot fund production wallets/);
});
