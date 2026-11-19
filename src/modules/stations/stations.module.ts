import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PublicChargersController, PublicTariffsController, StationsController, UserFavoritesController } from './stations.controller.js';
import { StationsService } from './stations.service.js';

@Module({ imports: [AuthModule], controllers: [StationsController, PublicTariffsController,
  PublicChargersController, UserFavoritesController], providers: [StationsService] })
export class StationsModule {}
