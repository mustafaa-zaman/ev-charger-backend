import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { RazorpayAdapter } from '../src/modules/payments/razorpay.adapter.js';

const creds = { keyId: 'rzp_test_example', keySecret: 'server-only-key', webhookSecret: 'different-webhook-key' };

test('checkout and raw webhook signatures use separate keys and exact bytes', () => {
  const adapter = new RazorpayAdapter(creds);
  const orderId = 'order_12345', paymentId = 'pay_67890';
  const signature = createHmac('sha256', creds.keySecret)
    .update(`${orderId}|${paymentId}`).digest('hex');
  assert.equal(adapter.verifyCheckout({ orderId, paymentId, signature }), true);
  assert.equal(adapter.verifyCheckout({ orderId, paymentId: 'pay_other', signature }), false);
  assert.equal(adapter.verifyCheckout({ orderId, paymentId, signature: 'bad' }), false);
  const body = Buffer.from('{"event":"payment.captured","x": 1}');
  const webhookSignature = createHmac('sha256', creds.webhookSecret).update(body).digest('hex');
  assert.equal(adapter.verifyWebhook(body, webhookSignature), true);
  assert.equal(adapter.verifyWebhook(Buffer.from('{"event":"payment.captured","x":1}'), webhookSignature), false);
  assert.equal(adapter.verifyWebhook(body, signature), false);
});

test('order and refund requests use integer paise and reject provider mismatches', async () => {
  const seen: Array<{ url: string; options: RequestInit }> = [];
  const transport = (async (url: string | URL | Request, options?: RequestInit) => {
    seen.push({ url: String(url), options: options! });
    if (String(url).endsWith('/orders')) return Response.json({
      id: 'order_12345', amount: 12345, currency: 'INR', status: 'created' });
    if (String(url).endsWith('/refund')) return Response.json({
      id: 'rfnd_12345', payment_id: 'pay_12345', amount: 500,
      currency: 'INR', status: 'pending' });
    if (String(url).endsWith('/capture')) return Response.json({
      id: 'pay_12345', order_id: 'order_12345', amount: 12345,
      currency: 'INR', status: 'captured' });
    return Response.json({ id: 'pay_12345', order_id: 'order_12345',
      amount: 12345, currency: 'INR', status: 'captured' });
  }) as typeof fetch;
  const adapter = new RazorpayAdapter(creds, transport);
  assert.equal((await adapter.createOrder({ amountMinor: 12345, currency: 'INR', receipt: 'test_1' })).id,
    'order_12345');
  assert.deepEqual(JSON.parse(seen[0]!.options.body as string),
    { amount: 12345, currency: 'INR', receipt: 'test_1' });
  assert.equal((await adapter.fetchPayment('pay_12345')).status, 'captured');
  assert.equal((await adapter.capturePayment({ paymentId: 'pay_12345', amountMinor: 12345,
    currency: 'INR' })).status, 'captured');
  assert.deepEqual(JSON.parse(seen[2]!.options.body as string),
    { amount: 12345, currency: 'INR' });
  assert.equal((await adapter.createRefund({ paymentId: 'pay_12345', amountMinor: 500,
    receipt: 'refund_1' })).id, 'rfnd_12345');
  assert.deepEqual(JSON.parse(seen[3]!.options.body as string),
    { amount: 500, receipt: 'refund_1' });
  await assert.rejects(() => adapter.fetchPayment('../secret'));
  await assert.rejects(() => adapter.createOrder({ amountMinor: 1.5, currency: 'INR', receipt: 'x' }));
  await assert.rejects(() => adapter.createOrder({ amountMinor: 100, currency: 'USD', receipt: 'x' }));
  await assert.rejects(() => adapter.capturePayment({ paymentId: 'pay_12345',
    amountMinor: 1.5, currency: 'INR' }));
});

test('capture is never accepted from a mismatched provider response', async () => {
  const adapter = new RazorpayAdapter(creds, (async () => Response.json({
    id: 'pay_other', order_id: 'order_12345', amount: 12345,
    currency: 'INR', status: 'captured',
  })) as typeof fetch);
  await assert.rejects(() => adapter.capturePayment({ paymentId: 'pay_12345',
    amountMinor: 12345, currency: 'INR' }), /capture mismatch/);
});

test('provider failure never includes response body or credentials', async () => {
  const adapter = new RazorpayAdapter(creds, (async () =>
    new Response(`sensitive ${creds.keySecret}`, { status: 400 })) as typeof fetch);
  await assert.rejects(() => adapter.fetchOrder('order_12345'), (error: Error) =>
    error.message === 'Payment provider request failed (400)');
});
