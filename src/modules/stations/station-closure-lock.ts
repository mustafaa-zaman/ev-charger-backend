import type { Prisma } from '../../generated/prisma/client.js';

export async function lockStationClosure(tx:Prisma.TransactionClient,stationId:string){
  await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(
    hashtextextended(${'station-closure:'+stationId},0))) AS locked`;
}
