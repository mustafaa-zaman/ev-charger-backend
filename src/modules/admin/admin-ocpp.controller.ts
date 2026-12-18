import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiHeader, ApiTags } from '@nestjs/swagger';
import { ApiStandardResponse } from '../../common/api-response.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { operatorBodySchema, type OperatorKind } from '../ocpp/ocpp-operator-commands.js';
import { OcppOperatorService, reconcileCredentialInput, reconcileFirmwareInput } from '../ocpp/ocpp-operator.service.js';
import { AdminAccessGuard } from './admin-access.guard.js';

const bodySchema=(kind:OperatorKind|'PROFILE_NEXT_START')=>
  ApiBody({schema:operatorBodySchema(kind)} as Parameters<typeof ApiBody>[0]);

@ApiTags('platform-admin')
@ApiBearerAuth()
@ApiStandardResponse()
@UseGuards(AdminAccessGuard)
@Controller({path:'admin/chargers/:id/operations',version:'1'})
export class AdminOcppController {
  constructor(private readonly operator:OcppOperatorService){}

  @Get(':operationId')
  status(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Param('operationId',ParseUUIDPipe) operationId:string){
    return this.operator.status(r.auth!.userId,id,operationId);
  }

  @Get('certificate-requests/latest')
  certificateRequest(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string){
    return this.operator.certificateRequest(r.auth!.userId,id);
  }

  @Post(':operationId/reconcile-firmware')
  @ApiBody({schema:reconcileFirmwareInput.toJSONSchema()} as Parameters<typeof ApiBody>[0])
  reconcileFirmware(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Param('operationId',ParseUUIDPipe) operationId:string,@Body() body:unknown){
    return this.operator.reconcile(r.auth!.userId,id,operationId,'FIRMWARE',body);
  }

  @Post(':operationId/reconcile-credential')
  @ApiBody({schema:reconcileCredentialInput.toJSONSchema()} as Parameters<typeof ApiBody>[0])
  reconcileCredential(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Param('operationId',ParseUUIDPipe) operationId:string,@Body() body:unknown){
    return this.operator.reconcile(r.auth!.userId,id,operationId,'ROTATE',body);
  }

  @Post('certificates/deliver-signed')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('CERT_SIGNED')
  deliverCertificate(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'CERT_SIGNED',key,body);
  }

  @Post('diagnostics')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('DIAGNOSTICS')
  diagnostics(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'DIAGNOSTICS',key,body);
  }

  @Post('credential-rotation')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('ROTATE')
  rotate(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'ROTATE',key,body??{});
  }

  @Post('signed-firmware')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('FIRMWARE')
  firmware(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'FIRMWARE',key,body??{});
  }

  @Post('certificates/install')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('CERT_INSTALL')
  installCertificate(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'CERT_INSTALL',key,body??{});
  }

  @Post('certificates/list')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('CERT_LIST')
  listCertificates(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'CERT_LIST',key,body??{});
  }

  @Post('certificates/delete')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('CERT_DELETE')
  deleteCertificate(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'CERT_DELETE',key,body??{});
  }

  @Post('secure-log')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('LOG')
  secureLog(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'LOG',key,body??{});
  }

  @Post('configuration/read')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('CONFIG_READ')
  readConfiguration(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'CONFIG_READ',key,body??{});
  }

  @Post('configuration/write')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('CONFIG_WRITE')
  writeConfiguration(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'CONFIG_WRITE',key,body??{});
  }

  @Post('availability')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('AVAILABILITY')
  availability(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'AVAILABILITY',key,body??{});
  }

  @Post('reset')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('RESET')
  reset(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'RESET',key,body??{});
  }

  @Post('unlock')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('UNLOCK')
  unlock(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'UNLOCK',key,body??{});
  }

  @Post('trigger')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('TRIGGER')
  trigger(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'TRIGGER',key,body??{});
  }

  @Post('clear-cache')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('CLEAR_CACHE')
  clearCache(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'CLEAR_CACHE',key,body??{});
  }

  @Post('customer-information')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('CUSTOMER_INFO')
  customerInformation(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'CUSTOMER_INFO',key,body??{});
  }

  @Post('local-authorization/version')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('LOCAL_LIST_VERSION')
  localListVersion(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'LOCAL_LIST_VERSION',key,body??{});
  }

  @Post('local-authorization/send')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('SEND_LOCAL_LIST')
  sendLocalList(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'SEND_LOCAL_LIST',key,body??{});
  }

  @Post('network-profile')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('SET_NETWORK_PROFILE')
  setNetworkProfile(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'SET_NETWORK_PROFILE',key,body??{});
  }

  @Post('charging-profiles/set')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('PROFILE_SET')
  setProfile(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'PROFILE_SET',key,body??{});
  }

  @Post('charging-profiles/transaction')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('PROFILE_TX')
  transactionProfile(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'PROFILE_TX',key,body);
  }

  @Post('charging-profiles/next-start')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('PROFILE_NEXT_START')
  nextStartProfile(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.stageStartProfile(r.auth!.userId,id,key,body);
  }

  @Post('charging-profiles/clear')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('PROFILE_CLEAR')
  clearProfile(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'PROFILE_CLEAR',key,body??{});
  }

  @Post('charging-profiles/composite')
  @ApiHeader({name:'Idempotency-Key',required:true})
  @bodySchema('COMPOSITE')
  composite(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Headers('idempotency-key') key:string|undefined,@Body() body:unknown){
    return this.operator.enqueue(r.auth!.userId,id,'COMPOSITE',key,body??{});
  }
}
