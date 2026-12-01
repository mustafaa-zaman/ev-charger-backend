import { Module } from '@nestjs/common';
import { ReservationSlotsController, ReservationsController } from './reservations.controller.js';
import { ReservationsService } from './reservations.service.js';

@Module({ controllers: [ReservationSlotsController, ReservationsController], providers: [ReservationsService], exports: [ReservationsService] })
export class ReservationsModule {}
