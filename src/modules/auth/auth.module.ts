import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller.js';
import { AuthService, OTP_DELIVERY, UnconfiguredOtpDelivery } from './auth.service.js';
import { PrismaOtpChallengeStore } from './prisma-otp-store.js';
import { SocialVerifier } from '../../integrations/social/social-verifier.js';
import { ResendOtpDelivery } from '../../integrations/email/resend-otp.delivery.js';
import { TextBeeOtpDelivery } from '../../integrations/sms/textbee-otp.delivery.js';
import { ChannelOtpDelivery } from './channel-otp.delivery.js';
import { env } from '../../config/env.js';

@Module({
  controllers: [AuthController],
  providers: [AuthService, PrismaOtpChallengeStore,
    { provide: SocialVerifier, useFactory: () => new SocialVerifier() },
    { provide: OTP_DELIVERY, useFactory: () => new ChannelOtpDelivery(
      env.RESEND_API_KEY && (env.RESEND_FROM_EMAIL || env.RESEND_VERIFIED_DOMAIN)
        ? new ResendOtpDelivery(env.RESEND_API_KEY,
          env.RESEND_FROM_EMAIL ?? `no-reply@${env.RESEND_VERIFIED_DOMAIN}`)
        : new UnconfiguredOtpDelivery(),
      env.SMS_OTP_ENABLED === 'true' && env.TEXTBEE_API_KEY && env.TEXTBEE_DEVICE_ID
        ? new TextBeeOtpDelivery(env.TEXTBEE_API_KEY, env.TEXTBEE_DEVICE_ID,
          env.TEXTBEE_TIMEOUT_MS)
        : undefined) }],
  exports: [AuthService],
})
export class AuthModule {}
