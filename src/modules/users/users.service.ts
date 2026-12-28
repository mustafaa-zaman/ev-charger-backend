import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import type { SessionListQueryDto, UpdateProfileDto } from './users.dto.js';
import { paginated } from '../../common/api-response.js';
import { ApiException } from '../../common/api-exception.js';
import { displayName, httpsProfileImageUrl } from '../../common/profile-fields.js';
import { Prisma } from '../../generated/prisma/client.js';
import { countUnpaidInvoices } from '../invoices/unpaid-invoice-balance.js';

const profileSelect = {
  id: true, first_name: true, last_name: true, email: true, phone_e164: true,
  profile_image_url: true, preferred_language: true, email_verified_at: true,
  phone_verified_at: true, status: true, created_at: true,
} as const;
type ProfileRecord = Prisma.UserGetPayload<{ select: typeof profileSelect }>;

function profileResponse(user: ProfileRecord) {
  return { id: user.id, firstName: user.first_name, lastName: user.last_name,
    email: user.email, phoneE164: user.phone_e164, profileImageUrl: user.profile_image_url,
    preferredLanguage: user.preferred_language, emailVerifiedAt: user.email_verified_at,
    phoneVerifiedAt: user.phone_verified_at, status: user.status, createdAt: user.created_at };
}

@Injectable()
export class UsersService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async me(userId: string) {
    const user = await this.prisma.withRlsContext({ userId }, (tx) =>
      tx.user.findUnique({ where: { id: userId }, select: profileSelect }));
    if (!user) throw new ApiException('USER_NOT_FOUND', 'User not found', 404);
    // This fixed, JWT-scoped read uses platform context because customer RLS
    // deliberately hides platform role assignments.
    const roles=await this.prisma.withPlatformTransaction(async tx=>{
      const platform=await tx.userPlatformRole.findMany({where:{user_id:userId,
        role:{scope:'PLATFORM',key:'SUPER_ADMIN',is_system:true}},
        select:{role:{select:{key:true}}}});
      const memberships=await tx.organizationMember.findMany({where:{user_id:userId,
        status:'ACTIVE',organization:{status:'ACTIVE'}},
        select:{organization_id:true,access_scope:true,role:{select:{key:true}}},
        orderBy:[{organization_id:'asc'},{role_id:'asc'}]});
      return [
        ...platform.map(({role})=>({key:role.key,scope:'PLATFORM' as const,
          organizationId:null,accessScope:null})),
        ...memberships.map(({role,organization_id,access_scope})=>({
          key:role.key,scope:'ORGANIZATION' as const,organizationId:organization_id,
          accessScope:access_scope as 'ALL_STATIONS'|'ASSIGNED_STATIONS'})),
      ];
    });
    return {...profileResponse(user),roles};
  }

  async update(userId: string, input: UpdateProfileDto) {
    const firstName = input.firstName === undefined ? undefined : displayName(input.firstName);
    const lastName = input.lastName == null ? input.lastName : displayName(input.lastName);
    const language = input.preferredLanguage === undefined ? undefined : displayName(input.preferredLanguage, 10);
    const imageUrl = input.profileImageUrl == null ? input.profileImageUrl
      : httpsProfileImageUrl(input.profileImageUrl);
    if (input.firstName !== undefined && !firstName)
      throw new ApiException('INVALID_FIRST_NAME', 'Invalid firstName', 400);
    if (input.lastName !== undefined && input.lastName !== null && !lastName)
      throw new ApiException('INVALID_LAST_NAME', 'Invalid lastName', 400);
    if (input.preferredLanguage !== undefined && !language)
      throw new ApiException('INVALID_PREFERRED_LANGUAGE', 'Invalid preferredLanguage', 400);
    if (input.profileImageUrl !== undefined && input.profileImageUrl !== null && !imageUrl)
      throw new ApiException('INVALID_PROFILE_IMAGE_URL', 'Invalid profileImageUrl', 400);
    const user = await this.prisma.withRlsContext({ userId }, (tx) => tx.user.update({
      where: { id: userId },
      data: {
        ...(input.firstName !== undefined ? { first_name: firstName! } : {}),
        ...(input.lastName !== undefined ? { last_name: lastName ?? null } : {}),
        ...(input.preferredLanguage !== undefined ? { preferred_language: language! } : {}),
        ...(input.profileImageUrl !== undefined ? { profile_image_url: imageUrl ?? null } : {}),
      },
      select: profileSelect,
    }));
    return profileResponse(user);
  }

  async requestClosure(userId: string): Promise<void> {
    const ownerOrganizations=(tx:Prisma.TransactionClient)=>
      tx.$queryRaw<Array<{organization_id:string}>>`
        SELECT DISTINCT m.organization_id FROM organization_members m
        JOIN organizations o ON o.id=m.organization_id AND o.status='ACTIVE'
        JOIN roles r ON r.id=m.role_id AND r.organization_id=m.organization_id
        JOIN role_permissions rp ON rp.role_id=r.id
        JOIN permissions p ON p.id=rp.permission_id
        WHERE m.user_id=${userId}::uuid AND m.status='ACTIVE'
          AND m.access_scope='ALL_STATIONS' AND r.scope='ORGANIZATION'
          AND r.is_system AND r.key='OWNER' AND p.key='org.staff.manage'
        ORDER BY m.organization_id`;
    const owned=await this.prisma.withPlatformTransaction(ownerOrganizations);
    await this.prisma.withPlatformTransaction(async (tx) => {
      // Match CPO membership writes: organization mutexes precede user locks.
      for(const {organization_id} of owned)
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(
          hashtextextended('cpo:' || ${organization_id}, 0))::text`;
      const [user] = await tx.$queryRaw<Array<{ id: string; status: string }>>`
        SELECT id, status FROM users WHERE id=${userId}::uuid FOR NO KEY UPDATE`;
      if (!user || user.status !== 'ACTIVE')
        throw new ApiException('USER_INACTIVE', 'User is not active', 409);
      const current=await ownerOrganizations(tx);
      const locked=new Set(owned.map(row=>row.organization_id));
      if(current.some(row=>!locked.has(row.organization_id)))
        throw new ApiException('ACCOUNT_CLOSURE_OWNER_CHANGED',
          'Organization ownership changed; retry account closure',409);
      for(const {organization_id} of current){
        const [owners]=await tx.$queryRaw<Array<{others:bigint;target_usable:boolean}>>`
          SELECT count(DISTINCT m.id) FILTER (WHERE m.user_id<>${userId}::uuid) AS others,
            coalesce(bool_or(m.user_id=${userId}::uuid),false) AS target_usable
          FROM organization_members m
          JOIN organizations o ON o.id=m.organization_id AND o.status='ACTIVE'
          JOIN users u ON u.id=m.user_id AND u.status='ACTIVE'
          JOIN roles r ON r.id=m.role_id AND r.organization_id=m.organization_id
          JOIN role_permissions rp ON rp.role_id=r.id
          JOIN permissions p ON p.id=rp.permission_id
          WHERE m.organization_id=${organization_id}::uuid AND m.status='ACTIVE'
            AND m.access_scope='ALL_STATIONS'
            AND (u.email_verified_at IS NOT NULL OR u.phone_verified_at IS NOT NULL)
            AND r.scope='ORGANIZATION' AND r.is_system AND r.key='OWNER'
            AND p.key='org.staff.manage'`;
        if(owners?.target_usable && owners.others===0n)
          throw new ApiException('LAST_ORGANIZATION_OWNER',
            'Assign another active owner before closing this account',409);
      }
      const activeSession = await tx.chargingSession.findFirst({
        where: { user_id: userId,
          status: { in: ['PENDING', 'START_REQUESTED', 'CHARGING', 'STOP_REQUESTED'] } },
        select: { id: true },
      });
      if (activeSession)
        throw new ApiException('ACCOUNT_CLOSURE_ACTIVE_CHARGING',
          'Finish active charging before closing the account', 409);
      if (await countUnpaidInvoices(tx,userId,false)>0)
        throw new ApiException('ACCOUNT_CLOSURE_OUTSTANDING_INVOICE',
          'Settle outstanding invoices before closing the account', 409);
      await tx.user.update({ where: { id: userId }, data: { status: 'CLOSED' } });
      await tx.userSession.updateMany({ where: { user_id: userId, revoked_at: null },
        data: { revoked_at: new Date() } });
      await tx.auditLog.create({ data: {
        actor_user_id: userId, action: 'ACCOUNT_CLOSURE_REQUESTED',
        resource_type: 'USER', resource_id: userId, occurred_at: new Date(),
      } });
    });
  }

  async sessions(userId: string, query: SessionListQueryDto) {
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const { page, limit, sortBy, sortOrder, platform } = query;
      const where = { user_id: userId, revoked_at: null, expires_at: { gt: new Date() },
        ...(platform ? { platform } : {}) };
      const total = await tx.userSession.count({ where });
      const data = await tx.userSession.findMany({ where,
        select: { id: true, device_id: true, device_name: true, platform: true,
          created_at: true, last_used_at: true, expires_at: true },
        orderBy: [{ [sortBy === 'lastUsedAt' ? 'last_used_at' : 'created_at']: sortOrder }, { id: sortOrder }],
        skip: (page - 1) * limit, take: limit,
      });
      return paginated(data.map((session) => ({
        id: session.id, deviceId: session.device_id, deviceName: session.device_name,
        platform: session.platform, createdAt: session.created_at,
        lastUsedAt: session.last_used_at, expiresAt: session.expires_at,
      })), page, limit, total);
    });
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    await this.prisma.withRlsContext({ userId }, async (tx) => {
      const result = await tx.userSession.updateMany({
        where: { id: sessionId, user_id: userId, revoked_at: null },
        data: { revoked_at: new Date() },
      });
      if (!result.count) throw new ApiException('SESSION_NOT_FOUND', 'Session not found', 404);
    });
  }
}
