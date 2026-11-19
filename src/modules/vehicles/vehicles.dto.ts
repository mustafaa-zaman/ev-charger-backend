import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUrl, Length, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';

export class VehicleConnectorDto {
  @ApiProperty() @IsString() @Length(1, 40) connectorStandard!: string;
  @ApiProperty({ enum: ['AC', 'DC'] }) @IsIn(['AC', 'DC']) chargingType!: 'AC' | 'DC';
}
export class CreateVehicleDto {
  @ApiProperty() @IsString() @Length(1, 120) brand!: string;
  @ApiProperty() @IsString() @Length(1, 150) model!: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1886) @Max(2100) modelYear?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) registrationNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) nickname?: string;
  @ApiPropertyOptional({ description: 'User-entered kWh, not verified manufacturer data' })
  @IsOptional() @Matches(/^(?:[1-9]\d{0,5}|0\.\d{1,3}|[1-9]\d{0,5}\.\d{1,3})$/) batteryCapacityKwh?: string;
  @ApiPropertyOptional() @IsOptional() @IsUrl({ require_protocol: true }) vehicleImageUrl?: string;
  @ApiPropertyOptional({ type: [VehicleConnectorDto], description: 'User-declared compatibility, advisory only' })
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => VehicleConnectorDto)
  connectors?: VehicleConnectorDto[];
}
export class UpdateVehicleDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 120) brand?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 150) model?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1886) @Max(2100) modelYear?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) registrationNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) nickname?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^(?:[1-9]\d{0,5}|0\.\d{1,3}|[1-9]\d{0,5}\.\d{1,3})$/) batteryCapacityKwh?: string;
  @ApiPropertyOptional() @IsOptional() @IsUrl({ require_protocol: true }) vehicleImageUrl?: string;
  @ApiPropertyOptional({ type: [VehicleConnectorDto] }) @IsOptional() @IsArray()
  @ValidateNested({ each: true }) @Type(() => VehicleConnectorDto) connectors?: VehicleConnectorDto[];
}
export class VehicleDefaultDto {
  @ApiProperty() @IsBoolean() isDefault!: boolean;
}
export class VehicleListQueryDto {
  @ApiPropertyOptional({ default: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page = 1;
  @ApiPropertyOptional({ default: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
  @ApiPropertyOptional({ enum: ['createdAt', 'brand'], default: 'createdAt' })
  @IsOptional() @IsIn(['createdAt', 'brand']) sortBy: 'createdAt' | 'brand' = 'createdAt';
  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' })
  @IsOptional() @IsIn(['asc', 'desc']) sortOrder: 'asc' | 'desc' = 'desc';
}
export class VehicleResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() brand!: string;
  @ApiProperty() model!: string;
  @ApiPropertyOptional({ nullable: true }) modelYear!: number | null;
  @ApiPropertyOptional({ nullable: true }) registrationNumber!: string | null;
  @ApiPropertyOptional({ nullable: true }) nickname!: string | null;
  @ApiPropertyOptional({ nullable: true }) batteryCapacityKwh!: string | null;
  @ApiPropertyOptional({ nullable: true }) vehicleImageUrl!: string | null;
  @ApiProperty() isDefault!: boolean;
  @ApiProperty({ type: [VehicleConnectorDto] }) connectors!: VehicleConnectorDto[];
  @ApiProperty() createdAt!: Date;
}
