import { Inject, Injectable } from '@nestjs/common';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { encryptToken } from '../ocpp/ocpp-command-outbox.service.js';
import type { CreateReservationDto } from './reservations.dto.js';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { ReservationListQueryDto } from './reservations.dto.js';

const select = { id: true, station_id: true, evse_id: true, status: true,
  starts_at: true, ends_at: true, reservation_fee: true, currency: true, created_at: true } as const;
function response(r: { id: string; station_id: string; evse_id: string; status: string;
  starts_at: Date; ends_at: Date; reservation_fee: { toString(): string };
  currency: string; created_at: Date }) {
  return { id: r.id, stationId: r.station_id, evseId: r.evse_id, status: r.status,
    startsAt: r.starts_at, endsAt: r.ends_at, reservationFee: r.reservation_fee.toString(),
    currency: r.currency, createdAt: r.created_at };
}

function slotClock(at:Date,timeZone:string){
  const fields=Object.fromEntries(new Intl.DateTimeFormat('en-US',{
    timeZone,year:'numeric',month:'2-digit',day:'2-digit',
    weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
  }).formatToParts(at).map(p=>[p.type,p.value]));
  return {day:fields.year+'-'+fields.month+'-'+fields.day,
    weekday:['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(fields.weekday),
    minute:Number(fields.hour)*60+Number(fields.minute)};
}
function operating(openingType:string,hours:Array<{
  day_of_week:number;is_closed:boolean;opens_at:Date|null;
  closes_at:Date|null;valid_from:Date|null;valid_until:Date|null;
}>,at:Date,end:Date,timeZone:string){
  if(openingType==='24_HOURS')return true;
  const a=slotClock(at,timeZone),b=slotClock(end,timeZone);
  if(a.day!==b.day)return false;
  const dayDate=new Date(a.day+'T00:00:00.000Z');
  return hours.some(x=>!x.is_closed&&x.day_of_week===a.weekday&&
    x.opens_at&&x.closes_at&&
    (!x.valid_from||x.valid_from<=dayDate)&&
    (!x.valid_until||x.valid_until>=dayDate)&&
    x.opens_at.getUTCHours()*60+x.opens_at.getUTCMinutes()<=a.minute&&
    x.closes_at.getUTCHours()*60+x.closes_at.getUTCMinutes()>=b.minute);
}

@Injectable()
export class ReservationsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}
  async slots(stationId:string,calendarDate?:string){
    if(!calendarDate||!/^\d{4}-\d{2}-\d{2}$/.test(calendarDate)||
      Number.isNaN(Date.parse(calendarDate+'T00:00:00Z')))
      throw new ApiException('INVALID_DATE','Use YYYY-MM-DD for station local date',400);
    const station=await this.prisma.withAnonymousTransaction(tx=>tx.station.findFirst({
      where:{id:stationId,status:'ACTIVE',is_public:true},
      select:{id:true,organization_id:true,timezone:true,opening_type:true,
        organization:{select:{status:true}}},
    }));
    if(!station||station.organization.status!=='ACTIVE')
      throw new ApiException('STATION_NOT_FOUND','Station not found',404);
    return this.prisma.withPlatformTransaction(async tx=>{
      const [settings,specific,defaults]=await Promise.all([
        tx.organizationSetting.findUnique({where:{organization_id:station.organization_id},
          select:{reservation_enabled:true,public_station_listing:true}}),
        tx.reservationPolicy.findFirst({where:{station_id:stationId}}),
        tx.reservationPolicy.findFirst({where:{
          organization_id:station.organization_id,station_id:null}}),
      ]);
      const policy=specific??defaults;
      if(!settings?.public_station_listing||!settings.reservation_enabled||
        !policy?.enabled||policy.status!=='ACTIVE')
        return {stationId,reservable:false,reasonCode:'RESERVATIONS_DISABLED',slots:[]};
      const ports=await tx.evse.findMany({where:{station_id:stationId,status:'AVAILABLE'},
        include:{charging_device:{select:{protocol_version:true,commissioned_at:true,
          connection_status:true,last_heartbeat_at:true,security_profile:true,
          charger_capabilities:{where:{capability_key:{in:['reserveNow','cancelReservation']},
            is_supported:true,verified_at:{not:null}},select:{capability_key:true}}}},
          connectors:{where:{current_status:'AVAILABLE'},select:{id:true}},
        }});
      const valid=ports.filter(p=>p.charging_device.commissioned_at&&
        p.charging_device.security_profile===2&&
        p.charging_device.connection_status==='CONNECTED'&&
        p.charging_device.last_heartbeat_at&&
        Date.now()-p.charging_device.last_heartbeat_at.getTime()<180000&&
        ['1.6J','2.0.1'].includes(p.charging_device.protocol_version)&&
        ['reserveNow','cancelReservation'].every(k=>
          p.charging_device.charger_capabilities.some(x=>x.capability_key===k))&&
        p.connectors.length);
      if(!valid.length)return {stationId,reservable:false,
        reasonCode:'HARDWARE_RESERVATION_UNAVAILABLE',slots:[]};
      const anchor=Date.parse(calendarDate+'T00:00:00Z');
      const lower=new Date(anchor-36*3600000),upper=new Date(anchor+60*3600000);
      const [hours,closures,bookings,charging]=await Promise.all([
        tx.stationOperatingHour.findMany({where:{station_id:stationId}}),
        tx.stationClosure.findMany({where:{station_id:stationId,starts_at:{lt:upper},
          ends_at:{gt:lower}},select:{starts_at:true,ends_at:true}}),
        tx.reservation.findMany({where:{station_id:stationId,
          status:{in:['PENDING','CONFIRMED','ACTIVE']},
          starts_at:{lt:upper},ends_at:{gt:lower}},
          select:{evse_id:true,starts_at:true,ends_at:true}}),
        tx.chargingSession.findMany({where:{station_id:stationId,
          status:{in:['PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED']}},
          select:{evse_id:true}}),
      ]);
      const slots:Array<{evseId:string;connectorId:string;startsAt:string;
        endsAt:string;reservationFee:string;currency:string}>=[];
      const now=Date.now(),latest=now+policy.max_advance_days*86400000;
      // Iterate UTC instants and compare IANA local time: DST invalid/repeated
      // wall-clock slots are handled without fabricating unavailable times.
      for(let ms=lower.getTime();ms<upper.getTime();ms+=60000){
        const at=new Date(ms),end=new Date(ms+policy.slot_minutes*60000);
        const local=slotClock(at,station.timezone);
        if(ms<=now||ms>latest||local.day!==calendarDate||
          local.minute%policy.slot_minutes!==0||
          !operating(station.opening_type,hours,at,end,station.timezone)||
          closures.some(c=>c.starts_at<end&&c.ends_at>at))continue;
        for(const port of valid){
          if(charging.some(c=>c.evse_id===port.id)||
            bookings.some(b=>b.evse_id===port.id&&b.starts_at<end&&b.ends_at>at))continue;
          slots.push({evseId:port.id,connectorId:port.connectors[0]!.id,
            startsAt:at.toISOString(),endsAt:end.toISOString(),
            reservationFee:policy.reservation_fee.toFixed(6),currency:policy.currency});
          if(slots.length>=500)return {stationId,reservable:true,reasonCode:null,slots};
        }
      }
      return {stationId,reservable:true,reasonCode:null,slots};
    });
  }
  create(): never {
    throw new ApiException('RESERVATION_INTEGRATION_UNAVAILABLE',
      'Hardware reservation confirmation is not available', 503);
  }
  async list(userId: string, query: ReservationListQueryDto) {
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const where = { user_id: userId };
      const total = await tx.reservation.count({ where });
      const rows = await tx.reservation.findMany({ where, select,
        orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
        skip: (query.page-1)*query.limit, take: query.limit });
      return paginated(rows.map(response), query.page, query.limit, total);
    });
  }
  async get(userId: string, id: string) {
    const row = await this.prisma.withRlsContext({ userId }, (tx) => tx.reservation.findFirst({
      where: { id, user_id: userId }, select }));
    if (!row) throw new ApiException('RESERVATION_NOT_FOUND', 'Reservation not found', 404);
    return response(row);
  }
  async cancel(userId: string, id: string): Promise<never> {
    await this.get(userId, id);
    throw new ApiException('RESERVATION_INTEGRATION_UNAVAILABLE',
      'Hardware cancellation and fee settlement are not available', 503);
  }
}
