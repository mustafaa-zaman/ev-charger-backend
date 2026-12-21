import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';

export class PaymentHistoryQueryDto {
  @ApiPropertyOptional({ type: 'integer', default: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page = 1;
  @ApiPropertyOptional({ type: 'integer', default: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' })
  @IsOptional() @IsIn(['asc', 'desc']) sortOrder: 'asc'|'desc' = 'desc';
}
export class CreatePaymentIntentDto {
  @ApiProperty({ enum: ['WALLET_TOPUP', 'INVOICE'] })
  @IsIn(['WALLET_TOPUP', 'INVOICE']) purpose!: 'WALLET_TOPUP' | 'INVOICE';
  @ApiPropertyOptional({ description: 'Customer-selected top-up amount' })
  @IsOptional() @Matches(/^(?!0(?:\.0{1,6})?$)(?:0|[1-9]\d{0,13})(?:\.\d{1,6})?$/) amount?: string;
  @ApiPropertyOptional({ example: 'INR' }) @IsOptional() @Matches(/^[A-Z]{3}$/) currency?: string;
  @ApiPropertyOptional({ description: 'Owned issued invoice; amount is calculated on the server' })
  @IsOptional() @IsUUID() invoiceId?: string;
  @ApiProperty() @IsString() @Length(1, 150) idempotencyKey!: string;
}
export class ConfirmPaymentDto {
  @ApiProperty() @IsUUID() paymentId!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 255) orderId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 255) providerPaymentId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 255) signature?: string;
}
export class PaymentProviderResponseDto {
  @ApiProperty() provider!: string;
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ description: 'Public checkout key only' }) checkoutKey!: string;
  @ApiPropertyOptional() mode?: string;
}
export class CheckoutOptionsDto {
  @ApiProperty({ description: 'Public key for the provider SDK' }) key!: string;
  @ApiProperty() order_id!: string;
  @ApiProperty({ type: 'integer', description: 'Amount in provider minor units' }) amount!: number;
  @ApiProperty() currency!: string;
}
export class InitiatePaymentResponseDto {
  @ApiProperty() paymentIntentId!: string;
  @ApiProperty() paymentId!: string;
  @ApiProperty() provider!: string;
  @ApiProperty({ type: CheckoutOptionsDto }) checkout!: CheckoutOptionsDto;
  @ApiProperty() status!: string;
}
export class ConfirmPaymentResponseDto {
  @ApiPropertyOptional() paymentId?: string;
  @ApiProperty() status!: string;
}
export class PaymentWebhookResponseDto {
  @ApiProperty() received!: boolean;
}
export class PaymentMethodResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() provider!: string;
  @ApiProperty() methodType!: string;
  @ApiPropertyOptional({ nullable: true }) displayLabel!: string | null;
  @ApiPropertyOptional({ nullable: true }) lastFour!: string | null;
  @ApiProperty() isDefault!: boolean;
  @ApiProperty() status!: string;
}
export class PaymentResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() paymentIntentId!: string;
  @ApiProperty() provider!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() status!: string;
  @ApiProperty() amountCaptured!: string;
  @ApiPropertyOptional({ nullable: true }) amountAuthorized!: string | null;
  @ApiPropertyOptional({ nullable: true }) capturedAt!: Date | null;
  @ApiProperty() createdAt!: Date;
  @ApiPropertyOptional({ nullable: true }) providerOrderId?: string | null;
  @ApiPropertyOptional({ nullable: true }) providerPaymentId?: string | null;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, nullable: true }) receipt?: unknown;
  @ApiPropertyOptional() paymentIntentStatus?: string;
  @ApiPropertyOptional({ type: [PaymentResponseDto] }) attempts?: PaymentResponseDto[];
  @ApiPropertyOptional({ type: 'array', items: { type: 'object' } }) refunds?: unknown[];
}
