import { Inject, Injectable } from '@nestjs/common';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { encryptToken } from '../ocpp/ocpp-command-outbox.service.js';
import type { CreateReservationDto } from './reservations.dto.js';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import { PrismaService } from '../../database/prisma.service.js';
import { lockDeviceLifecycle } from '../ocpp/device-lifecycle-lock.js';
import { OcppAdmissionState } from '../ocpp/ocpp-admission-state.js';
import { connectorHardwareEvidenceSafe } from '../ocpp/connector-start-eligibility.js';
import type { ReservationListQueryDto } from './reservations.dto.js';
import { vehicleConnectorMatches } from '../vehicles/vehicle-compatibility.js';
import { organizationBillingSettings } from '../charging/billing-settings.js';

// Physical charge duration has no guaranteed end. Future requests can
// remain PENDING until a near-arrival ReserveNow is accepted by hardware;
// immediate slots must never race an unresolved physical transaction.
const ARRIVAL_RESERVATION_HORIZON_MS = 15*60_000;
const PHYSICALLY_BUSY = ['PREPARING','CHARGING','SUSPENDED_EV',
  'SUSPENDED_EVSE','FINISHING'] as const;
const ACTIVE_SESSION_STATES = ['PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED'] as const;

export async function effectiveReservationPolicy(tx:Prisma.TransactionClient,
  organizationId:string,stationId:string){
  const specific=await tx.reservationPolicy.findFirst({where:{station_id:stationId,
    organization_id:organizationId}});
  if(specific)return specific;
  const settings=await organizationBillingSettings(tx,organizationId);
  const own=await tx.reservationPolicy.findFirst({where:{organization_id:organizationId,
    station_id:null}});
  if(own)return {...own,
    enabled:settings.reservationEnabledSource==='ORGANIZATION'?
      settings.reservationEnabled:own.enabled,
    reservation_required:settings.reservationRequiredSource==='ORGANIZATION'?
      settings.reservationRequired:own.reservation_required,
    reservation_fee:settings.reservationFeeSource==='ORGANIZATION'?
      settings.reservationFee!:own.reservation_fee,
    late_cancellation_fee:settings.cancellationFeeSource==='ORGANIZATION'?
      settings.cancellationFee!:own.late_cancellation_fee};
  const platform=await tx.platformSetting.findUnique({where:{country_code_currency:{
    country_code:settings.countryCode,currency:settings.currency}}});
  if(!platform||!settings.reservationEnabled||!platform.slot_minutes||
    !platform.max_duration_minutes||!platform.max_advance_days||!platform.no_show_behavior){
    if(settings.reservationEnabled&&settings.reservationRequired)
      throw new ApiException('RESERVATION_POLICY_INCOMPLETE',
        'Mandatory reservation policy is not fully configured',503);
    return null;
  }
  return {id:platform.id,organization_id:organizationId,station_id:null,
    enabled:settings.reservationEnabled,status:'ACTIVE',currency:settings.currency,
    reservation_required:settings.reservationRequired,
    reservation_fee:settings.reservationFee??new Prisma.Decimal(0),
    late_cancellation_fee:settings.cancellationFee??new Prisma.Decimal(0),
    no_show_fee:platform.no_show_fee??new Prisma.Decimal(0),
    slot_minutes:platform.slot_minutes,max_duration_minutes:platform.max_duration_minutes,
    max_advance_days:platform.max_advance_days,
    grace_period_minutes:platform.grace_period_minutes??0,
    cancellation_cutoff_minutes:platform.cancellation_cutoff_minutes??0,
    no_show_behavior:platform.no_show_behavior};
}

const select = { id: true, station_id: true, evse_id: true, status: true,
  starts_at: true, ends_at: true, reservation_fee: true, currency: true, created_at: true } as const;
function response(r: { id: string; station_id: string; evse_id: string; status: string;
  starts_at: Date; ends_at: Date; reservation_fee: { toString(): string };
  currency: string; created_at: Date }) {
  return { id: r.id, stationId: r.station_id, evseId: r.evse_id, status: r.status,
    startsAt: r.starts_at, endsAt: r.ends_at, reservationFee: r.reservation_fee.toString(),
    currency: r.currency, createdAt: r.created_at };
}

const slotFormatters=new Map<string,Intl.DateTimeFormat>();
export function slotClock(at:Date,timeZone:string){
  let formatter=slotFormatters.get(timeZone);
  if(!formatter){
    formatter=new Intl.DateTimeFormat('en-US',{
      timeZone,year:'numeric',month:'2-digit',day:'2-digit',
      weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
    });
    if(slotFormatters.size>=64)slotFormatters.delete(slotFormatters.keys().next().value!);
    slotFormatters.set(timeZone,formatter);
  }
  const fields=Object.fromEntries(formatter.formatToParts(at).map(p=>[p.type,p.value]));
  return {day:fields.year+'-'+fields.month+'-'+fields.day,
    weekday:['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].indexOf(fields.weekday)+1,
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
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly admission:OcppAdmissionState) {}
  async slots(stationId:string,calendarDate?:string){
    if(!calendarDate||!/^\d{4}-\d{2}-\d{2}$/.test(calendarDate)||
      Number.isNaN(Date.parse(calendarDate+'T00:00:00Z')))
      throw new ApiException('INVALID_DATE','Use YYYY-MM-DD for station local date',400);
    return this.prisma.withPlatformTransaction(async tx=>{
      const station=await tx.station.findFirst({
        where:{id:stationId,status:'ACTIVE',is_public:true},
        select:{id:true,organization_id:true,timezone:true,opening_type:true,
          organization:{select:{status:true}}},
      });
      if(!station||station.organization.status!=='ACTIVE')throw new ApiException(
        'STATION_NOT_FOUND','Station not found',404);
      const visibility=await tx.$queryRaw<Array<{allowed:boolean}>>`
        SELECT ev_public_station_visible(${stationId}::uuid) AS allowed
      `;
      if(visibility[0]?.allowed!==true)throw new ApiException(
        'STATION_NOT_FOUND','Station not publicly available',404);
      const [settings,policy]=await Promise.all([
        tx.organizationSetting.findUnique({where:{organization_id:station.organization_id},
          select:{reservation_enabled:true,public_station_listing:true}}),
        effectiveReservationPolicy(tx,station.organization_id,stationId),
      ]);
      const business=await organizationBillingSettings(tx,station.organization_id);
      if(settings?.public_station_listing===false||!business.reservationEnabled||
        !policy?.enabled||policy.status!=='ACTIVE')
        return {stationId,reservable:false,reasonCode:'RESERVATIONS_DISABLED',slots:[]};
      const ports=await tx.evse.findMany({where:{station_id:stationId,
        status:{in:['AVAILABLE',...PHYSICALLY_BUSY]}},
        include:{charging_device:{select:{protocol_version:true,commissioned_at:true,
          connection_status:true,last_heartbeat_at:true,last_connected_at:true,
          security_profile:true,
          charger_capabilities:{where:{capability_key:{in:['reserveNow','cancelReservation','remoteStart','remoteStop']},
            is_supported:true,verified_at:{not:null}},select:{capability_key:true}}}},
          connectors:{where:{current_status:{in:['AVAILABLE',...PHYSICALLY_BUSY]}},
            select:{id:true,evse_id:true,connector_number:true,current_status:true,last_status_at:true},
            orderBy:{connector_number:'asc'}},
        }});
      const valid=ports.filter(p=>p.charging_device.commissioned_at&&
        p.charging_device.security_profile===2&&
        p.charging_device.connection_status==='CONNECTED'&&
        p.charging_device.last_heartbeat_at&&
        Date.now()-p.charging_device.last_heartbeat_at.getTime()<180000&&
        ['1.6J','2.0.1'].includes(p.charging_device.protocol_version)&&
        ['reserveNow','cancelReservation','remoteStart','remoteStop'].every(k=>
          p.charging_device.charger_capabilities.some(x=>x.capability_key===k))&&
        p.connectors.length);
      const admission=new Map<string,boolean>(),actionable:typeof valid=[];
      for(const port of valid){
        let ready=admission.get(port.charging_device_id);
        if(ready===undefined){ready=await this.admission.activeForNewWork(tx,port.charging_device_id);
          admission.set(port.charging_device_id,ready);}
        if(ready)actionable.push(port);
      }
      if(!actionable.length)return {stationId,reservable:false,
        reasonCode:'HARDWARE_RESERVATION_UNAVAILABLE',slots:[]};
      const controllerCache=new Map<string,Promise<boolean>>();
      const safePorts=await Promise.all(actionable.map(async port=>({
        ...port,connectors:(await Promise.all(port.connectors.map(async connector=>
          await connectorHardwareEvidenceSafe(tx,{
            ...connector,charging_device_id:port.charging_device_id,
            evse:{status:port.status},
          },port.charging_device.protocol_version,
          port.charging_device.last_connected_at,controllerCache)?connector:null)))
          .filter((connector):connector is typeof port.connectors[number]=>connector!==null),
      })));
      if(!safePorts.some(port=>port.connectors.length))return {stationId,reservable:false,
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
          status:{in:[...ACTIVE_SESSION_STATES]}},
          select:{evse_id:true,status:true,started_at:true,stopped_at:true}}),
      ]);
      const slots:Array<{evseId:string;connectorId:string;startsAt:string;
        endsAt:string;reservationFee:string;currency:string;provisional:boolean;
        physicalEndUnverified:boolean;reasonCode:string|null}>=[];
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
        for(const port of safePorts){
          if(bookings.some(b=>b.evse_id===port.id&&b.starts_at<end&&b.ends_at>at))continue;
          const ongoing=charging.filter(c=>c.evse_id===port.id);
          const uncertainEnd=ongoing.length>0;
          const sufficientlyFuture=ms-now>ARRIVAL_RESERVATION_HORIZON_MS;
          // A still-energized EVSE has no provable physical end time.
          // Only offer distant future time as PROVISIONAL, never guarantee it.
          if(uncertainEnd&&!sufficientlyFuture)continue;
          const connector=port.connectors.find(c=>c.current_status==='AVAILABLE'&&
            port.status==='AVAILABLE') ??
            (uncertainEnd&&sufficientlyFuture?
              port.connectors.find(c=>c.current_status==='AVAILABLE'||
                PHYSICALLY_BUSY.some(state=>state===c.current_status)):undefined);
          if(!connector)continue;
          if(!uncertainEnd&&(port.status!=='AVAILABLE'||
            connector.current_status!=='AVAILABLE'))continue;
          slots.push({evseId:port.id,connectorId:connector.id,
            startsAt:at.toISOString(),endsAt:end.toISOString(),
            reservationFee:policy.reservation_fee.toFixed(6),currency:policy.currency,
            provisional:true,physicalEndUnverified:uncertainEnd,
            reasonCode:uncertainEnd?'ACTIVE_SESSION_END_UNKNOWN':null});
          if(slots.length>=500)return {stationId,reservable:true,reasonCode:null,slots};
        }
      }
      return {stationId,reservable:true,reasonCode:null,slots};
    });
  }
  async create(userId:string,input:CreateReservationDto){
    const start=new Date(input.startsAt),end=new Date(input.endsAt),now=new Date();
    if(!Number.isFinite(start.getTime())||!Number.isFinite(end.getTime())||
      start<=now||end<=start||end.getTime()-start.getTime()>86400000)
      throw new ApiException('INVALID_BOOKING_RANGE','Invalid reservation range',400);
    if(!/^[A-Za-z0-9:_-]{8,120}$/.test(input.idempotencyKey))
      throw new ApiException('INVALID_IDEMPOTENCY_KEY','Invalid booking key',400);
    if(process.env.OCPP_COMMAND_WORKER_ENABLED!=='true')throw new ApiException(
      'RESERVATION_INTEGRATION_UNAVAILABLE','Hardware reservation worker disabled',503);
    const code='R'+createHash('sha256').update(userId+':'+input.idempotencyKey)
      .digest('hex').slice(0,36);
    return this.prisma.withPlatformTransaction(async tx=>{
      const user=await tx.user.findUnique({where:{id:userId},select:{status:true}});
      if(user?.status!=='ACTIVE')throw new ApiException('USER_INACTIVE','User inactive',403);
      let evse=await tx.evse.findUnique({where:{id:input.evseId},select:{
        id:true,organization_id:true,station_id:true,charging_device_id:true,
        evse_numeric_id:true,status:true,
        charging_device:{select:{protocol_version:true}}}});
      if(!evse)throw new ApiException('EVSE_NOT_FOUND','EVSE unavailable',404);
      await lockDeviceLifecycle(tx,evse.charging_device_id);
      await tx.$queryRaw`SELECT id FROM evses WHERE id=${input.evseId}::uuid FOR UPDATE`;
      evse=await tx.evse.findUnique({where:{id:input.evseId},select:{
        id:true,organization_id:true,station_id:true,charging_device_id:true,
        evse_numeric_id:true,status:true,
        charging_device:{select:{protocol_version:true}}}});
      if(!evse)throw new ApiException('EVSE_NOT_FOUND','EVSE unavailable',404);
      const previous=await tx.reservation.findUnique({where:{reservation_code:code}});
      if(previous){
        if(previous.user_id!==userId||previous.evse_id!==evse.id||
          previous.vehicle_id!==(input.vehicleId??null)||
          previous.starts_at.getTime()!==start.getTime()||
          previous.ends_at.getTime()!==end.getTime())
          throw new ApiException('IDEMPOTENCY_CONFLICT','Booking key reused',409);
        return response(previous);
      }
      const station=await tx.station.findUnique({where:{id:evse.station_id},
        select:{status:true,is_public:true,timezone:true,opening_type:true,
          organization:{select:{status:true}}}});
      if(!station)throw new ApiException('STATION_UNAVAILABLE','Station missing',404);
      const eligibility=await tx.$queryRaw<Array<{allowed:boolean}>>`
        SELECT ev_public_station_visible(${evse.station_id}::uuid) AS allowed`;
      if(eligibility[0]?.allowed!==true||station.organization.status!=='ACTIVE')
        throw new ApiException('STATION_UNAVAILABLE','Station not public',403);
      const [business,policy]=await Promise.all([
        organizationBillingSettings(tx,evse.organization_id),
        effectiveReservationPolicy(tx,evse.organization_id,evse.station_id),
      ]);
      if(!business.reservationEnabled||!policy?.enabled||policy.status!=='ACTIVE')
        throw new ApiException('RESERVATIONS_DISABLED','Reservations disabled',409);
      const duration=(end.getTime()-start.getTime())/60000,local=slotClock(start,station.timezone);
      if(duration>policy.max_duration_minutes||duration%policy.slot_minutes!==0||
        start.getTime()>now.getTime()+policy.max_advance_days*86400000||
        local.minute%policy.slot_minutes!==0)
        throw new ApiException('POLICY_SLOT_CONFLICT','Outside permitted booking window',409);
      const [hours,closures,busy,charging,ports]=await Promise.all([
        tx.stationOperatingHour.findMany({where:{station_id:evse.station_id}}),
        tx.stationClosure.findFirst({where:{station_id:evse.station_id,
          starts_at:{lt:end},ends_at:{gt:start}},select:{id:true}}),
        tx.reservation.findFirst({where:{evse_id:evse.id,
          status:{in:['PENDING','CONFIRMED','ACTIVE']},
          starts_at:{lt:end},ends_at:{gt:start}},select:{id:true}}),
        tx.chargingSession.findFirst({where:{evse_id:evse.id,
          status:{in:[...ACTIVE_SESSION_STATES]}},
          select:{id:true,status:true,started_at:true,stopped_at:true}}),
        tx.connector.findMany({where:{evse_id:evse.id,
          current_status:{in:['AVAILABLE',...PHYSICALLY_BUSY]}},
          select:{id:true,evse_id:true,connector_number:true,connector_standard:true,power_type:true,
            current_status:true,last_status_at:true},
          orderBy:{connector_number:'asc'}}),
      ]);
      const device=await tx.chargingDevice.findUnique({where:{id:evse.charging_device_id},
        select:{commissioned_at:true,security_profile:true,connection_status:true,
          last_heartbeat_at:true,last_connected_at:true,protocol_version:true,
          charger_capabilities:{where:{
            capability_key:{in:['reserveNow','cancelReservation','remoteStart','remoteStop']},
            is_supported:true,verified_at:{not:null}},select:{capability_key:true}}}});
      const uncertainEnd=!!charging;
      const sufficientlyFuture=start.getTime()-now.getTime()>ARRIVAL_RESERVATION_HORIZON_MS;
      const controllerCache=new Map<string,Promise<boolean>>();
      const safePorts=device ? (await Promise.all(ports.map(async port=>
        await connectorHardwareEvidenceSafe(tx,{
          ...port,charging_device_id:evse.charging_device_id,
          evse:{status:evse.status},
        },device.protocol_version,device.last_connected_at,controllerCache)?port:null)))
        .filter((port):port is typeof ports[number]=>port!==null) : [];
      // Never treat a current physical session as a known future occupancy
      // interval: its end is unverified. A future reservation is only PENDING
      // and is confirmed solely after a later charger ReserveNow acceptance.
      const availablePort=safePorts.find(p=>p.current_status==='AVAILABLE'&&
        evse.status==='AVAILABLE');
      const speculativePort=uncertainEnd&&sufficientlyFuture&&
        ['AVAILABLE',...PHYSICALLY_BUSY].includes(evse.status)?
          safePorts.find(p=>p.current_status==='AVAILABLE'||
            PHYSICALLY_BUSY.some(state=>state===p.current_status)):undefined;
      let connector=availablePort??speculativePort;
      if(!device||!device.commissioned_at||device.security_profile!==2||
        device.connection_status!=='CONNECTED'||!device.last_heartbeat_at||
        Date.now()-device.last_heartbeat_at.getTime()>180000||
        !['1.6J','2.0.1'].includes(device.protocol_version)||
        !['reserveNow','cancelReservation','remoteStart','remoteStop'].every(k=>
          device.charger_capabilities.some(x=>x.capability_key===k))||
        !connector||closures||busy||(uncertainEnd&&!sufficientlyFuture)||
        !operating(station.opening_type,hours,start,end,station.timezone))
        throw new ApiException('RESERVATION_SLOT_UNAVAILABLE','Slot or charger unavailable',409);
      if(input.vehicleId){
        // Read owner-only vehicle tables under this transaction's verified
        // caller identity; keep the platform context for charger orchestration.
        await tx.$queryRaw`SELECT set_config('app.user_id', ${userId}, true)`;
        const vehicle=await tx.vehicle.findFirst({where:{
          id:input.vehicleId,user_id:userId,status:'ACTIVE'},
          select:{vehicle_connectors:{select:{connector_standard:true,
            charging_type:true}}}});
        await tx.$queryRaw`SELECT set_config('app.user_id', '', true)`;
        if(!vehicle)throw new ApiException('VEHICLE_NOT_FOUND','Vehicle unavailable',404);
        connector=safePorts.find(p=>p.current_status==='AVAILABLE'&&
          evse.status==='AVAILABLE'&&vehicleConnectorMatches(vehicle.vehicle_connectors,p))??
          (uncertainEnd&&sufficientlyFuture?safePorts.find(p=>
            (p.current_status==='AVAILABLE'||PHYSICALLY_BUSY.some(state=>state===p.current_status))&&
            vehicleConnectorMatches(vehicle.vehicle_connectors,p)):undefined);
        if(!connector)
          throw new ApiException('VEHICLE_CONNECTOR_INCOMPATIBLE',
            'Selected vehicle connector is not compatible with this charger',409);
      }
      await this.admission.assertActiveForNewWork(tx,evse.charging_device_id);
      const reservationId=randomUUID(),commandId=randomUUID();
      const tokenId=randomUUID(),token=randomBytes(10).toString('hex');
      const [next]=await tx.$queryRaw<Array<{id:number}>>`
        SELECT nextval('ocpp201_remote_start_id_seq')::integer AS id`;
      if(!next?.id)throw new ApiException('RESERVATION_ID_EXHAUSTED',
        'OCPP reservation ID unavailable',503);
      const expiry=new Date(end.getTime()+policy.grace_period_minutes*60000);
      // ReserveNow has expiry but NO future start. Dispatch close to arrival;
      // booking is PENDING until the charger explicitly accepts ReserveNow.
      const sendAt=new Date(Math.max(now.getTime(),start.getTime()-
        Math.min(policy.grace_period_minutes||5,15)*60000));
      const snapshot={policyId:policy.id,stationId:evse.station_id,
        slotMinutes:policy.slot_minutes,maxDurationMinutes:policy.max_duration_minutes,
        gracePeriodMinutes:policy.grace_period_minutes,
        cancellationCutoffMinutes:policy.cancellation_cutoff_minutes,
        noShowBehavior:policy.no_show_behavior,noShowFee:policy.no_show_fee.toFixed(6),
        lateCancellationFee:policy.late_cancellation_fee.toFixed(6),
        feeMode:policy.reservation_fee.isZero()?'FREE':'PAID',
        reservationFee:policy.reservation_fee.toFixed(6),currency:policy.currency,
        reservationRequired:policy.reservation_required,
        startsAt:start.toISOString(),endsAt:end.toISOString(),
        ocppReservationId:next.id,chargingTokenId:tokenId,
        sendNotBefore:sendAt.toISOString(),
        physicalEndUnverifiedAtBooking:uncertainEnd,
        hardwareAcceptanceRequired:true};
      await tx.chargingToken.create({data:{id:tokenId,user_id:userId,
        token_uid_hash:createHash('sha256').update(token).digest('hex'),
        token_type:'APP',issuer_organization_id:evse.organization_id,
        status:'ACTIVE',valid_from:now,valid_until:expiry}});
      const row=await tx.reservation.create({data:{
        id:reservationId,organization_id:evse.organization_id,user_id:userId,
        ...(input.vehicleId?{vehicle_id:input.vehicleId}:{}),
        station_id:evse.station_id,charging_device_id:evse.charging_device_id,
        evse_id:evse.id,connector_id:connector.id,reservation_code:code,
        status:'PENDING',starts_at:start,ends_at:end,
        policy_snapshot:snapshot as Prisma.InputJsonValue,
        reservation_fee:policy.reservation_fee,currency:policy.currency,
      }});
      await tx.chargerCommand.create({data:{
        id:commandId,organization_id:evse.organization_id,
        charging_device_id:evse.charging_device_id,command_type:'RESERVE',
        protocol_version:device.protocol_version,
        command_payload:{action:'ReserveNow',reservationId:row.id,
          ocppReservationId:next.id,connectorNumber:connector.connector_number,
          evseNumericId:evse.evse_numeric_id,expiresAt:expiry.toISOString(),
          sendNotBefore:sendAt.toISOString(),
          encryptedToken:encryptToken(token,commandId+':'+row.id),
        } as Prisma.InputJsonValue,
        status:'PENDING',idempotency_key:'RESERVE:'+row.id,
        requested_by_user_id:userId,requested_at:now,expires_at:expiry,
      }});
      await tx.reservationEvent.create({data:{reservation_id:row.id,
        event_type:'RESERVATION_REQUESTED',new_status:'PENDING',
        event_data:{commandId,sendNotBefore:sendAt.toISOString()},
        occurred_at:now}});
      await tx.outboxEvent.create({data:{aggregate_type:'CHARGER_COMMAND',
        aggregate_id:commandId,event_type:'CHARGER_COMMAND_QUEUED',
        payload:{commandId,reservationId:row.id},occurred_at:now}});
      return response(row);
    });
  }
  /**
   * Existing reservation_events serve as durable, owner-scoped in-app notices.
   * No notification table or external-delivery success is invented.
   */
  async notifications(userId:string,limit=50){
    const bounded=Math.max(1,Math.min(100,limit));
    return this.prisma.withRlsContext({userId},tx=>tx.reservationEvent.findMany({
      where:{reservation:{user_id:userId},OR:[{event_type:{in:[
        'CHARGER_ACCEPTED','CHARGER_REJECTED','RESERVATION_REMINDER',
        'CANCELLATION_ACCEPTED','CANCELLATION_REJECTED','CANCELLED_BEFORE_SEND',
        'NO_SHOW','EXPIRED',
      ]}},{event_type:{in:['CHARGER_RESERVATION_REMOVED',
        'CHARGER_RESERVATION_EXPIRED']},previous_status:'CONFIRMED',
        new_status:{in:['CANCELLED','EXPIRED']}}]},
      select:{id:true,reservation_id:true,event_type:true,new_status:true,occurred_at:true},
      orderBy:[{occurred_at:'desc'},{id:'desc'}],take:bounded,
    }));
  }

  /** One durable reminder per reservation, safe across multiple workers. */
  async remind(limit=40):Promise<number>{
    if(!Number.isInteger(limit)||limit<1||limit>100)
      throw new RangeError('Reminder batch must be between 1 and 100');
    const now=new Date(),horizon=new Date(now.getTime()+30*60000);
    const due=await this.prisma.withPlatformTransaction(tx=>
      tx.reservation.findMany({where:{status:'CONFIRMED',
        starts_at:{gt:now,lte:horizon},
        reservation_events:{none:{event_type:'RESERVATION_REMINDER'}}},
        select:{id:true},orderBy:[{starts_at:'asc'},{id:'asc'}],take:limit,
      }));
    let sent=0;
    for(const {id} of due){
      const created=await this.prisma.withPlatformTransaction(async tx=>{
        await tx.$queryRaw`SELECT id FROM reservations WHERE id=${id}::uuid FOR UPDATE`;
        const reservation=await tx.reservation.findUnique({where:{id},
          select:{status:true,starts_at:true,user_id:true}});
        if(!reservation||reservation.status!=='CONFIRMED'||
          reservation.starts_at<=new Date()||
          reservation.starts_at>new Date(Date.now()+30*60000))return false;
        const old=await tx.reservationEvent.findFirst({where:{
          reservation_id:id,event_type:'RESERVATION_REMINDER'},select:{id:true}});
        if(old)return false;
        const at=new Date();
        await tx.reservationEvent.create({data:{
          reservation_id:id,event_type:'RESERVATION_REMINDER',
          previous_status:'CONFIRMED',new_status:'CONFIRMED',
          event_data:{startsAt:reservation.starts_at.toISOString()},
          occurred_at:at,
        }});
        await tx.outboxEvent.create({data:{
          aggregate_type:'RESERVATION',aggregate_id:id,
          event_type:'RESERVATION_REMINDER_DUE',
          payload:{reservationId:id,userId:reservation.user_id},occurred_at:at,
        }});
        return true;
      });
      if(created)sent++;
    }
    return sent;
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
  async history(userId:string,id:string){
    return this.prisma.withRlsContext({userId},async tx=>{
      const booking=await tx.reservation.findFirst({where:{id,user_id:userId},
        select:{id:true}});
      if(!booking)throw new ApiException('RESERVATION_NOT_FOUND',
        'Reservation not found',404);
      const events=await tx.reservationEvent.findMany({where:{reservation_id:id},
        select:{id:true,event_type:true,previous_status:true,new_status:true,
          occurred_at:true},orderBy:[{occurred_at:'asc'},{id:'asc'}],take:200});
      return {reservationId:id,events:events.map(e=>({
        id:e.id,type:e.event_type,previousStatus:e.previous_status,
        newStatus:e.new_status,at:e.occurred_at,
      }))};
    });
  }
  async get(userId: string, id: string) {
    const row = await this.prisma.withRlsContext({ userId }, (tx) => tx.reservation.findFirst({
      where: { id, user_id: userId }, select }));
    if (!row) throw new ApiException('RESERVATION_NOT_FOUND', 'Reservation not found', 404);
    return response(row);
  }
  /** Idempotent lifecycle sweep. Hardware outcomes are never inferred from
   * an UNKNOWN transport command; overdue unconfirmed slots simply expire.
   */
  async reconcile(limit=50):Promise<number>{
    // Filter already closed and ambiguous bookings before LIMIT. Otherwise a
    // fixed prefix of old commands starves the next eligible reservation.
    const neverSent=await this.prisma.withPlatformTransaction(tx=>
      tx.$queryRaw<Array<{id:string;charging_device_id:string;command_payload:Prisma.JsonValue}>>`
        SELECT c.id,c.charging_device_id,c.command_payload
        FROM charger_commands c JOIN reservations b ON b.id::text=c.command_payload->>'reservationId'
        WHERE c.command_type='RESERVE' AND c.sent_at IS NULL
          AND c.acknowledged_at IS NULL AND c.completed_at IS NULL
          AND ((c.status='REJECTED' AND c.error_code='COMMAND_PRECONDITION_CHANGED')
            OR (c.status='UNKNOWN' AND c.error_code='EXPIRED_BEFORE_SEND'))
          AND b.status='PENDING' AND b.charging_device_id=c.charging_device_id
          AND NOT EXISTS (SELECT 1 FROM charger_commands other
            WHERE other.charging_device_id=c.charging_device_id AND other.command_type='RESERVE'
              AND other.id<>c.id AND other.command_payload->>'reservationId'=b.id::text)
          AND NOT EXISTS (SELECT 1 FROM charging_sessions s WHERE s.reservation_id=b.id)
          AND NOT EXISTS (SELECT 1 FROM reservation_events e WHERE e.reservation_id=b.id
            AND e.event_type IN ('CHARGER_ACCEPTED','CHARGER_RESERVATION_REMOVED',
              'CHARGER_RESERVATION_EXPIRED','CHARGER_REPLY_UNRESOLVED'))
          AND NOT EXISTS (SELECT 1 FROM charger_events e
            WHERE e.charging_device_id=c.charging_device_id AND e.action='ReservationStatusUpdate'
              AND e.payload->>'reservationId'=b.policy_snapshot->>'ocppReservationId')
        ORDER BY c.requested_at,c.id LIMIT ${limit}`);
    let released=0;
    for(const command of neverSent){
      const reservationId=(command.command_payload as {reservationId?:unknown}).reservationId;
      if(typeof reservationId!=='string'||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(reservationId))continue;
      const changed=await this.prisma.withPlatformTransaction(async tx=>{
        await lockDeviceLifecycle(tx,command.charging_device_id);
        await tx.$queryRaw`SELECT id FROM reservations WHERE id=${reservationId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM charger_commands WHERE id=${command.id}::uuid FOR UPDATE`;
        const booking=await tx.reservation.findUnique({where:{id:reservationId},select:{
          status:true,charging_device_id:true,policy_snapshot:true}});
        const current=await tx.chargerCommand.findUnique({where:{id:command.id},select:{
          status:true,error_code:true,sent_at:true,acknowledged_at:true,completed_at:true}});
        if(!booking||booking.status!=='PENDING'||
            booking.charging_device_id!==command.charging_device_id||!current||
            current.sent_at||current.acknowledged_at||current.completed_at||
            !(current.status==='REJECTED'&&current.error_code==='COMMAND_PRECONDITION_CHANGED'||
              current.status==='UNKNOWN'&&current.error_code==='EXPIRED_BEFORE_SEND'))return false;
        const snapshot=booking.policy_snapshot as {chargingTokenId?:string;ocppReservationId?:number};
        if(!Number.isSafeInteger(snapshot.ocppReservationId))return false;
        const other=await tx.chargerCommand.findFirst({where:{charging_device_id:command.charging_device_id,
            command_type:'RESERVE',id:{not:command.id},command_payload:{path:['reservationId'],equals:reservationId}},
            select:{id:true}});
        const physical=await tx.chargerEvent.findFirst({where:{charging_device_id:command.charging_device_id,
            action:'ReservationStatusUpdate',payload:{path:['reservationId'],equals:snapshot.ocppReservationId}},
            select:{id:true}});
        const session=await tx.chargingSession.findFirst({where:{reservation_id:reservationId},select:{id:true}});
        const unresolved=await tx.reservationEvent.findFirst({where:{reservation_id:reservationId,event_type:{in:[
            'CHARGER_ACCEPTED','CHARGER_RESERVATION_REMOVED','CHARGER_RESERVATION_EXPIRED',
            'CHARGER_REPLY_UNRESOLVED']}},select:{id:true}});
        if(other||physical||session||unresolved)return false;
        const now=new Date();
        await tx.reservation.update({where:{id:reservationId},data:{status:'EXPIRED'}});
        if(snapshot.chargingTokenId)await tx.chargingToken.updateMany({where:{
          id:snapshot.chargingTokenId,status:'ACTIVE'},data:{status:'REVOKED'}});
        await tx.reservationEvent.create({data:{reservation_id:reservationId,
          event_type:'EXPIRED',previous_status:'PENDING',new_status:'EXPIRED',
          event_data:{reason:'RESERVE_COMMAND_PROVEN_NOT_SENT',commandId:command.id},occurred_at:now}});
        await tx.outboxEvent.create({data:{aggregate_type:'RESERVATION',aggregate_id:reservationId,
          event_type:'RESERVATION_EXPIRED',payload:{reservationId,commandId:command.id},occurred_at:now}});
        await tx.$executeRaw`
          INSERT INTO outbox_events(id,aggregate_type,aggregate_id,event_type,payload,occurred_at)
          SELECT gen_random_uuid(),a.aggregate_type,a.aggregate_id,'CHARGING_RECONCILIATION_RESOLVED',
            jsonb_build_object('alertId',a.id,'reservationId',${reservationId}::uuid,
              'reason','RESERVE_COMMAND_PROVEN_NOT_SENT'),clock_timestamp()
          FROM outbox_events a WHERE a.aggregate_type='CHARGER_COMMAND'
            AND a.aggregate_id=${command.id}::uuid
            AND a.event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'
            AND NOT EXISTS (SELECT 1 FROM outbox_events r
              WHERE r.aggregate_type=a.aggregate_type AND r.aggregate_id=a.aggregate_id
                AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
                AND r.payload->>'alertId'=a.id::text)`;
        return true;
      });
      if(changed)released++;
    }
    // An uncertain ReserveNow is closed only when the authenticated charger
    // subsequently reports that the exact reservation ID was removed/expired.
    // The report cannot decide fee treatment; leave any issued invoice alone.
    const removed=await this.prisma.withPlatformTransaction(tx=>tx.$queryRaw<Array<{
      id:string;charging_device_id:string;command_id:string}>>`
      SELECT b.id,b.charging_device_id,c.id AS command_id FROM reservations b
      JOIN charger_commands c ON c.charging_device_id=b.charging_device_id
        AND c.command_type='RESERVE' AND c.command_payload->>'reservationId'=b.id::text
        AND c.status IN ('ACKNOWLEDGED','UNKNOWN')
        AND (c.sent_at IS NOT NULL OR c.acknowledged_at IS NOT NULL)
      WHERE b.status='PENDING'
        AND EXISTS (SELECT 1 FROM outbox_events a WHERE a.aggregate_type='RESERVATION'
          AND a.aggregate_id=b.id AND a.event_type='RESERVATION_RECONCILIATION_REQUIRED'
          AND NOT EXISTS (SELECT 1 FROM outbox_events r WHERE r.aggregate_type=a.aggregate_type
            AND r.aggregate_id=a.aggregate_id AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
            AND r.payload->>'alertId'=a.id::text))
        AND EXISTS (SELECT 1 FROM charger_events e WHERE e.charging_device_id=b.charging_device_id
          AND e.action='ReservationStatusUpdate' AND e.direction='IN'
          AND e.processing_status='PROCESSED'
          AND e.payload->>'reservationId'=b.policy_snapshot->>'ocppReservationId'
          AND e.payload->>'reservationUpdateStatus' IN ('Removed','Expired')
          AND e.payload->>'result'='MATCHED')
      ORDER BY c.requested_at,c.id LIMIT ${limit}`);
    let removedCount=0;
    for(const item of removed){
      const closed=await this.prisma.withPlatformTransaction(async tx=>{
        await lockDeviceLifecycle(tx,item.charging_device_id);
        await tx.$queryRaw`SELECT id FROM reservations WHERE id=${item.id}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM charger_commands WHERE id=${item.command_id}::uuid FOR UPDATE`;
        const booking=await tx.reservation.findUnique({where:{id:item.id},select:{
          status:true,charging_device_id:true,policy_snapshot:true}});
        const command=await tx.chargerCommand.findUnique({where:{id:item.command_id},
          select:{sent_at:true,acknowledged_at:true,status:true,
            command_type:true,charging_device_id:true}});
        if(!booking||booking.status!=='PENDING'||booking.charging_device_id!==item.charging_device_id||
            !command||!['ACKNOWLEDGED','UNKNOWN'].includes(command.status)||
            (!command.sent_at&&!command.acknowledged_at)||command.command_type!=='RESERVE'||
            command.charging_device_id!==item.charging_device_id)return false;
        const snapshot=booking.policy_snapshot as {ocppReservationId?:number;chargingTokenId?:string};
        const report=await tx.chargerEvent.findFirst({where:{
          charging_device_id:item.charging_device_id,action:'ReservationStatusUpdate',
          direction:'IN',processing_status:'PROCESSED',
          AND:[{payload:{path:['reservationId'],equals:snapshot.ocppReservationId}},
            {payload:{path:['result'],equals:'MATCHED'}},
            {OR:[{payload:{path:['reservationUpdateStatus'],equals:'Removed'}},
              {payload:{path:['reservationUpdateStatus'],equals:'Expired'}}]}],
        },select:{id:true}});
        if(!report||await tx.chargingSession.findFirst({where:{reservation_id:item.id},select:{id:true}})||
            await tx.invoice.findFirst({where:{reservation_id:item.id},select:{id:true}}))return false;
        const alert=await tx.outboxEvent.findFirst({where:{aggregate_type:'RESERVATION',
          aggregate_id:item.id,event_type:'RESERVATION_RECONCILIATION_REQUIRED'},
          select:{id:true}});
        if(!alert)return false;
        const now=new Date();
        await tx.reservation.update({where:{id:item.id},data:{status:'EXPIRED'}});
        if(snapshot.chargingTokenId)await tx.chargingToken.updateMany({where:{
          id:snapshot.chargingTokenId,status:'ACTIVE'},data:{status:'REVOKED'}});
        await tx.reservationEvent.create({data:{reservation_id:item.id,event_type:'EXPIRED',
          previous_status:'PENDING',new_status:'EXPIRED',occurred_at:now,
          event_data:{reason:'CHARGER_CONFIRMED_RESERVATION_REMOVAL',commandId:item.command_id,
            chargerEventId:report.id}}});
        await tx.outboxEvent.create({data:{aggregate_type:'RESERVATION',aggregate_id:item.id,
          event_type:'RESERVATION_EXPIRED',payload:{reservationId:item.id},occurred_at:now}});
        await tx.$executeRaw`
          INSERT INTO outbox_events(id,aggregate_type,aggregate_id,event_type,payload,occurred_at)
          SELECT gen_random_uuid(),a.aggregate_type,a.aggregate_id,'CHARGING_RECONCILIATION_RESOLVED',
            jsonb_build_object('alertId',a.id,'reservationId',${item.id}::uuid,
              'reason','CHARGER_CONFIRMED_RESERVATION_REMOVAL'),clock_timestamp()
          FROM outbox_events a WHERE a.aggregate_type='RESERVATION' AND a.aggregate_id=${item.id}::uuid
            AND a.event_type='RESERVATION_RECONCILIATION_REQUIRED'
            AND NOT EXISTS (SELECT 1 FROM outbox_events r WHERE r.aggregate_type=a.aggregate_type
              AND r.aggregate_id=a.aggregate_id AND r.event_type='CHARGING_RECONCILIATION_RESOLVED'
              AND r.payload->>'alertId'=a.id::text)`;
        return true;
      });
      if(closed)removedCount++;
    }
    const now=new Date();
    const due=await this.prisma.withPlatformTransaction(tx=>
      tx.reservation.findMany({where:{
        status:{in:['PENDING','CONFIRMED']},
        reservation_events:{none:{event_type:{in:[
          'CHARGER_RESERVATION_REMOVED','CHARGER_RESERVATION_EXPIRED',
          'CHARGER_REPLY_UNRESOLVED']}}},
        OR:[{ends_at:{lt:now}},{starts_at:{lt:new Date(now.getTime()-60000)}}],
        charging_sessions:{none:{status:{in:['PENDING','START_REQUESTED',
          'CHARGING','STOP_REQUESTED','COMPLETED']}}},
      },select:{id:true},orderBy:[{starts_at:'asc'},{id:'asc'}],take:limit}));
    let completed=0;
    for(const {id} of due){
      const changed=await this.prisma.withPlatformTransaction(async tx=>{
        await tx.$queryRaw`SELECT id FROM reservations WHERE id=${id}::uuid FOR UPDATE`;
        const row=await tx.reservation.findUnique({where:{id},select:{
          id:true,status:true,starts_at:true,ends_at:true,
          policy_snapshot:true,organization_id:true,charging_device_id:true}});
        if(!row||!['PENDING','CONFIRMED'].includes(row.status))return false;
        if(await tx.reservationEvent.findFirst({where:{reservation_id:id,
          event_type:{in:['CHARGER_RESERVATION_REMOVED','CHARGER_RESERVATION_EXPIRED',
            'CHARGER_REPLY_UNRESOLVED']}},
        select:{id:true}}))return false;
        const p=row.policy_snapshot as {gracePeriodMinutes?:number;
          noShowBehavior?:string;noShowFee?:string;ocppReservationId?:number};
        const expired=row.ends_at<=now;
        const noShow=row.status==='CONFIRMED' &&
          row.starts_at.getTime()+(p.gracePeriodMinutes??0)*60000<now.getTime();
        if(!expired&&!noShow)return false;
        const active=await tx.chargingSession.findFirst({where:{
          reservation_id:id,status:{in:['PENDING','START_REQUESTED','CHARGING',
            'STOP_REQUESTED','COMPLETED']}},select:{id:true}});
        if(active)return false;
        const status=row.status==='PENDING'?'EXPIRED':'NO_SHOW';
        await tx.reservation.update({where:{id},data:{status}});
        const tokenId=(p as {chargingTokenId?:string}).chargingTokenId;
        if(tokenId)await tx.chargingToken.updateMany({
          where:{id:tokenId,status:'ACTIVE'},data:{status:'REVOKED'},
        });
        await tx.reservationEvent.create({data:{
          reservation_id:id,event_type:status,previous_status:row.status,
          new_status:status,occurred_at:now,
          event_data:{reason:status==='NO_SHOW'?'NO_CHARGING_DURING_GRACE':'BOOKING_WINDOW_PASSED'},
        }});
        const invoice=await tx.invoice.findFirst({where:{
          reservation_id:id,status:{in:['ISSUED','PARTIALLY_PAID']}},
          select:{id:true,grand_total:true,currency:true}});
        if(invoice&&status==='NO_SHOW'&&p.noShowBehavior!=='RETAIN_FEE'){
          const keep=p.noShowBehavior==='CREDIT'?new Prisma.Decimal(0):
            Prisma.Decimal.min(invoice.grand_total,new Prisma.Decimal(p.noShowFee??'0'));
          const credit=invoice.grand_total.minus(keep);
          if(credit.gt(0)&&!(await tx.creditNote.findFirst({
            where:{invoice_id:invoice.id},select:{id:true}}))){
            await tx.creditNote.create({data:{
              invoice_id:invoice.id,credit_note_number:'RES-NOSHOW-'+id,
              amount:credit,currency:invoice.currency,
              reason:'Reservation no-show policy adjustment',issued_at:now,
            }});
          }
        }
        if(status==='NO_SHOW'&&p.ocppReservationId&&
          !(await tx.chargerCommand.findFirst({where:{
            charging_device_id:row.charging_device_id,idempotency_key:'CANCEL_RES:'+id},
            select:{id:true}}))){
          const device=await tx.chargingDevice.findUnique({
            where:{id:row.charging_device_id},select:{protocol_version:true}});
          if(device){
            const command=await tx.chargerCommand.create({data:{
              organization_id:row.organization_id,
              charging_device_id:row.charging_device_id,
              command_type:'CANCEL_RESERVATION',protocol_version:device.protocol_version,
              command_payload:{action:'CancelReservation',reservationId:id,
                ocppReservationId:p.ocppReservationId,connectorNumber:0,
                evseNumericId:null,expiresAt:row.ends_at.toISOString()},
              status:'PENDING',idempotency_key:'CANCEL_RES:'+id,
              requested_at:now,expires_at:new Date(now.getTime()+30000),
            }});
            await tx.outboxEvent.create({data:{
              aggregate_type:'CHARGER_COMMAND',aggregate_id:command.id,
              event_type:'CHARGER_COMMAND_QUEUED',
              payload:{commandId:command.id,reservationId:id},occurred_at:now,
            }});
          }
        }
        await tx.outboxEvent.create({data:{aggregate_type:'RESERVATION',
          aggregate_id:id,event_type:'RESERVATION_'+status,
          payload:{reservationId:id},occurred_at:now}});
        return true;
      });
      if(changed)completed++;
    }
    return released+removedCount+completed;
  }

  async cancel(userId:string,id:string){
    return this.prisma.withPlatformTransaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM reservations WHERE id=${id}::uuid FOR UPDATE`;
      const booking=await tx.reservation.findUnique({where:{id},select:{
        id:true,user_id:true,organization_id:true,charging_device_id:true,
        status:true,policy_snapshot:true,ends_at:true}});
      if(!booking||booking.user_id!==userId)
        throw new ApiException('RESERVATION_NOT_FOUND','Reservation not found',404);
      if(booking.status==='CANCELLED')return {reservationId:id,status:'CANCELLED'};
      if(['ACTIVE','COMPLETED','EXPIRED','NO_SHOW'].includes(booking.status))
        throw new ApiException('RESERVATION_NOT_CANCELLABLE','Booking no longer cancellable',409);
      if(await tx.chargingSession.findFirst({where:{reservation_id:id,
        status:{in:['PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED']}},
        select:{id:true}}))
        throw new ApiException('RESERVATION_START_UNRESOLVED',
          'Charging request or physical transaction must resolve before cancellation',409);
      const cancellations=await tx.chargerCommand.findMany({where:{
        charging_device_id:booking.charging_device_id,
        idempotency_key:{startsWith:'CANCEL_RES:'+id},
      },select:{id:true,status:true},orderBy:[{requested_at:'desc'},{id:'desc'}]});
      const latest=cancellations[0];
      if(latest && latest.status!=='REJECTED')
        return {reservationId:id,status:'CANCEL_REQUESTED',commandId:latest.id};
      if(booking.status==='PENDING'){
        const reserve=await tx.chargerCommand.findFirst({where:{
          charging_device_id:booking.charging_device_id,
          idempotency_key:'RESERVE:'+id},select:{id:true,status:true}});
        if(reserve?.status!=='PENDING')
          throw new ApiException('RESERVATION_OUTCOME_UNKNOWN',
            'Charger booking result must be reconciled before cancellation',409);
        await tx.chargerCommand.update({where:{id:reserve.id},data:{
          status:'REJECTED',error_code:'CANCELLED_BEFORE_SEND'}});
        await tx.reservation.update({where:{id},data:{status:'CANCELLED',
          cancelled_at:new Date(),cancellation_reason:'CUSTOMER'}});
        const data=booking.policy_snapshot as {chargingTokenId?:string};
        if(data.chargingTokenId)await tx.chargingToken.update({
          where:{id:data.chargingTokenId},data:{status:'REVOKED'}});
        await tx.reservationEvent.create({data:{reservation_id:id,
          event_type:'CANCELLED_BEFORE_SEND',previous_status:'PENDING',
          new_status:'CANCELLED',occurred_at:new Date()}});
        await tx.outboxEvent.create({data:{aggregate_type:'RESERVATION',
          aggregate_id:id,event_type:'RESERVATION_CANCELLED',
          payload:{reservationId:id},occurred_at:new Date()}});
        return {reservationId:id,status:'CANCELLED'};
      }
      if(booking.status!=='CONFIRMED')throw new ApiException(
        'RESERVATION_NOT_CANCELLABLE','Booking not confirmed',409);
      const snapshot=booking.policy_snapshot as {ocppReservationId?:number};
      if(!snapshot.ocppReservationId)throw new ApiException(
        'RESERVATION_COMMAND_MISSING','OCPP booking identifier missing',409);
      const charger=await tx.chargingDevice.findUnique({
        where:{id:booking.charging_device_id},select:{protocol_version:true}});
      if(!charger)throw new ApiException('CHARGER_UNAVAILABLE','Charger missing',503);
      const requestedAt=new Date();
      const command=await tx.chargerCommand.create({data:{
        organization_id:booking.organization_id,
        charging_device_id:booking.charging_device_id,
        command_type:'CANCEL_RESERVATION',protocol_version:charger.protocol_version,
        command_payload:{action:'CancelReservation',reservationId:id,
          ocppReservationId:snapshot.ocppReservationId,
          connectorNumber:0,evseNumericId:null,expiresAt:booking.ends_at.toISOString()},
        status:'PENDING',
        idempotency_key:'CANCEL_RES:'+id+(cancellations.length?
          ':retry'+cancellations.length:''),
        requested_by_user_id:userId,requested_at:requestedAt,
        expires_at:booking.ends_at,
      }});
      await tx.reservationEvent.create({data:{reservation_id:id,
        event_type:'CANCELLATION_REQUESTED',previous_status:'CONFIRMED',
        new_status:'CONFIRMED',event_data:{commandId:command.id},
        occurred_at:requestedAt}});
      await tx.outboxEvent.create({data:{aggregate_type:'CHARGER_COMMAND',
        aggregate_id:command.id,event_type:'CHARGER_COMMAND_QUEUED',
        payload:{commandId:command.id,reservationId:id},occurred_at:new Date()}});
      return {reservationId:id,status:'CANCEL_REQUESTED',commandId:command.id};
    });
  }
}
