import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { OtpChannel, OtpDelivery } from './otp-delivery.js';

export interface StoredOtpChallenge {
  id: string;
  destination: string;
  purpose: 'LOGIN';
  otpHash: string;
  expiresAt: Date;
  verifiedAt: Date | null;
  attempts: number;
  maxAttempts: number;
}

export interface OtpChallengeStore {
  createRateLimited(challenge: StoredOtpChallenge, since: Date, maxRequests: number): Promise<boolean>;
  invalidate(id: string): Promise<void>;
  // Must lock the row, increment attempts and consume a matching code atomically.
  consume(id: string, destination: string, expectedHash: string, now: Date): Promise<boolean>;
}

export class OtpRateLimitError extends Error {}
export class InvalidDestinationError extends Error {}

export class OtpChallengeService {
  constructor(
    private readonly store: OtpChallengeStore,
    private readonly delivery: OtpDelivery,
    private readonly hashKey: Buffer,
    private readonly clock: () => Date = () => new Date(),
  ) {
    if (hashKey.length < 32) throw new Error('OTP hash key must have at least 32 bytes');
  }

  async request(channel: OtpChannel, destination: string): Promise<{ challengeId: string; expiresAt: Date }> {
    const normalized = normalizeDestination(channel, destination);
    const now = this.clock();
    const challengeId = randomUUID();
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const expiresAt = new Date(now.getTime() + 5 * 60_000);
    const created = await this.store.createRateLimited({
      id: challengeId,
      destination: normalized,
      purpose: 'LOGIN',
      otpHash: this.hash(challengeId, code),
      expiresAt,
      verifiedAt: null,
      attempts: 0,
      maxAttempts: 5,
    }, new Date(now.getTime() - 15 * 60_000), 5);
    if (!created) throw new OtpRateLimitError('Too many OTP requests');
    try {
      await this.delivery.send({ channel, destination: normalized, code, expiresAt });
    } catch (error) {
      await this.store.invalidate(challengeId);
      throw error;
    }
    return { challengeId, expiresAt };
  }

  async verify(challengeId: string, channel: OtpChannel, destination: string, code: string): Promise<boolean> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(challengeId) || !/^\d{6}$/.test(code)) return false;
    const normalized = normalizeDestination(channel, destination);
    return this.store.consume(challengeId, normalized, this.hash(challengeId, code), this.clock());
  }

  verificationHash(challengeId: string, code: string): string | null {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(challengeId) ||
        !/^\d{6}$/.test(code)) return null;
    return this.hash(challengeId, code);
  }

  private hash(challengeId: string, code: string): string {
    return createHmac('sha256', this.hashKey).update(`${challengeId}:${code}`).digest('hex');
  }
}

export function otpHashMatches(storedHex: string, candidateHex: string): boolean {
  const stored = Buffer.from(storedHex, 'hex');
  const candidate = Buffer.from(candidateHex, 'hex');
  return stored.length === 32 && candidate.length === 32 && timingSafeEqual(stored, candidate);
}

export function normalizeDestination(channel: OtpChannel, value: string): string {
  const destination = value.trim();
  if (channel === 'EMAIL') {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destination) || destination.length > 255) {
      throw new InvalidDestinationError('Invalid email destination');
    }
    return destination.toLowerCase();
  }
  if (!/^\+[1-9]\d{7,14}$/.test(destination)) throw new InvalidDestinationError('Invalid E.164 phone destination');
  return destination;
}
