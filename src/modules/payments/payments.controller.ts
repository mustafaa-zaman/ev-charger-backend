import { Body, Controller, Get, Headers, Inject, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { ApiDataResponse, ApiErrorResponseDto, ResponseMessage } from '../../common/api-response.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { Public } from '../../common/public.decorator.js';
import { ConfirmPaymentDto, ConfirmPaymentResponseDto,
  CreatePaymentIntentDto, InitiatePaymentResponseDto, PaymentHistoryQueryDto,
  PaymentMethodResponseDto, PaymentProviderResponseDto, PaymentResponseDto,
  PaymentWebhookResponseDto } from './payments.dto.js';
import { PaymentsService } from './payments.service.js';
import { PaymentCheckoutService } from './payment-checkout.service.js';

@ApiTags('payment-methods') @ApiBearerAuth() @Controller({ path: 'payment-methods', version: '1' })
export class PaymentMethodsController {
  constructor(@Inject(PaymentsService) private readonly payments: PaymentsService) {}
  @Get() @ApiOperation({ summary: 'My masked provider payment methods' })
  @ApiDataResponse(PaymentMethodResponseDto, { array: true })
  list(@Req() request: AuthenticatedRequest) { return this.payments.methods(request.auth!.userId); }
}
@ApiTags('payments') @ApiBearerAuth() @Controller({ path: 'payments', version: '1' })
export class PaymentsController {
  constructor(@Inject(PaymentsService) private readonly payments: PaymentsService,
    @Inject(PaymentCheckoutService) private readonly checkout: PaymentCheckoutService) {}
  @Get('providers') @ApiOperation({ summary: 'Configured customer payment providers and public checkout keys' })
  @ApiDataResponse(PaymentProviderResponseDto, { array: true })
  providers() { return this.checkout.providers(); }
  @Post('intents') @ApiOperation({ summary: 'Initiate wallet top-up or payment of an owned invoice' })
  @ApiDataResponse(InitiatePaymentResponseDto, { status: 201 })
  @ApiResponse({ status: 503, description: 'Verified payment provider unavailable', type: ApiErrorResponseDto })
  intent(@Req() request: AuthenticatedRequest, @Body() body: CreatePaymentIntentDto) {
    return this.checkout.initiate(request.auth!.userId, body);
  }
  @Post('confirm') @ApiOperation({ summary: 'Verify checkout signature and reconcile provider payment' })
  @ApiDataResponse(ConfirmPaymentResponseDto, { status: 201 })
  @ApiResponse({ status: 503, description: 'Verified payment provider temporarily unavailable', type: ApiErrorResponseDto })
  confirm(@Req() request: AuthenticatedRequest, @Body() body: ConfirmPaymentDto) {
    return this.checkout.confirm(request.auth!.userId, body);
  }
  @Post('webhooks/razorpay') @Public() @SkipThrottle()
  @ApiOperation({ summary: 'Razorpay signed raw-body webhook receiver', security: [] })
  @ApiHeader({ name: 'x-razorpay-signature', required: true,
    description: 'HMAC signature of the exact raw request body' })
  @ApiHeader({ name: 'x-razorpay-event-id', required: true,
    description: 'Provider event ID for durable deduplication' })
  @ApiDataResponse(PaymentWebhookResponseDto, { status: 201 })
  webhook(@Req() request: AuthenticatedRequest, @Headers('x-razorpay-signature') signature: string,
    @Headers('x-razorpay-event-id') eventId: string) {
    return this.checkout.webhook((request as AuthenticatedRequest & { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0),
      signature ?? '', eventId ?? '');
  }
  @Get('history') @ApiOperation({ summary: 'My recorded payment attempts' })
  @ApiDataResponse(PaymentResponseDto, { array: true, paginated: true })
  @ResponseMessage('Records fetched successfully')
  history(@Req() request: AuthenticatedRequest, @Query() query: PaymentHistoryQueryDto) {
    return this.payments.history(request.auth!.userId, query);
  }
  @Get(':id') @ApiOperation({ summary: 'My payment or initiation-order details' })
  @ApiDataResponse(PaymentResponseDto)
  async get(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.payments.get(request.auth!.userId, id);
  }
}
