import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module.js';
import { AdminController } from './admin.controller.js';
import { AdminReadService } from './admin-read.service.js';
import { AdminActionsService } from './admin-actions.service.js';
import { AdminConfigurationService } from './admin-configuration.service.js';
import { StationClosureService } from './station-closure.service.js';
import { ChargerHardwareService } from './charger-hardware.service.js';
import { AdminAccessGuard } from './admin-access.guard.js';
import { OcppPendingStartService } from '../ocpp/ocpp-pending-start.service.js';

@Module({ imports: [PrismaModule], controllers: [AdminController], providers: [AdminReadService, AdminActionsService, StationClosureService, ChargerHardwareService, AdminConfigurationService, AdminAccessGuard, OcppPendingStartService],
  exports: [AdminActionsService, StationClosureService, ChargerHardwareService, AdminConfigurationService] })
export class AdminModule {}
