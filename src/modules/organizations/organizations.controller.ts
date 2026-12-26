import { Body, Controller, Delete, Get, Inject, Param, ParseUUIDPipe, Patch,
  Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiDataResponse, ApiErrorResponseDto, ApiStandardResponse } from '../../common/api-response.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { OrganizationsReadService } from './organizations-read.service.js';
import { OrganizationsManageService } from './organizations-manage.service.js';
import { AdminConfigurationService } from '../admin/admin-configuration.service.js';
import { AdminActionsService } from '../admin/admin-actions.service.js';
import { AdminStationClosureDto, AdminStationClosureUpdateDto, AdminStationHourDto,
  AdminStationUpdateDto, AdminTariffAssignmentDto, AdminTariffAssignmentUpdateDto,
  AdminTariffStatusDto, AdminTariffUpdateDto } from '../admin/admin-config.dto.js';
import { AdminReservationPolicyDto, AdminSupportMessageDto,
  AdminTicketStatusDto } from '../admin/admin.dto.js';
import { AdminClosureResponseDto, AdminClosureDeleteResponseDto, AdminClosureListQueryDto,
  OrganizationStationDetailResponseDto } from '../admin/admin.dto.js';
import { OrganizationBillingSettingsDto, OrganizationMemberCreateDto,
  OrganizationMemberUpdateDto, OrganizationProfileUpdateDto,
  OrganizationStationAssignmentsDto, OrganizationStationCreateDto,
  OrganizationTariffCreateDto } from './organizations-manage.dto.js';
import { OrganizationListQueryDto, OrganizationReportQueryDto } from './organizations.dto.js';
import { BillingSettingsResponseDto } from '../charging/billing-settings-response.dto.js';
import { StaffControlsService } from '../admin/staff-controls.service.js';
import { StaffActionDto, StaffStopDto, StaffStopResponseDto,
  StaffCancelResponseDto, StaffForceCloseResponseDto } from '../admin/staff-controls.dto.js';

@ApiTags('organizations')
@ApiBearerAuth()
@ApiStandardResponse()
@ApiResponse({status:403,description:'Organization permission required',type:ApiErrorResponseDto})
@ApiResponse({status:404,description:'Organization resource not found',type:ApiErrorResponseDto})
@ApiResponse({status:409,description:'Resource or state conflict',type:ApiErrorResponseDto})
@Controller({ path: 'organizations/:organizationId', version: '1' })
export class OrganizationsController {
  constructor(@Inject(OrganizationsReadService) private readonly reads: OrganizationsReadService,
    @Inject(OrganizationsManageService) private readonly manage:OrganizationsManageService,
    @Inject(AdminConfigurationService) private readonly config:AdminConfigurationService,
    @Inject(AdminActionsService) private readonly actions:AdminActionsService,
    @Inject(StaffControlsService) private readonly staffControls:StaffControlsService) {}
  private actor(r: AuthenticatedRequest) { return r.auth!.userId; }
  @Post('charging/sessions/:sessionId/stop') @ApiDataResponse(StaffStopResponseDto,{status:201})
  @ApiOperation({summary:'Request remote Stop for this organization with a reason'})
  staffStop(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,
    @Param('sessionId',ParseUUIDPipe) id:string,@Body() body:StaffStopDto){
    return this.staffControls.remoteStop(this.actor(r),id,body.idempotencyKey,body.reason,org);
  }
  @Post('reservations/:reservationId/cancel') @ApiDataResponse(StaffCancelResponseDto,{status:201})
  @ApiOperation({summary:'Cancel an organization booking and waive its fee'})
  staffCancel(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,
    @Param('reservationId',ParseUUIDPipe) id:string,@Body() body:StaffActionDto){
    return this.staffControls.cancelReservation(this.actor(r),id,body.reason,org);
  }
  @Post('charging/sessions/:sessionId/force-close')
  @ApiDataResponse(StaffForceCloseResponseDto,{status:201})
  @ApiOperation({summary:'Fail a stuck organization session with verified physical safety'})
  staffForceClose(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,
    @Param('sessionId',ParseUUIDPipe) id:string,@Body() body:StaffActionDto){
    return this.staffControls.forceClose(this.actor(r),id,body.reason,org);
  }
  @Get() profile(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string) {
    return this.reads.profile(this.actor(r), org);
  }
  @Patch() updateProfile(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,@Body() body:OrganizationProfileUpdateDto){
    return this.manage.profile(this.actor(r),org,body);
  }
  @Get('billing-settings') @ApiDataResponse(BillingSettingsResponseDto)
  billing(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string) {
    return this.reads.billing(this.actor(r), org);
  }
  @Patch('billing-settings') @ApiDataResponse(BillingSettingsResponseDto)
  updateBilling(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,@Body() body:OrganizationBillingSettingsDto){
    return this.config.billing(this.actor(r),org,body,org);
  }
  @Get('dashboard') dashboard(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string) {
    return this.reads.dashboard(this.actor(r), org);
  }
  @Get('members') members(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string, @Query() q: OrganizationListQueryDto) {
    return this.reads.members(this.actor(r), org, q);
  }
  @Post('members') createMember(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,@Body() body:OrganizationMemberCreateDto){
    return this.manage.memberCreate(this.actor(r),org,body);
  }
  @Patch('members/:memberId') updateMember(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,
    @Param('memberId',ParseUUIDPipe) id:string,@Body() body:OrganizationMemberUpdateDto){
    return this.manage.memberUpdate(this.actor(r),org,id,body);
  }
  @Put('members/:memberId/stations') memberStations(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,
    @Param('memberId',ParseUUIDPipe) id:string,@Body() body:OrganizationStationAssignmentsDto){
    return this.manage.memberStations(this.actor(r),org,id,body.stationIds);
  }
  @Get('roles') roles(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string) {
    return this.reads.roles(this.actor(r), org);
  }
  @Get('stations') stations(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string, @Query() q: OrganizationListQueryDto) {
    return this.reads.stations(this.actor(r), org, q);
  }
  @Post('stations') async createStation(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,@Body() body:OrganizationStationCreateDto){
    const actor=this.actor(r),profile=await this.reads.profile(actor,org);
    return this.config.createStation(actor,{...body,organizationId:org,
      countryCode:profile.countryCode},org);
  }
  @Get('stations/:stationId') @ApiDataResponse(OrganizationStationDetailResponseDto)
  station(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('stationId', ParseUUIDPipe) id: string) {
    return this.reads.station(this.actor(r), org, id);
  }
  @Patch('stations/:stationId') updateStation(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,
    @Param('stationId',ParseUUIDPipe) id:string,@Body() body:AdminStationUpdateDto){
    return this.config.updateStation(this.actor(r),id,body,org);
  }
  @Post('stations/:stationId/hours') stationHours(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,
    @Param('stationId',ParseUUIDPipe) id:string,@Body() body:AdminStationHourDto){
    return this.config.setStationHour(this.actor(r),id,body,org);
  }
  @Post('stations/:stationId/closures') stationClosure(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,
    @Param('stationId',ParseUUIDPipe) id:string,@Body() body:AdminStationClosureDto){
    return this.config.addClosure(this.actor(r),id,body,org);
  }
  @ApiDataResponse(AdminClosureResponseDto,{array:true,paginated:true})
  @ApiOperation({summary:'List closures on a managed organization station'})
  @Get('stations/:stationId/closures') stationClosures(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,
    @Param('stationId',ParseUUIDPipe) id:string,
    @Query() q:AdminClosureListQueryDto){
    return this.config.closures(this.actor(r),id,q,org);
  }
  @ApiDataResponse(AdminClosureResponseDto)
  @ApiOperation({summary:'Edit a future or active closure on a managed organization station'})
  @Patch('stations/:stationId/closures/:closureId') updateClosure(
    @Req() r:AuthenticatedRequest,@Param('organizationId',ParseUUIDPipe) org:string,
    @Param('stationId',ParseUUIDPipe) id:string,
    @Param('closureId',ParseUUIDPipe) closureId:string,
    @Body() body:AdminStationClosureUpdateDto){
    return this.config.updateClosure(this.actor(r),id,closureId,body,org);
  }
  @ApiDataResponse(AdminClosureDeleteResponseDto)
  @ApiOperation({summary:'Delete a future closure or end an active closure early'})
  @Delete('stations/:stationId/closures/:closureId') deleteClosure(
    @Req() r:AuthenticatedRequest,@Param('organizationId',ParseUUIDPipe) org:string,
    @Param('stationId',ParseUUIDPipe) id:string,
    @Param('closureId',ParseUUIDPipe) closureId:string){
    return this.config.deleteClosure(this.actor(r),id,closureId,org);
  }
  @Get('stations/:stationId/reservation-policy') stationPolicy(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,
    @Param('stationId',ParseUUIDPipe) id:string){
    return this.manage.stationPolicy(this.actor(r),org,id);
  }
  @Patch('stations/:stationId/reservation-policy') updateStationPolicy(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,
    @Param('stationId',ParseUUIDPipe) id:string,@Body() body:AdminReservationPolicyDto){
    return this.actions.stationReservationPolicy(this.actor(r),id,body,org);
  }
  @Get('reservation-policy') defaultPolicy(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string){
    return this.manage.defaultPolicy(this.actor(r),org);
  }
  @Patch('reservation-policy') updateDefaultPolicy(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,@Body() body:AdminReservationPolicyDto){
    return this.actions.organizationReservationPolicy(this.actor(r),org,body);
  }
  @Get('chargers') chargers(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string, @Query() q: OrganizationListQueryDto) {
    return this.reads.chargers(this.actor(r), org, q);
  }
  @Get('chargers/:chargerId/status') chargerStatus(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('chargerId', ParseUUIDPipe) id: string) {
    return this.reads.chargerStatus(this.actor(r), org, id);
  }
  @Get('tariffs') tariffs(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string, @Query() q: OrganizationListQueryDto) {
    return this.reads.tariffs(this.actor(r), org, q);
  }
  @Post('tariffs') async createTariff(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,@Body() body:OrganizationTariffCreateDto){
    const actor=this.actor(r),profile=await this.reads.profile(actor,org);
    return this.config.createEnergyTariff(actor,{...body,organizationId:org,
      currency:profile.currency},org);
  }
  @Get('tariffs/:tariffId') tariff(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('tariffId', ParseUUIDPipe) id: string) {
    return this.reads.tariff(this.actor(r), org, id);
  }
  @Patch('tariffs/:tariffId') updateTariff(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,
    @Param('tariffId',ParseUUIDPipe) id:string,@Body() body:AdminTariffUpdateDto){
    return this.config.updateTariff(this.actor(r),id,body,org);
  }
  @Patch('tariffs/:tariffId/status') tariffStatus(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,
    @Param('tariffId',ParseUUIDPipe) id:string,@Body() body:AdminTariffStatusDto){
    return this.config.tariffStatus(this.actor(r),id,body.status,org);
  }
  @Get('tariff-assignments') tariffAssignments(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string, @Query() q: OrganizationListQueryDto) {
    return this.reads.tariffAssignments(this.actor(r), org, q);
  }
  @Post('tariff-assignments') assignTariff(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,@Body() body:AdminTariffAssignmentDto){
    return this.config.assignTariff(this.actor(r),body,org);
  }
  @Patch('tariff-assignments/:assignmentId') updateAssignment(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,
    @Param('assignmentId',ParseUUIDPipe) id:string,
    @Body() body:AdminTariffAssignmentUpdateDto){
    return this.config.updateAssignment(this.actor(r),id,body,org);
  }
  @Delete('tariff-assignments/:assignmentId') deleteAssignment(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,
    @Param('assignmentId',ParseUUIDPipe) id:string){
    return this.config.deleteAssignment(this.actor(r),id,org);
  }
  @Get('support/tickets') supportTickets(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,@Query() q:OrganizationListQueryDto){
    return this.manage.supportTickets(this.actor(r),org,q);
  }
  @Get('support/tickets/:ticketId') supportTicket(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,
    @Param('ticketId',ParseUUIDPipe) id:string){
    return this.manage.supportTicket(this.actor(r),org,id);
  }
  @Patch('support/tickets/:ticketId') updateTicket(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,
    @Param('ticketId',ParseUUIDPipe) id:string,@Body() body:AdminTicketStatusDto){
    return this.actions.ticketStatus(this.actor(r),id,body.status,org);
  }
  @Post('support/tickets/:ticketId/messages') ticketMessage(@Req() r:AuthenticatedRequest,
    @Param('organizationId',ParseUUIDPipe) org:string,
    @Param('ticketId',ParseUUIDPipe) id:string,@Body() body:AdminSupportMessageDto){
    return this.actions.ticketMessage(this.actor(r),id,body.message,org);
  }
  @Get('reservations') reservations(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string, @Query() q: OrganizationListQueryDto) {
    return this.reads.reservations(this.actor(r), org, q);
  }
  @Get('reservations/:reservationId') reservation(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('reservationId', ParseUUIDPipe) id: string) {
    return this.reads.reservation(this.actor(r), org, id);
  }
  @Get('charging/sessions') sessions(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string, @Query() q: OrganizationListQueryDto) {
    return this.reads.sessions(this.actor(r), org, q);
  }
  @Get('charging/sessions/:sessionId') session(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('sessionId', ParseUUIDPipe) id: string) {
    return this.reads.session(this.actor(r), org, id);
  }
  @Get('invoices') invoices(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string, @Query() q: OrganizationListQueryDto) {
    return this.reads.invoices(this.actor(r), org, q);
  }
  @Get('invoices/:invoiceId') invoice(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('invoiceId', ParseUUIDPipe) id: string) {
    return this.reads.invoice(this.actor(r), org, id);
  }
  @Get('reports/charging') reportCharging(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string, @Query() q: OrganizationReportQueryDto) {
    return this.reads.reportCharging(this.actor(r), org, q);
  }
  @Get('reports/stations') reportStations(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string) {
    return this.reads.reportStations(this.actor(r), org);
  }
  @Get('reports/revenue') reportRevenue(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string, @Query() q: OrganizationReportQueryDto) {
    return this.reads.reportRevenue(this.actor(r), org, q);
  }
}
