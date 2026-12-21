import { Module } from '@nestjs/common';
import { PaymentMethodsController, PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { PaymentCheckoutService } from './payment-checkout.service.js';

@Module({ controllers: [PaymentMethodsController, PaymentsController],
  providers: [PaymentsService, PaymentCheckoutService], exports: [PaymentCheckoutService] })
export class PaymentsModule {}
