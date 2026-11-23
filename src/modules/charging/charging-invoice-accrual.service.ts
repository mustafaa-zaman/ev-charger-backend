import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { ChargingDraftInvoiceService } from './charging-draft-invoice.service.js';

/**
 * Turn a physically completed session into an unpaid invoice.
 * The card/payment settlement pipeline remains intact and optional for now.
 * Never write a fake credit or debit to the spendable wallet ledger.
 */
@Injectable()
export class ChargingInvoiceAccrualService {
  private readonly logger = new Logger(ChargingInvoiceAccrualService.name);

  constructor(private readonly prisma: PrismaService,
    private readonly drafts: ChargingDraftInvoiceService) {}

  async accrue(sessionId: string): Promise<{invoiceId:string; amount:string; currency:string}> {
    const prepared = await this.drafts.prepare(sessionId);
    await this.prisma.withPlatformTransaction(async tx => {
      await tx.$queryRaw`SELECT id FROM charging_sessions WHERE id=${sessionId}::uuid FOR UPDATE`;
      const invoice = await tx.invoice.findFirst({
        where:{id:prepared.invoiceId,charging_session_id:sessionId},
        select:{id:true,status:true,grand_total:true,currency:true},
      });
      if (!invoice) throw new Error('Expected session invoice not found');
      if (invoice.status === 'DRAFT') {
        await tx.invoice.update({where:{id:invoice.id},data:{
          status:'ISSUED',invoice_number:`CHG-${sessionId}`,issued_at:new Date(),
        }});
        await tx.outboxEvent.create({data:{
          aggregate_type:'INVOICE',aggregate_id:invoice.id,
          event_type:'CHARGING_INVOICE_ISSUED',
          payload:{invoiceId:invoice.id,sessionId,amount:invoice.grand_total.toFixed(6),
            currency:invoice.currency,taxRatePercent:0},
          occurred_at:new Date(),
        }});
      }
    });
    return prepared;
  }

  async recoverMissing(limit=30): Promise<number> {
    if (!Number.isInteger(limit)||limit<1||limit>100) {
      throw new RangeError('Billing recovery batch size must be 1-100');
    }
    const sessions=await this.prisma.withPlatformTransaction(tx=>
      tx.chargingSession.findMany({where:{
        status:'COMPLETED',start_meter_wh:{not:null},end_meter_wh:{not:null},
        duration_seconds:{not:null},
        OR:[{invoices:{none:{}}},{invoices:{some:{status:'DRAFT'}}}],
      },select:{id:true},orderBy:[{completed_at:'asc'},{id:'asc'}],take:limit}));
    let completed=0;
    for (const session of sessions) {
      try {
        await this.accrue(session.id);
        completed++;
      } catch (error) {
        this.logger.error({message:'Charging invoice accrual requires intervention',
          sessionId:session.id,errorType:error instanceof Error?error.name:'UnknownError'});
      }
    }
    return completed;
  }
}
