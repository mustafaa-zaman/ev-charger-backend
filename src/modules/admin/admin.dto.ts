import { ApiExtraModels, ApiProperty, ApiPropertyOptional, OmitType,
  getSchemaPath } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, Min, ValidateIf } from 'class-validator';
import { IsAbsoluteDateTime } from '../../common/absolute-datetime.js';
import { ManagementPaginationDto } from '../../common/pagination.js';

export class AdminPendingStartResolutionDto {
  @ApiProperty({description:'Nonsecret reference to charger-side proof of no active transaction'})
  @IsString() @Length(8,200) evidenceReference!:string;
  @ApiProperty({format:'date-time',description:'Time of the verified charger-side observation'})
  @IsAbsoluteDateTime() observedAt!:string;
}

export class AdminListQueryDto extends ManagementPaginationDto {
  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' }) @IsOptional() @IsIn(['asc','desc'])
  sortOrder: 'asc' | 'desc' = 'desc';
  @ApiPropertyOptional({ maxLength: 30 }) @IsOptional() @IsString() @Length(1,30)
  status?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID()
  organizationId?: string;
}
export class AdminPagedQueryDto extends OmitType(AdminListQueryDto,
  ['status','organizationId'] as const) {}
export class AdminStatusQueryDto extends OmitType(AdminListQueryDto,
  ['organizationId'] as const) {}
export class AdminOrganizationQueryDto extends OmitType(AdminListQueryDto,
  ['status'] as const) {}
export class AdminQrListQueryDto extends AdminListQueryDto {
  @ApiPropertyOptional({enum:['ACTIVE','REVOKED']}) @IsOptional()
  @IsIn(['ACTIVE','REVOKED']) declare status?:string;
  @ApiPropertyOptional({format:'uuid'}) @IsOptional() @IsUUID() stationId?:string;
  @ApiPropertyOptional({format:'uuid'}) @IsOptional() @IsUUID() evseId?:string;
  @ApiPropertyOptional({format:'uuid'}) @IsOptional() @IsUUID() connectorId?:string;
}
export class AdminClosureListQueryDto extends ManagementPaginationDto {}
export class AdminConnectorSpecResponseDto {
  @ApiProperty({format:'uuid'}) id!:string;
  @ApiProperty({format:'uuid'}) deviceId!:string;
  @ApiProperty({format:'uuid'}) evseId!:string;
  @ApiProperty() standard!:string;
  @ApiProperty() powerType!:string;
  @ApiProperty({type:String,nullable:true}) maxPowerKw!:string|null;
}
export class AdminConnectorCreateResponseDto {
  @ApiProperty({format:'uuid'}) id!:string;
  @ApiProperty({format:'uuid'}) deviceId!:string;
  @ApiProperty({format:'uuid'}) evseId!:string;
  @ApiProperty() status!:string;
  @ApiProperty({type:String,nullable:true}) maxPowerKw!:string|null;
}
export class AdminChargerMetadataResponseDto {
  @ApiProperty({format:'uuid'}) id!:string;
  @ApiProperty({type:String,nullable:true}) manufacturer!:string|null;
  @ApiProperty({type:String,nullable:true}) model!:string|null;
}
export class AdminQrMetadataResponseDto {
  @ApiProperty({format:'uuid'}) id!:string;
  @ApiProperty({format:'uuid'}) organizationId!:string;
  @ApiProperty({format:'uuid'}) stationId!:string;
  @ApiProperty({type:String,format:'uuid',nullable:true}) evseId!:string|null;
  @ApiProperty({type:String,format:'uuid',nullable:true}) connectorId!:string|null;
  @ApiProperty({enum:['ACTIVE','REVOKED']}) status!:string;
  @ApiProperty({format:'date-time'}) issuedAt!:Date;
  @ApiProperty({format:'date-time'}) updatedAt!:Date;
  @ApiProperty({type:Date,format:'date-time',nullable:true}) revokedAt!:Date|null;
}
export class AdminCapabilityResponseDto {
  @ApiProperty() capabilityKey!:string;
  @ApiProperty() isSupported!:boolean;
  @ApiProperty({type:Date,format:'date-time',nullable:true}) verifiedAt!:Date|null;
}
export class AdminCapabilitiesResponseDto {
  @ApiProperty({format:'uuid'}) chargerId!:string;
  @ApiProperty({type:AdminCapabilityResponseDto,isArray:true})
  capabilities!:AdminCapabilityResponseDto[];
}
export class AdminClosureResponseDto {
  @ApiProperty({format:'uuid'}) id!:string;
  @ApiProperty({format:'uuid'}) stationId!:string;
  @ApiProperty({format:'date-time'}) startsAt!:Date;
  @ApiProperty({format:'date-time'}) endsAt!:Date;
  @ApiProperty({type:String,nullable:true}) reason!:string|null;
  @ApiPropertyOptional({format:'date-time'}) createdAt?:Date;
  @ApiPropertyOptional({format:'date-time'}) updatedAt?:Date;
  @ApiPropertyOptional({type:String,format:'uuid',nullable:true}) createdByUserId?:string|null;
  @ApiPropertyOptional() deleted?:boolean;
}
export class AdminClosureDeleteResponseDto {
  @ApiProperty({format:'uuid'}) id!:string;
  @ApiProperty({format:'uuid'}) stationId!:string;
  @ApiPropertyOptional({example:true,description:'Future closure removed'}) deleted?:true;
  @ApiPropertyOptional({example:true,description:'Active closure ended early; row retained'}) ended?:true;
}
export class AdminRefundResponseDto {
  @ApiProperty({format:'uuid'}) id!:string;
  @ApiProperty({type:String,nullable:true}) providerRefundId!:string|null;
  @ApiProperty() amount!:string;
  @ApiProperty() currency!:string;
  @ApiProperty() status!:string;
  @ApiProperty({format:'date-time'}) createdAt!:Date;
  @ApiProperty({type:Date,format:'date-time',nullable:true}) processedAt!:Date|null;
}
export class AdminInvoiceItemResponseDto {
  @ApiProperty({format:'uuid'}) id!:string;
  @ApiProperty() description!:string;
  @ApiProperty() itemType!:string;
  @ApiProperty() quantity!:string;
  @ApiProperty() unitPrice!:string;
  @ApiProperty() taxRate!:string;
  @ApiProperty() taxAmount!:string;
  @ApiProperty() lineTotal!:string;
}
export class AdminInvoiceSettlementResponseDto {
  @ApiProperty({format:'uuid'}) id!:string;
  @ApiProperty() amountApplied!:string;
  @ApiProperty({format:'date-time'}) appliedAt!:Date;
  @ApiProperty({type:String,format:'uuid',nullable:true}) paymentId!:string|null;
  @ApiProperty({type:String,format:'uuid',nullable:true}) walletTransactionId!:string|null;
}
export class AdminCreditNoteResponseDto {
  @ApiProperty({format:'uuid'}) id!:string;
  @ApiProperty() number!:string;
  @ApiProperty() amount!:string;
  @ApiProperty() currency!:string;
  @ApiProperty({type:String,nullable:true}) reason!:string|null;
  @ApiProperty({format:'date-time'}) issuedAt!:Date;
}
export class AdminPaymentDetailResponseDto {
  @ApiProperty({format:'uuid'}) id!:string;
  @ApiProperty({format:'uuid'}) paymentIntentId!:string;
  @ApiProperty({format:'uuid'}) userId!:string;
  @ApiProperty({type:String,format:'uuid',nullable:true}) organizationId!:string|null;
  @ApiProperty() provider!:string;
  @ApiProperty({type:String,nullable:true}) providerOrderId!:string|null;
  @ApiProperty({type:String,nullable:true}) providerPaymentId!:string|null;
  @ApiProperty() purpose!:string;
  @ApiProperty() status!:string;
  @ApiProperty() paymentIntentStatus!:string;
  @ApiProperty() amount!:string;
  @ApiProperty() amountCaptured!:string;
  @ApiProperty({type:String,nullable:true}) amountAuthorized!:string|null;
  @ApiProperty() currency!:string;
  @ApiProperty({type:String,format:'uuid',nullable:true}) chargingSessionId!:string|null;
  @ApiProperty({type:String,format:'uuid',nullable:true}) reservationId!:string|null;
  @ApiProperty({type:String,format:'uuid',nullable:true}) walletId!:string|null;
  @ApiProperty({type:[String],format:'uuid'}) invoiceIds!:string[];
  @ApiProperty({type:Date,format:'date-time',nullable:true}) authorizedAt!:Date|null;
  @ApiProperty({type:Date,format:'date-time',nullable:true}) capturedAt!:Date|null;
  @ApiProperty({format:'date-time'}) createdAt!:Date;
  @ApiProperty({format:'date-time'}) updatedAt!:Date;
  @ApiProperty({type:AdminRefundResponseDto,isArray:true}) refunds!:AdminRefundResponseDto[];
}
export class AdminInvoiceDetailResponseDto {
  @ApiProperty({format:'uuid'}) id!:string;
  @ApiProperty({format:'uuid'}) organizationId!:string;
  @ApiProperty({format:'uuid'}) userId!:string;
  @ApiProperty() invoiceNumber!:string;
  @ApiProperty() status!:string;
  @ApiProperty() currency!:string;
  @ApiProperty() subtotal!:string;
  @ApiProperty() taxTotal!:string;
  @ApiProperty() discountTotal!:string;
  @ApiProperty() grandTotal!:string;
  @ApiProperty() settledAmount!:string;
  @ApiProperty() creditAmount!:string;
  @ApiProperty() outstandingAmount!:string;
  @ApiProperty() invoiceType!:string;
  @ApiProperty({type:String,format:'uuid',nullable:true}) chargingSessionId!:string|null;
  @ApiProperty({type:String,format:'uuid',nullable:true}) reservationId!:string|null;
  @ApiProperty({type:Date,format:'date-time',nullable:true}) issuedAt!:Date|null;
  @ApiProperty({type:Date,format:'date-time',nullable:true}) dueAt!:Date|null;
  @ApiProperty({format:'date-time'}) createdAt!:Date;
  @ApiProperty({format:'date-time'}) updatedAt!:Date;
  @ApiProperty({type:AdminInvoiceItemResponseDto,isArray:true}) items!:AdminInvoiceItemResponseDto[];
  @ApiProperty({type:AdminInvoiceSettlementResponseDto,isArray:true})
  settlements!:AdminInvoiceSettlementResponseDto[];
  @ApiProperty({type:AdminCreditNoteResponseDto,isArray:true}) creditNotes!:AdminCreditNoteResponseDto[];
}
export class ManagementStationHourResponseDto {
  @ApiProperty({format:'uuid'}) id!:string;
  @ApiProperty() dayOfWeek!:number;
  @ApiProperty({type:String,nullable:true,example:'09:00:00'}) opensAt!:string|null;
  @ApiProperty({type:String,nullable:true,example:'18:00:00'}) closesAt!:string|null;
  @ApiProperty() isClosed!:boolean;
  @ApiProperty({type:String,format:'date',nullable:true}) validFrom!:string|null;
  @ApiProperty({type:String,format:'date',nullable:true}) validUntil!:string|null;
}
export class ManagementStationClosureResponseDto {
  @ApiProperty({format:'uuid'}) id!:string;
  @ApiProperty({format:'date-time'}) startsAt!:Date;
  @ApiProperty({format:'date-time'}) endsAt!:Date;
  @ApiProperty({type:String,nullable:true}) reason!:string|null;
  @ApiProperty({format:'date-time'}) createdAt!:Date;
  @ApiProperty({format:'date-time'}) updatedAt!:Date;
}
export class OrganizationStationHourResponseDto extends ManagementStationHourResponseDto {
  @ApiProperty({deprecated:true}) day_of_week!:number;
  @ApiProperty({type:String,deprecated:true,nullable:true}) opens_at!:string|null;
  @ApiProperty({type:String,deprecated:true,nullable:true}) closes_at!:string|null;
  @ApiProperty({deprecated:true}) is_closed!:boolean;
  @ApiProperty({type:Date,format:'date-time',nullable:true,deprecated:true}) valid_from!:Date|null;
  @ApiProperty({type:Date,format:'date-time',nullable:true,deprecated:true}) valid_until!:Date|null;
}
export class OrganizationStationClosureResponseDto extends ManagementStationClosureResponseDto {
  @ApiProperty({format:'date-time',deprecated:true}) starts_at!:Date;
  @ApiProperty({format:'date-time',deprecated:true}) ends_at!:Date;
  @ApiProperty({format:'date-time',deprecated:true}) created_at!:Date;
  @ApiProperty({format:'date-time',deprecated:true}) updated_at!:Date;
}
export class ManagementConnectorResponseDto {
  @ApiProperty({format:'uuid'}) id!:string;
  @ApiProperty() connectorNumber!:number;
  @ApiProperty() standard!:string;
  @ApiProperty() powerType!:string;
  @ApiProperty({type:String,nullable:true}) maxPowerKw!:string|null;
  @ApiProperty() status!:string;
}
export class ManagementEvseResponseDto {
  @ApiProperty({format:'uuid'}) id!:string;
  @ApiProperty({type:Number,nullable:true}) evseNumericId!:number|null;
  @ApiProperty() status!:string;
  @ApiProperty({type:ManagementConnectorResponseDto,isArray:true})
  connectors!:ManagementConnectorResponseDto[];
}
export class ManagementChargerResponseDto {
  @ApiProperty({format:'uuid'}) id!:string;
  @ApiProperty({type:String,nullable:true}) manufacturer!:string|null;
  @ApiProperty({type:String,nullable:true}) model!:string|null;
  @ApiProperty() connectionStatus!:string;
  @ApiProperty({type:ManagementEvseResponseDto,isArray:true}) evses!:ManagementEvseResponseDto[];
}
export class ManagementReservationPolicyResponseDto {
  @ApiProperty() enabled!:boolean;
  @ApiProperty() reservationRequired!:boolean;
  @ApiProperty() slotMinutes!:number;
  @ApiProperty() currency!:string;
  @ApiProperty() reservationFee!:string;
  @ApiProperty() taxRate!:string;
  @ApiProperty() taxInclusive!:boolean;
  @ApiProperty() totalPayable!:string;
}
@ApiExtraModels(ManagementReservationPolicyResponseDto)
export class ManagementStationDetailResponseDto {
  @ApiProperty({format:'uuid'}) id!:string;
  @ApiProperty({format:'uuid'}) organizationId!:string;
  @ApiProperty() name!:string;
  @ApiPropertyOptional({type:String,nullable:true}) description?:string|null;
  @ApiProperty() addressLine1!:string;
  @ApiProperty() city!:string;
  @ApiProperty() latitude!:number;
  @ApiProperty() longitude!:number;
  @ApiProperty() countryCode!:string;
  @ApiProperty() timezone!:string;
  @ApiProperty() status!:string;
  @ApiProperty() isPublic!:boolean;
  @ApiProperty() openingType!:string;
  @ApiProperty({type:ManagementStationHourResponseDto,isArray:true})
  hours!:ManagementStationHourResponseDto[];
  @ApiProperty({type:ManagementStationClosureResponseDto,isArray:true})
  closures!:ManagementStationClosureResponseDto[];
  @ApiProperty({type:ManagementChargerResponseDto,isArray:true})
  chargers!:ManagementChargerResponseDto[];
  @ApiPropertyOptional({oneOf:[{$ref:getSchemaPath(ManagementReservationPolicyResponseDto)},
    {type:'object',nullable:true,enum:[null]}]})
  reservationPolicy?:ManagementReservationPolicyResponseDto|null;
  @ApiPropertyOptional({format:'date-time'}) createdAt?:Date;
}
export class OrganizationStationDetailResponseDto extends ManagementStationDetailResponseDto {
  @ApiProperty({oneOf:[{$ref:getSchemaPath(ManagementReservationPolicyResponseDto)},
    {type:'object',nullable:true,enum:[null]}]})
  declare reservationPolicy:ManagementReservationPolicyResponseDto|null;
  @ApiProperty({type:OrganizationStationHourResponseDto,isArray:true})
  declare hours:OrganizationStationHourResponseDto[];
  @ApiProperty({type:OrganizationStationClosureResponseDto,isArray:true})
  declare closures:OrganizationStationClosureResponseDto[];
}

export class AdminUserStatusDto {
  @ApiProperty({ enum: ['ACTIVE','SUSPENDED'] }) @IsIn(['ACTIVE','SUSPENDED'])
  status!: 'ACTIVE' | 'SUSPENDED';
}
export class AdminOrganizationStatusDto {
  @ApiProperty({ enum: ['ACTIVE','SUSPENDED'] }) @IsIn(['ACTIVE','SUSPENDED'])
  status!: 'ACTIVE' | 'SUSPENDED';
}
export class AdminStationStatusDto {
  @ApiProperty({ enum: ['ACTIVE','INACTIVE','MAINTENANCE'] }) @IsIn(['ACTIVE','INACTIVE','MAINTENANCE'])
  status!: 'ACTIVE' | 'INACTIVE' | 'MAINTENANCE';
}
export class AdminReviewStatusDto {
  @ApiProperty({ enum: ['PUBLISHED','REJECTED'] }) @IsIn(['PUBLISHED','REJECTED'])
  status!: 'PUBLISHED' | 'REJECTED';
}
export class AdminTicketStatusDto {
  @ApiProperty({ enum: ['OPEN','IN_PROGRESS','RESOLVED','CLOSED'] })
  @IsIn(['OPEN','IN_PROGRESS','RESOLVED','CLOSED'])
  status!: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED';
}
export class AdminSupportMessageDto {
  @ApiProperty({ minLength: 1, maxLength: 2000 }) @IsString() @Length(1,2000)
  message!: string;
}

/** Writes the existing ReservationPolicy, scoped by the station UUID. */
export class AdminReservationPolicyDto {
  @ApiProperty() @IsBoolean() enabled!: boolean;
  @ApiProperty({enum:['FREE','PAID']}) @IsIn(['FREE','PAID']) feeMode!: 'FREE'|'PAID';
  @ApiProperty({example:'0.000000'}) @Matches(/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/) reservationFee!: string;
  @ApiProperty({example:'INR'}) @IsString() @Length(3,3) currency!: string;
  @ApiProperty({minimum:5,maximum:1440}) @IsInt() @Min(5) @Max(1440) slotMinutes!:number;
  @ApiPropertyOptional({default:false}) @ValidateIf((_, value) => value !== undefined) @IsBoolean() reservationRequired?:boolean;
  @ApiProperty({minimum:5,maximum:1440}) @IsInt() @Min(5) @Max(1440) maxDurationMinutes!:number;
  @ApiProperty({minimum:0,maximum:365}) @IsInt() @Min(0) @Max(365) maxAdvanceDays!:number;
  @ApiProperty({minimum:0,maximum:1440}) @IsInt() @Min(0) @Max(1440) cancellationCutoffMinutes!:number;
  @ApiProperty({minimum:0,maximum:1440}) @IsInt() @Min(0) @Max(1440) gracePeriodMinutes!:number;
  @ApiProperty({enum:['EXPIRE','RETAIN_FEE','CREDIT']})
  @IsIn(['EXPIRE','RETAIN_FEE','CREDIT']) noShowBehavior!: 'EXPIRE'|'RETAIN_FEE'|'CREDIT';
  @ApiProperty({example:'0'}) @Matches(/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/) lateCancellationFee!:string;
  @ApiProperty({example:'0'}) @Matches(/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/) noShowFee!:string;
}
