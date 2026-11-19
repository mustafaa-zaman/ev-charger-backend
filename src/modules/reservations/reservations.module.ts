import { Module } from '@nestjs/common';
import { ReservationSlotsController, ReservationsController } from './reservations.controller.js';
import { ReservationsService } from './reservations.service.js';

@Module({ controllers: [ReservationSlotsController, ReservationsController], providers: [ReservationsService] })
export class ReservationsModule {}
