import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDateString, IsISO8601, IsInt, IsString, IsUUID, Length, Matches, Max, Min, ValidateIf } from 'class-validator';

export class ReservationSlotsQueryDto {
  @ApiProperty() @IsDateString() date!: string;
}
export class CreateReservationDto {
  @ApiProperty({minLength:8,maxLength:120}) @IsString() @Length(8,120) idempotencyKey!:string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() evseId!: string;
  @ApiProperty({format:'date-time'}) @IsISO8601({strict:true})
  @Matches(/T.+(?:Z|[+-]\d{2}:\d{2})$/) startsAt!: string;
  @ApiProperty({format:'date-time'}) @IsISO8601({strict:true})
  @Matches(/T.+(?:Z|[+-]\d{2}:\d{2})$/) endsAt!: string;
  @ApiPropertyOptional({ format: 'uuid' }) @ValidateIf((_object, value) => value !== undefined) @IsUUID() vehicleId?: string;
}
export class ReservationListQueryDto {
  @ApiPropertyOptional({ type: 'integer', default: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page = 1;
  @ApiPropertyOptional({ type: 'integer', default: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
}
export class ReservationSlotResponseDto {
  @ApiProperty({format:'uuid'}) evseId!:string;
  @ApiProperty({format:'uuid'}) connectorId!:string;
  @ApiProperty({format:'date-time'}) startsAt!:string;
  @ApiProperty({format:'date-time'}) endsAt!:string;
  @ApiProperty() reservationFee!:string;
  @ApiProperty() taxRate!:string;
  @ApiProperty() taxInclusive!:boolean;
  @ApiProperty() totalPayable!:string;
  @ApiProperty() currency!:string;
  @ApiProperty() provisional!:boolean;
  @ApiProperty() physicalEndUnverified!:boolean;
  @ApiProperty({type:String,nullable:true}) reasonCode!:string|null;
}
export class ReservationSlotsResponseDto {
  @ApiProperty() stationId!: string;
  @ApiProperty() reservable!: boolean;
  @ApiProperty({type:String,nullable:true}) reasonCode!: string|null;
  @ApiProperty({type:ReservationSlotResponseDto,isArray:true}) slots!:ReservationSlotResponseDto[];
}
export class ReservationResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() stationId!: string;
  @ApiProperty() evseId!: string;
  @ApiProperty() status!: string;
  @ApiProperty() startsAt!: Date;
  @ApiProperty() endsAt!: Date;
  @ApiProperty() reservationFee!: string;
  @ApiProperty({type:String,nullable:true}) taxRate!:string|null;
  @ApiProperty({type:Boolean,nullable:true}) taxInclusive!:boolean|null;
  @ApiProperty({type:String,nullable:true}) totalPayable!:string|null;
  @ApiProperty() currency!: string;
  @ApiProperty() createdAt!: Date;
}
export class ReservationCancelResponseDto {
  @ApiProperty({ format: 'uuid' }) reservationId!: string;
  @ApiProperty({ enum: ['CANCELLED', 'CANCEL_REQUESTED'] })
  status!: 'CANCELLED' | 'CANCEL_REQUESTED';
  @ApiPropertyOptional({ format: 'uuid' }) commandId?: string;
}
