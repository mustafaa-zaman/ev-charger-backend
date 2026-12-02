import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsString, IsUUID, Length, MaxLength, Matches, ValidateIf } from 'class-validator';
import type { OtpChannel } from './otp-delivery.js';

export class OtpRequestDto {
  @ApiProperty({ enum: ['EMAIL', 'SMS'], description: 'Email via Resend or mobile SMS via TextBee' })
  @IsEnum(['EMAIL', 'SMS'])
  channel!: OtpChannel;

  @ApiProperty({ examples: ['customer@example.com', '+919876543210'],
    description: 'Email address or international E.164 mobile number' })
  @IsString()
  @MaxLength(255)
  destination!: string;
}

export class PhoneLinkRequestDto {
  @ApiProperty({ example: '+919876543210', description: 'International mobile number' })
  @IsString()
  @MaxLength(40)
  destination!: string;
}

export class PhoneLinkVerifyDto extends PhoneLinkRequestDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() challengeId!: string;
  @ApiProperty({ minLength: 6, maxLength: 6 }) @Matches(/^\d{6}$/) code!: string;
}

export class PhoneLinkResponseDto {
  @ApiProperty({ example: true }) linked!: true;
}

export class OtpVerifyDto extends OtpRequestDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  challengeId!: string;

  @ApiProperty({ minLength: 6, maxLength: 6 })
  @Matches(/^\d{6}$/)
  code!: string;

  @ApiPropertyOptional({ description: 'Optional display name for a newly registered user; may be completed later' })
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Length(1, 100)
  firstName?: string;

  @ApiPropertyOptional()
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @MaxLength(255)
  deviceId?: string;
}

export class RefreshDto {
  @ApiProperty()
  @IsString()
  @MaxLength(500)
  refreshToken!: string;
}

export class SocialLoginDto {
  @ApiProperty({ enum: ['GOOGLE'] })
  @IsEnum(['GOOGLE'])
  provider!: 'GOOGLE';

  @ApiProperty({ description: 'Provider-issued identity JWT' })
  @IsString()
  @MaxLength(10000)
  idToken!: string;

  @ApiProperty({ description: 'Nonce from POST /auth/social/nonce' })
  @IsString()
  @MaxLength(100)
  nonce!: string;

  @ApiPropertyOptional({ description: 'Optional display-name fallback when the verified Google token has no valid given_name' })
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Length(1, 100)
  firstName?: string;
}

export class GoogleLinkDto {
  @ApiProperty({ description: 'Google-issued identity JWT' })
  @IsString()
  @MaxLength(10000)
  idToken!: string;

  @ApiProperty({ description: 'Nonce from POST /auth/social/nonce' })
  @IsString()
  @MaxLength(100)
  nonce!: string;
}

export class GoogleLinkResponseDto {
  @ApiProperty({ enum: ['GOOGLE'] }) provider!: 'GOOGLE';
  @ApiProperty({ example: true }) linked!: true;
}

export class AuthTokensDto {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty() accessToken!: string;
  @ApiProperty() refreshToken!: string;
  @ApiProperty() accessExpiresInSeconds!: number;
}

export class OtpChallengeResponseDto {
  @ApiProperty({ format: 'uuid' }) challengeId!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: Date;
}

export class SocialNonceResponseDto {
  @ApiProperty() nonce!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: Date;
}
