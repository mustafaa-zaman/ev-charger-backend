import { Module } from '@nestjs/common';
import { OcppGatewayService } from './ocpp-gateway.service.js';
import { OcppDeviceRepository } from './ocpp-device.repository.js';
import { OcppTransactionRepository } from './ocpp-transaction.repository.js';

@Module({ providers: [OcppDeviceRepository, OcppTransactionRepository, OcppGatewayService], exports: [OcppGatewayService] })
export class OcppModule {}
