import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { env } from '../config/env.js';
import { ApiException } from '../common/api-exception.js';
import { DatabaseAdmission, DatabaseCapacityError } from './database-admission.js';

@Injectable()
export class PrismaService implements OnApplicationShutdown {
  private readonly client?: PrismaClient;
  private readonly admission = new DatabaseAdmission(env.DATABASE_POOL_MAX);

  constructor() {
    if (env.DATABASE_URL) {
      this.client = new PrismaClient({
        adapter: new PrismaPg({ connectionString: env.DATABASE_URL, max: env.DATABASE_POOL_MAX }),
      });
    }
  }

  async checkDatabase(): Promise<{ connected: boolean; postgis: boolean }> {
    if (!this.client) return { connected: false, postgis: false };

    const client = this.client;
    const rows = await this.admission.run(() => client.$queryRaw<Array<{ postgis: boolean }>>`
      SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') AS postgis
    `);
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

    return this.transaction(async (tx) => {
      await this.setRlsContext(tx, context.userId, context.organizationId ?? '', false);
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
    return this.transaction(async (tx) => {
      await this.setRlsContext(tx, '', '', false);
      return work(tx);
    });
  }

  // Internal charger and platform operations only. Never pass untrusted work into this callback.
  async withPlatformTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    if (!this.client) throw new Error('Database is not configured');
    return this.transaction(async (tx) => {
      await this.setRlsContext(tx, '', '', true);
      return work(tx);
    });
  }

  // Only trusted payment workflows receive the additional finance write context.
  async withPaymentTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    if (!this.client) throw new Error('Database is not configured');
    return this.transaction(async (tx) => {
      await this.setRlsContext(tx, '', '', true);
      await tx.$queryRaw`SELECT set_config('app.payment_writer', 'true', true)`;
      return work(tx);
    });
  }

  // Platform API entry point: verify an explicit active SUPER_ADMIN assignment
  // before invoking any caller-supplied query under platform-wide RLS context.
  async withVerifiedPlatformTransaction<T>(userId: string,
    work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    if (!this.client) throw new Error('Database is not configured');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) {
      throw new ApiException('PLATFORM_ADMIN_REQUIRED', 'Platform admin role required', 403);
    }
    return this.transaction(async (tx) => {
      // Only the fixed verification query runs with this temporary privilege.
      await this.setRlsContext(tx, userId, '', true);
      const rows = await tx.$queryRaw<Array<{ allowed: boolean }>>`
        SELECT EXISTS (
          SELECT 1 FROM users u
          JOIN user_platform_roles upr ON upr.user_id = u.id
          JOIN roles r ON r.id = upr.role_id AND r.scope = upr.role_scope
          WHERE u.id = ${userId}::uuid AND u.status = 'ACTIVE'
            AND r.scope = 'PLATFORM' AND r.key = 'SUPER_ADMIN' AND r.is_system
          FOR SHARE OF u, upr, r
        ) AS allowed
      `;
      if (!rows[0]?.allowed) {
        throw new ApiException('PLATFORM_ADMIN_REQUIRED', 'Platform admin role required', 403);
      }
      return work(tx);
    });
  }

  private transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    const client = this.client;
    if (!client) throw new Error('Database is not configured');
    return this.admission.run(async()=>{
      let entered=false;
      try{
        return await client.$transaction(tx=>{
          entered=true;
          return work(tx);
        });
      }catch(error){
        // This acquisition timeout precedes all caller work. Errors from an
        // entered transaction retain their existing failure semantics.
        if(!entered&&error instanceof Prisma.PrismaClientKnownRequestError&&error.code==='P2028')
          throw new DatabaseCapacityError('checkout');
        throw error;
      }
    });
  }

  private async setRlsContext(tx: Prisma.TransactionClient, userId: string,
    organizationId: string, platformAdmin: boolean): Promise<void> {
    await tx.$queryRaw`
      SELECT set_config('app.user_id', ${userId}, true),
        set_config('app.organization_id', ${organizationId}, true),
        set_config('app.is_platform_admin', ${String(platformAdmin)}, true)`;
  }

  async onApplicationShutdown(): Promise<void> {
    await this.client?.$disconnect();
  }
}
