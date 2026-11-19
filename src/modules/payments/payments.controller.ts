import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiDataResponse, ApiErrorResponseDto, ResponseMessage } from '../../common/api-response.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { CreatePaymentIntentDto, PaymentHistoryQueryDto, PaymentMethodResponseDto, PaymentResponseDto } from './payments.dto.js';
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
  @Post('intents') @ApiOperation({ summary: 'Unavailable until a verified payment provider is configured' })
  @ApiResponse({ status: 503, description: 'Verified payment provider unavailable', type: ApiErrorResponseDto })
  intent(@Body() _body: CreatePaymentIntentDto) { return this.payments.createIntent(); }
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
