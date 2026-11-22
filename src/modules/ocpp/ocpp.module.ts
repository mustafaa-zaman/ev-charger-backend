import { Module } from '@nestjs/common';
import { OcppGatewayService } from './ocpp-gateway.service.js';
import { OcppDeviceRepository } from './ocpp-device.repository.js';
import { OcppTransactionRepository } from './ocpp-transaction.repository.js';
import { OcppLifecycleService } from './ocpp-lifecycle.service.js';
import { OcppCommandOutbox } from './ocpp-command-outbox.service.js';
import { ChargingModule } from '../charging/charging.module.js';

@Module({ imports: [ChargingModule], providers: [OcppDeviceRepository, OcppTransactionRepository, OcppLifecycleService, OcppCommandOutbox, OcppGatewayService], exports: [OcppGatewayService] })
export class OcppModule {}
