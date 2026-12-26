import { Body, Controller, Param, ParseUUIDPipe, Post, Req, SetMetadata } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AUTHENTICATE_CHARGING_STOP, type AuthenticatedRequest } from '../auth/access.guard.js';
import { ChargingStopDto, ChargingStartDto,
  ChargingStartResponseDto, ChargingStopResponseDto,
  PendingStartCancellationResponseDto } from '../charging/charging.dto.js';
import { OcppCustomerStartService } from './ocpp-customer-start.service.js';
import { OcppCustomerStopService } from './ocpp-customer-stop.service.js';
import { ApiDataResponse, ApiErrorResponseDto } from '../../common/api-response.js';
import { OcppPendingStartService } from './ocpp-pending-start.service.js';

@ApiTags('charging')
@ApiBearerAuth()
@Controller({path:'charging',version:'1'})
export class OcppCustomerStopController {
  constructor(private readonly stops: OcppCustomerStopService,
    private readonly starts: OcppCustomerStartService,
    private readonly pending: OcppPendingStartService) {}

  @Post('sessions/start')
  @ApiOperation({summary:'Start tariff-backed deferred charging (no immediate card capture)'})
  @ApiDataResponse(ChargingStartResponseDto, { status: 201 })
  @ApiResponse({status:503,type:ApiErrorResponseDto})
  start(@Req() request:AuthenticatedRequest,@Body() body:ChargingStartDto) {
    return this.starts.requestStart(request.auth!.userId,body);
  }


  @Post('sessions/:id/stop')
  @SetMetadata(AUTHENTICATE_CHARGING_STOP, true)
  @ApiOperation({summary:'Durably request remote stop for owned physical session (disabled until certified host enabled)'})
  @ApiDataResponse(ChargingStopResponseDto, { status: 201 })
  @ApiResponse({status:503,type:ApiErrorResponseDto})
  stop(@Req() request:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,
    @Body() body:ChargingStopDto) {
    return this.stops.requestStop(request.auth!.userId,id,body.idempotencyKey);
  }

  @Post('sessions/:id/cancel-pending-start')
  @ApiOperation({summary:'Cancel an unstarted request; an acknowledged charger command stays pending until charger-side no-transaction evidence is verified'})
  @ApiResponse({status:201,type:PendingStartCancellationResponseDto})
  @ApiResponse({status:409,type:ApiErrorResponseDto})
  cancelPendingStart(@Req() request:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string){
    return this.pending.cancelCustomer(request.auth!.userId,id);
  }
}
