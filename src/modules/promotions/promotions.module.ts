import { Module } from '@nestjs/common';
import { CouponsController, PromotionsController } from './promotions.controller.js';
import { PromotionsService } from './promotions.service.js';

@Module({ controllers: [PromotionsController, CouponsController], providers: [PromotionsService] })
export class PromotionsModule {}
