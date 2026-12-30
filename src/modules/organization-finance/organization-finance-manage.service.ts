import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { ApiException } from '../../common/api-exception.js';
import { currencyMinorDigits } from '../../common/iso-currency.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AdminConfigAccess } from '../admin/admin-config-access.js';
import type { PayoutRecordDto, PayoutReversalDto, StatementFinalizeDto } from './organization-finance.dto.js';
import { lockOrganizationFinance, withFinanceRefusals } from './organization-ledger.js';
import { adminEntryResponse, commissionResponse, commissionTerms, entrySelect, periodTotals,
  statementDetail } from './organization-finance.queries.js';

type Tx = Prisma.TransactionClient;
type Replay = { entry_type: string; statement_id: string | null; currency: string;
  reverses_entry_id: string | null; reversal_type: string | null; payable_amount: Prisma.Decimal;
  bank_reference: string | null; bank_event_at: Date | null; reason: string | null };
const FINALIZATION_INTERVAL_MS = 10 * 60_000;
const FINALIZATION_BATCH = 100;

/** Commission settings, statement finalization and manual payout records. */
@Injectable()
export class OrganizationFinanceManageService extends AdminConfigAccess
  implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OrganizationFinanceManageService.name);
  private timer?: ReturnType<typeof setInterval>;
  private finalizing = false;

  constructor(@Inject(PrismaService) prisma: PrismaService) { super(prisma); }

  onModuleInit() {
    this.timer = setInterval(() => void this.finalizeCompletedMonths().catch((error: unknown) =>
      this.logger.error({ message: 'Statement finalization scan failed',
        errorType: error instanceof Error ? error.name : 'UnknownError' })), FINALIZATION_INTERVAL_MS);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  commission(actor: string, organizationId: string) {
    return this.prisma.withVerifiedPlatformTransaction(actor, async tx => {
      await this.requireOrganization(tx, organizationId);
      return commissionTerms(tx, organizationId);
    });
  }

  /** Applies to invoices issued from now on; issued invoices keep their own terms. */
  updateCommission(actor: string, organizationId: string, commissionRatePercent: string) {
    return this.prisma.withVerifiedPlatformTransaction(actor, async tx => {
      // Serializes rate changes without blocking the key checks of new invoices.
      await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId}::uuid FOR NO KEY UPDATE`;
      await this.requireOrganization(tx, organizationId);
      const before = await commissionTerms(tx, organizationId);
      const rate = new Prisma.Decimal(commissionRatePercent);
      await tx.organizationSetting.upsert({ where: { organization_id: organizationId },
        create: { organization_id: organizationId, commission_rate_percent: rate },
        update: { commission_rate_percent: rate } });
      const after = commissionResponse(organizationId, rate);
      await this.audit(tx, actor, organizationId, 'ADMIN_ORG_COMMISSION_UPDATED', 'ORGANIZATION',
        organizationId, { configured: after.configured, commissionRatePercent: after.commissionRatePercent },
        { configured: before.configured, commissionRatePercent: before.commissionRatePercent });
      return after;
    });
  }

  /** Repeating the request returns the statement that already exists. */
  finalizeStatement(actor: string, body: StatementFinalizeDto) {
    return this.prisma.withVerifiedPlatformTransaction(actor, async tx => {
      await this.requireOrganization(tx, body.organizationId);
      await lockOrganizationFinance(tx, body.organizationId);
      const id = await this.finalizeMonth(tx, body.organizationId, body.currency,
        `${body.statementMonth}-01`, actor);
      return statementDetail(tx, id);
    });
  }

  /** Closes every completed month in order. Safe to run on several instances at once. */
  async finalizeCompletedMonths(limit = FINALIZATION_BATCH): Promise<number> {
    if (this.finalizing) return 0;
    this.finalizing = true;
    let completed = 0;
    try {
      const accounts = await this.prisma.withPlatformTransaction(tx => tx.$queryRaw<Array<{
        organization_id: string; currency: string }>>`
        WITH RECURSIVE account AS (
          (SELECT e.organization_id, e.currency FROM organization_financial_entries e
            ORDER BY e.organization_id, e.currency LIMIT 1)
          UNION ALL
          SELECT n.organization_id, n.currency FROM account a CROSS JOIN LATERAL (
            SELECT e.organization_id, e.currency FROM organization_financial_entries e
            WHERE (e.organization_id, e.currency) > (a.organization_id, a.currency)
            ORDER BY e.organization_id, e.currency LIMIT 1) n)
        SELECT a.organization_id, a.currency FROM account a
        -- No month is shorter than 28 days, so a newer statement has nothing to follow yet.
        WHERE NOT EXISTS (SELECT 1 FROM organization_statements s
          WHERE s.organization_id = a.organization_id AND s.currency = a.currency
            AND s.period_end > clock_timestamp() - INTERVAL '27 days')`);
      for (const account of accounts) {
        try {
          while (completed < limit &&
            await this.finalizeNextMonth(account.organization_id, account.currency)) completed++;
        } catch (error) {
          this.logger.error({ message: 'Statement finalization requires intervention',
            organizationId: account.organization_id, currency: account.currency,
            errorType: error instanceof Error ? error.name : 'UnknownError' });
        }
        if (completed >= limit) break;
      }
    } finally { this.finalizing = false; }
    return completed;
  }

  private finalizeNextMonth(organizationId: string, currency: string): Promise<boolean> {
    return this.prisma.withPlatformTransaction(async tx => {
      await lockOrganizationFinance(tx, organizationId);
      const [next] = await tx.$queryRaw<Array<{ month: string; completed: boolean }>>`
        SELECT to_char(n.month, 'YYYY-MM-DD') AS month,
          (n.month + INTERVAL '1 month') AT TIME ZONE n.timezone <= clock_timestamp() AS completed
        FROM (SELECT o.default_timezone AS timezone, COALESCE(
            (SELECT MAX(s.statement_month) + INTERVAL '1 month' FROM organization_statements s
              WHERE s.organization_id = o.id AND s.currency = ${currency}),
            (SELECT date_trunc('month', MIN(e.posted_at) AT TIME ZONE o.default_timezone)
              FROM organization_financial_entries e
              WHERE e.organization_id = o.id AND e.currency = ${currency})) AS month
          FROM organizations o WHERE o.id = ${organizationId}::uuid) n`;
      if (!next?.completed) return false;
      await this.finalizeMonth(tx, organizationId, currency, next.month, null);
      return true;
    });
  }

  /** The caller holds the organization finance lock, so no posting can change the totals. */
  private async finalizeMonth(tx: Tx, organizationId: string, currency: string, month: string,
    actor: string | null): Promise<string> {
    const existing = await tx.organizationStatement.findUnique({ select: { id: true },
      where: { organization_id_currency_statement_month: { organization_id: organizationId,
        currency, statement_month: new Date(`${month}T00:00:00Z`) } } });
    if (existing) return existing.id;
    const [created] = await withFinanceRefusals(() => tx.$queryRaw<Array<{ id: string;
      closing_balance: Prisma.Decimal }>>`
      INSERT INTO organization_statements (organization_id, currency, statement_month, timezone,
        period_start, period_end, opening_balance, gross_collected, gross_refunded, tax_collected,
        tax_refunded, commission_earned, commission_reversed, payouts_total, payouts_reversed,
        closing_balance, finalized_by_user_id)
      SELECT o.id, ${currency}, m.month, o.default_timezone, p.period_start, p.period_end,
        COALESCE(l.closing_balance, 0), t.gross_collected, t.gross_refunded, t.tax_collected,
        t.tax_refunded, t.commission_earned, t.commission_reversed, t.payouts_total,
        t.payouts_reversed, COALESCE(l.closing_balance, 0) + t.net, ${actor}::uuid
      FROM organizations o
      CROSS JOIN (SELECT ${month}::date AS month) m
      LEFT JOIN LATERAL (SELECT s.period_end, s.closing_balance FROM organization_statements s
        WHERE s.organization_id = o.id AND s.currency = ${currency}
        ORDER BY s.statement_month DESC LIMIT 1) l ON true
      CROSS JOIN LATERAL (SELECT
        COALESCE(l.period_end, m.month::timestamp AT TIME ZONE o.default_timezone) AS period_start,
        (m.month + INTERVAL '1 month') AT TIME ZONE o.default_timezone AS period_end OFFSET 0) p
      CROSS JOIN LATERAL (SELECT ${periodTotals} FROM organization_financial_entries e
        WHERE e.organization_id = o.id AND e.currency = ${currency}
          AND e.posted_at >= p.period_start AND e.posted_at < p.period_end) t
      WHERE o.id = ${organizationId}::uuid
      RETURNING id, closing_balance`);
    if (!created) throw new Error('Statement was not created');
    await tx.auditLog.create({ data: { actor_user_id: actor, organization_id: organizationId,
      action: actor ? 'ADMIN_ORG_STATEMENT_FINALIZED' : 'SYSTEM_ORG_STATEMENT_FINALIZED',
      resource_type: 'ORGANIZATION_STATEMENT', resource_id: created.id, before_data: {},
      after_data: { currency, statementMonth: month.slice(0, 7),
        closingBalance: created.closing_balance.toFixed(6) }, occurred_at: new Date() } });
    return created.id;
  }

  /** Records a transfer that an administrator has already completed and confirmed at the bank. */
  recordPayout(actor: string, statementId: string, body: PayoutRecordDto) {
    const amount = new Prisma.Decimal(body.amount);
    const bankEventAt = new Date(body.bankEventAt), reason = body.reason ?? null;
    return this.prisma.withVerifiedPlatformTransaction(actor, async tx => {
      const statement = await tx.organizationStatement.findUnique({ where: { id: statementId },
        select: { organization_id: true, currency: true, statement_month: true } });
      if (!statement) throw new ApiException('STATEMENT_NOT_FOUND', 'Statement not found', 404);
      if (statement.organization_id !== body.organizationId.toLowerCase() ||
        statement.currency !== body.currency)
        throw new ApiException('PAYOUT_STATEMENT_MISMATCH',
          'Organization or currency does not match the statement', 409);
      if (amount.decimalPlaces() > currencyMinorDigits(statement.currency))
        throw new ApiException('PAYOUT_AMOUNT_INVALID',
          'The amount has more decimals than the currency allows', 400);
      await lockOrganizationFinance(tx, statement.organization_id);
      const replayed = await this.replay(tx, statement.organization_id, body.idempotencyKey, {
        entry_type: 'PAYOUT', statement_id: statementId, currency: statement.currency,
        reverses_entry_id: null, reversal_type: null, payable_amount: amount.negated(),
        bank_reference: body.bankReference, bank_event_at: bankEventAt, reason });
      if (replayed) return replayed;
      return this.recordEntry(tx, actor, 'ADMIN_ORG_PAYOUT_RECORDED', statement.organization_id,
        Prisma.sql`INSERT INTO organization_financial_entries (organization_id, currency, entry_type,
          statement_id, payable_amount, bank_reference, bank_event_at, reason, recorded_by_user_id,
          idempotency_key)
        VALUES (${statement.organization_id}::uuid, ${statement.currency}, 'PAYOUT',
          ${statementId}::uuid, ${amount.negated()}::numeric, ${body.bankReference}, ${bankEventAt},
          ${reason}, ${actor}::uuid, ${body.idempotencyKey}) RETURNING id`);
    });
  }

  /** Cancels one payout with its own evidence; the original record is never changed. */
  async reversePayout(actor: string, payoutId: string, body: PayoutReversalDto) {
    if ((body.reversalType === 'RECORDED_IN_ERROR') !== (body.bankEventAt === undefined))
      throw new ApiException('BANK_EVENT_TIME_INVALID',
        'A returned or failed transfer needs its bank event time; a recording error has none', 400);
    const bankEventAt = body.bankEventAt === undefined ? null : new Date(body.bankEventAt);
    return this.prisma.withVerifiedPlatformTransaction(actor, async tx => {
      const payout = await tx.organizationFinancialEntry.findFirst({
        where: { id: payoutId, entry_type: 'PAYOUT' },
        select: { id: true, organization_id: true, currency: true, statement_id: true,
          payable_amount: true } });
      if (!payout) throw new ApiException('PAYOUT_NOT_FOUND', 'Payout not found', 404);
      await lockOrganizationFinance(tx, payout.organization_id);
      const replayed = await this.replay(tx, payout.organization_id, body.idempotencyKey, {
        entry_type: 'PAYOUT_REVERSAL', statement_id: payout.statement_id, currency: payout.currency,
        reverses_entry_id: payout.id, reversal_type: body.reversalType,
        payable_amount: payout.payable_amount.negated(), bank_reference: body.bankReference,
        bank_event_at: bankEventAt, reason: body.reason });
      if (replayed) return replayed;
      if (await tx.organizationFinancialEntry.findFirst({ where: { reverses_entry_id: payout.id },
        select: { id: true } }))
        throw new ApiException('PAYOUT_ALREADY_REVERSED', 'The payout is already reversed', 409);
      return this.recordEntry(tx, actor, 'ADMIN_ORG_PAYOUT_REVERSED', payout.organization_id,
        Prisma.sql`INSERT INTO organization_financial_entries (organization_id, currency, entry_type,
          statement_id, reverses_entry_id, reversal_type, payable_amount, bank_reference,
          bank_event_at, reason, recorded_by_user_id, idempotency_key)
        VALUES (${payout.organization_id}::uuid, ${payout.currency}, 'PAYOUT_REVERSAL',
          ${payout.statement_id}::uuid, ${payout.id}::uuid, ${body.reversalType},
          ${payout.payable_amount.negated()}::numeric, ${body.bankReference}, ${bankEventAt},
          ${body.reason}, ${actor}::uuid, ${body.idempotencyKey}) RETURNING id`);
    });
  }

  private async requireOrganization(tx: Tx, id: string) {
    if (!await tx.organization.findUnique({ where: { id }, select: { id: true } }))
      throw new ApiException('ORGANIZATION_NOT_FOUND', 'Organization missing', 404);
  }

  /** An identical repeat returns the first record; the same key for anything else is refused. */
  private async replay(tx: Tx, organizationId: string, idempotencyKey: string, request: Replay) {
    const previous = await tx.organizationFinancialEntry.findFirst({
      where: { organization_id: organizationId, idempotency_key: idempotencyKey }, select: entrySelect });
    if (!previous) return null;
    if (previous.entry_type !== request.entry_type || previous.statement_id !== request.statement_id ||
      previous.currency !== request.currency ||
      previous.reverses_entry_id !== request.reverses_entry_id ||
      previous.reversal_type !== request.reversal_type ||
      !previous.payable_amount.equals(request.payable_amount) ||
      previous.bank_reference !== request.bank_reference || previous.reason !== request.reason ||
      previous.bank_event_at?.getTime() !== request.bank_event_at?.getTime())
      throw new ApiException('IDEMPOTENCY_CONFLICT', 'Idempotency key reused with different values', 409);
    return adminEntryResponse(previous);
  }

  private async recordEntry(tx: Tx, actor: string, action: string, organizationId: string,
    insert: Prisma.Sql) {
    const [created] = await withFinanceRefusals(() => tx.$queryRaw<Array<{ id: string }>>(insert));
    if (!created) throw new Error('Financial entry was not created');
    const entry = adminEntryResponse(await tx.organizationFinancialEntry.findUniqueOrThrow({
      where: { id: created.id }, select: entrySelect }));
    await this.audit(tx, actor, organizationId, action, 'ORGANIZATION_FINANCIAL_ENTRY', entry.id, {
      statementId: entry.statementId, currency: entry.currency, payableAmount: entry.payableAmount,
      bankReference: entry.bankReference, bankEventAt: entry.bankEventAt?.toISOString() ?? null,
      reason: entry.reason, reversalType: entry.reversalType, reversesEntryId: entry.reversesEntryId });
    return entry;
  }
}
