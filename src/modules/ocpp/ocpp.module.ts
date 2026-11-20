import { Module } from '@nestjs/common';
import { OcppGatewayService } from './ocpp-gateway.service.js';
import { OcppDeviceRepository } from './ocpp-device.repository.js';

@Module({ providers: [OcppDeviceRepository, OcppGatewayService], exports: [OcppGatewayService] })
export class OcppModule {}
