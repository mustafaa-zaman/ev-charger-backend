import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { PrismaService } from '../../database/prisma.service.js';

const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000;
const CONCURRENT_REFRESH_GRACE_MS = 10_000;
const ISSUER = 'ev-charger-backend';
const AUDIENCE = 'ev-charger-customer-api';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  accessExpiresInSeconds: number;
}

export interface AuthenticatedSession {
  userId: string;
  sessionId: string;
}

export class InvalidSessionError extends Error {}
export class ConcurrentRefreshError extends Error {}

export class SessionTokenService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly signingKey: Uint8Array,
    private readonly clock: () => Date = () => new Date(),
  ) {
    if (signingKey.byteLength < 32) throw new Error('Access-token signing key must have at least 32 bytes');
  }

  // Call only after a trusted OTP/social verifier has established userId.
  async issue(userId: string, device?: { id?: string; name?: string; platform?: string }): Promise<SessionTokens> {
    if (!uuid.test(userId)) throw new InvalidSessionError('Invalid user');
    const sessionId = randomUUID();
    const refreshToken = this.createRefresh(sessionId);
    const now = this.clock();
    await this.prisma.withRlsContext({ userId }, async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId }, select: { status: true } });
      if (!user || user.status !== 'ACTIVE') throw new InvalidSessionError('User is not active');
      await tx.userSession.create({ data: {
        id: sessionId,
        user_id: userId,
        refresh_token_hash: hash(refreshToken),
        expires_at: new Date(now.getTime() + REFRESH_TTL_MS),
        device_id: device?.id,
        device_name: device?.name,
        platform: device?.platform,
      } });
    });
    return { accessToken: await this.signAccess(userId, sessionId, now), refreshToken,
      accessExpiresInSeconds: ACCESS_TTL_SECONDS };
  }

  async verifyAccess(token: string): Promise<AuthenticatedSession> {
    let userId: string;
    let sessionId: string;
    try {
      const { payload } = await jwtVerify(token, this.signingKey, {
        issuer: ISSUER, audience: AUDIENCE, algorithms: ['HS256'],
      });
      if (payload.token_use !== 'access' || typeof payload.sub !== 'string' ||
          typeof payload.sid !== 'string' || !uuid.test(payload.sub) || !uuid.test(payload.sid)) {
        throw new InvalidSessionError('Invalid access token');
      }
      userId = payload.sub;
      sessionId = payload.sid;
    } catch {
      throw new InvalidSessionError('Invalid access token');
    }
    const now = this.clock();
    const valid = await this.prisma.withRlsContext({ userId }, async (tx) => {
      const session = await tx.userSession.findUnique({ where: { id: sessionId },
        select: { user_id: true, expires_at: true, revoked_at: true, user: { select: { status: true } } } });
      return !!session && session.user_id === userId && session.user.status === 'ACTIVE' &&
        !session.revoked_at && session.expires_at > now;
    });
    if (!valid) throw new InvalidSessionError('Session expired or revoked');
    return { userId, sessionId };
  }

  async rotate(refreshToken: string): Promise<SessionTokens> {
    const parsed = this.parseRefresh(refreshToken);
    if (!parsed) throw new InvalidSessionError('Invalid refresh token');
    const nextRefreshToken = this.createRefresh(parsed.sessionId);
    const outcome = await this.prisma.withAnonymousTransaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{
        id: string; user_id: string; refresh_token_hash: string; expires_at: Date;
        revoked_at: Date | null; last_used_at: Date | null;
      }>>`SELECT id,user_id,refresh_token_hash,expires_at,revoked_at,last_used_at FROM user_sessions
          WHERE id=${parsed.sessionId}::uuid FOR UPDATE`;
      const session = rows[0];
      const now = this.clock();
      if (!session || session.revoked_at || session.expires_at <= now) {
        return { kind: 'invalid' as const };
      }
      if (!hashMatches(session.refresh_token_hash, hash(refreshToken))) {
        if (session.last_used_at && now.getTime() - session.last_used_at.getTime() <= CONCURRENT_REFRESH_GRACE_MS) {
          return { kind: 'concurrent' as const };
        }
        await tx.userSession.update({ where: { id: session.id }, data: { revoked_at: now } });
        return { kind: 'replay' as const };
      }
      const user = await tx.user.findUnique({ where: { id: session.user_id }, select: { status: true } });
      if (!user || user.status !== 'ACTIVE') return { kind: 'invalid' as const };
      await tx.userSession.update({ where: { id: session.id }, data: {
        refresh_token_hash: hash(nextRefreshToken), last_used_at: now,
      } });
      return { kind: 'rotated' as const, userId: session.user_id, now };
    });
    if (outcome.kind === 'concurrent') throw new ConcurrentRefreshError('Refresh already in progress');
    if (outcome.kind !== 'rotated') throw new InvalidSessionError('Invalid refresh token');
    return { accessToken: await this.signAccess(outcome.userId, parsed.sessionId, outcome.now),
      refreshToken: nextRefreshToken, accessExpiresInSeconds: ACCESS_TTL_SECONDS };
  }

  async revoke(userId: string, sessionId: string): Promise<void> {
    if (!uuid.test(userId) || !uuid.test(sessionId)) throw new InvalidSessionError('Invalid session');
    await this.prisma.withRlsContext({ userId }, async (tx) => {
      await tx.userSession.updateMany({
        where: { id: sessionId, user_id: userId, revoked_at: null },
        data: { revoked_at: this.clock() },
      });
    });
  }

  private async signAccess(userId: string, sessionId: string, now: Date): Promise<string> {
    const issuedAt = Math.floor(now.getTime() / 1000);
    return new SignJWT({ sid: sessionId, token_use: 'access' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(userId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + ACCESS_TTL_SECONDS)
      .sign(this.signingKey);
  }

  private createRefresh(sessionId: string): string {
    const nonce = randomBytes(32).toString('base64url');
    const body = `${sessionId}.${nonce}`;
    const mac = createHmac('sha256', this.signingKey).update(`refresh:${body}`).digest('base64url');
    return `${body}.${mac}`;
  }

  private parseRefresh(value: string): { sessionId: string } | null {
    const parts = value.split('.');
    if (parts.length !== 3 || !uuid.test(parts[0]!) ||
        !/^[A-Za-z0-9_-]{43}$/.test(parts[1]!) || !/^[A-Za-z0-9_-]{43}$/.test(parts[2]!)) return null;
    const body = `${parts[0]}.${parts[1]}`;
    const expected = createHmac('sha256', this.signingKey).update(`refresh:${body}`).digest('base64url');
    if (!timingSafeEqual(Buffer.from(expected), Buffer.from(parts[2]!))) return null;
    return { sessionId: parts[0]! };
  }
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function hashMatches(storedHex: string, candidateHex: string): boolean {
  const stored = Buffer.from(storedHex, 'hex');
  const candidate = Buffer.from(candidateHex, 'hex');
  return stored.length === 32 && candidate.length === 32 && timingSafeEqual(stored, candidate);
}
