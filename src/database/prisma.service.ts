import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { env } from '../config/env.js';

@Injectable()
export class PrismaService implements OnApplicationShutdown {
  private readonly client?: PrismaClient;

  constructor() {
    if (env.DATABASE_URL) {
      this.client = new PrismaClient({
        adapter: new PrismaPg({ connectionString: env.DATABASE_URL }),
      });
    }
  }

  async checkDatabase(): Promise<{ connected: boolean; postgis: boolean }> {
    if (!this.client) return { connected: false, postgis: false };

    const rows = await this.client.$queryRaw<Array<{ postgis: boolean }>>`
      SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') AS postgis
    `;
    return { connected: true, postgis: rows[0]?.postgis ?? false };
  }

  // Call only with a user ID established by trusted authentication.
  // The transaction client is the sole query path while RLS context is active.
  async withRlsContext<T>(
    context: { userId: string; organizationId?: string },
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    if (!this.client) throw new Error('Database is not configured');
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuid.test(context.userId)) throw new Error('Invalid user ID');
    if (context.organizationId && !uuid.test(context.organizationId)) throw new Error('Invalid organization ID');

    return this.client.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.user_id', ${context.userId}, true)`;
      await tx.$queryRaw`SELECT set_config('app.organization_id', ${context.organizationId ?? ''}, true)`;
      await tx.$queryRaw`SELECT set_config('app.is_platform_admin', 'false', true)`;
      if (context.organizationId) {
        const rows = await tx.$queryRaw<Array<{ allowed: boolean }>>`
          SELECT EXISTS (
            SELECT 1 FROM organization_members
            WHERE organization_id = ${context.organizationId}::uuid
              AND user_id = ${context.userId}::uuid AND status = 'ACTIVE'
          ) AS allowed
        `;
        if (!rows[0]?.allowed) throw new Error('Active organization membership required');
      }
      return work(tx);
    });
  }

  // Identity challenges have no authenticated user yet and touch only global auth tables.
  async withAnonymousTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    if (!this.client) throw new Error('Database is not configured');
    return this.client.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.user_id', '', true)`;
      await tx.$queryRaw`SELECT set_config('app.organization_id', '', true)`;
      await tx.$queryRaw`SELECT set_config('app.is_platform_admin', 'false', true)`;
      return work(tx);
    });
  }

  // Internal charger and platform operations only. Never pass untrusted work into this callback.
  async withPlatformTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    if (!this.client) throw new Error('Database is not configured');
    return this.client.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.user_id', '', true)`;
      await tx.$queryRaw`SELECT set_config('app.organization_id', '', true)`;
      await tx.$queryRaw`SELECT set_config('app.is_platform_admin', 'true', true)`;
      return work(tx);
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.client?.$disconnect();
  }
}
