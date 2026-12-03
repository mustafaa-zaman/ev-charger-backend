import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';

const LEASE_SECONDS = 30;

@Injectable()
export class OcppConnectionLeaseService {
  private readonly ownerId = randomUUID();
  private readonly held = new Map<string, bigint>();

  constructor(private readonly prisma: PrismaService) {}

  async assertReady(): Promise<void> {
    const rows=await this.prisma.withPlatformTransaction(tx=>tx.$queryRaw<Array<{ready:boolean}>>`
      SELECT to_regclass('public.ocpp_connection_leases') IS NOT NULL AS ready`);
    if (rows[0]?.ready !== true) throw new Error('OCPP connection lease table is unavailable');
  }

  async acquire(deviceId: string): Promise<bigint | null> {
    const rows = await this.prisma.withPlatformTransaction(async (tx) => {
      // Ownership and the device projection change atomically. An unexpired
      // connection on another node is never displaced on a second upgrade.
      const acquired = await tx.$queryRaw<Array<{ epoch: bigint }>>`
        INSERT INTO ocpp_connection_leases
          (charging_device_id, owner_id, epoch, expires_at)
        VALUES (${deviceId}::uuid, ${this.ownerId}::uuid, 1, now() + interval '30 seconds')
        ON CONFLICT (charging_device_id) DO UPDATE
        SET owner_id = EXCLUDED.owner_id,
            epoch = ocpp_connection_leases.epoch + 1,
            expires_at = EXCLUDED.expires_at, updated_at = now()
        WHERE ocpp_connection_leases.expires_at < now()
           OR ocpp_connection_leases.owner_id = EXCLUDED.owner_id
        RETURNING epoch
      `;
      if (acquired.length) {
        await tx.chargingDevice.update({
          where: { id: deviceId },
          data: { connection_status: 'CONNECTED', last_connected_at: new Date() },
        });
      }
      return acquired;
    });
    const epoch = rows[0]?.epoch ?? null;
    if (epoch !== null && (this.held.get(deviceId) ?? 0n) < epoch) {
      this.held.set(deviceId, epoch);
    }
    return epoch;
  }

  hasLocalLease(deviceId: string): boolean {
    return this.held.has(deviceId);
  }

  localDeviceIds(): string[] { return [...this.held.keys()]; }

  localEpoch(deviceId: string): bigint | undefined {
    return this.held.get(deviceId);
  }

  async valid(deviceId: string, epoch: bigint): Promise<boolean> {
    if (this.held.get(deviceId) !== epoch) return false;
    const rows = await this.prisma.withPlatformTransaction((tx) =>
      tx.$queryRaw<Array<{ valid: boolean }>>`
        SELECT EXISTS (
          SELECT 1 FROM ocpp_connection_leases
          WHERE charging_device_id = ${deviceId}::uuid
            AND owner_id = ${this.ownerId}::uuid
            AND epoch = ${epoch}
            AND expires_at > now()
        ) AS valid
      `);
    return rows[0]?.valid === true && this.held.get(deviceId) === epoch;
  }

  async renew(deviceId: string, epoch: bigint): Promise<boolean> {
    if (this.held.get(deviceId) !== epoch) return false;
    const rows = await this.prisma.withPlatformTransaction((tx) =>
      tx.$queryRaw<Array<{ epoch: bigint }>>`
        UPDATE ocpp_connection_leases
           SET expires_at = now() + interval '30 seconds', updated_at = now()
         WHERE charging_device_id = ${deviceId}::uuid
           AND owner_id = ${this.ownerId}::uuid
           AND epoch = ${epoch} AND expires_at > now()
        RETURNING epoch
      `);
    if (rows.length === 0 && this.held.get(deviceId) === epoch) this.held.delete(deviceId);
    return rows.length === 1;
  }

  async release(deviceId: string, epoch: bigint): Promise<boolean> {
    if (this.held.get(deviceId) === epoch) this.held.delete(deviceId);
    return this.prisma.withPlatformTransaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ charging_device_id: string }>>`
        DELETE FROM ocpp_connection_leases
        WHERE charging_device_id = ${deviceId}::uuid
          AND owner_id = ${this.ownerId}::uuid AND epoch = ${epoch}
        RETURNING charging_device_id
      `;
      if (rows.length) {
        await tx.chargingDevice.update({
          where: { id: deviceId },
          data: { connection_status: 'DISCONNECTED' },
        });
      }
      return rows.length === 1;
    });
  }

  /**
   * Repair stale CONNECTED projections after a process dies. Row locks ensure
   * a fresh owner cannot acquire the charger between deletion and projection
   * update, and active owners are never reaped.
   */
  async reapExpired(limit = 100): Promise<number> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new RangeError('Lease cleanup batch size must be 1-200');
    }
    return this.prisma.withPlatformTransaction(async tx => {
      const stale = await tx.$queryRaw<Array<{ charging_device_id: string }>>`
        SELECT charging_device_id FROM ocpp_connection_leases
        WHERE expires_at <= now() ORDER BY expires_at
        FOR UPDATE SKIP LOCKED LIMIT ${limit}
      `;
      if (!stale.length) return 0;
      for (const {charging_device_id: id} of stale) {
        await tx.$executeRaw`DELETE FROM ocpp_connection_leases
          WHERE charging_device_id = ${id}::uuid AND expires_at <= now()`;
        await tx.chargingDevice.update({
          where: { id }, data: { connection_status: 'DISCONNECTED' },
        });
        this.held.delete(id);
      }
      return stale.length;
    });
  }

  ttlSeconds(): number { return LEASE_SECONDS; }

  async inspect(): Promise<{ active: number; local: number; expired: number }> {
    const rows = await this.prisma.withPlatformTransaction((tx) =>
      tx.$queryRaw<Array<{ active: bigint; expired: bigint }>>`
        SELECT count(*) FILTER (WHERE expires_at > now()) AS active,
               count(*) FILTER (WHERE expires_at <= now()) AS expired
        FROM ocpp_connection_leases
      `);
    return { active: Number(rows[0]?.active ?? 0n),
      expired: Number(rows[0]?.expired ?? 0n), local: this.held.size };
  }
}
