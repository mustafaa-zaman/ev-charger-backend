import { Body, Controller, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { ChargingStopDto, ChargingStartDto } from '../charging/charging.dto.js';
import { OcppCustomerStartService } from './ocpp-customer-start.service.js';
import { OcppCustomerStopService } from './ocpp-customer-stop.service.js';
import { ApiErrorResponseDto } from '../../common/api-response.js';

@ApiTags('charging')
@ApiBearerAuth()
@Controller({path:'charging',version:'1'})
export class OcppCustomerStopController {
  constructor(private readonly stops: OcppCustomerStopService,
    private readonly starts: OcppCustomerStartService) {}

  @Post('sessions/start')
  @ApiOperation({summary:'Request approved non-billable pilot charging (disabled unless operator opt-in)'})
  @ApiResponse({status:503,type:ApiErrorResponseDto})
  start(@Req() request:AuthenticatedRequest,@Body() body:ChargingStartDto) {
    return this.starts.requestStart(request.auth!.userId,body);
  }


  @Post('sessions/:id/stop')
  @ApiOperation({summary:'Durably request remote stop for owned physical session (disabled until certified host enabled)'})
  @ApiResponse({status:503,type:ApiErrorResponseDto})
  stop(@Req() request:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,
    @Body() body:ChargingStopDto) {
    return this.stops.requestStop(request.auth!.userId,id,body.idempotencyKey);
  }
}
