import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { RazorpayAdapter } from '../src/modules/payments/razorpay.adapter.js';

const creds = { keyId: 'rzp_test_example', keySecret: 'server-only-key', webhookSecret: 'different-webhook-key' };

test('checkout and raw webhook signatures use separate keys and exact bytes', () => {
  assert.throws(() => new RazorpayAdapter({ ...creds, keyId: 'rzp_live_example' }),
    /test-mode/);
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

test('fetched provider records must match the requested identifier', async () => {
  const adapter = new RazorpayAdapter(creds, (async (url: string | URL | Request) => {
    const path = String(url);
    if (path.includes('/orders/')) return Response.json({ id: 'order_other',
      amount: 100, currency: 'INR', status: 'created' });
    if (path.includes('/refunds/')) return Response.json({ id: 'rfnd_other',
      payment_id: 'pay_12345', amount: 100, currency: 'INR', status: 'processed' });
    return Response.json({ id: 'pay_other', order_id: 'order_12345',
      amount: 100, currency: 'INR', status: 'captured' });
  }) as typeof fetch);
  await assert.rejects(() => adapter.fetchOrder('order_12345'), /order mismatch/);
  await assert.rejects(() => adapter.fetchPayment('pay_12345'), /payment mismatch/);
  await assert.rejects(() => adapter.fetchRefund('rfnd_12345'), /refund mismatch/);
});

test('receipt recovery matches exact orders and rejects incomplete provider pages', async () => {
  const adapter = new RazorpayAdapter(creds, (async (url: string | URL | Request) => {
    assert.ok(String(url).includes('receipt=st_exact'));
    return Response.json({ items: [
      { id: 'order_other', receipt: 'st_exact_suffix', amount: 100,
        currency: 'INR', status: 'created' },
      { id: 'order_12345', receipt: 'st_exact', amount: 100,
        currency: 'INR', status: 'created' },
    ] });
  }) as typeof fetch);
  assert.deepEqual((await adapter.findOrdersByReceipt('st_exact')).map(row => row.id),
    ['order_12345']);
  await assert.rejects(() => adapter.findOrdersByReceipt('../other'));
  const invalid = new RazorpayAdapter(creds,
    (async () => Response.json({ items: null })) as typeof fetch);
  await assert.rejects(() => invalid.findOrdersByReceipt('st_exact'),
    /Invalid payment provider order collection/);
});

test('provider failure never includes response body or credentials', async () => {
  const adapter = new RazorpayAdapter(creds, (async () =>
    new Response(`sensitive ${creds.keySecret}`, { status: 400 })) as typeof fetch);
  await assert.rejects(() => adapter.fetchOrder('order_12345'), (error: Error) =>
    error.message === 'Payment provider request failed (400)');
});

test('order payment enumeration rejects unrelated payment evidence', async () => {
  const adapter = new RazorpayAdapter(creds, (async () => Response.json({
    items: [{ id: 'pay_12345', order_id: 'order_other', amount: 100,
      currency: 'INR', status: 'captured' }], count: 1,
  })) as typeof fetch);
  await assert.rejects(() => adapter.fetchPaymentsForOrder('order_12345'),
    /Order payment mismatch/);
});

test('Route payment transfer is held and settlement is not inferred from transfer acceptance', async () => {
  const seen: Array<{ url: string; body: unknown }> = [];
  const transport = (async (url: string | URL | Request, options?: RequestInit) => {
    seen.push({ url: String(url), body: options?.body ? JSON.parse(String(options.body)) : null });
    const transfer = { id: 'trf_12345', source: 'pay_12345', recipient: 'acc_12345',
      amount: 975, currency: 'INR', status: 'processed',
      settlement_status: 'pending', recipient_settlement_id: null };
    if (String(url).endsWith('/reversals')) return Response.json({ id: 'rvrsl_12345',
      transfer_id: 'trf_12345', amount: 125, currency: 'INR' });
    if (String(url).endsWith('/transfers/trf_12345')) return Response.json(transfer);
    return Response.json({ entity: 'collection', count: 1, items: [transfer] });
  }) as typeof fetch;
  const adapter = new RazorpayAdapter(creds, transport);
  const created = await adapter.createPaymentTransfer({ paymentId: 'pay_12345',
    linkedAccountId: 'acc_12345', amountMinor: 975, currency: 'INR' });
  assert.equal(created.settlementStatus, 'pending');
  assert.equal(created.settlementId, null);
  assert.deepEqual(seen[0]?.body, { transfers: [{ account: 'acc_12345',
    amount: 975, currency: 'INR', on_hold: true }] });
  assert.equal((await adapter.fetchTransfer('trf_12345')).status, 'processed');
  assert.equal((await adapter.reverseTransfer({ transferId: 'trf_12345',
    amountMinor: 125 })).id, 'rvrsl_12345');
  await assert.rejects(() => adapter.createPaymentTransfer({ paymentId: 'pay_12345',
    linkedAccountId: '../secret', amountMinor: 975, currency: 'INR' }));
  await assert.rejects(() => adapter.fetchTransfer('../secret'));
});

test('Route never accepts a transfer to another linked account', async () => {
  const adapter = new RazorpayAdapter(creds, (async () => Response.json({ entity: 'collection',
    count: 1, items: [{ id: 'trf_12345', source: 'pay_12345', recipient: 'acc_other',
      amount: 975, currency: 'INR', status: 'processed', settlement_status: 'pending',
      recipient_settlement_id: null }],
  })) as typeof fetch);
  await assert.rejects(() => adapter.createPaymentTransfer({ paymentId: 'pay_12345',
    linkedAccountId: 'acc_12345', amountMinor: 975, currency: 'INR' }), /transfer mismatch/);
});
