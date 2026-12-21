import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';

export class SettleInvoiceDto {
  @ApiProperty() @IsString() @Length(1, 150) idempotencyKey!: string;
}
export class SettleInvoiceResponseDto {
  @ApiProperty() invoiceId!: string;
  @ApiProperty() settlementId!: string;
  @ApiProperty() status!: string;
}

export class InvoiceListQueryDto {
  @ApiPropertyOptional({ type: 'integer', default: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page = 1;
  @ApiPropertyOptional({ type: 'integer', default: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' })
  @IsOptional() @IsIn(['asc', 'desc']) sortOrder: 'asc'|'desc' = 'desc';
}
export class InvoiceResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() invoiceNumber!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() status!: string;
  @ApiProperty() subtotal!: string;
  @ApiProperty() taxTotal!: string;
  @ApiProperty() discountTotal!: string;
  @ApiProperty() grandTotal!: string;
  @ApiProperty() settledAmount!: string;
  @ApiProperty() creditAmount!: string;
  @ApiProperty() outstandingAmount!: string;
  @ApiPropertyOptional({ nullable: true }) chargingSessionId!: string | null;
  @ApiPropertyOptional({ nullable: true }) reservationId!: string | null;
  @ApiProperty({ enum: ['CHARGING','RESERVATION','OTHER'] })
  invoiceType!: 'CHARGING'|'RESERVATION'|'OTHER';
  @ApiPropertyOptional({ nullable: true }) issuedAt!: Date | null;
}
export class InvoiceDetailDto extends InvoiceResponseDto {
  @ApiProperty({ type: 'array', items: { type: 'object' } }) items!: object[];
  @ApiProperty({ type: 'array', items: { type: 'object' } }) settlements!: object[];
}
