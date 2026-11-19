import { Module } from '@nestjs/common';
import { AccessGuard } from './access.guard.js';
import { AuthController } from './auth.controller.js';
import { AuthService, OTP_DELIVERY, UnconfiguredOtpDelivery } from './auth.service.js';
import { PrismaOtpChallengeStore } from './prisma-otp-store.js';
import { SocialVerifier } from '../../integrations/social/social-verifier.js';

@Module({
  controllers: [AuthController],
  providers: [AuthService, AccessGuard, PrismaOtpChallengeStore,
    { provide: SocialVerifier, useFactory: () => new SocialVerifier() },
    { provide: OTP_DELIVERY, useClass: UnconfiguredOtpDelivery }],
  exports: [AuthService, AccessGuard],
})
export class AuthModule {}
