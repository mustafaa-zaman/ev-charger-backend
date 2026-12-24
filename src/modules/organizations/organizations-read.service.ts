import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import type { Prisma as PrismaType } from '../../generated/prisma/client.js';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { OrganizationAccess, OrganizationPermission } from '../../database/organization-permissions.js';
import { organizationBillingSettings } from '../charging/billing-settings.js';
import { effectiveReservationPolicy } from '../reservations/reservations.service.js';
import { connectorStatus, deviceStatus } from '../admin/admin-read.service.js';
import type { OrganizationListQueryDto, OrganizationReportQueryDto } from './organizations.dto.js';

type Tx = PrismaType.TransactionClient;
const missing = () => new ApiException('ORGANIZATION_RESOURCE_NOT_FOUND', 'Record not found', 404);
const page = (q: OrganizationListQueryDto) => ({ skip: (q.page - 1) * q.limit, take: q.limit });
const order = [{ created_at: 'desc' as const }, { id: 'asc' as const }];
const stationFilter = (access: OrganizationAccess) => access.stationIds
  ? { station_id: { in: access.stationIds } } : {};
const stationAllowed = (access: OrganizationAccess, id: string) =>
  access.stationIds === null || access.stationIds.includes(id);
const scopedStation = (access: OrganizationAccess, id: string) => {
  if (!stationAllowed(access, id)) throw missing();
};
function window(q: OrganizationReportQueryDto) {
  const from = q.from ? new Date(q.from) : null;
  const to = q.to ? new Date(q.to) : null;
  if (Boolean(from) !== Boolean(to) || from && to &&
    (to <= from || to.getTime() - from.getTime() > 366 * 86_400_000))
    throw new ApiException('INVALID_REPORT_WINDOW', 'Invalid report time range', 400);
  return { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) };
}

@Injectable()
export class OrganizationsReadService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}
  private run<T>(actor: string, org: string, permission: OrganizationPermission,
    work: (tx: Tx, access: OrganizationAccess) => Promise<T>) {
    return this.prisma.withOrganizationTransaction(actor, org, permission, work);
  }
  profile(actor: string, org: string) {
    return this.run(actor, org, 'org.profile.read', async (tx, access) => {
      const row = await tx.organization.findFirst({ where: { id: org }, select: {
        id: true, name: true, slug: true, country_code: true, default_currency: true,
        default_timezone: true, support_email: true, support_phone_e164: true,
        logo_url: true, status: true,
        organization_setting: { select: { branding_settings: true } },
      } });
      if (!row) throw missing();
      return { id: row.id, name: row.name, slug: row.slug, countryCode: row.country_code,
        currency: row.default_currency, timezone: row.default_timezone,
        supportEmail: row.support_email, supportPhoneE164: row.support_phone_e164,
        logoUrl: row.logo_url,
        brandColor: row.organization_setting?.branding_settings &&
          typeof row.organization_setting.branding_settings === 'object' &&
          !Array.isArray(row.organization_setting.branding_settings)
          ? String(row.organization_setting.branding_settings.primaryColor ?? '') || null : null,
        status: row.status, role: access.role,
        accessScope: access.accessScope };
    });
  }
  billing(actor: string, org: string) {
    return this.run(actor, org, 'org.billing.read', async tx => {
      const value = await organizationBillingSettings(tx, org);
      return { organizationId: org, countryCode: value.countryCode, currency: value.currency,
        defaultTariffId: value.defaultTariffId,
        chargingRatePerKwh: value.chargingRatePerKwh?.toFixed(6) ?? null,
        chargingRateSource: value.chargingRateSource,
        deferredBillingEnabled: value.deferredBillingEnabled,
        billingSource: value.billingSource,
        reservationEnabled: value.reservationEnabled,
        reservationEnabledSource: value.reservationEnabledSource,
        reservationRequired: value.reservationRequired,
        reservationRequiredSource: value.reservationRequiredSource,
        reservationFee: value.reservationFee?.toFixed(6) ?? null,
        reservationFeeSource: value.reservationFeeSource,
        cancellationFee: value.cancellationFee?.toFixed(6) ?? null,
        cancellationFeeSource: value.cancellationFeeSource,
        taxRate: value.taxRate?.toFixed(4) ?? null,
        taxRateSource: value.taxRateSource,
        taxInclusive: value.taxInclusive,
        taxInclusiveSource: value.taxInclusiveSource };
    });
  }
  dashboard(actor: string, org: string) {
    return this.run(actor, org, 'org.dashboard.read', async (tx, access) => {
      const stations = await tx.station.count({ where: { organization_id: org,
        ...(access.stationIds ? { id: { in: access.stationIds } } : {}) } });
      const chargers = await tx.chargingDevice.count({ where: { organization_id: org,
        ...stationFilter(access) } });
      const activeSessions = await tx.chargingSession.count({ where: { organization_id: org,
        ...stationFilter(access), status: { in: ['START_REQUESTED', 'CHARGING', 'STOP_REQUESTED'] } } });
      const recent = await tx.chargingSession.findMany({ where: { organization_id: org,
        ...stationFilter(access) }, take: 5, orderBy: order,
        select: { id: true, station_id: true, status: true, created_at: true } });
      const financeGranted = access.role === 'OWNER' && Boolean((await tx.$queryRaw<Array<{ allowed: boolean }>>`
        SELECT true AS allowed FROM organization_members m
        JOIN role_permissions rp ON rp.role_id = m.role_id
        JOIN permissions p ON p.id = rp.permission_id
        WHERE m.id = ${access.memberId}::uuid AND m.organization_id = ${org}::uuid
          AND m.status = 'ACTIVE' AND p.key = 'org.reports.finance.read'
        FOR SHARE OF m, rp, p
      `)[0]);
      return { stations, chargers, activeSessions,
        recentSessions: recent.map(r => ({ id: r.id, stationId: r.station_id,
          status: r.status, createdAt: r.created_at })),
        finance: financeGranted ? await this.finance(tx, org) : null };
    });
  }
  members(actor: string, org: string, q: OrganizationListQueryDto) {
    return this.run(actor, org, 'org.staff.read', async tx => {
      const where = { organization_id: org };
      const total = await tx.organizationMember.count({ where });
      const rows = await tx.organizationMember.findMany({ where, ...page(q), orderBy: order,
          select: { id: true, user_id: true, status: true, access_scope: true,
            role: { select: { key: true } },
            user: { select: { first_name: true, last_name: true } },
            station_staff_assignments: { select: { station_id: true } } } });
      return paginated(rows.map(r => ({ id: r.id, userId: r.user_id,
        name: [r.user.first_name, r.user.last_name].filter(Boolean).join(' '),
        status: r.status, role: r.role.key, accessScope: r.access_scope,
        stationIds: r.station_staff_assignments.map(s => s.station_id) })),
      q.page, q.limit, total);
    });
  }
  roles(actor: string, org: string) {
    return this.run(actor, org, 'org.staff.read', async tx => {
      const rows = await tx.role.findMany({ where: { organization_id: org,
        scope: 'ORGANIZATION', is_system: true },
      select: { id: true, key: true, name: true,
        role_permissions: { select: { permission: { select: { key: true } } } } },
      orderBy: { key: 'asc' } });
      return rows.map(r => ({ id: r.id, key: r.key, name: r.name,
        permissions: r.role_permissions.map(p => p.permission.key).sort() }));
    });
  }
  stations(actor: string, org: string, q: OrganizationListQueryDto) {
    return this.run(actor, org, 'org.stations.read', async (tx, access) => {
      const where = { organization_id: org,
        ...(access.stationIds ? { id: { in: access.stationIds } } : {}) };
      const total = await tx.station.count({ where });
      const rows = await tx.station.findMany({ where, ...page(q), orderBy: order,
          select: { id: true, name: true, city: true, country_code: true,
            timezone: true, status: true, is_public: true, created_at: true } });
      return paginated(rows.map(r => ({ id: r.id, name: r.name, city: r.city,
        countryCode: r.country_code, timezone: r.timezone, status: r.status,
        isPublic: r.is_public, createdAt: r.created_at })), q.page, q.limit, total);
    });
  }
  station(actor: string, org: string, id: string) {
    return this.run(actor, org, 'org.stations.read', async (tx, access) => {
      scopedStation(access, id);
      const row = await tx.station.findFirst({ where: { id, organization_id: org },
        select: { id: true, organization_id:true,name: true, description: true, address_line_1: true,
          city: true, country_code: true,latitude:true,longitude:true,timezone: true, status: true,
          opening_type: true, is_public: true,
          station_operating_hours: { orderBy: { day_of_week: 'asc' },
            select: { id:true,day_of_week: true, opens_at: true, closes_at: true,
              is_closed: true, valid_from: true, valid_until: true } },
          station_closures: { orderBy: { starts_at: 'desc' }, take: 100,
            select: { id: true, starts_at: true, ends_at: true, reason: true,
              created_at:true,updated_at:true } },
          charging_devices:{select:{id:true,manufacturer:true,model:true,
            connection_status:true,last_heartbeat_at:true,
            evses:{select:{id:true,evse_numeric_id:true,status:true,
              connectors:{select:{id:true,connector_number:true,connector_standard:true,
                power_type:true,max_power_kw:true,current_status:true,last_status_at:true}}}}}},
        } });
      if (!row) throw missing();
      const policy = await effectiveReservationPolicy(tx, org, id);
      return { id: row.id,organizationId:row.organization_id,name: row.name, description: row.description,
        addressLine1: row.address_line_1, city: row.city, countryCode: row.country_code,
        latitude:row.latitude,longitude:row.longitude,
        timezone: row.timezone, status: row.status, openingType: row.opening_type,
        isPublic: row.is_public,
        hours:row.station_operating_hours.map(h=>({...h,
          dayOfWeek:h.day_of_week,opensAt:h.opens_at,closesAt:h.closes_at,
          isClosed:h.is_closed,validFrom:h.valid_from,validUntil:h.valid_until})),
        closures:row.station_closures.map(c=>({...c,startsAt:c.starts_at,
          endsAt:c.ends_at,createdAt:c.created_at,updatedAt:c.updated_at})),
        chargers:row.charging_devices.map(d=>({id:d.id,manufacturer:d.manufacturer,
          model:d.model,connectionStatus:deviceStatus(d),
          evses:d.evses.map(e=>({id:e.id,evseNumericId:e.evse_numeric_id,
            status:deviceStatus(d)==='CONNECTED'?e.status:'UNKNOWN',
            connectors:e.connectors.map(c=>({id:c.id,connectorNumber:c.connector_number,
              standard:c.connector_standard,powerType:c.power_type,
              maxPowerKw:c.max_power_kw?.toFixed(4)??null,
              status:connectorStatus(c,deviceStatus(d)==='CONNECTED')}))}))})),
        reservationPolicy: policy ? { enabled: policy.enabled,
          reservationRequired: policy.reservation_required,
          slotMinutes: policy.slot_minutes, currency: policy.currency,
          reservationFee: policy.reservation_fee.toFixed(6) } : null };
    });
  }
  chargers(actor: string, org: string, q: OrganizationListQueryDto) {
    return this.run(actor, org, 'org.chargers.read', async (tx, access) => {
      const where = { organization_id: org, ...stationFilter(access) };
      const total = await tx.chargingDevice.count({ where });
      const rows = await tx.chargingDevice.findMany({ where, ...page(q), orderBy: order,
          select: { id: true, station_id: true, manufacturer: true, model: true,
            protocol_version: true, connection_status: true, last_heartbeat_at: true,
            commissioned_at: true } });
      return paginated(rows.map(r => ({ id: r.id, stationId: r.station_id,
        manufacturer: r.manufacturer, model: r.model,
        protocolVersion: r.protocol_version, connectionStatus: deviceStatus(r),
        lastHeartbeatAt: r.last_heartbeat_at, commissionedAt: r.commissioned_at })),
      q.page, q.limit, total);
    });
  }
  chargerStatus(actor: string, org: string, id: string) {
    return this.run(actor, org, 'org.chargers.read', async (tx, access) => {
      const row = await tx.chargingDevice.findFirst({ where: { id,
        organization_id: org, ...stationFilter(access) }, select: { id: true,
        station_id: true, protocol_version: true, connection_status: true,
        last_heartbeat_at: true, commissioned_at: true,
        evses: { select: { id: true, evse_uid: true, status: true,
          connectors: { select: { id: true, connector_number: true, current_status: true,
            last_status_at: true,
            connector_standard: true } } } } } });
      if (!row) throw missing();
      const fresh = deviceStatus(row) === 'CONNECTED';
      return { id: row.id, stationId: row.station_id,
        protocolVersion: row.protocol_version, connectionStatus: fresh ? 'CONNECTED' : 'UNKNOWN',
        lastHeartbeatAt: row.last_heartbeat_at, commissionedAt: row.commissioned_at,
        evses: row.evses.map(e => ({ id: e.id, evseUid: e.evse_uid,
          status: fresh ? e.status : 'UNKNOWN', connectors: e.connectors.map(c => ({ id: c.id,
            number: c.connector_number, status: connectorStatus(c, fresh),
            standard: c.connector_standard })) })) };
    });
  }
  private async tariffIds(tx: Tx, org: string, access: OrganizationAccess) {
    if (!access.stationIds) return null;
    if (access.stationIds.length === 0) return [];
    const rows = await tx.tariffAssignment.findMany({ where: { organization_id: org,
        OR: [{ station_id: { in: access.stationIds } },
          { evse: { station_id: { in: access.stationIds } } },
          { connector: { station_id: { in: access.stationIds } } },
          { station_id: null, evse_id: null, connector_id: null }] },
        select: { tariff_id: true } });
    const settings = await tx.organizationSetting.findUnique({ where: { organization_id: org },
      select: { default_tariff_id: true } });
    return [...new Set([...rows.map(r => r.tariff_id),
      ...(settings?.default_tariff_id ? [settings.default_tariff_id] : [])])];
  }
  tariffs(actor: string, org: string, q: OrganizationListQueryDto) {
    return this.run(actor, org, 'org.tariffs.read', async (tx, access) => {
      const ids = await this.tariffIds(tx, org, access);
      const where = { organization_id: org, ...(ids ? { id: { in: ids } } : {}) };
      const total = await tx.tariff.count({ where });
      const rows = await tx.tariff.findMany({ where, ...page(q), orderBy: order,
          select: { id: true, name: true, currency: true, status: true,
            is_public: true, valid_from: true, valid_to: true } });
      return paginated(rows.map(r => ({ id: r.id, name: r.name, currency: r.currency,
        status: r.status, isPublic: r.is_public,
        validFrom: r.valid_from, validTo: r.valid_to })), q.page, q.limit, total);
    });
  }
  tariff(actor: string, org: string, id: string) {
    return this.run(actor, org, 'org.tariffs.read', async (tx, access) => {
      const ids = await this.tariffIds(tx, org, access);
      if (ids && !ids.includes(id)) throw missing();
      const row = await tx.tariff.findFirst({ where: { id, organization_id: org },
        select: { id: true, name: true, description: true, currency: true,
          status: true, is_public: true, valid_from: true, valid_to: true,
          tariff_elements: { orderBy: { sequence: 'asc' }, select: { sequence: true,
            restrictions: true, tariff_price_components: { select: { component_type: true,
              price_per_unit: true, step_size: true, tax_rate: true, unit: true } } } } } });
      if (!row) throw missing();
      return { id: row.id, name: row.name, description: row.description,
        currency: row.currency, status: row.status, isPublic: row.is_public,
        validFrom: row.valid_from, validTo: row.valid_to,
        elements: row.tariff_elements.map(e => ({ sequence: e.sequence,
          restrictions: e.restrictions, components: e.tariff_price_components.map(c => ({
            type: c.component_type, unit: c.unit, pricePerUnit: c.price_per_unit.toFixed(6),
            stepSize: c.step_size, taxRate: c.tax_rate?.toFixed(4) ?? null })) })) };
    });
  }
  tariffAssignments(actor: string, org: string, q: OrganizationListQueryDto) {
    return this.run(actor, org, 'org.tariffs.read', async (tx, access) => {
      const ids = await this.tariffIds(tx, org, access);
      const where = { organization_id: org, ...(ids ? { tariff_id: { in: ids },
        OR: [{ station_id: { in: access.stationIds ?? [] } },
          { evse: { station_id: { in: access.stationIds ?? [] } } },
          { connector: { station_id: { in: access.stationIds ?? [] } } },
          { station_id: null, evse_id: null, connector_id: null }] } : {}) };
      const total = await tx.tariffAssignment.count({ where });
      const rows = await tx.tariffAssignment.findMany({ where, ...page(q), orderBy: order,
          select: { id: true, tariff_id: true, station_id: true, evse_id: true,
            connector_id: true, priority: true, valid_from: true, valid_to: true } });
      return paginated(rows.map(r => ({ id: r.id, tariffId: r.tariff_id,
        stationId: r.station_id, evseId: r.evse_id, connectorId: r.connector_id,
        priority: r.priority, validFrom: r.valid_from, validTo: r.valid_to })),
      q.page, q.limit, total);
    });
  }
  reservations(actor: string, org: string, q: OrganizationListQueryDto) {
    return this.run(actor, org, 'org.reservations.read', async (tx, access) => {
      const where = { organization_id: org, ...stationFilter(access) };
      const total = await tx.reservation.count({ where });
      const rows = await tx.reservation.findMany({ where, ...page(q), orderBy: order,
          select: { id: true, station_id: true, evse_id: true, status: true,
            starts_at: true, ends_at: true, reservation_fee: true,
            currency: true, created_at: true } });
      return paginated(rows.map(r => ({ id: r.id, stationId: r.station_id,
        evseId: r.evse_id, status: r.status, startsAt: r.starts_at,
        endsAt: r.ends_at, reservationFee: r.reservation_fee.toFixed(6),
        currency: r.currency, createdAt: r.created_at })), q.page, q.limit, total);
    });
  }
  reservation(actor: string, org: string, id: string) {
    return this.run(actor, org, 'org.reservations.read', async (tx, access) => {
      const row = await tx.reservation.findFirst({ where: { id,
        organization_id: org, ...stationFilter(access) }, select: { id: true,
        station_id: true, evse_id: true, connector_id: true, status: true,
        starts_at: true, ends_at: true, reservation_fee: true,
        currency: true, created_at: true } });
      if (!row) throw missing();
      return { id: row.id, stationId: row.station_id, evseId: row.evse_id,
        connectorId: row.connector_id, status: row.status, startsAt: row.starts_at,
        endsAt: row.ends_at, reservationFee: row.reservation_fee.toFixed(6),
        currency: row.currency, createdAt: row.created_at };
    });
  }
  sessions(actor: string, org: string, q: OrganizationListQueryDto) {
    return this.run(actor, org, 'org.sessions.read', async (tx, access) => {
      const where = { organization_id: org, ...stationFilter(access) };
      const total = await tx.chargingSession.count({ where });
      const rows = await tx.chargingSession.findMany({ where, ...page(q), orderBy: order,
          select: { id: true, station_id: true, evse_id: true,
            connector_id: true, status: true, energy_kwh: true, started_at: true,
            stopped_at: true, created_at: true } });
      return paginated(rows.map(r => ({ id: r.id, stationId: r.station_id,
        evseId: r.evse_id, connectorId: r.connector_id, status: r.status,
        energyKwh: r.energy_kwh?.toString() ?? null,
        startedAt: r.started_at, stoppedAt: r.stopped_at, createdAt: r.created_at })),
      q.page, q.limit, total);
    });
  }
  session(actor: string, org: string, id: string) {
    return this.run(actor, org, 'org.sessions.read', async (tx, access) => {
      const row = await tx.chargingSession.findFirst({ where: { id,
        organization_id: org, ...stationFilter(access) }, select: { id: true,
        station_id: true, evse_id: true, connector_id: true, status: true,
        energy_kwh: true, duration_seconds: true, started_at: true,
        stopped_at: true, created_at: true } });
      if (!row) throw missing();
      return { id: row.id, stationId: row.station_id, evseId: row.evse_id,
        connectorId: row.connector_id, status: row.status,
        energyKwh: row.energy_kwh?.toString() ?? null,
        durationSeconds: row.duration_seconds?.toString() ?? null,
        startedAt: row.started_at, stoppedAt: row.stopped_at,
        createdAt: row.created_at };
    });
  }
  invoices(actor: string, org: string, q: OrganizationListQueryDto) {
    return this.run(actor, org, 'org.invoices.read', async tx => {
      const where = { organization_id: org };
      const total = await tx.invoice.count({ where });
      const rows = await tx.invoice.findMany({ where, ...page(q), orderBy: order,
          select: { id: true, invoice_number: true, status: true,
            currency: true, grand_total: true, tax_total: true, issued_at: true,
            charging_session_id: true, reservation_id: true } });
      return paginated(rows.map(r => ({ id: r.id, invoiceNumber: r.invoice_number,
        status: r.status, currency: r.currency,
        grandTotal: r.grand_total.toFixed(6), taxTotal: r.tax_total.toFixed(6),
        issuedAt: r.issued_at, chargingSessionId: r.charging_session_id,
        reservationId: r.reservation_id })), q.page, q.limit, total);
    });
  }
  invoice(actor: string, org: string, id: string) {
    return this.run(actor, org, 'org.invoices.read', async tx => {
      const row = await tx.invoice.findFirst({ where: { id, organization_id: org },
        select: { id: true, invoice_number: true, status: true, currency: true,
          subtotal: true, tax_total: true, discount_total: true, grand_total: true,
          issued_at: true, due_at: true, charging_session_id: true,
          reservation_id: true,
          invoice_settlements: { select: { amount_applied: true } },
          credit_notes: { select: { amount: true } } } });
      if (!row) throw missing();
      const collected = row.invoice_settlements.reduce((sum, s) =>
        sum.plus(s.amount_applied), new Prisma.Decimal(0));
      const credited = row.credit_notes.reduce((sum, c) =>
        sum.plus(c.amount), new Prisma.Decimal(0));
      return { id: row.id, invoiceNumber: row.invoice_number, status: row.status,
        currency: row.currency, subtotal: row.subtotal.toFixed(6),
        taxTotal: row.tax_total.toFixed(6), discountTotal: row.discount_total.toFixed(6),
        grandTotal: row.grand_total.toFixed(6), collected: collected.toFixed(6),
        credited: credited.toFixed(6),
        outstanding: row.grand_total.minus(collected).minus(credited).toFixed(6),
        issuedAt: row.issued_at, dueAt: row.due_at,
        chargingSessionId: row.charging_session_id, reservationId: row.reservation_id };
    });
  }
  reportCharging(actor: string, org: string, q: OrganizationReportQueryDto) {
    return this.run(actor, org, 'org.reports.operations.read', async (tx, access) => {
      const rows = await tx.chargingSession.groupBy({ by: ['status'],
        where: { organization_id: org, ...stationFilter(access),
          ...(q.from || q.to ? { created_at: window(q) } : {}) },
        _count: { _all: true }, _sum: { energy_kwh: true },
        orderBy: { status: 'asc' } });
      return rows.map(r => ({ status: r.status, sessions: r._count._all,
        energyKwh: r._sum.energy_kwh?.toFixed(6) ?? '0.000000' }));
    });
  }
  reportStations(actor: string, org: string) {
    return this.run(actor, org, 'org.reports.operations.read', async (tx, access) => {
      const rows = await tx.station.groupBy({ by: ['status'],
        where: { organization_id: org,
          ...(access.stationIds ? { id: { in: access.stationIds } } : {}) },
        _count: { _all: true }, orderBy: { status: 'asc' } });
      return rows.map(r => ({ status: r.status, stations: r._count._all }));
    });
  }
  private async finance(tx: Tx, org: string, q?: OrganizationReportQueryDto) {
    const where = { organization_id: org,
      status: { in: ['ISSUED', 'PARTIALLY_PAID', 'PAID', 'CREDITED'] },
      ...(q?.from || q?.to ? { issued_at: window(q) } : {}) };
    const invoices = await tx.invoice.groupBy({ by: ['currency'], where,
      _sum: { grand_total: true } });
    const settlements = await tx.invoiceSettlement.groupBy({ by: ['currency'],
      where: { invoice: where }, _sum: { amount_applied: true } });
    const credits = await tx.creditNote.groupBy({ by: ['currency'],
      where: { invoice: where }, _sum: { amount: true } });
    const zero = new Prisma.Decimal(0);
    return invoices.map(row => {
      const invoiced = row._sum.grand_total ?? zero;
      const collected = settlements.find(s => s.currency === row.currency)?._sum.amount_applied ?? zero;
      const credited = credits.find(c => c.currency === row.currency)?._sum.amount ?? zero;
      return { currency: row.currency, invoiced: invoiced.toFixed(6),
        collected: collected.toFixed(6), credited: credited.toFixed(6),
        outstanding: invoiced.minus(collected).minus(credited).toFixed(6) };
    }).sort((a, b) => a.currency.localeCompare(b.currency));
  }
  reportRevenue(actor: string, org: string, q: OrganizationReportQueryDto) {
    return this.run(actor, org, 'org.reports.finance.read', tx => this.finance(tx, org, q));
  }
}
