import { Module } from '@nestjs/common';
import { OcppGatewayService } from './ocpp-gateway.service.js';

@Module({ providers: [OcppGatewayService], exports: [OcppGatewayService] })
export class OcppModule {}
