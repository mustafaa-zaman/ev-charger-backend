import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Inject, Injectable,
  ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common';
import { env } from '../../config/env.js';
import { PrismaService } from '../../database/prisma.service.js';
import { OtpChallengeService, OtpRateLimitError, normalizeDestination } from './otp-challenge.js';
import type { OtpChannel, OtpDelivery } from './otp-delivery.js';
import { PrismaOtpChallengeStore } from './prisma-otp-store.js';
import { ConcurrentRefreshError, InvalidSessionError, SessionTokenService } from './session-tokens.js';
import { SocialVerifier, type VerifiedSocialIdentity } from '../../integrations/social/social-verifier.js';

export const OTP_DELIVERY = Symbol('OTP_DELIVERY');

@Injectable()
export class UnconfiguredOtpDelivery implements OtpDelivery {
  async send(): Promise<void> {
    throw new ServiceUnavailableException('OTP delivery provider is not configured');
  }
}

@Injectable()
export class AuthService {
  private readonly otp?: OtpChallengeService;
  private readonly sessions?: SessionTokenService;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PrismaOtpChallengeStore) store: PrismaOtpChallengeStore,
    @Inject(OTP_DELIVERY) private readonly delivery: OtpDelivery,
    @Inject(SocialVerifier) private readonly social: SocialVerifier,
  ) {
    const otpKey = decodeKey(env.OTP_HASH_KEY_BASE64);
    const signingKey = decodeKey(env.AUTH_SIGNING_KEY_BASE64);
    if (otpKey) this.otp = new OtpChallengeService(store, delivery, otpKey);
    if (signingKey) this.sessions = new SessionTokenService(prisma, signingKey);
  }

  async requestOtp(channel: OtpChannel, destination: string) {
    if (!this.otp || this.delivery instanceof UnconfiguredOtpDelivery) {
      throw new ServiceUnavailableException('OTP delivery and hash key must be configured');
    }
    try {
      return await this.otp.request(channel, destination);
    } catch (error) {
      if (error instanceof OtpRateLimitError) throw new HttpException('Too many OTP requests', HttpStatus.TOO_MANY_REQUESTS);
      if (error instanceof Error && error.message.startsWith('Invalid ')) throw new BadRequestException(error.message);
      throw error;
    }
  }

  async verifyOtp(input: {
    channel: OtpChannel; destination: string; challengeId: string; code: string;
    firstName?: string; deviceId?: string;
  }) {
    const otp = this.requireOtp();
    const sessions = this.requireSessions();
    let destination: string;
    try { destination = normalizeDestination(input.channel, input.destination); }
    catch { throw new BadRequestException('Invalid destination'); }
    if (!await otp.verify(input.challengeId, input.channel, destination, input.code)) {
      throw new UnauthorizedException('Invalid or expired OTP');
    }
    const userId = await this.prisma.withAnonymousTransaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${destination}, 1))) lock_row`;
      const where = input.channel === 'EMAIL' ? { email: destination } : { phone_e164: destination };
      let user = await tx.user.findFirst({ where, select: { id: true } });
      if (!user) {
        if (!input.firstName?.trim()) throw new BadRequestException('firstName is required for a new user');
        user = await tx.user.create({ data: {
          id: randomUUID(), first_name: input.firstName.trim(), status: 'ACTIVE',
          ...(input.channel === 'EMAIL'
            ? { email: destination, email_verified_at: new Date() }
            : { phone_e164: destination, phone_verified_at: new Date() }),
        }, select: { id: true } });
      }
      await tx.authIdentity.upsert({
        where: { provider_provider_subject: {
          provider: input.channel === 'EMAIL' ? 'EMAIL_OTP' : 'PHONE_OTP', provider_subject: destination,
        } },
        create: { id: randomUUID(), user_id: user.id,
          provider: input.channel === 'EMAIL' ? 'EMAIL_OTP' : 'PHONE_OTP', provider_subject: destination,
          verified_at: new Date(), },
        update: { verified_at: new Date() },
      });
      return user.id;
    });
    return { userId, ...await this.issueFor(sessions, userId, { id: input.deviceId }) };
  }

  async createSocialNonce(): Promise<{ nonce: string; expiresAt: Date }> {
    const nonce = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 5 * 60_000);
    await this.prisma.withAnonymousTransaction((tx) => tx.idempotencyKey.create({ data: {
      id: randomUUID(), scope: 'SOCIAL_NONCE', idempotency_key: nonce,
      request_hash: createHash('sha256').update(nonce).digest('hex'),
      status: 'PENDING', expires_at: expiresAt,
    } }));
    return { nonce, expiresAt };
  }

  async loginSocial(input: {
    provider: 'GOOGLE' | 'APPLE'; idToken: string; nonce: string; firstName?: string;
  }) {
    const sessions = this.requireSessions();
    const identity = await this.social.verify(input.provider, input.idToken, input.nonce);
    const userId = await this.resolveSocialUser(identity, input.nonce, input.firstName);
    return { userId, ...await this.issueFor(sessions, userId) };
  }

  async refresh(refreshToken: string) {
    try { return await this.requireSessions().rotate(refreshToken); }
    catch (error) {
      if (error instanceof ConcurrentRefreshError) throw new ConflictException('Refresh already in progress');
      if (error instanceof InvalidSessionError) throw new UnauthorizedException('Invalid refresh token');
      throw error;
    }
  }

  async verifyAccess(accessToken: string) {
    try { return await this.requireSessions().verifyAccess(accessToken); }
    catch (error) {
      if (error instanceof InvalidSessionError) throw new UnauthorizedException('Invalid access token');
      throw error;
    }
  }

  async logout(userId: string, sessionId: string): Promise<void> {
    await this.requireSessions().revoke(userId, sessionId);
  }

  private async resolveSocialUser(identity: VerifiedSocialIdentity, nonce: string, firstName?: string): Promise<string> {
    return this.prisma.withAnonymousTransaction(async (tx) => {
      const consumed = await tx.idempotencyKey.updateMany({ where: {
        scope: 'SOCIAL_NONCE', idempotency_key: nonce, status: 'PENDING', expires_at: { gt: new Date() },
      }, data: { status: 'CONSUMED' } });
      if (consumed.count !== 1) throw new UnauthorizedException('Invalid or reused social nonce');
      const existing = await tx.authIdentity.findUnique({ where: { provider_provider_subject: {
        provider: identity.provider, provider_subject: identity.subject,
      } }, select: { user_id: true } });
      if (existing) return existing.user_id;
      if (!identity.verifiedEmail) throw new UnauthorizedException('A verified email is required for a new social user');
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${identity.verifiedEmail}, 1))) lock_row`;
      let user = await tx.user.findFirst({ where: { email: identity.verifiedEmail }, select: { id: true } });
      if (!user) {
        if (!firstName?.trim()) throw new BadRequestException('firstName is required for a new user');
        user = await tx.user.create({ data: { id: randomUUID(), first_name: firstName.trim(),
          email: identity.verifiedEmail, email_verified_at: new Date(), status: 'ACTIVE' }, select: { id: true } });
      }
      await tx.authIdentity.create({ data: { id: randomUUID(), user_id: user.id,
        provider: identity.provider, provider_subject: identity.subject,
        provider_email: identity.verifiedEmail, verified_at: new Date(), } });
      return user.id;
    });
  }

  private requireOtp(): OtpChallengeService {
    if (!this.otp) throw new ServiceUnavailableException('OTP hash key is not configured');
    return this.otp;
  }

  private requireSessions(): SessionTokenService {
    if (!this.sessions) throw new ServiceUnavailableException('Auth signing key is not configured');
    return this.sessions;
  }

  private async issueFor(sessions: SessionTokenService, userId: string, device?: { id?: string }) {
    try { return await sessions.issue(userId, device); }
    catch (error) {
      if (error instanceof InvalidSessionError) throw new ForbiddenException('User is not active');
      throw error;
    }
  }
}

function decodeKey(value: string | undefined): Buffer | undefined {
  if (!value) return undefined;
  const key = Buffer.from(value, 'base64');
  if (key.length < 32) throw new Error('Auth secret must decode to at least 32 bytes');
  return key;
}
