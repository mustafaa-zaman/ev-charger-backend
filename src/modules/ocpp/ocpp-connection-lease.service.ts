import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';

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
      // Serialize generation allocation per device. A PostgreSQL transaction
      // ID does not reset when a released or reaped lease row is reinserted.
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(
        hashtextextended(${'ocpp-lease:'+deviceId},0))) AS locked`;
      // Ownership and the device projection change atomically. An unexpired
      // connection on another node is never displaced on a second upgrade.
      const acquired = await tx.$queryRaw<Array<{ epoch: bigint }>>`
        INSERT INTO ocpp_connection_leases
          (charging_device_id, owner_id, epoch, expires_at)
        VALUES (${deviceId}::uuid, ${this.ownerId}::uuid, txid_current(),
          clock_timestamp() + interval '30 seconds')
        ON CONFLICT (charging_device_id) DO UPDATE
        SET owner_id = EXCLUDED.owner_id,
            epoch = EXCLUDED.epoch,
            expires_at = clock_timestamp() + interval '30 seconds',
            updated_at = clock_timestamp()
        WHERE ocpp_connection_leases.expires_at <= clock_timestamp()
           OR ocpp_connection_leases.owner_id = EXCLUDED.owner_id
        RETURNING epoch
      `;
      if (acquired.length) {
        await tx.$executeRaw`
          UPDATE charging_devices SET connection_status='CONNECTED',
            last_connected_at=clock_timestamp(),updated_at=clock_timestamp(),
            vendor_configuration=vendor_configuration-'ocppConnectionTimeout'
          WHERE id=${deviceId}::uuid`;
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
            AND expires_at > clock_timestamp()
        ) AS valid
      `);
    return rows[0]?.valid === true && this.held.get(deviceId) === epoch;
  }

  async renew(deviceId: string, epoch: bigint): Promise<boolean> {
    return (await this.renewAuthorized(deviceId,epoch)).owned;
  }

  /** Verify the current credential and refresh the current epoch in one
   * checkout. No credential result is retained across checks. */
  async renewAuthorized(deviceId:string,epoch:bigint,
    verify?: (tx:Prisma.TransactionClient)=>Promise<boolean>):Promise<{authorized:boolean;owned:boolean}>{
    if (this.held.get(deviceId) !== epoch) return {authorized:true,owned:false};
    const result=await this.prisma.withPlatformTransaction(async tx=>{
      if(verify && !await verify(tx))return {authorized:false,owned:false};
      const rows=await tx.$queryRaw<Array<{ epoch: bigint }>>`
        WITH owned AS MATERIALIZED (
          SELECT charging_device_id, expires_at FROM ocpp_connection_leases
          WHERE charging_device_id = ${deviceId}::uuid
            AND owner_id = ${this.ownerId}::uuid AND epoch = ${epoch}
          FOR UPDATE
        )
        UPDATE ocpp_connection_leases l
           SET expires_at = clock_timestamp() + interval '30 seconds',
               updated_at = clock_timestamp()
          FROM owned
         WHERE l.charging_device_id = owned.charging_device_id
           AND l.owner_id = ${this.ownerId}::uuid AND l.epoch = ${epoch}
           AND owned.expires_at > clock_timestamp()
        RETURNING l.epoch
      `;
      return {authorized:true,owned:rows.length===1};
    });
    if(result.authorized && !result.owned && this.held.get(deviceId)===epoch)this.held.delete(deviceId);
    return {...result,owned:result.owned&&this.held.get(deviceId)===epoch};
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
    const stale = await this.prisma.withPlatformTransaction(async tx => {
      const expired = await tx.$queryRaw<Array<{
        charging_device_id: string; owner_id: string; epoch: bigint
      }>>`
        SELECT charging_device_id, owner_id, epoch FROM ocpp_connection_leases
        WHERE expires_at <= now() ORDER BY expires_at
        FOR UPDATE SKIP LOCKED LIMIT ${limit}
      `;
      for (const {charging_device_id: id} of expired) {
        await tx.$executeRaw`DELETE FROM ocpp_connection_leases
          WHERE charging_device_id = ${id}::uuid AND expires_at <= now()`;
        await tx.chargingDevice.update({
          where: { id }, data: { connection_status: 'DISCONNECTED' },
        });
      }
      return expired;
    });
    for (const {charging_device_id:id,owner_id,epoch} of stale) {
      if (owner_id===this.ownerId && this.held.get(id)===epoch) this.held.delete(id);
    }
    return stale.length;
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
