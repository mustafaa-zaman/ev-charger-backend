import type { Prisma } from '../../generated/prisma/client.js';

/** Serializes device admission, physical booking and credential state changes. */
export async function lockDeviceLifecycle(tx:Prisma.TransactionClient,deviceId:string):Promise<void>{
  await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(
    hashtextextended(${'device-lifecycle:'+deviceId},0))) AS locked`;
}
