import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module.js';
import { AdminAccessGuard } from '../admin/admin-access.guard.js';
import { AdminFinanceController } from './admin-finance.controller.js';
import { OrganizationFinanceController } from './organization-finance.controller.js';
import { OrganizationFinanceManageService } from './organization-finance-manage.service.js';
import { OrganizationFinanceReadService } from './organization-finance-read.service.js';

@Module({ imports: [PrismaModule], controllers: [AdminFinanceController, OrganizationFinanceController],
  providers: [OrganizationFinanceReadService, OrganizationFinanceManageService, AdminAccessGuard] })
export class OrganizationFinanceModule {}
