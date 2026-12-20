import { Controller, Get, HttpException, HttpStatus, Inject, Logger } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../../database/prisma.service.js';
import { SkipResponseWrap } from '../../common/api-response.js';
import { Public } from '../../common/public.decorator.js';
import { DatabaseCapacityError } from '../../database/database-admission.js';

@ApiTags('health')
@SkipResponseWrap()
@Public()
@Controller({ path: 'health', version: '1' })
export class HealthController {
  private readonly logger = new Logger(HealthController.name);
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  @Get('live')
  @ApiOperation({ summary: 'Process liveness' })
  @ApiResponse({ status: 200, description: 'API process is running' })
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  @ApiOperation({ summary: 'Database and PostGIS readiness' })
  @ApiResponse({ status: 200, description: 'Database and PostGIS are ready' })
  @ApiResponse({ status: 503, description: 'Database capacity, connection or PostGIS is unavailable' })
  async ready() {
    try {
      const state = await this.prisma.checkDatabase();
      if (state.connected && state.postgis) return { status: 'ready' };
    } catch (error) {
      if (error instanceof DatabaseCapacityError) {
        this.logger.warn({message:'Readiness probe could not obtain database capacity',source:error.source});
        throw new HttpException('Database capacity is temporarily unavailable', HttpStatus.SERVICE_UNAVAILABLE);
      }
      // Log the category, never the driver error or connection string.
      this.logger.warn('Readiness database probe failed');
    }
    throw new HttpException('Database or PostGIS is unavailable', HttpStatus.SERVICE_UNAVAILABLE);
  }
}
