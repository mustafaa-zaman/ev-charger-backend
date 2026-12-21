import { Module } from '@nestjs/common';
import { InvoicesController } from './invoices.controller.js';
import { InvoicesService } from './invoices.service.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { InvoiceEmailOutboxService } from './invoice-email-outbox.service.js';

@Module({ imports: [PaymentsModule], controllers: [InvoicesController],
  providers: [InvoicesService, InvoiceEmailOutboxService] })
export class InvoicesModule {}
