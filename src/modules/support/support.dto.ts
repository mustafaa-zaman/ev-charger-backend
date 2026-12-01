import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsString, IsUUID, Length, Max, Min, ValidateIf } from 'class-validator';

export class CreateTicketDto {
  @ApiProperty() @IsString() @Length(1, 200) subject!: string;
  @ApiProperty({ enum: ['GENERAL', 'CHARGING', 'PAYMENT', 'STATION', 'OTHER'] })
  @IsIn(['GENERAL', 'CHARGING', 'PAYMENT', 'STATION', 'OTHER']) category!: string;
  @ApiPropertyOptional({ format: 'uuid' }) @ValidateIf((_object, value) => value !== undefined) @IsUUID() stationId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @ValidateIf((_object, value) => value !== undefined) @IsUUID() chargingSessionId?: string;
  @ApiProperty() @IsString() @Length(1, 5000) message!: string;
}
export class TicketMessageDto {
  @ApiProperty() @IsString() @Length(1, 5000) message!: string;
}
export class TicketListQueryDto {
  @ApiPropertyOptional({ type: 'integer', default: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page = 1;
  @ApiPropertyOptional({ type: 'integer', default: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
}
export class SupportMessageResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() message!: string;
  @ApiProperty() createdAt!: Date;
}
export class TicketResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() ticketNumber!: string;
  @ApiProperty() subject!: string;
  @ApiProperty() category!: string;
  @ApiProperty() status!: string;
  @ApiPropertyOptional({ nullable: true }) stationId!: string | null;
  @ApiPropertyOptional({ nullable: true }) chargingSessionId!: string | null;
  @ApiProperty() createdAt!: Date;
}
export class TicketDetailDto extends TicketResponseDto {
  @ApiProperty({ type: [SupportMessageResponseDto] }) messages!: SupportMessageResponseDto[];
}
