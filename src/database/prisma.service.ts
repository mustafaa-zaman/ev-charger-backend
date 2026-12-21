import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { env } from '../config/env.js';
import { ApiException } from '../common/api-exception.js';
import { DatabaseAdmission, DatabaseCapacityError } from './database-admission.js';
import { ORGANIZATION_PERMISSIONS, type OrganizationAccess, type OrganizationPermission,
  type OrganizationRoleKey } from './organization-permissions.js';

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

  // Keep the verified identity and permission rows locked until the scoped read completes.
  // A concurrent suspension, role change, or assignment removal must wait for this request.
  async withOrganizationTransaction<T>(userId: string, organizationId: string,
    permission: OrganizationPermission,
    work: (tx: Prisma.TransactionClient, access: OrganizationAccess) => Promise<T>,
    options?: { write?: boolean }): Promise<T> {
    if (!this.client) throw new Error('Database is not configured');
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuid.test(userId) || !uuid.test(organizationId))
      throw new ApiException('ORGANIZATION_ACCESS_DENIED', 'Organization access denied', 403);
    return this.transaction(async tx => {
      await this.setRlsContext(tx, userId, organizationId, false);
      if (options?.write) {
        // Deny unprivileged callers before they can acquire the organization write mutex.
        // Recheck with row locks below after waiting, since grants can change meanwhile.
        const preflight = await tx.$queryRaw<Array<{ role_key: OrganizationRoleKey }>>`
            SELECT r.key AS role_key FROM users u
            JOIN organization_members m ON m.user_id = u.id
            JOIN organizations o ON o.id = m.organization_id
            JOIN roles r ON r.id = m.role_id AND r.organization_id = o.id
            JOIN role_permissions rp ON rp.role_id = r.id
            JOIN permissions p ON p.id = rp.permission_id
            WHERE u.id = ${userId}::uuid AND u.status = 'ACTIVE'
              AND o.id = ${organizationId}::uuid AND o.status = 'ACTIVE'
              AND m.status = 'ACTIVE' AND r.scope = 'ORGANIZATION'
              AND r.is_system = true AND r.key IN ('OWNER', 'MANAGER')
              AND m.access_scope = 'ALL_STATIONS' AND p.key = ${permission}
            LIMIT 1`;
        if (!preflight[0] ||
          !(ORGANIZATION_PERMISSIONS[preflight[0].role_key] as readonly string[])
            .includes(permission))
          throw new ApiException('ORGANIZATION_ACCESS_DENIED', 'Organization access denied', 403);
        // Advisory lock serializes CPO writes without conflicting with charger FOR SHARE
        // on the organization row. No identity/permission row lock precedes this lock.
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('cpo:' || ${organizationId.toLowerCase()}, 0))::text`;
      }
      const rows = await tx.$queryRaw<Array<{
        member_id: string; role_key: OrganizationRoleKey;
        access_scope: 'ALL_STATIONS' | 'ASSIGNED_STATIONS';
      }>>`
        SELECT m.id AS member_id, r.key AS role_key, m.access_scope
        FROM users u
        JOIN organization_members m ON m.user_id = u.id
        JOIN organizations o ON o.id = m.organization_id
        JOIN roles r ON r.id = m.role_id AND r.organization_id = o.id
        JOIN role_permissions rp ON rp.role_id = r.id
        JOIN permissions p ON p.id = rp.permission_id
        WHERE u.id = ${userId}::uuid AND u.status = 'ACTIVE'
          AND o.id = ${organizationId}::uuid AND o.status = 'ACTIVE'
          AND m.status = 'ACTIVE' AND r.scope = 'ORGANIZATION'
          AND r.is_system = true AND r.key IN ('OWNER', 'MANAGER', 'OPERATOR')
          AND ((r.key IN ('OWNER', 'MANAGER') AND m.access_scope = 'ALL_STATIONS')
            OR (r.key = 'OPERATOR' AND m.access_scope = 'ASSIGNED_STATIONS'))
          AND p.key = ${permission}
        FOR SHARE OF u, m, o, r, rp, p
      `;
      const member = rows[0];
      if (!member || !(ORGANIZATION_PERMISSIONS[member.role_key] as readonly string[])
        .includes(permission)) throw new ApiException('ORGANIZATION_ACCESS_DENIED',
        'Organization access denied', 403);
      const stations = member.access_scope === 'ASSIGNED_STATIONS'
        ? await tx.$queryRaw<Array<{ station_id: string }>>`
            SELECT station_id FROM station_staff_assignments
            WHERE organization_id = ${organizationId}::uuid
              AND organization_member_id = ${member.member_id}::uuid
            FOR SHARE
          ` : null;
      return work(tx, { organizationId, memberId: member.member_id,
        role: member.role_key, accessScope: member.access_scope,
        stationIds: stations?.map(row => row.station_id) ?? null });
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
