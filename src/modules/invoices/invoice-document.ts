import { ApiException } from '../../common/api-exception.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { InvoicePdfData } from './invoice-pdf.js';

// Keep the customer download and the email attachment on the same issued-invoice snapshot.
export const invoiceDocumentSelect = {
  invoice_number: true, currency: true, status: true, issued_at: true,
  subtotal: true, tax_total: true, grand_total: true, billing_snapshot: true,
  invoice_items: { select: { description: true, quantity: true, unit_price: true,
    line_total: true }, orderBy: { id: 'asc' } },
} as const satisfies Prisma.InvoiceSelect;

export type InvoiceDocumentRow = Prisma.InvoiceGetPayload<{
  select: typeof invoiceDocumentSelect;
}>;

export function invoicePdfData(row: InvoiceDocumentRow): InvoicePdfData {
  if (!row.issued_at || row.status === 'DRAFT') throw new ApiException(
    'INVOICE_NOT_ISSUED', 'Only issued invoices can be downloaded', 409);
  const snapshot = row.billing_snapshot as {
    legal?: { supplierName?: unknown }; tariff?: { legal?: { supplierName?: unknown } };
  } | null;
  const supplierName = snapshot?.legal?.supplierName ?? snapshot?.tariff?.legal?.supplierName;
  if (typeof supplierName !== 'string' || !supplierName.trim())
    throw new ApiException('INVOICE_DOCUMENT_UNAVAILABLE',
      'Issued invoice supplier snapshot is unavailable', 503);
  return {
    number: row.invoice_number, issuedAt: row.issued_at, supplier: supplierName,
    currency: row.currency, subtotal: row.subtotal.toFixed(6),
    tax: row.tax_total.toFixed(6), total: row.grand_total.toFixed(6),
    due: row.grand_total.toFixed(6), status: 'ISSUED',
    items: row.invoice_items.map(item => ({
      description: item.description, quantity: item.quantity.toString(),
      price: item.unit_price.toFixed(6), total: item.line_total.toFixed(6),
    })),
  };
}
