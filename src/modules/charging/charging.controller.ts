import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Post, Query, Req, Sse, SseSignal, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiDataResponse, ApiErrorResponseDto, ResponseMessage, SkipResponseWrap } from '../../common/api-response.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { ChargingEventResponseDto, ChargingListQueryDto, ChargingSessionResponseDto, ChargingStartDto, ChargingStopDto,
  ChargingSummaryResponseDto, MeterValueResponseDto, QrResolvedResponseDto, QrResolveDto } from './charging.dto.js';
import { ChargingService } from './charging.service.js';
import { ChargingSessionOwnershipGuard } from './charging-session-ownership.guard.js';

@ApiTags('charging') @ApiBearerAuth() @Controller({ path: 'charging', version: '1' })
export class ChargingController {
  constructor(@Inject(ChargingService) private readonly charging: ChargingService) {}
  @Post('qr/resolve') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resolve an active QR code to a public charging resource; no authorization to start' })
  @ApiDataResponse(QrResolvedResponseDto)
  resolve(@Body() body: QrResolveDto) { return this.charging.resolveQr(body.code); }

  @Post('sessions/start') @ApiOperation({ summary: 'Disabled until an approved charger target is available' })
  @ApiResponse({ status: 503, type: ApiErrorResponseDto })
  start(@Body() _body: ChargingStartDto) { return this.charging.start(); }

  @Post('sessions/:id/stop') @ApiOperation({ summary: 'Disabled until an approved charger target is available' })
  @ApiResponse({ status: 503, type: ApiErrorResponseDto })
  stop(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Body() _body: ChargingStopDto) { return this.charging.stop(request.auth!.userId, id); }

  @Get('sessions') @ApiOperation({ summary: 'My persisted charging sessions' })
  @ApiDataResponse(ChargingSessionResponseDto, { array: true, paginated: true })
  @ResponseMessage('Records fetched successfully')
  list(@Req() request: AuthenticatedRequest, @Query() query: ChargingListQueryDto) {
    return this.charging.list(request.auth!.userId, query);
  }
  @Get('sessions/:id/meter-values') @ApiOperation({ summary: 'Persisted meter evidence for my session' })
  @ApiDataResponse(MeterValueResponseDto, { array: true, paginated: true })
  @ResponseMessage('Records fetched successfully')
  meterValues(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ChargingListQueryDto) {
    return this.charging.meterValues(request.auth!.userId, id, query);
  }
  @Get('sessions/:id/events') @ApiOperation({ summary: 'Persisted lifecycle events for my session' })
  @ApiDataResponse(ChargingEventResponseDto, { array: true, paginated: true })
  @ResponseMessage('Records fetched successfully')
  events(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ChargingListQueryDto) {
    return this.charging.events(request.auth!.userId, id, query);
  }
  @Sse('sessions/:id/live', { maxPendingDataLength: 64 * 1024 })
  @UseGuards(ChargingSessionOwnershipGuard)
  @SkipResponseWrap()
  @ApiOperation({ summary: 'Authenticated, bounded SSE updates from persisted session and meter evidence' })
  @ApiResponse({ status: 200, description: 'Session snapshots as text/event-stream',
    content: { 'text/event-stream': { schema: { type: 'string' } } } })
  live(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @SseSignal() signal: AbortSignal) {
    return this.charging.live(request.auth!.userId, id,
      request.headers.authorization!.slice(7), signal);
  }
  @Get('sessions/:id/summary') @ApiOperation({ summary: 'Physical session summary and separate payment state' })
  @ApiDataResponse(ChargingSummaryResponseDto)
  summary(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.charging.summary(request.auth!.userId, id);
  }
  @Get('sessions/:id') @ApiOperation({ summary: 'My charging session' })
  @ApiDataResponse(ChargingSessionResponseDto)
  get(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.charging.get(request.auth!.userId, id);
  }
}
