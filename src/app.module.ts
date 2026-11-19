import { Module } from '@nestjs/common';
import { HealthController } from './health.controller.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { AuthModule } from './auth/auth.module.js';
import { UsersModule } from './users/users.module.js';
import { ThrottlerGuard, ThrottlerModule, getOptionsToken, getStorageToken,
  type ThrottlerModuleOptions, type ThrottlerStorage } from '@nestjs/throttler';
import { APP_GUARD, APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { ApiResponseInterceptor } from './api-response.interceptor.js';

@Module({
  imports: [PrismaModule, ThrottlerModule.forRoot([{ ttl: 60_000, limit: 60 }]), AuthModule, UsersModule],
  controllers: [HealthController],
  providers: [Reflector, { provide: APP_GUARD,
    useFactory: (options: ThrottlerModuleOptions, storage: ThrottlerStorage, reflector: Reflector) =>
      new ThrottlerGuard(options, storage, reflector),
    inject: [getOptionsToken(), getStorageToken(), Reflector],
  }, { provide: APP_INTERCEPTOR, useFactory: (reflector: Reflector) =>
    new ApiResponseInterceptor(reflector), inject: [Reflector] }],
})
export class AppModule {}
