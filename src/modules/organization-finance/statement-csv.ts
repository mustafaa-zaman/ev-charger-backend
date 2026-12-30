/** Keeps one export inside the request transaction and response size limits. */
export const MAX_EXPORT_ENTRIES = 50_000;

export type ExportEntry = { posted_at: Date; id: string; entry_type: string;
  station_name: string | null; invoice_number: string | null;
  commission_rate_percent: string | null; gross_amount: string; tax_amount: string;
  commission_amount: string; payable_amount: string; statement_id: string | null;
  bank_reference: string | null; bank_event_at: Date | null; reversal_type: string | null;
  reverses_entry_id: string | null; reason: string | null };

const COLUMNS = ['postedAt', 'entryId', 'type', 'stationName', 'invoiceNumber',
  'commissionRatePercent', 'grossAmount', 'taxAmount', 'commissionAmount', 'payableAmount',
  'statementId', 'bankReference', 'bankEventAt', 'reversalType', 'reversesEntryId', 'reason'];
const TOTALS = ['id', 'organizationId', 'currency', 'statementMonth', 'timezone', 'periodStart',
  'periodEnd', 'openingBalance', 'grossCollected', 'grossRefunded', 'netCollected',
  'taxCollected', 'taxRefunded', 'netTax', 'commissionEarned', 'commissionReversed',
  'netCommission', 'organizationEarnings', 'payoutsTotal', 'payoutsReversed',
  'closingBalance', 'finalizedAt'] as const;

const quoted = (value: string) => /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
/** Typed text could start a spreadsheet formula; a leading apostrophe keeps it as text. */
const text = (value: string | null) => quoted(value === null ? ''
  : /^[=+\-@\t\r]/.test(value) ? `'${value}` : value);
const time = (value: Date | null) => value?.toISOString() ?? '';

/** Statement totals as "field,value" lines, an empty line, then one line per entry. */
export function statementCsv(statement: Record<typeof TOTALS[number], string | Date>,
  entries: ExportEntry[]): string {
  const totals = TOTALS.map(field => {
    const value = statement[field];
    return `${field},${value instanceof Date ? time(value) : quoted(value)}`;
  });
  const lines = entries.map(e => [time(e.posted_at), e.id, e.entry_type, text(e.station_name),
    text(e.invoice_number), e.commission_rate_percent ?? '', e.gross_amount, e.tax_amount,
    e.commission_amount, e.payable_amount, e.statement_id ?? '', text(e.bank_reference),
    time(e.bank_event_at), e.reversal_type ?? '', e.reverses_entry_id ?? '', text(e.reason)].join(','));
  // The byte order mark lets spreadsheet programs read non-English station names.
  return `\uFEFF${['field,value', ...totals, '', COLUMNS.join(','), ...lines].join('\r\n')}\r\n`;
}
