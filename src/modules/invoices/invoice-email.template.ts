import type { InvoicePdfData } from './invoice-pdf.js';

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;',
    '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}

export function invoiceEmailContent(data: InvoicePdfData) {
  const subject = `Invoice ${data.number}`;
  const lines = [subject, `Supplier: ${data.supplier}`,
    `Issued: ${data.issuedAt.toISOString()}`, ...data.items.map(item =>
      `${item.description}: ${item.quantity} x ${item.price} = ${item.total} ${data.currency}`),
    `Subtotal: ${data.subtotal} ${data.currency}`, `Tax: ${data.tax} ${data.currency}`,
    `Total: ${data.total} ${data.currency}`];
  const html = `<p>Your invoice is attached.</p><pre>${escapeHtml(lines.join('\n'))}</pre>`;
  return { subject, text: `Your invoice is attached.\n\n${lines.join('\n')}`, html };
}
