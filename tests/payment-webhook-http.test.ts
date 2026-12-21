import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Module, VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { PrismaModule } from '../src/database/prisma.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { PaymentsModule } from '../src/modules/payments/payments.module.js';
import { PaymentCheckoutService } from '../src/modules/payments/payment-checkout.service.js';
import type { PaymentProvider } from '../src/modules/payments/payment-provider.js';

const target = new URL(process.env.DATABASE_URL ?? '');
if (target.hostname !== '127.0.0.1' || target.pathname !== '/ev_payment_test')
  throw new Error('HTTP webhook test requires disposable ev_payment_test database');

@Module({ imports: [PrismaModule, PaymentsModule] })
class TestModule {}

test('Fastify verifies the original webhook bytes before durable storage', async () => {
  const app = await NestFactory.create<NestFastifyApplication>(TestModule,
    new FastifyAdapter(), { rawBody: true, logger: false });
  const owner = new pg.Client({ connectionString: process.env.PAYMENT_VERIFY_DATABASE_URL });
  await owner.connect();
  try {
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    await app.init();
    const service = app.get(PaymentCheckoutService);
    (service as unknown as { active: PaymentProvider }).active = {
      key: 'RAZORPAY_TEST', checkoutKey: 'rzp_test_public',
      parseWebhook: payload => ({ event: String(payload.event ?? ''), kind: 'ignored' }),
      verifyWebhook: (body: Buffer, signature: string) =>
        createHmac('sha256', 'webhook-test-only').update(body).digest('hex') === signature,
    } as PaymentProvider;
    const eventId = `http_${randomUUID()}`;
    const payload = '{ "event" : "noop" }';
    const signature = createHmac('sha256', 'webhook-test-only').update(payload).digest('hex');
    const fastify = app.getHttpAdapter().getInstance();
    const started = Date.now();
    const accepted = await fastify.inject({ method: 'POST', url: '/api/v1/payments/webhooks/razorpay',
      headers: { 'content-type': 'application/json', 'x-razorpay-signature': signature,
        'x-razorpay-event-id': eventId }, payload });
    assert.equal(accepted.statusCode, 201);
    assert.ok(Date.now() - started < 5_000);
    const stored = await owner.query(`SELECT processing_status, signature_verified FROM payment_webhook_events
      WHERE provider='RAZORPAY_TEST' AND provider_event_id=$1`, [eventId]);
    assert.equal(stored.rows[0]?.processing_status, 'RECEIVED');
    assert.equal(stored.rows[0]?.signature_verified, true);
    const rejected = await fastify.inject({ method: 'POST', url: '/api/v1/payments/webhooks/razorpay',
      headers: { 'content-type': 'application/json', 'x-razorpay-signature': signature,
        'x-razorpay-event-id': `invalid_${eventId}` }, payload: '{"event":"noop"}' });
    assert.equal(rejected.statusCode, 400);
    const invalidStored = await owner.query(`SELECT count(*)::int AS count FROM payment_webhook_events
      WHERE provider_event_id=$1`, [`invalid_${eventId}`]);
    assert.equal(invalidStored.rows[0]?.count, 0);
    const prisma = app.get(PrismaService);
    const originalTransaction = prisma.withPaymentTransaction.bind(prisma);
    (prisma as unknown as { withPaymentTransaction: unknown }).withPaymentTransaction = async () => {
      throw new Error('temporary database outage');
    };
    let storageFailed: { statusCode: number };
    try { storageFailed = await fastify.inject({ method: 'POST',
      url: '/api/v1/payments/webhooks/razorpay', headers: {
        'content-type': 'application/json', 'x-razorpay-signature': signature,
        'x-razorpay-event-id': `storage_${eventId}` }, payload }); }
    finally { (prisma as unknown as { withPaymentTransaction: unknown }).withPaymentTransaction = originalTransaction; }
    assert.equal(storageFailed.statusCode, 500);
    const unstored = await owner.query(`SELECT count(*)::int AS count FROM payment_webhook_events
      WHERE provider_event_id=$1`, [`storage_${eventId}`]);
    assert.equal(unstored.rows[0]?.count, 0);
  } finally { await app.close(); await owner.end(); }
});
