import { Body, Controller, Delete, Get, Header, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiDataResponse, ApiErrorResponseDto, ApiStandardResponse, ResponseMessage } from '../../common/api-response.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { AdminListQueryDto, AdminPagedQueryDto, AdminStatusQueryDto,
  AdminOrganizationQueryDto, AdminQrListQueryDto, AdminClosureListQueryDto, AdminConnectorSpecResponseDto,
  AdminConnectorCreateResponseDto,ManagementStationDetailResponseDto,
  AdminChargerMetadataResponseDto,AdminCapabilitiesResponseDto,AdminQrMetadataResponseDto,
  AdminClosureResponseDto,AdminClosureDeleteResponseDto,
  AdminPaymentDetailResponseDto,AdminInvoiceDetailResponseDto,
  AdminOrganizationStatusDto, AdminReviewStatusDto,
  AdminStationStatusDto, AdminReservationPolicyDto, AdminSupportMessageDto, AdminTicketStatusDto,
  AdminUserStatusDto } from './admin.dto.js';
import { AdminPendingStartResolutionDto } from './admin.dto.js';
import { OcppPendingStartService } from '../ocpp/ocpp-pending-start.service.js';
import { AdminReadService } from './admin-read.service.js';
import { AdminActionsService } from './admin-actions.service.js';
import { AdminAccessGuard } from './admin-access.guard.js';
import { AdminConfigurationService } from './admin-configuration.service.js';
import { BillingSettingsResponseDto } from '../charging/billing-settings-response.dto.js';
import { AdminOrganizationCreateDto, AdminFirstOrganizationOwnerDto, AdminOrganizationSettingsDto,
  AdminOrganizationVerificationDto,
  AdminStationCreateDto, AdminStationUpdateDto, AdminStationHourDto,
  AdminStationClosureDto, AdminStationClosureUpdateDto, AdminChargerCreateDto, AdminChargerMetadataDto,
  AdminChargerCredentialDto, AdminHardwareCapabilityDto,
  AdminEvseCreateDto, AdminConnectorCreateDto, AdminConnectorUpdateDto, AdminQrIssueDto,
  AdminTariffCreateDto, AdminTariffAssignmentDto, AdminTariffUpdateDto,
  AdminTariffStatusDto, AdminTariffAssignmentUpdateDto, AdminBillingSettingsDto,
  AdminPlatformSettingsCreateDto, AdminPlatformSettingsDto } from './admin-config.dto.js';
import { StaffControlsService } from './staff-controls.service.js';
import { StaffActionDto, StaffStopDto, StaffStopResponseDto,
  StaffCancelResponseDto, StaffForceCloseResponseDto } from './staff-controls.dto.js';

@ApiTags('platform-admin')
@ApiBearerAuth()
@ApiStandardResponse()
@ApiResponse({status:403,description:'Super Admin access required',type:ApiErrorResponseDto})
@ApiResponse({status:404,description:'Resource not found',type:ApiErrorResponseDto})
@ApiResponse({status:409,description:'Resource or state conflict',type:ApiErrorResponseDto})
@UseGuards(AdminAccessGuard)
@Controller({ path: 'admin', version: '1' })
export class AdminController {
  constructor(private readonly reads: AdminReadService,
    private readonly actions: AdminActionsService,
    private readonly configuration: AdminConfigurationService,
    private readonly pendingStarts: OcppPendingStartService,
    private readonly staffControls:StaffControlsService) {}
  private actor(request: AuthenticatedRequest) { return request.auth!.userId; }

  @Post('charging/sessions/:id/stop') @ApiDataResponse(StaffStopResponseDto,{status:201})
  @ApiOperation({summary:'Request a verified remote Stop with an operator reason'})
  staffStop(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Body() body:StaffStopDto){
    return this.staffControls.remoteStop(this.actor(r),id,body.idempotencyKey,body.reason);
  }
  @Post('reservations/:id/cancel') @ApiDataResponse(StaffCancelResponseDto,{status:201})
  @ApiOperation({summary:'Cancel a booking and waive its remaining fee'})
  staffCancel(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Body() body:StaffActionDto){
    return this.staffControls.cancelReservation(this.actor(r),id,body.reason);
  }
  @Post('charging/sessions/:id/force-close') @ApiDataResponse(StaffForceCloseResponseDto,{status:201})
  @ApiOperation({summary:'Fail a stuck session using disconnection or fresh Available evidence'})
  staffForceClose(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Body() body:StaffActionDto){
    return this.staffControls.forceClose(this.actor(r),id,body.reason);
  }

  @Get('dashboard') @ApiOperation({ summary: 'Actual platform dashboard counts and recent sessions' })
  dashboard(@Req() r: AuthenticatedRequest) { return this.reads.dashboard(this.actor(r)); }
  @Get('stats') stats(@Req() r: AuthenticatedRequest) { return this.reads.stats(this.actor(r)); }
  @Get('ocpp/operations') @ApiOperation({ summary: 'Restricted OCPP gateway and recovery counters' })
  ocppOperations(@Req() r: AuthenticatedRequest) { return this.reads.ocppOperations(this.actor(r)); }
  @Get('reports') reports(@Req() r: AuthenticatedRequest) { return this.reads.reports(this.actor(r)); }
  @Get('reports/charging') reportCharging(@Req() r: AuthenticatedRequest) { return this.reads.reportCharging(this.actor(r)); }
  @Get('reports/stations') reportStations(@Req() r: AuthenticatedRequest) { return this.reads.reportStations(this.actor(r)); }
  @Get('reports/revenue') reportRevenue(@Req() r: AuthenticatedRequest) { return this.reads.reportRevenue(this.actor(r)); }

  @Get('users') @ResponseMessage('Records fetched successfully')
  users(@Req() r: AuthenticatedRequest, @Query() q: AdminStatusQueryDto) { return this.reads.users(this.actor(r), q); }
  @Get('users/:id') user(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.reads.user(this.actor(r), id); }
  @Patch('users/:id/status') userStatus(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AdminUserStatusDto) { return this.actions.userStatus(this.actor(r), id, body.status); }

  @Post('organizations')
  @ApiOperation({summary:'Create organization in PENDING state with secure defaults; verify before activation'})
  createOrganization(@Req() r:AuthenticatedRequest,
    @Body() b:AdminOrganizationCreateDto){
    return this.configuration.createOrganization(this.actor(r),b);
  }
  @Post('organizations/:id/owner')
  @ApiOperation({summary:'Assign the first verified organization owner'})
  assignFirstOwner(@Req() r:AuthenticatedRequest, @Param('id',ParseUUIDPipe) id:string,
    @Body() b:AdminFirstOrganizationOwnerDto){
    return this.configuration.assignFirstOwner(this.actor(r),id,b.userId);
  }
  @Patch('organizations/:id/verify')
  verifyOrganization(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,
    @Body() b:AdminOrganizationVerificationDto){
    return this.configuration.verifyOrganization(this.actor(r),id,b);
  }
  @Patch('organizations/:id/settings')
  updateSettings(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,
    @Body() b:AdminOrganizationSettingsDto){
    return this.configuration.settings(this.actor(r),id,b);
  }
  @Post('stations')
  createStation(@Req() r:AuthenticatedRequest,
    @Body() b:AdminStationCreateDto){
    return this.configuration.createStation(this.actor(r),b);
  }
  @Patch('stations/:id')
  updateStation(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,
    @Body() b:AdminStationUpdateDto){
    return this.configuration.updateStation(this.actor(r),id,b);
  }
  @Post('stations/:id/hours')
  addStationHours(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,
    @Body() b:AdminStationHourDto){
    return this.configuration.setStationHour(this.actor(r),id,b);
  }
  @Post('stations/:id/closures')
  addClosure(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,
    @Body() b:AdminStationClosureDto){
    return this.configuration.addClosure(this.actor(r),id,b);
  }
  @Get('stations/:id/closures')
  @ApiOperation({summary:'List persisted station closures'})
  @ApiDataResponse(AdminClosureResponseDto,{array:true,paginated:true})
  stationClosures(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,@Query() q:AdminClosureListQueryDto){
    return this.configuration.closures(this.actor(r),id,q);
  }
  @Patch('stations/:id/closures/:closureId')
  @ApiOperation({summary:'Edit a future or active station closure after reservation conflict check'})
  @ApiDataResponse(AdminClosureResponseDto)
  updateClosure(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Param('closureId',ParseUUIDPipe) closureId:string,
    @Body() b:AdminStationClosureUpdateDto){
    return this.configuration.updateClosure(this.actor(r),id,closureId,b);
  }
  @Delete('stations/:id/closures/:closureId')
  @ApiOperation({summary:'Delete a future closure or end an active closure early'})
  @ApiDataResponse(AdminClosureDeleteResponseDto)
  deleteClosure(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Param('closureId',ParseUUIDPipe) closureId:string){
    return this.configuration.deleteClosure(this.actor(r),id,closureId);
  }
  @Post('chargers')
  @Header('Cache-Control','no-store')
  provisionCharger(@Req() r:AuthenticatedRequest,
    @Body() b:AdminChargerCreateDto){
    return this.configuration.provisionCharger(this.actor(r),b);
  }
  @Patch('chargers/:id')
  @ApiOperation({summary:'Update safe charger manufacturer and model metadata'})
  @ApiDataResponse(AdminChargerMetadataResponseDto)
  updateChargerMetadata(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,@Body() b:AdminChargerMetadataDto){
    return this.configuration.updateChargerMetadata(this.actor(r),id,b);
  }
  @Post('chargers/:id/credentials')
  @Header('Cache-Control','no-store')
  provisionCredential(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Body() b:AdminChargerCredentialDto){
    return this.configuration.provisionCredential(this.actor(r),id,b);
  }
  @Get('chargers/:id/credentials')
  @Header('Cache-Control','no-store')
  credentials(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string){
    return this.configuration.credentials(this.actor(r),id);
  }
  @Post('chargers/:id/credentials/:credentialId/rotate')
  @Header('Cache-Control','no-store')
  rotateCredential(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Param('credentialId',ParseUUIDPipe) credentialId:string,@Body() b:AdminChargerCredentialDto){
    return this.configuration.rotateCredential(this.actor(r),id,credentialId,b);
  }
  @Post('chargers/:id/credentials/:credentialId/revoke')
  revokeCredential(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string,
    @Param('credentialId',ParseUUIDPipe) credentialId:string){
    return this.configuration.revokeCredential(this.actor(r),id,credentialId);
  }
  @Post('chargers/:id/commission')
  commissionCharger(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string){
    return this.configuration.commissionCharger(this.actor(r),id);
  }
  @Post('chargers/:id/decommission')
  decommissionCharger(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string){
    return this.configuration.decommissionCharger(this.actor(r),id);
  }
  @Post('chargers/:id/capabilities')
  verifyCapability(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,
    @Body() b:AdminHardwareCapabilityDto){
    return this.configuration.capability(this.actor(r),id,b);
  }
  @Get('chargers/:id/capabilities')
  @ApiOperation({summary:'Read persisted verified and unverified charger capabilities'})
  @ApiDataResponse(AdminCapabilitiesResponseDto)
  chargerCapabilities(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string){
    return this.reads.chargerCapabilities(this.actor(r),id);
  }
  @Post('chargers/:id/evses')
  provisionEvse(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,
    @Body() b:AdminEvseCreateDto){
    return this.configuration.addEvse(this.actor(r),id,b);
  }
  @Post('chargers/:id/connectors')
  @ApiOperation({summary:'Provision physical connector with optional saved power rating'})
  @ApiDataResponse(AdminConnectorCreateResponseDto,{status:201})
  provisionConnector(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,
    @Body() b:AdminConnectorCreateDto){
    return this.configuration.addConnector(this.actor(r),id,b);
  }
  @Patch('chargers/:id/connectors/:connectorId')
  @ApiOperation({summary:'Edit connector specification when no physical work is active'})
  @ApiDataResponse(AdminConnectorSpecResponseDto)
  updateConnector(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,
    @Param('connectorId',ParseUUIDPipe) connectorId:string,
    @Body() b:AdminConnectorUpdateDto){
    return this.configuration.updateConnector(this.actor(r),id,connectorId,b);
  }
  @Get('qr')
  @ApiOperation({summary:'List QR metadata without stored hashes or one-time tokens'})
  @ApiDataResponse(AdminQrMetadataResponseDto,{array:true,paginated:true})
  qrCodes(@Req() r:AuthenticatedRequest,@Query() q:AdminQrListQueryDto){
    return this.reads.qrCodes(this.actor(r),q);
  }
  @Get('qr/:id')
  @ApiOperation({summary:'Read QR metadata without stored hashes or one-time tokens'})
  @ApiDataResponse(AdminQrMetadataResponseDto)
  qrCode(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string){
    return this.reads.qrCode(this.actor(r),id);
  }
  @Post('qr')
  issueQr(@Req() r:AuthenticatedRequest,@Body() b:AdminQrIssueDto){
    return this.configuration.issueQr(this.actor(r),b);
  }
  @Post('qr/:id/rotate')
  @ApiOperation({summary:'Atomically revoke old QR and issue a new one-time code'})
  rotateQr(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string){
    return this.configuration.rotateQr(this.actor(r),id);
  }
  @Post('qr/:id/revoke')
  revokeQr(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string){
    return this.configuration.revokeQr(this.actor(r),id);
  }
  @Post('tariffs')
  createEnergyTariff(@Req() r:AuthenticatedRequest,
    @Body() b:AdminTariffCreateDto){
    return this.configuration.createEnergyTariff(this.actor(r),b);
  }
  @Post('tariffs/assignments')
  assignTariff(@Req() r:AuthenticatedRequest,
    @Body() b:AdminTariffAssignmentDto){
    return this.configuration.assignTariff(this.actor(r),b);
  }
  @Get('tariffs') @ResponseMessage('Records fetched successfully')
  tariffs(@Req() r:AuthenticatedRequest,@Query() q:AdminListQueryDto){
    return this.reads.tariffs(this.actor(r),q);
  }
  @Get('tariffs/assignments') @ResponseMessage('Records fetched successfully')
  tariffAssignments(@Req() r:AuthenticatedRequest,@Query() q:AdminOrganizationQueryDto){
    return this.reads.tariffAssignments(this.actor(r),q);
  }
  @Patch('tariffs/assignments/:id')
  updateTariffAssignment(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,@Body() b:AdminTariffAssignmentUpdateDto){
    return this.configuration.updateAssignment(this.actor(r),id,b);
  }
  @Delete('tariffs/assignments/:id')
  removeTariffAssignment(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string){
    return this.configuration.deleteAssignment(this.actor(r),id);
  }
  @Get('tariffs/:id') tariff(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string){return this.reads.tariff(this.actor(r),id);}
  @Patch('tariffs/:id') updateTariff(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,@Body() b:AdminTariffUpdateDto){
    return this.configuration.updateTariff(this.actor(r),id,b);
  }
  @Patch('tariffs/:id/status') tariffStatus(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,@Body() b:AdminTariffStatusDto){
    return this.configuration.tariffStatus(this.actor(r),id,b.status);
  }
  @Get('organizations/:id/billing-settings') @ApiDataResponse(BillingSettingsResponseDto)
  organizationBilling(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string){return this.reads.organizationBilling(this.actor(r),id);}
  @Patch('organizations/:id/billing-settings') @ApiDataResponse(BillingSettingsResponseDto)
  updateOrganizationBilling(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,@Body() b:AdminBillingSettingsDto){
    return this.configuration.billing(this.actor(r),id,b);
  }
  @Get('platform-settings') @ResponseMessage('Records fetched successfully')
  platformSettings(@Req() r:AuthenticatedRequest,@Query() q:AdminPagedQueryDto){
    return this.reads.platformSettings(this.actor(r),q);
  }
  @Post('platform-settings') createPlatformSettings(@Req() r:AuthenticatedRequest,
    @Body() b:AdminPlatformSettingsCreateDto){
    return this.configuration.createPlatformSettings(this.actor(r),b);
  }
  @Get('platform-settings/:id') platformSetting(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string){return this.reads.platformSetting(this.actor(r),id);}
  @Patch('platform-settings/:id') updatePlatformSettings(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,@Body() b:AdminPlatformSettingsDto){
    return this.configuration.updatePlatformSettings(this.actor(r),id,b);
  }

  @Get('organizations') @ResponseMessage('Records fetched successfully')
  organizations(@Req() r: AuthenticatedRequest, @Query() q: AdminStatusQueryDto) { return this.reads.organizations(this.actor(r), q); }
  @Get('organizations/:id') organization(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.reads.organization(this.actor(r), id); }
  @Patch('organizations/:id/status') organizationStatus(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AdminOrganizationStatusDto) { return this.actions.organizationStatus(this.actor(r), id, body.status); }

  @Get('stations') @ResponseMessage('Records fetched successfully')
  stations(@Req() r: AuthenticatedRequest, @Query() q: AdminListQueryDto) { return this.reads.stations(this.actor(r), q); }
  @Get('stations/:id') @ApiDataResponse(ManagementStationDetailResponseDto)
  station(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.reads.station(this.actor(r), id); }
  @Patch('stations/:id/status') stationStatus(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AdminStationStatusDto) { return this.actions.stationStatus(this.actor(r), id, body.status); }
  @Get('stations/:id/reservation-policy')
  @ApiOperation({summary:'Read effective station reservation policy and organization fallback'})
  readStationReservationPolicy(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string){
    return this.reads.stationReservationPolicy(this.actor(r),id);
  }
  @Get('reservations')
  @ResponseMessage('Reservations fetched successfully')
  listReservations(@Req() r:AuthenticatedRequest,@Query() q:AdminListQueryDto){
    return this.reads.reservations(this.actor(r),q);
  }
  @Get('reservations/:id')
  @ResponseMessage('Reservation fetched successfully')
  adminReservation(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string){
    return this.reads.reservation(this.actor(r),id);
  }

  @Patch('stations/:id/reservation-policy')
  @ApiOperation({summary:'Set station-level FREE or PAID reservation policy'})
  reservationPolicy(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,
    @Body() body:AdminReservationPolicyDto){
    return this.actions.stationReservationPolicy(this.actor(r),id,body);
  }

  @Get('chargers') @ResponseMessage('Records fetched successfully')
  chargers(@Req() r: AuthenticatedRequest, @Query() q: AdminOrganizationQueryDto) { return this.reads.chargers(this.actor(r), q); }
  @Get('chargers/:id') charger(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.reads.charger(this.actor(r), id); }
  @Get('chargers/:id/status') chargerStatus(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.reads.chargerStatus(this.actor(r), id); }
  @Get('charging/sessions') @ResponseMessage('Records fetched successfully')
  chargingSessions(@Req() r: AuthenticatedRequest, @Query() q: AdminListQueryDto) { return this.reads.chargingSessions(this.actor(r), q); }
  @Get('charging/sessions/:id') chargingSession(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.reads.chargingSession(this.actor(r), id); }
  @Post('charging/sessions/:id/reconcile-pending-start')
  @ApiOperation({summary:'Resolve an uncertain unstarted command after independently verifying charger-side no-transaction evidence'})
  reconcilePendingStart(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,
    @Body() body:AdminPendingStartResolutionDto){
    return this.pendingStarts.operatorResolve(this.actor(r),id,
      body.evidenceReference,new Date(body.observedAt));
  }

  @Get('payments') @ResponseMessage('Records fetched successfully')
  payments(@Req() r: AuthenticatedRequest, @Query() q: AdminStatusQueryDto) { return this.reads.payments(this.actor(r), q); }
  @Get('payments/:id')
  @ApiOperation({summary:'Read payment and refund metadata without provider secrets'})
  @ApiDataResponse(AdminPaymentDetailResponseDto)
  payment(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string){
    return this.reads.payment(this.actor(r),id);
  }
  @Get('wallet/transactions') @ResponseMessage('Records fetched successfully')
  walletTransactions(@Req() r: AuthenticatedRequest, @Query() q: AdminStatusQueryDto) { return this.reads.walletTransactions(this.actor(r), q); }
  @Get('invoices') @ResponseMessage('Records fetched successfully')
  invoices(@Req() r: AuthenticatedRequest, @Query() q: AdminListQueryDto) { return this.reads.invoices(this.actor(r), q); }
  @Get('invoices/:id')
  @ApiOperation({summary:'Read invoice items, settlements, credits and outstanding amount'})
  @ApiDataResponse(AdminInvoiceDetailResponseDto)
  invoice(@Req() r:AuthenticatedRequest,@Param('id',ParseUUIDPipe) id:string){
    return this.reads.invoice(this.actor(r),id);
  }

  @Get('reviews') @ResponseMessage('Records fetched successfully')
  reviews(@Req() r: AuthenticatedRequest, @Query() q: AdminStatusQueryDto) { return this.reads.reviews(this.actor(r), q); }
  @Patch('reviews/:id/status') reviewStatus(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AdminReviewStatusDto) { return this.actions.reviewStatus(this.actor(r), id, body.status); }
  @Get('support/tickets') @ResponseMessage('Records fetched successfully')
  supportTickets(@Req() r: AuthenticatedRequest, @Query() q: AdminListQueryDto) { return this.reads.supportTickets(this.actor(r), q); }
  @Get('support/tickets/:id') supportTicket(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.reads.supportTicket(this.actor(r), id); }
  @Patch('support/tickets/:id') ticketStatus(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AdminTicketStatusDto) { return this.actions.ticketStatus(this.actor(r), id, body.status); }
  @Post('support/tickets/:id/messages') ticketMessage(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AdminSupportMessageDto) { return this.actions.ticketMessage(this.actor(r), id, body.message); }
  @Get('audit-logs') @ResponseMessage('Records fetched successfully')
  auditLogs(@Req() r: AuthenticatedRequest, @Query() q: AdminOrganizationQueryDto) { return this.reads.auditLogs(this.actor(r), q); }
}
