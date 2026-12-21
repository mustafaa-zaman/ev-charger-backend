import { Module } from '@nestjs/common';
import { InvoicesController } from './invoices.controller.js';
import { InvoicesService } from './invoices.service.js';
import { PaymentsModule } from '../payments/payments.module.js';

@Module({ imports: [PaymentsModule], controllers: [InvoicesController], providers: [InvoicesService] })
export class InvoicesModule {}
