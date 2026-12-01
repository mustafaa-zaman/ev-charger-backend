import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDateString, IsInt, IsString, IsUUID, Length, Max, Min, ValidateIf } from 'class-validator';

export class ReservationSlotsQueryDto {
  @ApiProperty() @IsDateString() date!: string;
}
export class CreateReservationDto {
  @ApiProperty({minLength:8,maxLength:120}) @IsString() @Length(8,120) idempotencyKey!:string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() evseId!: string;
  @ApiProperty() @IsDateString() startsAt!: string;
  @ApiProperty() @IsDateString() endsAt!: string;
  @ApiPropertyOptional({ format: 'uuid' }) @ValidateIf((_object, value) => value !== undefined) @IsUUID() vehicleId?: string;
}
export class ReservationListQueryDto {
  @ApiPropertyOptional({ type: 'integer', default: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page = 1;
  @ApiPropertyOptional({ type: 'integer', default: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
}
export class ReservationSlotsResponseDto {
  @ApiProperty() stationId!: string;
  @ApiProperty() reservable!: boolean;
  @ApiProperty() reasonCode!: string;
  @ApiProperty({ type: 'array', items: { type: 'object' } }) slots!: object[];
}
export class ReservationResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() stationId!: string;
  @ApiProperty() evseId!: string;
  @ApiProperty() status!: string;
  @ApiProperty() startsAt!: Date;
  @ApiProperty() endsAt!: Date;
  @ApiProperty() reservationFee!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() createdAt!: Date;
}
