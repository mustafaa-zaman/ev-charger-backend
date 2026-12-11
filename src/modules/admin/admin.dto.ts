import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, Min, ValidateIf } from 'class-validator';

export class AdminPendingStartResolutionDto {
  @ApiProperty({description:'Nonsecret reference to charger-side proof of no active transaction'})
  @IsString() @Length(8,200) evidenceReference!:string;
  @ApiProperty({format:'date-time',description:'Time of the verified charger-side observation'})
  @IsDateString() observedAt!:string;
}

export class AdminListQueryDto {
  @ApiPropertyOptional({ type: 'integer', default: 1, minimum: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000)
  page = 1;
  @ApiPropertyOptional({ type: 'integer', default: 20, minimum: 1, maximum: 100 }) @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit = 20;
  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' }) @IsOptional() @IsIn(['asc','desc'])
  sortOrder: 'asc' | 'desc' = 'desc';
  @ApiPropertyOptional({ maxLength: 30 }) @IsOptional() @IsString() @Length(1,30)
  status?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID()
  organizationId?: string;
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
