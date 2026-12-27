import { createHash, randomBytes } from 'node:crypto';
import { ORGANIZATION_PERMISSIONS,
  type OrganizationRoleKey } from '../../database/organization-permissions.js';
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { ApiException } from '../../common/api-exception.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AdminConfigAccess } from './admin-config-access.js';
import { StationClosureService } from './station-closure.service.js';
import { ChargerHardwareService } from './charger-hardware.service.js';
import { chargerWssUrl } from '../../config/ocpp-endpoint.js';
import { generateChargerPassword, hashChargerPassword, isChargerPasswordHash,
  MAX_ACTIVE_CHARGER_CREDENTIALS } from '../ocpp/charger-password.js';
import { lockDeviceLifecycle } from '../ocpp/device-lifecycle-lock.js';
import { billingSettingsResponse, organizationBillingSettings } from '../charging/billing-settings.js';
import type { AdminOrganizationCreateDto,AdminOrganizationSettingsDto,
  AdminOrganizationVerificationDto,
  AdminStationCreateDto,AdminStationUpdateDto,AdminStationHourDto,
  AdminStationClosureDto,AdminStationClosureUpdateDto,AdminChargerCreateDto,AdminChargerMetadataDto,AdminChargerCredentialDto,AdminHardwareCapabilityDto,
  AdminEvseCreateDto,AdminConnectorCreateDto,AdminConnectorUpdateDto,AdminQrIssueDto,
  AdminTariffCreateDto,AdminTariffAssignmentDto,AdminTariffUpdateDto,
  AdminTariffAssignmentUpdateDto,AdminBillingSettingsDto,
  AdminPlatformSettingsDto,AdminPlatformSettingsCreateDto } from './admin-config.dto.js';
import type { AdminClosureListQueryDto } from './admin.dto.js';

function platformSettingAuditValues(setting:Prisma.PlatformSettingGetPayload<object>){
  return {chargingRatePerKwh:setting.charging_rate_per_kwh?.toString()??null,
    maxUnpaidChargingSessions:setting.max_unpaid_charging_sessions,
    deferredBillingEnabled:setting.deferred_billing_enabled,
    reservationEnabled:setting.reservation_enabled,
    reservationRequired:setting.reservation_required,
    slotMinutes:setting.slot_minutes,maxDurationMinutes:setting.max_duration_minutes,
    maxAdvanceDays:setting.max_advance_days,
    gracePeriodMinutes:setting.grace_period_minutes,
    cancellationCutoffMinutes:setting.cancellation_cutoff_minutes,
    noShowBehavior:setting.no_show_behavior,
    noShowFee:setting.no_show_fee?.toString()??null,
    reservationFee:setting.reservation_fee?.toString()??null,
    cancellationFee:setting.cancellation_fee?.toString()??null,
    taxRate:setting.tax_rate?.toString()??null,
    taxInclusive:setting.tax_inclusive};
}

function dateWindow(from?:string|null,to?:string|null) {
  const start=from?new Date(from):null,end=to?new Date(to):null;
  if((start && !Number.isFinite(start.getTime())) ||
    (end && !Number.isFinite(end.getTime())) || (start && end && end<=start))
    throw new ApiException('INVALID_TARIFF_WINDOW','Tariff validity window is invalid',400);
  return {start,end};
}

@Injectable()
export class AdminConfigurationService extends AdminConfigAccess {
  constructor(prisma:PrismaService,
    private readonly closureService:StationClosureService,
    private readonly hardwareService:ChargerHardwareService){super(prisma);}
  async createOrganization(actor:string,b:AdminOrganizationCreateDto){
    try{new Intl.DateTimeFormat('en',{timeZone:b.timezone});}
    catch{throw new ApiException('INVALID_TIMEZONE','Invalid IANA timezone',400);}
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const org=await tx.organization.create({data:{
        name:b.name,slug:b.slug,country_code:b.countryCode,
        default_currency:b.currency,default_timezone:b.timezone,status:'PENDING',
      }});
      await tx.organizationSetting.create({data:{organization_id:org.id,
        public_station_listing:false,reservation_enabled:true,
        reservation_enabled_override:true,wallet_enabled:false}});
      await this.audit(tx,actor,org.id,'ADMIN_ORGANIZATION_CREATED','ORGANIZATION',
        org.id,{slug:org.slug,status:org.status});
      return {id:org.id,slug:org.slug,status:org.status};
    });
  }
  async assignFirstOwner(actor:string,id:string,userId:string){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const locked=await tx.$queryRaw<Array<{id:string}>>`
        SELECT id FROM organizations WHERE id=${id}::uuid FOR UPDATE`;
      if(!locked.length)throw new ApiException('ORGANIZATION_NOT_FOUND','Organization missing',404);
      await tx.$queryRaw`SELECT id FROM users WHERE id=${userId}::uuid FOR SHARE`;
      const user=await tx.user.findUnique({where:{id:userId},select:{id:true,status:true,
        email_verified_at:true,phone_verified_at:true}});
      if(!user || user.status!=='ACTIVE' ||
          (!user.email_verified_at && !user.phone_verified_at))
        throw new ApiException('VERIFIED_USER_REQUIRED','Verified active user required',409);
      const existingOwner=await tx.organizationMember.findFirst({where:{organization_id:id,
        status:'ACTIVE',role:{key:'OWNER',scope:'ORGANIZATION',is_system:true}}});
      if(existingOwner)throw new ApiException('ORGANIZATION_OWNER_EXISTS',
        'First owner already assigned',409);
      const keys=[...new Set(Object.values(ORGANIZATION_PERMISSIONS).flat())];
      const permissions=await tx.permission.findMany({where:{key:{in:keys}},
        select:{id:true,key:true}});
      if(permissions.length!==keys.length)throw new ApiException('ORGANIZATION_PERMISSIONS_MISSING',
        'Organization permissions are not configured',503);
      const roles=new Map<OrganizationRoleKey,string>();
      for(const key of ['OWNER','MANAGER','OPERATOR'] as const){
        const found=await tx.role.findMany({where:{organization_id:id,key,scope:'ORGANIZATION'},
          include:{role_permissions:{select:{permission:{select:{key:true}}}}}});
        if(found.length>1 || found[0] && !found[0].is_system)
          throw new ApiException('ORGANIZATION_ROLE_CONFLICT',
            'Reserved organization role conflicts with existing roles',409);
        const grants=ORGANIZATION_PERMISSIONS[key] as readonly string[];
        if(found[0]?.role_permissions.some(rp=>!grants.includes(rp.permission.key)))
          throw new ApiException('ORGANIZATION_ROLE_CONFLICT',
            'Reserved organization role has unexpected permissions',409);
        const role=found[0]??await tx.role.create({data:{organization_id:id,key,name:key,
          scope:'ORGANIZATION',is_system:true}});
        roles.set(key,role.id);
        await tx.rolePermission.createMany({data:permissions.filter(p=>
          grants.includes(p.key)).map(p=>({role_id:role.id,
          permission_id:p.id})),skipDuplicates:true});
      }
      const current=await tx.organizationMember.findUnique({where:{
        organization_id_user_id:{organization_id:id,user_id:userId}}});
      if(current && current.status==='ACTIVE')
        throw new ApiException('ORGANIZATION_MEMBER_EXISTS','Active membership exists',409);
      const data={role_id:roles.get('OWNER')!,status:'ACTIVE',access_scope:'ALL_STATIONS',
        invited_by_user_id:actor,joined_at:new Date()};
      const member=current?await tx.organizationMember.update({where:{id:current.id},data}):
        await tx.organizationMember.create({data:{organization_id:id,user_id:userId,...data}});
      await this.audit(tx,actor,id,'ADMIN_ORGANIZATION_FIRST_OWNER_ASSIGNED',
        'ORGANIZATION_MEMBER',member.id,{userId,role:'OWNER'});
      return {organizationId:id,userId,memberId:member.id,role:'OWNER'};
    });
  }

  async verifyOrganization(actor:string,id:string,b:AdminOrganizationVerificationDto){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const org=await tx.organization.findUnique({where:{id},
        select:{status:true,country_code:true,legal_name:true,
          registration_number:true,tax_number:true}});
      if(!org)throw new ApiException('ORGANIZATION_NOT_FOUND','Organization missing',404);
      if(!['PENDING','ACTIVE','SUSPENDED'].includes(org.status))
        throw new ApiException('ORGANIZATION_STATUS_CONFLICT',
          'Organization cannot be verified in its current state',409);
      const changed=await tx.organization.update({where:{id},data:{
        legal_name:b.legalName,
        ...(b.registrationNumber!==undefined?{registration_number:b.registrationNumber}:{}),
        ...(b.taxNumber?{tax_number:b.taxNumber}:{}),
      }});
      await this.audit(tx,actor,id,'ADMIN_ORGANIZATION_IDENTITY_VERIFIED',
        'ORGANIZATION',id,{verified:true,country:changed.country_code,
          registrationNumberSet:changed.registration_number!==null,
          taxNumberSet:changed.tax_number!==null},
        {legalName:org.legal_name,registrationNumberSet:org.registration_number!==null,
          taxNumberSet:org.tax_number!==null});
      return {id,verified:true,status:changed.status};
    });
  }

  async settings(actor:string,id:string,b:AdminOrganizationSettingsDto){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const org=await tx.organization.findUnique({where:{id},
        select:{id:true,status:true}});
      if(!org)throw new ApiException('ORGANIZATION_NOT_FOUND','Organization not found',404);
      const previous=await tx.organizationSetting.findUnique({where:{organization_id:id},
        select:{public_station_listing:true,reservation_enabled:true,wallet_enabled:true}});
      const value=await tx.organizationSetting.upsert({
        where:{organization_id:id},
        create:{organization_id:id,public_station_listing:b.publicStationListing,
          reservation_enabled:b.reservationEnabled,
          reservation_enabled_override:b.reservationEnabled,wallet_enabled:b.walletEnabled},
        update:{public_station_listing:b.publicStationListing,
          reservation_enabled:b.reservationEnabled,
          reservation_enabled_override:b.reservationEnabled,wallet_enabled:b.walletEnabled},
      });
      await this.audit(tx,actor,id,'ADMIN_ORG_SETTINGS_UPDATED','ORGANIZATION',id,{
        publicStationListing:value.public_station_listing,
        reservationEnabled:value.reservation_enabled,walletEnabled:value.wallet_enabled,
      },previous?{publicStationListing:previous.public_station_listing,
        reservationEnabled:previous.reservation_enabled,
        walletEnabled:previous.wallet_enabled}:{});
      return {organizationId:id,publicStationListing:value.public_station_listing,
        reservationEnabled:value.reservation_enabled,walletEnabled:value.wallet_enabled};
    });
  }
  async createStation(actor:string,b:AdminStationCreateDto,scope?:string){
    try{new Intl.DateTimeFormat('en',{timeZone:b.timezone});}
    catch{throw new ApiException('INVALID_TIMEZONE','Invalid IANA timezone',400);}
    this.assertScope(scope,b.organizationId);
    return this.runConfig(actor,scope,'org.stations.manage',async tx=>{
      const org=await tx.organization.findUnique({where:{id:b.organizationId},
        select:{id:true,country_code:true}});
      if(!org)throw new ApiException('ORGANIZATION_NOT_FOUND','Organization missing',404);
      if(org.country_code!==b.countryCode)
        throw new ApiException('STATION_COUNTRY_MISMATCH','Station country differs from organization',409);
      if(scope && await tx.station.findFirst({where:{organization_id:scope,slug:b.slug},
        select:{id:true}}))
        throw new ApiException('STATION_SLUG_EXISTS','Station slug already exists',409);
      const station=await tx.station.create({data:{
        organization_id:b.organizationId,name:b.name,slug:b.slug,
        address_line_1:b.addressLine1,city:b.city,country_code:b.countryCode,
        latitude:b.latitude,longitude:b.longitude,timezone:b.timezone,
        is_public:b.isPublic,opening_type:b.openingType,status:'DRAFT',
      }});
      await this.audit(tx,actor,b.organizationId,this.action(scope,'ADMIN_STATION_CREATED'),
        'STATION',station.id,{name:station.name,slug:station.slug,
          addressLine1:station.address_line_1,city:station.city,
          latitude:station.latitude,longitude:station.longitude,
          isPublic:station.is_public,openingType:station.opening_type,
          status:station.status});
      return {id:station.id,organizationId:station.organization_id,status:station.status};
    });
  }
  async updateStation(actor:string,id:string,b:AdminStationUpdateDto,scope?:string){
    return this.runConfig(actor,scope,'org.stations.manage',async tx=>{
      const station=await tx.station.findUnique({where:{id},
        select:{organization_id:true,status:true,name:true,address_line_1:true,
          city:true,latitude:true,longitude:true,is_public:true,opening_type:true}});
      if(!station)throw new ApiException('STATION_NOT_FOUND','Station missing',404);
      this.assertScope(scope,station.organization_id);
      const updated=await tx.station.update({where:{id},data:{
        ...(b.name!==undefined?{name:b.name}:{}),
        ...(b.addressLine1!==undefined?{address_line_1:b.addressLine1}:{}),
        ...(b.city!==undefined?{city:b.city}:{}),
        ...(b.latitude!==undefined?{latitude:b.latitude}:{}),
        ...(b.longitude!==undefined?{longitude:b.longitude}:{}),
        ...(b.isPublic!==undefined?{is_public:b.isPublic}:{}),
        ...(b.openingType!==undefined?{opening_type:b.openingType}:{}),
      }});
      await this.audit(tx,actor,station.organization_id,this.action(scope,'ADMIN_STATION_UPDATED'),
        'STATION',id,{name:updated.name,addressLine1:updated.address_line_1,
          city:updated.city,latitude:updated.latitude,
          longitude:updated.longitude,
          isPublic:updated.is_public,openingType:updated.opening_type},
        {name:station.name,addressLine1:station.address_line_1,city:station.city,
          latitude:station.latitude,longitude:station.longitude,
          isPublic:station.is_public,openingType:station.opening_type});
      return {id,name:updated.name,isPublic:updated.is_public,
        status:updated.status};
    });
  }
  async setStationHour(actor:string,id:string,b:AdminStationHourDto,scope?:string){
    if(!b.isClosed&&b.opensAt>=b.closesAt)throw new ApiException(
      'INVALID_STATION_HOURS','Time window must be increasing',400);
    return this.runConfig(actor,scope,'org.stations.manage',async tx=>{
      const station=await tx.station.findUnique({where:{id},select:{organization_id:true}});
      if(!station)throw new ApiException('STATION_NOT_FOUND','Station missing',404);
      this.assertScope(scope,station.organization_id);
      const current=await tx.stationOperatingHour.findMany({where:{
        station_id:id,day_of_week:b.dayOfWeek,valid_from:null,valid_until:null},
        select:{id:true,is_closed:true,opens_at:true,closes_at:true},take:2});
      if(current.length>1)throw new ApiException('STATION_HOURS_AMBIGUOUS',
        'Resolve duplicate default hours manually before changing schedule',409);
      const data={is_closed:b.isClosed,
        opens_at:b.isClosed?null:new Date('1970-01-01T'+b.opensAt+':00Z'),
        closes_at:b.isClosed?null:new Date('1970-01-01T'+b.closesAt+':00Z')};
      const hour=current[0]?await tx.stationOperatingHour.update({
        where:{id:current[0].id},data}):
        await tx.stationOperatingHour.create({data:{
          station_id:id,day_of_week:b.dayOfWeek,...data,
        }});
      await this.audit(tx,actor,station.organization_id,this.action(scope,'ADMIN_STATION_HOURS'),
        'STATION',id,{dayOfWeek:hour.day_of_week,isClosed:hour.is_closed,
          opensAt:hour.opens_at?.toISOString().slice(11,19)??null,
          closesAt:hour.closes_at?.toISOString().slice(11,19)??null},
        current[0]?{dayOfWeek:b.dayOfWeek,isClosed:current[0].is_closed,
          opensAt:current[0].opens_at?.toISOString().slice(11,19)??null,
          closesAt:current[0].closes_at?.toISOString().slice(11,19)??null}:{});
      return {id:hour.id,stationId:id,dayOfWeek:hour.day_of_week};
    });
  }
  addClosure(actor:string,id:string,b:AdminStationClosureDto,scope?:string){
    return this.closureService.addClosure(actor,id,b,scope);
  }
  updateClosure(actor:string,stationId:string,id:string,
    b:AdminStationClosureUpdateDto,scope?:string){
    return this.closureService.updateClosure(actor,stationId,id,b,scope);
  }
  deleteClosure(actor:string,stationId:string,id:string,scope?:string){
    return this.closureService.deleteClosure(actor,stationId,id,scope);
  }
  closures(actor:string,id:string,q:AdminClosureListQueryDto,scope?:string){
    return this.closureService.closures(actor,id,q,scope);
  }
  async provisionCharger(actor:string,b:AdminChargerCreateDto){
    const generated=!b.password;
    const password=b.password??generateChargerPassword();
    const hash=await hashChargerPassword(password);
    try{return await this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const station=await tx.station.findUnique({where:{id:b.stationId},
        select:{id:true,organization_id:true}});
      if(!station)throw new ApiException('STATION_NOT_FOUND','Station missing',404);
      if(await tx.chargingDevice.findUnique({where:{charge_point_identity:b.identity},select:{id:true}}))
        throw new ApiException('CHARGER_IDENTITY_CONFLICT','Charge Point Identity already registered',409);
      const charger=await tx.chargingDevice.create({data:{
        organization_id:station.organization_id,station_id:b.stationId,
        charge_point_identity:b.identity,protocol_version:b.protocolVersion,
        connection_status:'DISCONNECTED',security_profile:2,
        manufacturer:b.manufacturer,model:b.model,
      }});
      await tx.chargerCredential.create({data:{
        charging_device_id:charger.id,credential_type:'BASIC_AUTH',
        secret_reference:hash,valid_from:new Date(),
      }});
      await this.audit(tx,actor,station.organization_id,'ADMIN_CHARGER_PROVISIONED',
        'CHARGING_DEVICE',charger.id,{identity:charger.charge_point_identity,
          protocolVersion:charger.protocol_version,credentialConfigured:true});
      return {id:charger.id,stationId:b.stationId,identity:charger.charge_point_identity,
        protocolVersion:charger.protocol_version,status:'DISCONNECTED',
        commissioned:false,...this.connectionConfig(b.identity,b.protocolVersion),
        ...(generated?{password}:{})};
    });}catch(error){
      if(error instanceof Prisma.PrismaClientKnownRequestError&&error.code==='P2002')
        throw new ApiException('CHARGER_IDENTITY_CONFLICT','Charge Point Identity already registered',409);
      throw error;
    }
  }
  async updateChargerMetadata(actor:string,id:string,b:AdminChargerMetadataDto){
    if(b.manufacturer===undefined && b.model===undefined)
      throw new ApiException('CHARGER_METADATA_EMPTY','No editable field supplied',400);
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const current=await tx.chargingDevice.findUnique({where:{id},select:{
        organization_id:true,manufacturer:true,model:true}});
      if(!current)throw new ApiException('CHARGER_NOT_FOUND','Charger missing',404);
      const row=await tx.chargingDevice.update({where:{id},data:{
        ...(b.manufacturer!==undefined?{manufacturer:b.manufacturer}:{}),
        ...(b.model!==undefined?{model:b.model}:{})}});
      await this.audit(tx,actor,current.organization_id,'ADMIN_CHARGER_METADATA_UPDATED',
        'CHARGING_DEVICE',id,{manufacturer:row.manufacturer,model:row.model},
        {manufacturer:current.manufacturer,model:current.model});
      return {id,manufacturer:row.manufacturer,model:row.model};
    });
  }
  private connectionConfig(identity:string,version:'1.6J'|'2.0.1'){
    return {wssUrl:chargerWssUrl(identity),
      websocketSubprotocol:version==='1.6J'?'ocpp1.6':'ocpp2.0.1',
      securityProfile:2,basicAuthUsername:identity};
  }
  private async assertNoPhysicalWork(tx:Prisma.TransactionClient,id:string){
    if(await tx.chargingSession.count({where:{charging_device_id:id,
      status:{in:['PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED']}}}))
      throw new ApiException('CHARGER_ACTIVE_SESSIONS',
        'Finish or reconcile active charging before changing credentials or commissioning state',409);
    if(await tx.reservation.count({where:{charging_device_id:id,
      status:{in:['PENDING','CONFIRMED','ACTIVE']}}}))
      throw new ApiException('CHARGER_ACTIVE_RESERVATIONS',
        'Finish or reconcile hardware-backed reservations before changing credentials',409);
  }
  private activeCredentialCount(tx:Prisma.TransactionClient,id:string,now:Date){
    return tx.chargerCredential.count({where:{charging_device_id:id,
      credential_type:'BASIC_AUTH',revoked_at:null,
      OR:[{valid_from:null},{valid_from:{lte:now}}],
      AND:[{OR:[{valid_until:null},{valid_until:{gt:now}}]}]}});
  }
  async provisionCredential(actor:string,id:string,b:AdminChargerCredentialDto){
    const generated=!b.password;
    const password=b.password??generateChargerPassword();
    const hash=await hashChargerPassword(password);
    const until=b.validUntil?new Date(b.validUntil):null;
    if(until&&(!Number.isFinite(until.getTime())||until<=new Date()))
      throw new ApiException('INVALID_CREDENTIAL_EXPIRY','Expiry must be in the future',400);
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      await lockDeviceLifecycle(tx,id);
      const device=await tx.chargingDevice.findUnique({where:{id},select:{
        organization_id:true,charge_point_identity:true,protocol_version:true}});
      if(!device)throw new ApiException('CHARGER_NOT_FOUND','Charger missing',404);
      const active=await this.activeCredentialCount(tx,id,new Date());
      if(active>=MAX_ACTIVE_CHARGER_CREDENTIALS)
        throw new ApiException('CHARGER_CREDENTIAL_LIMIT',
          'Maximum active charger credentials reached; revoke or rotate one first',409);
      const row=await tx.chargerCredential.create({data:{charging_device_id:id,
        credential_type:'BASIC_AUTH',secret_reference:hash,valid_from:new Date(),valid_until:until}});
      await this.audit(tx,actor,device.organization_id,'ADMIN_CHARGER_CREDENTIAL_CREATED',
        'CHARGING_DEVICE',id,{credentialId:row.id,expiresAt:until?.toISOString()??null});
      return {id:row.id,chargingDeviceId:id,
        ...this.connectionConfig(device.charge_point_identity,device.protocol_version as '1.6J'|'2.0.1'),
        ...(generated?{password}:{})};
    });
  }
  async credentials(actor:string,id:string){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      if(!await tx.chargingDevice.findUnique({where:{id},select:{id:true}}))
        throw new ApiException('CHARGER_NOT_FOUND','Charger missing',404);
      return tx.chargerCredential.findMany({where:{charging_device_id:id},
        select:{id:true,credential_type:true,valid_from:true,valid_until:true,
          rotated_at:true,revoked_at:true,created_at:true},orderBy:{created_at:'desc'},take:100});
    });
  }
  async rotateCredential(actor:string,id:string,credentialId:string,b:AdminChargerCredentialDto){
    const generated=!b.password;
    const password=b.password??generateChargerPassword();
    const hash=await hashChargerPassword(password);
    const until=b.validUntil?new Date(b.validUntil):null;
    if(until&&(!Number.isFinite(until.getTime())||until<=new Date()))
      throw new ApiException('INVALID_CREDENTIAL_EXPIRY','Expiry must be in the future',400);
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      await lockDeviceLifecycle(tx,id);
      const device=await tx.chargingDevice.findUnique({where:{id},select:{
        organization_id:true,charge_point_identity:true,protocol_version:true}});
      if(!device)throw new ApiException('CHARGER_NOT_FOUND','Charger missing',404);
      await tx.$queryRaw`SELECT id FROM charger_credentials WHERE id=${credentialId}::uuid FOR UPDATE`;
      const old=await tx.chargerCredential.findFirst({where:{id:credentialId,charging_device_id:id,
        credential_type:'BASIC_AUTH',revoked_at:null},
        select:{id:true,valid_from:true,valid_until:true}});
      if(!old)throw new ApiException('CHARGER_CREDENTIAL_NOT_FOUND','Active credential missing',404);
      await this.assertNoPhysicalWork(tx,id);
      const now=new Date();
      const active=await this.activeCredentialCount(tx,id,now);
      const oldActive=(!old.valid_from||old.valid_from<=now)&&
        (!old.valid_until||old.valid_until>now);
      if(active+(oldActive?0:1)>MAX_ACTIVE_CHARGER_CREDENTIALS)
        throw new ApiException('CHARGER_CREDENTIAL_LIMIT',
          'Maximum active charger credentials reached; revoke one before rotation',409);
      await tx.chargerCredential.update({where:{id:credentialId},data:{revoked_at:now,rotated_at:now}});
      const row=await tx.chargerCredential.create({data:{charging_device_id:id,
        credential_type:'BASIC_AUTH',secret_reference:hash,valid_from:now,valid_until:until}});
      await this.audit(tx,actor,device.organization_id,'ADMIN_CHARGER_CREDENTIAL_ROTATED',
        'CHARGING_DEVICE',id,{oldCredentialId:credentialId,newCredentialId:row.id},
        {credentialId:old.id,validUntil:old.valid_until});
      return {id:row.id,chargingDeviceId:id,
        ...this.connectionConfig(device.charge_point_identity,device.protocol_version as '1.6J'|'2.0.1'),
        ...(generated?{password}:{})};
    });
  }
  async revokeCredential(actor:string,id:string,credentialId:string){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      await lockDeviceLifecycle(tx,id);
      const device=await tx.chargingDevice.findUnique({where:{id},select:{organization_id:true}});
      if(!device)throw new ApiException('CHARGER_NOT_FOUND','Charger missing',404);
      await tx.$queryRaw`SELECT id FROM charger_credentials WHERE id=${credentialId}::uuid FOR UPDATE`;
      const old=await tx.chargerCredential.findFirst({where:{id:credentialId,charging_device_id:id,
        credential_type:'BASIC_AUTH',revoked_at:null},select:{id:true}});
      if(!old)throw new ApiException('CHARGER_CREDENTIAL_NOT_FOUND','Active credential missing',404);
      await this.assertNoPhysicalWork(tx,id);
      await tx.chargerCredential.update({where:{id:credentialId},data:{revoked_at:new Date()}});
      await this.audit(tx,actor,device.organization_id,'ADMIN_CHARGER_CREDENTIAL_REVOKED',
        'CHARGING_DEVICE',id,{credentialId},{credentialId:old.id,revoked:false});
      return {id:credentialId,revoked:true};
    });
  }
  async commissionCharger(actor:string,id:string){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      await lockDeviceLifecycle(tx,id);
      const device=await tx.chargingDevice.findUnique({where:{id},select:{
        id:true,organization_id:true,security_profile:true,commissioned_at:true,
        station:{select:{status:true,organization:{select:{status:true}}}},
        charger_credentials:{where:{credential_type:'BASIC_AUTH',revoked_at:null},
          select:{secret_reference:true,valid_from:true,valid_until:true}},
      }});
      if(!device)throw new ApiException('CHARGER_NOT_FOUND','Charger missing',404);
      if(device.station.status!=='ACTIVE'||device.station.organization.status!=='ACTIVE'||
        device.security_profile!==2||!device.charger_credentials.some(c=>
          isChargerPasswordHash(c.secret_reference)&&
          (!c.valid_from||c.valid_from<=new Date())&&
          (!c.valid_until||c.valid_until>new Date())))
        throw new ApiException('CHARGER_NOT_COMMISSIONABLE',
          'Station and secure credentials must be approved first',409);
      await tx.chargingDevice.update({where:{id},data:{commissioned_at:new Date()}});
      await this.audit(tx,actor,device.organization_id,'ADMIN_CHARGER_COMMISSIONED',
        'CHARGING_DEVICE',id,{commissioned:true},
        {commissioned:device.commissioned_at!==null});
      return {id,commissioned:true};
    });
  }
  async decommissionCharger(actor:string,id:string){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      await lockDeviceLifecycle(tx,id);
      const device=await tx.chargingDevice.findUnique({where:{id},select:{
        organization_id:true,commissioned_at:true}});
      if(!device)throw new ApiException('CHARGER_NOT_FOUND','Charger missing',404);
      await this.assertNoPhysicalWork(tx,id);
      await tx.chargingDevice.update({where:{id},data:{commissioned_at:null}});
      await this.audit(tx,actor,device.organization_id,'ADMIN_CHARGER_DECOMMISSIONED',
        'CHARGING_DEVICE',id,{commissioned:false},
        {commissioned:device.commissioned_at!==null});
      return {id,commissioned:false};
    });
  }
  async capability(actor:string,deviceId:string,b:AdminHardwareCapabilityDto){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const device=await tx.chargingDevice.findUnique({where:{id:deviceId},
        select:{organization_id:true}});
      if(!device)throw new ApiException('CHARGER_NOT_FOUND','Charger missing',404);
      const current=await tx.chargerCapability.findFirst({where:{
        charging_device_id:deviceId,capability_key:b.capabilityKey},
        select:{id:true,is_supported:true}});
      const data={is_supported:b.isSupported,verified_at:new Date()};
      const row=current?await tx.chargerCapability.update({where:{id:current.id},data}):
        await tx.chargerCapability.create({data:{charging_device_id:deviceId,
          capability_key:b.capabilityKey,...data}});
      await this.audit(tx,actor,device.organization_id,'ADMIN_CHARGER_CAPABILITY',
        'CHARGING_DEVICE',deviceId,{capability:b.capabilityKey,supported:b.isSupported},
        current?{capability:b.capabilityKey,supported:current.is_supported}:{});
      return {id:row.id,deviceId,capabilityKey:row.capability_key,
        isSupported:row.is_supported};
    });
  }
  addEvse(actor:string,deviceId:string,b:AdminEvseCreateDto){
    return this.hardwareService.addEvse(actor,deviceId,b);
  }
  addConnector(actor:string,deviceId:string,b:AdminConnectorCreateDto){
    return this.hardwareService.addConnector(actor,deviceId,b);
  }
  updateConnector(actor:string,deviceId:string,id:string,b:AdminConnectorUpdateDto){
    return this.hardwareService.updateConnector(actor,deviceId,id,b);
  }
  async issueQr(actor:string,b:AdminQrIssueDto){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const station=await tx.station.findUnique({where:{id:b.stationId},
        select:{organization_id:true}});
      if(!station)throw new ApiException('STATION_NOT_FOUND','Station missing',404);
      if(b.evseId){
        const evse=await tx.evse.findUnique({where:{id:b.evseId},
          select:{station_id:true}});
        if(evse?.station_id!==b.stationId)throw new ApiException(
          'EVSE_MISMATCH','EVSE not on station',409);
      }
      if(b.connectorId){
        const port=await tx.connector.findUnique({where:{id:b.connectorId},
          select:{station_id:true,evse_id:true}});
        if(port?.station_id!==b.stationId||port.evse_id!==b.evseId)
          throw new ApiException('CONNECTOR_MISMATCH','QR connector not on EVSE',409);
      }
      const code=randomBytes(24).toString('base64url');
      const qr=await tx.qrCode.create({data:{
        organization_id:station.organization_id,station_id:b.stationId,
        evse_id:b.evseId,connector_id:b.connectorId,
        public_code_hash:createHash('sha256').update(code).digest('hex'),
        status:'ACTIVE',issued_at:new Date(),
      }});
      await this.audit(tx,actor,station.organization_id,'ADMIN_QR_ISSUED',
        'QR_CODE',qr.id,{stationId:b.stationId,tokenHashStored:true});
      // One-time plaintext only. Never read it back from DB or place in logs.
      return {id:qr.id,code,stationId:b.stationId,issuedAt:qr.issued_at};
    });
  }
  /** Rotate an existing QR atomically; old public code is immediately invalid. */
  async rotateQr(actor:string,id:string){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      await tx.$queryRaw`SELECT id FROM qr_codes WHERE id=${id}::uuid FOR UPDATE`;
      const old=await tx.qrCode.findUnique({where:{id},select:{
        id:true,organization_id:true,station_id:true,evse_id:true,
        connector_id:true,status:true,revoked_at:true,
      }});
      if(!old)throw new ApiException('QR_NOT_FOUND','QR missing',404);
      if(old.status!=='ACTIVE'||old.revoked_at)
        throw new ApiException('QR_NOT_ACTIVE','Only active QR codes can be rotated',409);
      const code=randomBytes(24).toString('base64url'),at=new Date();
      await tx.qrCode.update({where:{id},data:{status:'REVOKED',revoked_at:at}});
      const successor=await tx.qrCode.create({data:{
        organization_id:old.organization_id,station_id:old.station_id,
        evse_id:old.evse_id,connector_id:old.connector_id,
        public_code_hash:createHash('sha256').update(code).digest('hex'),
        status:'ACTIVE',issued_at:at,
      }});
      await this.audit(tx,actor,old.organization_id,'ADMIN_QR_ROTATED',
        'QR_CODE',successor.id,{replacedQrId:id,stationId:old.station_id,
          oneTimeCodeReturned:true},{replacedQrId:id,status:old.status});
      await tx.outboxEvent.create({data:{
        aggregate_type:'QR_CODE',aggregate_id:successor.id,
        event_type:'QR_CODE_ROTATED',
        payload:{qrCodeId:successor.id,revokedQrCodeId:id},occurred_at:at,
      }});
      return {id:successor.id,replacedQrId:id,stationId:old.station_id,
        issuedAt:at,code};
    });
  }
  async revokeQr(actor:string,id:string){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      await tx.$queryRaw`SELECT id FROM qr_codes WHERE id=${id}::uuid FOR UPDATE`;
      const qr=await tx.qrCode.findUnique({where:{id},
        select:{id:true,organization_id:true,status:true}});
      if(!qr)throw new ApiException('QR_NOT_FOUND','QR missing',404);
      if(qr.status!=='ACTIVE')throw new ApiException('QR_NOT_ACTIVE',
        'Only active QR codes can be revoked',409);
      await tx.qrCode.update({where:{id},data:{
        status:'REVOKED',revoked_at:new Date()}});
      await this.audit(tx,actor,qr.organization_id,'ADMIN_QR_REVOKED',
        'QR_CODE',id,{revoked:true},{status:qr.status});
      return {id,status:'REVOKED'};
    });
  }
  async createEnergyTariff(actor:string,b:AdminTariffCreateDto,scope?:string){
    if(!/^(0|[1-9]\d*)(\.\d{1,6})?$/.test(b.pricePerKwh)||
      new Prisma.Decimal(b.pricePerKwh).lte(0))
      throw new ApiException('INVALID_TARIFF_RATE','Rate must be positive',400);
    this.assertScope(scope,b.organizationId);
    return this.runConfig(actor,scope,'org.tariffs.manage',async tx=>{
      const org=await tx.organization.findUnique({where:{id:b.organizationId},
        select:{default_currency:true}});
      if(!org)throw new ApiException('ORGANIZATION_NOT_FOUND','Organization missing',404);
      if(org.default_currency!==b.currency)
        throw new ApiException('TARIFF_CURRENCY_MISMATCH','Wrong organization currency',409);
      const tariff=await tx.tariff.create({data:{
        organization_id:b.organizationId,name:b.name,currency:b.currency,
        tariff_type:'ENERGY',status:'ACTIVE',is_public:true,
        tariff_elements:{create:[{sequence:1,restrictions:{},
          tariff_price_components:{create:[{
            component_type:'ENERGY',unit:'KWH',
            price_per_unit:b.pricePerKwh,step_size:1,tax_rate:0,
          }]}}]},
      }});
      await this.audit(tx,actor,b.organizationId,this.action(scope,'ADMIN_TARIFF_CREATED'),
        'TARIFF',tariff.id,{name:tariff.name,pricePerKwh:b.pricePerKwh,
          currency:tariff.currency,status:tariff.status});
      return {id:tariff.id,rate:b.pricePerKwh,currency:tariff.currency};
    });
  }
  async assignTariff(actor:string,b:AdminTariffAssignmentDto,scope?:string){
    const {start,end}=dateWindow(b.validFrom,b.validTo);
    return this.runConfig(actor,scope,'org.tariffs.manage',async tx=>{
      const station=await tx.station.findUnique({where:{id:b.stationId},
        select:{organization_id:true}});
      const tariff=await tx.tariff.findUnique({where:{id:b.tariffId},
        select:{organization_id:true,status:true}});
      if(!station||!tariff||station.organization_id!==tariff.organization_id||
        tariff.status!=='ACTIVE')
        throw new ApiException('TARIFF_TARGET_INVALID','Tariff or station mismatch',409);
      this.assertScope(scope,station.organization_id);
      if(b.evseId&&!(await tx.evse.findFirst({where:{
        id:b.evseId,station_id:b.stationId},select:{id:true}})))
        throw new ApiException('EVSE_MISMATCH','EVSE station mismatch',409);
      if(b.connectorId){
        const port=await tx.connector.findFirst({where:{
          id:b.connectorId,station_id:b.stationId},select:{evse_id:true}});
        if(!port||b.evseId&&port.evse_id!==b.evseId)
          throw new ApiException('CONNECTOR_MISMATCH','Connector station mismatch',409);
      }
      const row=await tx.tariffAssignment.create({data:{
        organization_id:station.organization_id,tariff_id:b.tariffId,
        ...(b.connectorId?{connector_id:b.connectorId}:b.evseId?
          {evse_id:b.evseId}:{station_id:b.stationId}),
        priority:b.priority??100,valid_from:start,valid_to:end,
      }});
      await this.audit(tx,actor,station.organization_id,this.action(scope,'ADMIN_TARIFF_ASSIGNED'),
        'TARIFF_ASSIGNMENT',row.id,{tariffId:row.tariff_id,stationId:b.stationId,
          evseId:row.evse_id,connectorId:row.connector_id,priority:row.priority,
          validFrom:row.valid_from,validTo:row.valid_to});
      return {id:row.id,tariffId:b.tariffId,stationId:b.stationId,
        scope:b.connectorId?'CONNECTOR':b.evseId?'EVSE':'STATION',
        priority:row.priority};
    });
  }
  async updateTariff(actor:string,id:string,b:AdminTariffUpdateDto,scope?:string){
    if(b.pricePerKwh!==undefined && new Prisma.Decimal(b.pricePerKwh).lte(0))
      throw new ApiException('INVALID_TARIFF_RATE','Rate must be positive',400);
    return this.runConfig(actor,scope,'org.tariffs.manage',async tx=>{
      await tx.$queryRaw`SELECT id FROM tariffs WHERE id=${id}::uuid FOR UPDATE`;
      const row=await tx.tariff.findUnique({where:{id},include:{
        tariff_elements:{include:{tariff_price_components:true}},
      }});
      if(!row)throw new ApiException('TARIFF_NOT_FOUND','Tariff missing',404);
      this.assertScope(scope,row.organization_id);
      if(b.pricePerKwh!==undefined){
        const components=row.tariff_elements.flatMap(e=>e.tariff_price_components);
        if(components.length!==1||components[0]!.component_type!=='ENERGY'||
          components[0]!.unit!=='KWH'||row.tariff_elements.length!==1)
          throw new ApiException('TARIFF_UPDATE_UNSUPPORTED',
            'Only a single energy component can be updated through this endpoint',409);
        const successor=await tx.tariff.create({data:{organization_id:row.organization_id,
          name:b.name??row.name,description:row.description,currency:row.currency,
          tariff_type:row.tariff_type,is_public:row.is_public,status:row.status,
          valid_from:row.valid_from,valid_to:row.valid_to,
          tariff_elements:{create:[{sequence:1,restrictions:{},
            tariff_price_components:{create:[{component_type:'ENERGY',unit:'KWH',
              price_per_unit:b.pricePerKwh,step_size:components[0]!.step_size,
              tax_rate:components[0]!.tax_rate}]}}]},
        }});
        await tx.tariffAssignment.updateMany({where:{tariff_id:id},
          data:{tariff_id:successor.id}});
        const settings=await tx.organizationSetting.findUnique({
          where:{organization_id:row.organization_id},select:{default_tariff_id:true}});
        if(settings?.default_tariff_id===id)await tx.organizationSetting.update({
          where:{organization_id:row.organization_id},
          data:{default_tariff_id:successor.id},
        });
        await tx.tariff.update({where:{id},data:{status:'INACTIVE'}});
        await this.audit(tx,actor,row.organization_id,this.action(scope,'ADMIN_TARIFF_UPDATED'),
          'TARIFF',successor.id,{previousTariffId:id,rateChanged:true,
            name:successor.name,status:successor.status,
            pricePerKwh:b.pricePerKwh},
          {name:row.name,status:row.status,
            pricePerKwh:components[0]!.price_per_unit.toFixed(6)});
        return {id:successor.id,previousTariffId:id,name:successor.name,
          status:successor.status};
      }
      const updated=await tx.tariff.update({where:{id},data:{...(b.name!==undefined?{name:b.name}:{})}});
      await this.audit(tx,actor,row.organization_id,this.action(scope,'ADMIN_TARIFF_UPDATED'),'TARIFF',id,
        {name:updated.name,rateChanged:b.pricePerKwh!==undefined},{name:row.name});
      return {id,name:updated.name,status:updated.status};
    });
  }
  async tariffStatus(actor:string,id:string,status:'ACTIVE'|'INACTIVE',scope?:string){
    return this.runConfig(actor,scope,'org.tariffs.manage',async tx=>{
      const row=await tx.tariff.findUnique({where:{id},select:{organization_id:true,status:true}});
      if(!row)throw new ApiException('TARIFF_NOT_FOUND','Tariff missing',404);
      this.assertScope(scope,row.organization_id);
      const updated=await tx.tariff.update({where:{id},data:{status}});
      await this.audit(tx,actor,row.organization_id,this.action(scope,'ADMIN_TARIFF_STATUS_CHANGED'),
        'TARIFF',id,{status:updated.status},{status:row.status});
      return {id,status:updated.status};
    });
  }
  async billing(actor:string,id:string,b:AdminBillingSettingsDto,scope?:string){
    if(scope && b.deferredBillingEnabled!==undefined)
      throw new ApiException('BILLING_FIELD_RESTRICTED','Deferred billing is platform-controlled',400);
    this.assertScope(scope,id);
    if(b.chargingRatePerKwh!==undefined && b.chargingRatePerKwh!==null &&
      new Prisma.Decimal(b.chargingRatePerKwh).lt(0))
      throw new ApiException('INVALID_TARIFF_RATE','Charging rate cannot be negative',400);
    if(b.taxRate!==undefined && b.taxRate!==null && new Prisma.Decimal(b.taxRate).gt(1))
      throw new ApiException('INVALID_TAX_RATE','Tax rate must be at most 1',400);
    return this.runConfig(actor,scope,'org.billing.manage',async tx=>{
      if(!scope)await tx.$queryRaw`SELECT id FROM organizations WHERE id=${id}::uuid FOR UPDATE`;
      const org=await tx.organization.findUnique({where:{id},
        select:{default_currency:true}});
      if(!org)throw new ApiException('ORGANIZATION_NOT_FOUND','Organization missing',404);
      const previous=await organizationBillingSettings(tx,id);
      if(b.defaultTariffId){
        const tariff=await tx.tariff.findFirst({where:{id:b.defaultTariffId,
          organization_id:id},select:{currency:true}});
        if(!tariff||tariff.currency!==org.default_currency)
          throw new ApiException('TARIFF_TARGET_INVALID','Default tariff must belong to organization and currency',409);
      }
      const data={
        ...(b.defaultTariffId!==undefined?{default_tariff_id:b.defaultTariffId}:{}),
        ...(b.chargingRatePerKwh!==undefined?{charging_rate_per_kwh:b.chargingRatePerKwh}:{}),
        ...(b.deferredBillingEnabled!==undefined?{deferred_billing_enabled:b.deferredBillingEnabled}:{}),
        ...(b.reservationEnabled!==undefined?{reservation_enabled_override:b.reservationEnabled}:{}),
        ...(b.reservationRequired!==undefined?{reservation_required_override:b.reservationRequired}:{}),
        ...(b.reservationFee!==undefined?{reservation_fee_override:b.reservationFee}:{}),
        ...(b.cancellationFee!==undefined?{cancellation_fee_override:b.cancellationFee}:{}),
        ...(b.taxRate!==undefined?{tax_rate_override:b.taxRate}:{}),
        ...(b.taxInclusive!==undefined?{tax_inclusive_override:b.taxInclusive}:{}),
      };
      await tx.organizationSetting.upsert({where:{organization_id:id},
        create:{organization_id:id,...data},update:data});
      const next=await organizationBillingSettings(tx,id);
      if(scope && next.reservationRequired && !next.reservationEnabled)
        throw new ApiException('INVALID_RESERVATION_SETTINGS',
          'Required reservations must have booking enabled',400);
      if(scope && !next.reservationEnabled){
        const specific=await tx.reservationPolicy.findFirst({where:{organization_id:id,
          station_id:{not:null},enabled:true,reservation_required:true},select:{id:true}});
        if(specific)throw new ApiException('INVALID_RESERVATION_SETTINGS',
          'A station requires booking while organization booking is disabled',400);
        const own=await tx.reservationPolicy.findFirst({where:{organization_id:id,
          station_id:null},select:{enabled:true,reservation_required:true}});
        const inheritedEnabled=next.reservationEnabledSource==='ORGANIZATION'?
          next.reservationEnabled:own?.enabled;
        const inheritedRequired=next.reservationRequiredSource==='ORGANIZATION'?
          next.reservationRequired:own?.reservation_required;
        if(inheritedEnabled && inheritedRequired){
          const [rows]=await tx.$queryRaw<Array<{unoverridden:boolean}>>`
            SELECT EXISTS (SELECT 1 FROM stations s WHERE s.organization_id=${id}::uuid
              AND NOT EXISTS (SELECT 1 FROM reservation_policies p
                WHERE p.organization_id=s.organization_id AND p.station_id=s.id))
              AS unoverridden`;
          if(rows?.unoverridden)throw new ApiException('INVALID_RESERVATION_SETTINGS',
            'An inherited policy requires booking while booking is disabled',400);
        }
      }
      await this.audit(tx,actor,id,this.action(scope,'ADMIN_ORG_BILLING_SETTINGS_UPDATED'),
        'ORGANIZATION',id,{changedFields:Object.keys(data),
          ...billingSettingsResponse(next)},
        billingSettingsResponse(previous));
      return {organizationId:id,...billingSettingsResponse(next)};
    });
  }
  private platformData(b:AdminPlatformSettingsDto){
    if(b.chargingRatePerKwh!==undefined && b.chargingRatePerKwh!==null &&
      new Prisma.Decimal(b.chargingRatePerKwh).lt(0))
      throw new ApiException('INVALID_TARIFF_RATE','Platform charging rate cannot be negative',400);
    if(b.taxRate!==undefined && b.taxRate!==null && new Prisma.Decimal(b.taxRate).gt(1))
      throw new ApiException('INVALID_TAX_RATE','Tax rate must be at most 1',400);
    return {
      ...(b.maxUnpaidChargingSessions!==undefined?
        {max_unpaid_charging_sessions:b.maxUnpaidChargingSessions}:{}),
      ...(b.chargingRatePerKwh!==undefined?{charging_rate_per_kwh:b.chargingRatePerKwh}:{}),
      ...(b.deferredBillingEnabled!==undefined?{deferred_billing_enabled:b.deferredBillingEnabled}:{}),
      ...(b.reservationEnabled!==undefined?{reservation_enabled:b.reservationEnabled}:{}),
      ...(b.reservationRequired!==undefined?{reservation_required:b.reservationRequired}:{}),
      ...(b.slotMinutes!==undefined?{slot_minutes:b.slotMinutes}:{}),
      ...(b.maxDurationMinutes!==undefined?{max_duration_minutes:b.maxDurationMinutes}:{}),
      ...(b.maxAdvanceDays!==undefined?{max_advance_days:b.maxAdvanceDays}:{}),
      ...(b.gracePeriodMinutes!==undefined?{grace_period_minutes:b.gracePeriodMinutes}:{}),
      ...(b.cancellationCutoffMinutes!==undefined?
        {cancellation_cutoff_minutes:b.cancellationCutoffMinutes}:{}),
      ...(b.noShowBehavior!==undefined?{no_show_behavior:b.noShowBehavior}:{}),
      ...(b.noShowFee!==undefined?{no_show_fee:b.noShowFee}:{}),
      ...(b.reservationFee!==undefined?{reservation_fee:b.reservationFee}:{}),
      ...(b.cancellationFee!==undefined?{cancellation_fee:b.cancellationFee}:{}),
      ...(b.taxRate!==undefined?{tax_rate:b.taxRate}:{}),
      ...(b.taxInclusive!==undefined?{tax_inclusive:b.taxInclusive}:{}),
    };
  }
  async createPlatformSettings(actor:string,b:AdminPlatformSettingsCreateDto){
    const data=this.platformData(b);
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const existing=await tx.platformSetting.findUnique({where:{country_code_currency:{
        country_code:b.countryCode,currency:b.currency}}});
      if(existing && Object.entries(platformSettingAuditValues(existing)).some(
        ([key,value])=>key!=='maxUnpaidChargingSessions' && value!==null))
        throw new ApiException('PLATFORM_SETTINGS_EXISTS','Country/currency settings already exist',409);
      const row=existing ? await tx.platformSetting.update({where:{id:existing.id},data}) :
        await tx.platformSetting.create({data:{country_code:b.countryCode,
          currency:b.currency,...data}});
      await this.audit(tx,actor,null,'ADMIN_PLATFORM_SETTINGS_CREATED',
        'PLATFORM_SETTING',row.id,{countryCode:row.country_code,
          currency:row.currency,...platformSettingAuditValues(row)},
        existing?platformSettingAuditValues(existing):undefined);
      return {id:row.id,countryCode:row.country_code,currency:row.currency};
    });
  }
  async updatePlatformSettings(actor:string,id:string,b:AdminPlatformSettingsDto){
    const data=this.platformData(b);
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const prior=await tx.platformSetting.findUnique({where:{id}});
      if(!prior)throw new ApiException('PLATFORM_SETTINGS_NOT_FOUND','Settings missing',404);
      const row=await tx.platformSetting.update({where:{id},data});
      await this.audit(tx,actor,null,'ADMIN_PLATFORM_SETTINGS_UPDATED',
        'PLATFORM_SETTING',id,{changedFields:Object.keys(data),
          ...platformSettingAuditValues(row)},platformSettingAuditValues(prior));
      return {id,countryCode:row.country_code,currency:row.currency};
    });
  }
  async updateAssignment(actor:string,id:string,b:AdminTariffAssignmentUpdateDto,scope?:string){
    return this.runConfig(actor,scope,'org.tariffs.manage',async tx=>{
      await tx.$queryRaw`SELECT id FROM tariff_assignments WHERE id=${id}::uuid FOR UPDATE`;
      const row=await tx.tariffAssignment.findUnique({where:{id}});
      if(!row)throw new ApiException('TARIFF_ASSIGNMENT_NOT_FOUND','Assignment missing',404);
      this.assertScope(scope,row.organization_id);
      const {start,end}=dateWindow(b.validFrom===undefined?row.valid_from?.toISOString():b.validFrom,
        b.validTo===undefined?row.valid_to?.toISOString():b.validTo);
      const changed=await tx.tariffAssignment.update({where:{id},data:{
        ...(b.priority!==undefined?{priority:b.priority}:{}),valid_from:start,valid_to:end,
      }});
      await this.audit(tx,actor,row.organization_id,this.action(scope,'ADMIN_TARIFF_ASSIGNMENT_UPDATED'),
        'TARIFF_ASSIGNMENT',id,{priority:changed.priority,validFrom:start,validTo:end},
        {priority:row.priority,validFrom:row.valid_from,validTo:row.valid_to});
      return {id,tariffId:changed.tariff_id,priority:changed.priority,
        validFrom:changed.valid_from,validTo:changed.valid_to};
    });
  }
  async deleteAssignment(actor:string,id:string,scope?:string){
    return this.runConfig(actor,scope,'org.tariffs.manage',async tx=>{
      const row=await tx.tariffAssignment.findUnique({where:{id}});
      if(!row)throw new ApiException('TARIFF_ASSIGNMENT_NOT_FOUND','Assignment missing',404);
      this.assertScope(scope,row.organization_id);
      await tx.tariffAssignment.delete({where:{id}});
      await this.audit(tx,actor,row.organization_id,this.action(scope,'ADMIN_TARIFF_ASSIGNMENT_REMOVED'),
        'TARIFF_ASSIGNMENT',id,{tariffId:row.tariff_id},
        {tariffId:row.tariff_id,priority:row.priority,
          validFrom:row.valid_from,validTo:row.valid_to});
      return {id,removed:true};
    });
  }
}
