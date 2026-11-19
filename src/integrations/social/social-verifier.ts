import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { env } from '../../config/env.js';
import { ApiException } from '../../common/api-exception.js';

const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));

export interface VerifiedSocialIdentity {
  provider: 'GOOGLE';
  subject: string;
  verifiedEmail?: string;
}

@Injectable()
export class SocialVerifier {
  constructor(
    private readonly audiences: { google: string[] } = { google: env.googleClientIds },
    private readonly keys: { google: JWTVerifyGetKey } = { google: googleKeys },
  ) {}

  async verify(
    provider: 'GOOGLE', idToken: string, expectedNonce: string,
  ): Promise<VerifiedSocialIdentity> {
    if (!this.audiences.google.length) throw new ApiException('SOCIAL_PROVIDER_NOT_CONFIGURED',
      'Google client IDs are not configured', 503);
    try {
      const { payload } = await jwtVerify(idToken, this.keys.google, {
        issuer: ['accounts.google.com', 'https://accounts.google.com'],
        audience: this.audiences.google,
        algorithms: ['RS256'],
      });
      const hashedNonce = createHash('sha256').update(expectedNonce).digest('hex');
      if (!payload.sub || typeof payload.nonce !== 'string' ||
          (payload.nonce !== expectedNonce && payload.nonce !== hashedNonce)) {
        throw new ApiException('INVALID_SOCIAL_IDENTITY', 'Invalid social identity', 401);
      }
      const verified = payload.email_verified === true || payload.email_verified === 'true';
      return {
        provider, subject: payload.sub,
        ...(verified && typeof payload.email === 'string' ? { verifiedEmail: payload.email.toLowerCase() } : {}),
      };
    } catch (error) {
      if (error instanceof ApiException) throw error;
      throw new ApiException('INVALID_SOCIAL_IDENTITY', 'Invalid social identity', 401);
    }
  }
}
