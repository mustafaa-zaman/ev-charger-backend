import { Prisma } from '../../generated/prisma/client.js';

/** Exact INR conversion for a provider that accepts integer paise only. */
export function inrPaise(value: string | number | Prisma.Decimal): number {
  const amount = new Prisma.Decimal(value);
  if (!amount.isFinite() || amount.lte(0)) throw new Error('Payment amount must be positive');
  const paise = amount.mul(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
  if (paise.lte(0) || paise.gt(Number.MAX_SAFE_INTEGER))
    throw new Error('Payment amount is outside provider range');
  return paise.toNumber();
}

export function fromInrPaise(paise: number): Prisma.Decimal {
  if (!Number.isSafeInteger(paise) || paise < 0)
    throw new Error('Invalid provider amount');
  return new Prisma.Decimal(paise).div(100);
}
