import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { snapshotCommissionTerms } from '../organization-finance/organization-ledger.js';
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
        const firstItem=await tx.invoiceItem.findFirst({where:{invoice_id:invoice.id},
          select:{tax_rate:true},orderBy:{id:'asc'}});
        await snapshotCommissionTerms(tx,invoice.id);
        await tx.invoice.update({where:{id:invoice.id},data:{
          status:'ISSUED',invoice_number:`CHG-${sessionId}`,issued_at:new Date(),
        }});
        await tx.outboxEvent.create({data:{
          aggregate_type:'INVOICE',aggregate_id:invoice.id,
          event_type:'CHARGING_INVOICE_ISSUED',
          payload:{invoiceId:invoice.id,sessionId,amount:invoice.grand_total.toFixed(6),
            currency:invoice.currency,
            taxRatePercent:Number(firstItem?.tax_rate.mul(100)??0)},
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
      tx.$queryRaw<Array<{id:string}>>`
        SELECT s.id FROM charging_sessions s
        WHERE s.status='COMPLETED' AND s.completed_at IS NOT NULL
          AND s.start_meter_wh IS NOT NULL AND s.end_meter_wh IS NOT NULL
          AND s.energy_kwh IS NOT NULL
          AND s.duration_seconds IS NOT NULL
          AND (NOT EXISTS (SELECT 1 FROM invoices i WHERE i.charging_session_id=s.id)
            OR EXISTS (SELECT 1 FROM invoices i WHERE i.charging_session_id=s.id
              AND i.status='DRAFT'))
          AND NOT EXISTS (SELECT 1 FROM outbox_events deferred
            WHERE deferred.aggregate_type='CHARGING_SESSION'
              AND deferred.aggregate_id=s.id
              AND deferred.event_type='CHARGING_INVOICE_RECOVERY_DEFERRED'
              AND deferred.occurred_at>now()-interval '5 minutes')
        ORDER BY s.completed_at ASC,s.id ASC LIMIT ${limit}`);
    let completed=0;
    for (const session of sessions) {
      try {
        await this.accrue(session.id);
        completed++;
      } catch (error) {
        await this.prisma.withPlatformTransaction(async tx=>{
          await tx.$queryRaw`SELECT id FROM charging_sessions
            WHERE id=${session.id}::uuid FOR UPDATE`;
          const recent=await tx.outboxEvent.findFirst({where:{
            aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
            event_type:'CHARGING_INVOICE_RECOVERY_DEFERRED',
            occurred_at:{gt:new Date(Date.now()-5*60_000)},
          },select:{id:true}});
          if(!recent)await tx.outboxEvent.create({data:{
            aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
            event_type:'CHARGING_INVOICE_RECOVERY_DEFERRED',
            payload:{sessionId:session.id},occurred_at:new Date(),
          }});
        });
        this.logger.error({message:'Charging invoice accrual requires intervention',
          sessionId:session.id,errorType:error instanceof Error?error.name:'UnknownError'});
      }
    }
    return completed;
  }
}
