import { Body, Controller, HttpCode, HttpStatus, Inject, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { AuthenticatedRequest } from './access.guard.js';
import { AuthService } from './auth.service.js';
import { AuthTokensDto, GoogleLinkDto, GoogleLinkResponseDto, OtpChallengeResponseDto, OtpRequestDto, OtpVerifyDto, RefreshDto,
  SocialLoginDto, SocialNonceResponseDto } from './auth.dto.js';
import { ApiDataResponse, ApiErrorResponseDto, ApiStandardResponse } from '../../common/api-response.js';
import { Public } from '../../common/public.decorator.js';

@ApiTags('auth')
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Post('otp/request')
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 5, ttl: 15 * 60_000 } })
  @ApiOperation({ summary: 'Request email login OTP (SMS unavailable)' })
  @ApiDataResponse(OtpChallengeResponseDto, { status: 202, description: 'Challenge created and sent' })
  @ApiResponse({ status: 503, description: 'Resend delivery or hash key is unavailable; SMS is disabled' })
  requestOtp(@Body() body: OtpRequestDto) {
    return this.auth.requestOtp(body.channel, body.destination);
  }

  @Post('otp/verify')
  @Public()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Verify OTP and create a session' })
  @ApiDataResponse(AuthTokensDto)
  verifyOtp(@Body() body: OtpVerifyDto) { return this.auth.verifyOtp(body); }

  @Post('social/nonce')
  @Public()
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Issue one-time nonce for Google login or linking' })
  @ApiDataResponse(SocialNonceResponseDto, { status: 201, description: 'Social nonce issued' })
  socialNonce() { return this.auth.createSocialNonce(); }

  @Post('social')
  @Public()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Verify Google identity token and create a session' })
  @ApiDataResponse(AuthTokensDto)
  @ApiResponse({ status: 409, description: 'Existing account requires explicit linking', type: ApiErrorResponseDto })
  @ApiResponse({ status: 503, description: 'Provider client IDs or signing key are not configured' })
  social(@Body() body: SocialLoginDto) { return this.auth.loginSocial(body); }

  @Post('social/link')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Link a verified Google identity to the signed-in account' })
  @ApiDataResponse(GoogleLinkResponseDto)
  @ApiResponse({ status: 409, description: 'Google identity is linked to another account', type: ApiErrorResponseDto })
  linkGoogle(@Req() request: AuthenticatedRequest, @Body() body: GoogleLinkDto) {
    return this.auth.linkGoogle(request.auth!.userId, body);
  }

  @Post('refresh')
  @Public()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  @ApiOperation({ summary: 'Rotate refresh token' })
  @ApiDataResponse(AuthTokensDto)
  refresh(@Body() body: RefreshDto) { return this.auth.refresh(body.refreshToken); }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke current session' })
  @ApiStandardResponse()
  async logout(@Req() request: AuthenticatedRequest): Promise<void> {
    await this.auth.logout(request.auth!.userId, request.auth!.sessionId);
  }

}
