import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module.js';
import { OrganizationsController } from './organizations.controller.js';
import { OrganizationsReadService } from './organizations-read.service.js';

@Module({ imports: [PrismaModule], controllers: [OrganizationsController],
  providers: [OrganizationsReadService] })
export class OrganizationsModule {}
