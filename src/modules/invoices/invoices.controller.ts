import { Controller, Get, Inject, Param, ParseUUIDPipe, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiDataResponse, ApiErrorResponseDto, ResponseMessage } from '../../common/api-response.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { InvoiceDetailDto, InvoiceListQueryDto, InvoiceResponseDto } from './invoices.dto.js';
import { InvoicesService } from './invoices.service.js';

@ApiTags('invoices') @ApiBearerAuth() @Controller({ path: 'invoices', version: '1' })
export class InvoicesController {
  constructor(@Inject(InvoicesService) private readonly invoices: InvoicesService) {}
  @Get() @ApiOperation({ summary: 'My recorded invoices' })
  @ApiDataResponse(InvoiceResponseDto, { array: true, paginated: true })
  @ResponseMessage('Records fetched successfully')
  list(@Req() request: AuthenticatedRequest, @Query() query: InvoiceListQueryDto) {
    return this.invoices.list(request.auth!.userId, query);
  }
  @Get(':id/download') @ApiOperation({ summary: 'Download issued invoice as an owner-authorized PDF' })
  @ApiResponse({status:200,description:'PDF document',content:{
    'application/pdf':{schema:{type:'string',format:'binary'}},
  }})
  @ApiResponse({ status: 404, type: ApiErrorResponseDto })
  @ApiResponse({ status: 409, type: ApiErrorResponseDto })
  download(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.download(request.auth!.userId, id);
  }
  @Get(':id') @ApiOperation({ summary: 'My invoice details and recorded settlement' })
  @ApiDataResponse(InvoiceDetailDto)
  get(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.get(request.auth!.userId, id);
  }
}
