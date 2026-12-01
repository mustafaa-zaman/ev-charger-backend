import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { ApiException } from '../../common/api-exception.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { AdminOrganizationCreateDto,AdminOrganizationSettingsDto,
  AdminOrganizationVerificationDto,
  AdminStationCreateDto,AdminStationUpdateDto,AdminStationHourDto,
  AdminStationClosureDto,AdminChargerCreateDto,AdminHardwareCapabilityDto,
  AdminEvseCreateDto,AdminConnectorCreateDto,AdminQrIssueDto,
  AdminTariffCreateDto,AdminTariffAssignmentDto } from './admin-config.dto.js';

@Injectable()
export class AdminConfigurationService {
  constructor(private readonly prisma:PrismaService){}
  private async audit(tx:Prisma.TransactionClient,actor:string,organizationId:string|null,
    action:string,resourceType:string,resourceId:string,after:object){
    await tx.auditLog.create({data:{actor_user_id:actor,
      organization_id:organizationId,action,resource_type:resourceType,
      resource_id:resourceId,before_data:{},after_data:after as Prisma.InputJsonValue,
      occurred_at:new Date()}});
  }
  async createOrganization(actor:string,b:AdminOrganizationCreateDto){
    try{new Intl.DateTimeFormat('en',{timeZone:b.timezone});}
    catch{throw new ApiException('INVALID_TIMEZONE','Invalid IANA timezone',400);}
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const org=await tx.organization.create({data:{
        name:b.name,slug:b.slug,country_code:b.countryCode,
        default_currency:b.currency,default_timezone:b.timezone,status:'PENDING',
      }});
      await tx.organizationSetting.create({data:{organization_id:org.id,
        public_station_listing:false,reservation_enabled:false,wallet_enabled:false}});
      await this.audit(tx,actor,org.id,'ADMIN_ORGANIZATION_CREATED','ORGANIZATION',
        org.id,{slug:org.slug,status:org.status});
      return {id:org.id,slug:org.slug,status:org.status};
    });
  }
  async verifyOrganization(actor:string,id:string,b:AdminOrganizationVerificationDto){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const org=await tx.organization.findUnique({where:{id},
        select:{status:true,country_code:true}});
      if(!org)throw new ApiException('ORGANIZATION_NOT_FOUND','Organization missing',404);
      if(!['PENDING','ACTIVE','SUSPENDED'].includes(org.status))
        throw new ApiException('ORGANIZATION_STATUS_CONFLICT',
          'Organization cannot be verified in its current state',409);
      const changed=await tx.organization.update({where:{id},data:{
        legal_name:b.legalName,registration_number:b.registrationNumber,
        ...(b.taxNumber?{tax_number:b.taxNumber}:{}),
      }});
      await this.audit(tx,actor,id,'ADMIN_ORGANIZATION_IDENTITY_VERIFIED',
        'ORGANIZATION',id,{verified:true,country:changed.country_code,
          registrationNumberSet:true,taxNumberSet:!!b.taxNumber});
      return {id,verified:true,status:changed.status};
    });
  }

  async settings(actor:string,id:string,b:AdminOrganizationSettingsDto){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const org=await tx.organization.findUnique({where:{id},
        select:{id:true,status:true}});
      if(!org)throw new ApiException('ORGANIZATION_NOT_FOUND','Organization not found',404);
      const value=await tx.organizationSetting.upsert({
        where:{organization_id:id},
        create:{organization_id:id,public_station_listing:b.publicStationListing,
          reservation_enabled:b.reservationEnabled,wallet_enabled:b.walletEnabled},
        update:{public_station_listing:b.publicStationListing,
          reservation_enabled:b.reservationEnabled,wallet_enabled:b.walletEnabled},
      });
      await this.audit(tx,actor,id,'ADMIN_ORG_SETTINGS_UPDATED','ORGANIZATION',id,{
        publicStationListing:value.public_station_listing,
        reservationEnabled:value.reservation_enabled,walletEnabled:value.wallet_enabled,
      });
      return {organizationId:id,publicStationListing:value.public_station_listing,
        reservationEnabled:value.reservation_enabled,walletEnabled:value.wallet_enabled};
    });
  }
  async createStation(actor:string,b:AdminStationCreateDto){
    try{new Intl.DateTimeFormat('en',{timeZone:b.timezone});}
    catch{throw new ApiException('INVALID_TIMEZONE','Invalid IANA timezone',400);}
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const org=await tx.organization.findUnique({where:{id:b.organizationId},
        select:{id:true,country_code:true}});
      if(!org)throw new ApiException('ORGANIZATION_NOT_FOUND','Organization missing',404);
      if(org.country_code!==b.countryCode)
        throw new ApiException('STATION_COUNTRY_MISMATCH','Station country differs from organization',409);
      const station=await tx.station.create({data:{
        organization_id:b.organizationId,name:b.name,slug:b.slug,
        address_line_1:b.addressLine1,city:b.city,country_code:b.countryCode,
        latitude:b.latitude,longitude:b.longitude,timezone:b.timezone,
        is_public:b.isPublic,opening_type:b.openingType,status:'DRAFT',
      }});
      await this.audit(tx,actor,b.organizationId,'ADMIN_STATION_CREATED',
        'STATION',station.id,{slug:station.slug,status:station.status});
      return {id:station.id,organizationId:station.organization_id,status:station.status};
    });
  }
  async updateStation(actor:string,id:string,b:AdminStationUpdateDto){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const station=await tx.station.findUnique({where:{id},
        select:{organization_id:true,status:true}});
      if(!station)throw new ApiException('STATION_NOT_FOUND','Station missing',404);
      const updated=await tx.station.update({where:{id},data:{
        ...(b.name!==undefined?{name:b.name}:{}),
        ...(b.addressLine1!==undefined?{address_line_1:b.addressLine1}:{}),
        ...(b.city!==undefined?{city:b.city}:{}),
        ...(b.latitude!==undefined?{latitude:b.latitude}:{}),
        ...(b.longitude!==undefined?{longitude:b.longitude}:{}),
        ...(b.isPublic!==undefined?{is_public:b.isPublic}:{}),
        ...(b.openingType!==undefined?{opening_type:b.openingType}:{}),
      }});
      await this.audit(tx,actor,station.organization_id,'ADMIN_STATION_UPDATED',
        'STATION',id,{name:updated.name,isPublic:updated.is_public});
      return {id,name:updated.name,isPublic:updated.is_public,
        status:updated.status};
    });
  }
  async setStationHour(actor:string,id:string,b:AdminStationHourDto){
    if(!b.isClosed&&b.opensAt>=b.closesAt)throw new ApiException(
      'INVALID_STATION_HOURS','Time window must be increasing',400);
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const station=await tx.station.findUnique({where:{id},select:{organization_id:true}});
      if(!station)throw new ApiException('STATION_NOT_FOUND','Station missing',404);
      const current=await tx.stationOperatingHour.findMany({where:{
        station_id:id,day_of_week:b.dayOfWeek,valid_from:null,valid_until:null},
        select:{id:true},take:2});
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
      await this.audit(tx,actor,station.organization_id,'ADMIN_STATION_HOURS',
        'STATION',id,{dayOfWeek:hour.day_of_week,isClosed:hour.is_closed});
      return {id:hour.id,stationId:id,dayOfWeek:hour.day_of_week};
    });
  }
  async addClosure(actor:string,id:string,b:AdminStationClosureDto){
    const start=new Date(b.startsAt),end=new Date(b.endsAt);
    if(!Number.isFinite(start.getTime())||!Number.isFinite(end.getTime())||end<=start)
      throw new ApiException('INVALID_CLOSURE','Invalid closure range',400);
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const station=await tx.station.findUnique({where:{id},select:{organization_id:true}});
      if(!station)throw new ApiException('STATION_NOT_FOUND','Station missing',404);
      if(await tx.reservation.findFirst({where:{station_id:id,
        status:{in:['CONFIRMED','ACTIVE']},starts_at:{lt:end},ends_at:{gt:start}},
        select:{id:true}}))
        throw new ApiException('CLOSURE_BOOKING_CONFLICT',
          'Resolve existing confirmed reservations before closing',409);
      const row=await tx.stationClosure.create({data:{station_id:id,starts_at:start,
        ends_at:end,reason:b.reason,created_by_user_id:actor}});
      await this.audit(tx,actor,station.organization_id,'ADMIN_STATION_CLOSURE',
        'STATION',id,{closureId:row.id});
      return {id:row.id,stationId:id};
    });
  }
  async provisionCharger(actor:string,b:AdminChargerCreateDto){
    if((process.env[b.credentialEnvKey]??'').length<16)
      throw new ApiException('CHARGER_CREDENTIAL_NOT_CONFIGURED',
        'Secure 16+ character secret must be configured in environment first',503);
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const station=await tx.station.findUnique({where:{id:b.stationId},
        select:{id:true,organization_id:true}});
      if(!station)throw new ApiException('STATION_NOT_FOUND','Station missing',404);
      const charger=await tx.chargingDevice.create({data:{
        organization_id:station.organization_id,station_id:b.stationId,
        charge_point_identity:b.identity,protocol_version:b.protocolVersion,
        connection_status:'DISCONNECTED',security_profile:2,
        manufacturer:b.manufacturer,model:b.model,
      }});
      await tx.chargerCredential.create({data:{
        charging_device_id:charger.id,credential_type:'BASIC_AUTH',
        secret_reference:'env:'+b.credentialEnvKey,valid_from:new Date(),
      }});
      await this.audit(tx,actor,station.organization_id,'ADMIN_CHARGER_PROVISIONED',
        'CHARGING_DEVICE',charger.id,{identity:charger.charge_point_identity,
          protocolVersion:charger.protocol_version,credentialConfigured:true});
      return {id:charger.id,stationId:b.stationId,
        protocolVersion:charger.protocol_version,status:'DISCONNECTED',
        commissioned:false};
    });
  }
  async commissionCharger(actor:string,id:string){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const device=await tx.chargingDevice.findUnique({where:{id},select:{
        id:true,organization_id:true,security_profile:true,
        station:{select:{status:true,organization:{select:{status:true}}}},
        charger_credentials:{where:{credential_type:'BASIC_AUTH',revoked_at:null},
          select:{secret_reference:true}},
      }});
      if(!device)throw new ApiException('CHARGER_NOT_FOUND','Charger missing',404);
      if(device.station.status!=='ACTIVE'||device.station.organization.status!=='ACTIVE'||
        device.security_profile!==2||!device.charger_credentials.some(c=>
          c.secret_reference.startsWith('env:')&&
          (process.env[c.secret_reference.slice(4)]??'').length>=16))
        throw new ApiException('CHARGER_NOT_COMMISSIONABLE',
          'Station and secure credentials must be approved first',409);
      await tx.chargingDevice.update({where:{id},data:{commissioned_at:new Date()}});
      await this.audit(tx,actor,device.organization_id,'ADMIN_CHARGER_COMMISSIONED',
        'CHARGING_DEVICE',id,{commissioned:true});
      return {id,commissioned:true};
    });
  }
  async capability(actor:string,deviceId:string,b:AdminHardwareCapabilityDto){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const device=await tx.chargingDevice.findUnique({where:{id:deviceId},
        select:{organization_id:true}});
      if(!device)throw new ApiException('CHARGER_NOT_FOUND','Charger missing',404);
      const current=await tx.chargerCapability.findFirst({where:{
        charging_device_id:deviceId,capability_key:b.capabilityKey},select:{id:true}});
      const data={is_supported:b.isSupported,verified_at:new Date()};
      const row=current?await tx.chargerCapability.update({where:{id:current.id},data}):
        await tx.chargerCapability.create({data:{charging_device_id:deviceId,
          capability_key:b.capabilityKey,...data}});
      await this.audit(tx,actor,device.organization_id,'ADMIN_CHARGER_CAPABILITY',
        'CHARGING_DEVICE',deviceId,{capability:b.capabilityKey,supported:b.isSupported});
      return {id:row.id,deviceId,capabilityKey:row.capability_key,
        isSupported:row.is_supported};
    });
  }
  async addEvse(actor:string,deviceId:string,b:AdminEvseCreateDto){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const device=await tx.chargingDevice.findUnique({where:{id:deviceId},
        select:{organization_id:true,station_id:true}});
      if(!device)throw new ApiException('CHARGER_NOT_FOUND','Charger missing',404);
      const evse=await tx.evse.create({data:{
        organization_id:device.organization_id,station_id:device.station_id,
        charging_device_id:deviceId,evse_uid:b.evseUid,
        evse_numeric_id:b.numericId,status:'UNKNOWN',
      }});
      await this.audit(tx,actor,device.organization_id,'ADMIN_EVSE_PROVISIONED',
        'EVSE',evse.id,{deviceId,evseNumericId:evse.evse_numeric_id});
      return {id:evse.id,deviceId,status:evse.status};
    });
  }
  async addConnector(actor:string,deviceId:string,b:AdminConnectorCreateDto){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const evse=await tx.evse.findUnique({where:{id:b.evseId},select:{
        organization_id:true,station_id:true,charging_device_id:true}});
      if(!evse||evse.charging_device_id!==deviceId)
        throw new ApiException('EVSE_NOT_FOUND','EVSE not on this charger',404);
      const row=await tx.connector.create({data:{
        organization_id:evse.organization_id,station_id:evse.station_id,
        charging_device_id:deviceId,evse_id:b.evseId,
        connector_number:b.connectorNumber,connector_standard:b.standard,
        power_type:b.powerType,current_status:'UNKNOWN',
      }});
      await this.audit(tx,actor,evse.organization_id,'ADMIN_CONNECTOR_PROVISIONED',
        'CONNECTOR',row.id,{deviceId,evseId:b.evseId});
      return {id:row.id,deviceId,evseId:b.evseId,status:row.current_status};
    });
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
          oneTimeCodeReturned:true});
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
        'QR_CODE',id,{revoked:true});
      return {id,status:'REVOKED'};
    });
  }
  async createEnergyTariff(actor:string,b:AdminTariffCreateDto){
    if(!/^(0|[1-9]\d*)(\.\d{1,6})?$/.test(b.pricePerKwh)||
      new Prisma.Decimal(b.pricePerKwh).lte(0))
      throw new ApiException('INVALID_TARIFF_RATE','Rate must be positive',400);
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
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
      await this.audit(tx,actor,b.organizationId,'ADMIN_TARIFF_CREATED',
        'TARIFF',tariff.id,{rate:b.pricePerKwh,currency:tariff.currency,taxPercent:0});
      return {id:tariff.id,rate:b.pricePerKwh,currency:tariff.currency};
    });
  }
  async assignTariff(actor:string,b:AdminTariffAssignmentDto){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const station=await tx.station.findUnique({where:{id:b.stationId},
        select:{organization_id:true}});
      const tariff=await tx.tariff.findUnique({where:{id:b.tariffId},
        select:{organization_id:true,status:true}});
      if(!station||!tariff||station.organization_id!==tariff.organization_id||
        tariff.status!=='ACTIVE')
        throw new ApiException('TARIFF_TARGET_INVALID','Tariff or station mismatch',409);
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
        station_id:b.stationId,evse_id:b.evseId,connector_id:b.connectorId,
        priority:100,
      }});
      await this.audit(tx,actor,station.organization_id,'ADMIN_TARIFF_ASSIGNED',
        'TARIFF_ASSIGNMENT',row.id,{tariffId:b.tariffId,stationId:b.stationId});
      return {id:row.id,tariffId:b.tariffId,stationId:b.stationId};
    });
  }
}
