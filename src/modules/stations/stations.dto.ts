import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';
import { CONNECTOR_STANDARD_SCHEMA, IsConnectorStandard } from '../../common/connector-standard.js';
export class StationListQueryDto {
  @ApiPropertyOptional({ type: 'integer', default: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page = 1;
  @ApiPropertyOptional({ type: 'integer', default: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 100) q?: string;
  @ApiPropertyOptional({ example: 'IN' }) @IsOptional() @Matches(/^[A-Z]{2}$/) countryCode?: string;
  @ApiPropertyOptional(CONNECTOR_STANDARD_SCHEMA) @IsOptional() @IsConnectorStandard() connectorStandard?: string;
  @ApiPropertyOptional() @Type(() => Number) @IsOptional() @IsNumber() @Min(0) @Max(1000) minPowerKw?: number;
  @ApiPropertyOptional({ enum: ['AVAILABLE'] }) @IsOptional() @IsIn(['AVAILABLE']) availability?: 'AVAILABLE';
  @ApiPropertyOptional({ enum: ['name', 'createdAt'], default: 'name' })
  @IsOptional() @IsIn(['name', 'createdAt']) sortBy: 'name' | 'createdAt' = 'name';
  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'asc' })
  @IsOptional() @IsIn(['asc', 'desc']) sortOrder: 'asc' | 'desc' = 'asc';
}
export class CompatibilityQueryDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() vehicleId!: string;
}
export class FavoriteStationDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() stationId!: string;
}
export class FavoritesQueryDto {
  @ApiPropertyOptional({ type: 'integer', default: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page = 1;
  @ApiPropertyOptional({ type: 'integer', default: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
}
export class NearbyQueryDto extends StationListQueryDto {
  @ApiProperty({ minimum: -90, maximum: 90 }) @Type(() => Number) @IsNumber() @Min(-90) @Max(90) latitude!: number;
  @ApiProperty({ minimum: -180, maximum: 180 }) @Type(() => Number) @IsNumber() @Min(-180) @Max(180) longitude!: number;
  @ApiPropertyOptional({ type: 'integer', default: 10000, maximum: 50000 }) @Type(() => Number) @IsOptional()
  @IsInt() @Min(100) @Max(50000) radiusMeters = 10000;
}
export class StationResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() city!: string;
  @ApiProperty() countryCode!: string;
  @ApiProperty() latitude!: number;
  @ApiProperty() longitude!: number;
  @ApiPropertyOptional({ nullable: true }) distanceMeters?: number | null;
}
export class StationDetailDto extends StationResponseDto {
  @ApiPropertyOptional({ nullable: true }) description!: string | null;
  @ApiProperty() addressLine1!: string;
  @ApiPropertyOptional({ nullable: true }) addressLine2!: string | null;
  @ApiProperty() timezone!: string;
  @ApiProperty() openingType!: string;
  @ApiProperty({ type: 'array', items: { type: 'object' } }) operatingHours!: object[];
  @ApiProperty({ type: 'array', items: { type: 'object' } }) media!: object[];
  @ApiProperty({ type: 'array', items: { type: 'object' } }) amenities!: object[];
  @ApiPropertyOptional({ nullable: true }) isFavorite!: boolean | null;
}
export class ConnectorResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() connectorStandard!: string;
  @ApiProperty() powerType!: string;
  @ApiPropertyOptional({ nullable: true }) maxPowerKw!: string | null;
  @ApiProperty() status!: string;
}
export class ChargerResponseDto {
  @ApiProperty() id!: string;
  @ApiPropertyOptional({ nullable: true }) manufacturer!: string | null;
  @ApiPropertyOptional({ nullable: true }) model!: string | null;
  @ApiProperty() connectionStatus!: string;
  @ApiProperty({ type: 'array', items: { type: 'object' } }) evses!: object[];
}
export class EvseResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() evseUid!: string;
  @ApiProperty() chargingDeviceId!: string;
  @ApiProperty() connectionStatus!: string;
  @ApiProperty({ type: [ConnectorResponseDto] }) connectors!: ConnectorResponseDto[];
}
export class CompatibilityResponseDto {
  @ApiProperty({ format: 'uuid' }) vehicleId!: string;
  @ApiProperty({ format: 'uuid' }) stationId!: string;
  @ApiProperty() basis!: string;
  @ApiProperty() verified!: boolean;
  @ApiProperty({ type: 'array', items: { type: 'object' } }) matches!: object[];
}
export class AvailabilityResponseDto {
  @ApiProperty() status!: string;
  @ApiProperty() totalConnectors!: number;
  @ApiProperty() available!: number;
  @ApiProperty() unknown!: number;
  @ApiProperty() charging!: number;
  @ApiProperty() faulted!: number;
}
export class PublicTariffComponentDto {
  @ApiProperty() componentType!:string;
  @ApiProperty() pricePerUnit!:string;
  @ApiProperty() stepSize!:number;
  @ApiProperty() taxRate!:string;
  @ApiProperty() taxInclusive!:boolean;
  @ApiProperty() unit!:string;
}
export class PublicTariffElementDto {
  @ApiProperty() sequence!:number;
  @ApiProperty({type:'object',additionalProperties:true}) restrictions!:object;
  @ApiProperty({type:PublicTariffComponentDto,isArray:true}) components!:PublicTariffComponentDto[];
}
export class PublicTariffDto {
  @ApiProperty({type:String,nullable:true}) id!:string|null;
  @ApiProperty() name!:string;
  @ApiProperty({type:String,nullable:true}) description!:string|null;
  @ApiProperty() currency!:string;
  @ApiProperty() tariffType!:string;
  @ApiProperty() priceKind!:string;
  @ApiProperty() estimate!:boolean;
  @ApiProperty({type:PublicTariffElementDto,isArray:true}) elements!:PublicTariffElementDto[];
}
export class TariffReadResponseDto {
  @ApiProperty({ nullable: true }) assignmentId!: string | null;
  @ApiProperty() priority!: number;
  @ApiProperty() scope!: string;
  @ApiPropertyOptional({ nullable: true }) scopeId!: string | null;
  @ApiProperty({type:PublicTariffDto}) tariff!:PublicTariffDto;
}
export class StationTariffQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Resolve the exact currently effective price for this connector' })
  @IsOptional() @IsUUID() connectorId?: string;
}
export class FavoriteStatusDto {
  @ApiProperty({ format: 'uuid' }) stationId!: string;
  @ApiProperty() isFavorite!: boolean;
}
