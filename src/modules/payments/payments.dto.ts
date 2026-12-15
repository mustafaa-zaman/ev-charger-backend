import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, Min,
  ValidateIf } from 'class-validator';

export class PaymentHistoryQueryDto {
  @ApiPropertyOptional({ type: 'integer', default: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page = 1;
  @ApiPropertyOptional({ type: 'integer', default: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' })
  @IsOptional() @IsIn(['asc', 'desc']) sortOrder: 'asc'|'desc' = 'desc';
}
export class CreatePaymentIntentDto {
  @ApiProperty({ enum: ['CHARGING', 'RESERVATION', 'WALLET_TOPUP'] })
  @IsIn(['CHARGING', 'RESERVATION', 'WALLET_TOPUP']) purpose!: string;
  @ApiPropertyOptional({ description: 'Top-up amount or optional partial invoice amount in major units' })
  @ValidateIf((body: CreatePaymentIntentDto) => body.purpose === 'WALLET_TOPUP' ||
    body.amount !== undefined)
  @Matches(/^(?:[1-9]\d{0,13})(?:\.\d{1,2})?$|^0\.\d{1,2}$/)
  amount?: string;
  @ApiPropertyOptional({ description: 'Required for a charging or reservation invoice' })
  @IsOptional() @IsUUID() invoiceId?: string;
  @ApiProperty({ example: 'INR' }) @Matches(/^[A-Z]{3}$/) currency!: string;
  @ApiProperty() @IsString() @Length(1, 150) idempotencyKey!: string;
}
export class ConfirmPaymentDto {
  @ApiProperty() @IsUUID() intentId!: string;
  @ApiProperty({ example: 'pay_abc123' })
  @Matches(/^pay_[A-Za-z0-9]+$/) paymentId!: string;
  @ApiProperty({ description: 'Razorpay checkout signature; verified only on the server' })
  @Matches(/^[a-fA-F0-9]{64}$/) signature!: string;
}
export class PaymentCheckoutResponseDto {
  @ApiProperty() intentId!: string;
  @ApiProperty() provider!: string;
  @ApiProperty() keyId!: string;
  @ApiProperty() orderId!: string;
  @ApiProperty() amountMinor!: number;
  @ApiProperty() currency!: string;
  @ApiProperty() status!: string;
}
export class PaymentConfirmationResponseDto {
  @ApiProperty() status!: string;
  @ApiProperty() credited!: boolean;
  @ApiPropertyOptional({ description: 'Whether a captured direct invoice payment was allocated' })
  settled?: boolean;
}
export class WalletInvoiceSettlementDto {
  @ApiPropertyOptional({ description: 'Optional partial amount, up to six decimal places' })
  @IsOptional() @Matches(/^(?:[1-9]\d{0,13})(?:\.\d{1,6})?$|^0\.\d{1,6}$/)
  amount?: string;
  @ApiProperty() @IsString() @Length(1, 150) idempotencyKey!: string;
}
export class WalletInvoiceSettlementResponseDto {
  @ApiProperty() invoiceId!: string;
  @ApiProperty() amountApplied!: string;
  @ApiProperty() status!: string;
  @ApiProperty() idempotent!: boolean;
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
}
