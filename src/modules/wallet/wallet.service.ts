import { Inject, Injectable } from '@nestjs/common';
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
        select: { id: true, currency: true, balance_cached: true, status: true },
        orderBy: { currency: 'asc' } });
      return { wallets: rows.map((r) => ({ id: r.id, currency: r.currency,
        balance: r.balance_cached.toString(), status: r.status })) };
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
