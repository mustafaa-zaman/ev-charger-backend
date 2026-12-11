import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { ApiException } from '../../common/api-exception.js';
import { PrismaService } from '../../database/prisma.service.js';
import { prepareDeferredBillingStartCommand, decryptToken } from './ocpp-command-outbox.service.js';
import { ChargingTariffSnapshotService } from '../charging/charging-tariff-snapshot.service.js';
import { decideChargingTransition } from '../charging/lifecycle.js';
import { findRelevantChargingReservations } from '../reservations/charging-reservation-lookup.js';
import { effectiveReservationPolicy } from '../reservations/reservations.service.js';
import { vehicleConnectorMatches } from '../vehicles/vehicle-compatibility.js';
import { lockDeviceLifecycle } from './device-lifecycle-lock.js';
import { OcppAdmissionState } from './ocpp-admission-state.js';
import { connectorStartEligible } from './connector-start-eligibility.js';
import { connectionTimeoutEvidence } from './pending-start-timeout.js';

/**
 * Deferred charging: capture an immutable tariff when creating the session,
 * accumulate the invoice as unpaid wallet liability after physical completion.
 * Card capture remains a separate future provider integration.
 */
@Injectable()
export class OcppCustomerStartService {
  constructor(private readonly prisma: PrismaService,
    private readonly tariffs: ChargingTariffSnapshotService,
    private readonly admission: OcppAdmissionState) {}

  async requestStart(userId: string, input: {
    connectorId: string; vehicleId?: string; idempotencyKey: string;
  }): Promise<{sessionId:string;commandId:string;status:'START_REQUESTED'}> {
    if (process.env.OCPP_COMMAND_WORKER_ENABLED !== 'true') {
      throw new ApiException('CHARGING_INTEGRATION_UNAVAILABLE',
        'Deferred charging is disabled on this charger gateway',503);
    }
    if (!/^[A-Za-z0-9:_-]{8,120}$/.test(input.idempotencyKey)) {
      throw new ApiException('INVALID_IDEMPOTENCY_KEY','Invalid start key',400);
    }
    const now = new Date(), scopedKey = `REMOTE_START:${input.idempotencyKey}`;
    try {
    return await this.prisma.withPlatformTransaction(async (tx) => {
      const user = await tx.user.findUnique({where:{id:userId},select:{status:true}});
      if (user?.status !== 'ACTIVE') {
        throw new ApiException('USER_INACTIVE','User not eligible to start charging',403);
      }
      // Lock charger target to serialize pilot starts for the same physical port.
      let connector = await tx.connector.findUnique({where:{id:input.connectorId},
        select:{id:true,organization_id:true,station_id:true,charging_device_id:true,
          evse_id:true,connector_number:true,connector_standard:true,power_type:true,
          current_status:true,last_status_at:true,
          evse:{select:{evse_numeric_id:true,status:true}},
        },
      });
      if (!connector) throw new ApiException('CONNECTOR_NOT_FOUND','Connector not found',404);
      await lockDeviceLifecycle(tx,connector.charging_device_id);
      await tx.$queryRaw`SELECT id FROM connectors WHERE id=${connector.id}::uuid FOR UPDATE`;
      // StatusNotification uses the same device lock. Re-read after it so an
      // in-flight fault cannot be admitted from a pre-lock snapshot.
      connector=await tx.connector.findUnique({where:{id:input.connectorId},
        select:{id:true,organization_id:true,station_id:true,charging_device_id:true,
          evse_id:true,connector_number:true,connector_standard:true,power_type:true,
          current_status:true,last_status_at:true,
          evse:{select:{evse_numeric_id:true,status:true}},
        }});
      if (!connector) throw new ApiException('CONNECTOR_NOT_FOUND','Connector not found',404);
      const previous = await tx.chargerCommand.findFirst({
        where:{charging_device_id:connector.charging_device_id,idempotency_key:scopedKey},
        select:{id:true,charging_session_id:true,requested_by_user_id:true,
          command_payload:true,command_type:true},
      });
      if (previous) {
        const session = previous.charging_session_id ?
          await tx.chargingSession.findUnique({where:{id:previous.charging_session_id},
            select:{user_id:true,connector_id:true,vehicle_id:true}}) : null;
        if (!session || session.user_id !== userId ||
            session.connector_id !== input.connectorId ||
            session.vehicle_id !== (input.vehicleId ?? null) ||
            previous.requested_by_user_id !== userId ||
            previous.command_type !== 'REMOTE_START' ||
            (previous.command_payload as {deferredBilling?:boolean}).deferredBilling !== true) {
          throw new ApiException('IDEMPOTENCY_CONFLICT',
            'Start key reused for a different charging request',409);
        }
        return {sessionId:previous.charging_session_id!,commandId:previous.id,
          status:'START_REQUESTED' as const};
      }
      const device=await tx.chargingDevice.findUnique({
        where:{id:connector.charging_device_id},
        select:{protocol_version:true,commissioned_at:true,security_profile:true,
          connection_status:true,last_heartbeat_at:true,last_connected_at:true,
          vendor_configuration:true,
          station:{select:{status:true,organization:{select:{status:true}}}},
        },
      });
      // Platform DB credentials bypass customer RLS. Reapply the exact
      // public discovery policy (station + org visibility) before charging.
      const eligibility = await tx.$queryRaw<Array<{allowed:boolean}>>`
        SELECT ev_public_station_visible(${connector.station_id}::uuid) AS allowed
      `;
      if (eligibility[0]?.allowed !== true) {
        // Private charging is limited to an explicitly assigned ACTIVE staff
        // member; ordinary users of other tenants cannot charge here.
        const member = await tx.organizationMember.findFirst({where:{
          organization_id:connector.organization_id,user_id:userId,status:'ACTIVE',
          station_staff_assignments:{some:{station_id:connector.station_id}},
        },select:{id:true}});
        if (!member) throw new ApiException('STATION_ACCESS_DENIED',
          'Station is not available to this customer',403);
      }
      if (!device || !device.commissioned_at || device.security_profile !== 2 ||
          device.connection_status !== 'CONNECTED' || !device.last_heartbeat_at ||
          now.getTime()-device.last_heartbeat_at.getTime()>180_000 ||
          device.station.status !== 'ACTIVE' || device.station.organization.status !== 'ACTIVE' ||
          !['1.6J','2.0.1'].includes(device.protocol_version)) {
        throw new ApiException('CHARGER_NOT_READY','Charger is not commissioned and ready',503);
      }
      if (await tx.stationClosure.findFirst({where:{station_id:connector.station_id,
        starts_at:{lte:now},ends_at:{gt:now}},select:{id:true}})) {
        throw new ApiException('STATION_CLOSED','Station is temporarily closed',409);
      }
      const capabilities = await tx.chargerCapability.findMany({where:{
        charging_device_id:connector.charging_device_id,
        capability_key:{in:['remoteStart']},
        is_supported:true,verified_at:{not:null},
      },select:{capability_key:true}});
      if (!capabilities.some(c=>c.capability_key==='remoteStart')) {
        throw new ApiException('REMOTE_START_UNAVAILABLE',
          'Remote start requires verified charger capability',503);
      }
      const conflict = await tx.chargingSession.findFirst({
        where:{evse_id:connector.evse_id,status:{in:
          ['PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED']}},
        select:{id:true},
      });
      if (conflict) throw new ApiException('EVSE_BUSY','EVSE is already reserved for active charging',409);
      if (input.vehicleId) {
        // vehicles and vehicle_connectors use owner-only RLS even in the
        // internal platform transaction. Scope this lookup to the caller.
        await tx.$queryRaw`SELECT set_config('app.user_id', ${userId}, true)`;
        const vehicle=await tx.vehicle.findFirst({
          where:{id:input.vehicleId,user_id:userId,status:'ACTIVE'},
          select:{id:true,vehicle_connectors:{select:{connector_standard:true,
            charging_type:true}}},
        });
        await tx.$queryRaw`SELECT set_config('app.user_id', '', true)`;
        if (!vehicle) throw new ApiException('VEHICLE_NOT_FOUND','Active vehicle not found',404);
        if (!vehicleConnectorMatches(vehicle.vehicle_connectors,connector))
          throw new ApiException('VEHICLE_CONNECTOR_INCOMPATIBLE',
            'Selected vehicle connector is not compatible with this charger',409);
      }
      // Query only selected EVSE + short timestamp window in PostgreSQL.
      // A booking starting shortly must block a new unbounded direct session,
      // including the customer's OWN future reservation (not yet startable).
      const reserved=await findRelevantChargingReservations(tx,connector.evse_id,now);
      // Cancellation and start both serialize on the booking row. Re-read
      // after locking so an earlier cancellation cannot be overlooked.
      if(reserved.length===1){
        await tx.$queryRaw`SELECT id FROM reservations WHERE id=${reserved[0]!.id}::uuid FOR UPDATE`;
        const current=await tx.reservation.findUnique({where:{id:reserved[0]!.id},
          select:{status:true,ends_at:true}});
        if(!current||current.status!==reserved[0]!.status||current.ends_at<=now)
          throw new ApiException('RESERVATION_RESOURCE_CONFLICT',
            'Reservation changed or expired while starting charging',409);
        const cancelling=await tx.chargerCommand.findFirst({where:{
          charging_device_id:connector.charging_device_id,
          idempotency_key:{startsWith:'CANCEL_RES:'+reserved[0]!.id},
          status:{in:['PENDING','SENDING','ACKNOWLEDGED','UNKNOWN']},
        },select:{id:true}});
        if(cancelling)throw new ApiException('RESERVATION_CANCELLATION_PENDING',
          'Reservation cancellation must be resolved before charging',409);
      }
      if (reserved.some(r=>r.starts_at>now))
        throw new ApiException('UPCOMING_RESERVATION',
          'EVSE has a reservation starting soon',409);
      if (reserved.length>1 || reserved.some(r=>r.user_id!==userId))
        throw new ApiException('RESERVED_FOR_ANOTHER_USER',
          'EVSE is reserved for another customer',409);
      const booking=reserved[0];
      if(!booking){
        const effective=await effectiveReservationPolicy(tx,
          connector.organization_id,connector.station_id);
        if(effective?.enabled&&effective.reservation_required)
          throw new ApiException('RESERVATION_REQUIRED',
            'This station requires a confirmed reservation before charging',409);
      }
      if (booking?.status==='PENDING')throw new ApiException(
        'RESERVATION_PENDING','Wait for charger reservation acceptance',409);
      if (booking && (booking.status!=='CONFIRMED' ||
          booking.connector_id!==connector.id ||
          booking.vehicle_id && booking.vehicle_id!==(input.vehicleId??null)))
        throw new ApiException('RESERVATION_RESOURCE_CONFLICT',
          'Reservation does not match customer vehicle or connector',409);
      if (!await connectorStartEligible(tx,connector,device.protocol_version,
        !!booking,device.last_connected_at)) {
        throw new ApiException('CONNECTOR_UNAVAILABLE','Connector not available',409);
      }

      const version=device.protocol_version as '1.6J'|'2.0.1';
      if (version==='2.0.1' && !connector.evse.evse_numeric_id) {
        throw new ApiException('EVSE_NOT_CONFIGURED','OCPP 2.0.1 EVSE ID missing',409);
      }
      await this.admission.assertActiveForNewWork(tx,connector.charging_device_id);
      const sessionId=randomUUID(), commandId=randomUUID();
      const authorizationId=randomUUID();
      let tokenId:string=randomUUID(),token=randomBytes(10).toString('hex');
      let expiresAt=new Date(now.getTime()+45*60_000);
      if(booking){
        const reserveCommand=await tx.chargerCommand.findFirst({where:{
          charging_device_id:connector.charging_device_id,
          idempotency_key:'RESERVE:'+booking.id,status:'ACKNOWLEDGED',
        },select:{id:true,command_payload:true}});
        const snap=booking.policy_snapshot as {chargingTokenId?:string};
        const envelope=reserveCommand?.command_payload as
          {encryptedToken?:{nonce:string;ciphertext:string;tag:string}}|undefined;
        if(!snap.chargingTokenId||!envelope?.encryptedToken||!reserveCommand)
          throw new ApiException('RESERVATION_NOT_CONFIRMED',
            'Charger booking credential not verified',409);
        tokenId=snap.chargingTokenId;
        token=decryptToken(envelope.encryptedToken,
          reserveCommand.id+':'+booking.id);
        const prior=await tx.chargingToken.findUnique({where:{id:tokenId},
          select:{status:true,token_uid_hash:true,valid_until:true}});
        if(!prior||prior.status!=='ACTIVE'||
          prior.token_uid_hash!==createHash('sha256').update(token).digest('hex')||
          !prior.valid_until||prior.valid_until<=now)
          throw new ApiException('RESERVATION_TOKEN_EXPIRED',
            'Reserved charger token expired',409);
        expiresAt=prior.valid_until;
      }
      const transactionRemoteId=version==='2.0.1' ?
        (await tx.$queryRaw<Array<{id:number}>>`SELECT nextval('ocpp201_remote_start_id_seq')::integer AS id`)[0]?.id
        : undefined;
      const envelope=prepareDeferredBillingStartCommand({
        commandId,sessionId,token,version,connectorNumber:connector.connector_number,
        evseNumericId:connector.evse.evse_numeric_id,
        remoteStartId:transactionRemoteId,
      });
      const timeout=connectionTimeoutEvidence(device.vendor_configuration,
        device.last_connected_at);
      if(!booking)await tx.chargingToken.create({data:{
        id:tokenId,user_id:userId,token_uid_hash:createHash('sha256').update(token).digest('hex'),
        token_type:'APP',issuer_organization_id:connector.organization_id,
        status:'ACTIVE',valid_from:now,valid_until:expiresAt,
      }});
      await tx.chargingAuthorization.create({data:{
        id:authorizationId,user_id:userId,charging_token_id:tokenId,
        organization_id:connector.organization_id,station_id:connector.station_id,
        charging_device_id:connector.charging_device_id,evse_id:connector.evse_id,
        connector_id:connector.id,vehicle_id:input.vehicleId,
        authorization_method:'APP',status:'AUTHORIZED',authorized_at:now,
        expires_at:expiresAt,
      }});
      await tx.chargingSession.create({data:{
        id:sessionId,organization_id:connector.organization_id,user_id:userId,
        vehicle_id:input.vehicleId,station_id:connector.station_id,
        charging_device_id:connector.charging_device_id,evse_id:connector.evse_id,
        connector_id:connector.id,charging_token_id:tokenId,
        authorization_id:authorizationId,status:'PENDING',start_source:'APP',
        ...(booking?{reservation_id:booking.id}:{}),
      }});
      await this.tariffs.capture(tx, {
        sessionId,organizationId:connector.organization_id,stationId:connector.station_id,
        evseId:connector.evse_id,connectorId:connector.id,at:now,
      });
      await tx.chargerCommand.create({data:{
        id:commandId,organization_id:connector.organization_id,
        charging_device_id:connector.charging_device_id,charging_session_id:sessionId,
        command_type:'REMOTE_START',protocol_version:version,
        command_payload:{...envelope,
          ...(timeout?{connectionTimeoutSeconds:timeout.seconds}:{}),
          ...(timeout?{connectionTimeoutVerifiedAt:timeout.verifiedAt}:{}),
        },status:'PENDING',idempotency_key:scopedKey,
        requested_by_user_id:userId,requested_at:now,
        expires_at:new Date(now.getTime()+30_000),
      }});
      const transition=decideChargingTransition('PENDING',{type:'START_REQUESTED'});
      const advanced=await tx.chargingSession.updateMany({where:{
        id:sessionId,status:'PENDING',
      },data:{status:transition.status}});
      if(advanced.count!==1)throw new Error('Start lifecycle changed during authorization');
      await tx.chargingSessionEvent.create({data:{
        organization_id:connector.organization_id,charging_session_id:sessionId,
        event_type:'START_REQUESTED',previous_status:'PENDING',new_status:'START_REQUESTED',
        event_data:{eventKey:`user-start:${commandId}`,commandId,deferredBilling:true},
        occurred_at:now,source:'APP',
      }});
      await tx.outboxEvent.create({data:{
        aggregate_type:'CHARGER_COMMAND',aggregate_id:commandId,
        event_type:'CHARGER_COMMAND_QUEUED',payload:{commandId},
        occurred_at:now,
      }});
      return {sessionId,commandId,status:'START_REQUESTED' as const};
    });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        const meta=JSON.stringify(error.meta ?? {});
        if ((error.code==='P2002' || error.code==='P2010') &&
            meta.includes('sessions_active_evse_uq')) {
          throw new ApiException('EVSE_BUSY','EVSE already has an active charging request',409);
        }
      }
      throw error;
    }
  }
}
