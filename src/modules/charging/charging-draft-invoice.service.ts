import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { quoteChargingSession } from './charging-billing.js';

const common = {
  pricePerUnit: z.string(),
  taxRateFraction: z.string(),
  taxInclusive: z.boolean(),
};
const tariffSnapshotSchema = z.object({
  version: z.literal(1),
  legal: z.object({ supplierName: z.string().trim().min(1).max(255) }),
  components: z.array(z.discriminatedUnion('type',[
    z.object({type:z.literal('ENERGY'),unit:z.literal('KWH'),
      stepSizeWh:z.number().int().positive(),...common}),
    z.object({type:z.literal('TIME'),unit:z.literal('MINUTE'),
      stepSizeSeconds:z.number().int().positive(),...common}),
    z.object({type:z.literal('FLAT'),unit:z.literal('SESSION'),...common}),
  ])).min(1).max(20),
}).strict();

export class UnbillableChargingSessionError extends Error {}

/**
 * Generates an idempotent DRAFT invoice for a physically completed session.
 * The legally issued invoice, capture, settlement, credits and refunds require
 * independent provider and tax compliance workflows and are not implemented here.
 */
@Injectable()
export class ChargingDraftInvoiceService {
  constructor(private readonly prisma: PrismaService) {}

  async prepare(sessionId: string): Promise<{invoiceId: string; amount: string; currency: string}> {
    return this.prisma.withPlatformTransaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM charging_sessions WHERE id = ${sessionId}::uuid FOR UPDATE`;
      const session = await tx.chargingSession.findUnique({where:{id:sessionId},
        select:{ id:true, organization_id:true, user_id:true, status:true,
          start_meter_wh:true, end_meter_wh:true, duration_seconds:true },
      });
      if (!session || session.status !== 'COMPLETED' ||
          session.start_meter_wh === null || session.end_meter_wh === null ||
          session.duration_seconds === null) {
        throw new UnbillableChargingSessionError('Physical transaction is not fully completed');
      }
      const existing = await tx.invoice.findFirst({
        where:{charging_session_id:sessionId},
        select:{id:true,grand_total:true,currency:true},
      });
      if (existing) return {invoiceId:existing.id,
        amount:existing.grand_total.toFixed(6),currency:existing.currency};
      const applied = await tx.sessionTariffSnapshot.findUnique({
        where:{charging_session_id:sessionId},
        select:{currency:true,snapshot:true},
      });
      if (!applied) throw new UnbillableChargingSessionError('Immutable approved tariff snapshot missing');
      const parsed = tariffSnapshotSchema.safeParse(applied.snapshot);
      if (!parsed.success) throw new UnbillableChargingSessionError('Tariff snapshot not billable');
      if (!session.start_meter_wh.isInteger() || !session.end_meter_wh.isInteger()) {
        throw new UnbillableChargingSessionError('Fractional Wh meter evidence cannot be billed');
      }
      const startWh = BigInt(session.start_meter_wh.toFixed(0));
      const endWh = BigInt(session.end_meter_wh.toFixed(0));
      if (startWh < 0n || endWh < startWh || session.duration_seconds < 0n) {
        throw new UnbillableChargingSessionError('Invalid meter or elapsed time');
      }
      const quote = quoteChargingSession({
        currency:applied.currency,energyWh:endWh-startWh,
        durationSeconds:session.duration_seconds,components:parsed.data.components,
      });
      const invoice = await tx.invoice.create({data:{
        organization_id:session.organization_id,user_id:session.user_id,
        charging_session_id:session.id,
        invoice_number:`DRAFT-${session.id}`,
        currency:applied.currency,
        subtotal:quote.subtotal,tax_total:quote.taxTotal,
        grand_total:quote.grandTotal,status:'DRAFT',
        billing_snapshot:{tariff:parsed.data,quote} as unknown as Prisma.InputJsonValue,
      }});
      for(let i=0;i<quote.lines.length;i++){
        const line=quote.lines[i]!,component=parsed.data.components[i]!;
        await tx.invoiceItem.create({data:{
          invoice_id:invoice.id,description:`Charging ${line.type.toLowerCase()}`,
          item_type:line.type,quantity:line.quantity,unit_price:line.pricePerUnit,
          tax_rate:component.taxRateFraction,tax_amount:line.tax,
          line_total:line.total,
        }});
      }
      return {invoiceId:invoice.id,amount:quote.grandTotal,currency:quote.currency};
    });
  }
}
