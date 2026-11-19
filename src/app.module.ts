import { Module } from '@nestjs/common';
import { HealthModule } from './modules/health/health.module.js';
import { PrismaModule } from './database/prisma.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { VehiclesModule } from './modules/vehicles/vehicles.module.js';
import { StationsModule } from './modules/stations/stations.module.js';
import { ThrottlerGuard, ThrottlerModule, getOptionsToken, getStorageToken,
  type ThrottlerModuleOptions, type ThrottlerStorage } from '@nestjs/throttler';
import { APP_GUARD, APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { ApiResponseInterceptor } from './common/api-response.interceptor.js';
import { AccessGuard } from './modules/auth/access.guard.js';
import { AuthService } from './modules/auth/auth.service.js';

@Module({
  imports: [PrismaModule, ThrottlerModule.forRoot([{ ttl: 60_000, limit: 60 }]),
    HealthModule, AuthModule, UsersModule, VehiclesModule, StationsModule],
  providers: [Reflector, { provide: APP_GUARD,
    useFactory: (auth: AuthService, reflector: Reflector) => new AccessGuard(auth, reflector),
    inject: [AuthService, Reflector],
  }, { provide: APP_GUARD,
    useFactory: (options: ThrottlerModuleOptions, storage: ThrottlerStorage, reflector: Reflector) =>
      new ThrottlerGuard(options, storage, reflector),
    inject: [getOptionsToken(), getStorageToken(), Reflector],
  }, { provide: APP_INTERCEPTOR, useFactory: (reflector: Reflector) =>
    new ApiResponseInterceptor(reflector), inject: [Reflector] }],
})
export class AppModule {}
