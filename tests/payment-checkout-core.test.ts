import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '../src/generated/prisma/client.js';
import { PaymentCheckoutService } from '../src/modules/payments/payment-checkout.service.js';
import type { PaymentProvider, ProviderPayment } from '../src/modules/payments/payment-provider.js';

const intentId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const markerId = '33333333-3333-4333-8333-333333333333';
const walletId = '44444444-4444-4444-8444-444444444444';

function fixture() {
  const amount = new Prisma.Decimal(500);
  const intent = { id: intentId, user_id: userId, wallet_id: walletId, organization_id: null,
    charging_session_id: null, reservation_id: null, amount, currency: 'INR',
    purpose: 'WALLET_TOPUP', status: 'PENDING' };
  const marker = { id: markerId, payment_intent_id: intentId, user_id: userId,
    provider: 'RAZORPAY', provider_order_id: 'order_123', provider_payment_id: null,
    status: 'REQUIRES_ACTION', payment_intent: intent };
  const attempts = new Map<string, Record<string, unknown>>();
  let credits = 0;
  let ledgers = 0;
  const tx = {
    $queryRaw: async () => [],
    payment: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) =>
        where.provider_payment_id === null ? marker : attempts.get(String(where.provider_payment_id)) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const attempt = { id: '55555555-5555-4555-8555-555555555555', ...data };
        attempts.set(String(data.provider_payment_id), attempt);
        return attempt;
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const attempt = [...attempts.values()].find(row => row.id === where.id)!;
        Object.assign(attempt, data);
        return attempt;
      },
    },
    paymentIntent: {
      findUniqueOrThrow: async () => intent,
      update: async ({ data }: { data: Record<string, unknown> }) => { Object.assign(intent, data); return intent; },
    },
    walletTransaction: {
      findFirst: async () => credits ? { id: 'credit' } : null,
      create: async () => { credits++; return { id: 'credit' }; },
    },
    financialLedgerEntry: { createMany: async ({ data }: { data: unknown[] }) => { ledgers += data.length; } },
  };
  const db = { withPaymentTransaction: async <T>(work: (transaction: typeof tx) => Promise<T>) => work(tx) };
  const service = new PaymentCheckoutService(db as never);
  (service as unknown as { active: PaymentProvider }).active = {
    key: 'RAZORPAY', checkoutKey: 'rzp_test_public',
    toMinor: (value: Prisma.Decimal) => value.mul(100).toNumber(),
  } as PaymentProvider;
  return { service, intent, attempts, get credits() { return credits; },
    get ledgers() { return ledgers; } };
}

const captured: ProviderPayment = { id: 'pay_123', orderId: 'order_123',
  amountMinor: 50000, currency: 'INR', status: 'CAPTURED' };

test('captured top-up records one attempt, one wallet credit, and one balanced ledger pair', async () => {
  const state = fixture();
  assert.deepEqual(await state.service.applyPayment(captured),
    { paymentId: '55555555-5555-4555-8555-555555555555', status: 'CAPTURED' });
  assert.equal(state.credits, 1);
  assert.equal(state.ledgers, 2);
  await state.service.applyPayment(captured);
  assert.equal(state.credits, 1);
  assert.equal(state.ledgers, 2);
});

test('failed attempt may be followed by a distinct captured attempt on the same order', async () => {
  const state = fixture();
  assert.equal((await state.service.applyPayment({ ...captured, id: 'pay_failed', status: 'FAILED' })).status,
    'FAILED');
  assert.equal(state.credits, 0);
  assert.equal((await state.service.applyPayment(captured)).status, 'CAPTURED');
  assert.equal(state.attempts.size, 2);
  assert.equal(state.credits, 1);
});

test('amount and currency mismatches never create a wallet credit', async () => {
  const state = fixture();
  await assert.rejects(state.service.applyPayment({ ...captured, amountMinor: 49900 }), /mismatch/);
  await assert.rejects(state.service.applyPayment({ ...captured, currency: 'USD' }), /mismatch/);
  assert.equal(state.credits, 0);
});
