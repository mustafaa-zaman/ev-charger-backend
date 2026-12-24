import { Prisma } from '../../generated/prisma/client.js';

type ReservationInvoiceBalance = {
  grand_total: Prisma.Decimal;
  invoice_settlements: Array<{ amount_applied: Prisma.Decimal }>;
  credit_notes: Array<{ amount: Prisma.Decimal }>;
};

/** Credit only the unpaid portion; collected funds need a separate reimbursement. */
export function reservationReceivableAdjustment(invoice: ReservationInvoiceBalance,
  retained: Prisma.Decimal) {
  const credited = invoice.credit_notes.reduce((total, note) => total.plus(note.amount),
    new Prisma.Decimal(0));
  const collected = invoice.invoice_settlements.reduce((total, settlement) =>
    total.plus(settlement.amount_applied), new Prisma.Decimal(0));
  const outstanding = invoice.grand_total.minus(credited).minus(collected);
  const credit = Prisma.Decimal.max(0, Prisma.Decimal.min(outstanding,
    invoice.grand_total.minus(retained).minus(credited)));
  return { credit, outstanding };
}
