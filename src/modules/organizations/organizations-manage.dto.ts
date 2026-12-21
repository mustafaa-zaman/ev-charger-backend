import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { IsArray, IsEmail, IsHexColor, IsIn, IsOptional, IsString, IsUrl, IsUUID,
  Length, Matches } from 'class-validator';
import { AdminBillingSettingsDto, AdminStationCreateDto, AdminTariffCreateDto } from
  '../admin/admin-config.dto.js';

export class OrganizationProfileUpdateDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(2, 200) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() supportEmail?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^\+[1-9]\d{1,14}$/) supportPhoneE164?: string;
  @ApiPropertyOptional() @IsOptional() @IsUrl({ protocols: ['https'], require_protocol: true })
  logoUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsHexColor() brandColor?: string;
}

export class OrganizationMemberCreateDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() userId!: string;
  @ApiProperty({ enum: ['OWNER', 'MANAGER', 'OPERATOR'] })
  @IsIn(['OWNER', 'MANAGER', 'OPERATOR']) role!: 'OWNER'|'MANAGER'|'OPERATOR';
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @IsUUID('4', { each: true })
  stationIds?: string[];
}

export class OrganizationMemberUpdateDto {
  @ApiPropertyOptional({ enum: ['OWNER', 'MANAGER', 'OPERATOR'] }) @IsOptional()
  @IsIn(['OWNER', 'MANAGER', 'OPERATOR']) role?: 'OWNER'|'MANAGER'|'OPERATOR';
  @ApiPropertyOptional({ enum: ['ACTIVE', 'SUSPENDED', 'REVOKED'] }) @IsOptional()
  @IsIn(['ACTIVE', 'SUSPENDED', 'REVOKED']) status?: 'ACTIVE'|'SUSPENDED'|'REVOKED';
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @IsUUID('4', { each: true })
  stationIds?: string[];
}

export class OrganizationStationAssignmentsDto {
  @ApiProperty({ type: [String] }) @IsArray() @IsUUID('4', { each: true }) stationIds!: string[];
}

export class OrganizationStationCreateDto extends OmitType(AdminStationCreateDto,
  ['organizationId', 'countryCode'] as const) {}
export class OrganizationTariffCreateDto extends OmitType(AdminTariffCreateDto,
  ['organizationId', 'currency'] as const) {}
export class OrganizationBillingSettingsDto extends OmitType(AdminBillingSettingsDto,
  ['deferredBillingEnabled'] as const) {}
