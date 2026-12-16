import type { Prisma } from '../../generated/prisma/client.js';

export class StaleOcppConnectionError extends Error {}

/** Lock the owning epoch for the duration of a socket-originated write.
 * Internal replay of already persisted evidence has no socket epoch. */
export async function fenceOcppEvidence(tx:Prisma.TransactionClient,
  deviceId:string,epoch?:bigint):Promise<void>{
  if(epoch===undefined)return;
  const rows=await tx.$queryRaw<Array<{active:boolean}>>`
    WITH owned AS MATERIALIZED (
      SELECT expires_at FROM ocpp_connection_leases
      WHERE charging_device_id=${deviceId}::uuid AND epoch=${epoch} FOR SHARE
    )
    SELECT expires_at>clock_timestamp() AS active FROM owned`;
  if(rows[0]?.active!==true)throw new StaleOcppConnectionError('Charger connection lease changed');
}

/** Serializes device admission, physical booking and credential state changes. */
export async function lockDeviceLifecycle(tx:Prisma.TransactionClient,deviceId:string):Promise<void>{
  await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(
    hashtextextended(${'device-lifecycle:'+deviceId},0))) AS locked`;
}

/** Serializes a lease acquisition with decisions that read the current epoch. */
export async function lockLeaseGeneration(tx:Prisma.TransactionClient,deviceId:string):Promise<void>{
  await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(
    hashtextextended(${'ocpp-lease:'+deviceId},0))) AS locked`;
}
