import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Post, Query, Req,
  type RawBodyRequest } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { ApiDataResponse, ApiErrorResponseDto, ResponseMessage } from '../../common/api-response.js';
import { Public } from '../../common/public.decorator.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { ConfirmPaymentDto, CreatePaymentIntentDto, PaymentCheckoutResponseDto,
  PaymentConfirmationResponseDto, PaymentHistoryQueryDto, PaymentMethodResponseDto,
  PaymentResponseDto, WalletInvoiceSettlementDto,
  WalletInvoiceSettlementResponseDto } from './payments.dto.js';
import { PaymentsService } from './payments.service.js';

@ApiTags('payment-methods') @ApiBearerAuth() @Controller({ path: 'payment-methods', version: '1' })
export class PaymentMethodsController {
  constructor(@Inject(PaymentsService) private readonly payments: PaymentsService) {}
  @Get() @ApiOperation({ summary: 'My masked provider payment methods' })
  @ApiDataResponse(PaymentMethodResponseDto, { array: true })
  list(@Req() request: AuthenticatedRequest) { return this.payments.methods(request.auth!.userId); }
}
@ApiTags('payments') @ApiBearerAuth() @Controller({ path: 'payments', version: '1' })
export class PaymentsController {
  constructor(@Inject(PaymentsService) private readonly payments: PaymentsService) {}
  @Post('intents') @ApiOperation({ summary: 'Create a test-mode top-up or owned invoice checkout when enabled' })
  @ApiResponse({ status: 503, description: 'Verified payment provider unavailable', type: ApiErrorResponseDto })
  @ApiDataResponse(PaymentCheckoutResponseDto)
  intent(@Req() request: AuthenticatedRequest, @Body() body: CreatePaymentIntentDto) {
    return this.payments.createIntent(request.auth!.userId, body);
  }
  @Post('confirm') @ApiOperation({ summary: 'Verify test checkout and provider capture before wallet credit or invoice settlement' })
  @ApiDataResponse(PaymentConfirmationResponseDto)
  confirm(@Req() request: AuthenticatedRequest, @Body() body: ConfirmPaymentDto) {
    return this.payments.confirm(request.auth!.userId, body);
  }
  @Post('invoices/:id/wallet-settle')
  @ApiOperation({ summary: 'Settle an owned issued invoice from test-mode wallet balance' })
  @ApiDataResponse(WalletInvoiceSettlementResponseDto)
  settleInvoice(@Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string, @Body() body: WalletInvoiceSettlementDto) {
    return this.payments.settleInvoiceFromWallet(request.auth!.userId, id, body);
  }
  @Get('history') @ApiOperation({ summary: 'My recorded payment attempts' })
  @ApiDataResponse(PaymentResponseDto, { array: true, paginated: true })
  @ResponseMessage('Records fetched successfully')
  history(@Req() request: AuthenticatedRequest, @Query() query: PaymentHistoryQueryDto) {
    return this.payments.history(request.auth!.userId, query);
  }
  @Get(':id') @ApiOperation({ summary: 'My payment attempt details' })
  @ApiDataResponse(PaymentResponseDto)
  get(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.payments.get(request.auth!.userId, id);
  }
}

@ApiTags('payment-webhooks') @Controller({ path: 'payments/webhooks', version: '1' })
export class PaymentWebhooksController {
  constructor(@Inject(PaymentsService) private readonly payments: PaymentsService) {}
  @Post('razorpay') @Public()
  @ApiOperation({ summary: 'Razorpay test-mode webhook; signed receipt acknowledged before background settlement' })
  webhook(@Req() request: RawBodyRequest<FastifyRequest>) {
    const signature = request.headers['x-razorpay-signature'];
    const eventId = request.headers['x-razorpay-event-id'];
    return this.payments.webhook(request.rawBody,
      typeof signature === 'string' ? signature : undefined,
      typeof eventId === 'string' ? eventId : undefined);
  }
}
