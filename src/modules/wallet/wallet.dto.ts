import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

export class WalletQueryDto {
  @ApiPropertyOptional({ example: 'INR' }) @IsOptional() @Matches(/^[A-Z]{3}$/) currency?: string;
}
export class WalletTransactionQueryDto extends WalletQueryDto {
  @ApiPropertyOptional({ type: 'integer', default: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page = 1;
  @ApiPropertyOptional({ type: 'integer', default: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' })
  @IsOptional() @IsIn(['asc', 'desc']) sortOrder: 'asc'|'desc' = 'desc';
}
export class WalletBalanceDto {
  @ApiProperty() id!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() balance!: string;
  @ApiProperty({ description: 'Funds reserved for pending charging or reservations' })
  heldBalance!: string;
  @ApiProperty({ description: 'Balance minus active holds' })
  availableBalance!: string;
  @ApiProperty() status!: string;
}
export class WalletTransactionResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() walletId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() transactionType!: string;
  @ApiProperty() direction!: string;
  @ApiProperty() amount!: string;
  @ApiProperty() status!: string;
  @ApiPropertyOptional({ nullable: true }) description!: string | null;
  @ApiPropertyOptional({ nullable: true }) postedAt!: Date | null;
  @ApiProperty() createdAt!: Date;
}

export class WalletOutstandingBillDto {
  @ApiProperty({ example: 'INR' }) currency!: string;
  @ApiProperty({ example: '14.500000' }) amountDue!: string;
  @ApiProperty({ example: 1 }) invoiceCount!: number;
}
