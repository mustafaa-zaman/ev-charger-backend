import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module.js';
import { AdminController } from './admin.controller.js';
import { AdminReadService } from './admin-read.service.js';
import { AdminActionsService } from './admin-actions.service.js';

@Module({ imports: [PrismaModule], controllers: [AdminController], providers: [AdminReadService, AdminActionsService] })
export class AdminModule {}
