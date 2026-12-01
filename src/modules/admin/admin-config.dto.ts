import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsNumber, ValidateIf,
  IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';

export class AdminOrganizationCreateDto {
  @ApiProperty() @IsString() @Length(2,200) name!:string;
  @ApiProperty() @Matches(/^[a-z0-9][a-z0-9-]{1,218}$/) slug!:string;
  @ApiProperty() @Matches(/^[A-Z]{2}$/) countryCode!:string;
  @ApiProperty() @Matches(/^[A-Z]{3}$/) currency!:string;
  @ApiProperty() @IsString() @Length(3,60) timezone!:string;
}
export class AdminOrganizationVerificationDto {
  @ApiProperty() @IsString() @Length(2,255) legalName!:string;
  @ApiProperty() @IsString() @Length(2,100) registrationNumber!:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined) @IsString() @Length(2,100) taxNumber?:string;
}
export class AdminOrganizationSettingsDto {
  @ApiProperty() @IsBoolean() publicStationListing!:boolean;
  @ApiProperty() @IsBoolean() reservationEnabled!:boolean;
  @ApiProperty() @IsBoolean() walletEnabled!:boolean;
}
export class AdminStationCreateDto {
  @ApiProperty() @IsUUID() organizationId!:string;
  @ApiProperty() @IsString() @Length(2,200) name!:string;
  @ApiProperty() @Matches(/^[a-z0-9][a-z0-9-]{1,218}$/) slug!:string;
  @ApiProperty() @IsString() @Length(1,255) addressLine1!:string;
  @ApiProperty() @IsString() @Length(1,120) city!:string;
  @ApiProperty() @Matches(/^[A-Z]{2}$/) countryCode!:string;
  @ApiProperty() @IsNumber() @Min(-90) @Max(90) latitude!:number;
  @ApiProperty() @IsNumber() @Min(-180) @Max(180) longitude!:number;
  @ApiProperty() @IsString() @Length(3,60) timezone!:string;
  @ApiProperty() @IsBoolean() isPublic!:boolean;
  @ApiProperty() @IsIn(['24_HOURS','SCHEDULED']) openingType!:'24_HOURS'|'SCHEDULED';
}
export class AdminStationUpdateDto {
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined) @IsString() @Length(2,200) name?:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined) @IsString() @Length(1,255) addressLine1?:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined) @IsString() @Length(1,120) city?:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined) @IsNumber() @Min(-90) @Max(90) latitude?:number;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined) @IsNumber() @Min(-180) @Max(180) longitude?:number;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined) @IsBoolean() isPublic?:boolean;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined) @IsIn(['24_HOURS','SCHEDULED']) openingType?:'24_HOURS'|'SCHEDULED';
}
export class AdminStationHourDto {
  @ApiProperty({ minimum:1, maximum:7, description:'ISO weekday: Monday 1 through Sunday 7' })
  @IsInt() @Min(1) @Max(7) dayOfWeek!:number;
  @ApiProperty() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) opensAt!:string;
  @ApiProperty() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) closesAt!:string;
  @ApiProperty() @IsBoolean() isClosed!:boolean;
}
export class AdminStationClosureDto {
  @ApiProperty() @IsString() startsAt!:string;
  @ApiProperty() @IsString() endsAt!:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined) @IsString() @Length(1,255) reason?:string;
}
export class AdminChargerCreateDto {
  @ApiProperty() @IsUUID() stationId!:string;
  @ApiProperty() @IsString() @Length(1,255) identity!:string;
  @ApiProperty() @IsIn(['1.6J','2.0.1']) protocolVersion!:'1.6J'|'2.0.1';
  @ApiProperty() @Matches(/^[A-Z][A-Z0-9_]{0,99}$/) credentialEnvKey!:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined) @IsString() @Length(1,120) manufacturer?:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined) @IsString() @Length(1,120) model?:string;
}
export class AdminHardwareCapabilityDto {
  @ApiProperty() @IsString() @Length(2,100) capabilityKey!:string;
  @ApiProperty() @IsBoolean() isSupported!:boolean;
}
export class AdminEvseCreateDto {
  @ApiProperty() @IsString() @Length(1,100) evseUid!:string;
  @ApiProperty() @IsInt() @Min(1) @Max(9999) numericId!:number;
}
export class AdminConnectorCreateDto {
  @ApiProperty() @IsUUID() evseId!:string;
  @ApiProperty() @IsInt() @Min(1) @Max(100) connectorNumber!:number;
  @ApiProperty() @IsString() @Length(3,40) standard!:string;
  @ApiProperty() @IsIn(['AC_1_PHASE','AC_3_PHASE','DC']) powerType!:string;
}
export class AdminQrIssueDto {
  @ApiProperty() @IsUUID() stationId!:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined) @IsUUID() evseId?:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined) @IsUUID() connectorId?:string;
}
export class AdminTariffCreateDto {
  @ApiProperty() @IsUUID() organizationId!:string;
  @ApiProperty() @IsString() @Length(2,150) name!:string;
  @ApiProperty() @Matches(/^[A-Z]{3}$/) currency!:string;
  @ApiProperty() @Matches(/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/) pricePerKwh!:string;
}
export class AdminTariffAssignmentDto {
  @ApiProperty() @IsUUID() stationId!:string;
  @ApiProperty() @IsUUID() tariffId!:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined) @IsUUID() evseId?:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined) @IsUUID() connectorId?:string;
}
