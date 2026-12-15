// Run after verify-database.mjs against its disposable database.
import 'dotenv/config';
import assert from 'node:assert/strict';
import pg from 'pg';

if (!/^ev_charger_review_verify(?:_[a-z0-9]+)?$/.test(process.env.DB_VERIFY_DATABASE ?? '')) {
  throw new Error('Use the disposable verification database');
}
const migrationUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl = new URL(process.env.DATABASE_URL!);
migrationUrl.pathname = appUrl.pathname = `/${process.env.DB_VERIFY_DATABASE}`;
const owner = new pg.Client({ connectionString: migrationUrl.toString() });
await owner.connect();
const organizations = await owner.query<{ id: string; slug: string; user_id: string }>(
  `SELECT o.id,o.slug,m.user_id FROM organizations o
   LEFT JOIN organization_members m ON m.organization_id=o.id
   WHERE o.slug IN ('review-a','review-b')`,
);
await owner.end();
const orgA = organizations.rows.find((row) => row.slug === 'review-a')?.id;
const orgB = organizations.rows.find((row) => row.slug === 'review-b')?.id;
const userId = organizations.rows.find((row) => row.slug === 'review-a')?.user_id;
assert.ok(orgA && orgB && userId);

process.env.DATABASE_URL = appUrl.toString();
const { PrismaService } = await import('../src/database/prisma.service.js');
const service = new PrismaService();
try {
  const count = (organizationId?: string) => service.withRlsContext(
    { userId, organizationId },
    async (tx) => Number((await tx.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM stations`)[0]?.n),
  );
  assert.equal(await count(), 1);
  assert.equal(await count(orgA), 2);
  await assert.rejects(count(orgB), /Active organization membership required/);
  assert.equal(await count(), 1);
  await assert.rejects(count('invalid-id'), /Invalid organization ID/);
  await assert.rejects(service.withRlsContext({ userId: 'invalid-id' }, async () => 0), /Invalid user ID/);
  const scopes=await Promise.all(Array.from({length:20},(_,index)=>
    index%2===0?service.withPlatformTransaction(async tx=>
      (await tx.$queryRaw<Array<{ admin:string; user_id:string; org_id:string }>>`
        SELECT current_setting('app.is_platform_admin') AS admin,
          current_setting('app.user_id') AS user_id,current_setting('app.organization_id') AS org_id`)[0]):
      service.withRlsContext({userId,organizationId:orgA},async tx=>
        (await tx.$queryRaw<Array<{ admin:string; user_id:string; org_id:string }>>`
          SELECT current_setting('app.is_platform_admin') AS admin,
            current_setting('app.user_id') AS user_id,current_setting('app.organization_id') AS org_id`)[0]),
  ));
  scopes.forEach((scope,index)=>assert.deepEqual(scope,index%2===0?
    {admin:'true',user_id:'',org_id:''}:{admin:'false',user_id:userId,org_id:orgA}));
  await assert.rejects(service.withPlatformTransaction(async()=>{throw new Error('rollback probe');}),
    /rollback probe/);
  assert.deepEqual(await service.withAnonymousTransaction(async tx=>
    (await tx.$queryRaw<Array<{ admin:string; user_id:string; org_id:string }>>`
      SELECT current_setting('app.is_platform_admin') AS admin,
        current_setting('app.user_id') AS user_id,current_setting('app.organization_id') AS org_id`)[0]),
  {admin:'false',user_id:'',org_id:''});
  console.log('PASS: tenant, platform, and anonymous transaction-local RLS context checks under pooled concurrency');
} finally {
  await service.onApplicationShutdown();
}
