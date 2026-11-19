import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { StationsController } from './stations.controller.js';
import { StationsService } from './stations.service.js';

@Module({ imports: [AuthModule], controllers: [StationsController], providers: [StationsService] })
export class StationsModule {}
