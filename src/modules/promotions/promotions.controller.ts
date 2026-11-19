import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiDataResponse, ResponseMessage } from '../../common/api-response.js';
import { Public } from '../../common/public.decorator.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { CouponValidationResponseDto, PromotionListQueryDto, PromotionResponseDto, ValidateCouponDto } from './promotions.dto.js';
import { PromotionsService } from './promotions.service.js';

@ApiTags('promotions') @Controller({ path: 'promotions', version: '1' })
export class PromotionsController {
  constructor(@Inject(PromotionsService) private readonly promotions: PromotionsService) {}
  @Get() @Public() @ApiOperation({ summary: 'Currently published public offers' })
  @ApiDataResponse(PromotionResponseDto, { array: true, paginated: true })
  @ResponseMessage('Records fetched successfully')
  list(@Query() query: PromotionListQueryDto) { return this.promotions.list(query); }
}
@ApiTags('coupons') @ApiBearerAuth() @Controller({ path: 'coupons', version: '1' })
export class CouponsController {
  constructor(@Inject(PromotionsService) private readonly promotions: PromotionsService) {}
  @Post('validate') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Check a public coupon without redeeming or quoting a final discount' })
  @ApiDataResponse(CouponValidationResponseDto)
  validate(@Req() request: AuthenticatedRequest, @Body() body: ValidateCouponDto) {
    return this.promotions.validate(request.auth!.userId, body);
  }
}
