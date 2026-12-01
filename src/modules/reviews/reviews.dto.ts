import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Length, Max, Min, ValidateIf } from 'class-validator';

export class ReviewListQueryDto {
  @ApiPropertyOptional({ type: 'integer', default: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page = 1;
  @ApiPropertyOptional({ type: 'integer', default: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
}
export class CreateReviewDto {
  @ApiProperty({ minimum: 1, maximum: 5 }) @IsInt() @Min(1) @Max(5) rating!: number;
  @ApiPropertyOptional() @ValidateIf((_object, value) => value !== undefined)
  @IsString() @Length(1, 2000) reviewText?: string;
}
export class UpdateReviewDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 5 }) @ValidateIf((_object, value) => value !== undefined)
  @IsInt() @Min(1) @Max(5) rating?: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(1, 2000) reviewText?: string | null;
}
export class ReviewResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() stationId!: string;
  @ApiProperty() rating!: number;
  @ApiPropertyOptional({ nullable: true }) reviewText!: string | null;
  @ApiProperty() status!: string;
  @ApiProperty() createdAt!: Date;
}
