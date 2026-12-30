import { Controller, Get, Header, Inject, Param, ParseUUIDPipe, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiDataResponse, ApiErrorResponseDto, ApiStandardResponse,
  ResponseMessage } from '../../common/api-response.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { FinanceEntryQueryDto, FinanceEntryResponseDto, FinanceStatementDetailResponseDto,
  FinanceStatementQueryDto, FinanceStatementResponseDto, FinanceStationQueryDto,
  FinanceStationResponseDto, FinanceSummaryResponseDto } from './organization-finance.dto.js';
import { OrganizationFinanceReadService } from './organization-finance-read.service.js';

/** Read-only finance of one organization for its owner. */
@ApiTags('organizations')
@ApiBearerAuth()
@ApiStandardResponse()
@ApiResponse({ status: 403, description: 'Organization owner permission required', type: ApiErrorResponseDto })
@ApiResponse({ status: 404, description: 'Organization resource not found', type: ApiErrorResponseDto })
@Controller({ path: 'organizations/:organizationId/finance', version: '1' })
export class OrganizationFinanceController {
  constructor(@Inject(OrganizationFinanceReadService) private readonly reads: OrganizationFinanceReadService) {}
  private actor(request: AuthenticatedRequest) { return request.auth!.userId; }

  @Get('summary') @ApiDataResponse(FinanceSummaryResponseDto)
  @ApiOperation({ summary: 'Commission rate, current month and payable balance' })
  summary(@Req() r: AuthenticatedRequest, @Param('organizationId', ParseUUIDPipe) org: string) {
    return this.reads.summary(this.actor(r), org);
  }
  @Get('entries') @ResponseMessage('Records fetched successfully')
  @ApiOperation({ summary: 'Financial entries; type=PAYOUT is the payout history' })
  @ApiDataResponse(FinanceEntryResponseDto, { array: true, paginated: true })
  entries(@Req() r: AuthenticatedRequest, @Param('organizationId', ParseUUIDPipe) org: string,
    @Query() q: FinanceEntryQueryDto) {
    return this.reads.entries(this.actor(r), q, org);
  }
  @Get('stations') @ResponseMessage('Records fetched successfully')
  @ApiOperation({ summary: 'Collections, commission and earnings by station' })
  @ApiDataResponse(FinanceStationResponseDto, { array: true, paginated: true })
  stations(@Req() r: AuthenticatedRequest, @Param('organizationId', ParseUUIDPipe) org: string,
    @Query() q: FinanceStationQueryDto) {
    return this.reads.stations(this.actor(r), q, org);
  }
  @Get('statements') @ResponseMessage('Records fetched successfully')
  @ApiOperation({ summary: 'Finalized monthly statements' })
  @ApiDataResponse(FinanceStatementResponseDto, { array: true, paginated: true })
  statements(@Req() r: AuthenticatedRequest, @Param('organizationId', ParseUUIDPipe) org: string,
    @Query() q: FinanceStatementQueryDto) {
    return this.reads.statements(this.actor(r), q, org);
  }
  @Get('statements/:statementId') @ApiDataResponse(FinanceStatementDetailResponseDto)
  @ApiOperation({ summary: 'Statement with payouts and outstanding balance' })
  statement(@Req() r: AuthenticatedRequest, @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('statementId', ParseUUIDPipe) id: string) {
    return this.reads.statement(this.actor(r), id, org);
  }
  @Get('statements/:statementId/export') @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Download the statement totals and entries as CSV; each export is audited' })
  @ApiResponse({ status: 200, description: 'CSV document',
    content: { 'text/csv': { schema: { type: 'string', format: 'binary' } } } })
  @ApiResponse({ status: 409, description: 'Statement too large to export', type: ApiErrorResponseDto })
  exportStatement(@Req() r: AuthenticatedRequest, @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('statementId', ParseUUIDPipe) id: string) {
    return this.reads.exportStatement(this.actor(r), id, org);
  }
}
