import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';

export class PromotionListQueryDto {
  @ApiPropertyOptional({ default: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page = 1;
  @ApiPropertyOptional({ default: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
}
export class ValidateCouponDto {
  @ApiProperty() @IsString() @Length(1, 50) code!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() stationId!: string;
  @ApiPropertyOptional({ description: 'Optional order amount, decimal major currency units' })
  @IsOptional() @Matches(/^(?:0|[1-9]\d{0,13})(?:\.\d{1,6})?$/) amount?: string;
  @ApiPropertyOptional({ example: 'INR' }) @IsOptional() @Matches(/^[A-Z]{3}$/) currency?: string;
}
export class PromotionResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() discountType!: string;
  @ApiProperty() discountValue!: string;
  @ApiPropertyOptional({ nullable: true }) currency!: string | null;
  @ApiProperty() validUntil!: Date;
}
export class CouponValidationResponseDto {
  @ApiProperty() valid!: boolean;
  @ApiPropertyOptional({ nullable: true }) reasonCode!: string | null;
  @ApiPropertyOptional({ nullable: true, type: PromotionResponseDto }) coupon!: PromotionResponseDto | null;
  @ApiProperty() estimate!: false;
}
