import { Controller, Get, HttpException, HttpStatus, Inject } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../../database/prisma.service.js';
import { SkipResponseWrap } from '../../common/api-response.js';
import { Public } from '../../common/public.decorator.js';

@ApiTags('health')
@SkipResponseWrap()
@Public()
@Controller({ path: 'health', version: '1' })
export class HealthController {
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
  @ApiResponse({ status: 503, description: 'Database or PostGIS is unavailable' })
  async ready() {
    try {
      const state = await this.prisma.checkDatabase();
      if (state.connected && state.postgis) return { status: 'ready' };
    } catch {
      // Database details stay in server logs, not the public health response.
    }
    throw new HttpException('Database or PostGIS is unavailable', HttpStatus.SERVICE_UNAVAILABLE);
  }
}
