import { Prisma } from '../../generated/prisma/client.js';
import { ApiException } from '../../common/api-exception.js';
import { currencyMinorDigits } from '../../common/iso-currency.js';

type Tx = Prisma.TransactionClient;
type Totals = { gross_collected: Prisma.Decimal; gross_refunded: Prisma.Decimal;
  tax_collected: Prisma.Decimal; tax_refunded: Prisma.Decimal;
  commission_earned: Prisma.Decimal; commission_reversed: Prisma.Decimal };
type PeriodTotals = Totals & { payouts_total: Prisma.Decimal; payouts_reversed: Prisma.Decimal };
type Account = PeriodTotals & { organization_id: string; currency: string; timezone: string;
  statement_month: string; period_start: Date; period_end: Date;
  opening_balance: Prisma.Decimal; net: Prisma.Decimal; next_month: string | null };

const zero = new Prisma.Decimal(0);

/** Station report and statement totals of the joined entries "e". */
export const collectionTotals = Prisma.sql`
  COALESCE(SUM(e.gross_amount) FILTER (WHERE e.entry_type = 'SETTLEMENT'), 0) AS gross_collected,
  COALESCE(-SUM(e.gross_amount) FILTER (WHERE e.entry_type = 'REFUND'), 0) AS gross_refunded,
  COALESCE(SUM(e.tax_amount) FILTER (WHERE e.entry_type = 'SETTLEMENT'), 0) AS tax_collected,
  COALESCE(-SUM(e.tax_amount) FILTER (WHERE e.entry_type = 'REFUND'), 0) AS tax_refunded,
  COALESCE(SUM(e.commission_amount) FILTER (WHERE e.entry_type = 'SETTLEMENT'), 0) AS commission_earned,
  COALESCE(-SUM(e.commission_amount) FILTER (WHERE e.entry_type = 'REFUND'), 0) AS commission_reversed`;
export const periodTotals = Prisma.sql`${collectionTotals},
  COALESCE(-SUM(e.payable_amount) FILTER (WHERE e.entry_type = 'PAYOUT'), 0) AS payouts_total,
  COALESCE(SUM(e.payable_amount) FILTER (WHERE e.entry_type = 'PAYOUT_REVERSAL'), 0) AS payouts_reversed,
  COALESCE(SUM(e.payable_amount), 0) AS net`;

export function collectionResponse(row: Totals) {
  const netCollected = row.gross_collected.minus(row.gross_refunded);
  const netCommission = row.commission_earned.minus(row.commission_reversed);
  return { grossCollected: row.gross_collected.toFixed(6),
    grossRefunded: row.gross_refunded.toFixed(6), netCollected: netCollected.toFixed(6),
    netTax: row.tax_collected.minus(row.tax_refunded).toFixed(6),
    netCommission: netCommission.toFixed(6),
    organizationEarnings: netCollected.minus(netCommission).toFixed(6) };
}
export function totalsResponse(row: PeriodTotals) {
  return { ...collectionResponse(row), taxCollected: row.tax_collected.toFixed(6),
    taxRefunded: row.tax_refunded.toFixed(6), commissionEarned: row.commission_earned.toFixed(6),
    commissionReversed: row.commission_reversed.toFixed(6),
    payoutsTotal: row.payouts_total.toFixed(6), payoutsReversed: row.payouts_reversed.toFixed(6) };
}

/** Default currency of organization "o" and every currency that has entries. */
const accountCurrencies = Prisma.sql`
    SELECT o.default_currency AS currency
    UNION SELECT c.currency FROM (
      -- One index lookup per currency instead of reading every entry.
      WITH RECURSIVE c AS (
        (SELECT e.currency FROM organization_financial_entries e
          WHERE e.organization_id = o.id ORDER BY e.currency LIMIT 1)
        UNION ALL
        SELECT (SELECT e.currency FROM organization_financial_entries e
          WHERE e.organization_id = o.id AND e.currency > c.currency ORDER BY e.currency LIMIT 1)
        FROM c WHERE c.currency IS NOT NULL)
      SELECT currency FROM c WHERE currency IS NOT NULL) c`;

/**
 * One page of entry IDs in posting order. The period index starts with organization and
 * currency, so each account supplies only its own newest rows instead of a full sort.
 */
export async function entryPageIds(tx: Tx, q: { organizationId?: string; currency?: string;
  type?: string; stationId?: string; statementId?: string; sortOrder: 'asc' | 'desc' },
range: { gte?: Date; lt?: Date }, page: { skip: number; take: number }): Promise<string[]> {
  const order = q.sortOrder === 'asc' ? Prisma.sql`e.posted_at ASC, e.id` : Prisma.sql`e.posted_at DESC, e.id`;
  const filters = [Prisma.sql`e.organization_id = o.id AND e.currency = a.currency`];
  if (q.type) filters.push(Prisma.sql`e.entry_type = ${q.type}`);
  // Only payouts and reversals have a statement; stating it allows the small partial index.
  if (q.type?.startsWith('PAYOUT')) filters.push(Prisma.sql`e.statement_id IS NOT NULL`);
  if (q.stationId) filters.push(Prisma.sql`e.station_id = ${q.stationId}::uuid`);
  if (q.statementId) filters.push(Prisma.sql`e.statement_id = ${q.statementId}::uuid`);
  if (range.gte) filters.push(Prisma.sql`e.posted_at >= ${range.gte}`);
  if (range.lt) filters.push(Prisma.sql`e.posted_at < ${range.lt}`);
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT e.id FROM organizations o
    CROSS JOIN LATERAL (${q.currency
    ? Prisma.sql`SELECT ${q.currency}::char(3) AS currency` : accountCurrencies}) a
    CROSS JOIN LATERAL (SELECT e.id, e.posted_at FROM organization_financial_entries e
      WHERE ${Prisma.join(filters, ' AND ')} ORDER BY ${order} LIMIT ${page.skip + page.take}) e
    ${q.organizationId ? Prisma.sql`WHERE o.id = ${q.organizationId}::uuid` : Prisma.empty}
    ORDER BY ${order} LIMIT ${page.take} OFFSET ${page.skip}`;
  return rows.map(row => row.id);
}

/**
 * Current calendar month of every organization account, one row per currency.
 * Earlier months come from the latest statement, so closed history is never summed again.
 */
export async function currentAccounts(tx: Tx, organizationIds: string[], currency?: string) {
  const currencies = currency ? Prisma.sql`SELECT ${currency}::char(3) AS currency` : accountCurrencies;
  const rows = await tx.$queryRaw<Account[]>`
    SELECT o.id AS organization_id, a.currency, o.default_timezone AS timezone,
      to_char(m.month, 'YYYY-MM') AS statement_month, p.period_start, p.period_end,
      COALESCE(l.closing_balance, 0) + b.carried AS opening_balance, t.*,
      to_char(COALESCE(l.statement_month + INTERVAL '1 month',
        f.first_posted_at AT TIME ZONE o.default_timezone), 'YYYY-MM') AS next_month
    FROM organizations o
    CROSS JOIN LATERAL (${currencies}) a
    CROSS JOIN LATERAL (SELECT date_trunc('month',
      clock_timestamp() AT TIME ZONE o.default_timezone) AS month) m
    LEFT JOIN LATERAL (SELECT s.statement_month, s.period_end, s.closing_balance
      FROM organization_statements s WHERE s.organization_id = o.id AND s.currency = a.currency
      ORDER BY s.statement_month DESC LIMIT 1) l ON true
    -- OFFSET 0 computes the bounds first. Row level security keeps an expression with a
    -- time zone out of the index condition, and every entry would be read.
    CROSS JOIN LATERAL (SELECT COALESCE(l.period_end, '-infinity') AS carried_from,
      GREATEST(m.month AT TIME ZONE o.default_timezone, l.period_end) AS period_start,
      (m.month + INTERVAL '1 month') AT TIME ZONE o.default_timezone AS period_end OFFSET 0) p
    CROSS JOIN LATERAL (SELECT MIN(e.posted_at) AS first_posted_at
      FROM organization_financial_entries e
      WHERE e.organization_id = o.id AND e.currency = a.currency) f
    CROSS JOIN LATERAL (SELECT COALESCE(SUM(e.payable_amount), 0) AS carried
      FROM organization_financial_entries e
      WHERE e.organization_id = o.id AND e.currency = a.currency
        AND e.posted_at >= p.carried_from AND e.posted_at < p.period_start) b
    CROSS JOIN LATERAL (SELECT ${periodTotals} FROM organization_financial_entries e
      WHERE e.organization_id = o.id AND e.currency = a.currency
        AND e.posted_at >= p.period_start) t
    WHERE o.id = ANY(${organizationIds}::uuid[])
    ORDER BY o.id, a.currency`;
  return rows.map(row => ({ organizationId: row.organization_id, currency: row.currency,
    statementMonth: row.statement_month, timezone: row.timezone,
    periodStart: row.period_start, periodEnd: row.period_end,
    openingBalance: row.opening_balance.toFixed(6), ...totalsResponse(row),
    closingBalance: row.opening_balance.plus(row.net).toFixed(6),
    nextStatementMonth: row.next_month }));
}

export async function commissionTerms(tx: Tx, organizationId: string) {
  const setting = await tx.organizationSetting.findUnique({
    where: { organization_id: organizationId }, select: { commission_rate_percent: true } });
  return commissionResponse(organizationId, setting?.commission_rate_percent ?? null);
}
export function commissionResponse(organizationId: string, rate: Prisma.Decimal | null) {
  return { organizationId, configured: rate !== null,
    commissionRatePercent: rate?.toFixed(4) ?? null };
}

/**
 * Balance of a closed statement that is still payable: later payouts and later refunds of
 * closed earnings reduce it, new earnings wait for their own statement. The payout trigger
 * applies the same rule and remains the authority.
 */
export async function outstandingPayable(tx: Tx, statementId: string): Promise<Prisma.Decimal> {
  const [row] = await tx.$queryRaw<Array<{ outstanding: Prisma.Decimal }>>`
    SELECT s.closing_balance + COALESCE(SUM(CASE WHEN e.invoice_id IS NULL THEN e.net
      ELSE LEAST(e.net, 0) END), 0) AS outstanding
    FROM organization_statements s
    LEFT JOIN LATERAL (SELECT p.invoice_id, SUM(p.payable_amount) AS net
      FROM organization_financial_entries p
      WHERE p.organization_id = s.organization_id AND p.currency = s.currency
        AND p.posted_at >= s.period_end
      GROUP BY p.invoice_id) e ON true
    WHERE s.id = ${statementId}::uuid GROUP BY s.id`;
  return row?.outstanding ?? zero;
}

/** Whole minor units only; the remainder stays in the balance and carries forward. */
export function transferableAmount(outstanding: Prisma.Decimal, currency: string): Prisma.Decimal {
  return Prisma.Decimal.max(0, outstanding)
    .toDecimalPlaces(currencyMinorDigits(currency), Prisma.Decimal.ROUND_DOWN);
}

export const entrySelect = { id: true, organization_id: true, currency: true, entry_type: true,
  station_id: true, station: { select: { name: true } }, invoice_id: true,
  invoice: { select: { invoice_number: true } }, commission_rate_percent: true,
  gross_amount: true, tax_amount: true, commission_amount: true, payable_amount: true,
  statement_id: true, bank_reference: true, bank_event_at: true, reason: true,
  reversal_type: true, reverses_entry_id: true, reversals: { select: { id: true } },
  recorded_by_user_id: true, posted_at: true,
} satisfies Prisma.OrganizationFinancialEntrySelect;
type EntryRow = Prisma.OrganizationFinancialEntryGetPayload<{ select: typeof entrySelect }>;

export function entryResponse(row: EntryRow) {
  return { id: row.id, organizationId: row.organization_id, currency: row.currency,
    type: row.entry_type, stationId: row.station_id, stationName: row.station?.name ?? null,
    invoiceId: row.invoice_id, invoiceNumber: row.invoice?.invoice_number ?? null,
    commissionRatePercent: row.commission_rate_percent?.toFixed(4) ?? null,
    grossAmount: row.gross_amount.toFixed(6), taxAmount: row.tax_amount.toFixed(6),
    commissionAmount: row.commission_amount.toFixed(6), payableAmount: row.payable_amount.toFixed(6),
    statementId: row.statement_id, bankReference: row.bank_reference,
    bankEventAt: row.bank_event_at, reason: row.reason, reversalType: row.reversal_type,
    reversesEntryId: row.reverses_entry_id, reversedByEntryId: row.reversals[0]?.id ?? null,
    postedAt: row.posted_at };
}
export function adminEntryResponse(row: EntryRow) {
  return { ...entryResponse(row), recordedByUserId: row.recorded_by_user_id };
}

export const statementSelect = { id: true, organization_id: true, currency: true,
  statement_month: true, timezone: true, period_start: true, period_end: true,
  opening_balance: true, gross_collected: true, gross_refunded: true, tax_collected: true,
  tax_refunded: true, commission_earned: true, commission_reversed: true, payouts_total: true,
  payouts_reversed: true, closing_balance: true, finalized_at: true,
  entries: { where: { entry_type: 'PAYOUT', reversals: { none: {} } },
    select: { payable_amount: true } },
} satisfies Prisma.OrganizationStatementSelect;
type StatementRow = Prisma.OrganizationStatementGetPayload<{ select: typeof statementSelect }>;

export function statementResponse(row: StatementRow) {
  return { id: row.id, organizationId: row.organization_id, currency: row.currency,
    statementMonth: row.statement_month.toISOString().slice(0, 7), timezone: row.timezone,
    periodStart: row.period_start, periodEnd: row.period_end,
    openingBalance: row.opening_balance.toFixed(6), ...totalsResponse(row),
    closingBalance: row.closing_balance.toFixed(6),
    paidAmount: row.entries.reduce((sum, payout) => sum.minus(payout.payable_amount), zero).toFixed(6),
    finalizedAt: row.finalized_at };
}

/** Statement with its payouts and the amount that can still be paid. */
export async function statementDetail(tx: Tx, id: string, organizationId?: string) {
  const row = await tx.organizationStatement.findFirst({ select: statementSelect,
    where: { id, ...(organizationId ? { organization_id: organizationId } : {}) } });
  if (!row) throw organizationId
    ? new ApiException('ORGANIZATION_RESOURCE_NOT_FOUND', 'Record not found', 404)
    : new ApiException('STATEMENT_NOT_FOUND', 'Statement not found', 404);
  const outstanding = await outstandingPayable(tx, id);
  const payouts = await tx.organizationFinancialEntry.findMany({ select: entrySelect,
    where: { statement_id: id }, orderBy: [{ posted_at: 'asc' }, { id: 'asc' }] });
  return { ...statementResponse(row), outstandingPayable: outstanding.toFixed(6),
    eligiblePayoutAmount: (row.entries.length ? zero
      : transferableAmount(outstanding, row.currency)).toFixed(6),
    payouts: payouts.map(entryResponse) };
}
