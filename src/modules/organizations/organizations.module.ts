import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module.js';
import { OrganizationsController } from './organizations.controller.js';
import { OrganizationsReadService } from './organizations-read.service.js';
import { OrganizationsManageService } from './organizations-manage.service.js';
import { AdminConfigurationService } from '../admin/admin-configuration.service.js';
import { AdminActionsService } from '../admin/admin-actions.service.js';

@Module({ imports: [PrismaModule], controllers: [OrganizationsController],
  providers: [OrganizationsReadService, OrganizationsManageService,
    AdminConfigurationService, AdminActionsService] })
export class OrganizationsModule {}
