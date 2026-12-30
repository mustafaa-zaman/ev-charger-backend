import { Body, Controller, Get, Header, Inject, Param, ParseUUIDPipe, Patch, Post, Query, Req,
  UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiDataResponse, ApiErrorResponseDto, ApiStandardResponse,
  ResponseMessage } from '../../common/api-response.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { AdminAccessGuard } from '../admin/admin-access.guard.js';
import { AdminFinanceEntryQueryDto, AdminFinanceEntryResponseDto, AdminFinanceStationQueryDto,
  AdminFinanceStatementQueryDto, CommissionResponseDto, CommissionUpdateDto,
  FinanceOrganizationQueryDto, FinanceOrganizationResponseDto, FinancePreviewResponseDto,
  FinanceStatementDetailResponseDto, FinanceStatementResponseDto, FinanceStationResponseDto,
  FinanceUnreconciledQueryDto, FinanceUnreconciledResponseDto, PayoutRecordDto, PayoutReversalDto,
  StatementFinalizeDto, StatementPreviewQueryDto } from './organization-finance.dto.js';
import { OrganizationFinanceManageService } from './organization-finance-manage.service.js';
import { OrganizationFinanceReadService } from './organization-finance-read.service.js';

@ApiTags('platform-admin')
@ApiBearerAuth()
@ApiStandardResponse()
@ApiResponse({ status: 403, description: 'Super Admin access required', type: ApiErrorResponseDto })
@ApiResponse({ status: 404, description: 'Resource not found', type: ApiErrorResponseDto })
@ApiResponse({ status: 409, description: 'Resource or state conflict', type: ApiErrorResponseDto })
@UseGuards(AdminAccessGuard)
@Controller({ path: 'admin', version: '1' })
export class AdminFinanceController {
  constructor(@Inject(OrganizationFinanceReadService) private readonly reads: OrganizationFinanceReadService,
    @Inject(OrganizationFinanceManageService) private readonly manage: OrganizationFinanceManageService) {}
  private actor(request: AuthenticatedRequest) { return request.auth!.userId; }

  @Get('organizations/:id/commission') @ApiDataResponse(CommissionResponseDto)
  @ApiOperation({ summary: 'Read the commission rate of one organization' })
  commission(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.manage.commission(this.actor(r), id);
  }
  @Patch('organizations/:id/commission') @ApiDataResponse(CommissionResponseDto)
  @ApiOperation({ summary: 'Set the commission rate for invoices issued from now on' })
  updateCommission(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CommissionUpdateDto) {
    return this.manage.updateCommission(this.actor(r), id, body.commissionRatePercent);
  }

  @Get('finance/organizations') @ResponseMessage('Records fetched successfully')
  @ApiOperation({ summary: 'Commission rate, current month and payable balance per organization' })
  @ApiDataResponse(FinanceOrganizationResponseDto, { array: true, paginated: true })
  organizations(@Req() r: AuthenticatedRequest, @Query() q: FinanceOrganizationQueryDto) {
    return this.reads.organizations(this.actor(r), q);
  }
  @Get('finance/entries') @ResponseMessage('Records fetched successfully')
  @ApiOperation({ summary: 'Organization financial entries; type=PAYOUT is the payout history' })
  @ApiDataResponse(AdminFinanceEntryResponseDto, { array: true, paginated: true })
  entries(@Req() r: AuthenticatedRequest, @Query() q: AdminFinanceEntryQueryDto) {
    return this.reads.entries(this.actor(r), q);
  }
  @Get('finance/entries/:id') @ApiDataResponse(AdminFinanceEntryResponseDto)
  @ApiOperation({ summary: 'One financial entry or payout' })
  entry(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.reads.entry(this.actor(r), id);
  }
  @Get('finance/stations') @ResponseMessage('Records fetched successfully')
  @ApiOperation({ summary: 'Collections, commission and earnings by station' })
  @ApiDataResponse(FinanceStationResponseDto, { array: true, paginated: true })
  stations(@Req() r: AuthenticatedRequest, @Query() q: AdminFinanceStationQueryDto) {
    return this.reads.stations(this.actor(r), q);
  }
  @Get('finance/unreconciled') @ResponseMessage('Records fetched successfully')
  @ApiOperation({ summary: 'Collected invoices without an organization entry' })
  @ApiDataResponse(FinanceUnreconciledResponseDto, { array: true, paginated: true })
  unreconciled(@Req() r: AuthenticatedRequest, @Query() q: FinanceUnreconciledQueryDto) {
    return this.reads.unreconciled(this.actor(r), q);
  }

  @Get('finance/statements') @ResponseMessage('Records fetched successfully')
  @ApiOperation({ summary: 'Finalized monthly statements' })
  @ApiDataResponse(FinanceStatementResponseDto, { array: true, paginated: true })
  statements(@Req() r: AuthenticatedRequest, @Query() q: AdminFinanceStatementQueryDto) {
    return this.reads.statements(this.actor(r), q);
  }
  @Post('finance/statements') @ApiDataResponse(FinanceStatementDetailResponseDto, { status: 201 })
  @ApiOperation({ summary: 'Finalize one completed month; a repeat returns the same statement' })
  finalize(@Req() r: AuthenticatedRequest, @Body() body: StatementFinalizeDto) {
    return this.manage.finalizeStatement(this.actor(r), body);
  }
  @Get('finance/statements/preview') @ApiDataResponse(FinancePreviewResponseDto)
  @ApiOperation({ summary: 'Totals of the current month that is still open' })
  preview(@Req() r: AuthenticatedRequest, @Query() q: StatementPreviewQueryDto) {
    return this.reads.preview(this.actor(r), q);
  }
  @Get('finance/statements/:id') @ApiDataResponse(FinanceStatementDetailResponseDto)
  @ApiOperation({ summary: 'Statement with payouts and the amount that can be paid now' })
  statement(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.reads.statement(this.actor(r), id);
  }
  @Get('finance/statements/:id/export') @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Download the statement totals and entries as CSV; each export is audited' })
  @ApiResponse({ status: 200, description: 'CSV document',
    content: { 'text/csv': { schema: { type: 'string', format: 'binary' } } } })
  exportStatement(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.reads.exportStatement(this.actor(r), id);
  }

  @Post('finance/statements/:id/payout') @ApiDataResponse(AdminFinanceEntryResponseDto, { status: 201 })
  @ApiOperation({ summary: 'Record a bank transfer that was already completed; no money is moved' })
  recordPayout(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: PayoutRecordDto) {
    return this.manage.recordPayout(this.actor(r), id, body);
  }
  @Post('finance/payouts/:id/reversal') @ApiDataResponse(AdminFinanceEntryResponseDto, { status: 201 })
  @ApiOperation({ summary: 'Reverse a returned, failed or wrongly recorded payout with evidence' })
  reversePayout(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: PayoutReversalDto) {
    return this.manage.reversePayout(this.actor(r), id, body);
  }
}
