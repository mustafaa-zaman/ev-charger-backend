import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { env } from '../../config/env.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { otpHashMatches, type OtpChallengeStore, type OtpPurpose,
  type StoredOtpChallenge } from './otp-challenge.js';

@Injectable()
export class PrismaOtpChallengeStore implements OtpChallengeStore {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async createRateLimited(challenge: StoredOtpChallenge, since: Date, maxRequests: number,
    cooldownMs?: number): Promise<boolean> {
    return this.prisma.withAnonymousTransaction(async (tx) => {
      // Serialize requests for one destination; count + insert must be atomic.
      if (challenge.channel === 'SMS') {
        // Global quota checks must also serialize across different destinations.
        await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(732051, 1)) lock_row`;
      }
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${challenge.destination}, 0))) lock_row`;
      // Use database wall time after acquiring locks so every instance applies
      // the same UTC window, including requests crossing midnight while queued.
      const smsNow = challenge.channel === 'SMS'
        ? (await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`)[0]?.now
        : undefined;
      const requestSince = smsNow ? new Date(smsNow.getTime() - 15 * 60_000) : since;
      const count = await tx.otpChallenge.count({ where: {
        destination: challenge.destination, created_at: { gte: requestSince },
        ...(challenge.channel === 'EMAIL' ? { purpose: challenge.purpose } : {}),
      } });
      if (count >= maxRequests) return false;
      if (challenge.channel === 'SMS') {
        const now = smsNow!;
        const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
        const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
        const smsWhere = { destination: { startsWith: '+' }, created_at: { gte: dayStart } };
        if (env.SMS_DAILY_REQUEST_LIMIT > 0 &&
          await tx.otpChallenge.count({ where: smsWhere }) >= env.SMS_DAILY_REQUEST_LIMIT) return false;
        if (await tx.otpChallenge.count({ where: {
          destination: { startsWith: '+' }, created_at: { gte: monthStart },
        } }) >= env.SMS_MONTHLY_REQUEST_LIMIT) return false;
        if (cooldownMs && await tx.otpChallenge.count({ where: {
          destination: challenge.destination,
          created_at: { gte: new Date(now.getTime() - cooldownMs) },
        } })) return false;
        // Existing rows and request_ip carry a shared budget across login and
        // phone linking, including requests handled by other application nodes.
        if (await tx.otpChallenge.count({ where: {
          destination: { startsWith: '+' }, created_at: { gte: requestSince },
        } }) >= 100) return false;
        if (challenge.requestIp && await tx.otpChallenge.count({ where: {
          destination: { startsWith: '+' }, request_ip: challenge.requestIp,
          created_at: { gte: requestSince },
        } }) >= 10) return false;
        await tx.otpChallenge.updateMany({ where: {
          destination: challenge.destination, verified_at: null,
          expires_at: { gt: now },
        }, data: { expires_at: new Date(0) } });
      }
      await tx.otpChallenge.create({ data: {
        id: challenge.id,
        user_id: challenge.userId,
        destination: challenge.destination,
        purpose: challenge.purpose,
        otp_hash: challenge.otpHash,
        expires_at: challenge.expiresAt,
        max_attempts: challenge.maxAttempts,
        request_ip: challenge.requestIp,
        ...(smsNow ? { created_at: smsNow } : {}),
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
    onVerified: (tx: Prisma.TransactionClient) => Promise<T>,
    options: { purpose?: OtpPurpose; userId?: string } = {}): Promise<T | null> {
    const run = async (tx: Prisma.TransactionClient) => {
      const rows = await tx.$queryRaw<Array<{
        id: string; user_id: string | null; destination: string; otp_hash: string; expires_at: Date;
        verified_at: Date | null; attempts: number; max_attempts: number;
      }>>`SELECT id,user_id,destination,otp_hash,expires_at,verified_at,attempts,max_attempts
          FROM otp_challenges WHERE id=${id}::uuid AND purpose=${options.purpose ?? 'LOGIN'} FOR UPDATE`;
      const challenge = rows[0];
      if (!challenge || challenge.destination !== destination || challenge.verified_at ||
          challenge.user_id !== (options.userId ?? null) ||
          challenge.expires_at <= now || challenge.attempts >= challenge.max_attempts) return null;
      const matches = otpHashMatches(challenge.otp_hash, expectedHash);
      await tx.otpChallenge.update({
        where: { id },
        data: { attempts: { increment: 1 }, ...(matches ? { verified_at: now } : {}) },
      });
      if (!matches) return null;
      return onVerified(tx);
    };
    return options.userId ? this.prisma.withRlsContext({ userId: options.userId }, run) :
      this.prisma.withAnonymousTransaction(run);
  }
}
