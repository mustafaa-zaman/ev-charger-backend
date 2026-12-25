import { Module } from '@nestjs/common';
import { OcppGatewayService } from './ocpp-gateway.service.js';
import { OcppDeviceRepository } from './ocpp-device.repository.js';
import { OcppTransactionRepository } from './ocpp-transaction.repository.js';
import { OcppLifecycleService } from './ocpp-lifecycle.service.js';
import { OcppCommandOutbox } from './ocpp-command-outbox.service.js';
import { OcppCommandWorker } from './ocpp-command-worker.service.js';
import { OcppConnectionLeaseService } from './ocpp-connection-lease.service.js';
import { Ocpp201SequenceService } from './ocpp201-sequence.service.js';
import { OcppOperationsService } from './ocpp-operations.service.js';
import { OcppCustomerStopService } from './ocpp-customer-stop.service.js';
import { OcppCustomerStartService } from './ocpp-customer-start.service.js';
import { OcppPendingStartService } from './ocpp-pending-start.service.js';
import { OcppCustomerStopController } from './ocpp-customer-stop.controller.js';
import { OcppEventRetentionService } from './ocpp-event-retention.service.js';
import { ChargingModule } from '../charging/charging.module.js';
import { ReservationsModule } from '../reservations/reservations.module.js';

@Module({ imports: [ChargingModule, ReservationsModule], controllers:[OcppCustomerStopController], providers: [OcppDeviceRepository, OcppTransactionRepository, OcppLifecycleService, OcppCommandOutbox, OcppCommandWorker, OcppConnectionLeaseService, Ocpp201SequenceService, OcppOperationsService, OcppCustomerStopService, OcppCustomerStartService, OcppPendingStartService, OcppGatewayService, OcppEventRetentionService], exports: [OcppGatewayService,OcppCustomerStopService] })
export class OcppModule {}
