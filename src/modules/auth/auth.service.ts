import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import {
  HttpStatus, Inject, Injectable,
} from '@nestjs/common';
import { ApiException } from '../../common/api-exception.js';
import { displayName } from '../../common/profile-fields.js';
import { env } from '../../config/env.js';
import { PrismaService } from '../../database/prisma.service.js';
import { InvalidDestinationError, OtpChallengeService, OtpRateLimitError, normalizeDestination } from './otp-challenge.js';
import type { OtpChannel, OtpDelivery } from './otp-delivery.js';
import { UnknownOtpDeliveryError } from './otp-delivery.js';
import { PrismaOtpChallengeStore } from './prisma-otp-store.js';
import { ConcurrentRefreshError, InvalidSessionError, SessionTokenService } from './session-tokens.js';
import { SocialVerifier, type VerifiedSocialIdentity } from '../../integrations/social/social-verifier.js';
import type { Prisma } from '../../generated/prisma/client.js';

export const OTP_DELIVERY = Symbol('OTP_DELIVERY');

@Injectable()
export class UnconfiguredOtpDelivery implements OtpDelivery {
  async send(): Promise<void> {
    throw new ApiException('OTP_NOT_CONFIGURED', 'OTP delivery provider is not configured', HttpStatus.SERVICE_UNAVAILABLE);
  }
}

@Injectable()
export class AuthService {
  private readonly otp?: OtpChallengeService;
  private readonly sessions?: SessionTokenService;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PrismaOtpChallengeStore) private readonly store: PrismaOtpChallengeStore,
    @Inject(OTP_DELIVERY) private readonly delivery: OtpDelivery,
    @Inject(SocialVerifier) private readonly social: SocialVerifier,
  ) {
    const otpKey = decodeKey(env.OTP_HASH_KEY_BASE64);
    const signingKey = decodeKey(env.AUTH_SIGNING_KEY_BASE64);
    if (otpKey) this.otp = new OtpChallengeService(store, delivery, otpKey,
      undefined, env.SMS_RESEND_COOLDOWN_SECONDS * 1000);
    if (signingKey) this.sessions = new SessionTokenService(prisma, signingKey);
  }

  async requestOtp(channel: OtpChannel, destination: string, requestIp?: string) {
    if (channel === 'SMS' && env.SMS_OTP_ENABLED !== 'true')
      throw new ApiException('SMS_OTP_UNAVAILABLE', 'SMS OTP is unavailable', 503);
    if (channel === 'SMS' && (!env.TEXTBEE_API_KEY || !env.TEXTBEE_DEVICE_ID))
      throw new ApiException('SMS_OTP_UNAVAILABLE', 'SMS OTP is not configured', 503);
    try {
      return await this.requireOtp().request(channel, destination,
        { requestIp: requestIp && isIP(requestIp) ? requestIp : undefined });
    } catch (error) {
      if (error instanceof OtpRateLimitError) throw new ApiException('OTP_RATE_LIMITED', 'Too many OTP requests', 429);
      if (error instanceof UnknownOtpDeliveryError)
        throw new ApiException('SMS_DELIVERY_UNKNOWN', 'SMS delivery outcome is unknown; wait before retrying', 503);
      if (error instanceof InvalidDestinationError) {
        throw new ApiException('INVALID_DESTINATION', error.message, 400);
      }
      throw error;
    }
  }

  async verifyOtp(input: {
    channel: OtpChannel; destination: string; challengeId: string; code: string;
    firstName?: string; deviceId?: string;
  }) {
    if (input.channel === 'SMS' && env.SMS_OTP_ENABLED !== 'true')
      throw new ApiException('SMS_OTP_UNAVAILABLE', 'SMS OTP is unavailable', 503);
    const suppliedName = input.firstName === undefined ? undefined : displayName(input.firstName);
    if (input.firstName !== undefined && !suppliedName)
      throw new ApiException('INVALID_FIRST_NAME', 'Invalid firstName', 400);
    const otp = this.requireOtp();
    const sessions = this.requireSessions();
    let destination: string;
    try { destination = normalizeDestination(input.channel, input.destination); }
    catch (error) {
      if (error instanceof InvalidDestinationError) throw new ApiException('INVALID_DESTINATION', 'Invalid destination', 400);
      throw error;
    }
    const expectedHash = otp.verificationHash(input.challengeId, input.code);
    if (!expectedHash) throw new ApiException('INVALID_OTP', 'Invalid or expired OTP', 401);
    const userId = await this.store.consumeAndRun(input.challengeId, destination, expectedHash, new Date(), async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${destination}, 1))) lock_row`;
      const where = input.channel === 'EMAIL' ? { email: destination } : { phone_e164: destination };
      let created = false;
      let user = await tx.user.findFirst({ where,
        select: { id: true, status: true, phone_verified_at: true, email_verified_at: true } });
      if (!user) {
        user = await tx.user.create({ data: {
          id: randomUUID(), first_name: suppliedName ?? 'Customer', status: 'ACTIVE',
          ...(input.channel === 'EMAIL'
            ? { email: destination, email_verified_at: new Date() }
            : { phone_e164: destination, phone_verified_at: new Date() }),
        }, select: { id: true, status: true, phone_verified_at: true, email_verified_at: true } });
        created = true;
      }
      if (user.status !== 'ACTIVE') throw new ApiException('USER_NOT_ACTIVE', 'User is not active', 403);
      const provider = input.channel === 'EMAIL' ? 'EMAIL_OTP' : 'PHONE_OTP';
      const identity = await tx.authIdentity.findUnique({ where: {
        provider_provider_subject: { provider, provider_subject: destination },
      }, select: { user_id: true } });
      if (identity && identity.user_id !== user.id)
        throw new ApiException('AUTH_IDENTITY_CONFLICT', 'Authentication identity belongs to another account', 409);
      if (input.channel === 'SMS' && !created && (!identity || user.phone_verified_at === null))
        throw new ApiException('ACCOUNT_LINK_REQUIRED', 'Phone account requires verified linking', 409);
      if (identity) await tx.authIdentity.update({ where: {
        provider_provider_subject: { provider, provider_subject: destination },
      }, data: { verified_at: new Date() } });
      else await tx.authIdentity.create({ data: { id: randomUUID(), user_id: user.id,
        provider, provider_subject: destination, verified_at: new Date() } });
      if (input.channel === 'EMAIL' && !user.email_verified_at)
        await tx.user.update({ where: { id: user.id }, data: { email_verified_at: new Date() } });
      return user.id;
    });
    if (!userId) throw new ApiException('INVALID_OTP', 'Invalid or expired OTP', 401);
    if (input.channel === 'SMS' && await this.isPlatformAdmin(userId))
      throw new ApiException('SMS_LOGIN_NOT_ALLOWED', 'SMS login is unavailable for this account', 403);
    return { userId, ...await this.issueFor(sessions, userId, { id: input.deviceId }) };
  }

  async requestPhoneLink(userId: string, sessionId: string, destination: string, requestIp?: string) {
    if (env.SMS_OTP_ENABLED !== 'true')
      throw new ApiException('SMS_OTP_UNAVAILABLE', 'SMS OTP is unavailable', 503);
    if (!env.TEXTBEE_API_KEY || !env.TEXTBEE_DEVICE_ID)
      throw new ApiException('SMS_OTP_UNAVAILABLE', 'SMS OTP is not configured', 503);
    if (await this.isPlatformAdmin(userId))
      throw new ApiException('PHONE_LINK_NOT_ALLOWED', 'Phone linking is unavailable for this account', 403);
    const normalized = this.normalizePhone(destination);
    await this.prisma.withRlsContext({ userId }, async (tx) => {
      await this.assertRecentCustomerSession(tx, userId, sessionId);
      const user = await tx.user.findUnique({ where: { id: userId }, select: { phone_e164: true } });
      if (user?.phone_e164) throw new ApiException('PHONE_ALREADY_LINKED', 'Phone is already linked', 409);
      const owner = await tx.user.findFirst({ where: { phone_e164: normalized }, select: { id: true } });
      const identity = await tx.authIdentity.findUnique({ where: { provider_provider_subject: {
        provider: 'PHONE_OTP', provider_subject: normalized }, }, select: { user_id: true } });
      if (owner || identity) throw new ApiException('PHONE_IN_USE', 'Phone is linked to another account', 409);
    });
    try {
      return await this.requireOtp().request('SMS', normalized, { purpose: 'PHONE_LINK', userId,
        requestIp: requestIp && isIP(requestIp) ? requestIp : undefined });
    } catch (error) {
      if (error instanceof OtpRateLimitError)
        throw new ApiException('OTP_RATE_LIMITED', 'Too many OTP requests', 429);
      if (error instanceof UnknownOtpDeliveryError)
        throw new ApiException('SMS_DELIVERY_UNKNOWN', 'SMS delivery outcome is unknown; wait before retrying', 503);
      throw error;
    }
  }

  async verifyPhoneLink(userId: string, sessionId: string,
    input: { destination: string; challengeId: string; code: string }) {
    if (env.SMS_OTP_ENABLED !== 'true')
      throw new ApiException('SMS_OTP_UNAVAILABLE', 'SMS OTP is unavailable', 503);
    if (await this.isPlatformAdmin(userId))
      throw new ApiException('PHONE_LINK_NOT_ALLOWED', 'Phone linking is unavailable for this account', 403);
    const normalized = this.normalizePhone(input.destination);
    const hash = this.requireOtp().verificationHash(input.challengeId, input.code);
    if (!hash) throw new ApiException('INVALID_OTP', 'Invalid or expired OTP', 401);
    try {
      const linked = await this.store.consumeAndRun(input.challengeId, normalized, hash,
        new Date(), async (tx) => {
          await this.assertRecentCustomerSession(tx, userId, sessionId);
          // Different phone challenges lock different OTP rows. Lock the user as
          // well so two successful codes cannot race to replace one phone.
          await tx.$queryRaw`SELECT id FROM users WHERE id=${userId}::uuid FOR UPDATE`;
          await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${normalized}, 1))) lock_row`;
          const user = await tx.user.findUnique({ where: { id: userId },
            select: { status: true, phone_e164: true } });
          if (user?.status !== 'ACTIVE') throw new ApiException('USER_NOT_ACTIVE', 'User is not active', 403);
          if (user.phone_e164) throw new ApiException('PHONE_ALREADY_LINKED', 'Phone is already linked', 409);
          const owner = await tx.user.findFirst({ where: { phone_e164: normalized }, select: { id: true } });
          const identity = await tx.authIdentity.findUnique({ where: { provider_provider_subject: {
            provider: 'PHONE_OTP', provider_subject: normalized }, }, select: { user_id: true } });
          if (owner || identity) throw new ApiException('PHONE_IN_USE', 'Phone is linked to another account', 409);
          await tx.user.update({ where: { id: userId }, data: {
            phone_e164: normalized, phone_verified_at: new Date(),
          } });
          await tx.authIdentity.create({ data: { id: randomUUID(), user_id: userId,
            provider: 'PHONE_OTP', provider_subject: normalized, verified_at: new Date() } });
          await tx.outboxEvent.create({ data: { aggregate_type: 'USER', aggregate_id: userId,
            event_type: 'PHONE_IDENTITY_LINKED', payload: { challengeId: input.challengeId },
            occurred_at: new Date() } });
          return true;
        }, { purpose: 'PHONE_LINK', userId });
      if (!linked) throw new ApiException('INVALID_OTP', 'Invalid or expired OTP', 401);
      // The existing customer audit RLS policy permits account-closure actions
      // only. A fixed internal platform write records this verified event; the
      // outbox record above remains durable if audit persistence fails here.
      await this.prisma.withPlatformTransaction(async (tx) => {
        await tx.auditLog.create({ data: { actor_user_id: userId,
          action: 'PHONE_IDENTITY_LINKED', resource_type: 'USER', resource_id: userId,
          after_data: { challengeId: input.challengeId }, occurred_at: new Date() } });
      });
      return { linked: true as const };
    } catch (error) {
      if (isUniqueConflict(error)) throw new ApiException('PHONE_IN_USE', 'Phone is linked to another account', 409);
      throw error;
    }
  }

  private normalizePhone(destination: string): string {
    try { return normalizeDestination('SMS', destination); }
    catch (error) {
      if (error instanceof InvalidDestinationError)
        throw new ApiException('INVALID_DESTINATION', 'Invalid mobile phone destination', 400);
      throw error;
    }
  }

  private async assertRecentCustomerSession(tx: Prisma.TransactionClient, userId: string, sessionId: string) {
    const session = await tx.userSession.findFirst({ where: { id: sessionId, user_id: userId,
      revoked_at: null, expires_at: { gt: new Date() },
      created_at: { gte: new Date(Date.now() - 10 * 60_000) },
      user: { status: 'ACTIVE' } }, select: { id: true } });
    if (!session) throw new ApiException('RECENT_AUTH_REQUIRED', 'Recent sign-in required', 403);
  }

  private async isPlatformAdmin(userId: string): Promise<boolean> {
    // Platform roles are hidden by the customer RLS context. Use the existing
    // internal platform transaction for this fixed read, never for user input.
    return this.prisma.withPlatformTransaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ privileged: boolean }>>`
        SELECT EXISTS (SELECT 1 FROM user_platform_roles upr
          JOIN roles r ON r.id=upr.role_id AND r.scope=upr.role_scope
          WHERE upr.user_id=${userId}::uuid AND r.key='SUPER_ADMIN'
            AND r.scope='PLATFORM' AND r.is_system) AS privileged`;
      return rows[0]?.privileged ?? false;
    });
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

  async loginSocial(input: { provider: 'GOOGLE'; idToken: string; nonce: string; firstName?: string }) {
    const suppliedName = input.firstName === undefined ? undefined : displayName(input.firstName);
    if (input.firstName !== undefined && !suppliedName)
      throw new ApiException('INVALID_FIRST_NAME', 'Invalid firstName', 400);
    const sessions = this.requireSessions();
    const identity = await this.social.verify(input.provider, input.idToken, input.nonce);
    const userId = await this.resolveSocialUser(identity, input.nonce, suppliedName);
    return { userId, ...await this.issueFor(sessions, userId) };
  }

  async linkGoogle(userId: string, input: { idToken: string; nonce: string }) {
    const identity = await this.social.verify('GOOGLE', input.idToken, input.nonce);
    if (!identity.verifiedEmail) throw new ApiException('VERIFIED_EMAIL_REQUIRED',
      'A verified Google email is required for linking', 401);
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      await this.consumeSocialNonce(tx, input.nonce);
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${identity.subject}, 2))) lock_row`;
      const existing = await tx.authIdentity.findUnique({ where: { provider_provider_subject: {
        provider: 'GOOGLE', provider_subject: identity.subject,
      } }, select: { user_id: true } });
      if (existing && existing.user_id !== userId) {
        throw new ApiException('GOOGLE_IDENTITY_IN_USE', 'Google identity is linked to another account', 409);
      }
      if (!existing) await tx.authIdentity.create({ data: {
        id: randomUUID(), user_id: userId, provider: 'GOOGLE', provider_subject: identity.subject,
        provider_email: identity.verifiedEmail, verified_at: new Date(),
      } });
      return { provider: 'GOOGLE' as const, linked: true };
    });
  }

  async refresh(refreshToken: string) {
    try { return await this.requireSessions().rotate(refreshToken); }
    catch (error) {
      if (error instanceof ConcurrentRefreshError) throw new ApiException('REFRESH_IN_PROGRESS', 'Refresh already in progress', 409);
      if (error instanceof InvalidSessionError) throw new ApiException('INVALID_REFRESH_TOKEN', 'Invalid refresh token', 401);
      throw error;
    }
  }

  async verifyAccess(accessToken: string) {
    try { return await this.requireSessions().verifyAccess(accessToken); }
    catch (error) {
      if (error instanceof InvalidSessionError) throw new ApiException('INVALID_ACCESS_TOKEN', 'Invalid access token', 401);
      throw error;
    }
  }

  async logout(userId: string, sessionId: string): Promise<void> {
    await this.requireSessions().revoke(userId, sessionId);
  }

  private async resolveSocialUser(identity: VerifiedSocialIdentity, nonce: string, firstName?: string): Promise<string> {
    return this.prisma.withAnonymousTransaction(async (tx) => {
      await this.consumeSocialNonce(tx, nonce);
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${identity.subject}, 2))) lock_row`;
      const existing = await tx.authIdentity.findUnique({ where: { provider_provider_subject: {
        provider: identity.provider, provider_subject: identity.subject,
      } }, select: { user_id: true } });
      if (existing) return existing.user_id;
      if (!identity.verifiedEmail) throw new ApiException('VERIFIED_EMAIL_REQUIRED', 'A verified email is required for a new Google user', 401);
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${identity.verifiedEmail}, 1))) lock_row`;
      const user = await tx.user.findFirst({ where: { email: identity.verifiedEmail }, select: { id: true } });
      if (user) throw new ApiException('ACCOUNT_LINK_REQUIRED', 'Sign in to link this Google account', 409);
      const created = await tx.user.create({ data: { id: randomUUID(),
        first_name: identity.givenName ?? firstName ?? 'Customer',
        last_name: identity.familyName,
        profile_image_url: identity.pictureUrl,
        email: identity.verifiedEmail, email_verified_at: new Date(), status: 'ACTIVE' }, select: { id: true } });
      await tx.authIdentity.create({ data: { id: randomUUID(), user_id: created.id,
        provider: identity.provider, provider_subject: identity.subject,
        provider_email: identity.verifiedEmail, verified_at: new Date(), } });
      return created.id;
    });
  }

  private async consumeSocialNonce(tx: Prisma.TransactionClient, nonce: string): Promise<void> {
    const consumed = await tx.idempotencyKey.updateMany({ where: {
      scope: 'SOCIAL_NONCE', idempotency_key: nonce, status: 'PENDING', expires_at: { gt: new Date() },
    }, data: { status: 'CONSUMED' } });
    if (consumed.count !== 1) throw new ApiException('INVALID_SOCIAL_NONCE', 'Invalid or reused social nonce', 401);
  }

  private requireOtp(): OtpChallengeService {
    if (!this.otp) throw new ApiException('OTP_NOT_CONFIGURED', 'OTP hash key is not configured', 503);
    return this.otp;
  }

  private requireSessions(): SessionTokenService {
    if (!this.sessions) throw new ApiException('AUTH_NOT_CONFIGURED', 'Auth signing key is not configured', 503);
    return this.sessions;
  }

  private async issueFor(sessions: SessionTokenService, userId: string, device?: { id?: string }) {
    try { return await sessions.issue(userId, device); }
    catch (error) {
      if (error instanceof InvalidSessionError) throw new ApiException('USER_NOT_ACTIVE', 'User is not active', 403);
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

function isUniqueConflict(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'P2002';
}
