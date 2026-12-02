// Two process runs, one migrated disposable database, no provider transport.
import 'dotenv/config';
import assert from 'node:assert/strict';
import pg from 'pg';

if (process.env.DB_VERIFY_DATABASE !== 'ev_charger_sms_budget_verify' ||
  !['daily','monthly'].includes(process.argv[2] ?? ''))
  throw new Error('Use disposable ev_charger_sms_budget_verify database and daily/monthly mode');
const ownerUrl=new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl=new URL(process.env.DATABASE_URL!);
ownerUrl.pathname=appUrl.pathname='/ev_charger_sms_budget_verify';
const owner=new pg.Client({connectionString:ownerUrl.toString()});
await owner.connect();
await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
await owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ev_charger_app');
process.env.DATABASE_URL=appUrl.toString();
const {PrismaService}=await import('../dist/database/prisma.service.js');
const {PrismaOtpChallengeStore}=await import('../dist/modules/auth/prisma-otp-store.js');
const {OtpChallengeService,OtpRateLimitError}=await import('../dist/modules/auth/otp-challenge.js');
const prisma=new PrismaService();
let deliveries=0;
const otp=new OtpChallengeService(new PrismaOtpChallengeStore(prisma),
  {async send(){deliveries++;}},Buffer.alloc(32,7));
const phone=(n:number)=>`+44791112${String(n).padStart(4,'0')}`;
try{
  const before=(await owner.query("SELECT count(*)::int AS n FROM otp_challenges WHERE destination LIKE '+%' ")).rows[0].n;
  if(process.argv[2]==='daily'){
    assert.equal(process.env.SMS_DAILY_REQUEST_LIMIT,'2');
    assert.equal(process.env.SMS_MONTHLY_REQUEST_LIMIT,'10');
    const results=await Promise.allSettled([otp.request('SMS',phone(1)),otp.request('SMS',phone(2)),otp.request('SMS',phone(3))]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,2);
    assert.equal(results.filter(r=>r.status==='rejected' && r.reason instanceof OtpRateLimitError).length,1);
    assert.equal(deliveries,2);
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM otp_challenges WHERE destination LIKE '+%' ")).rows[0].n-before,2);
  }else{
    assert.equal(process.env.SMS_DAILY_REQUEST_LIMIT,'0');
    assert.equal(process.env.SMS_MONTHLY_REQUEST_LIMIT,'2');
    await assert.rejects(otp.request('SMS',phone(4)),OtpRateLimitError);
    assert.equal(deliveries,0);
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM otp_challenges WHERE destination LIKE '+%' ")).rows[0].n,before);
  }
  console.log(`PASS: ${process.argv[2]} SMS budget enforced in PostgreSQL without provider dispatch`);
}finally{await prisma.onApplicationShutdown();await owner.end();}
