import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import { assertIsoCurrency } from '../../common/iso-currency.js';
import type { WalletQueryDto, WalletTransactionQueryDto } from './wallet.dto.js';

const txSelect = { id: true, wallet_id: true, currency: true, transaction_type: true,
  direction: true, amount: true, status: true, description: true, posted_at: true, created_at: true } as const;
function transaction(row: { id: string; wallet_id: string; currency: string; transaction_type: string;
  direction: string; amount: { toString(): string }; status: string; description: string | null;
  posted_at: Date | null; created_at: Date }) {
  return { id: row.id, walletId: row.wallet_id, currency: row.currency,
    transactionType: row.transaction_type, direction: row.direction, amount: row.amount.toString(),
    status: row.status, description: row.description, postedAt: row.posted_at, createdAt: row.created_at };
}
@Injectable()
export class WalletService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}
  async balances(userId: string, query: WalletQueryDto) {
    assertIsoCurrency(query.currency);
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const rows = await tx.wallet.findMany({ where: { user_id: userId,
        ...(query.currency ? { currency: query.currency } : {}) },
        select: { id: true, currency: true, balance_cached: true, status: true,
          wallet_holds: { where: { status: 'ACTIVE' }, select: { amount: true } } },
        orderBy: { currency: 'asc' } });
      // Amount due is a customer LIABILITY, not a wallet top-up/credit.
      // Keep spendable wallet ledger unchanged and expose unpaid invoices
      // alongside existing wallet balances for later card settlement.
      const unpaid = await tx.invoice.findMany({
        where:{user_id:userId,status:{in:['ISSUED','PARTIALLY_PAID']},
          ...(query.currency?{currency:query.currency}:{})},
        select:{id:true,currency:true,grand_total:true,
          invoice_settlements:{select:{amount_applied:true}},
          credit_notes:{select:{amount:true}}},
      });
      const byCurrency=new Map<string,{amount:Prisma.Decimal;count:number}>();
      for(const invoice of unpaid){
        let due=new Prisma.Decimal(invoice.grand_total);
        for(const settlement of invoice.invoice_settlements) due=due.minus(settlement.amount_applied);
        for(const credit of invoice.credit_notes) due=due.minus(credit.amount);
        if(due.lte(0))continue;
        const prev=byCurrency.get(invoice.currency)??{amount:new Prisma.Decimal(0),count:0};
        byCurrency.set(invoice.currency,{amount:prev.amount.plus(due),count:prev.count+1});
      }
      return { wallets: rows.map((r) => {
        const held = r.wallet_holds.reduce((sum, hold) => sum.plus(hold.amount),
          new Prisma.Decimal(0));
        return { id: r.id, currency: r.currency,
          balance: r.balance_cached.toString(), heldBalance: held.toString(),
          availableBalance: r.balance_cached.minus(held).toString(), status: r.status };
      }),
        outstandingBills:[...byCurrency].map(([currency,due])=>({
          currency,amountDue:due.amount.toFixed(6),invoiceCount:due.count,
        })).sort((a,b)=>a.currency.localeCompare(b.currency)) };
    });
  }
  async transactions(userId: string, query: WalletTransactionQueryDto) {
    assertIsoCurrency(query.currency);
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const where = { user_id: userId, ...(query.currency ? { currency: query.currency } : {}) };
      const total = await tx.walletTransaction.count({ where });
      const rows = await tx.walletTransaction.findMany({ where, select: txSelect,
        orderBy: [{ created_at: query.sortOrder }, { id: 'asc' }],
        skip: (query.page-1)*query.limit, take: query.limit });
      return paginated(rows.map(transaction), query.page, query.limit, total);
    });
  }
  async transaction(userId: string, id: string) {
    const row = await this.prisma.withRlsContext({ userId }, (tx) => tx.walletTransaction.findFirst({
      where: { id, user_id: userId }, select: txSelect,
    }));
    if (!row) throw new ApiException('WALLET_TRANSACTION_NOT_FOUND', 'Wallet transaction not found', 404);
    return transaction(row);
  }
}
