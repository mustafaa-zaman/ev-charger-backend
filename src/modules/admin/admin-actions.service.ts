import { Injectable } from '@nestjs/common';
import { ApiException } from '../../common/api-exception.js';
import { Prisma, type Prisma as PrismaType } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { OrganizationPermission } from '../../database/organization-permissions.js';
import { organizationBillingSettings } from '../charging/billing-settings.js';
import { reservationPrice } from '../reservations/reservations.service.js';

type Tx = PrismaType.TransactionClient;
import type { AdminReservationPolicyDto } from './admin.dto.js';
const notFound = (name: string) => new ApiException(`${name}_NOT_FOUND`, 'Record not found', 404);
const conflict = (name: string) => new ApiException(`${name}_STATUS_CONFLICT`, 'Status transition not allowed', 409);

function reservationPolicyData(body:AdminReservationPolicyDto,currency:string){
  if(body.slotMinutes>body.maxDurationMinutes ||
    body.maxDurationMinutes%body.slotMinutes!==0 ||
    body.feeMode==='FREE' && Number(body.reservationFee)!==0 ||
    body.feeMode==='PAID' && Number(body.reservationFee)<=0 ||
    !/^(0|[1-9]\d*)(\.\d{1,6})?$/.test(body.reservationFee) ||
    !/^(0|[1-9]\d*)(\.\d{1,6})?$/.test(body.lateCancellationFee) ||
    !/^(0|[1-9]\d*)(\.\d{1,6})?$/.test(body.noShowFee) ||
    body.currency!==currency)
    throw new ApiException('INVALID_RESERVATION_POLICY',
      'Invalid reservation policy or organization currency',400);
  return {enabled:body.enabled,max_duration_minutes:body.maxDurationMinutes,
    max_advance_days:body.maxAdvanceDays,grace_period_minutes:body.gracePeriodMinutes,
    cancellation_cutoff_minutes:body.cancellationCutoffMinutes,
    no_show_behavior:body.noShowBehavior,
    reservation_fee:body.feeMode==='FREE'?'0':body.reservationFee,
    currency:body.currency,status:'ACTIVE',slot_minutes:body.slotMinutes,
    reservation_required:body.reservationRequired??false,
    late_cancellation_fee:body.lateCancellationFee,no_show_fee:body.noShowFee};
}

@Injectable()
export class AdminActionsService {
  constructor(private readonly prisma: PrismaService) {}
  private runAction<T>(actor:string,scope:string|undefined,permission:OrganizationPermission,
    work:(tx:Tx)=>Promise<T>):Promise<T>{
    return scope ? this.prisma.withOrganizationTransaction(actor,scope,permission,
      tx=>work(tx),{write:true}) : this.prisma.withVerifiedPlatformTransaction(actor,work);
  }
  private assertScope(scope:string|undefined,organizationId:string|null){
    if(scope && scope!==organizationId)
      throw new ApiException('ORGANIZATION_RESOURCE_NOT_FOUND','Record not found',404);
  }
  private action(scope:string|undefined,name:string){
    return scope ? name.replace(/^ADMIN_/,'ORG_') : name;
  }

  private async audit(tx: Tx, actor: string, action: string, resourceType: string,
    resourceId: string, before: object, after: object, organizationId?: string | null) {
    await tx.auditLog.create({ data: { actor_user_id: actor,
      organization_id: organizationId ?? null, action, resource_type: resourceType,
      resource_id: resourceId, before_data: before as Prisma.InputJsonValue,
      after_data: after as Prisma.InputJsonValue, occurred_at: new Date() } });
  }


  stationReservationPolicy(actor:string,stationId:string,body:AdminReservationPolicyDto,scope?:string){
    return this.runAction(actor,scope,'org.reservations.policy.manage', async tx=>{
      const station=await tx.station.findUnique({where:{id:stationId},
        select:{id:true,organization_id:true,organization:{select:{default_currency:true,status:true}}}});
      if(!station)throw notFound('STATION');
      this.assertScope(scope,station.organization_id);
      if(station.organization.status!=='ACTIVE')throw conflict('ORGANIZATION');
      if(scope){
        const settings=await organizationBillingSettings(tx,station.organization_id);
        if(body.enabled && body.reservationRequired && !settings.reservationEnabled)
          throw new ApiException('INVALID_RESERVATION_SETTINGS',
            'Required reservations must have booking enabled',400);
      }
      const data=reservationPolicyData(body,station.organization.default_currency);
      const existing=await tx.reservationPolicy.findFirst({
        where:{station_id:stationId},select:{id:true,enabled:true,
          reservation_fee:true,currency:true,slot_minutes:true}});
      const policy=existing?
        await tx.reservationPolicy.update({where:{id:existing.id},data}):
        await tx.reservationPolicy.create({data:{
          organization_id:station.organization_id,station_id:stationId,...data,
        }});
      await this.audit(tx,actor,this.action(scope,'ADMIN_RESERVATION_POLICY_UPDATED'),
        'RESERVATION_POLICY',policy.id,
        existing?{enabled:existing.enabled,fee:existing.reservation_fee.toString(),
          currency:existing.currency,slotMinutes:existing.slot_minutes}:{},
        {enabled:policy.enabled,fee:policy.reservation_fee.toString(),
          currency:policy.currency,slotMinutes:policy.slot_minutes,
          feeMode:body.feeMode},station.organization_id);
      await tx.outboxEvent.create({data:{aggregate_type:'RESERVATION_POLICY',
        aggregate_id:policy.id,event_type:'RESERVATION_POLICY_UPDATED',
        payload:{policyId:policy.id,stationId},occurred_at:new Date()}});
      const billing=await organizationBillingSettings(tx,station.organization_id);
      const taxRate=billing.taxRate?.toFixed(4)??'0.0000';
      return {id:policy.id,stationId,organizationId:station.organization_id,
        enabled:policy.enabled,feeMode:policy.reservation_fee.isZero()?'FREE':'PAID',
        reservationFee:policy.reservation_fee.toFixed(6),currency:policy.currency,
        taxRate,taxInclusive:billing.taxInclusive,
        totalPayable:reservationPrice(policy.reservation_fee.toFixed(6),
          policy.currency,taxRate,billing.taxInclusive),
        slotMinutes:policy.slot_minutes,maxDurationMinutes:policy.max_duration_minutes,
        maxAdvanceDays:policy.max_advance_days};
    });
  }

  organizationReservationPolicy(actor:string,organizationId:string,body:AdminReservationPolicyDto){
    return this.runAction(actor,organizationId,'org.reservations.policy.manage',async tx=>{
      const org=await tx.organization.findUnique({where:{id:organizationId},
        select:{default_currency:true}});
      if(!org)throw notFound('ORGANIZATION');
      const settings=await organizationBillingSettings(tx,organizationId);
      const effectiveEnabled=settings.reservationEnabledSource==='ORGANIZATION'?
        settings.reservationEnabled:body.enabled;
      const effectiveRequired=settings.reservationRequiredSource==='ORGANIZATION'?
        settings.reservationRequired:body.reservationRequired??false;
      if(effectiveEnabled && effectiveRequired && !settings.reservationEnabled)
        throw new ApiException('INVALID_RESERVATION_SETTINGS',
          'Required reservations must have booking enabled',400);
      const data=reservationPolicyData(body,org.default_currency);
      const existing=await tx.reservationPolicy.findMany({where:{organization_id:organizationId,
        station_id:null},take:2});
      if(existing.length>1)throw conflict('RESERVATION_POLICY');
      const policy=existing[0] ? await tx.reservationPolicy.update({where:{id:existing[0].id},data})
        : await tx.reservationPolicy.create({data:{organization_id:organizationId,
          station_id:null,...data}});
      await this.audit(tx,actor,'ORG_RESERVATION_POLICY_UPDATED','RESERVATION_POLICY',policy.id,
        existing[0]?{enabled:existing[0].enabled}:{},
        {enabled:policy.enabled,currency:policy.currency},organizationId);
      await tx.outboxEvent.create({data:{aggregate_type:'RESERVATION_POLICY',
        aggregate_id:policy.id,event_type:'RESERVATION_POLICY_UPDATED',
        payload:{policyId:policy.id,organizationId},occurred_at:new Date()}});
      const taxRate=settings.taxRate?.toFixed(4)??'0.0000';
      return {id:policy.id,organizationId,enabled:policy.enabled,
        currency:policy.currency,reservationFee:policy.reservation_fee.toFixed(6),
        taxRate,taxInclusive:settings.taxInclusive,
        totalPayable:reservationPrice(policy.reservation_fee.toFixed(6),
          policy.currency,taxRate,settings.taxInclusive)};
    });
  }

  userStatus(actor: string, id: string, status: 'ACTIVE' | 'SUSPENDED') {
    return this.prisma.withVerifiedPlatformTransaction(actor, async (tx) => {
      const current = await tx.user.findUnique({ where: { id }, select: { id: true, status: true } });
      if (!current) throw notFound('USER');
      if (actor === id || current.status === 'CLOSED') throw conflict('USER');
      const privileged = await tx.userPlatformRole.findFirst({ where: { user_id: id,
        role: { scope: 'PLATFORM', key: 'SUPER_ADMIN', is_system: true } }, select: { user_id: true } });
      if (privileged) throw new ApiException('PRIVILEGED_USER_PROTECTED', 'Privileged account is protected', 403);
      if (current.status === status) return { id, status };
      if (!['ACTIVE','SUSPENDED'].includes(current.status)) throw conflict('USER');
      const changed = await tx.user.updateMany({ where: { id, status: current.status }, data: { status } });
      if (changed.count !== 1) throw conflict('USER');
      if (status === 'SUSPENDED') await tx.userSession.updateMany({ where: { user_id: id, revoked_at: null },
        data: { revoked_at: new Date() } });
      await this.audit(tx, actor, 'ADMIN_USER_STATUS_CHANGED', 'USER', id,
        { status: current.status }, { status });
      return { id, status };
    });
  }

  organizationStatus(actor: string, id: string, status: 'ACTIVE' | 'SUSPENDED') {
    return this.prisma.withVerifiedPlatformTransaction(actor, async (tx) => {
      const current = await tx.organization.findUnique({ where: { id },
        select: { id: true, status: true, legal_name:true } });
      if (!current) throw notFound('ORGANIZATION');
      if (current.status === status) return { id, status };
      // New organizations must be verified before first activation.
      // Preserve legacy ACTIVE -> SUSPENDED -> ACTIVE behavior for already
      // commissioned organizations that predate identity verification.
      if (current.status==='PENDING' && status==='ACTIVE' &&
          !current.legal_name?.trim()) {
        throw new ApiException('ORGANIZATION_VERIFICATION_REQUIRED',
          'Verify legal name before activation',409);
      }
      if (!['PENDING','ACTIVE','SUSPENDED'].includes(current.status) ||
          (current.status==='PENDING' && status!=='ACTIVE')) throw conflict('ORGANIZATION');
      const changed = await tx.organization.updateMany({ where: { id, status: current.status }, data: { status } });
      if (changed.count !== 1) throw conflict('ORGANIZATION');
      await this.audit(tx, actor, 'ADMIN_ORGANIZATION_STATUS_CHANGED', 'ORGANIZATION', id,
        { status: current.status }, { status }, id);
      return { id, status };
    });
  }

  stationStatus(actor: string, id: string, status: 'ACTIVE' | 'INACTIVE' | 'MAINTENANCE') {
    return this.prisma.withVerifiedPlatformTransaction(actor, async (tx) => {
      const current = await tx.station.findUnique({ where: { id }, select: {
        id: true, organization_id: true, status: true,
        organization: { select: { status: true } },
      } });
      if (!current) throw notFound('STATION');
      if (current.status === status) return { id, status };
      if (status === 'ACTIVE' && current.organization.status !== 'ACTIVE') {
        throw conflict('STATION');
      }
      // A new station needs explicit admin activation after site verification.
      // Do not auto-publish or energize chargers during onboarding.
      if (current.status === 'DRAFT' && status !== 'ACTIVE' && status !== 'INACTIVE') {
        throw conflict('STATION');
      }
      const changed = await tx.station.updateMany({ where: { id, status: current.status }, data: { status } });
      if (changed.count !== 1) throw conflict('STATION');
      await this.audit(tx, actor, 'ADMIN_STATION_STATUS_CHANGED', 'STATION', id,
        { status: current.status }, { status }, current.organization_id);
      return { id, status };
    });
  }

  reviewStatus(actor: string, id: string, status: 'PUBLISHED' | 'REJECTED') {
    return this.prisma.withVerifiedPlatformTransaction(actor, async (tx) => {
      const current = await tx.stationReview.findUnique({ where: { id }, select: {
        id: true, status: true, station: { select: { organization_id: true } },
      } });
      if (!current) throw notFound('REVIEW');
      if (current.status === status) return { id, status };
      if (!['PENDING','PUBLISHED','REJECTED'].includes(current.status)) throw conflict('REVIEW');
      const changed = await tx.stationReview.updateMany({ where: { id, status: current.status },
        data: { status, reviewed_at: new Date() } });
      if (changed.count !== 1) throw conflict('REVIEW');
      await this.audit(tx, actor, 'ADMIN_REVIEW_STATUS_CHANGED', 'REVIEW', id,
        { status: current.status }, { status }, current.station.organization_id);
      return { id, status };
    });
  }

  ticketStatus(actor: string, id: string, status: 'OPEN'|'IN_PROGRESS'|'RESOLVED'|'CLOSED',scope?:string) {
    return this.runAction(actor,scope,'org.support.respond', async (tx) => {
      const current = await tx.supportTicket.findUnique({ where: { id }, select: {
        id: true, status: true, organization_id: true,
      } });
      if (!current) throw notFound('SUPPORT_TICKET');
      this.assertScope(scope,current.organization_id);
      if (current.status === status) return { id, status };
      const next: Record<string, string[]> = {
        OPEN: ['IN_PROGRESS','RESOLVED','CLOSED'],
        IN_PROGRESS: ['RESOLVED','CLOSED'], RESOLVED: ['CLOSED'], CLOSED: [],
      };
      if (!next[current.status]?.includes(status)) throw conflict('SUPPORT_TICKET');
      const changed = await tx.supportTicket.updateMany({ where: { id, status: current.status }, data: {
        status, resolved_at: status === 'RESOLVED' || status === 'CLOSED' ? new Date() : null,
      } });
      if (changed.count !== 1) throw conflict('SUPPORT_TICKET');
      await this.audit(tx, actor, this.action(scope,'ADMIN_SUPPORT_TICKET_STATUS_CHANGED'), 'SUPPORT_TICKET', id,
        { status: current.status }, { status }, current.organization_id);
      return { id, status };
    });
  }

  ticketMessage(actor: string, id: string, message: string,scope?:string) {
    if (!message.trim()) throw new ApiException('INVALID_SUPPORT_MESSAGE', 'Message cannot be blank', 400);
    return this.runAction(actor,scope,'org.support.respond', async (tx) => {
      const ticket = await tx.supportTicket.findUnique({ where: { id }, select: {
        id: true, status: true, organization_id: true,
      } });
      if (!ticket) throw notFound('SUPPORT_TICKET');
      this.assertScope(scope,ticket.organization_id);
      if (!['OPEN','IN_PROGRESS'].includes(ticket.status)) throw conflict('SUPPORT_TICKET');
      const row = await tx.supportMessage.create({ data: { ticket_id: id,
        sender_user_id: actor, message: message.trim(), is_internal: false },
        select: { id: true, message: true, created_at: true } });
      await this.audit(tx, actor, this.action(scope,'ADMIN_SUPPORT_MESSAGE_SENT'), 'SUPPORT_TICKET', id,
        {}, { messageId: row.id }, ticket.organization_id);
      return { id: row.id, message: row.message, createdAt: row.created_at };
    });
  }
}
