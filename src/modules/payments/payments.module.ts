import { Module } from '@nestjs/common';
import { PaymentMethodsController, PaymentsController,
  PaymentWebhooksController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';

@Module({ controllers: [PaymentMethodsController, PaymentsController,
  PaymentWebhooksController], providers: [PaymentsService] })
export class PaymentsModule {}
