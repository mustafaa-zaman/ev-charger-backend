import { Injectable } from '@nestjs/common';
import { ApiException } from '../../common/api-exception.js';
import { PrismaService } from '../../database/prisma.service.js';
import { lockDeviceLifecycle } from '../ocpp/device-lifecycle-lock.js';
import type { AdminEvseCreateDto,AdminConnectorCreateDto,
  AdminConnectorUpdateDto } from './admin-config.dto.js';
import { AdminConfigAccess } from './admin-config-access.js';

@Injectable()
export class ChargerHardwareService extends AdminConfigAccess {
  constructor(prisma:PrismaService){super(prisma);}
  async addEvse(actor:string,deviceId:string,b:AdminEvseCreateDto){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(
        hashtextextended(${deviceId+':mapping'},0))) AS locked`;
      const device=await tx.chargingDevice.findUnique({where:{id:deviceId},
        select:{organization_id:true,station_id:true,protocol_version:true}});
      if(!device)throw new ApiException('CHARGER_NOT_FOUND','Charger missing',404);
      if(device.protocol_version==='1.6J'&&b.numericId!==1)
        throw new ApiException('INVALID_EVSE_MAPPING','OCPP 1.6J uses logical EVSE 1',400);
      if(await tx.evse.findFirst({where:{charging_device_id:deviceId,
        evse_numeric_id:b.numericId},select:{id:true}}))
        throw new ApiException('EVSE_MAPPING_CONFLICT','Physical EVSE number already mapped',409);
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
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(
        hashtextextended(${deviceId+':mapping'},0))) AS locked`;
      const evse=await tx.evse.findUnique({where:{id:b.evseId},select:{
        organization_id:true,station_id:true,charging_device_id:true,
        charging_device:{select:{protocol_version:true}}}});
      if(!evse||evse.charging_device_id!==deviceId)
        throw new ApiException('EVSE_NOT_FOUND','EVSE not on this charger',404);
      if(evse.charging_device.protocol_version==='1.6J'&&
        await tx.connector.findFirst({where:{charging_device_id:deviceId,
          connector_number:b.connectorNumber},select:{id:true}}))
        throw new ApiException('CONNECTOR_MAPPING_CONFLICT',
          'OCPP 1.6J connector number already mapped on this charger',409);
      const row=await tx.connector.create({data:{
        organization_id:evse.organization_id,station_id:evse.station_id,
        charging_device_id:deviceId,evse_id:b.evseId,
        connector_number:b.connectorNumber,connector_standard:b.standard,
        power_type:b.powerType,max_power_kw:b.maxPowerKw,
        current_status:'UNKNOWN',
      }});
      await this.audit(tx,actor,evse.organization_id,'ADMIN_CONNECTOR_PROVISIONED',
        'CONNECTOR',row.id,{deviceId,evseId:b.evseId});
      return {id:row.id,deviceId,evseId:b.evseId,status:row.current_status,
        maxPowerKw:row.max_power_kw?.toFixed(4)??null};
    });
  }
  async updateConnector(actor:string,deviceId:string,id:string,b:AdminConnectorUpdateDto){
    if(b.standard===undefined && b.powerType===undefined && b.maxPowerKw===undefined)
      throw new ApiException('CONNECTOR_SPEC_EMPTY','No editable field supplied',400);
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      if(b.standard!==undefined||b.powerType!==undefined)
        await lockDeviceLifecycle(tx,deviceId);
      const current=await tx.connector.findFirst({where:{id,charging_device_id:deviceId},
        select:{organization_id:true,evse_id:true,connector_standard:true,
          power_type:true,max_power_kw:true}});
      if(!current)throw new ApiException('CONNECTOR_NOT_FOUND','Connector missing',404);
      const changesCompatibility=
        (b.standard!==undefined&&b.standard!==current.connector_standard)||
        (b.powerType!==undefined&&b.powerType!==current.power_type);
      if(changesCompatibility){
        if(await tx.chargingSession.count({where:{connector_id:id,
          status:{in:['PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED']}}})||
          await tx.reservation.count({where:{connector_id:id,
            status:{in:['PENDING','CONFIRMED','ACTIVE']}}}))
          throw new ApiException('CONNECTOR_IN_USE',
            'Finish or reconcile work on this connector before changing compatibility',409);
        const [commands]=await tx.$queryRaw<Array<{blocked:boolean}>>`
          SELECT EXISTS (
            SELECT 1 FROM charger_commands c
            LEFT JOIN charging_sessions s ON s.id=c.charging_session_id
              AND s.organization_id=c.organization_id
            LEFT JOIN reservations r ON r.id=CASE
              WHEN pg_input_is_valid(c.command_payload->>'reservationId','uuid')
                THEN (c.command_payload->>'reservationId')::uuid END
              AND r.charging_device_id=c.charging_device_id
              AND r.organization_id=c.organization_id
            WHERE c.charging_device_id=${deviceId}::uuid
              AND c.status IN ('PENDING','SENDING','ACKNOWLEDGED','UNKNOWN')
              -- An unlinked acknowledged command has no open work to protect.
              AND (c.status<>'ACKNOWLEDGED' OR c.charging_session_id IS NOT NULL
                OR pg_input_is_valid(c.command_payload->>'reservationId','uuid'))
              AND (s.connector_id=${id}::uuid OR r.connector_id=${id}::uuid
                OR (c.charging_session_id IS NULL AND r.id IS NULL))
              AND (c.status IN ('PENDING','SENDING')
                OR c.status='ACKNOWLEDGED' AND (
                  s.status IN ('PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED')
                  OR r.status IN ('PENDING','CONFIRMED','ACTIVE'))
                OR c.status='UNKNOWN' AND (
                  s.id IS NOT NULL AND s.status<>'COMPLETED'
                  OR r.id IS NOT NULL AND (
                    r.status IN ('PENDING','CONFIRMED','ACTIVE')
                    OR NOT EXISTS (SELECT 1 FROM reservation_events re
                      WHERE re.reservation_id=r.id AND re.event_type IN
                        ('CHARGER_REJECTED','CANCELLATION_ACCEPTED','CANCELLED_BEFORE_SEND')))
                  OR s.id IS NULL AND r.id IS NULL))
            LIMIT 1) AS blocked`;
        if(commands?.blocked)
          throw new ApiException('CHARGER_PENDING_COMMANDS',
            'Reconcile pending commands before changing connector compatibility',409);
      }
      const row=await tx.connector.update({where:{id},data:{
        ...(b.standard!==undefined?{connector_standard:b.standard}:{}),
        ...(b.powerType!==undefined?{power_type:b.powerType}:{}),
        ...(b.maxPowerKw!==undefined?{max_power_kw:b.maxPowerKw}:{})}});
      await this.audit(tx,actor,current.organization_id,'ADMIN_CONNECTOR_SPEC_UPDATED',
        'CONNECTOR',id,{deviceId,evseId:current.evse_id,
          standard:row.connector_standard,powerType:row.power_type,
          maxPowerKw:row.max_power_kw?.toFixed(4)??null},
        {deviceId,evseId:current.evse_id,standard:current.connector_standard,
          powerType:current.power_type,
          maxPowerKw:current.max_power_kw?.toFixed(4)??null});
      return {id,deviceId,evseId:current.evse_id,standard:row.connector_standard,
        powerType:row.power_type,maxPowerKw:row.max_power_kw?.toFixed(4)??null};
    });
  }
}
