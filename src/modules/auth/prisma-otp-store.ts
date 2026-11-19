import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { otpHashMatches, type OtpChallengeStore, type StoredOtpChallenge } from './otp-challenge.js';

@Injectable()
export class PrismaOtpChallengeStore implements OtpChallengeStore {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async createRateLimited(challenge: StoredOtpChallenge, since: Date, maxRequests: number): Promise<boolean> {
    return this.prisma.withAnonymousTransaction(async (tx) => {
      // Serialize requests for one destination; count + insert must be atomic.
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${challenge.destination}, 0))) lock_row`;
      const count = await tx.otpChallenge.count({
        where: { destination: challenge.destination, purpose: challenge.purpose, created_at: { gte: since } },
      });
      if (count >= maxRequests) return false;
      await tx.otpChallenge.create({ data: {
        id: challenge.id,
        destination: challenge.destination,
        purpose: challenge.purpose,
        otp_hash: challenge.otpHash,
        expires_at: challenge.expiresAt,
        max_attempts: challenge.maxAttempts,
      } });
      return true;
    });
  }

  async invalidate(id: string): Promise<void> {
    await this.prisma.withAnonymousTransaction(async (tx) => {
      await tx.otpChallenge.update({ where: { id }, data: { expires_at: new Date(0) } });
    });
  }

  async consume(id: string, destination: string, expectedHash: string, now: Date): Promise<boolean> {
    return (await this.consumeAndRun(id, destination, expectedHash, now, async () => true)) === true;
  }

  async consumeAndRun<T>(id: string, destination: string, expectedHash: string, now: Date,
    onVerified: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T | null> {
    return this.prisma.withAnonymousTransaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{
        id: string; destination: string; otp_hash: string; expires_at: Date;
        verified_at: Date | null; attempts: number; max_attempts: number;
      }>>`SELECT id,destination,otp_hash,expires_at,verified_at,attempts,max_attempts
          FROM otp_challenges WHERE id=${id}::uuid AND purpose='LOGIN' FOR UPDATE`;
      const challenge = rows[0];
      if (!challenge || challenge.destination !== destination || challenge.verified_at ||
          challenge.expires_at <= now || challenge.attempts >= challenge.max_attempts) return null;
      const matches = otpHashMatches(challenge.otp_hash, expectedHash);
      await tx.otpChallenge.update({
        where: { id },
        data: { attempts: { increment: 1 }, ...(matches ? { verified_at: now } : {}) },
      });
      if (!matches) return null;
      return onVerified(tx);
    });
  }
}
