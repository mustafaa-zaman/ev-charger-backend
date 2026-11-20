import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';

export class AdminListQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000)
  page = 1;
  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 }) @Type(() => Number) @IsInt() @Min(1) @Max(100)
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
