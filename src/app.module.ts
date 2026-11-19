import { Module } from '@nestjs/common';
import { HealthController } from './health.controller.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { AuthModule } from './auth/auth.module.js';
import { UsersModule } from './users/users.module.js';
import { ThrottlerGuard, ThrottlerModule, getOptionsToken, getStorageToken,
  type ThrottlerModuleOptions, type ThrottlerStorage } from '@nestjs/throttler';
import { APP_GUARD, Reflector } from '@nestjs/core';

@Module({
  imports: [PrismaModule, ThrottlerModule.forRoot([{ ttl: 60_000, limit: 60 }]), AuthModule, UsersModule],
  controllers: [HealthController],
  providers: [Reflector, { provide: APP_GUARD,
    useFactory: (options: ThrottlerModuleOptions, storage: ThrottlerStorage, reflector: Reflector) =>
      new ThrottlerGuard(options, storage, reflector),
    inject: [getOptionsToken(), getStorageToken(), Reflector],
  }],
})
export class AppModule {}
