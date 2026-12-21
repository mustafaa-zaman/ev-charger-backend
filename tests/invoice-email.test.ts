import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ResendInvoiceDelivery } from '../src/integrations/email/resend-invoice.delivery.js';
import { invoiceEmailContent } from '../src/modules/invoices/invoice-email.template.js';
import { invoicePdfData } from '../src/modules/invoices/invoice-document.js';
import { Prisma } from '../src/generated/prisma/client.js';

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
  let outcome: 'timeout' | 'success' | 'conflict' | 'rate' = 'timeout';
  const fake = async (_url: string | URL | Request, init?: RequestInit) => {
    sent.push({ body: String(init?.body), key: String((init?.headers as Record<string, string>)?.['Idempotency-Key']) });
    if (outcome === 'timeout') throw new Error('network');
    if (outcome === 'conflict') return new Response(JSON.stringify({ name: 'invalid_idempotent_request' }),
      { status: 409 });
    if (outcome === 'rate') return new Response('', { status: 429 });
    return new Response(JSON.stringify({ id: 'mail-1' }), { status: 200 });
  };
  const client = new ResendInvoiceDelivery('private-test-key', fake as typeof fetch);
  const body = JSON.stringify({ to: ['a@example.test'], attachments: [{ content: 'bytes' }] });
  assert.deepEqual(await client.send(body, 'invoice-issued/invoice-1'),
    { kind: 'RETRY', code: 'NETWORK_OUTCOME_UNKNOWN' });
  outcome = 'rate';
  assert.deepEqual(await client.send(body, 'invoice-issued/invoice-1'),
    { kind: 'RETRY', code: 'HTTP_429' });
  outcome = 'success';
  assert.deepEqual(await client.send(body, 'invoice-issued/invoice-1'),
    { kind: 'SENT', providerId: 'mail-1' });
  outcome = 'conflict';
  assert.deepEqual(await client.send(body, 'invoice-issued/invoice-1'),
    { kind: 'DEAD', code: 'IDEMPOTENCY_CONFLICT' });
  assert.equal(new Set(sent.map(item => item.body)).size, 1);
  assert.equal(new Set(sent.map(item => item.key)).size, 1);
});
