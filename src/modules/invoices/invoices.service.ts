import { Inject, Injectable, StreamableFile } from '@nestjs/common';
import { renderInvoicePdf } from './invoice-pdf.js';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { InvoiceListQueryDto } from './invoices.dto.js';

const select = { id: true, invoice_number: true, currency: true, status: true,
  subtotal: true, tax_total: true, discount_total: true, grand_total: true,
  charging_session_id: true, reservation_id: true, issued_at: true, pdf_storage_key: true,
  invoice_items: { select: { id: true, description: true, item_type: true,
    quantity: true, unit_price: true, tax_rate: true, tax_amount: true, line_total: true } },
  invoice_settlements: { select: { id: true, amount_applied: true, applied_at: true } },
  credit_notes: { select: { amount: true } },
} as const;
type Row = {
  id: string; invoice_number: string; currency: string; status: string;
  subtotal: { toString(): string }; tax_total: { toString(): string };
  discount_total: { toString(): string }; grand_total: { toString(): string; minus(v: unknown): Row['grand_total'] };
  charging_session_id: string | null; reservation_id: string | null;
  issued_at: Date | null; pdf_storage_key: string | null;
  invoice_items: Array<{ id: string; description: string; item_type: string;
    quantity: { toString(): string }; unit_price: { toString(): string };
    tax_rate: { toString(): string }; tax_amount: { toString(): string }; line_total: { toString(): string } }>;
  invoice_settlements: Array<{ id: string; amount_applied: { toString(): string }; applied_at: Date }>;
  credit_notes: Array<{ amount: { toString(): string } }>;
};
function response(row: Row, detail: boolean) {
  let outstanding = row.grand_total;
  for (const s of row.invoice_settlements) outstanding = outstanding.minus(s.amount_applied);
  for (const c of row.credit_notes) outstanding = outstanding.minus(c.amount);
  const base = { id: row.id, invoiceNumber: row.invoice_number, currency: row.currency,
    status: row.status, subtotal: row.subtotal.toString(), taxTotal: row.tax_total.toString(),
    discountTotal: row.discount_total.toString(), grandTotal: row.grand_total.toString(),
    settledAmount: row.invoice_settlements.reduce((sum, s) => sum.plus(s.amount_applied.toString()),
      new Prisma.Decimal(0)).toString(),
    creditAmount: row.credit_notes.reduce((sum, c) => sum.plus(c.amount.toString()),
      new Prisma.Decimal(0)).toString(),
    outstandingAmount: outstanding.toString(), chargingSessionId: row.charging_session_id,
    reservationId: row.reservation_id,
    invoiceType: row.charging_session_id ? 'CHARGING' :
      row.reservation_id ? 'RESERVATION' : 'OTHER',
    issuedAt: row.issued_at };
  return detail ? { ...base, items: row.invoice_items.map((i) => ({ id: i.id,
    description: i.description, itemType: i.item_type, quantity: i.quantity.toString(),
    unitPrice: i.unit_price.toString(), taxRate: i.tax_rate.toString(),
    taxAmount: i.tax_amount.toString(), lineTotal: i.line_total.toString() })),
    settlements: row.invoice_settlements.map((s) => ({ id: s.id,
      amountApplied: s.amount_applied.toString(), appliedAt: s.applied_at })) } : base;
}
@Injectable()
export class InvoicesService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}
  async list(userId: string, query: InvoiceListQueryDto) {
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const where = { user_id: userId };
      const total = await tx.invoice.count({ where });
      const rows = await tx.invoice.findMany({ where, select,
        orderBy: [{ created_at: query.sortOrder }, { id: 'asc' }],
        skip: (query.page-1)*query.limit, take: query.limit });
      return paginated(rows.map((r) => response(r, false)), query.page, query.limit, total);
    });
  }
  async get(userId: string, id: string) {
    const row = await this.prisma.withRlsContext({ userId }, (tx) => tx.invoice.findFirst({
      where: { id, user_id: userId }, select }));
    if (!row) throw new ApiException('INVOICE_NOT_FOUND', 'Invoice not found', 404);
    return response(row, true);
  }
  async download(userId: string, id: string): Promise<StreamableFile> {
    // No new storage tables or external provider are needed for an owned,
    // issued invoice PDF. Keep pdf_storage_key available for future archival.
    const row = await this.prisma.withRlsContext({ userId }, (tx) => tx.invoice.findFirst({
      where:{id,user_id:userId},select:{
        invoice_number:true,currency:true,status:true,issued_at:true,
        organization_id:true,subtotal:true,tax_total:true,grand_total:true,
        billing_snapshot:true,
        invoice_items:{select:{description:true,quantity:true,unit_price:true,
          line_total:true},orderBy:{id:'asc'}},
        invoice_settlements:{select:{amount_applied:true}},
        credit_notes:{select:{amount:true}},
      },
    }));
    if(!row)throw new ApiException('INVOICE_NOT_FOUND','Invoice not found',404);
    if(!row.issued_at||row.status==='DRAFT')throw new ApiException(
      'INVOICE_NOT_ISSUED','Only issued invoices can be downloaded',409);
    let due=new Prisma.Decimal(row.grand_total);
    for(const applied of row.invoice_settlements)due=due.minus(applied.amount_applied);
    for(const credit of row.credit_notes)due=due.minus(credit.amount);
    const snapshot=row.billing_snapshot as {
      tariff?:{legal?:{supplierName?:string}}
    }|null;
    // Ownership was checked under user RLS above. Load the legal supplier
    // separately so an unrelated org read-policy cannot break PDF delivery.
    const supplier=await this.prisma.withPlatformTransaction(tx=>
      tx.organization.findUnique({where:{id:row.organization_id},
        select:{name:true,legal_name:true}}));
    if(!supplier)throw new ApiException('INVOICE_SUPPLIER_NOT_FOUND',
      'Invoice supplier unavailable',503);
    const bytes=await renderInvoicePdf({
      number:row.invoice_number,issuedAt:row.issued_at,
      supplier:snapshot?.tariff?.legal?.supplierName??supplier.legal_name??supplier.name,
      currency:row.currency,subtotal:row.subtotal.toFixed(6),
      tax:row.tax_total.toFixed(6),total:row.grand_total.toFixed(6),
      due:due.toFixed(6),status:row.status,
      items:row.invoice_items.map(item=>({
        description:item.description,quantity:item.quantity.toString(),
        price:item.unit_price.toFixed(6),total:item.line_total.toFixed(6),
      })),
    });
    const name=row.invoice_number.replace(/[^a-zA-Z0-9_-]/g,'_');
    return new StreamableFile(bytes,{type:'application/pdf',
      disposition:`attachment; filename="${name}.pdf"`,length:bytes.length});
  }
}
