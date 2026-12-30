import { Module } from '@nestjs/common';
import { HealthModule } from './modules/health/health.module.js';
import { PrismaModule } from './database/prisma.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { VehiclesModule } from './modules/vehicles/vehicles.module.js';
import { StationsModule } from './modules/stations/stations.module.js';
import { WalletModule } from './modules/wallet/wallet.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { InvoicesModule } from './modules/invoices/invoices.module.js';
import { ReviewsModule } from './modules/reviews/reviews.module.js';
import { SupportModule } from './modules/support/support.module.js';
import { PromotionsModule } from './modules/promotions/promotions.module.js';
import { ChargingModule } from './modules/charging/charging.module.js';
import { ReservationsModule } from './modules/reservations/reservations.module.js';
import { OcppModule } from './modules/ocpp/ocpp.module.js';
import { AdminModule } from './modules/admin/admin.module.js';
import { OrganizationsModule } from './modules/organizations/organizations.module.js';
import { OrganizationFinanceModule } from './modules/organization-finance/organization-finance.module.js';
import { ThrottlerGuard, ThrottlerModule, getOptionsToken, getStorageToken,
  type ThrottlerModuleOptions, type ThrottlerStorage } from '@nestjs/throttler';
import { APP_GUARD, APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { ApiResponseInterceptor } from './common/api-response.interceptor.js';
import { AccessGuard } from './modules/auth/access.guard.js';
import { AuthService } from './modules/auth/auth.service.js';

@Module({
  imports: [PrismaModule, ThrottlerModule.forRoot([{ ttl: 60_000, limit: 60 }]),
    HealthModule, AuthModule, UsersModule, VehiclesModule, StationsModule,
    WalletModule, PaymentsModule, InvoicesModule, ReviewsModule, SupportModule,
    PromotionsModule, ChargingModule, ReservationsModule, OcppModule, AdminModule, OrganizationsModule,
    OrganizationFinanceModule],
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
