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
  source: z.enum(['CONNECTOR_OR_EVSE_OR_STATION','ORGANIZATION_TARIFF',
    'ORGANIZATION','PLATFORM','UNCONFIGURED']).optional(),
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
        select:{id:true,status:true,subtotal:true,tax_total:true,grand_total:true,currency:true},
      });
      if (existing && existing.status!=='DRAFT') return {invoiceId:existing.id,
        amount:existing.grand_total.toFixed(6),currency:existing.currency};
      const boundaries=await tx.chargingSessionEvent.findMany({where:{
        charging_session_id:sessionId,
        event_type:{in:['TRANSACTION_STARTED','TRANSACTION_ENDED']},
      },select:{event_type:true,source:true,event_data:true},orderBy:{occurred_at:'asc'}});
      const opening=boundaries.find(row=>row.event_type==='TRANSACTION_STARTED');
      const closing=boundaries.find(row=>row.event_type==='TRANSACTION_ENDED');
      const recovered=await tx.chargingSessionEvent.findFirst({where:{
        charging_session_id:sessionId,event_type:'METER_EVIDENCE_RECOVERED',
      },select:{event_data:true}});
      const recoveredLocation=(recovered?.event_data as {meterLocation?:unknown}|undefined)?.meterLocation;
      const location=(row:typeof opening)=>{
        const data=row?.event_data as {meterLocation?:unknown;meterLocationMismatch?:unknown}|undefined;
        return data?.meterLocationMismatch===true?undefined:
          typeof data?.meterLocation==='string'?data.meterLocation:
            row?.source==='OCPP_1_6J'?'Outlet':undefined;
      };
      if((opening?.source==='OCPP_2_0_1'||opening?.source==='OCPP_1_6J'||
          closing?.source==='OCPP_2_0_1'||closing?.source==='OCPP_1_6J')&&
          ((!location(opening)||location(opening)!==location(closing)) &&
           !(typeof recoveredLocation==='string' &&
             (!location(opening)||location(opening)===recoveredLocation) &&
             (!location(closing)||location(closing)===recoveredLocation))))
        throw new UnbillableChargingSessionError('Opening and closing meter locations are not verified as the same register');
      const applied = await tx.sessionTariffSnapshot.findUnique({
        where:{charging_session_id:sessionId},
        select:{currency:true,snapshot:true},
      });
      if (!applied) throw new UnbillableChargingSessionError('Immutable approved tariff snapshot missing');
      const parsed = tariffSnapshotSchema.safeParse(applied.snapshot);
      if (!parsed.success) throw new UnbillableChargingSessionError('Tariff snapshot not billable');
      const energyWh=session.end_meter_wh.minus(session.start_meter_wh);
      if (session.start_meter_wh.lt(0) || energyWh.lt(0) ||
          energyWh.decimalPlaces()>3 || session.duration_seconds < 0n) {
        throw new UnbillableChargingSessionError('Invalid meter or elapsed time');
      }
      const quote = quoteChargingSession({
        currency:applied.currency,energyWh,
        durationSeconds:session.duration_seconds,components:parsed.data.components,
      });
      if(existing){
        const items=await tx.invoiceItem.findMany({where:{invoice_id:existing.id},
          select:{item_type:true,unit_price:true,quantity:true,tax_amount:true,line_total:true}});
        const actual=items.map(item=>[item.item_type,item.quantity.toString(),
          item.unit_price.toFixed(6),item.tax_amount.toFixed(6),item.line_total.toFixed(6)].join(':')).sort();
        const expected=quote.lines.map(line=>[line.type,line.quantity,
          line.pricePerUnit,line.tax,line.total].join(':')).sort();
        if(existing.currency!==quote.currency||existing.subtotal.toFixed(6)!==quote.subtotal||
          existing.tax_total.toFixed(6)!==quote.taxTotal||
          existing.grand_total.toFixed(6)!==quote.grandTotal||
          JSON.stringify(actual)!==JSON.stringify(expected))
          throw new UnbillableChargingSessionError('Existing draft invoice conflicts with verified meter or tariff evidence');
        return {invoiceId:existing.id,amount:quote.grandTotal,currency:quote.currency};
      }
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
