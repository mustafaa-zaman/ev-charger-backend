import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { CreateTicketDto, TicketListQueryDto } from './support.dto.js';

const ticketSelect = { id: true, ticket_number: true, subject: true, category: true,
  status: true, station_id: true, charging_session_id: true, created_at: true } as const;
function ticket(r: { id: string; ticket_number: string; subject: string; category: string;
  status: string; station_id: string | null; charging_session_id: string | null; created_at: Date }) {
  return { id: r.id, ticketNumber: r.ticket_number, subject: r.subject, category: r.category,
    status: r.status, stationId: r.station_id, chargingSessionId: r.charging_session_id,
    createdAt: r.created_at };
}
@Injectable()
export class SupportService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}
  async create(userId: string, input: CreateTicketDto) {
    if (!input.subject.trim() || !input.message.trim()) {
      throw new ApiException('INVALID_SUPPORT_TICKET', 'Subject and message cannot be blank', 400);
    }
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      let stationId = input.stationId ?? null;
      let organizationId: string | null = null;
      if (input.chargingSessionId) {
        const session = await tx.chargingSession.findFirst({ where: { id: input.chargingSessionId,
          user_id: userId }, select: { station_id: true, organization_id: true } });
        if (!session || stationId && session.station_id !== stationId) {
          throw new ApiException('CHARGING_SESSION_NOT_FOUND', 'Charging session not found', 404);
        }
        stationId = session.station_id;
        organizationId = session.organization_id;
      } else if (stationId) {
        const station = await tx.station.findFirst({ where: { id: stationId,
          is_public: true, status: 'ACTIVE' }, select: { organization_id: true } });
        if (!station) throw new ApiException('STATION_NOT_FOUND', 'Station not found', 404);
        organizationId = station.organization_id;
      }
      const row = await tx.supportTicket.create({ data: { user_id: userId,
        organization_id: organizationId, station_id: stationId,
        charging_session_id: input.chargingSessionId ?? null,
        ticket_number: `T-${randomUUID()}`, subject: input.subject.trim(),
        category: input.category, priority: 'NORMAL', status: 'OPEN',
        support_messages: { create: { sender_user_id: userId,
          message: input.message.trim(), is_internal: false } },
      }, select: ticketSelect });
      return ticket(row);
    });
  }
  async list(userId: string, query: TicketListQueryDto) {
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const where = { user_id: userId };
      const total = await tx.supportTicket.count({ where });
      const rows = await tx.supportTicket.findMany({ where, select: ticketSelect,
        orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
        skip: (query.page-1)*query.limit, take: query.limit });
      return paginated(rows.map(ticket), query.page, query.limit, total);
    });
  }
  async get(userId: string, id: string) {
    const row = await this.prisma.withRlsContext({ userId }, (tx) => tx.supportTicket.findFirst({
      where: { id, user_id: userId }, select: { ...ticketSelect,
        support_messages: { where: { is_internal: false },
          select: { id: true, message: true, created_at: true }, orderBy: { created_at: 'asc' } } },
    }));
    if (!row) throw new ApiException('SUPPORT_TICKET_NOT_FOUND', 'Support ticket not found', 404);
    return { ...ticket(row), messages: row.support_messages.map((m) => ({ id: m.id,
      message: m.message, createdAt: m.created_at })) };
  }
  async reply(userId: string, id: string, message: string) {
    if (!message.trim()) throw new ApiException('INVALID_SUPPORT_MESSAGE', 'Message cannot be blank', 400);
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const row = await tx.supportTicket.findFirst({ where: { id, user_id: userId },
        select: { status: true } });
      if (!row) throw new ApiException('SUPPORT_TICKET_NOT_FOUND', 'Support ticket not found', 404);
      if (['CLOSED', 'RESOLVED'].includes(row.status)) {
        throw new ApiException('SUPPORT_TICKET_CLOSED', 'Ticket is closed', 409);
      }
      const created = await tx.supportMessage.create({ data: { ticket_id: id,
        sender_user_id: userId, message: message.trim(), is_internal: false },
        select: { id: true, message: true, created_at: true } });
      return { id: created.id, message: created.message, createdAt: created.created_at };
    });
  }
}
