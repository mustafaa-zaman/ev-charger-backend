import { Module } from '@nestjs/common';
import { ReviewsController, StationReviewsController } from './reviews.controller.js';
import { ReviewsService } from './reviews.service.js';

@Module({ controllers: [StationReviewsController, ReviewsController], providers: [ReviewsService] })
export class ReviewsModule {}
