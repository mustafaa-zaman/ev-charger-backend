import { Prisma } from '../../generated/prisma/client.js';

export async function countUnpaidInvoices(tx:Prisma.TransactionClient,
  userId:string,chargingOnly:boolean):Promise<number>{
  const [result]=await tx.$queryRaw<Array<{count:number}>>(Prisma.sql`
    SELECT COUNT(*)::integer AS count FROM invoices i
    WHERE i.user_id=${userId}::uuid
      AND i.status IN ('ISSUED','PARTIALLY_PAID')
      ${chargingOnly?Prisma.sql`AND i.charging_session_id IS NOT NULL`:Prisma.empty}
      AND i.grand_total -
        COALESCE((SELECT SUM(s.amount_applied) FROM invoice_settlements s
          WHERE s.invoice_id=i.id),0) -
        COALESCE((SELECT SUM(c.amount) FROM credit_notes c
          WHERE c.invoice_id=i.id),0) > 0`);
  return result?.count??0;
}
