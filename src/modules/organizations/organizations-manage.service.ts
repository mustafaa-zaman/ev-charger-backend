import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type Prisma as PrismaType } from '../../generated/prisma/client.js';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { OrganizationListQueryDto } from './organizations.dto.js';
import type { OrganizationMemberCreateDto, OrganizationMemberUpdateDto,
  OrganizationProfileUpdateDto } from './organizations-manage.dto.js';
import { effectiveReservationPolicy, reservationPrice } from '../reservations/reservations.service.js';
import { organizationBillingSettings } from '../charging/billing-settings.js';

type Tx = PrismaType.TransactionClient;
const missing = () => new ApiException('ORGANIZATION_RESOURCE_NOT_FOUND','Record not found',404);
const invalid = () => new ApiException('ORGANIZATION_INPUT_INVALID','Invalid organization assignment',400);
type Role = 'OWNER'|'MANAGER'|'OPERATOR';

@Injectable()
export class OrganizationsManageService {
  constructor(@Inject(PrismaService) private readonly prisma:PrismaService) {}
  private write<T>(actor:string,org:string,permission:'org.profile.manage'|'org.staff.manage',
    work:(tx:Tx)=>Promise<T>){
    return this.prisma.withOrganizationTransaction(actor,org,permission,tx=>work(tx),{write:true});
  }
  private audit(tx:Tx,actor:string,org:string,action:string,type:string,id:string,
    before:object,after:object){
    return tx.auditLog.create({data:{organization_id:org,actor_user_id:actor,
      action,resource_type:type,resource_id:id,
      before_data:before as Prisma.InputJsonValue,
      after_data:after as Prisma.InputJsonValue,occurred_at:new Date()}});
  }
  profile(actor:string,org:string,b:OrganizationProfileUpdateDto){
    return this.write(actor,org,'org.profile.manage',async tx=>{
      const current=await tx.organization.findFirst({where:{id:org},select:{
        id:true,name:true,support_email:true,support_phone_e164:true,logo_url:true}});
      if(!current)throw missing();
      const updated=await tx.organization.update({where:{id:org},data:{
        ...(b.name!==undefined?{name:b.name}:{}),
        ...(b.supportEmail!==undefined?{support_email:b.supportEmail}:{}),
        ...(b.supportPhoneE164!==undefined?{support_phone_e164:b.supportPhoneE164}:{}),
        ...(b.logoUrl!==undefined?{logo_url:b.logoUrl}:{}),
      }});
      if(b.brandColor!==undefined){
        const settings=await tx.organizationSetting.findUnique({where:{organization_id:org},
          select:{branding_settings:true}});
        const previous=settings?.branding_settings;
        const branding=previous && typeof previous==='object' && !Array.isArray(previous)
          ? {...previous,primaryColor:b.brandColor} : {primaryColor:b.brandColor};
        await tx.organizationSetting.upsert({where:{organization_id:org},
          create:{organization_id:org,branding_settings:branding},
          update:{branding_settings:branding}});
      }
      await this.audit(tx,actor,org,'ORG_PROFILE_UPDATED','ORGANIZATION',org,
        {name:current.name}, {changedFields:Object.keys(b)});
      return {id:org,name:updated.name,supportEmail:updated.support_email,
        supportPhoneE164:updated.support_phone_e164,logoUrl:updated.logo_url};
    });
  }
  private async role(tx:Tx,org:string,key:Role){
    const row=await tx.role.findFirst({where:{organization_id:org,key,
      scope:'ORGANIZATION',is_system:true},select:{id:true}});
    if(!row)throw new ApiException('ORGANIZATION_ROLE_MISSING','Organization role missing',409);
    return row.id;
  }
  private async replaceStations(tx:Tx,org:string,memberId:string,ids:string[]){
    if(new Set(ids).size!==ids.length)throw invalid();
    const count=await tx.station.count({where:{organization_id:org,id:{in:ids}}});
    if(count!==ids.length)throw invalid();
    await tx.stationStaffAssignment.deleteMany({where:{organization_id:org,
      organization_member_id:memberId}});
    if(ids.length)await tx.stationStaffAssignment.createMany({data:ids.map(stationId=>({
      organization_id:org,organization_member_id:memberId,station_id:stationId}))});
  }
  memberCreate(actor:string,org:string,b:OrganizationMemberCreateDto){
    return this.write(actor,org,'org.staff.manage',async tx=>{
      if(b.role==='OWNER')await tx.$queryRaw`
        SELECT id FROM users WHERE id=${b.userId}::uuid FOR SHARE`;
      const user=await tx.user.findUnique({where:{id:b.userId},select:{status:true,
        email_verified_at:true,phone_verified_at:true}});
      if(!user || user.status!=='ACTIVE' ||
        (!user.email_verified_at && !user.phone_verified_at))
        throw new ApiException('VERIFIED_USER_REQUIRED','Verified active user required',409);
      if(b.role!=='OPERATOR' && b.stationIds?.length)throw invalid();
      const roleId=await this.role(tx,org,b.role);
      const existing=await tx.organizationMember.findUnique({where:{
        organization_id_user_id:{organization_id:org,user_id:b.userId}},select:{id:true}});
      if(existing)throw new ApiException('ORGANIZATION_MEMBER_EXISTS','Membership already exists',409);
      const row=await tx.organizationMember.create({data:{organization_id:org,
        user_id:b.userId,role_id:roleId,status:'ACTIVE',
        access_scope:b.role==='OPERATOR'?'ASSIGNED_STATIONS':'ALL_STATIONS',
        invited_by_user_id:actor,joined_at:new Date()}});
      await this.replaceStations(tx,org,row.id,b.role==='OPERATOR'?b.stationIds??[]:[]);
      await this.audit(tx,actor,org,'ORG_MEMBER_CREATED','ORGANIZATION_MEMBER',row.id,
        {},{userId:b.userId,role:b.role,stationIds:b.stationIds??[]});
      return {id:row.id,userId:b.userId,role:b.role,status:'ACTIVE',
        accessScope:row.access_scope,stationIds:b.role==='OPERATOR'?b.stationIds??[]:[]};
    });
  }
  memberUpdate(actor:string,org:string,id:string,b:OrganizationMemberUpdateDto){
    return this.write(actor,org,'org.staff.manage',async tx=>{
      const row=await tx.organizationMember.findFirst({where:{id,organization_id:org},
        select:{id:true,user_id:true,status:true,access_scope:true,role:{select:{key:true}}}});
      if(!row)throw missing();
      if(row.status==='REVOKED')throw new ApiException('MEMBERSHIP_REVOKED',
        'Revoked membership cannot be changed',409);
      const nextRole=(b.role??row.role.key) as Role;
      const nextStatus=b.status??row.status;
      if(nextRole==='OWNER' && row.role.key!=='OWNER')await tx.$queryRaw`
        SELECT id FROM users WHERE id=${row.user_id}::uuid FOR SHARE`;
      if(row.role.key==='OWNER' && row.status==='ACTIVE' &&
        (nextRole!=='OWNER' || nextStatus!=='ACTIVE')){
        const [owners]=await tx.$queryRaw<Array<{others:bigint;target_usable:boolean}>>`
          SELECT count(DISTINCT m.id) FILTER (WHERE m.id<>${id}::uuid) AS others,
            coalesce(bool_or(m.id=${id}::uuid),false) AS target_usable
          FROM organization_members m
          JOIN users u ON u.id=m.user_id
          JOIN roles r ON r.id=m.role_id AND r.organization_id=m.organization_id
          JOIN role_permissions rp ON rp.role_id=r.id
          JOIN permissions p ON p.id=rp.permission_id
          WHERE m.organization_id=${org}::uuid AND m.status='ACTIVE'
            AND m.access_scope='ALL_STATIONS' AND u.status='ACTIVE'
            AND (u.email_verified_at IS NOT NULL OR u.phone_verified_at IS NOT NULL)
            AND r.scope='ORGANIZATION' AND r.is_system AND r.key='OWNER'
            AND p.key='org.staff.manage'`;
        if(owners?.target_usable && owners.others===0n)
          throw new ApiException('LAST_ORGANIZATION_OWNER',
          'Cannot remove the last active owner',409);
      }
      if(nextRole!=='OPERATOR' && b.stationIds?.length)throw invalid();
      const roleId=await this.role(tx,org,nextRole);
      const updated=await tx.organizationMember.update({where:{id},data:{
        role_id:roleId,status:nextStatus,
        access_scope:nextRole==='OPERATOR'?'ASSIGNED_STATIONS':'ALL_STATIONS'}});
      if(b.stationIds!==undefined || nextRole!==row.role.key)
        await this.replaceStations(tx,org,id,nextRole==='OPERATOR'?b.stationIds??[]:[]);
      await this.audit(tx,actor,org,'ORG_MEMBER_UPDATED','ORGANIZATION_MEMBER',id,
        {role:row.role.key,status:row.status},{role:nextRole,status:nextStatus,
          stationIds:b.stationIds});
      return {id,userId:row.user_id,role:nextRole,status:updated.status,
        accessScope:updated.access_scope};
    });
  }
  memberStations(actor:string,org:string,id:string,stationIds:string[]){
    return this.write(actor,org,'org.staff.manage',async tx=>{
      const row=await tx.organizationMember.findFirst({where:{id,organization_id:org},
        select:{id:true,status:true,role:{select:{key:true}}}});
      if(!row)throw missing();
      if(row.status!=='ACTIVE' || row.role.key!=='OPERATOR')throw invalid();
      await this.replaceStations(tx,org,id,stationIds);
      await this.audit(tx,actor,org,'ORG_MEMBER_STATIONS_UPDATED',
        'ORGANIZATION_MEMBER',id,{}, {stationIds});
      return {memberId:id,stationIds};
    });
  }
  private policyResponse(row:Awaited<ReturnType<typeof effectiveReservationPolicy>>,
    billing:Awaited<ReturnType<typeof organizationBillingSettings>>){
    if(!row)return null;
    const taxRate=billing.taxRate?.toFixed(4)??'0.0000';
    return {id:row.id,enabled:row.enabled,currency:row.currency,
      feeMode:row.reservation_fee.isZero()?'FREE':'PAID',
      reservationFee:row.reservation_fee.toFixed(6),taxRate,
      taxInclusive:billing.taxInclusive,
      totalPayable:reservationPrice(row.reservation_fee.toFixed(6),row.currency,
        taxRate,billing.taxInclusive),slotMinutes:row.slot_minutes,
      reservationRequired:row.reservation_required,
      maxDurationMinutes:row.max_duration_minutes,maxAdvanceDays:row.max_advance_days,
      cancellationCutoffMinutes:row.cancellation_cutoff_minutes,
      gracePeriodMinutes:row.grace_period_minutes,noShowBehavior:row.no_show_behavior,
      lateCancellationFee:row.late_cancellation_fee.toFixed(6),
      noShowFee:row.no_show_fee.toFixed(6)};
  }
  defaultPolicy(actor:string,org:string){
    return this.prisma.withOrganizationTransaction(actor,org,
      'org.reservations.policy.manage',async tx=>{
        const row=await tx.reservationPolicy.findFirst({where:{organization_id:org,
          station_id:null}});
        const billing=await organizationBillingSettings(tx,org);
        return {organizationId:org,source:row?'ORGANIZATION':'INHERITED',
          policy:this.policyResponse(row,billing)};
      });
  }
  stationPolicy(actor:string,org:string,stationId:string){
    return this.prisma.withOrganizationTransaction(actor,org,
      'org.reservations.policy.manage',async tx=>{
        const station=await tx.station.findFirst({where:{id:stationId,organization_id:org},
          select:{id:true}});
        if(!station)throw missing();
        const own=await tx.reservationPolicy.findFirst({where:{organization_id:org,
          station_id:stationId}});
        const billing=await organizationBillingSettings(tx,org);
        const row=own??await effectiveReservationPolicy(tx,org,stationId,billing);
        return {stationId,source:own?'STATION':'INHERITED',
          policy:this.policyResponse(row,billing)};
      });
  }
  supportTickets(actor:string,org:string,q:OrganizationListQueryDto){
    return this.prisma.withOrganizationTransaction(actor,org,'org.support.read',async tx=>{
      const where={organization_id:org};
      const total=await tx.supportTicket.count({where});
      const rows=await tx.supportTicket.findMany({where,skip:(q.page-1)*q.limit,
        take:q.limit,orderBy:[{created_at:'desc'},{id:'asc'}],select:{id:true,
          ticket_number:true,subject:true,category:true,priority:true,status:true,
          station_id:true,created_at:true}});
      return paginated(rows.map(r=>({id:r.id,ticketNumber:r.ticket_number,
        subject:r.subject,category:r.category,priority:r.priority,status:r.status,
        stationId:r.station_id,createdAt:r.created_at})),q.page,q.limit,total);
    });
  }
  supportTicket(actor:string,org:string,id:string){
    return this.prisma.withOrganizationTransaction(actor,org,'org.support.read',async tx=>{
      const row=await tx.supportTicket.findFirst({where:{id,organization_id:org},
        select:{id:true,ticket_number:true,subject:true,category:true,priority:true,
          status:true,station_id:true,created_at:true,support_messages:{
            where:{is_internal:false},orderBy:{created_at:'asc'},select:{id:true,
              message:true,created_at:true}}}});
      if(!row)throw missing();
      return {id:row.id,ticketNumber:row.ticket_number,subject:row.subject,
        category:row.category,priority:row.priority,status:row.status,
        stationId:row.station_id,createdAt:row.created_at,
        messages:row.support_messages.map(m=>({id:m.id,message:m.message,
          createdAt:m.created_at}))};
    });
  }
}
