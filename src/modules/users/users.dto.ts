import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUrl, Length, Max, MaxLength, Min, ValidateIf } from 'class-validator';

export class UpdateProfileDto {
  @ApiPropertyOptional()
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Length(1, 100)
  firstName?: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString()
  @MaxLength(100)
  lastName?: string | null;

  @ApiPropertyOptional()
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @MaxLength(10)
  preferredLanguage?: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsUrl({ require_protocol: true, protocols: ['https'] })
  @MaxLength(2048)
  profileImageUrl?: string | null;
}

export class SessionListQueryDto {
  @ApiPropertyOptional({ type: 'integer', default: 1, minimum: 1, maximum: 1_000_000 })
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  page = 1;

  @ApiPropertyOptional({ type: 'integer', default: 20, minimum: 1, maximum: 100 })
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;

  @ApiPropertyOptional({ enum: ['createdAt', 'lastUsedAt'], default: 'createdAt' })
  @IsOptional()
  @IsIn(['createdAt', 'lastUsedAt'])
  sortBy: 'createdAt' | 'lastUsedAt' = 'createdAt';

  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder: 'asc' | 'desc' = 'desc';

  @ApiPropertyOptional({ maxLength: 30 })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  platform?: string;
}

export class UserProfileResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() firstName!: string;
  @ApiPropertyOptional({ nullable: true }) lastName?: string | null;
  @ApiPropertyOptional({ nullable: true }) email?: string | null;
  @ApiPropertyOptional({ nullable: true }) phoneE164?: string | null;
  @ApiPropertyOptional({ nullable: true }) profileImageUrl?: string | null;
  @ApiPropertyOptional({ nullable: true }) preferredLanguage?: string | null;
  @ApiPropertyOptional({ nullable: true, format: 'date-time' }) emailVerifiedAt?: Date | null;
  @ApiPropertyOptional({ nullable: true, format: 'date-time' }) phoneVerifiedAt?: Date | null;
  @ApiProperty() status!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
}

export class UserRoleResponseDto {
  @ApiProperty() key!: string;
  @ApiProperty({ enum: ['PLATFORM', 'ORGANIZATION'] }) scope!: 'PLATFORM' | 'ORGANIZATION';
  @ApiProperty({ format: 'uuid', nullable: true }) organizationId!: string | null;
  @ApiProperty({ enum: ['ALL_STATIONS', 'ASSIGNED_STATIONS'], nullable: true })
  accessScope!: 'ALL_STATIONS' | 'ASSIGNED_STATIONS' | null;
}

export class UserMeResponseDto extends UserProfileResponseDto {
  @ApiProperty({ type: () => [UserRoleResponseDto] }) roles!: UserRoleResponseDto[];
}

export class UserSessionResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiPropertyOptional({ nullable: true }) deviceId?: string | null;
  @ApiPropertyOptional({ nullable: true }) deviceName?: string | null;
  @ApiPropertyOptional({ nullable: true }) platform?: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
  @ApiPropertyOptional({ nullable: true, format: 'date-time' }) lastUsedAt?: Date | null;
  @ApiProperty({ format: 'date-time' }) expiresAt!: Date;
}
