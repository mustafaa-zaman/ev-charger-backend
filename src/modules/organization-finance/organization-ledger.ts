import { Prisma } from '../../generated/prisma/client.js';
import { ApiException } from '../../common/api-exception.js';

type Tx = Prisma.TransactionClient;

/**
 * Freeze the organization's current commission rate on an invoice that is still DRAFT.
 * An unconfigured organization leaves the invoice without terms, so its collections
 * never create earnings and appear in the unreconciled report instead.
 */
export async function snapshotCommissionTerms(tx: Tx, invoiceId: string): Promise<void> {
  await tx.$executeRaw`UPDATE invoices i
    SET billing_snapshot = i.billing_snapshot || jsonb_build_object('commission',
      jsonb_build_object('ratePercent', s.commission_rate_percent::text))
    FROM organization_settings s
    WHERE i.id = ${invoiceId}::uuid AND i.status = 'DRAFT'
      AND s.organization_id = i.organization_id
      AND s.commission_rate_percent IS NOT NULL`;
}

/**
 * Post the earnings of one invoice settlement in the settlement's own transaction.
 * The caller holds the invoice lock. The insert trigger calculates tax and commission.
 */
export async function postOrganizationSettlement(tx: Tx, settlementId: string): Promise<void> {
  await tx.$executeRaw`INSERT INTO organization_financial_entries
      (organization_id, currency, entry_type, invoice_id, invoice_settlement_id, gross_amount)
    SELECT i.organization_id, s.currency, 'SETTLEMENT', i.id, s.id, s.amount_applied
    FROM invoice_settlements s JOIN invoices i ON i.id = s.invoice_id
    WHERE s.id = ${settlementId}::uuid
      AND i.billing_snapshot->'commission'->>'ratePercent' IS NOT NULL`;
}

/**
 * Reverse earnings for a refund to the customer wallet, in the refund's own transaction.
 * Only collections that were recognized as earnings can be reversed.
 */
export async function postOrganizationRefund(tx: Tx, invoiceId: string,
  walletTransactionId: string): Promise<void> {
  await tx.$executeRaw`INSERT INTO organization_financial_entries
      (organization_id, currency, entry_type, invoice_id, wallet_transaction_id, gross_amount)
    SELECT i.organization_id, w.currency, 'REFUND', i.id, w.id, -w.amount
    FROM wallet_transactions w JOIN invoices i ON i.id = ${invoiceId}::uuid
    WHERE w.id = ${walletTransactionId}::uuid
      AND EXISTS (SELECT 1 FROM organization_financial_entries e
        WHERE e.invoice_id = i.id AND e.entry_type = 'SETTLEMENT')`;
}

/** Statements and payouts hold this lock; postings share it inside the entry trigger. */
export async function lockOrganizationFinance(tx: Tx, organizationId: string): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(
    hashtextextended('orgfin:' || ${organizationId}::uuid::text, 0))::text`;
}

/** Rules that the database enforces, with the API error each refusal becomes. */
const REFUSALS: ReadonlyArray<readonly [string, string, string, number]> = [
  ['statement period is not complete', 'STATEMENT_PERIOD_OPEN',
    'The statement month has not ended', 409],
  ['statement does not follow the previous statement', 'STATEMENT_OUT_OF_ORDER',
    'Finalize the month after the latest statement first', 409],
  ['first statement must cover', 'STATEMENT_OUT_OF_ORDER',
    'The first statement must cover the month of the first financial entry', 409],
  ['statement already has a payout', 'STATEMENT_ALREADY_PAID',
    'The statement already has an active payout', 409],
  ['payout exceeds the eligible balance', 'PAYOUT_EXCEEDS_ELIGIBLE_BALANCE',
    'The amount exceeds the eligible payable balance', 409],
  ['bank reference is already recorded', 'BANK_REFERENCE_ALREADY_RECORDED',
    'The bank reference is already recorded', 409],
  ['reversal evidence must differ', 'BANK_REFERENCE_ALREADY_RECORDED',
    'The reversal needs evidence other than the payout reference', 409],
  ['bank event time is in the future', 'BANK_EVENT_TIME_INVALID',
    'The bank event time is in the future', 400],
  ['bank event precedes the end of the statement period', 'BANK_EVENT_TIME_INVALID',
    'The bank event precedes the end of the statement period', 400],
  ['bank return precedes the payout', 'BANK_EVENT_TIME_INVALID',
    'The bank event precedes the payout', 400],
];

/** Run a statement or payout insert and report a database refusal as an API error. */
export async function withFinanceRefusals<T>(insert: () => Promise<T>): Promise<T> {
  try { return await insert(); }
  catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      const refusal = REFUSALS.find(([text]) => error.message.includes(text));
      if (refusal) throw new ApiException(refusal[1], refusal[2], refusal[3]);
    }
    throw error;
  }
}
