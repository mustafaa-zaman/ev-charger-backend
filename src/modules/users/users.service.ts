import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import type { UpdateProfileDto } from './users.dto.js';
import { paginated } from '../../common/api-response.js';

const profileSelect = {
  id: true, first_name: true, last_name: true, email: true, phone_e164: true,
  profile_image_url: true, preferred_language: true, email_verified_at: true,
  phone_verified_at: true, status: true, created_at: true,
} as const;

@Injectable()
export class UsersService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async me(userId: string) {
    const user = await this.prisma.withRlsContext({ userId }, (tx) =>
      tx.user.findUnique({ where: { id: userId }, select: profileSelect }));
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async update(userId: string, input: UpdateProfileDto) {
    if (input.firstName !== undefined && !input.firstName.trim()) {
      throw new BadRequestException('firstName cannot be blank');
    }
    return this.prisma.withRlsContext({ userId }, (tx) => tx.user.update({
      where: { id: userId },
      data: {
        ...(input.firstName !== undefined ? { first_name: input.firstName.trim() } : {}),
        ...(input.lastName !== undefined ? { last_name: input.lastName.trim() } : {}),
        ...(input.preferredLanguage !== undefined ? { preferred_language: input.preferredLanguage.trim() } : {}),
        ...(input.profileImageUrl !== undefined ? { profile_image_url: input.profileImageUrl } : {}),
      },
      select: profileSelect,
    }));
  }

  async requestClosure(userId: string): Promise<void> {
    await this.prisma.withRlsContext({ userId }, async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { status: 'CLOSED' } });
      await tx.userSession.updateMany({ where: { user_id: userId, revoked_at: null },
        data: { revoked_at: new Date() } });
      await tx.auditLog.create({ data: {
        actor_user_id: userId, action: 'ACCOUNT_CLOSURE_REQUESTED',
        resource_type: 'USER', resource_id: userId, occurred_at: new Date(),
      } });
    });
  }

  async sessions(userId: string, page = 1, limit = 20) {
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const where = { user_id: userId, revoked_at: null, expires_at: { gt: new Date() } };
      const [total, data] = await Promise.all([
        tx.userSession.count({ where }),
        tx.userSession.findMany({ where,
          select: { id: true, device_id: true, device_name: true, platform: true,
            created_at: true, last_used_at: true, expires_at: true },
          orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * limit, take: limit,
        }),
      ]);
      return paginated(data, page, limit, total);
    });
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    await this.prisma.withRlsContext({ userId }, async (tx) => {
      const result = await tx.userSession.updateMany({
        where: { id: sessionId, user_id: userId, revoked_at: null },
        data: { revoked_at: new Date() },
      });
      if (!result.count) throw new NotFoundException('Session not found');
    });
  }
}
