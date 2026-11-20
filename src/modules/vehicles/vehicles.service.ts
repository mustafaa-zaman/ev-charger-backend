import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import type { CreateVehicleDto, UpdateVehicleDto, VehicleConnectorDto, VehicleListQueryDto } from './vehicles.dto.js';

const vehicleSelect = { id: true, brand: true, model: true, model_year: true,
  registration_number: true, nickname: true, battery_capacity_kwh: true,
  vehicle_image_url: true, is_default: true, created_at: true,
  vehicle_connectors: { select: { connector_standard: true, charging_type: true } },
} as const;
function response(vehicle: {
  id: string; brand: string; model: string; model_year: number | null;
  registration_number: string | null; nickname: string | null;
  battery_capacity_kwh: { toString(): string } | null; vehicle_image_url: string | null;
  is_default: boolean; created_at: Date;
  vehicle_connectors: { connector_standard: string; charging_type: string }[];
}) {
  return { id: vehicle.id, brand: vehicle.brand, model: vehicle.model,
    modelYear: vehicle.model_year, registrationNumber: vehicle.registration_number,
    nickname: vehicle.nickname, batteryCapacityKwh: vehicle.battery_capacity_kwh?.toString() ?? null,
    vehicleImageUrl: vehicle.vehicle_image_url, isDefault: vehicle.is_default,
    connectors: vehicle.vehicle_connectors.map((c) => ({ connectorStandard: c.connector_standard,
      chargingType: c.charging_type })), createdAt: vehicle.created_at };
}
function uniqueConnectors(connectors: VehicleConnectorDto[] | undefined) {
  if (connectors === undefined) return undefined;
  if (!Array.isArray(connectors) || connectors.some((c) => !c || typeof c.connectorStandard !== 'string')) {
    throw new ApiException('INVALID_VEHICLE_CONNECTORS', 'Invalid connector declaration', 400);
  }
  const values = connectors.map((c) => ({ connector_standard: c.connectorStandard.trim(), charging_type: c.chargingType }));
  if (values.some((c) => !c.connector_standard) ||
      new Set(values.map((c) => `${c.connector_standard}:${c.charging_type}`)).size !== values.length) {
    throw new ApiException('INVALID_VEHICLE_CONNECTORS', 'Duplicate or blank connector declaration', 400);
  }
  return values;
}
@Injectable()
export class VehiclesService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async list(userId: string, query: VehicleListQueryDto) {
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const where = { user_id: userId, status: 'ACTIVE' };
      const total = await tx.vehicle.count({ where });
      const rows = await tx.vehicle.findMany({ where, select: vehicleSelect,
          orderBy: [{ [query.sortBy === 'brand' ? 'brand' : 'created_at']: query.sortOrder }, { id: 'asc' }],
          skip: (query.page - 1) * query.limit, take: query.limit });
      return paginated(rows.map(response), query.page, query.limit, total);
    });
  }

  async get(userId: string, id: string) {
    const row = await this.prisma.withRlsContext({ userId }, (tx) => tx.vehicle.findFirst({
      where: { id, user_id: userId, status: 'ACTIVE' }, select: vehicleSelect,
    }));
    if (!row) throw new ApiException('VEHICLE_NOT_FOUND', 'Vehicle not found', 404);
    return response(row);
  }

  async create(userId: string, input: CreateVehicleDto) {
    const connectors = uniqueConnectors(input.connectors);
    if (!input.brand.trim() || !input.model.trim()) throw new ApiException('INVALID_VEHICLE', 'Brand and model are required', 400);
    const row = await this.prisma.withRlsContext({ userId }, (tx) => tx.vehicle.create({ data: {
      id: randomUUID(), user_id: userId, brand: input.brand.trim(), model: input.model.trim(),
      model_year: input.modelYear, registration_number: input.registrationNumber,
      nickname: input.nickname, battery_capacity_kwh: input.batteryCapacityKwh,
      vehicle_image_url: input.vehicleImageUrl, status: 'ACTIVE',
      ...(connectors ? { vehicle_connectors: { create: connectors } } : {}),
    }, select: vehicleSelect }));
    return response(row);
  }

  async update(userId: string, id: string, input: UpdateVehicleDto) {
    const connectors = uniqueConnectors(input.connectors);
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const current = await tx.vehicle.findFirst({ where: { id, user_id: userId, status: 'ACTIVE' }, select: { id: true } });
      if (!current) throw new ApiException('VEHICLE_NOT_FOUND', 'Vehicle not found', 404);
      if (input.brand !== undefined && !input.brand.trim() || input.model !== undefined && !input.model.trim()) {
        throw new ApiException('INVALID_VEHICLE', 'Brand and model cannot be blank', 400);
      }
      if (connectors) {
        await tx.vehicleConnector.deleteMany({ where: { vehicle_id: id } });
        if (connectors.length) await tx.vehicleConnector.createMany({ data: connectors.map((c) => ({ ...c, vehicle_id: id })) });
      }
      const row = await tx.vehicle.update({ where: { id }, data: {
        ...(input.brand !== undefined ? { brand: input.brand.trim() } : {}),
        ...(input.model !== undefined ? { model: input.model.trim() } : {}),
        ...(input.modelYear !== undefined ? { model_year: input.modelYear } : {}),
        ...(input.registrationNumber !== undefined ? { registration_number: input.registrationNumber } : {}),
        ...(input.nickname !== undefined ? { nickname: input.nickname } : {}),
        ...(input.batteryCapacityKwh !== undefined ? { battery_capacity_kwh: input.batteryCapacityKwh } : {}),
        ...(input.vehicleImageUrl !== undefined ? { vehicle_image_url: input.vehicleImageUrl } : {}),
      }, select: vehicleSelect });
      return response(row);
    });
  }

  async remove(userId: string, id: string) {
    await this.prisma.withRlsContext({ userId }, async (tx) => {
      const changed = await tx.vehicle.updateMany({ where: { id, user_id: userId, status: 'ACTIVE' },
        data: { status: 'INACTIVE', is_default: false } });
      if (!changed.count) throw new ApiException('VEHICLE_NOT_FOUND', 'Vehicle not found', 404);
    });
  }

  async setDefault(userId: string, id: string, isDefault: boolean) {
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 3))) lock_row`;
      const current = await tx.vehicle.findFirst({ where: { id, user_id: userId, status: 'ACTIVE' }, select: { id: true } });
      if (!current) throw new ApiException('VEHICLE_NOT_FOUND', 'Vehicle not found', 404);
      if (isDefault) await tx.vehicle.updateMany({ where: { user_id: userId, status: 'ACTIVE', is_default: true }, data: { is_default: false } });
      const row = await tx.vehicle.update({ where: { id }, data: { is_default: isDefault }, select: vehicleSelect });
      return response(row);
    });
  }
}
