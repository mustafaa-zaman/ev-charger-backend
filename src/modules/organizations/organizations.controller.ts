import { Controller, Get, Inject, Param, ParseUUIDPipe, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ApiStandardResponse } from '../../common/api-response.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { OrganizationsReadService } from './organizations-read.service.js';
import { OrganizationListQueryDto, OrganizationReportQueryDto } from './organizations.dto.js';

@ApiTags('organizations')
@ApiBearerAuth()
@ApiStandardResponse()
@Controller({ path: 'organizations/:organizationId', version: '1' })
export class OrganizationsController {
  constructor(@Inject(OrganizationsReadService) private readonly reads: OrganizationsReadService) {}
  private actor(r: AuthenticatedRequest) { return r.auth!.userId; }
  @Get() profile(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string) {
    return this.reads.profile(this.actor(r), org);
  }
  @Get('billing-settings') billing(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string) {
    return this.reads.billing(this.actor(r), org);
  }
  @Get('dashboard') dashboard(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string) {
    return this.reads.dashboard(this.actor(r), org);
  }
  @Get('members') members(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string, @Query() q: OrganizationListQueryDto) {
    return this.reads.members(this.actor(r), org, q);
  }
  @Get('roles') roles(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string) {
    return this.reads.roles(this.actor(r), org);
  }
  @Get('stations') stations(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string, @Query() q: OrganizationListQueryDto) {
    return this.reads.stations(this.actor(r), org, q);
  }
  @Get('stations/:stationId') station(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('stationId', ParseUUIDPipe) id: string) {
    return this.reads.station(this.actor(r), org, id);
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
  @Get('tariffs/:tariffId') tariff(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('tariffId', ParseUUIDPipe) id: string) {
    return this.reads.tariff(this.actor(r), org, id);
  }
  @Get('tariff-assignments') tariffAssignments(@Req() r: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string, @Query() q: OrganizationListQueryDto) {
    return this.reads.tariffAssignments(this.actor(r), org, q);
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
