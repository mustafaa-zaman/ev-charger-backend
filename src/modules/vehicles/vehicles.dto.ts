import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUrl, Length, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import { CONNECTOR_STANDARD_SCHEMA, IsConnectorStandard } from '../../common/connector-standard.js';

export class VehicleConnectorDto {
  @ApiProperty(CONNECTOR_STANDARD_SCHEMA) @IsConnectorStandard() connectorStandard!: string;
  @ApiProperty({ enum: ['AC', 'DC'] }) @IsIn(['AC', 'DC']) chargingType!: 'AC' | 'DC';
}
export class VehicleConnectorResponseDto {
  @ApiProperty({ description: 'Standard identifier; older records may return a legacy value' })
  connectorStandard!: string;
  @ApiProperty({ enum: ['AC', 'DC'] }) chargingType!: 'AC' | 'DC';
}
export class CreateVehicleDto {
  @ApiProperty() @IsString() @Length(1, 120) brand!: string;
  @ApiProperty() @IsString() @Length(1, 150) model!: string;
  @ApiPropertyOptional() @ValidateIf((_object, value) => value !== undefined) @IsInt() @Min(1886) @Max(2100) modelYear?: number;
  @ApiPropertyOptional() @ValidateIf((_object, value) => value !== undefined) @IsString() @MaxLength(30) registrationNumber?: string;
  @ApiPropertyOptional() @ValidateIf((_object, value) => value !== undefined) @IsString() @MaxLength(100) nickname?: string;
  @ApiPropertyOptional({ description: 'User-entered kWh, not verified manufacturer data' })
  @ValidateIf((_object, value) => value !== undefined) @Matches(/^(?:[1-9]\d{0,5}|0\.\d{1,3}|[1-9]\d{0,5}\.\d{1,3})$/) batteryCapacityKwh?: string;
  @ApiPropertyOptional() @ValidateIf((_object, value) => value !== undefined) @IsUrl({ require_protocol: true }) vehicleImageUrl?: string;
  @ApiPropertyOptional({ type: [VehicleConnectorDto], description: 'User-declared compatibility, advisory only' })
  @ValidateIf((_object, value) => value !== undefined) @IsArray() @ValidateNested({ each: true }) @Type(() => VehicleConnectorDto)
  connectors?: VehicleConnectorDto[];
}
export class UpdateVehicleDto {
  @ApiPropertyOptional() @ValidateIf((_object, value) => value !== undefined) @IsString() @Length(1, 120) brand?: string;
  @ApiPropertyOptional() @ValidateIf((_object, value) => value !== undefined) @IsString() @Length(1, 150) model?: string;
  @ApiPropertyOptional({ nullable: true, type: Number }) @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsInt() @Min(1886) @Max(2100) modelYear?: number | null;
  @ApiPropertyOptional({ nullable: true, type: String }) @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString() @MaxLength(30) registrationNumber?: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString() @MaxLength(100) nickname?: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) @ValidateIf((_object, value) => value !== undefined && value !== null)
  @Matches(/^(?:[1-9]\d{0,5}|0\.\d{1,3}|[1-9]\d{0,5}\.\d{1,3})$/) batteryCapacityKwh?: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsUrl({ require_protocol: true }) vehicleImageUrl?: string | null;
  @ApiPropertyOptional({ type: [VehicleConnectorDto] }) @ValidateIf((_object, value) => value !== undefined) @IsArray()
  @ValidateNested({ each: true }) @Type(() => VehicleConnectorDto) connectors?: VehicleConnectorDto[];
}
export class VehicleDefaultDto {
  @ApiProperty() @IsBoolean() isDefault!: boolean;
}
export class VehicleListQueryDto {
  @ApiPropertyOptional({ type: 'integer', default: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page = 1;
  @ApiPropertyOptional({ type: 'integer', default: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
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
  @ApiProperty({ type: [VehicleConnectorResponseDto] }) connectors!: VehicleConnectorResponseDto[];
  @ApiProperty() createdAt!: Date;
}
