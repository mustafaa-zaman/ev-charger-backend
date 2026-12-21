import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { ResendInvoiceDelivery, type InvoiceEmailRequest } from '../../integrations/email/resend-invoice.delivery.js';
import { env } from '../../config/env.js';
import { invoiceDocumentSelect, invoicePdfData } from './invoice-document.js';
import { invoiceEmailContent } from './invoice-email.template.js';
import { renderInvoicePdf } from './invoice-pdf.js';

// Set this once to the owner-approved UTC activation instant before deployment.
// A null value is a safe rollout gate: no invoice email claims or sends.
export const INVOICE_EMAIL_ROLLOUT_AT: Date | null = null;
const EVENT_TYPES = ['CHARGING_INVOICE_ISSUED', 'RESERVATION_INVOICE_ISSUED'];
const PROVIDER_WINDOW_MS = 23 * 60 * 60_000; // margin inside Resend's 24-hour window
const MAX_ATTEMPTS = 8;
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000,
  3 * 60 * 60_000, 6 * 60 * 60_000, 12 * 60 * 60_000];

type Claim = { id: string; aggregate_id: string; payload: Prisma.JsonValue;
  publish_attempts: number; occurred_at: Date; claim_token: string };
type Snapshot = { body: string; recipient: string; firstAttemptAt: string;
  uncertain?: boolean };
function snapshot(payload: Prisma.JsonValue): Snapshot | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
    !('invoiceEmail' in payload)) return null;
  const value = payload.invoiceEmail;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    typeof value.body !== 'string' || typeof value.recipient !== 'string' ||
    typeof value.firstAttemptAt !== 'string') return null;
  return value as Snapshot;
}

function originalPayload(payload: Prisma.JsonValue): Record<string, Prisma.JsonValue> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
  return Object.fromEntries(Object.entries(payload).filter(([key]) =>
    key !== 'invoiceEmail' && key !== 'invoiceEmailRetryAt' &&
    key !== 'invoiceEmailClaimToken')) as Record<string, Prisma.JsonValue>;
}

function ownedWhere(event: Claim): Prisma.OutboxEventWhereInput {
  return { id: event.id, publish_attempts: event.publish_attempts,
    published_at: null, payload: { path: ['invoiceEmailClaimToken'], equals: event.claim_token } };
}

function retryDelayMs(attempts: number, retryAfterMs?: number): number {
  return Math.max(RETRY_DELAYS_MS[Math.min(Math.max(attempts - 1, 0),
    RETRY_DELAYS_MS.length - 1)]!, retryAfterMs ?? 0);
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
  private rolloutAt: Date | null = INVOICE_EMAIL_ROLLOUT_AT;

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    if (!this.delivery || !this.rolloutAt) return;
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
    if (!this.delivery || !this.rolloutAt || this.draining) return 0;
    this.draining = true;
    let processed = 0;
    try {
      for (let i = 0; i < limit; i++) {
        const event = await this.claim();
        if (!event) break;
        try { await this.process(event); }
        catch (error) {
          await this.retryProcessingError(event);
          this.logger.error({ message: 'Invoice email event processing failed',
            eventId: event.id, errorType: error instanceof Error ? error.name : 'UnknownError' });
        }
        processed++;
      }
    } finally { this.draining = false; }
    return processed;
  }

  private claim(): Promise<Claim | null> {
    const cutoff = this.rolloutAt!;
    const claimToken = randomUUID();
    return this.prisma.withPlatformTransaction(async tx => {
      const rows = await tx.$queryRaw<Claim[]>`
        UPDATE outbox_events e SET
          publish_attempts=e.publish_attempts+CASE WHEN e.last_error='CLAIMED' THEN 0 ELSE 1 END,
          last_error='CLAIMED',updated_at=now(),
          payload=jsonb_set(e.payload,'{invoiceEmailClaimToken}',to_jsonb(${claimToken}::text),true)
        WHERE e.id=(
          SELECT candidate.id FROM outbox_events candidate
          WHERE candidate.aggregate_type='INVOICE'
            AND candidate.event_type IN ('CHARGING_INVOICE_ISSUED','RESERVATION_INVOICE_ISSUED')
            AND candidate.occurred_at>=${cutoff}
            AND candidate.published_at IS NULL
            AND (candidate.last_error IS NULL OR
              candidate.last_error NOT LIKE 'DEAD:%' AND
              candidate.last_error NOT LIKE 'DELIVERY_UNCERTAIN:%')
            AND (candidate.publish_attempts=0 OR
              candidate.updated_at<now()-interval '60 seconds' AND
              (candidate.payload->>'invoiceEmailRetryAt' IS NULL OR
                (candidate.payload->>'invoiceEmailRetryAt')::timestamptz<=now()))
            AND NOT EXISTS (SELECT 1 FROM outbox_events older
              WHERE older.aggregate_type='INVOICE'
                AND older.aggregate_id=candidate.aggregate_id
                AND older.event_type IN ('CHARGING_INVOICE_ISSUED','RESERVATION_INVOICE_ISSUED')
                AND older.published_at IS NULL
                AND (older.occurred_at,older.id)<(candidate.occurred_at,candidate.id))
          ORDER BY candidate.occurred_at,candidate.id LIMIT 1
          FOR UPDATE OF candidate SKIP LOCKED
        )
        RETURNING e.id,e.aggregate_id,e.payload,e.publish_attempts,e.occurred_at,
          e.payload->>'invoiceEmailClaimToken' AS claim_token`;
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
      const cutoff = this.rolloutAt!;
      const invoice = await this.prisma.withPlatformTransaction(async tx => {
        const row = await tx.invoice.findUnique({ where: { id: event.aggregate_id },
          select: { ...invoiceDocumentSelect, id: true, user_id: true,
            user: { select: { email: true, email_verified_at: true, status: true } } } });
        if (!row || !row.issued_at || row.issued_at < cutoff ||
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
        firstAttemptAt: new Date().toISOString(), uncertain: false };
      const payload = event.payload && typeof event.payload === 'object' &&
        !Array.isArray(event.payload) ? event.payload : {};
      const saved = await this.prisma.withPlatformTransaction(tx => tx.outboxEvent.updateMany({
        where: ownedWhere(event),
        data: { payload: { ...payload, invoiceEmail: prepared } as Prisma.InputJsonValue },
      }));
      if (saved.count !== 1) return;
    }
    if (!Number.isFinite(Date.parse(prepared.firstAttemptAt)) ||
      prepared.uncertain && Date.now() - Date.parse(prepared.firstAttemptAt) >= PROVIDER_WINDOW_MS) {
      await this.terminal(event, 'DELIVERY_UNCERTAIN:IDEMPOTENCY_WINDOW');
      return;
    }
    // A changed or unverified recipient must not receive an old prepared request.
    const current = await this.prisma.withPlatformTransaction(async tx => {
      const invoice = await tx.invoice.findUnique({ where: { id: event.aggregate_id },
        select: { user_id: true, user: {
          select: { email: true, email_verified_at: true, status: true } } } });
      if (!invoice) return null;
      const disabled = await tx.notificationPreference.findFirst({ where: {
        user_id: invoice.user_id, channel: 'EMAIL', category: 'BILLING', enabled: false },
        select: { id: true } });
      return { ...invoice, disabled: Boolean(disabled) };
    });
    if (!current || current.user.email !== prepared.recipient ||
      !current.user.email_verified_at || current.user.status !== 'ACTIVE' || current.disabled) {
      if (prepared.uncertain) await this.terminal(event,
        'DELIVERY_UNCERTAIN:RECIPIENT_OR_PREFERENCE_CHANGED');
      else await this.finish(event, 'SKIPPED:RECIPIENT_OR_PREFERENCE_CHANGED');
      return;
    }
    const previousUncertain = Boolean(prepared.uncertain);
    // Persist the uncertain state before crossing the network boundary. A process
    // crash on the last attempt can then reclaim the same attempt and safe payload.
    const inFlight = await this.prisma.withPlatformTransaction(async tx => {
      const row = await tx.outboxEvent.findUnique({ where: { id: event.id }, select: { payload: true } });
      if (!row) return false;
      const payload = row.payload && typeof row.payload === 'object' &&
        !Array.isArray(row.payload) ? row.payload : {};
      const nextPayload = { ...payload, invoiceEmail: { ...prepared, uncertain: true } } as Prisma.InputJsonValue;
      const saved = await tx.outboxEvent.updateMany({ where: ownedWhere(event),
        data: { payload: nextPayload } });
      return saved.count === 1;
    });
    if (!inFlight) return;
    const result = await this.delivery!.send(prepared.body,
      `invoice-issued/${event.aggregate_id}`);
    if (result.kind === 'SENT') {
      await this.prisma.withPlatformTransaction(async tx => {
        const owned = await tx.$queryRaw<Array<{ payload: Prisma.JsonValue;
          publish_attempts: number; published_at: Date | null }>>`
          SELECT payload,publish_attempts,published_at FROM outbox_events
          WHERE id=${event.id}::uuid FOR UPDATE`;
        if (owned[0]?.publish_attempts !== event.publish_attempts ||
          owned[0].published_at || !owned[0].payload ||
          typeof owned[0].payload !== 'object' || Array.isArray(owned[0].payload) ||
          owned[0].payload.invoiceEmailClaimToken !== event.claim_token) return;
        await tx.$queryRaw`SELECT id FROM invoices WHERE id=${event.aggregate_id}::uuid FOR UPDATE`;
        const marker = await tx.outboxEvent.findFirst({ where: { aggregate_type: 'INVOICE',
          aggregate_id: event.aggregate_id, event_type: 'INVOICE_EMAIL_SENT' }, select: { id: true } });
        if (!marker) await tx.outboxEvent.create({ data: { aggregate_type: 'INVOICE',
          aggregate_id: event.aggregate_id, event_type: 'INVOICE_EMAIL_SENT',
          payload: { invoiceId: event.aggregate_id, sourceEventId: event.id,
            providerMessageId: result.providerId }, occurred_at: new Date(),
          published_at: new Date() } });
        await tx.outboxEvent.updateMany({ where: ownedWhere(event),
          data: { published_at: new Date(), last_error: null,
            payload: originalPayload(owned[0].payload) as Prisma.InputJsonValue } });
      });
      return;
    }
    if (result.kind === 'DEAD') {
      await this.terminal(event,
        `${result.uncertain || previousUncertain ? 'DELIVERY_UNCERTAIN' : 'DEAD'}:${result.code}`);
      return;
    }
    const uncertain = previousUncertain || result.uncertain;
    if (event.publish_attempts >= MAX_ATTEMPTS)
      await this.terminal(event, `${uncertain ? 'DELIVERY_UNCERTAIN' : 'DEAD'}:RETRY_EXHAUSTED_${result.code}`);
    else await this.scheduleRetry(event, result.code, uncertain, result.retryAfterMs);
  }

  private invoiceEventResolved(invoiceId: string): Promise<boolean> {
    return this.prisma.withPlatformTransaction(async tx => Boolean(await tx.outboxEvent.findFirst({
      where: { aggregate_type: 'INVOICE', aggregate_id: invoiceId, OR: [
        { event_type: 'INVOICE_EMAIL_SENT' },
        { event_type: { in: EVENT_TYPES }, published_at: { not: null } },
      ] }, select: { id: true } })));
  }
  private async finish(event: Claim, reason: string): Promise<void> {
    await this.prisma.withPlatformTransaction(async tx => {
      const row = await tx.outboxEvent.findUnique({ where: { id: event.id },
        select: { payload: true } });
      await tx.outboxEvent.updateMany({ where: ownedWhere(event),
        data: { published_at: new Date(), last_error: reason,
          payload: originalPayload(row?.payload ?? {}) as Prisma.InputJsonValue } });
    });
  }
  private async terminal(event: Claim, reason: string): Promise<void> {
    const updated = await this.prisma.withPlatformTransaction(async tx => {
      const row = await tx.outboxEvent.findUnique({ where: { id: event.id },
        select: { payload: true } });
      return tx.outboxEvent.updateMany({ where: ownedWhere(event),
        data: { last_error: reason,
          payload: originalPayload(row?.payload ?? {}) as Prisma.InputJsonValue } });
    });
    if (updated.count === 1) this.logger.warn({
      message: 'Invoice email delivery needs operator review',
      invoiceId: event.aggregate_id, eventId: event.id, reason });
  }

  private async scheduleRetry(event: Claim, code: string, uncertain: boolean,
    retryAfterMs?: number): Promise<void> {
    const next = new Date(Date.now() + retryDelayMs(event.publish_attempts, retryAfterMs));
    const row = await this.prisma.withPlatformTransaction(tx => tx.outboxEvent.findUnique({
      where: { id: event.id }, select: { payload: true },
    }));
    const prepared = snapshot(row?.payload ?? {});
    if (uncertain && prepared &&
      next.getTime() - Date.parse(prepared.firstAttemptAt) >= PROVIDER_WINDOW_MS) {
      await this.terminal(event, `DELIVERY_UNCERTAIN:RETRY_WINDOW_${code}`);
      return;
    }
    const payload = row?.payload && typeof row.payload === 'object' &&
      !Array.isArray(row.payload) ? row.payload : {};
    const nextPayload = { ...payload, invoiceEmailRetryAt: next.toISOString(),
      ...(prepared ? { invoiceEmail: { ...prepared, uncertain } } : {}) } as Prisma.InputJsonValue;
    const updated = await this.prisma.withPlatformTransaction(tx => tx.outboxEvent.updateMany({
      where: ownedWhere(event),
      data: { last_error: `RETRY:${code}`, payload: nextPayload },
    }));
    if (updated.count === 1 && code.startsWith('CONFIG_HTTP_')) this.logger.warn({
      message: 'Invoice email provider configuration rejected; retry scheduled',
      eventId: event.id, code });
  }

  private async retryProcessingError(event: Claim): Promise<void> {
    const row = await this.prisma.withPlatformTransaction(tx => tx.outboxEvent.findUnique({
      where: { id: event.id }, select: { payload: true },
    }));
    const prepared = snapshot(row?.payload ?? {});
    if (prepared?.uncertain) {
      if (Date.now() - Date.parse(prepared.firstAttemptAt) >= PROVIDER_WINDOW_MS)
        await this.terminal(event, 'DELIVERY_UNCERTAIN:PROCESSING_ERROR');
      else await this.prisma.withPlatformTransaction(tx => tx.outboxEvent.updateMany({
        where: ownedWhere(event),
        data: { last_error: 'CLAIMED' },
      }));
    } else if (event.publish_attempts >= MAX_ATTEMPTS)
      await this.terminal(event, 'DEAD:PREPARATION_FAILED');
    else await this.scheduleRetry(event, 'PROCESSING_ERROR', false);
  }
}
