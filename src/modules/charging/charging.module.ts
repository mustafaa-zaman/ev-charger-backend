import { Module } from '@nestjs/common';
import { ChargingController } from './charging.controller.js';
import { ChargingService } from './charging.service.js';
import { ChargingEvidenceStore } from './charging-evidence.store.js';
import { ChargingDraftInvoiceService } from './charging-draft-invoice.service.js';
import { ChargingReconciliationService } from './charging-reconciliation.service.js';
import { AuthModule } from '../auth/auth.module.js';
import { ChargingSessionOwnershipGuard } from './charging-session-ownership.guard.js';

@Module({ imports: [AuthModule], controllers: [ChargingController],
  providers: [ChargingService, ChargingEvidenceStore, ChargingDraftInvoiceService, ChargingReconciliationService, ChargingSessionOwnershipGuard],
  exports: [ChargingEvidenceStore, ChargingDraftInvoiceService, ChargingReconciliationService] })
export class ChargingModule {}
