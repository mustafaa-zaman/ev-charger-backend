import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service.js';
import { OcppAdmissionState } from '../modules/ocpp/ocpp-admission-state.js';

@Global()
@Module({ providers: [PrismaService,OcppAdmissionState],
  exports: [PrismaService,OcppAdmissionState] })
export class PrismaModule {}
