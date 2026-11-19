import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiDataResponse, ApiStandardResponse, ResponseMessage } from '../../common/api-response.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { CreateVehicleDto, UpdateVehicleDto, VehicleDefaultDto, VehicleListQueryDto, VehicleResponseDto } from './vehicles.dto.js';
import { VehiclesService } from './vehicles.service.js';

@ApiTags('vehicles') @ApiBearerAuth()
@Controller({ path: 'vehicles', version: '1' })
export class VehiclesController {
  constructor(@Inject(VehiclesService) private readonly vehicles: VehiclesService) {}
  @Get() @ApiOperation({ summary: 'List my active vehicles' })
  @ApiDataResponse(VehicleResponseDto, { array: true, paginated: true }) @ResponseMessage('Records fetched successfully')
  list(@Req() request: AuthenticatedRequest, @Query() query: VehicleListQueryDto) {
    return this.vehicles.list(request.auth!.userId, query);
  }
  @Post() @ApiOperation({ summary: 'Add my vehicle' }) @ApiDataResponse(VehicleResponseDto, { status: 201 })
  create(@Req() request: AuthenticatedRequest, @Body() body: CreateVehicleDto) {
    return this.vehicles.create(request.auth!.userId, body);
  }
  @Get(':id') @ApiOperation({ summary: 'Get my vehicle' }) @ApiDataResponse(VehicleResponseDto)
  get(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.vehicles.get(request.auth!.userId, id);
  }
  @Patch(':id') @ApiOperation({ summary: 'Update my vehicle' }) @ApiDataResponse(VehicleResponseDto)
  update(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateVehicleDto) {
    return this.vehicles.update(request.auth!.userId, id, body);
  }
  @Delete(':id') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Remove my vehicle from active list' }) @ApiStandardResponse()
  async remove(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    await this.vehicles.remove(request.auth!.userId, id);
  }
  @Patch(':id/default') @ApiOperation({ summary: 'Set or unset my default vehicle' }) @ApiDataResponse(VehicleResponseDto)
  setDefault(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: VehicleDefaultDto) {
    return this.vehicles.setDefault(request.auth!.userId, id, body.isDefault);
  }
}
