import type { Prisma } from '../../generated/prisma/client.js';

export async function lockStationClosure(tx:Prisma.TransactionClient,stationId:string,
  mode:'SHARED'|'EXCLUSIVE'='EXCLUSIVE'){
  if(mode==='SHARED'){
    await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock_shared(
      hashtextextended(${'station-closure:'+stationId},0))) AS locked`;
  }else{
    await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(
      hashtextextended(${'station-closure:'+stationId},0))) AS locked`;
  }
}
