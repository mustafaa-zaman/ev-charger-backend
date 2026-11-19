import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiDataResponse, ApiStandardResponse, ResponseMessage } from '../../common/api-response.js';
import { Public } from '../../common/public.decorator.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { CreateReviewDto, ReviewListQueryDto, ReviewResponseDto, UpdateReviewDto } from './reviews.dto.js';
import { ReviewsService } from './reviews.service.js';

@ApiTags('reviews') @Controller({ path: 'stations/:stationId/reviews', version: '1' })
export class StationReviewsController {
  constructor(@Inject(ReviewsService) private readonly reviews: ReviewsService) {}
  @Get() @Public() @ApiOperation({ summary: 'Published reviews for a public station' })
  @ApiDataResponse(ReviewResponseDto, { array: true, paginated: true })
  @ResponseMessage('Records fetched successfully')
  list(@Param('stationId', ParseUUIDPipe) stationId: string, @Query() query: ReviewListQueryDto) {
    return this.reviews.list(stationId, query);
  }
  @Post() @ApiBearerAuth() @ApiOperation({ summary: 'Submit review after completed charging session' })
  @ApiDataResponse(ReviewResponseDto, { status: 201 })
  create(@Req() request: AuthenticatedRequest, @Param('stationId', ParseUUIDPipe) stationId: string,
    @Body() body: CreateReviewDto) { return this.reviews.create(request.auth!.userId, stationId, body); }
}
@ApiTags('reviews') @ApiBearerAuth() @Controller({ path: 'reviews', version: '1' })
export class ReviewsController {
  constructor(@Inject(ReviewsService) private readonly reviews: ReviewsService) {}
  @Patch(':id') @ApiOperation({ summary: 'Edit my review and resubmit for moderation' })
  @ApiDataResponse(ReviewResponseDto)
  update(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateReviewDto) { return this.reviews.update(request.auth!.userId, id, body); }
  @Delete(':id') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Delete my review' })
  @ApiStandardResponse()
  async remove(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    await this.reviews.remove(request.auth!.userId, id);
  }
}
