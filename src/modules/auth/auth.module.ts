import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller.js';
import { AuthService, OTP_DELIVERY, UnconfiguredOtpDelivery } from './auth.service.js';
import { PrismaOtpChallengeStore } from './prisma-otp-store.js';
import { SocialVerifier } from '../../integrations/social/social-verifier.js';
import { ResendOtpDelivery } from '../../integrations/email/resend-otp.delivery.js';
import { env } from '../../config/env.js';

@Module({
  controllers: [AuthController],
  providers: [AuthService, PrismaOtpChallengeStore,
    { provide: SocialVerifier, useFactory: () => new SocialVerifier() },
    { provide: OTP_DELIVERY, useFactory: () => env.RESEND_API_KEY && (env.RESEND_FROM_EMAIL || env.RESEND_VERIFIED_DOMAIN)
      ? new ResendOtpDelivery(env.RESEND_API_KEY,
        env.RESEND_FROM_EMAIL ?? `no-reply@${env.RESEND_VERIFIED_DOMAIN}`)
      : new UnconfiguredOtpDelivery() }],
  exports: [AuthService],
})
export class AuthModule {}
