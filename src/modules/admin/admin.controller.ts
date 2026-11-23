import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiStandardResponse, ResponseMessage } from '../../common/api-response.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { AdminListQueryDto, AdminOrganizationStatusDto, AdminReviewStatusDto,
  AdminStationStatusDto, AdminReservationPolicyDto, AdminSupportMessageDto, AdminTicketStatusDto,
  AdminUserStatusDto } from './admin.dto.js';
import { AdminReadService } from './admin-read.service.js';
import { AdminActionsService } from './admin-actions.service.js';
import { AdminAccessGuard } from './admin-access.guard.js';

@ApiTags('platform-admin')
@ApiBearerAuth()
@ApiStandardResponse()
@UseGuards(AdminAccessGuard)
@Controller({ path: 'admin', version: '1' })
export class AdminController {
  constructor(private readonly reads: AdminReadService, private readonly actions: AdminActionsService) {}
  private actor(request: AuthenticatedRequest) { return request.auth!.userId; }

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
  users(@Req() r: AuthenticatedRequest, @Query() q: AdminListQueryDto) { return this.reads.users(this.actor(r), q); }
  @Get('users/:id') user(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.reads.user(this.actor(r), id); }
  @Patch('users/:id/status') userStatus(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AdminUserStatusDto) { return this.actions.userStatus(this.actor(r), id, body.status); }

  @Get('organizations') @ResponseMessage('Records fetched successfully')
  organizations(@Req() r: AuthenticatedRequest, @Query() q: AdminListQueryDto) { return this.reads.organizations(this.actor(r), q); }
  @Get('organizations/:id') organization(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.reads.organization(this.actor(r), id); }
  @Patch('organizations/:id/status') organizationStatus(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AdminOrganizationStatusDto) { return this.actions.organizationStatus(this.actor(r), id, body.status); }

  @Get('stations') @ResponseMessage('Records fetched successfully')
  stations(@Req() r: AuthenticatedRequest, @Query() q: AdminListQueryDto) { return this.reads.stations(this.actor(r), q); }
  @Get('stations/:id') station(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.reads.station(this.actor(r), id); }
  @Patch('stations/:id/status') stationStatus(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AdminStationStatusDto) { return this.actions.stationStatus(this.actor(r), id, body.status); }
  @Patch('stations/:id/reservation-policy')
  @ApiOperation({summary:'Set station-level FREE or PAID reservation policy'})
  reservationPolicy(@Req() r:AuthenticatedRequest,
    @Param('id',ParseUUIDPipe) id:string,
    @Body() body:AdminReservationPolicyDto){
    return this.actions.stationReservationPolicy(this.actor(r),id,body);
  }

  @Get('chargers') @ResponseMessage('Records fetched successfully')
  chargers(@Req() r: AuthenticatedRequest, @Query() q: AdminListQueryDto) { return this.reads.chargers(this.actor(r), q); }
  @Get('chargers/:id') charger(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.reads.charger(this.actor(r), id); }
  @Get('chargers/:id/status') chargerStatus(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.reads.chargerStatus(this.actor(r), id); }
  @Get('charging/sessions') @ResponseMessage('Records fetched successfully')
  chargingSessions(@Req() r: AuthenticatedRequest, @Query() q: AdminListQueryDto) { return this.reads.chargingSessions(this.actor(r), q); }
  @Get('charging/sessions/:id') chargingSession(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.reads.chargingSession(this.actor(r), id); }

  @Get('payments') @ResponseMessage('Records fetched successfully')
  payments(@Req() r: AuthenticatedRequest, @Query() q: AdminListQueryDto) { return this.reads.payments(this.actor(r), q); }
  @Get('wallet/transactions') @ResponseMessage('Records fetched successfully')
  walletTransactions(@Req() r: AuthenticatedRequest, @Query() q: AdminListQueryDto) { return this.reads.walletTransactions(this.actor(r), q); }
  @Get('invoices') @ResponseMessage('Records fetched successfully')
  invoices(@Req() r: AuthenticatedRequest, @Query() q: AdminListQueryDto) { return this.reads.invoices(this.actor(r), q); }

  @Get('reviews') @ResponseMessage('Records fetched successfully')
  reviews(@Req() r: AuthenticatedRequest, @Query() q: AdminListQueryDto) { return this.reads.reviews(this.actor(r), q); }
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
  auditLogs(@Req() r: AuthenticatedRequest, @Query() q: AdminListQueryDto) { return this.reads.auditLogs(this.actor(r), q); }
}
