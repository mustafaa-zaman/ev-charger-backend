import { Inject, Injectable, StreamableFile } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import { paginationOffset } from '../../common/pagination.js';
import { reportWindow } from '../../common/report-window.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AdminConfigAccess } from '../admin/admin-config-access.js';
import type { AdminFinanceEntryQueryDto, AdminFinanceStationQueryDto,
  AdminFinanceStatementQueryDto, FinanceOrganizationQueryDto, FinanceUnreconciledQueryDto,
  StatementPreviewQueryDto } from './organization-finance.dto.js';
import { adminEntryResponse, collectionResponse, collectionTotals, commissionResponse,
  commissionTerms, currentAccounts, entryPageIds, entryResponse, entrySelect, statementDetail,
  statementResponse, statementSelect } from './organization-finance.queries.js';
import { MAX_EXPORT_ENTRIES, statementCsv, type ExportEntry } from './statement-csv.js';

type Tx = Prisma.TransactionClient;

/** Without "scope" the caller is a platform admin; with it, the owner of that organization. */
@Injectable()
export class OrganizationFinanceReadService extends AdminConfigAccess {
  constructor(@Inject(PrismaService) prisma: PrismaService) { super(prisma); }

  private read<T>(actor: string, scope: string | undefined, work: (tx: Tx) => Promise<T>) {
    return scope ? this.prisma.withOrganizationTransaction(actor, scope,
      'org.reports.finance.read', work) : this.prisma.withVerifiedPlatformTransaction(actor, work);
  }

  summary(actor: string, scope: string) {
    return this.read(actor, scope, async tx => ({ ...await commissionTerms(tx, scope),
      accounts: await currentAccounts(tx, [scope]) }));
  }

  organizations(actor: string, q: FinanceOrganizationQueryDto) {
    return this.read(actor, undefined, async tx => {
      const total = await tx.organization.count();
      const rows = await tx.organization.findMany({ ...paginationOffset(q),
        orderBy: [{ created_at: 'desc' }, { id: 'asc' }], select: { id: true, name: true,
          status: true, organization_setting: { select: { commission_rate_percent: true } } } });
      const accounts = await currentAccounts(tx, rows.map(row => row.id));
      return paginated(rows.map(row => ({
        ...commissionResponse(row.id, row.organization_setting?.commission_rate_percent ?? null),
        organizationName: row.name, organizationStatus: row.status,
        accounts: accounts.filter(account => account.organizationId === row.id) })),
      q.page, q.limit, total);
    });
  }

  preview(actor: string, q: StatementPreviewQueryDto) {
    return this.read(actor, undefined, async tx => {
      const organization = await tx.organization.findUnique({ where: { id: q.organizationId },
        select: { default_currency: true } });
      if (!organization) throw new ApiException('ORGANIZATION_NOT_FOUND', 'Organization missing', 404);
      const [account] = await currentAccounts(tx, [q.organizationId],
        q.currency ?? organization.default_currency);
      return account;
    });
  }

  async entries(actor: string, q: AdminFinanceEntryQueryDto, scope?: string) {
    const organizationId = scope ?? q.organizationId, range = reportWindow(q);
    const where = { ...(organizationId ? { organization_id: organizationId } : {}),
      ...(q.type ? { entry_type: q.type } : {}), ...(q.currency ? { currency: q.currency } : {}),
      ...(q.stationId ? { station_id: q.stationId } : {}),
      ...(q.statementId ? { statement_id: q.statementId } : {}),
      ...(range.gte ? { posted_at: range } : {}) };
    return this.read(actor, scope, async tx => {
      const total = await tx.organizationFinancialEntry.count({ where });
      const ids = await entryPageIds(tx, { ...q, organizationId }, range, paginationOffset(q));
      const rows = await tx.organizationFinancialEntry.findMany({ where: { id: { in: ids } },
        select: entrySelect, orderBy: [{ posted_at: q.sortOrder }, { id: 'asc' }] });
      return paginated(rows.map(scope ? entryResponse : adminEntryResponse), q.page, q.limit, total);
    });
  }

  entry(actor: string, id: string) {
    return this.read(actor, undefined, async tx => {
      const row = await tx.organizationFinancialEntry.findUnique({ where: { id }, select: entrySelect });
      if (!row) throw new ApiException('FINANCIAL_ENTRY_NOT_FOUND', 'Financial entry not found', 404);
      return adminEntryResponse(row);
    });
  }

  statements(actor: string, q: AdminFinanceStatementQueryDto, scope?: string) {
    const organizationId = scope ?? q.organizationId;
    const where = { ...(organizationId ? { organization_id: organizationId } : {}),
      ...(q.currency ? { currency: q.currency } : {}) };
    return this.read(actor, scope, async tx => {
      const total = await tx.organizationStatement.count({ where });
      const rows = await tx.organizationStatement.findMany({ where, select: statementSelect,
        orderBy: [{ statement_month: q.sortOrder }, { id: 'asc' }], ...paginationOffset(q) });
      return paginated(rows.map(statementResponse), q.page, q.limit, total);
    });
  }

  statement(actor: string, id: string, scope?: string) {
    return this.read(actor, scope, tx => statementDetail(tx, id, scope));
  }

  async stations(actor: string, q: AdminFinanceStationQueryDto, scope?: string) {
    const range = reportWindow(q);
    const organizationId = scope ?? q.organizationId;
    return this.read(actor, scope, async tx => {
      // Group before joining stations: joining first repeats the join for every entry.
      const grouped = Prisma.sql`SELECT e.station_id, e.organization_id, e.currency, ${collectionTotals}
        FROM organization_financial_entries e
        WHERE e.station_id IS NOT NULL
          AND e.posted_at >= ${range.gte} AND e.posted_at < ${range.lt}
          ${organizationId ? Prisma.sql`AND e.organization_id = ${organizationId}::uuid` : Prisma.empty}
          ${q.currency ? Prisma.sql`AND e.currency = ${q.currency}` : Prisma.empty}
        GROUP BY e.station_id, e.organization_id, e.currency`;
      const { skip, take } = paginationOffset(q);
      const rows = await tx.$queryRaw<Array<Parameters<typeof collectionResponse>[0] & {
        station_id: string; organization_id: string; currency: string; name: string; total: number }>>`
        SELECT g.*, s.name, (COUNT(*) OVER ())::integer AS total FROM (${grouped}) g
        JOIN stations s ON s.id = g.station_id
        ORDER BY s.name, g.station_id, g.currency LIMIT ${take} OFFSET ${skip}`;
      const total = rows[0]?.total ?? (skip === 0 ? 0 : (await tx.$queryRaw<Array<{ total: number }>>`
        SELECT COUNT(*)::integer AS total FROM (${grouped}) g`)[0]?.total ?? 0);
      return paginated(rows.map(row => ({ organizationId: row.organization_id,
        stationId: row.station_id, stationName: row.name, currency: row.currency,
        ...collectionResponse(row) })), q.page, q.limit, total);
    });
  }

  /** Collected or refunded money that has no organization entry and needs a commercial decision. */
  unreconciled(actor: string, q: FinanceUnreconciledQueryDto) {
    return this.read(actor, undefined, async tx => {
      const organization = q.organizationId
        ? Prisma.sql`WHERE i.organization_id = ${q.organizationId}::uuid` : Prisma.empty;
      const missing = Prisma.sql`SELECT x.invoice_id, SUM(x.collected) AS collected,
          SUM(x.refunded) AS refunded FROM (
        SELECT s.invoice_id, s.amount_applied AS collected, 0 AS refunded FROM invoice_settlements s
        WHERE NOT EXISTS (SELECT 1 FROM organization_financial_entries e
          WHERE e.invoice_settlement_id = s.id)
        UNION ALL
        SELECT r.id, 0, w.amount FROM wallet_transactions w JOIN invoices r ON r.reservation_id = w.reservation_id
        WHERE w.transaction_type = 'REFUND' AND w.direction = 'CREDIT' AND w.status = 'POSTED'
          AND NOT EXISTS (SELECT 1 FROM organization_financial_entries e
            WHERE e.wallet_transaction_id = w.id)) x GROUP BY x.invoice_id`;
      const { skip, take } = paginationOffset(q);
      // Row level security makes the planner overestimate this query, and compiling it (JIT)
      // takes longer than running it.
      await tx.$queryRaw`SELECT set_config('jit', 'off', true)`;
      // The search reads every collection, so the count and the page share one pass.
      const rows = await tx.$queryRaw<Array<{ total: number; organization_id: string; id: string | null;
        invoice_number: string; currency: string; issued_at: Date | null; has_terms: boolean;
        collected: Prisma.Decimal; refunded: Prisma.Decimal }>>`
        WITH found AS MATERIALIZED (SELECT i.organization_id, i.id, i.invoice_number, i.currency,
            i.issued_at, i.billing_snapshot->'commission'->>'ratePercent' IS NOT NULL AS has_terms,
            m.collected, m.refunded
          FROM (${missing}) m JOIN invoices i ON i.id = m.invoice_id ${organization})
        SELECT t.total, f.* FROM (SELECT COUNT(*)::integer AS total FROM found) t
        LEFT JOIN (SELECT * FROM found ORDER BY issued_at DESC NULLS LAST, id
          LIMIT ${take} OFFSET ${skip}) f ON true
        ORDER BY f.issued_at DESC NULLS LAST, f.id`;
      return paginated(rows.filter(row => row.id !== null).map(row => ({
        organizationId: row.organization_id, invoiceId: row.id,
        invoiceNumber: row.invoice_number, currency: row.currency,
        collectedAmount: row.collected.toFixed(6), refundedAmount: row.refunded.toFixed(6),
        reason: row.has_terms ? 'ENTRY_MISSING' : 'NO_COMMISSION_TERMS',
        issuedAt: row.issued_at })), q.page, q.limit, rows[0]?.total ?? 0);
    });
  }

  /** One CSV with the statement totals and every entry of its period; each export is audited. */
  async exportStatement(actor: string, id: string, scope?: string): Promise<StreamableFile> {
    const { statement, entries } = await this.read(actor, scope, async tx => {
      const statement = await statementDetail(tx, id, scope);
      const entries = await tx.$queryRaw<ExportEntry[]>`
        SELECT e.posted_at, e.id, e.entry_type, s.name AS station_name, i.invoice_number,
          e.commission_rate_percent::text, e.gross_amount::text, e.tax_amount::text,
          e.commission_amount::text, e.payable_amount::text, e.statement_id,
          e.bank_reference, e.bank_event_at, e.reversal_type, e.reverses_entry_id, e.reason
        FROM organization_financial_entries e
        LEFT JOIN stations s ON s.id = e.station_id
        LEFT JOIN invoices i ON i.id = e.invoice_id
        JOIN organization_statements p ON p.id = ${id}::uuid
          AND p.organization_id = e.organization_id AND p.currency = e.currency
          AND e.posted_at >= p.period_start AND e.posted_at < p.period_end
        ORDER BY e.posted_at, e.id LIMIT ${MAX_EXPORT_ENTRIES + 1}`;
      if (entries.length > MAX_EXPORT_ENTRIES) throw new ApiException('FINANCE_EXPORT_TOO_LARGE',
        `The statement has more than ${MAX_EXPORT_ENTRIES} entries; read them from the entry list`, 409);
      await this.audit(tx, actor, statement.organizationId,
        this.action(scope, 'ADMIN_ORG_FINANCE_EXPORTED'), 'ORGANIZATION_STATEMENT', id,
        { format: 'CSV', currency: statement.currency, statementMonth: statement.statementMonth,
          entries: entries.length });
      return { statement, entries };
    });
    const bytes = Buffer.from(statementCsv(statement, entries), 'utf8');
    return new StreamableFile(bytes, { type: 'text/csv; charset=utf-8', length: bytes.length,
      disposition: `attachment; filename="statement-${statement.statementMonth}-${statement.currency}.csv"` });
  }
}
