import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiDataResponse, ApiErrorResponseDto, ResponseMessage } from '../../common/api-response.js';
import { Public } from '../../common/public.decorator.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { CreateReservationDto, ReservationListQueryDto, ReservationResponseDto,
  ReservationSlotsQueryDto, ReservationSlotsResponseDto } from './reservations.dto.js';
import { ReservationsService } from './reservations.service.js';

@ApiTags('reservations') @Controller({ path: 'stations/:stationId/reservation-slots', version: '1' })
export class ReservationSlotsController {
  constructor(@Inject(ReservationsService) private readonly reservations: ReservationsService) {}
  @Get() @Public() @ApiOperation({ summary: 'Current reservation capability (no unverified slots)' })
  @ApiDataResponse(ReservationSlotsResponseDto)
  slots(@Param('stationId', ParseUUIDPipe) stationId: string, @Query() _query: ReservationSlotsQueryDto) {
    return this.reservations.slots(stationId);
  }
}
@ApiTags('reservations') @ApiBearerAuth() @Controller({ path: 'reservations', version: '1' })
export class ReservationsController {
  constructor(@Inject(ReservationsService) private readonly reservations: ReservationsService) {}
  @Post() @ApiOperation({ summary: 'Unavailable until hardware reservation is integrated' })
  @ApiResponse({ status: 503, type: ApiErrorResponseDto })
  create(@Body() _body: CreateReservationDto) { return this.reservations.create(); }
  @Get() @ApiOperation({ summary: 'My recorded reservations' })
  @ApiDataResponse(ReservationResponseDto, { array: true, paginated: true })
  @ResponseMessage('Records fetched successfully')
  list(@Req() request: AuthenticatedRequest, @Query() query: ReservationListQueryDto) {
    return this.reservations.list(request.auth!.userId, query);
  }
  @Get(':id') @ApiOperation({ summary: 'My reservation' }) @ApiDataResponse(ReservationResponseDto)
  get(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.reservations.get(request.auth!.userId, id);
  }
  @Post(':id/cancel') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Unavailable until hardware cancellation and fee effects are integrated' })
  @ApiResponse({ status: 503, type: ApiErrorResponseDto })
  cancel(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.reservations.cancel(request.auth!.userId, id);
  }
}
