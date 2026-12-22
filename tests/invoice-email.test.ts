import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { ResendInvoiceDelivery } from '../src/integrations/email/resend-invoice.delivery.js';
import { invoiceEmailContent } from '../src/modules/invoices/invoice-email.template.js';
import { invoicePdfData } from '../src/modules/invoices/invoice-document.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { InvoiceEmailOutboxService } from '../src/modules/invoices/invoice-email-outbox.service.js';
import { PrismaService } from '../src/database/prisma.service.js';

test('invoice email escapes supplier and reads invoice amounts without billing recalculation', () => {
  const row = { invoice_number: 'INV-1', currency: 'PKR', status: 'ISSUED',
    issued_at: new Date('2026-12-22T00:01:00Z'), subtotal: new Prisma.Decimal('100.123456'),
    tax_total: new Prisma.Decimal('15.234567'), grand_total: new Prisma.Decimal('115.358023'),
    billing_snapshot: { legal: { supplierName: '<script>alert(1)</script>' } },
    invoice_items: [{ description: '<img src=x>', quantity: new Prisma.Decimal(1),
      unit_price: new Prisma.Decimal('100.123456'), line_total: new Prisma.Decimal('115.358023') }],
  };
  const data = invoicePdfData(row);
  const content = invoiceEmailContent(data);
  assert.match(content.html, /&lt;script&gt;/);
  assert.doesNotMatch(content.html, /<script>/);
  assert.match(content.text, /Tax: 15.234567 PKR/);
  assert.match(content.text, /Total: 115.358023 PKR/);
  assert.equal(data.due, '115.358023');
});

test('Resend reuses byte-identical body and key, classifies ambiguous outcomes safely', async () => {
  const sent: Array<{ body: string; key: string }> = [];
  let outcome: 'timeout' | 'success' | 'conflict' | 'rate' | 'unauthorized' |
    'forbidden' | 'server' = 'timeout';
  const fake = async (_url: string | URL | Request, init?: RequestInit) => {
    sent.push({ body: String(init?.body), key: String((init?.headers as Record<string, string>)?.['Idempotency-Key']) });
    if (outcome === 'timeout') throw new Error('network');
    if (outcome === 'conflict') return new Response(JSON.stringify({ name: 'invalid_idempotent_request' }),
      { status: 409 });
    if (outcome === 'rate') return new Response('', { status: 429,
      headers: { 'Retry-After': '300' } });
    if (outcome === 'unauthorized') return new Response('', { status: 401 });
    if (outcome === 'forbidden') return new Response('', { status: 403 });
    if (outcome === 'server') return new Response('', { status: 503 });
    return new Response(JSON.stringify({ id: 'mail-1' }), { status: 200 });
  };
  const client = new ResendInvoiceDelivery('private-test-key', fake as typeof fetch);
  const body = JSON.stringify({ to: ['a@example.test'], attachments: [{ content: 'bytes' }] });
  assert.deepEqual(await client.send(body, 'invoice-issued/invoice-1'),
    { kind: 'RETRY', code: 'NETWORK_OUTCOME_UNKNOWN', uncertain: true });
  outcome = 'rate';
  assert.deepEqual(await client.send(body, 'invoice-issued/invoice-1'),
    { kind: 'RETRY', code: 'HTTP_429', uncertain: false, retryAfterMs: 300_000 });
  outcome = 'unauthorized';
  assert.deepEqual(await client.send(body, 'invoice-issued/invoice-1'),
    { kind: 'RETRY', code: 'CONFIG_HTTP_401', uncertain: false });
  outcome = 'forbidden';
  assert.deepEqual(await client.send(body, 'invoice-issued/invoice-1'),
    { kind: 'RETRY', code: 'CONFIG_HTTP_403', uncertain: false });
  outcome = 'server';
  assert.deepEqual(await client.send(body, 'invoice-issued/invoice-1'),
    { kind: 'RETRY', code: 'HTTP_503', uncertain: true });
  outcome = 'success';
  assert.deepEqual(await client.send(body, 'invoice-issued/invoice-1'),
    { kind: 'SENT', providerId: 'mail-1' });
  outcome = 'conflict';
  assert.deepEqual(await client.send(body, 'invoice-issued/invoice-1'),
    { kind: 'DEAD', code: 'IDEMPOTENCY_CONFLICT', uncertain: true });
  assert.equal(new Set(sent.map(item => item.body)).size, 1);
  assert.equal(new Set(sent.map(item => item.key)).size, 1);
});

test('invoice email worker defaults to disabled and rejects invalid boolean settings', () => {
  for (const [setting, expected] of [[undefined, 'false'], ['false', 'false'],
    ['true', 'true']] as const) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module',
      '-e', "import { env } from './src/config/env.ts'; process.stdout.write(env.INVOICE_EMAIL_WORKER_ENABLED)"],
    { cwd: process.cwd(), encoding: 'utf8', env: { NODE_ENV: 'test',
      ...(setting === undefined ? {} : { INVOICE_EMAIL_WORKER_ENABLED: setting }) } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
  const invalid = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module',
    '-e', "import './src/config/env.ts'"], { cwd: process.cwd(), encoding: 'utf8',
    env: { NODE_ENV: 'test', INVOICE_EMAIL_WORKER_ENABLED: 'yes' } });
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /INVOICE_EMAIL_WORKER_ENABLED/);
});

test('invoice email worker stays disabled by default', async () => {
  const worker = new InvoiceEmailOutboxService({} as PrismaService);
  (worker as unknown as { delivery: ResendInvoiceDelivery }).delivery =
    new ResendInvoiceDelivery('test-only', async () => { throw new Error('unexpected send'); });
  assert.equal(await worker.drain(), 0);
});
