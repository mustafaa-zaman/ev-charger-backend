import { Module } from '@nestjs/common';
import { ChargingController } from './charging.controller.js';
import { ChargingService } from './charging.service.js';

@Module({ controllers: [ChargingController], providers: [ChargingService] })
export class ChargingModule {}
