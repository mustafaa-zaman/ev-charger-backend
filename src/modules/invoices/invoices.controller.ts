import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiDataResponse, ApiErrorResponseDto, ResponseMessage } from '../../common/api-response.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { InvoiceDetailDto, InvoiceListQueryDto, InvoiceResponseDto, SettleInvoiceDto,
  SettleInvoiceResponseDto } from './invoices.dto.js';
import { InvoicesService } from './invoices.service.js';
import { PaymentCheckoutService } from '../payments/payment-checkout.service.js';

@ApiTags('invoices') @ApiBearerAuth() @Controller({ path: 'invoices', version: '1' })
export class InvoicesController {
  constructor(@Inject(InvoicesService) private readonly invoices: InvoicesService,
    @Inject(PaymentCheckoutService) private readonly checkout: PaymentCheckoutService) {}
  @Get() @ApiOperation({ summary: 'My recorded invoices' })
  @ApiDataResponse(InvoiceResponseDto, { array: true, paginated: true })
  @ResponseMessage('Records fetched successfully')
  list(@Req() request: AuthenticatedRequest, @Query() query: InvoiceListQueryDto) {
    return this.invoices.list(request.auth!.userId, query);
  }
  @Post(':id/settle') @ApiOperation({ summary: 'Settle my issued invoice from available wallet balance' })
  @ApiDataResponse(SettleInvoiceResponseDto, { status: 201 })
  @ApiResponse({ status: 409, description: 'Invoice already paid or not payable', type: ApiErrorResponseDto })
  @ApiResponse({ status: 503, description: 'Provider order status temporarily unavailable', type: ApiErrorResponseDto })
  settle(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SettleInvoiceDto) {
    return this.checkout.settleInvoice(request.auth!.userId, id, body.idempotencyKey);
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
