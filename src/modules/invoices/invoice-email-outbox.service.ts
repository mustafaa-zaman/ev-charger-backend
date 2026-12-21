import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { ResendInvoiceDelivery, type InvoiceEmailRequest } from '../../integrations/email/resend-invoice.delivery.js';
import { env } from '../../config/env.js';
import { invoiceDocumentSelect, invoicePdfData } from './invoice-document.js';
import { invoiceEmailContent } from './invoice-email.template.js';
import { renderInvoicePdf } from './invoice-pdf.js';

// Reviewed rollout boundary: invoices issued before this instant must never be emailed.
export const INVOICE_EMAIL_ROLLOUT_AT = new Date('2026-12-22T00:00:00.000Z');
const EVENT_TYPES = ['CHARGING_INVOICE_ISSUED', 'RESERVATION_INVOICE_ISSUED'];
const PROVIDER_WINDOW_MS = 23 * 60 * 60_000; // margin inside Resend's 24-hour window
const MAX_ATTEMPTS = 8;

type Claim = { id: string; aggregate_id: string; payload: Prisma.JsonValue;
  publish_attempts: number; occurred_at: Date };
type Snapshot = { body: string; recipient: string; firstAttemptAt: string };
function snapshot(payload: Prisma.JsonValue): Snapshot | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
    !('invoiceEmail' in payload)) return null;
  const value = payload.invoiceEmail;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    typeof value.body !== 'string' || typeof value.recipient !== 'string' ||
    typeof value.firstAttemptAt !== 'string') return null;
  return value as Snapshot;
}

/** Invoice-only delivery; operational OCPP outbox events remain untouched. */
@Injectable()
export class InvoiceEmailOutboxService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(InvoiceEmailOutboxService.name);
  private readonly from = env.RESEND_FROM_EMAIL ?? (env.RESEND_VERIFIED_DOMAIN
    ? `no-reply@${env.RESEND_VERIFIED_DOMAIN}` : null);
  private readonly delivery = env.RESEND_API_KEY && this.from
    ? new ResendInvoiceDelivery(env.RESEND_API_KEY) : null;
  private timer?: ReturnType<typeof setInterval>;
  private draining = false;

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    if (!this.delivery) return;
    this.timer = setInterval(() => void this.run(), 30_000);
    this.timer.unref();
    void this.run();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  private async run() {
    try { await this.drain(); }
    catch (error) { this.logger.error({ message: 'Invoice email worker failed',
      errorType: error instanceof Error ? error.name : 'UnknownError' }); }
  }

  async drain(limit = 5): Promise<number> {
    if (!this.delivery || this.draining) return 0;
    this.draining = true;
    let processed = 0;
    try {
      for (let i = 0; i < limit; i++) {
        const event = await this.claim();
        if (!event) break;
        try { await this.process(event); }
        catch (error) {
          await this.terminal(event, event.publish_attempts >= MAX_ATTEMPTS
            ? 'DELIVERY_UNCERTAIN:PROCESSING_ERROR' : 'RETRY:PROCESSING_ERROR');
          this.logger.error({ message: 'Invoice email event processing failed',
            eventId: event.id, errorType: error instanceof Error ? error.name : 'UnknownError' });
        }
        processed++;
      }
    } finally { this.draining = false; }
    return processed;
  }

  private claim(): Promise<Claim | null> {
    return this.prisma.withPlatformTransaction(async tx => {
      const rows = await tx.$queryRaw<Claim[]>`
        UPDATE outbox_events e SET publish_attempts=e.publish_attempts+1,
          updated_at=now()
        WHERE e.id=(
          SELECT candidate.id FROM outbox_events candidate
          WHERE candidate.aggregate_type='INVOICE'
            AND candidate.event_type IN ('CHARGING_INVOICE_ISSUED','RESERVATION_INVOICE_ISSUED')
            AND candidate.occurred_at>=${INVOICE_EMAIL_ROLLOUT_AT}
            AND candidate.published_at IS NULL
            AND candidate.publish_attempts<${MAX_ATTEMPTS}
            AND (candidate.last_error IS NULL OR
              candidate.last_error NOT LIKE 'DEAD:%' AND
              candidate.last_error NOT LIKE 'DELIVERY_UNCERTAIN:%')
            AND (candidate.publish_attempts=0 OR
              candidate.updated_at<now()-interval '60 seconds')
            AND NOT EXISTS (SELECT 1 FROM outbox_events older
              WHERE older.aggregate_type='INVOICE'
                AND older.aggregate_id=candidate.aggregate_id
                AND older.event_type IN ('CHARGING_INVOICE_ISSUED','RESERVATION_INVOICE_ISSUED')
                AND older.published_at IS NULL
                AND (older.occurred_at,older.id)<(candidate.occurred_at,candidate.id))
          ORDER BY candidate.occurred_at,candidate.id LIMIT 1
          FOR UPDATE OF candidate SKIP LOCKED
        )
        RETURNING e.id,e.aggregate_id,e.payload,e.publish_attempts,e.occurred_at`;
      return rows[0] ?? null;
    });
  }

  private async process(event: Claim): Promise<void> {
    if (await this.invoiceEventResolved(event.aggregate_id)) {
      await this.finish(event, 'SKIPPED:DUPLICATE_EVENT');
      return;
    }
    let prepared = snapshot(event.payload);
    if (!prepared) {
      const invoice = await this.prisma.withPlatformTransaction(async tx => {
        const row = await tx.invoice.findUnique({ where: { id: event.aggregate_id },
          select: { ...invoiceDocumentSelect, id: true, user_id: true,
            user: { select: { email: true, email_verified_at: true, status: true } } } });
        if (!row || !row.issued_at || row.issued_at < INVOICE_EMAIL_ROLLOUT_AT ||
          !['ISSUED', 'PARTIALLY_PAID', 'PAID', 'CREDITED'].includes(row.status)) return null;
        if (!row.user.email || !row.user.email_verified_at || row.user.status !== 'ACTIVE') return null;
        const disabled = await tx.notificationPreference.findFirst({ where: {
          user_id: row.user_id, channel: 'EMAIL', category: 'BILLING', enabled: false },
          select: { id: true } });
        return disabled ? null : row;
      });
      if (!invoice) { await this.finish(event, 'SKIPPED:INELIGIBLE'); return; }
      const document = invoicePdfData(invoice);
      const pdf = await renderInvoicePdf(document);
      const content = invoiceEmailContent(document);
      const request: InvoiceEmailRequest = {
        from: this.from!, to: [invoice.user.email!], ...content,
        attachments: [{ filename: `${invoice.invoice_number.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`,
          content: pdf.toString('base64'), content_type: 'application/pdf' }],
      };
      prepared = { body: JSON.stringify(request), recipient: invoice.user.email!,
        firstAttemptAt: new Date().toISOString() };
      const payload = event.payload && typeof event.payload === 'object' &&
        !Array.isArray(event.payload) ? event.payload : {};
      const saved = await this.prisma.withPlatformTransaction(tx => tx.outboxEvent.updateMany({
        where: { id: event.id, publish_attempts: event.publish_attempts, published_at: null },
        data: { payload: { ...payload, invoiceEmail: prepared } as Prisma.InputJsonValue },
      }));
      if (saved.count !== 1) return;
    }
    if (Date.now() - Date.parse(prepared.firstAttemptAt) >= PROVIDER_WINDOW_MS ||
      !Number.isFinite(Date.parse(prepared.firstAttemptAt))) {
      await this.terminal(event, 'DELIVERY_UNCERTAIN:IDEMPOTENCY_WINDOW');
      return;
    }
    // A changed or unverified recipient must not receive an old prepared request.
    const current = await this.prisma.withPlatformTransaction(tx => tx.invoice.findUnique({
      where: { id: event.aggregate_id }, select: { user: {
        select: { email: true, email_verified_at: true, status: true } } },
    }));
    if (!current || current.user.email !== prepared.recipient ||
      !current.user.email_verified_at || current.user.status !== 'ACTIVE') {
      await this.terminal(event, 'DELIVERY_UNCERTAIN:RECIPIENT_CHANGED');
      return;
    }
    const result = await this.delivery!.send(prepared.body,
      `invoice-issued/${event.aggregate_id}`);
    if (result.kind === 'SENT') {
      await this.prisma.withPlatformTransaction(async tx => {
        await tx.$queryRaw`SELECT id FROM invoices WHERE id=${event.aggregate_id}::uuid FOR UPDATE`;
        const marker = await tx.outboxEvent.findFirst({ where: { aggregate_type: 'INVOICE',
          aggregate_id: event.aggregate_id, event_type: 'INVOICE_EMAIL_SENT' }, select: { id: true } });
        if (!marker) await tx.outboxEvent.create({ data: { aggregate_type: 'INVOICE',
          aggregate_id: event.aggregate_id, event_type: 'INVOICE_EMAIL_SENT',
          payload: { invoiceId: event.aggregate_id, sourceEventId: event.id,
            providerMessageId: result.providerId }, occurred_at: new Date(),
          published_at: new Date() } });
        await tx.outboxEvent.updateMany({ where: { id: event.id,
          publish_attempts: event.publish_attempts, published_at: null },
          data: { published_at: new Date(), last_error: null } });
      });
      return;
    }
    if (result.kind === 'DEAD' || event.publish_attempts >= MAX_ATTEMPTS)
      await this.terminal(event, `${result.kind === 'DEAD' &&
        result.code !== 'IDEMPOTENCY_CONFLICT' ? 'DEAD' : 'DELIVERY_UNCERTAIN'}:${result.code}`);
    else await this.terminal(event, `RETRY:${result.code}`);
  }

  private invoiceEventResolved(invoiceId: string): Promise<boolean> {
    return this.prisma.withPlatformTransaction(async tx => Boolean(await tx.outboxEvent.findFirst({
      where: { aggregate_type: 'INVOICE', aggregate_id: invoiceId, OR: [
        { event_type: 'INVOICE_EMAIL_SENT' },
        { event_type: { in: EVENT_TYPES }, published_at: { not: null } },
      ] }, select: { id: true } })));
  }
  private async finish(event: Claim, reason: string): Promise<void> {
    await this.prisma.withPlatformTransaction(tx => tx.outboxEvent.updateMany({
      where: { id: event.id, publish_attempts: event.publish_attempts, published_at: null },
      data: { published_at: new Date(), last_error: reason },
    }));
  }
  private async terminal(event: Claim, reason: string): Promise<void> {
    await this.prisma.withPlatformTransaction(tx => tx.outboxEvent.updateMany({
      where: { id: event.id, publish_attempts: event.publish_attempts, published_at: null },
      data: { last_error: reason },
    }));
    if (reason.startsWith('DELIVERY_UNCERTAIN:')) this.logger.warn({
      message: 'Invoice email delivery needs operator review',
      invoiceId: event.aggregate_id, eventId: event.id, reason });
  }
}
