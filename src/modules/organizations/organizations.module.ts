import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module.js';
import { OrganizationsController } from './organizations.controller.js';
import { OrganizationsReadService } from './organizations-read.service.js';
import { OrganizationsManageService } from './organizations-manage.service.js';
import { AdminModule } from '../admin/admin.module.js';

@Module({ imports: [PrismaModule, AdminModule], controllers: [OrganizationsController],
  providers: [OrganizationsReadService, OrganizationsManageService] })
export class OrganizationsModule {}
