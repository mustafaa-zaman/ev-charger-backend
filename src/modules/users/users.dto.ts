import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUrl, Length, Max, MaxLength, Min } from 'class-validator';

export class UpdateProfileDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 100)
  firstName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  lastName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(10)
  preferredLanguage?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl({ require_protocol: true })
  profileImageUrl?: string;
}

export class SessionListQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 1_000_000 })
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  page = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;
}

export class UserProfileResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() first_name!: string;
  @ApiPropertyOptional({ nullable: true }) last_name?: string | null;
  @ApiPropertyOptional({ nullable: true }) email?: string | null;
  @ApiPropertyOptional({ nullable: true }) phone_e164?: string | null;
  @ApiPropertyOptional({ nullable: true }) profile_image_url?: string | null;
  @ApiPropertyOptional({ nullable: true }) preferred_language?: string | null;
  @ApiPropertyOptional({ nullable: true, format: 'date-time' }) email_verified_at?: Date | null;
  @ApiPropertyOptional({ nullable: true, format: 'date-time' }) phone_verified_at?: Date | null;
  @ApiProperty() status!: string;
  @ApiProperty({ format: 'date-time' }) created_at!: Date;
}

export class UserSessionResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiPropertyOptional({ nullable: true }) device_id?: string | null;
  @ApiPropertyOptional({ nullable: true }) device_name?: string | null;
  @ApiPropertyOptional({ nullable: true }) platform?: string | null;
  @ApiProperty({ format: 'date-time' }) created_at!: Date;
  @ApiPropertyOptional({ nullable: true, format: 'date-time' }) last_used_at?: Date | null;
  @ApiProperty({ format: 'date-time' }) expires_at!: Date;
}
