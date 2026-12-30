import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import { storedConnectorStandards } from '../../common/connector-standard.js';
import { AuthService } from '../auth/auth.service.js';
import type { NearbyQueryDto, StationListQueryDto } from './stations.dto.js';
import { organizationBillingSettings } from '../charging/billing-settings.js';
import { MAX_METER_CLOCK_SKEW_MS } from '../ocpp/transaction-evidence.js';
import { ChargingTariffSnapshotService } from '../charging/charging-tariff-snapshot.service.js';
import { vehicleConnectorMatches } from '../vehicles/vehicle-compatibility.js';

const stationSummary = { id: true, name: true, city: true, country_code: true,
  latitude: true, longitude: true } as const;
function summary(s: { id: string; name: string; city: string; country_code: string;
  latitude: number; longitude: number }, distanceMeters: number | null = null) {
  return { id: s.id, name: s.name, city: s.city, countryCode: s.country_code,
    latitude: s.latitude, longitude: s.longitude, distanceMeters };
}
const visible = { is_public: true, status: 'ACTIVE' } as const;
const FRESH_MS = 5 * 60_000;
const CLOCK_SKEW_SECONDS = MAX_METER_CLOCK_SKEW_MS / 1000;
@Injectable()
export class StationsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(ChargingTariffSnapshotService) private readonly effectiveTariff: ChargingTariffSnapshotService) {}

  async list(query: StationListQueryDto, nearby?: NearbyQueryDto) {
    const standardFilter=query.connectorStandard ? Prisma.sql`AND c.connector_standard IN (${
      Prisma.join(storedConnectorStandards(query.connectorStandard))})` : Prisma.empty;
    // Only the availability projection needs access to private live sessions
    // and controller events. Public station rows and pagination use public RLS.
    const availableIds=query.availability ? await this.prisma.withPlatformTransaction(tx=>
      tx.$queryRaw<Array<{station_id:string}>>(Prisma.sql`
        SELECT DISTINCT c.station_id FROM connectors c
        JOIN charging_devices d ON d.id=c.charging_device_id
        JOIN evses e ON e.id=c.evse_id
        WHERE c.current_status='AVAILABLE' AND e.status='AVAILABLE'
          ${standardFilter}
          ${query.minPowerKw !== undefined ? Prisma.sql`AND c.max_power_kw>=${query.minPowerKw}` : Prisma.empty}
          AND c.last_status_at<=now()+make_interval(secs=>${CLOCK_SKEW_SECONDS})
          AND (EXISTS (SELECT 1 FROM connector_status_history h
            WHERE h.connector_id=c.id AND h.recorded_at=c.last_status_at
              AND h.source='OCPP'
              AND h.created_at>=d.last_connected_at)
            OR (c.last_status_at>=d.last_connected_at AND NOT EXISTS
              (SELECT 1 FROM connector_status_history h WHERE h.connector_id=c.id)))
          AND d.connection_status='CONNECTED' AND d.last_heartbeat_at>=now()-interval '5 minutes'
          AND NOT EXISTS (SELECT 1 FROM charging_sessions active_session
            WHERE active_session.evse_id=e.id AND active_session.status IN
              ('PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED'))
          AND COALESCE((SELECT latest.payload->>'status' FROM charger_events latest
            WHERE latest.charging_device_id=d.id AND latest.action='ControllerStatus'
              AND latest.direction='IN'
            ORDER BY (latest.payload->>'reportedAt')::timestamptz DESC,
              (latest.payload->>'status'='AVAILABLE'),latest.received_at DESC LIMIT 1),'AVAILABLE')='AVAILABLE'
          AND NOT EXISTS (SELECT 1 FROM station_closures sc WHERE sc.station_id=c.station_id
            AND sc.starts_at<=now() AND sc.ends_at>now())`)) : null;
    if(availableIds?.length===0)return paginated([],query.page,query.limit,0);
    return this.prisma.withAnonymousTransaction(async (tx) => {
      const conditions: Prisma.Sql[] = [Prisma.sql`s.is_public AND s.status='ACTIVE' AND ev_public_station_visible(s.id)`];
      if(availableIds)conditions.push(Prisma.sql`s.id IN (${Prisma.join(
        availableIds.map(row=>Prisma.sql`${row.station_id}::uuid`))})`);
      if (query.q) conditions.push(Prisma.sql`(s.name ILIKE ${'%' + query.q.trim() + '%'} OR s.city ILIKE ${'%' + query.q.trim() + '%'})`);
      if (query.countryCode) conditions.push(Prisma.sql`s.country_code=${query.countryCode}`);
      if (query.connectorStandard || query.minPowerKw !== undefined || query.availability) conditions.push(Prisma.sql`EXISTS (
        SELECT 1 FROM connectors c JOIN charging_devices d ON d.id=c.charging_device_id
          JOIN evses e ON e.id=c.evse_id
        WHERE c.station_id=s.id
        ${standardFilter}
        ${query.minPowerKw !== undefined ? Prisma.sql`AND c.max_power_kw>=${query.minPowerKw}` : Prisma.empty}
      )`);
      const point = nearby ? Prisma.sql`ST_SetSRID(ST_MakePoint(${nearby.longitude}, ${nearby.latitude}),4326)::geography` : null;
      if (nearby && point) conditions.push(Prisma.sql`ST_DWithin(s.location, ${point}, ${nearby.radiusMeters})`);
      const where = Prisma.join(conditions, ' AND ');
      const count = await tx.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`SELECT count(*)::bigint AS total FROM stations s WHERE ${where}`);
      const direction = query.sortOrder === 'desc' ? Prisma.sql`DESC` : Prisma.sql`ASC`;
      const order = nearby && point ? Prisma.sql`distance_meters ASC, s.id ASC` :
        query.sortBy === 'createdAt' ? Prisma.sql`s.created_at ${direction}, s.id ASC` :
        Prisma.sql`s.name ${direction}, s.id ASC`;
      const rows = await tx.$queryRaw<Array<{ id: string; name: string; city: string; country_code: string;
        latitude: number; longitude: number; distance_meters: number | null }>>(Prisma.sql`
        SELECT s.id,s.name,s.city,s.country_code,s.latitude,s.longitude,
          ${point ? Prisma.sql`ST_Distance(s.location, ${point})` : Prisma.sql`NULL::double precision`} AS distance_meters
        FROM stations s WHERE ${where} ORDER BY ${order}
        LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}`);
      return paginated(rows.map((r) => summary(r, r.distance_meters)), query.page, query.limit,
        Number(count[0]?.total ?? 0));
    });
  }

  async detail(id: string, authorization?: string) {
    const station = await this.prisma.withAnonymousTransaction((tx) => tx.station.findFirst({
      where: { id, ...visible }, select: { ...stationSummary, description: true,
        address_line_1: true, address_line_2: true, landmark: true, state: true,
        state_code: true, postal_code: true, timezone: true, opening_type: true,
        station_operating_hours: { select: { day_of_week: true, opens_at: true, closes_at: true,
          is_closed: true, valid_from: true, valid_until: true }, orderBy: { day_of_week: 'asc' } },
        station_media: { select: { media_url: true, media_type: true, caption: true }, orderBy: { sort_order: 'asc' } },
        station_amenities: { select: { description: true, amenity: { select: { key: true, name: true } } } },
      },
    }));
    if (!station) throw new ApiException('STATION_NOT_FOUND', 'Station not found', 404);
    let isFavorite: boolean | null = null;
    if (authorization) {
      if (!authorization.startsWith('Bearer ')) throw new ApiException('INVALID_ACCESS_TOKEN', 'Invalid bearer token', 401);
      const { userId } = await this.auth.verifyAccess(authorization.slice(7));
      isFavorite = await this.prisma.withRlsContext({ userId }, async (tx) =>
        !!await tx.userFavoriteStation.findUnique({ where: { user_id_station_id: { user_id: userId, station_id: id } }, select: { user_id: true } }));
    }
    return { ...summary(station), description: station.description,
      addressLine1: station.address_line_1, addressLine2: station.address_line_2,
      landmark: station.landmark, state: station.state, stateCode: station.state_code,
      postalCode: station.postal_code, timezone: station.timezone, openingType: station.opening_type,
      operatingHours: station.station_operating_hours.map((h) => ({ dayOfWeek: h.day_of_week,
        opensAt: h.opens_at?.toISOString().slice(11, 19) ?? null,
        closesAt: h.closes_at?.toISOString().slice(11, 19) ?? null, isClosed: h.is_closed,
        validFrom: h.valid_from?.toISOString().slice(0, 10) ?? null,
        validUntil: h.valid_until?.toISOString().slice(0, 10) ?? null })),
      media: station.station_media.map((m) => ({ url: m.media_url, type: m.media_type, caption: m.caption })),
      amenities: station.station_amenities.map((a) => ({ key: a.amenity.key, name: a.amenity.name,
        description: a.description })), isFavorite };
  }

  private async visibleStation(id: string) {
    const station = await this.prisma.withAnonymousTransaction((tx) => tx.station.findFirst({
      where: { id, ...visible }, select: { id: true, organization_id: true },
    }));
    if (!station) throw new ApiException('STATION_NOT_FOUND', 'Station not found', 404);
    return station;
  }

  async chargers(id: string) {
    await this.visibleStation(id);
    const devices = await this.prisma.withAnonymousTransaction((tx) => tx.chargingDevice.findMany({
      where: { station_id: id }, select: { id: true, manufacturer: true, model: true,
        connection_status: true, last_connected_at:true,last_heartbeat_at: true,
        evses: { select: { id: true, evse_uid: true,status:true,
          connectors: { select: { id: true, connector_number: true, connector_standard: true,
            power_type: true, max_power_kw: true, current_status: true, last_status_at: true } } } } },
    }));
    const {controllers,activeSessions,freshPorts}=await this.prisma.withPlatformTransaction(async tx=>{
      const allowed=await tx.$queryRaw<Array<{allowed:boolean}>>`
        SELECT ev_public_station_visible(${id}::uuid) AS allowed`;
      if(allowed[0]?.allowed!==true)
        throw new ApiException('STATION_NOT_FOUND','Station not found',404);
      const controllers=devices.length?await tx.$queryRaw<Array<
        {charging_device_id:string;status:string}>>`
        SELECT DISTINCT ON (charging_device_id) charging_device_id,
          payload->>'status' AS status FROM charger_events
        WHERE charging_device_id IN (${Prisma.join(devices.map(d=>d.id))})
          AND action='ControllerStatus' AND direction='IN'
        ORDER BY charging_device_id,(payload->>'reportedAt')::timestamptz DESC,
          (payload->>'status'='AVAILABLE'),received_at DESC`:[];
      const activeSessions=await tx.chargingSession.findMany({where:{station_id:id,
        status:{in:['PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED']}},
        select:{evse_id:true,status:true}});
      const freshPorts=await tx.$queryRaw<Array<{id:string}>>`
        SELECT c.id FROM connectors c JOIN charging_devices d ON d.id=c.charging_device_id
        WHERE c.station_id=${id}::uuid AND c.last_status_at<=now()+make_interval(secs=>${CLOCK_SKEW_SECONDS})
          AND (EXISTS (SELECT 1 FROM connector_status_history h
            WHERE h.connector_id=c.id AND h.recorded_at=c.last_status_at
              AND h.source='OCPP' AND h.created_at>=d.last_connected_at)
            OR (c.last_status_at>=d.last_connected_at AND NOT EXISTS
              (SELECT 1 FROM connector_status_history h WHERE h.connector_id=c.id)))`;
      return {controllers,activeSessions,freshPorts};
    });
    const controllerStatus=new Map(controllers.map(c=>[c.charging_device_id,c.status]));
    const busyEvse=new Map(activeSessions.map(s=>[s.evse_id,s.status]));
    const freshPortIds=new Set(freshPorts.map(port=>port.id));
    const now = Date.now();
    return devices.map((d) => {
      const fresh = d.last_heartbeat_at && now - d.last_heartbeat_at.getTime() <= FRESH_MS;
      const connected = fresh && d.connection_status === 'CONNECTED';
      return { id: d.id, manufacturer: d.manufacturer, model: d.model,
        connectionStatus: fresh ? d.connection_status : 'UNKNOWN',
        evses: d.evses.map((e) => ({ id: e.id, evseUid: e.evse_uid,
          connectors: e.connectors.map((c) => ({ id: c.id, connectorNumber: c.connector_number,
            connectorStandard: c.connector_standard, powerType: c.power_type,
            maxPowerKw: c.max_power_kw?.toString() ?? null,
            status: busyEvse.get(e.id)==='CHARGING'||busyEvse.get(e.id)==='STOP_REQUESTED'
              ? 'CHARGING' : busyEvse.has(e.id) ? 'UNKNOWN' :
              connected && controllerStatus.get(d.id)!=='FAULTED' &&
              controllerStatus.get(d.id)!=='UNAVAILABLE' && freshPortIds.has(c.id)
              ? c.current_status==='AVAILABLE' && e.status!=='AVAILABLE'
                ? 'UNKNOWN' : c.current_status : 'UNKNOWN' })) })) };
    });
  }

  async availability(id: string) {
    const devices = await this.chargers(id);
    const statuses = devices.flatMap((d) => d.evses.flatMap((e) => e.connectors.map((c) => c.status)));
    const closed = await this.prisma.withAnonymousTransaction(async (tx) =>
      await tx.stationClosure.count({ where: { station_id: id, starts_at: { lte: new Date() }, ends_at: { gt: new Date() } } }) > 0);
    return { status: closed ? 'UNAVAILABLE' : statuses.some((s) => s !== 'UNKNOWN') ? 'REPORTED' : 'UNKNOWN',
      totalConnectors: statuses.length,
      available: closed ? 0 : statuses.filter((s) => s === 'AVAILABLE').length,
      unknown: statuses.filter((s) => s === 'UNKNOWN').length,
      charging: statuses.filter((s) => s === 'CHARGING').length,
      faulted: statuses.filter((s) => s === 'FAULTED').length };
  }

  async tariffs(id: string, connectorId?: string) {
    const station = await this.visibleStation(id);
    const now = new Date();
    if (connectorId) return this.prisma.withPlatformTransaction(async tx => {
      const allowed=await tx.$queryRaw<Array<{allowed:boolean}>>`
        SELECT ev_public_station_visible(${id}::uuid) AS allowed`;
      if(allowed[0]?.allowed!==true)throw new ApiException('STATION_NOT_FOUND','Station not found',404);
      const connector=await tx.connector.findFirst({where:{id:connectorId,station_id:id},
        select:{evse_id:true,organization_id:true}});
      if(!connector)throw new ApiException('CONNECTOR_NOT_FOUND','Connector not on station',404);
      const price=await this.effectiveTariff.resolve(tx,{organizationId:connector.organization_id,
        stationId:id,evseId:connector.evse_id,connectorId,at:now});
      return [{assignmentId:null,priority:0,scope:price.source,scopeId:connectorId,
        pricedAt:now,tariff:{id:price.tariffId,name:'Effective charging price',
          description:null,currency:price.currency,tariffType:'EFFECTIVE',
          priceKind:'UNIT_COMPONENTS',estimate:false,elements:[{sequence:1,
            restrictions:{},components:price.components.map(c=>({
              componentType:c.type,pricePerUnit:c.pricePerUnit,
              stepSize:c.stepSizeWh??c.stepSizeSeconds??1,
              taxRate:c.taxRateFraction,taxInclusive:c.taxInclusive,unit:c.unit}))}]}}];
    });
    const {rows,defaultTariff,settings}=await this.prisma.withPlatformTransaction(async tx=>{
      const allowed=await tx.$queryRaw<Array<{allowed:boolean}>>`
        SELECT ev_public_station_visible(${id}::uuid) AS allowed`;
      if(allowed[0]?.allowed!==true)throw new ApiException('STATION_NOT_FOUND','Station not found',404);
      const settings=await organizationBillingSettings(tx,station.organization_id);
      const defaultId=settings.defaultTariffId;
      const defaultTariff=defaultId?await tx.tariff.findFirst({where:{id:defaultId,
        organization_id:station.organization_id,is_public:true,status:'ACTIVE',
        OR:[{valid_from:null},{valid_from:{lte:now}}],
        AND:[{OR:[{valid_to:null},{valid_to:{gt:now}}]}]},
        select:{id:true,name:true,description:true,currency:true,tariff_type:true,
          tariff_elements:{orderBy:{sequence:'asc'},select:{sequence:true,restrictions:true,
            tariff_price_components:{select:{component_type:true,price_per_unit:true,
              step_size:true,tax_rate:true,unit:true}}}}}}):null;
      const rows=await tx.tariffAssignment.findMany({
      where: { organization_id: station.organization_id,
        OR: [{ station_id: id }, { evse: { station_id: id } }, { connector: { station_id: id } },
          { station_id: null, evse_id: null, connector_id: null }],
        AND: [{ OR: [{ valid_from: null }, { valid_from: { lte: now } }] },
          { OR: [{ valid_to: null }, { valid_to: { gt: now } }] }],
        tariff: { is_public: true, status: 'ACTIVE',
          AND: [{ OR: [{ valid_from: null }, { valid_from: { lte: now } }] },
            { OR: [{ valid_to: null }, { valid_to: { gt: now } }] }] },
      }, orderBy: [{ priority: 'asc' }, { id: 'asc' }],
      select: { id: true, priority: true, station_id: true, evse_id: true, connector_id: true,
        tariff: { select: { id: true, name: true, description: true, currency: true,
          tariff_type: true, tariff_elements: { orderBy: { sequence: 'asc' }, select: {
            sequence: true, restrictions: true, tariff_price_components: { select: { component_type: true,
              price_per_unit: true, step_size: true, tax_rate: true, unit: true } },
          } } } },
      },
    });
      return {rows,defaultTariff,settings};
    });
    const listed=rows.map((a) => ({ assignmentId: a.id as string|null, priority: a.priority,
      scope: a.connector_id ? 'CONNECTOR' : a.evse_id ? 'EVSE' : a.station_id ? 'STATION' : 'ORGANIZATION',
      scopeId: a.connector_id ?? a.evse_id ?? a.station_id ?? null,
      tariff: { id: a.tariff.id as string|null, name: a.tariff.name, description: a.tariff.description,
        currency: a.tariff.currency, tariffType: a.tariff.tariff_type, priceKind: 'UNIT_COMPONENTS',
        estimate: false, elements: a.tariff.tariff_elements.map((e) => ({ sequence: e.sequence,
          restrictions: e.restrictions, components: e.tariff_price_components.map((c) => ({
            componentType: c.component_type, pricePerUnit: c.price_per_unit.toString(),
            stepSize: c.step_size, taxRate: settings.taxRate?.toFixed(4)??'0.0000',
            taxInclusive:settings.taxInclusive,unit: c.unit,
          })) })) } }));
    if(defaultTariff)listed.push({assignmentId:null,priority:32767,
      scope:'ORGANIZATION',scopeId:null,
      tariff:{id:defaultTariff.id,name:defaultTariff.name,
        description:defaultTariff.description,currency:defaultTariff.currency,
        tariffType:defaultTariff.tariff_type,priceKind:'UNIT_COMPONENTS',estimate:false,
        elements:defaultTariff.tariff_elements.map(e=>({sequence:e.sequence,
          restrictions:e.restrictions,components:e.tariff_price_components.map(c=>({
            componentType:c.component_type,pricePerUnit:c.price_per_unit.toString(),
            stepSize:c.step_size,taxRate:settings.taxRate?.toFixed(4)??'0.0000',
            taxInclusive:settings.taxInclusive,unit:c.unit}))}))}});
    if(settings.chargingRatePerKwh!==null)listed.push({assignmentId:null,priority:32767,
      scope:settings.chargingRateSource,scopeId:null,
      tariff:{id:null,name:'Effective default charging rate',description:null,
        currency:settings.currency,tariffType:'ENERGY',priceKind:'UNIT_COMPONENTS',
        estimate:false,elements:[{sequence:1,restrictions:{},components:[{
          componentType:'ENERGY',pricePerUnit:settings.chargingRatePerKwh.toFixed(6),
          stepSize:1,taxRate:settings.taxRate?.toFixed(4)??'0.0000',
          taxInclusive:settings.taxInclusive,unit:'KWH'}]}]}});
    return listed;
  }

  async tariff(id: string) {
    const stations = await this.prisma.withPlatformTransaction((tx) => tx.$queryRaw<Array<{ id: string }>>`
      SELECT s.id FROM stations s
      LEFT JOIN tariff_assignments a ON a.organization_id=s.organization_id
        AND (a.station_id=s.id OR a.evse_id IN (SELECT id FROM evses WHERE station_id=s.id)
          OR a.connector_id IN (SELECT id FROM connectors WHERE station_id=s.id))
      LEFT JOIN organization_settings os ON os.organization_id=s.organization_id
      WHERE ev_public_station_visible(s.id) AND
        (a.tariff_id=${id}::uuid OR os.default_tariff_id=${id}::uuid)
      LIMIT 1
    `);
    if (stations[0]) {
      const found = (await this.tariffs(stations[0].id)).find((t) => t.tariff.id === id);
      if (found) return found;
    }
    throw new ApiException('TARIFF_NOT_FOUND', 'Tariff not found', 404);
  }

  async chargerStatus(id: string) {
    const device = await this.prisma.withAnonymousTransaction((tx) => tx.chargingDevice.findUnique({
      where: { id }, select: { id: true, station_id: true },
    }));
    if (!device) throw new ApiException('CHARGER_NOT_FOUND', 'Charger not found', 404);
    const devices = await this.chargers(device.station_id);
    const match = devices.find((d) => d.id === id);
    if (!match) throw new ApiException('CHARGER_NOT_FOUND', 'Charger not found', 404);
    return match;
  }

  async compatibility(userId: string, stationId: string, vehicleId: string) {
    const vehicle = await this.prisma.withRlsContext({ userId }, (tx) => tx.vehicle.findFirst({
      where: { id: vehicleId, user_id: userId, status: 'ACTIVE' },
      select: { vehicle_connectors: { select: { connector_standard: true, charging_type: true } } },
    }));
    if (!vehicle) throw new ApiException('VEHICLE_NOT_FOUND', 'Vehicle not found', 404);
    const devices = await this.chargers(stationId);
    const declared = vehicle.vehicle_connectors;
    return { vehicleId, stationId, basis: 'USER_DECLARED', verified: false,
      matches: devices.flatMap((d) => d.evses.flatMap((e) => e.connectors.filter((c) =>
        vehicleConnectorMatches(declared, { connector_standard: c.connectorStandard,
          power_type: c.powerType }))
        .map((c) => ({ connectorId: c.id, evseId: e.id, chargingDeviceId: d.id,
          connectorStandard: c.connectorStandard, status: c.status })))) };
  }

  async favorites(userId: string, page: number, limit: number) {
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const where = { user_id: userId, station: visible };
      const total = await tx.userFavoriteStation.count({ where });
      const rows = await tx.userFavoriteStation.findMany({ where,
          select: { station: { select: stationSummary } }, orderBy: { created_at: 'desc' },
          skip: (page - 1) * limit, take: limit });
      return paginated(rows.map((r) => summary(r.station)), page, limit, total);
    });
  }
  async addFavorite(userId: string, stationId: string) {
    await this.visibleStation(stationId);
    await this.prisma.withRlsContext({ userId }, (tx) => tx.userFavoriteStation.upsert({
      where: { user_id_station_id: { user_id: userId, station_id: stationId } },
      create: { user_id: userId, station_id: stationId }, update: {},
    }));
    return { stationId, isFavorite: true };
  }
  async removeFavorite(userId: string, stationId: string) {
    await this.prisma.withRlsContext({ userId }, (tx) => tx.userFavoriteStation.deleteMany({
      where: { user_id: userId, station_id: stationId },
    }));
    return { stationId, isFavorite: false };
  }
}
