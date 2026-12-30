import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsNumber, ValidateIf,
  IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';
import { IsAbsoluteDateTime } from '../../common/absolute-datetime.js';
import { CONNECTOR_STANDARD_SCHEMA, IsConnectorStandard } from '../../common/connector-standard.js';

export class AdminOrganizationCreateDto {
  @ApiProperty() @IsString() @Length(2,200) name!:string;
  @ApiProperty() @Matches(/^[a-z0-9][a-z0-9-]{1,218}$/) slug!:string;
  @ApiProperty() @Matches(/^[A-Z]{2}$/) countryCode!:string;
  @ApiProperty() @Matches(/^[A-Z]{3}$/) currency!:string;
  @ApiProperty() @IsString() @Length(3,60) timezone!:string;
}
export class AdminFirstOrganizationOwnerDto {
  @ApiProperty({format:'uuid'}) @IsUUID() userId!:string;
}
export class AdminOrganizationVerificationDto {
  @ApiProperty() @IsString() @Length(2,255) legalName!:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined)
  @IsString() @Length(2,100) @Matches(/\S/) registrationNumber?:string;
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
  @ApiProperty({format:'date-time'}) @IsAbsoluteDateTime() startsAt!:string;
  @ApiProperty({format:'date-time'}) @IsAbsoluteDateTime() endsAt!:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined) @IsString() @Length(1,255) reason?:string;
}
export class AdminStationClosureUpdateDto {
  @ApiPropertyOptional({format:'date-time'}) @ValidateIf((_, value) => value !== undefined)
  @IsAbsoluteDateTime() startsAt?:string;
  @ApiPropertyOptional({format:'date-time'}) @ValidateIf((_, value) => value !== undefined)
  @IsAbsoluteDateTime() endsAt?:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined)
  @IsString() @Length(1,255) reason?:string;
}
export class AdminChargerCreateDto {
  @ApiProperty() @IsUUID() stationId!:string;
  @ApiProperty() @Matches(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/) identity!:string;
  @ApiProperty() @IsIn(['1.6J','2.0.1']) protocolVersion!:'1.6J'|'2.0.1';
  @ApiPropertyOptional({writeOnly:true,description:'Optional device password; generated when omitted'})
  @ValidateIf((_, value) => value !== undefined) @Matches(/^[\x21-\x7e]{16,128}$/) password?:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined) @IsString() @Length(1,120) manufacturer?:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined) @IsString() @Length(1,120) model?:string;
}
export class AdminChargerMetadataDto {
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined)
  @IsString() @Length(1,120) manufacturer?:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined)
  @IsString() @Length(1,120) model?:string;
}
export class AdminChargerCredentialDto {
  @ApiPropertyOptional({writeOnly:true,description:'Optional device password; generated when omitted'})
  @ValidateIf((_, value) => value !== undefined) @Matches(/^[\x21-\x7e]{16,128}$/) password?:string;
  @ApiPropertyOptional({format:'date-time',description:'Credential expiry with Z or an explicit UTC offset'})
  @ValidateIf((_, value) => value !== undefined) @IsAbsoluteDateTime() validUntil?:string;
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
  @ApiProperty(CONNECTOR_STANDARD_SCHEMA) @IsConnectorStandard() standard!:string;
  @ApiProperty() @IsIn(['AC_1_PHASE','AC_3_PHASE','DC']) powerType!:string;
  @ApiPropertyOptional({description:'Positive kW, up to four decimal places; decimal(12,4)'})
  @Transform(({value}) => typeof value === 'number' ? String(value) : value)
  @ValidateIf((_, value) => value !== undefined)
  @Matches(/^(?:0\.(?=\d*[1-9])\d{1,4}|[1-9]\d{0,7}(?:\.\d{1,4})?)$/)
  maxPowerKw?:string;
}
export class AdminConnectorUpdateDto {
  @ApiPropertyOptional(CONNECTOR_STANDARD_SCHEMA) @ValidateIf((_, value) => value !== undefined)
  @IsConnectorStandard() standard?:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined)
  @IsIn(['AC_1_PHASE','AC_3_PHASE','DC']) powerType?:string;
  @ApiPropertyOptional({description:'Positive kW, up to four decimal places; decimal(12,4)'})
  @Transform(({value}) => typeof value === 'number' ? String(value) : value)
  @ValidateIf((_, value) => value !== undefined)
  @Matches(/^(?:0\.(?=\d*[1-9])\d{1,4}|[1-9]\d{0,7}(?:\.\d{1,4})?)$/)
  maxPowerKw?:string;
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
  @ApiPropertyOptional({minimum:0,maximum:32767,default:100})
  @ValidateIf((_, value) => value !== undefined) @IsInt() @Min(0) @Max(32767) priority?:number;
  @ApiPropertyOptional({format:'date-time'}) @ValidateIf((_, value) => value !== undefined)
  @IsAbsoluteDateTime() validFrom?:string;
  @ApiPropertyOptional({format:'date-time'}) @ValidateIf((_, value) => value !== undefined)
  @IsAbsoluteDateTime() validTo?:string;
}
export class AdminTariffUpdateDto {
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined)
  @IsString() @Length(2,150) name?:string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined)
  @Matches(/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/) pricePerKwh?:string;
}
export class AdminTariffStatusDto {
  @ApiProperty({enum:['ACTIVE','INACTIVE']}) @IsIn(['ACTIVE','INACTIVE']) status!:'ACTIVE'|'INACTIVE';
}
export class AdminTariffAssignmentUpdateDto {
  @ApiPropertyOptional({minimum:0,maximum:32767})
  @ValidateIf((_, value) => value !== undefined) @IsInt() @Min(0) @Max(32767) priority?:number;
  @ApiPropertyOptional({format:'date-time',nullable:true})
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsAbsoluteDateTime() validFrom?:string|null;
  @ApiPropertyOptional({format:'date-time',nullable:true})
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsAbsoluteDateTime() validTo?:string|null;
}
export class AdminBillingSettingsDto {
  @ApiPropertyOptional({nullable:true}) @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsBoolean() deferredBillingEnabled?:boolean|null;
  @ApiPropertyOptional({format:'uuid',nullable:true})
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsUUID() defaultTariffId?:string|null;
  @ApiPropertyOptional({nullable:true})
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @Matches(/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/) chargingRatePerKwh?:string|null;
  @ApiPropertyOptional({nullable:true})
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsBoolean() reservationEnabled?:boolean|null;
  @ApiPropertyOptional({nullable:true})
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsBoolean() reservationRequired?:boolean|null;
  @ApiPropertyOptional({nullable:true})
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @Matches(/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/) reservationFee?:string|null;
  @ApiPropertyOptional({nullable:true})
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @Matches(/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/) cancellationFee?:string|null;
  @ApiPropertyOptional({nullable:true})
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @Matches(/^(0|[1-9]\d{0,13})(\.\d{1,4})?$/) taxRate?:string|null;
  @ApiPropertyOptional({nullable:true})
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsBoolean() taxInclusive?:boolean|null;
}
export class AdminPlatformSettingsDto {
  @ApiPropertyOptional({minimum:1,maximum:100})
  @ValidateIf((_, value) => value !== undefined)
  @IsInt() @Min(1) @Max(100) maxUnpaidChargingSessions?:number;
  @ApiPropertyOptional({nullable:true}) @ValidateIf((_, value) => value !== undefined && value !== null)
  @Matches(/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/) chargingRatePerKwh?:string|null;
  @ApiPropertyOptional({nullable:true}) @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsBoolean() deferredBillingEnabled?:boolean|null;
  @ApiPropertyOptional({nullable:true}) @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsBoolean() reservationEnabled?:boolean|null;
  @ApiPropertyOptional({nullable:true}) @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsBoolean() reservationRequired?:boolean|null;
  @ApiPropertyOptional({nullable:true}) @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsInt() @Min(1) @Max(60) slotMinutes?:number|null;
  @ApiPropertyOptional({nullable:true}) @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsInt() @Min(1) maxDurationMinutes?:number|null;
  @ApiPropertyOptional({nullable:true}) @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsInt() @Min(1) maxAdvanceDays?:number|null;
  @ApiPropertyOptional({nullable:true}) @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsInt() @Min(0) gracePeriodMinutes?:number|null;
  @ApiPropertyOptional({nullable:true}) @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsInt() @Min(0) cancellationCutoffMinutes?:number|null;
  @ApiPropertyOptional({nullable:true}) @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsIn(['EXPIRE','RETAIN_FEE','CREDIT']) noShowBehavior?:string|null;
  @ApiPropertyOptional({nullable:true}) @ValidateIf((_, value) => value !== undefined && value !== null)
  @Matches(/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/) noShowFee?:string|null;
  @ApiPropertyOptional({nullable:true}) @ValidateIf((_, value) => value !== undefined && value !== null)
  @Matches(/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/) reservationFee?:string|null;
  @ApiPropertyOptional({nullable:true}) @ValidateIf((_, value) => value !== undefined && value !== null)
  @Matches(/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/) cancellationFee?:string|null;
  @ApiPropertyOptional({nullable:true}) @ValidateIf((_, value) => value !== undefined && value !== null)
  @Matches(/^(0|[1-9]\d{0,13})(\.\d{1,4})?$/) taxRate?:string|null;
  @ApiPropertyOptional({nullable:true}) @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsBoolean() taxInclusive?:boolean|null;
}
export class AdminPlatformSettingsCreateDto extends AdminPlatformSettingsDto {
  @ApiProperty() @Matches(/^[A-Z]{2}$/) countryCode!:string;
  @ApiProperty() @Matches(/^[A-Z]{3}$/) currency!:string;
}
