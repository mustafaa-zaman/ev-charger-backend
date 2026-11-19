import { Module } from '@nestjs/common';
import { PaymentMethodsController, PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';

@Module({ controllers: [PaymentMethodsController, PaymentsController], providers: [PaymentsService] })
export class PaymentsModule {}
