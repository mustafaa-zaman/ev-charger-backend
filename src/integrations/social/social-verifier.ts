import { createHash } from 'node:crypto';
import { Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { env } from '../../config/env.js';

const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const appleKeys = createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys'));

export interface VerifiedSocialIdentity {
  provider: 'GOOGLE' | 'APPLE';
  subject: string;
  verifiedEmail?: string;
}

@Injectable()
export class SocialVerifier {
  constructor(
    private readonly audiences: { google: string[]; apple: string[] } = {
      google: env.googleClientIds, apple: env.appleClientIds,
    },
    private readonly keys: { google: JWTVerifyGetKey; apple: JWTVerifyGetKey } = {
      google: googleKeys, apple: appleKeys,
    },
  ) {}

  async verify(
    provider: 'GOOGLE' | 'APPLE', idToken: string, expectedNonce: string,
  ): Promise<VerifiedSocialIdentity> {
    const audiences = provider === 'GOOGLE' ? this.audiences.google : this.audiences.apple;
    if (!audiences.length) throw new ServiceUnavailableException(`${provider} client IDs are not configured`);
    try {
      const { payload } = await jwtVerify(idToken, provider === 'GOOGLE' ? this.keys.google : this.keys.apple, {
        issuer: provider === 'GOOGLE'
          ? ['accounts.google.com', 'https://accounts.google.com']
          : 'https://appleid.apple.com',
        audience: audiences,
        algorithms: ['RS256'],
      });
      const hashedNonce = createHash('sha256').update(expectedNonce).digest('hex');
      if (!payload.sub || typeof payload.nonce !== 'string' ||
          (payload.nonce !== expectedNonce && payload.nonce !== hashedNonce)) {
        throw new UnauthorizedException('Invalid social identity');
      }
      const verified = payload.email_verified === true || payload.email_verified === 'true';
      return {
        provider, subject: payload.sub,
        ...(verified && typeof payload.email === 'string' ? { verifiedEmail: payload.email.toLowerCase() } : {}),
      };
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      throw new UnauthorizedException('Invalid social identity');
    }
  }
}
