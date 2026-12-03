import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiDataResponse, ResponseMessage } from '../../common/api-response.js';
import { Public } from '../../common/public.decorator.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { AvailabilityResponseDto, ChargerResponseDto, CompatibilityQueryDto, CompatibilityResponseDto, ConnectorResponseDto, EvseResponseDto, FavoriteStationDto, FavoriteStatusDto, FavoritesQueryDto,
  NearbyQueryDto, StationDetailDto, StationListQueryDto, StationResponseDto, TariffReadResponseDto, StationTariffQueryDto } from './stations.dto.js';
import { StationsService } from './stations.service.js';

@ApiTags('stations') @Controller({ path: 'stations', version: '1' })
export class StationsController {
  constructor(@Inject(StationsService) private readonly stations: StationsService) {}

  @Get('nearby') @Public() @ApiOperation({ summary: 'Public stations within a bounded geographic radius' })
  @ApiDataResponse(StationResponseDto, { array: true, paginated: true }) @ResponseMessage('Records fetched successfully')
  nearby(@Query() query: NearbyQueryDto) { return this.stations.list(query, query); }

  @Get('favorites') @ApiBearerAuth() @ApiOperation({ summary: 'My favorite public stations' })
  @ApiDataResponse(StationResponseDto, { array: true, paginated: true }) @ResponseMessage('Records fetched successfully')
  favorites(@Req() request: AuthenticatedRequest, @Query() query: FavoritesQueryDto) {
    return this.stations.favorites(request.auth!.userId, query.page, query.limit);
  }

  @Get() @Public() @ApiOperation({ summary: 'Search public stations' })
  @ApiDataResponse(StationResponseDto, { array: true, paginated: true }) @ResponseMessage('Records fetched successfully')
  list(@Query() query: StationListQueryDto) { return this.stations.list(query); }

  @Get(':id') @Public() @ApiOperation({ summary: 'Public station details',
    security: [{}, { bearer: [] }] }) @ApiDataResponse(StationDetailDto)
  detail(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') authorization?: string) {
    return this.stations.detail(id, authorization);
  }

  @Get(':id/chargers') @Public() @ApiOperation({ summary: 'Public station chargers, EVSEs and connectors' })
  @ApiDataResponse(ChargerResponseDto, { array: true })
  chargers(@Param('id', ParseUUIDPipe) id: string) { return this.stations.chargers(id); }

  @Get(':id/connectors') @Public() @ApiOperation({ summary: 'Public station connector details' })
  @ApiDataResponse(ConnectorResponseDto, { array: true })
  async connectors(@Param('id', ParseUUIDPipe) id: string) {
    const chargers = await this.stations.chargers(id);
    return chargers.flatMap((device) => device.evses.flatMap((evse) =>
      evse.connectors.map((connector) => ({ ...connector, evseId: evse.id, chargingDeviceId: device.id }))));
  }

  @Get(':id/evses') @Public() @ApiOperation({ summary: 'Public station EVSEs and recorded connectors' })
  @ApiDataResponse(EvseResponseDto, { array: true })
  async evses(@Param('id', ParseUUIDPipe) id: string) {
    const chargers = await this.stations.chargers(id);
    return chargers.flatMap((device) => device.evses.map((evse) => ({
      ...evse, chargingDeviceId: device.id, connectionStatus: device.connectionStatus,
    })));
  }

  @Get(':id/compatibility') @ApiBearerAuth()
  @ApiOperation({ summary: 'Advisory match against user-declared vehicle connectors' })
  @ApiDataResponse(CompatibilityResponseDto)
  compatibility(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Query() query: CompatibilityQueryDto) {
    return this.stations.compatibility(request.auth!.userId, id, query.vehicleId);
  }

  @Get(':id/availability') @Public() @ApiOperation({ summary: 'Current recorded station availability' })
  @ApiDataResponse(AvailabilityResponseDto)
  availability(@Param('id', ParseUUIDPipe) id: string) { return this.stations.availability(id); }

  @Get(':id/tariffs') @Public() @ApiOperation({ summary: 'Current public tariff unit components' })
  @ApiDataResponse(TariffReadResponseDto, { array: true })
  tariffs(@Param('id', ParseUUIDPipe) id: string, @Query() query: StationTariffQueryDto) {
    return this.stations.tariffs(id, query.connectorId);
  }

  @Post(':id/favorite') @ApiBearerAuth() @ApiOperation({ summary: 'Add a public station to my favorites' })
  @ApiDataResponse(FavoriteStatusDto, { status: 201 })
  addFavorite(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.stations.addFavorite(request.auth!.userId, id);
  }

  @Delete(':id/favorite') @HttpCode(HttpStatus.OK) @ApiBearerAuth()
  @ApiOperation({ summary: 'Remove a station from my favorites' }) @ApiDataResponse(FavoriteStatusDto)
  removeFavorite(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.stations.removeFavorite(request.auth!.userId, id);
  }
}

@ApiTags('tariffs') @Controller({ path: 'tariffs', version: '1' })
export class PublicTariffsController {
  constructor(@Inject(StationsService) private readonly stations: StationsService) {}
  @Get(':id') @Public() @ApiOperation({ summary: 'Currently applicable public tariff' })
  @ApiDataResponse(TariffReadResponseDto)
  tariff(@Param('id', ParseUUIDPipe) id: string) { return this.stations.tariff(id); }
}

@ApiTags('chargers') @Controller({ path: 'chargers', version: '1' })
export class PublicChargersController {
  constructor(@Inject(StationsService) private readonly stations: StationsService) {}
  @Get(':id/status') @Public() @ApiOperation({ summary: 'Current recorded charger status' })
  @ApiDataResponse(ChargerResponseDto)
  status(@Param('id', ParseUUIDPipe) id: string) { return this.stations.chargerStatus(id); }
}

@ApiTags('favorites') @ApiBearerAuth() @Controller({ path: 'users/me/favorites', version: '1' })
export class UserFavoritesController {
  constructor(@Inject(StationsService) private readonly stations: StationsService) {}
  @Get() @ApiDataResponse(StationResponseDto, { array: true, paginated: true })
  list(@Req() request: AuthenticatedRequest, @Query() query: FavoritesQueryDto) {
    return this.stations.favorites(request.auth!.userId, query.page, query.limit);
  }
  @Post() @ApiDataResponse(FavoriteStatusDto, { status: 201 })
  add(@Req() request: AuthenticatedRequest, @Body() body: FavoriteStationDto) {
    return this.stations.addFavorite(request.auth!.userId, body.stationId);
  }
  @Delete(':stationId') @HttpCode(HttpStatus.OK) @ApiDataResponse(FavoriteStatusDto)
  remove(@Req() request: AuthenticatedRequest, @Param('stationId', ParseUUIDPipe) stationId: string) {
    return this.stations.removeFavorite(request.auth!.userId, stationId);
  }
}
