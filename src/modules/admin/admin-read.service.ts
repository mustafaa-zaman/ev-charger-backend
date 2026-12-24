import { Injectable } from '@nestjs/common';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { AdminListQueryDto, AdminQrListQueryDto } from './admin.dto.js';
import { invoiceDetailSelect, invoiceResponse } from '../invoices/invoices.service.js';
import { organizationBillingSettings } from '../charging/billing-settings.js';
import { effectiveReservationPolicy } from '../reservations/reservations.service.js';
import { countOpenOcppCommands } from '../ocpp/ocpp-operations.service.js';

type Tx = Prisma.TransactionClient;
const page = (q: AdminListQueryDto) => ({ skip: (q.page - 1) * q.limit, take: q.limit });
const order = (q: AdminListQueryDto): [{ created_at: 'asc' | 'desc' }, { id: 'asc' }] =>
  [{ created_at: q.sortOrder }, { id: 'asc' }];
function validateFilters(q: AdminListQueryDto, statuses: readonly string[] = [], allowOrganization = false) {
  if (q.status && !statuses.includes(q.status) || q.organizationId && !allowOrganization) {
    throw new ApiException('INVALID_ADMIN_FILTER', 'Unsupported filter for this resource', 400);
  }
}
function missing<T>(row: T | null, code: string): T {
  if (!row) throw new ApiException(code, 'Record not found', 404);
  return row;
}
export const deviceStatus = (row: { connection_status: string; last_heartbeat_at: Date | null }) =>
  row.connection_status === 'CONNECTED' && row.last_heartbeat_at &&
  Date.now() - row.last_heartbeat_at.getTime() <= 5 * 60_000 ? 'CONNECTED' : 'UNKNOWN';
export const connectorStatus = (row: { current_status: string; last_status_at: Date | null }, fresh: boolean) =>
  fresh && row.last_status_at && Date.now() - row.last_status_at.getTime() <= 5 * 60_000
    ? row.current_status : 'UNKNOWN';

@Injectable()
export class AdminReadService {
  constructor(private readonly prisma: PrismaService) {}
  private run<T>(actor: string, work: (tx: Tx) => Promise<T>) {
    return this.prisma.withVerifiedPlatformTransaction(actor, work);
  }
  tariffs(actor:string,q:AdminListQueryDto){
    return this.run(actor,async tx=>{
      validateFilters(q,['ACTIVE','INACTIVE'],true);
      const where={...(q.organizationId?{organization_id:q.organizationId}:{}),
        ...(q.status?{status:q.status}:{})};
      const [total,rows]=await Promise.all([tx.tariff.count({where}),
        tx.tariff.findMany({where,orderBy:order(q),...page(q),
          select:{id:true,organization_id:true,name:true,currency:true,status:true,
            is_public:true,valid_from:true,valid_to:true,created_at:true}})]);
      return paginated(rows.map(r=>({id:r.id,organizationId:r.organization_id,
        name:r.name,currency:r.currency,status:r.status,isPublic:r.is_public,
        validFrom:r.valid_from,validTo:r.valid_to,createdAt:r.created_at})),
      q.page,q.limit,total);
    });
  }
  tariff(actor:string,id:string){
    return this.run(actor,async tx=>{
      const row=await tx.tariff.findUnique({where:{id},include:{
        tariff_elements:{orderBy:{sequence:'asc'},include:{tariff_price_components:true}},
      }});
      if(!row)throw new ApiException('TARIFF_NOT_FOUND','Tariff missing',404);
      return {id:row.id,organizationId:row.organization_id,name:row.name,
        description:row.description,currency:row.currency,status:row.status,
        isPublic:row.is_public,validFrom:row.valid_from,validTo:row.valid_to,
        elements:row.tariff_elements.map(e=>({id:e.id,sequence:e.sequence,
          restrictions:e.restrictions,components:e.tariff_price_components.map(c=>({
            id:c.id,type:c.component_type,unit:c.unit,pricePerUnit:c.price_per_unit.toFixed(6),
            stepSize:c.step_size,taxRate:c.tax_rate?.toFixed(4)??null}))}))};
    });
  }
  tariffAssignments(actor:string,q:AdminListQueryDto){
    return this.run(actor,async tx=>{
      validateFilters(q,[],true);
      const where=q.organizationId?{organization_id:q.organizationId}:{};
      const [total,rows]=await Promise.all([tx.tariffAssignment.count({where}),
        tx.tariffAssignment.findMany({where,orderBy:order(q),...page(q)})]);
      return paginated(rows.map(r=>({id:r.id,organizationId:r.organization_id,
        tariffId:r.tariff_id,stationId:r.station_id,evseId:r.evse_id,
        connectorId:r.connector_id,priority:r.priority,validFrom:r.valid_from,
        validTo:r.valid_to})),q.page,q.limit,total);
    });
  }
  organizationBilling(actor:string,id:string){
    return this.run(actor,async tx=>{
      const org=await tx.organization.findUnique({where:{id},select:{id:true}});
      if(!org)throw new ApiException('ORGANIZATION_NOT_FOUND','Organization missing',404);
      const settings=await organizationBillingSettings(tx,id);
      return {organizationId:id,countryCode:settings.countryCode,currency:settings.currency,
        defaultTariffId:settings.defaultTariffId,
        chargingRatePerKwh:settings.chargingRatePerKwh?.toFixed(6)??null,
        chargingRateSource:settings.chargingRateSource,
        deferredBillingEnabled:settings.deferredBillingEnabled,
        billingSource:settings.billingSource,
        reservationEnabled:settings.reservationEnabled,
        reservationEnabledSource:settings.reservationEnabledSource,
        reservationRequired:settings.reservationRequired,
        reservationFee:settings.reservationFee?.toFixed(6)??null,
        reservationFeeSource:settings.reservationFeeSource,
        cancellationFee:settings.cancellationFee?.toFixed(6)??null,
        cancellationFeeSource:settings.cancellationFeeSource,
        taxRate:settings.taxRate?.toFixed(4)??null,
        taxRateSource:settings.taxRateSource,
        taxInclusive:settings.taxInclusive,
        taxInclusiveSource:settings.taxInclusiveSource};
    });
  }
  platformSettings(actor:string,q:AdminListQueryDto){
    return this.run(actor,async tx=>{
      validateFilters(q);
      const [total,rows]=await Promise.all([tx.platformSetting.count(),
        tx.platformSetting.findMany({orderBy:order(q),...page(q)})]);
      return paginated(rows.map(r=>({id:r.id,countryCode:r.country_code,
        currency:r.currency,chargingRatePerKwh:r.charging_rate_per_kwh?.toFixed(6)??null,
        deferredBillingEnabled:r.deferred_billing_enabled,
        reservationEnabled:r.reservation_enabled,reservationRequired:r.reservation_required,
        slotMinutes:r.slot_minutes,maxDurationMinutes:r.max_duration_minutes,
        maxAdvanceDays:r.max_advance_days,gracePeriodMinutes:r.grace_period_minutes,
        cancellationCutoffMinutes:r.cancellation_cutoff_minutes,
        noShowBehavior:r.no_show_behavior,noShowFee:r.no_show_fee?.toFixed(6)??null,
        reservationFee:r.reservation_fee?.toFixed(6)??null,
        cancellationFee:r.cancellation_fee?.toFixed(6)??null,
        taxRate:r.tax_rate?.toFixed(4)??null,taxInclusive:r.tax_inclusive})),
      q.page,q.limit,total);
    });
  }
  platformSetting(actor:string,id:string){
    return this.run(actor,async tx=>{
      const r=await tx.platformSetting.findUnique({where:{id}});
      if(!r)throw new ApiException('PLATFORM_SETTINGS_NOT_FOUND','Settings missing',404);
      return {id:r.id,countryCode:r.country_code,currency:r.currency,
        chargingRatePerKwh:r.charging_rate_per_kwh?.toFixed(6)??null,
        deferredBillingEnabled:r.deferred_billing_enabled,
        reservationEnabled:r.reservation_enabled,reservationRequired:r.reservation_required,
        slotMinutes:r.slot_minutes,maxDurationMinutes:r.max_duration_minutes,
        maxAdvanceDays:r.max_advance_days,gracePeriodMinutes:r.grace_period_minutes,
        cancellationCutoffMinutes:r.cancellation_cutoff_minutes,
        noShowBehavior:r.no_show_behavior,noShowFee:r.no_show_fee?.toFixed(6)??null,
        reservationFee:r.reservation_fee?.toFixed(6)??null,
        cancellationFee:r.cancellation_fee?.toFixed(6)??null,
        taxRate:r.tax_rate?.toFixed(4)??null,taxInclusive:r.tax_inclusive};
    });
  }

  private async counts(tx: Tx) {
    return { users: await tx.user.count(), organizations: await tx.organization.count(),
      stations: await tx.station.count(), chargers: await tx.chargingDevice.count(),
      activeChargingSessions: await tx.chargingSession.count({ where: { status: { in: ['CHARGING','STOP_REQUESTED'] } } }),
      openSupportTickets: await tx.supportTicket.count({ where: { status: { in: ['OPEN','IN_PROGRESS'] } } }) };
  }
  stationReservationPolicy(actor:string,stationId:string){
    return this.run(actor,async tx=>{
      const station=await tx.station.findUnique({where:{id:stationId},
        select:{organization_id:true}});
      if(!station)throw new ApiException('STATION_NOT_FOUND','Station missing',404);
      const override=await tx.reservationPolicy.findFirst({
        where:{organization_id:station.organization_id,station_id:stationId}});
      const organizationDefault=override?null:await tx.reservationPolicy.findFirst({
        where:{organization_id:station.organization_id,station_id:null}});
      const effective=await effectiveReservationPolicy(tx,station.organization_id,stationId);
      if(!effective)return {stationId,configured:false,policy:null};
      return {stationId,configured:true,
        source:override?'STATION':organizationDefault?'ORGANIZATION':'PLATFORM',
        policy:{id:effective.id,enabled:effective.enabled,
          feeMode:effective.reservation_fee.isZero()?'FREE':'PAID',
          reservationFee:effective.reservation_fee.toFixed(6),
          currency:effective.currency,
          slotMinutes:effective.slot_minutes,
          reservationRequired:effective.reservation_required,
          maxDurationMinutes:effective.max_duration_minutes,
          maxAdvanceDays:effective.max_advance_days,
          cancellationCutoffMinutes:effective.cancellation_cutoff_minutes,
          gracePeriodMinutes:effective.grace_period_minutes,
          lateCancellationFee:effective.late_cancellation_fee.toFixed(6),
          noShowFee:effective.no_show_fee.toFixed(6),
          noShowBehavior:effective.no_show_behavior}};
    });
  }
  reservations(actor:string,q:AdminListQueryDto){
    return this.run(actor,async tx=>{
      validateFilters(q, ['PENDING','CONFIRMED','ACTIVE','COMPLETED',
        'CANCELLED','EXPIRED','NO_SHOW'],true);
      const where={...(q.organizationId?{organization_id:q.organizationId}:{}),
        ...(q.status?{status:q.status}:{})};
      const [total,rows]=await Promise.all([
        tx.reservation.count({where}),
        tx.reservation.findMany({where,orderBy:order(q),...page(q),
          select:{id:true,organization_id:true,user_id:true,station_id:true,
            evse_id:true,status:true,starts_at:true,ends_at:true,
            reservation_fee:true,currency:true,created_at:true},
        }),
      ]);
      return paginated(rows.map(r=>({
        id:r.id,organizationId:r.organization_id,userId:r.user_id,
        stationId:r.station_id,evseId:r.evse_id,status:r.status,
        startsAt:r.starts_at,endsAt:r.ends_at,
        reservationFee:r.reservation_fee.toFixed(6),currency:r.currency,
        createdAt:r.created_at,
      })),q.page,q.limit,total);
    });
  }
  reservation(actor:string,id:string){
    return this.run(actor,async tx=>{
      const row=await tx.reservation.findUnique({where:{id},
        include:{reservation_events:{orderBy:{occurred_at:'asc'},take:100},
          invoices:{select:{id:true,status:true,grand_total:true,tax_total:true}},
          charging_sessions:{select:{id:true,status:true,energy_kwh:true}},
        }});
      if(!row)throw new ApiException('RESERVATION_NOT_FOUND','Reservation missing',404);
      return {id:row.id,organizationId:row.organization_id,
        userId:row.user_id,stationId:row.station_id,evseId:row.evse_id,
        connectorId:row.connector_id,status:row.status,
        startsAt:row.starts_at,endsAt:row.ends_at,
        policySnapshot:row.policy_snapshot,reservationFee:row.reservation_fee.toFixed(6),
        currency:row.currency,events:row.reservation_events.map(e=>({
          id:e.id,type:e.event_type,at:e.occurred_at,
        })),invoices:row.invoices.map(i=>({id:i.id,status:i.status,
          grandTotal:i.grand_total.toFixed(6),taxTotal:i.tax_total.toFixed(6)})),
        chargingSessions:row.charging_sessions.map(c=>({id:c.id,status:c.status,
          energyKwh:c.energy_kwh?.toString()??null}))};
    });
  }

  stats(actor: string) { return this.run(actor, (tx) => this.counts(tx)); }
  ocppOperations(actor: string) {
    return this.run(actor, async tx => {
      const rows = await tx.$queryRaw<Array<{ active: bigint; expired: bigint }>>`
        SELECT count(*) FILTER (WHERE expires_at > now()) AS active,
               count(*) FILTER (WHERE expires_at <= now()) AS expired
        FROM ocpp_connection_leases
      `;
      const commands=await countOpenOcppCommands(tx);
      const backlog=await tx.$queryRaw<Array<{total:bigint}>>`
        SELECT count(*) AS total FROM outbox_events o
        WHERE o.event_type IN ('OCPP_COMMAND_RECONCILIATION_REQUIRED',
          'CHARGING_RECONCILIATION_REQUIRED') AND o.published_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM outbox_events resolved
            WHERE resolved.aggregate_type=o.aggregate_type
              AND resolved.aggregate_id=o.aggregate_id
              AND resolved.event_type='CHARGING_RECONCILIATION_RESOLVED'
              AND resolved.payload->>'alertId'=o.id::text)`;
      const reconciliationBacklog=Number(backlog[0]?.total??0n);
      const activeSessions=await tx.chargingSession.count({where:{
        status:{in:['CHARGING','STOP_REQUESTED']}}});
      return {activeGatewayLeases:Number(rows[0]?.active ?? 0n),
        expiredGatewayLeases:Number(rows[0]?.expired ?? 0n),
        ...commands,reconciliationBacklog,activeSessions,
        sampledAt:new Date().toISOString()};
    });
  }


  dashboard(actor: string) {
    return this.run(actor, async (tx) => ({ ...await this.counts(tx),
      recentChargingSessions: (await tx.chargingSession.findMany({ take: 5,
        select: { id: true, status: true, created_at: true, organization_id: true },
        orderBy: { created_at: 'desc' } })).map((r) => ({ id: r.id, status: r.status,
          organizationId: r.organization_id, createdAt: r.created_at })) }));
  }

  users(actor: string, q: AdminListQueryDto) {
    return this.run(actor, async (tx) => {
      validateFilters(q, ['ACTIVE','SUSPENDED','CLOSED']);
      const where = q.status ? { status: q.status } : {};
      const total = await tx.user.count({ where });
      const rows = await tx.user.findMany({ where, select: { id: true, first_name: true,
        last_name: true, email: true, phone_e164: true, status: true, created_at: true },
        orderBy: order(q), ...page(q) });
      return paginated(rows.map((r) => ({ id: r.id, firstName: r.first_name,
        lastName: r.last_name, email: r.email, phoneE164: r.phone_e164,
        status: r.status, createdAt: r.created_at })), q.page, q.limit, total);
    });
  }
  user(actor: string, id: string) {
    return this.run(actor, async (tx) => {
      const r = missing(await tx.user.findUnique({ where: { id }, select: {
        id: true, first_name: true, last_name: true, email: true, phone_e164: true,
        status: true, created_at: true, email_verified_at: true, phone_verified_at: true,
      } }), 'USER_NOT_FOUND');
      return { id: r.id, firstName: r.first_name, lastName: r.last_name,
        email: r.email, phoneE164: r.phone_e164, status: r.status,
        emailVerifiedAt: r.email_verified_at, phoneVerifiedAt: r.phone_verified_at,
        createdAt: r.created_at };
    });
  }

  organizations(actor: string, q: AdminListQueryDto) {
    return this.run(actor, async (tx) => {
      validateFilters(q, ['PENDING','ACTIVE','SUSPENDED','CLOSED']);
      const where = q.status ? { status: q.status } : {};
      const total = await tx.organization.count({ where });
      const rows = await tx.organization.findMany({ where, select: { id: true, name: true,
        slug: true, country_code: true, default_currency: true, status: true, created_at: true },
        orderBy: order(q), ...page(q) });
      return paginated(rows.map((r) => ({ id: r.id, name: r.name, slug: r.slug,
        countryCode: r.country_code, defaultCurrency: r.default_currency,
        status: r.status, createdAt: r.created_at })), q.page, q.limit, total);
    });
  }
  organization(actor: string, id: string) {
    return this.run(actor, async (tx) => {
      const r = missing(await tx.organization.findUnique({ where: { id }, select: {
        id: true, name: true, slug: true, country_code: true,
        default_currency: true, default_timezone: true, status: true,
        support_email: true, support_phone_e164: true, created_at: true,
      } }), 'ORGANIZATION_NOT_FOUND');
      return { id: r.id, name: r.name, slug: r.slug, countryCode: r.country_code,
        defaultCurrency: r.default_currency, defaultTimezone: r.default_timezone,
        status: r.status, supportEmail: r.support_email,
        supportPhoneE164: r.support_phone_e164, createdAt: r.created_at };
    });
  }

  stations(actor: string, q: AdminListQueryDto) {
    return this.run(actor, async (tx) => {
      validateFilters(q, ['DRAFT','ACTIVE','INACTIVE','MAINTENANCE'], true);
      const where = { ...(q.status ? { status: q.status } : {}),
        ...(q.organizationId ? { organization_id: q.organizationId } : {}) };
      const total = await tx.station.count({ where });
      const rows = await tx.station.findMany({ where, select: { id: true,
        organization_id: true, name: true, city: true, country_code: true,
        status: true, is_public: true, created_at: true }, orderBy: order(q), ...page(q) });
      return paginated(rows.map((r) => ({ id: r.id, organizationId: r.organization_id,
        name: r.name, city: r.city, countryCode: r.country_code,
        status: r.status, isPublic: r.is_public, createdAt: r.created_at })), q.page, q.limit, total);
    });
  }
  station(actor: string, id: string) {
    return this.run(actor, async (tx) => {
      const r = missing(await tx.station.findUnique({ where: { id }, select: {
        id: true, organization_id: true, name: true, address_line_1: true,
        city: true, country_code: true, latitude: true, longitude: true,
        timezone: true, status: true, is_public: true, opening_type:true,
        created_at: true,
        station_operating_hours:{orderBy:{day_of_week:'asc'},select:{
          id:true,day_of_week:true,opens_at:true,closes_at:true,is_closed:true,
          valid_from:true,valid_until:true}},
        station_closures:{orderBy:{starts_at:'desc'},take:100,select:{
          id:true,starts_at:true,ends_at:true,reason:true,created_at:true,updated_at:true}},
        charging_devices:{select:{id:true,manufacturer:true,model:true,
          connection_status:true,last_heartbeat_at:true,
          evses:{select:{id:true,evse_numeric_id:true,status:true,
            connectors:{select:{id:true,connector_number:true,connector_standard:true,
              power_type:true,max_power_kw:true,current_status:true,last_status_at:true}}}}}},
      } }), 'STATION_NOT_FOUND');
      return { id: r.id, organizationId: r.organization_id, name: r.name,
        addressLine1: r.address_line_1, city: r.city, countryCode: r.country_code,
        latitude: r.latitude, longitude: r.longitude, timezone: r.timezone,
        status: r.status, isPublic: r.is_public, openingType:r.opening_type,
        hours:r.station_operating_hours.map(h=>({id:h.id,dayOfWeek:h.day_of_week,
          opensAt:h.opens_at,closesAt:h.closes_at,isClosed:h.is_closed,
          validFrom:h.valid_from,validUntil:h.valid_until})),
        closures:r.station_closures.map(c=>({id:c.id,startsAt:c.starts_at,
          endsAt:c.ends_at,reason:c.reason,createdAt:c.created_at,
          updatedAt:c.updated_at})),
        chargers:r.charging_devices.map(d=>({id:d.id,manufacturer:d.manufacturer,
          model:d.model,connectionStatus:deviceStatus(d),
          evses:d.evses.map(e=>({id:e.id,evseNumericId:e.evse_numeric_id,
            status:deviceStatus(d)==='CONNECTED'?e.status:'UNKNOWN',
            connectors:e.connectors.map(c=>({id:c.id,connectorNumber:c.connector_number,
              standard:c.connector_standard,powerType:c.power_type,
              maxPowerKw:c.max_power_kw?.toFixed(4)??null,
              status:connectorStatus(c,deviceStatus(d)==='CONNECTED')}))}))})),
        createdAt: r.created_at };
    });
  }

  chargers(actor: string, q: AdminListQueryDto) {
    return this.run(actor, async (tx) => {
      validateFilters(q, [], true);
      const where = q.organizationId ? { organization_id: q.organizationId } : {};
      const total = await tx.chargingDevice.count({ where });
      const rows = await tx.chargingDevice.findMany({ where, select: {
        id: true, organization_id: true, station_id: true, manufacturer: true,
        model: true, protocol_version: true, connection_status: true,
        last_heartbeat_at: true, commissioned_at: true, created_at: true,
      }, orderBy: order(q), ...page(q) });
      return paginated(rows.map((r) => ({ id: r.id, organizationId: r.organization_id,
        stationId: r.station_id, manufacturer: r.manufacturer, model: r.model,
        protocolVersion: r.protocol_version, connectionStatus: deviceStatus(r),
        lastHeartbeatAt: r.last_heartbeat_at, commissionedAt: r.commissioned_at,
        createdAt: r.created_at })), q.page, q.limit, total);
    });
  }
  charger(actor: string, id: string) {
    return this.run(actor, async (tx) => {
      const r = missing(await tx.chargingDevice.findUnique({ where: { id }, select: {
        id: true, organization_id: true, station_id: true, manufacturer: true,
        model: true, protocol_version: true, connection_status: true,
        last_heartbeat_at: true, commissioned_at: true, created_at: true,
      } }), 'CHARGER_NOT_FOUND');
      return { id: r.id, organizationId: r.organization_id, stationId: r.station_id,
        manufacturer: r.manufacturer, model: r.model, protocolVersion: r.protocol_version,
        connectionStatus: deviceStatus(r), lastHeartbeatAt: r.last_heartbeat_at,
        commissionedAt: r.commissioned_at, createdAt: r.created_at };
    });
  }
  chargerStatus(actor: string, id: string) {
    return this.run(actor, async (tx) => {
      const r = missing(await tx.chargingDevice.findUnique({ where: { id }, select: {
        id: true, connection_status: true, last_heartbeat_at: true,
        last_connected_at: true, evses: { select: { id: true, evse_numeric_id: true,
          connectors: { select: { id: true, connector_number: true,
            current_status: true, last_status_at: true } } } },
      } }), 'CHARGER_NOT_FOUND');
      const fresh = deviceStatus(r) === 'CONNECTED';
      return { id: r.id, connectionStatus: fresh ? 'CONNECTED' : 'UNKNOWN',
        lastHeartbeatAt: r.last_heartbeat_at, lastConnectedAt: r.last_connected_at,
        evses: r.evses.map((e) => ({ id: e.id, evseNumericId: e.evse_numeric_id,
          connectors: e.connectors.map((c) => ({ id: c.id, connectorNumber: c.connector_number,
            status: connectorStatus(c, fresh), lastStatusAt: c.last_status_at })) })) };
    });
  }
  chargerCapabilities(actor:string,id:string){
    return this.run(actor,async tx=>{
      if(!await tx.chargingDevice.findUnique({where:{id},select:{id:true}}))
        throw new ApiException('CHARGER_NOT_FOUND','Charger missing',404);
      const rows=await tx.chargerCapability.findMany({where:{charging_device_id:id},
        select:{capability_key:true,is_supported:true,verified_at:true},
        orderBy:{capability_key:'asc'}});
      return {chargerId:id,capabilities:rows.map(r=>({capabilityKey:r.capability_key,
        isSupported:r.is_supported,verifiedAt:r.verified_at}))};
    });
  }
  qrCodes(actor:string,q:AdminQrListQueryDto){
    return this.run(actor,async tx=>{
      validateFilters(q,['ACTIVE','REVOKED'],true);
      const where={...(q.organizationId?{organization_id:q.organizationId}:{}),
        ...(q.stationId?{station_id:q.stationId}:{}),
        ...(q.evseId?{evse_id:q.evseId}:{}),
        ...(q.connectorId?{connector_id:q.connectorId}:{}),
        ...(q.status?{status:q.status}:{})};
      const [total,rows]=await Promise.all([tx.qrCode.count({where}),
        tx.qrCode.findMany({where,select:{id:true,organization_id:true,
          station_id:true,evse_id:true,connector_id:true,status:true,
          issued_at:true,updated_at:true,revoked_at:true},
          orderBy:[{created_at:q.sortOrder},{id:'asc'}],...page(q)})]);
      return paginated(rows.map(r=>({id:r.id,organizationId:r.organization_id,
        stationId:r.station_id,evseId:r.evse_id,connectorId:r.connector_id,
        status:r.status,issuedAt:r.issued_at,updatedAt:r.updated_at,
        revokedAt:r.revoked_at})),q.page,q.limit,total);
    });
  }
  qrCode(actor:string,id:string){
    return this.run(actor,async tx=>{
      const r=missing(await tx.qrCode.findUnique({where:{id},select:{
        id:true,organization_id:true,station_id:true,evse_id:true,connector_id:true,
        status:true,issued_at:true,updated_at:true,revoked_at:true}}),'QR_NOT_FOUND');
      return {id:r.id,organizationId:r.organization_id,stationId:r.station_id,
        evseId:r.evse_id,connectorId:r.connector_id,status:r.status,
        issuedAt:r.issued_at,updatedAt:r.updated_at,revokedAt:r.revoked_at};
    });
  }

  chargingSessions(actor: string, q: AdminListQueryDto) {
    return this.run(actor, async (tx) => {
      validateFilters(q, ['PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED','COMPLETED','FAILED','CANCELLED'], true);
      const where = { ...(q.status ? { status: q.status } : {}),
        ...(q.organizationId ? { organization_id: q.organizationId } : {}) };
      const total = await tx.chargingSession.count({ where });
      const rows = await tx.chargingSession.findMany({ where, select: { id: true,
        organization_id: true, user_id: true, station_id: true, evse_id: true,
        connector_id: true, status: true, energy_kwh: true, started_at: true,
        stopped_at: true, created_at: true }, orderBy: order(q), ...page(q) });
      return paginated(rows.map((r) => ({ id: r.id, organizationId: r.organization_id,
        userId: r.user_id, stationId: r.station_id, evseId: r.evse_id,
        connectorId: r.connector_id, status: r.status,
        energyKwh: r.energy_kwh?.toString() ?? null,
        startedAt: r.started_at, stoppedAt: r.stopped_at, createdAt: r.created_at })), q.page, q.limit, total);
    });
  }
  chargingSession(actor: string, id: string) {
    return this.run(actor, async (tx) => {
      const r = missing(await tx.chargingSession.findUnique({ where: { id }, select: {
        id: true, organization_id: true, user_id: true, station_id: true,
        evse_id: true, connector_id: true, status: true,
        protocol_transaction_id: true, energy_kwh: true, duration_seconds: true,
        started_at: true, stopped_at: true, created_at: true,
      } }), 'CHARGING_SESSION_NOT_FOUND');
      return { id: r.id, organizationId: r.organization_id, userId: r.user_id,
        stationId: r.station_id, evseId: r.evse_id, connectorId: r.connector_id,
        status: r.status, protocolTransactionId: r.protocol_transaction_id,
        energyKwh: r.energy_kwh?.toString() ?? null,
        durationSeconds: r.duration_seconds?.toString() ?? null,
        startedAt: r.started_at, stoppedAt: r.stopped_at, createdAt: r.created_at };
    });
  }

  payments(actor: string, q: AdminListQueryDto) {
    return this.run(actor, async (tx) => {
      validateFilters(q, ['PENDING','REQUIRES_ACTION','AUTHORIZED','CAPTURED','FAILED','PARTIALLY_REFUNDED','REFUNDED']);
      const where = q.status ? { status: q.status } : {};
      const total = await tx.payment.count({ where });
      const rows = await tx.payment.findMany({ where, select: { id: true,
        user_id: true, payment_intent_id: true, provider: true, amount_captured: true,
        currency: true, status: true, created_at: true }, orderBy: order(q), ...page(q) });
      return paginated(rows.map((r) => ({ id: r.id, userId: r.user_id,
        paymentIntentId: r.payment_intent_id, provider: r.provider,
        amountCaptured: r.amount_captured.toString(), currency: r.currency,
        status: r.status, createdAt: r.created_at })), q.page, q.limit, total);
    });
  }
  payment(actor:string,id:string){
    return this.run(actor,async tx=>{
      const r=missing(await tx.payment.findUnique({where:{id},select:{
        id:true,user_id:true,payment_intent_id:true,provider:true,
        provider_order_id:true,provider_payment_id:true,amount_authorized:true,
        amount_captured:true,currency:true,status:true,authorized_at:true,
        captured_at:true,created_at:true,updated_at:true,
        payment_intent:{select:{organization_id:true,purpose:true,amount:true,status:true,
          charging_session_id:true,reservation_id:true,wallet_id:true}},
        invoice_settlements:{select:{invoice_id:true}},
        refunds:{select:{id:true,provider_refund_id:true,amount:true,currency:true,
          status:true,created_at:true,processed_at:true}}}}),'PAYMENT_NOT_FOUND');
      return {id:r.id,paymentIntentId:r.payment_intent_id,userId:r.user_id,
        organizationId:r.payment_intent.organization_id,provider:r.provider,
        providerOrderId:r.provider_order_id,providerPaymentId:r.provider_payment_id,
        purpose:r.payment_intent.purpose,
        amount:r.payment_intent.amount.toFixed(6),
        paymentIntentStatus:r.payment_intent.status,
        chargingSessionId:r.payment_intent.charging_session_id,
        reservationId:r.payment_intent.reservation_id,walletId:r.payment_intent.wallet_id,
        invoiceIds:r.invoice_settlements.map(s=>s.invoice_id),
        status:r.status,amountAuthorized:r.amount_authorized?.toFixed(6)??null,
        amountCaptured:r.amount_captured.toFixed(6),currency:r.currency,
        authorizedAt:r.authorized_at,capturedAt:r.captured_at,
        createdAt:r.created_at,updatedAt:r.updated_at,
        refunds:r.refunds.map(f=>({id:f.id,providerRefundId:f.provider_refund_id,
          amount:f.amount.toFixed(6),
          currency:f.currency,status:f.status,createdAt:f.created_at,
          processedAt:f.processed_at}))};
    });
  }
  walletTransactions(actor: string, q: AdminListQueryDto) {
    return this.run(actor, async (tx) => {
      validateFilters(q, ['PENDING','POSTED','REVERSED','FAILED']);
      const where = q.status ? { status: q.status } : {};
      const total = await tx.walletTransaction.count({ where });
      const rows = await tx.walletTransaction.findMany({ where, select: { id: true,
        user_id: true, wallet_id: true, direction: true, amount: true,
        currency: true, status: true, created_at: true }, orderBy: order(q), ...page(q) });
      return paginated(rows.map((r) => ({ id: r.id, userId: r.user_id,
        walletId: r.wallet_id, direction: r.direction, amount: r.amount.toString(),
        currency: r.currency, status: r.status, createdAt: r.created_at })), q.page, q.limit, total);
    });
  }
  invoices(actor: string, q: AdminListQueryDto) {
    return this.run(actor, async (tx) => {
      validateFilters(q, ['DRAFT','ISSUED','PARTIALLY_PAID','PAID','VOID','CREDITED'], true);
      const where = { ...(q.status ? { status: q.status } : {}),
        ...(q.organizationId ? { organization_id: q.organizationId } : {}) };
      const total = await tx.invoice.count({ where });
      const rows = await tx.invoice.findMany({ where, select: { id: true,
        organization_id: true, user_id: true, invoice_number: true,
        grand_total: true, currency: true, status: true, issued_at: true,
        created_at: true }, orderBy: order(q), ...page(q) });
      return paginated(rows.map((r) => ({ id: r.id, organizationId: r.organization_id,
        userId: r.user_id, invoiceNumber: r.invoice_number,
        grandTotal: r.grand_total.toString(), currency: r.currency,
        status: r.status, issuedAt: r.issued_at, createdAt: r.created_at })), q.page, q.limit, total);
    });
  }
  invoice(actor:string,id:string){
    return this.run(actor,async tx=>{
      const r=missing(await tx.invoice.findUnique({where:{id},select:{
        ...invoiceDetailSelect,organization_id:true,user_id:true,due_at:true,
        created_at:true,updated_at:true,
        credit_notes:{select:{id:true,amount:true,currency:true,
          credit_note_number:true,issued_at:true,reason:true}},
        invoice_settlements:{select:{id:true,amount_applied:true,applied_at:true,
          payment_id:true,wallet_transaction_id:true}}}}),'INVOICE_NOT_FOUND');
      return {...invoiceResponse(r,true),organizationId:r.organization_id,
        userId:r.user_id,dueAt:r.due_at,createdAt:r.created_at,
        updatedAt:r.updated_at,
        settlements:r.invoice_settlements.map(s=>({id:s.id,
          amountApplied:s.amount_applied.toFixed(6),appliedAt:s.applied_at,
          paymentId:s.payment_id,walletTransactionId:s.wallet_transaction_id})),
        creditNotes:r.credit_notes.map(c=>({id:c.id,number:c.credit_note_number,
          amount:c.amount.toFixed(6),currency:c.currency,reason:c.reason,
          issuedAt:c.issued_at}))};
    });
  }

  reviews(actor: string, q: AdminListQueryDto) {
    return this.run(actor, async (tx) => {
      validateFilters(q, ['PENDING','PUBLISHED','REJECTED']);
      const where = q.status ? { status: q.status } : {};
      const total = await tx.stationReview.count({ where });
      const rows = await tx.stationReview.findMany({ where, select: { id: true,
        user_id: true, station_id: true, rating: true, review_text: true,
        status: true, created_at: true }, orderBy: order(q), ...page(q) });
      return paginated(rows.map((r) => ({ id: r.id, userId: r.user_id,
        stationId: r.station_id, rating: r.rating, reviewText: r.review_text,
        status: r.status, createdAt: r.created_at })), q.page, q.limit, total);
    });
  }
  supportTickets(actor: string, q: AdminListQueryDto) {
    return this.run(actor, async (tx) => {
      validateFilters(q, ['OPEN','IN_PROGRESS','RESOLVED','CLOSED'], true);
      const where = { ...(q.status ? { status: q.status } : {}),
        ...(q.organizationId ? { organization_id: q.organizationId } : {}) };
      const total = await tx.supportTicket.count({ where });
      const rows = await tx.supportTicket.findMany({ where, select: { id: true,
        user_id: true, organization_id: true, ticket_number: true,
        subject: true, category: true, priority: true, status: true,
        created_at: true }, orderBy: order(q), ...page(q) });
      return paginated(rows.map((r) => ({ id: r.id, userId: r.user_id,
        organizationId: r.organization_id, ticketNumber: r.ticket_number,
        subject: r.subject, category: r.category, priority: r.priority,
        status: r.status, createdAt: r.created_at })), q.page, q.limit, total);
    });
  }
  supportTicket(actor: string, id: string) {
    return this.run(actor, async (tx) => {
      const r = missing(await tx.supportTicket.findUnique({ where: { id }, select: {
        id: true, user_id: true, organization_id: true, ticket_number: true,
        subject: true, category: true, priority: true, status: true,
        created_at: true, support_messages: { select: { id: true,
          sender_user_id: true, message: true, is_internal: true, created_at: true },
          orderBy: { created_at: 'asc' } },
      } }), 'SUPPORT_TICKET_NOT_FOUND');
      return { id: r.id, userId: r.user_id, organizationId: r.organization_id,
        ticketNumber: r.ticket_number, subject: r.subject, category: r.category,
        priority: r.priority, status: r.status, createdAt: r.created_at,
        messages: r.support_messages.map((m) => ({ id: m.id,
          senderUserId: m.sender_user_id, message: m.message,
          isInternal: m.is_internal, createdAt: m.created_at })) };
    });
  }
  auditLogs(actor: string, q: AdminListQueryDto) {
    return this.run(actor, async (tx) => {
      validateFilters(q, [], true);
      const where = q.organizationId ? { organization_id: q.organizationId } : {};
      const total = await tx.auditLog.count({ where });
      const rows = await tx.auditLog.findMany({ where, select: { id: true,
        organization_id: true, actor_user_id: true, action: true,
        resource_type: true, resource_id: true, occurred_at: true },
        orderBy: [{ occurred_at: q.sortOrder }, { id: 'asc' }], ...page(q) });
      return paginated(rows.map((r) => ({ id: r.id, organizationId: r.organization_id,
        actorUserId: r.actor_user_id, action: r.action, resourceType: r.resource_type,
        resourceId: r.resource_id, occurredAt: r.occurred_at })), q.page, q.limit, total);
    });
  }

  private async chargingReport(tx: Tx) {
    const rows = await tx.chargingSession.groupBy({ by: ['status'],
      _count: { _all: true }, _sum: { energy_kwh: true }, orderBy: { status: 'asc' } });
    return rows.map((r) => ({ status: r.status, sessions: r._count._all,
      energyKwh: r._sum.energy_kwh?.toString() ?? '0' }));
  }
  private async stationReport(tx: Tx) {
    const rows = await tx.station.groupBy({ by: ['country_code','status'],
      _count: { _all: true }, orderBy: [{ country_code: 'asc' }, { status: 'asc' }] });
    return rows.map((r) => ({ countryCode: r.country_code, status: r.status,
      stations: r._count._all }));
  }
  private async revenueReport(tx: Tx) {
    const rows = await tx.invoiceSettlement.groupBy({ by: ['currency'],
      _count: { _all: true }, _sum: { amount_applied: true }, orderBy: { currency: 'asc' } });
    return rows.map((r) => ({ currency: r.currency, settlements: r._count._all,
      settledAmount: r._sum.amount_applied?.toString() ?? '0' }));
  }
  reportCharging(actor: string) { return this.run(actor, (tx) => this.chargingReport(tx)); }
  reportStations(actor: string) { return this.run(actor, (tx) => this.stationReport(tx)); }
  reportRevenue(actor: string) { return this.run(actor, (tx) => this.revenueReport(tx)); }
  reports(actor: string) { return this.run(actor, async (tx) => ({
    charging: await this.chargingReport(tx), stations: await this.stationReport(tx),
    revenue: await this.revenueReport(tx),
  })); }
}
