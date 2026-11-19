import { Inject, Injectable } from '@nestjs/common';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { CreateReviewDto, ReviewListQueryDto, UpdateReviewDto } from './reviews.dto.js';

const select = { id: true, station_id: true, rating: true, review_text: true, status: true, created_at: true } as const;
function response(r: { id: string; station_id: string; rating: number; review_text: string | null;
  status: string; created_at: Date }) {
  return { id: r.id, stationId: r.station_id, rating: r.rating,
    reviewText: r.review_text, status: r.status, createdAt: r.created_at };
}
@Injectable()
export class ReviewsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}
  async list(stationId: string, query: ReviewListQueryDto) {
    return this.prisma.withAnonymousTransaction(async (tx) => {
      const station = await tx.station.findFirst({ where: { id: stationId, status: 'ACTIVE', is_public: true }, select: { id: true } });
      if (!station) throw new ApiException('STATION_NOT_FOUND', 'Station not found', 404);
      const where = { station_id: stationId, status: 'PUBLISHED' };
      const total = await tx.stationReview.count({ where });
      const rows = await tx.stationReview.findMany({ where, select,
        orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
        skip: (query.page-1)*query.limit, take: query.limit });
      return paginated(rows.map(response), query.page, query.limit, total);
    });
  }
  async create(userId: string, stationId: string, input: CreateReviewDto) {
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const station = await tx.station.findFirst({ where: { id: stationId, status: 'ACTIVE', is_public: true }, select: { id: true } });
      if (!station) throw new ApiException('STATION_NOT_FOUND', 'Station not found', 404);
      const session = await tx.chargingSession.findFirst({ where: {
        user_id: userId, station_id: stationId, status: 'COMPLETED' },
        select: { id: true }, orderBy: { completed_at: 'desc' } });
      if (!session) throw new ApiException('REVIEW_NOT_ELIGIBLE', 'A completed charging session is required', 403);
      const existing = await tx.stationReview.findFirst({ where: { user_id: userId,
        charging_session_id: session.id }, select: { id: true } });
      if (existing) throw new ApiException('REVIEW_ALREADY_EXISTS', 'Session already reviewed', 409);
      const row = await tx.stationReview.create({ data: { station_id: stationId, user_id: userId,
        charging_session_id: session.id, rating: input.rating, review_text: input.reviewText?.trim() ?? null,
        status: 'PENDING' }, select });
      return response(row);
    });
  }
  async update(userId: string, id: string, input: UpdateReviewDto) {
    if (input.rating === undefined && input.reviewText === undefined) {
      throw new ApiException('EMPTY_REVIEW_UPDATE', 'At least one review field is required', 400);
    }
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const row = await tx.stationReview.findFirst({ where: { id, user_id: userId }, select: { id: true } });
      if (!row) throw new ApiException('REVIEW_NOT_FOUND', 'Review not found', 404);
      const updated = await tx.stationReview.update({ where: { id }, data: {
        ...(input.rating !== undefined ? { rating: input.rating } : {}),
        ...(input.reviewText !== undefined ? { review_text: input.reviewText?.trim() ?? null } : {}),
        status: 'PENDING',
        reviewed_at: null }, select });
      return response(updated);
    });
  }
  async remove(userId: string, id: string) {
    await this.prisma.withRlsContext({ userId }, async (tx) => {
      const changed = await tx.stationReview.deleteMany({ where: { id, user_id: userId } });
      if (!changed.count) throw new ApiException('REVIEW_NOT_FOUND', 'Review not found', 404);
    });
  }
}
