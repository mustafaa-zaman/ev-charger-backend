import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { ApiException } from '../../common/api-exception.js';
import { PrismaService } from '../../database/prisma.service.js';
import { paginated } from '../../common/api-response.js';
import { paginationOffset } from '../../common/pagination.js';
import { lockStationClosure } from '../stations/station-closure-lock.js';
import type { AdminClosureListQueryDto } from './admin.dto.js';
import type { AdminStationClosureDto,AdminStationClosureUpdateDto } from './admin-config.dto.js';
import { AdminConfigAccess } from './admin-config-access.js';

@Injectable()
export class StationClosureService extends AdminConfigAccess {
  constructor(prisma:PrismaService){super(prisma);}
  async addClosure(actor:string,id:string,b:AdminStationClosureDto,scope?:string){
    const start=new Date(b.startsAt),end=new Date(b.endsAt);
    if(!Number.isFinite(start.getTime())||!Number.isFinite(end.getTime())||end<=start)
      throw new ApiException('INVALID_CLOSURE','Invalid closure range',400);
    return this.runConfig(actor,scope,'org.stations.manage',async tx=>{
      const station=await tx.station.findUnique({where:{id},select:{id:true,organization_id:true}});
      if(!station)throw new ApiException('STATION_NOT_FOUND','Station missing',404);
      this.assertScope(scope,station.organization_id);
      await lockStationClosure(tx,station.id);
      if(await tx.reservation.findFirst({where:{station_id:id,
        status:{in:['PENDING','CONFIRMED','ACTIVE']},starts_at:{lt:end},ends_at:{gt:start}},
        select:{id:true}}))
        throw new ApiException('CLOSURE_BOOKING_CONFLICT',
          'Resolve existing reservations before closing',409);
      if(scope){
        const duplicate=await tx.stationClosure.findFirst({where:{station_id:id,
          starts_at:start,ends_at:end,reason:b.reason??null},select:{id:true}});
        if(duplicate)return {id:duplicate.id,stationId:id};
      }
      const row=await tx.stationClosure.create({data:{station_id:id,starts_at:start,
        ends_at:end,reason:b.reason,created_by_user_id:actor}});
      await this.audit(tx,actor,station.organization_id,this.action(scope,'ADMIN_STATION_CLOSURE'),
        'STATION',id,{closureId:row.id,startsAt:row.starts_at,
          endsAt:row.ends_at,reason:row.reason});
      return {id:row.id,stationId:id};
    });
  }
  async updateClosure(actor:string,stationId:string,id:string,
    b:AdminStationClosureUpdateDto,scope?:string){
    if(b.startsAt===undefined&&b.endsAt===undefined&&b.reason===undefined)
      throw new ApiException('INVALID_CLOSURE','No editable field supplied',400);
    return this.runConfig(actor,scope,'org.stations.manage',async tx=>{
      const station=await tx.station.findUnique({where:{id:stationId},
        select:{id:true,organization_id:true}});
      if(!station)throw new ApiException('STATION_NOT_FOUND','Station missing',404);
      this.assertScope(scope,station.organization_id);
      await lockStationClosure(tx,station.id);
      const old=await tx.stationClosure.findFirst({where:{id,station_id:station.id},
        select:{id:true,starts_at:true,ends_at:true,reason:true}});
      if(!old)throw new ApiException('CLOSURE_NOT_FOUND','Closure missing',404);
      const now=new Date();
      if(old.ends_at<=now)
        throw new ApiException('CLOSURE_HISTORICAL','Historical closure cannot be changed',409);
      const active=old.starts_at<=now;
      const start=b.startsAt?new Date(b.startsAt):old.starts_at;
      const end=b.endsAt?new Date(b.endsAt):old.ends_at;
      if(!Number.isFinite(start.getTime())||!Number.isFinite(end.getTime())||
        (active ? start.getTime()!==old.starts_at.getTime()||end<=now : start<=now||end<=start))
        throw new ApiException('INVALID_CLOSURE','Invalid closure range',400);
      if((active ? end>old.ends_at :
        start.getTime()!==old.starts_at.getTime()||end.getTime()!==old.ends_at.getTime())&&
        await tx.reservation.findFirst({where:{station_id:station.id,
        status:{in:['PENDING','CONFIRMED','ACTIVE']},starts_at:{lt:end},ends_at:{gt:start}},
        select:{id:true}}))
        throw new ApiException('CLOSURE_BOOKING_CONFLICT',
          'Resolve existing reservations before changing closure',409);
      const row=await tx.stationClosure.update({where:{id},data:{
        starts_at:start,ends_at:end,
        ...(b.reason!==undefined?{reason:b.reason}:{})}});
      await this.audit(tx,actor,station.organization_id,
        this.action(scope,'ADMIN_STATION_CLOSURE_UPDATED'),'STATION_CLOSURE',id,
        {stationId,startsAt:row.starts_at,endsAt:row.ends_at,reason:row.reason},
        {stationId,startsAt:old.starts_at,endsAt:old.ends_at,reason:old.reason});
      return {id,stationId,startsAt:row.starts_at,endsAt:row.ends_at,
        reason:row.reason,updatedAt:row.updated_at};
    });
  }
  async deleteClosure(actor:string,stationId:string,id:string,scope?:string){
    return this.runConfig(actor,scope,'org.stations.manage',async tx=>{
      const station=await tx.station.findUnique({where:{id:stationId},
        select:{id:true,organization_id:true}});
      if(!station)throw new ApiException('STATION_NOT_FOUND','Station missing',404);
      this.assertScope(scope,station.organization_id);
      await lockStationClosure(tx,station.id);
      const row=await tx.stationClosure.findFirst({where:{id,station_id:station.id},
        select:{starts_at:true,ends_at:true,reason:true}});
      if(!row)throw new ApiException('CLOSURE_NOT_FOUND','Closure missing',404);
      const now=new Date();
      if(row.ends_at<=now)
        throw new ApiException('CLOSURE_HISTORICAL','Historical closure cannot be deleted',409);
      if(row.starts_at<=now){
        await tx.stationClosure.update({where:{id},data:{ends_at:now}});
        await this.audit(tx,actor,station.organization_id,
          this.action(scope,'ADMIN_STATION_CLOSURE_DELETED'),'STATION_CLOSURE',id,
          {stationId,ended:true,endsAt:now},
          {stationId,startsAt:row.starts_at,endsAt:row.ends_at,reason:row.reason});
        return {id,stationId,ended:true};
      }
      await tx.stationClosure.delete({where:{id}});
      await this.audit(tx,actor,station.organization_id,
        this.action(scope,'ADMIN_STATION_CLOSURE_DELETED'),'STATION_CLOSURE',id,
        {stationId,deleted:true},
        {stationId,startsAt:row.starts_at,endsAt:row.ends_at,reason:row.reason});
      return {id,stationId,deleted:true};
    });
  }
  closures(actor:string,id:string,q:AdminClosureListQueryDto,scope?:string){
    const read=async(tx:Prisma.TransactionClient)=>{
      const station=await tx.station.findUnique({where:{id},
        select:{organization_id:true}});
      if(!station)throw new ApiException('STATION_NOT_FOUND','Station missing',404);
      this.assertScope(scope,station.organization_id);
      const [total,rows]=await Promise.all([
        tx.stationClosure.count({where:{station_id:id}}),
        tx.stationClosure.findMany({where:{station_id:id},
        select:{id:true,starts_at:true,ends_at:true,reason:true,
          created_at:true,updated_at:true,created_by_user_id:true},
        orderBy:[{starts_at:'desc'},{id:'asc'}],
        ...paginationOffset(q)})]);
      return paginated(rows.map(r=>({id:r.id,stationId:id,startsAt:r.starts_at,
        endsAt:r.ends_at,reason:r.reason,createdAt:r.created_at,
        updatedAt:r.updated_at,createdByUserId:r.created_by_user_id})),
        q.page,q.limit,total);
    };
    return scope ? this.prisma.withOrganizationTransaction(actor,scope,
      'org.stations.manage',tx=>read(tx)) :
      this.prisma.withVerifiedPlatformTransaction(actor,read);
  }
}
