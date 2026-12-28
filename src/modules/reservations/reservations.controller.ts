import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiDataResponse, ApiErrorResponseDto, ResponseMessage } from '../../common/api-response.js';
import { Public } from '../../common/public.decorator.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { CreateReservationDto, ReservationCancelResponseDto, ReservationListQueryDto, ReservationResponseDto,
  ReservationSlotsQueryDto, ReservationSlotsResponseDto } from './reservations.dto.js';
import { ReservationsService } from './reservations.service.js';

@ApiTags('reservations') @Controller({ path: 'stations/:stationId/reservation-slots', version: '1' })
export class ReservationSlotsController {
  constructor(@Inject(ReservationsService) private readonly reservations: ReservationsService) {}
  @Get() @Public() @ApiOperation({ summary: 'Actual reservation slots from charger status, station hours and booking policy' })
  @ApiDataResponse(ReservationSlotsResponseDto)
  slots(@Param('stationId', ParseUUIDPipe) stationId: string, @Query() query: ReservationSlotsQueryDto) {
    return this.reservations.slots(stationId,query.date);
  }
}
@ApiTags('reservations') @ApiBearerAuth() @Controller({ path: 'reservations', version: '1' })
export class ReservationsController {
  constructor(@Inject(ReservationsService) private readonly reservations: ReservationsService) {}
  @Post() @ApiOperation({ summary: 'Request hardware-backed reservation; PENDING until ReserveNow accepted' })
  @ApiDataResponse(ReservationResponseDto, { status: 201 })
  @ApiResponse({ status: 503, type: ApiErrorResponseDto })
  create(@Req() request: AuthenticatedRequest, @Body() body: CreateReservationDto) {
    return this.reservations.create(request.auth!.userId,body);
  }
  @Get() @ApiOperation({ summary: 'My recorded reservations' })
  @ApiDataResponse(ReservationResponseDto, { array: true, paginated: true })
  @ResponseMessage('Records fetched successfully')
  list(@Req() request: AuthenticatedRequest, @Query() query: ReservationListQueryDto) {
    return this.reservations.list(request.auth!.userId, query);
  }
  @Get('notifications')
  @ApiOperation({ summary: 'My reservation confirmations, reminders, cancellations and expiry notices' })
  notifications(@Req() request:AuthenticatedRequest) {
    return this.reservations.notifications(request.auth!.userId);
  }
  @Get(':id') @ApiOperation({ summary: 'My reservation' }) @ApiDataResponse(ReservationResponseDto)
  get(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.reservations.get(request.auth!.userId, id);
  }
  @Get(':id/events')
  @ApiOperation({summary:'My reservation status history, charger decisions and reminder events'})
  history(@Req() request:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string){
    return this.reservations.history(request.auth!.userId,id);
  }
  @Post(':id/cancel') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel owned reservation through durable OCPP CancelReservation' })
  @ApiDataResponse(ReservationCancelResponseDto)
  @ApiResponse({ status: 503, type: ApiErrorResponseDto })
  cancel(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.reservations.cancel(request.auth!.userId, id);
  }
}
