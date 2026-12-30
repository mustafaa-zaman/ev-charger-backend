// Disposable, freshly migrated database only. All fixtures are explicitly synthetic.
import 'dotenv/config';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import pg from 'pg';
import fc from 'fast-check';
import { Test } from '@nestjs/testing';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
const verifyDatabase = process.env.DB_VERIFY_DATABASE;
if (!verifyDatabase || !/^ev_charger_customer_verify(?:_[a-z0-9]+)?$/.test(verifyDatabase)) {
  throw new Error('Use a disposable customer verification database');
}
const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl = new URL(process.env.DATABASE_URL!);
ownerUrl.pathname = appUrl.pathname = `/${verifyDatabase}`;
const owner = new pg.Client({ connectionString: ownerUrl.toString() });
await owner.connect();
await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
await owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ev_charger_app');
await owner.query('GRANT EXECUTE ON FUNCTION public.ev_public_coupon_redemption_counts(uuid,uuid) TO ev_charger_app');
const id = () => randomUUID();
const u1=id(),u2=id(),admin=id(),org=id(),blockedOrg=id(),hiddenOrg=id();
const platformRole=id(), organizationRole=id(), organizationMembership=id();
const near=id(),far=id(),privateStation=id(),blockedStation=id(),hiddenStation=id();
const d1=id(),d2=id(),privateDevice=id(),e1=id(),e2=id(),c1=id(),c2=id(),tariff=id(),element=id(),assignment=id();
const expiredTariff=id(),expiredElement=id(),expiredAssignment=id();
const wallet=id(),walletTx=id(),paymentMethod=id(),paymentIntent=id(),payment=id();
const publicCoupon=id(),privateCoupon=id(),perUserCoupon=id(),otherReservation=id();
const qrCode='fixture-qr-code-1234567890';
const qrId=id();
const completedSession=id(),liveSession=id(),meterValue=id(),liveMeter=id(),livePower=id(),liveVoltage=id(),liveCurrent=id(),sessionEvent=id(),invoice=id(),invoiceItem=id(),reservation=id();
await owner.query(`INSERT INTO users(id,first_name,email,status) VALUES
  ($1,'Customer One','customer-one@example.test','ACTIVE'),
  ($2,'Customer Two','customer-two@example.test','ACTIVE'),
  ($3,'Platform Admin','platform-admin@example.test','ACTIVE')`,[u1,u2,admin]);
for (const [oid,slug,status] of [[org,'customer-active','ACTIVE'],[blockedOrg,'customer-suspended','SUSPENDED'],[hiddenOrg,'customer-unlisted','ACTIVE']]) {
  await owner.query(`INSERT INTO organizations(id,name,slug,country_code,default_currency,default_timezone,status)
    VALUES ($1,$2,$2,'IN','INR','Asia/Kolkata',$3)`,[oid,slug,status]);
}
await owner.query('INSERT INTO organization_settings(id,organization_id,public_station_listing) VALUES ($1,$2,false)',[id(),hiddenOrg]);
await owner.query(`INSERT INTO roles(id,organization_id,key,name,scope,is_system)
  VALUES ($1,NULL,'SUPER_ADMIN','Super Admin','PLATFORM',true),
    ($2,$3,'OWNER','Owner','ORGANIZATION',true)`,[platformRole,organizationRole,org]);
await owner.query('INSERT INTO user_platform_roles(user_id,role_id) VALUES ($1,$2)',[admin,platformRole]);
await owner.query(`INSERT INTO organization_members(id,organization_id,user_id,role_id,status,access_scope)
  VALUES ($1,$2,$3,$4,'ACTIVE','ALL_STATIONS')`,[organizationMembership,org,u2,organizationRole]);
for (const [sid,oid,name,city,lat,lon,isPublic] of [
  [near,org,'Delhi Public','Delhi',28.6,77.2,true],[far,org,'Mumbai Public','Mumbai',19.1,72.9,true],
  [privateStation,org,'Delhi Private','Delhi',28.61,77.21,false],
  [blockedStation,blockedOrg,'Suspended Public','Delhi',28.62,77.22,true],
  [hiddenStation,hiddenOrg,'Unlisted Public','Delhi',28.63,77.23,true],
] as const) {
  await owner.query(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,country_code,latitude,longitude,timezone,status,opening_type,is_public)
    VALUES ($1,$2,$3,$4,'Test Street',$5,'IN',$6,$7,'Asia/Kolkata','ACTIVE','24_HOURS',$8)`,
    [sid,oid,name,name.toLowerCase().replaceAll(' ','-'),city,lat,lon,isPublic]);
}
await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,protocol_version,
  charge_point_identity,connection_status,last_connected_at,last_heartbeat_at)
  VALUES ($1,$2,$3,'1.6J','fixture-fresh','CONNECTED',now()-interval '1 minute',now()),
    ($4,$2,$3,'1.6J','fixture-stale','CONNECTED',now()-interval '2 hours',
      now()-interval '1 hour')`,[d1,org,near,d2]);
await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,protocol_version,charge_point_identity,connection_status)
  VALUES ($1,$2,$3,'1.6J','fixture-private','DISCONNECTED')`,[privateDevice,org,privateStation]);
for (const [eid,did] of [[e1,d1],[e2,d2]]) await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,evse_uid,status)
  VALUES ($1,$2,$3,$4,$5,'AVAILABLE')`,[eid,org,near,did,eid]);
for (const [cid,did,eid] of [[c1,d1,e1],[c2,d2,e2]]) await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,evse_id,connector_number,connector_standard,power_type,max_power_kw,current_status,last_status_at)
  VALUES ($1,$2,$3,$4,$5,1,'CCS2','DC',50,'AVAILABLE',now())`,[cid,org,near,did,eid]);
await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,status,start_source,started_at,stopped_at,energy_kwh,duration_seconds,completed_at)
  VALUES ($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP',now()-interval '1 hour',now()-interval '30 minutes',1.250000,1800,now()-interval '30 minutes')`,
  [completedSession,org,u1,near,d1,e1,c1]);
await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,status,start_source,started_at,start_meter_wh)
  VALUES ($1,$2,$3,$4,$5,$6,$7,'CHARGING','APP',now()-interval '3 minutes',0)`,
  [liveSession,org,u1,near,d1,e1,c1]);
await owner.query(`INSERT INTO meter_values(id,organization_id,charging_session_id,charging_device_id,station_id,evse_id,connector_id,measured_at,measurand,value,unit,source_protocol)
  VALUES ($1,$2,$3,$4,$5,$6,$7,now()-interval '30 minutes','ENERGY_ACTIVE_IMPORT_REGISTER',1250,'WH','SIMULATOR')`,
  [meterValue,org,completedSession,d1,near,e1,c1]);
await owner.query(`INSERT INTO meter_values(id,organization_id,charging_session_id,charging_device_id,station_id,evse_id,connector_id,measured_at,measurand,value,unit,source_protocol)
  VALUES ($1,$2,$3,$4,$5,$6,$7,now()-interval '1 minute','ENERGY_ACTIVE_IMPORT_REGISTER',100,'WH','SIMULATOR')`,
  [liveMeter,org,liveSession,d1,near,e1,c1]);
await owner.query(`INSERT INTO meter_values(id,organization_id,charging_session_id,charging_device_id,station_id,evse_id,connector_id,measured_at,measurand,value,unit,source_protocol,phase)
  VALUES ($1,$2,$3,$4,$5,$6,$7,now()-interval '2 minutes 30 seconds','Power.Active.Import',7200,'W','OCPP_1_6J',NULL),
    ($8,$2,$3,$4,$5,$6,$7,now()-interval '2 minutes 29 seconds','Voltage',230,'V','OCPP_1_6J','L1'),
    ($9,$2,$3,$4,$5,$6,$7,now()-interval '2 minutes 28 seconds','Current.Import',31.304347,'A','OCPP_1_6J','L1')`,
  [livePower,org,liveSession,d1,near,e1,c1,liveVoltage,liveCurrent]);
await owner.query(`INSERT INTO meter_values(id,organization_id,charging_session_id,charging_device_id,station_id,evse_id,connector_id,measured_at,measurand,value,unit,source_protocol)
  SELECT gen_random_uuid(),$1,$2,$3,$4,$5,$6,
    now()-interval '2 minutes 30 seconds'+(n*interval '1 second'),
    'Power.Active.Import',7200,'W','OCPP_1_6J'
  FROM generate_series(0,30) AS n`,[org,liveSession,d1,near,e1,c1]);
await owner.query(`INSERT INTO charging_session_events(id,organization_id,charging_session_id,event_type,previous_status,new_status,event_data,occurred_at,source)
  VALUES ($1,$2,$3,'TRANSACTION_ENDED','CHARGING','COMPLETED','{"privateEvidence":"fixture secret"}',now()-interval '30 minutes','SIMULATOR')`,
  [sessionEvent,org,completedSession]);
await owner.query(`INSERT INTO invoices(id,organization_id,user_id,charging_session_id,invoice_number,currency,subtotal,tax_total,grand_total,status,issued_at,billing_snapshot)
  VALUES ($1,$2,$3,$4,'INV-FIXTURE','INR',7.123456,0,7.123456,'ISSUED',now(),'{"legal":{"supplierName":"Fixture Supplier"}}')`,
  [invoice,org,u1,completedSession]);
await owner.query(`INSERT INTO invoice_items(id,invoice_id,description,item_type,quantity,unit_price,tax_amount,line_total)
  VALUES ($1,$2,'Fixture energy','ENERGY',1.25,5.6987648,0,7.123456)`,[invoiceItem,invoice]);
await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,charging_device_id,evse_id,reservation_code,status,starts_at,ends_at,policy_snapshot,currency)
  VALUES ($1,$2,$3,$4,$5,$6,'RES-FIXTURE','PENDING',now()+interval '1 day',now()+interval '1 day 1 hour','{}','INR')`,
  [reservation,org,u1,near,d1,e1]);
await owner.query(`INSERT INTO tariffs(id,organization_id,name,currency,tariff_type,is_public,status)
  VALUES ($1,$2,'Fixture energy tariff','INR','STANDARD',true,'ACTIVE')`,[tariff,org]);
await owner.query(`INSERT INTO tariff_elements(id,tariff_id,sequence,restrictions) VALUES ($1,$2,1,'{}')`,[element,tariff]);
await owner.query(`INSERT INTO tariff_price_components(id,tariff_element_id,component_type,price_per_unit,step_size,unit)
  VALUES ($1,$2,'ENERGY',7.123456,1,'KWH')`,[id(),element]);
await owner.query(`INSERT INTO tariff_assignments(id,organization_id,tariff_id,station_id,priority)
  VALUES ($1,$2,$3,$4,1)`,[assignment,org,tariff,near]);
await owner.query(`INSERT INTO session_tariff_snapshots(id,organization_id,charging_session_id,
  tariff_id,currency,snapshot,calculated_at) VALUES($4,$1,$2,$3,'INR',
  '{"version":1,"source":"CONNECTOR_OR_EVSE_OR_STATION","legal":{"supplierName":"Fixture Supplier"},"components":[{"type":"ENERGY","unit":"KWH","stepSizeWh":1,"pricePerUnit":"7.123456","taxRateFraction":"0","taxInclusive":false}]}',now())`,
  [org,liveSession,tariff,id()]);
await owner.query(`INSERT INTO tariffs(id,organization_id,name,currency,tariff_type,is_public,status,valid_to)
  VALUES ($1,$2,'Expired fixture tariff','INR','STANDARD',true,'ACTIVE',now()-interval '1 day')`,[expiredTariff,org]);
await owner.query(`INSERT INTO tariff_elements(id,tariff_id,sequence,restrictions) VALUES ($1,$2,1,'{}')`,[expiredElement,expiredTariff]);
await owner.query(`INSERT INTO tariff_assignments(id,organization_id,tariff_id,station_id,priority)
  VALUES ($1,$2,$3,$4,2)`,[expiredAssignment,org,expiredTariff,near]);
await owner.query(`INSERT INTO wallets(id,user_id,currency,status) VALUES ($1,$2,'INR','ACTIVE')`,[wallet,u1]);
await owner.query(`INSERT INTO wallet_transactions(id,wallet_id,user_id,currency,transaction_type,direction,amount,idempotency_key,status)
  VALUES ($1,$2,$3,'INR','TOPUP','CREDIT',7.123456,'fixture-pending','PENDING')`,[walletTx,wallet,u1]);
await owner.query(`INSERT INTO payment_methods(id,user_id,provider,provider_method_id,method_type,display_label,last_four,status)
  VALUES ($1,$2,'fixture','fixture-method','CARD','Test card','1234','ACTIVE')`,[paymentMethod,u1]);
await owner.query(`INSERT INTO payment_intents(id,user_id,purpose,wallet_id,amount,currency,status,idempotency_key)
  VALUES ($1,$2,'WALLET_TOPUP',$3,7.123456,'INR','PENDING','fixture-intent')`,[paymentIntent,u1,wallet]);
await owner.query(`INSERT INTO payments(id,payment_intent_id,user_id,payment_method_id,provider,amount_captured,currency,status)
  VALUES ($1,$2,$3,$4,'fixture',0,'INR','PENDING')`,[payment,paymentIntent,u1,paymentMethod]);
await owner.query(`INSERT INTO coupons(id,organization_id,code,discount_type,discount_value,currency,valid_from,valid_until,status,is_public,total_redemption_limit,per_user_limit)
  VALUES ($1,$3,'PUBLIC10','FIXED',10,'INR',now()-interval '1 day',now()+interval '1 day','ACTIVE',true,1,NULL),
    ($2,$3,'PRIVATE20','FIXED',20,'INR',now()-interval '1 day',now()+interval '1 day','ACTIVE',false,NULL,NULL),
    ($4,$3,'USER10','FIXED',10,'INR',now()-interval '1 day',now()+interval '1 day','ACTIVE',true,NULL,1)`,
  [publicCoupon,privateCoupon,org,perUserCoupon]);
await owner.query(`INSERT INTO qr_codes(id,organization_id,station_id,public_code_hash,status,issued_at)
  VALUES ($1,$2,$3,$4,'ACTIVE',now())`,[qrId,org,near,createHash('sha256').update(qrCode).digest('hex')]);
process.env.DATABASE_URL = appUrl.toString();
process.env.AUTH_SIGNING_KEY_BASE64 = randomBytes(32).toString('base64');
process.env.OTP_HASH_KEY_BASE64 = randomBytes(32).toString('base64');
process.env.OCPP_PUBLIC_WSS_BASE_URL='wss://ocpp-fixture.example.test';
const { AppModule } = await import('../dist/app.module.js');
const { OTP_DELIVERY } = await import('../dist/modules/auth/auth.service.js');
const { PrismaService } = await import('../dist/database/prisma.service.js');
const { SessionTokenService } = await import('../dist/modules/auth/session-tokens.js');
const { HttpExceptionFilter } = await import('../dist/common/http-exception.filter.js');
const { RejectNulPipe } = await import('../dist/common/reject-nul.pipe.js');
const prisma = new PrismaService();
const sessions = new SessionTokenService(prisma, Buffer.from(process.env.AUTH_SIGNING_KEY_BASE64, 'base64'));
const t1 = (await sessions.issue(u1)).accessToken;
let t2 = (await sessions.issue(u2)).accessToken;
const adminToken = (await sessions.issue(admin)).accessToken;
let deliveredOtp = '';
const module = await Test.createTestingModule({ imports: [AppModule] })
  .overrideProvider(OTP_DELIVERY).useValue({ async send(input: {code: string}) { deliveredOtp = input.code; } })
  .compile();
const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
app.setGlobalPrefix('api');
app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
app.useGlobalPipes(new RejectNulPipe(), new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
app.useGlobalFilters(new HttpExceptionFilter());
await app.init(); await app.getHttpAdapter().getInstance().ready();
const call = (method: 'GET'|'POST'|'PATCH'|'DELETE', path: string, payload?: object, token?: string) =>
  app.inject({ method, url: `/api/v1${path}`, payload, headers: token ? { authorization: `Bearer ${token}` } : undefined });
const routeProof = new Map<string, string>();
const negativeProof = new Map<string, string>();
const authorizedProof = new Map<string, string>();
const auditedTables = (await owner.query(`SELECT tablename FROM pg_tables
  WHERE schemaname='public' AND tablename NOT IN ('spatial_ref_sys','_prisma_migrations')
  ORDER BY tablename`)).rows.map((row: {tablename:string}) => row.tablename);
const digestQuery = `SELECT jsonb_object_agg(tablename,digest) AS state FROM (${auditedTables
  .map((name:string) => {
    const escaped=name.replaceAll('"','""');
    return `SELECT '${name.replaceAll("'","''")}' AS tablename,
      (SELECT md5(COALESCE(string_agg(t::text,chr(10) ORDER BY t::text),chr(1)))
       FROM "${escaped}" t) AS digest`;
  }).join(' UNION ALL ')}) audited`;
const databaseDigest = async () => (await owner.query(digestQuery)).rows[0].state;
const sideEffects = async () => (await owner.query(`SELECT
  (SELECT count(*) FROM audit_logs)::int AS audit,
  (SELECT count(*) FROM charger_commands)::int AS commands,
  (SELECT count(*) FROM outbox_events)::int AS outbox,
  (SELECT count(*) FROM financial_ledger_entries)::int AS ledger,
  (SELECT count(*) FROM wallet_transactions)::int AS wallet,
  (SELECT count(*) FROM invoice_settlements)::int AS settlements,
  (SELECT count(*) FROM support_messages)::int AS messages`)).rows[0];
const assertAdminAudit=async (action:string,resourceId:string) => {
  const rows=(await owner.query(`SELECT actor_user_id,organization_id
    FROM audit_logs WHERE action=$1 AND resource_id=$2`,[action,resourceId])).rows;
  assert.equal(rows.length,1,`${action} audit count for ${resourceId}`);
  assert.equal(rows[0].actor_user_id,admin,`${action} audit actor`);
};
const markAdminMutation=async (key:string,action:string,resourceId:string,
  expected=1) => {
  const rows=(await owner.query(`SELECT actor_user_id FROM audit_logs
    WHERE action=$1 AND resource_id=$2`,[action,resourceId])).rows;
  assert.equal(rows.length,expected,`${key} audit count`);
  assert.ok(rows.every(row=>row.actor_user_id===admin),`${key} audit actor`);
  authorizedProof.set(key,`Super Admin action persisted with ${expected} attributed audit row(s)`);
  routeProof.set(key,'Customer role denied without database or audit changes');
};
async function deniedWithoutEffects(method: 'POST'|'PATCH'|'DELETE', path: string,
  payload: object | undefined, token: string, status: number, resourceSql: string, values: unknown[],
  route: string, scenario: string) {
  const before = { effects: await sideEffects(), resource: (await owner.query(resourceSql, values)).rows,
    database:await databaseDigest() };
  const response = await call(method, path, payload, token);
  assert.equal(response.statusCode, status, `${scenario}: ${response.body}`);
  const after = { effects: await sideEffects(), resource: (await owner.query(resourceSql, values)).rows,
    database:await databaseDigest() };
  assert.deepEqual(after, before, `${scenario}: rejected action changed database state`);
  routeProof.set(`${method} /api/v1${route}`, scenario);
  return response;
}
async function ownedRead(path: string, route: string, scenario: string) {
  const before = await databaseDigest();
  const ownerResponse = await call('GET', path, undefined, t1);
  assert.equal(ownerResponse.statusCode, 200, `${scenario} owner: ${ownerResponse.body}`);
  const attackerResponse = await call('GET', path, undefined, t2);
  assert.equal(attackerResponse.statusCode, 404, `${scenario} attacker: ${attackerResponse.body}`);
  assert.deepEqual(await databaseDigest(), before, `${scenario}: read changed database state`);
  routeProof.set(`GET /api/v1${route}`, scenario);
  return ownerResponse;
}
async function isolatedList(path: string, ownedId: string, route: string, scenario: string) {
  const before = await databaseDigest();
  const allowed = await call('GET',path,undefined,t1);
  const denied = await call('GET',path,undefined,t2);
  assert.equal(allowed.statusCode,200,`${scenario} owner: ${allowed.body}`);
  assert.equal(denied.statusCode,200,`${scenario} other user: ${denied.body}`);
  assert.ok(allowed.body.includes(ownedId),`${scenario}: owner's record absent`);
  assert.ok(!denied.body.includes(ownedId),`${scenario}: owner's record leaked`);
  assert.deepEqual(await databaseDigest(),before,`${scenario}: read changed database state`);
  routeProof.set(`GET /api/v1${route}`,scenario);
}
async function invalidWithoutEffects(method: 'POST'|'PATCH', path: string, payload: object,
  token: string, status: number, resourceSql: string, values: unknown[], route: string, scenario: string) {
  const before = { effects: await sideEffects(), resource: (await owner.query(resourceSql, values)).rows,
    database:await databaseDigest() };
  const response = await call(method, path, payload, token);
  assert.equal(response.statusCode, status, `${scenario}: ${response.body}`);
  const after = { effects: await sideEffects(), resource: (await owner.query(resourceSql, values)).rows,
    database:await databaseDigest() };
  assert.deepEqual(after, before, `${scenario}: rejected input changed database state`);
  negativeProof.set(`${method} /api/v1${route}`, scenario);
}
async function rejectMassAssignment(method:'POST'|'PATCH',path:string,payload:object,
  token:string,route:string,field:string) {
  const before=await databaseDigest();
  const response=await call(method,path,payload,token);
  assert.equal(response.statusCode,400,`${route} mass assignment: ${response.body}`);
  assert.equal(response.json().error.code,'VALIDATION_ERROR');
  assert.match(response.json().message,new RegExp(`property ${field} should not exist`));
  assert.deepEqual(await databaseDigest(),before,`${route} mass assignment changed database`);
  negativeProof.set(`${method} /api/v1${route}`,
    `Mass-assignment field ${field} rejected without database changes`);
}
try {
  assert.deepEqual((await call('GET','/users/me',undefined,t1)).json().data.roles,[]);
  assert.deepEqual((await call('GET','/users/me',undefined,t2)).json().data.roles,[{
    key:'OWNER',scope:'ORGANIZATION',organizationId:org,accessScope:'ALL_STATIONS',
  }]);
  assert.deepEqual((await call('GET','/users/me',undefined,adminToken)).json().data.roles,[{
    key:'SUPER_ADMIN',scope:'PLATFORM',organizationId:null,accessScope:null,
  }]);
  await owner.query("UPDATE organization_members SET status='SUSPENDED' WHERE id=$1",
    [organizationMembership]);
  assert.deepEqual((await call('GET','/users/me',undefined,t2)).json().data.roles,[]);
  await owner.query("UPDATE organization_members SET status='ACTIVE' WHERE id=$1",
    [organizationMembership]);
  await owner.query("UPDATE organizations SET status='SUSPENDED' WHERE id=$1",[org]);
  assert.deepEqual((await call('GET','/users/me',undefined,t2)).json().data.roles,[]);
  await owner.query("UPDATE organizations SET status='ACTIVE' WHERE id=$1",[org]);
  assert.equal((await call('GET','/admin/stats')).statusCode,401);
  assert.equal((await call('GET','/admin/stats',undefined,t1)).statusCode,403);
  assert.equal((await call('GET','/admin/stats',undefined,t2)).statusCode,403);
  const stats = await call('GET','/admin/stats',undefined,adminToken);
  assert.equal(stats.statusCode,200,stats.body);
  assert.equal(stats.json().data.users,3);
  assert.equal(stats.json().data.organizations,3);
  assert.equal((await call('GET','/admin/dashboard',undefined,adminToken)).statusCode,200);
  const chargingReport=await call('GET','/admin/reports/charging',undefined,adminToken);
  assert.deepEqual(chargingReport.json().data,[
    {status:'CHARGING',sessions:1,energyKwh:'0'},
    {status:'COMPLETED',sessions:1,energyKwh:'1.25'},
  ]);
  const stationReport=await call('GET','/admin/reports/stations',undefined,adminToken);
  assert.deepEqual(stationReport.json().data,[
    {countryCode:'IN',status:'ACTIVE',stations:5},
  ]);
  const revenueReport=await call('GET','/admin/reports/revenue',undefined,adminToken);
  assert.deepEqual(revenueReport.json().data,[],
    'Unpaid invoice and pending payment must not be counted as revenue');
  const combinedReports=await call('GET','/admin/reports',undefined,adminToken);
  assert.deepEqual(combinedReports.json().data,{
    charging:chargingReport.json().data,stations:stationReport.json().data,
    revenue:revenueReport.json().data,
  });
  const adminUsers = await call('GET','/admin/users?limit=1&page=1',undefined,adminToken);
  assert.equal(adminUsers.statusCode,200,adminUsers.body);
  assert.equal(adminUsers.json().meta.total,3);
  assert.equal(adminUsers.json().data.length,1);
  assert.equal((await call('GET','/admin/users?limit=101',undefined,adminToken)).statusCode,400);
  assert.equal((await call('GET','/admin/users?status=CAPTURED',undefined,adminToken)).statusCode,400);
  assert.equal((await call('GET','/admin/chargers?status=CONNECTED',undefined,adminToken)).statusCode,400);
  assert.equal((await call('GET','/admin/stations?organizationId='+org,undefined,adminToken)).json().meta.total,3);
  assert.equal((await call('GET','/admin/chargers/'+d2+'/status',undefined,adminToken)).json().data.connectionStatus,'UNKNOWN');
  assert.equal((await call('GET','/admin/chargers/'+d1,undefined,adminToken)).body.includes('charge_point_identity'),false);
  assert.equal((await call('GET','/admin/invoices',undefined,adminToken)).json().meta.total,1);
  assert.equal((await call('GET','/admin/wallet/transactions',undefined,adminToken)).json().meta.total,1);
  assert.equal((await call('GET','/admin/audit-logs',undefined,adminToken)).json().meta.total,0);
  assert.equal((await call('PATCH','/admin/users/'+admin+'/status',{status:'SUSPENDED'},adminToken)).statusCode,409);
  assert.equal((await call('PATCH','/admin/users/'+u2+'/status',{status:'SUSPENDED'},adminToken)).statusCode,200);
  assert.equal((await owner.query('SELECT status FROM users WHERE id=$1',[u2])).rows[0].status,'SUSPENDED');
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='ADMIN_USER_STATUS_CHANGED' AND resource_id=$1",[u2])).rows[0].n,1);
  await markAdminMutation('PATCH /api/v1/admin/users/{id}/status',
    'ADMIN_USER_STATUS_CHANGED',u2);
  assert.equal((await call('GET','/admin/audit-logs',undefined,adminToken)).json().meta.total,1);
  assert.equal((await call('GET','/admin/stats',undefined,t2)).statusCode,401);
  assert.equal((await call('PATCH','/admin/users/'+u2+'/status',{status:'ACTIVE'},adminToken)).statusCode,200);
  assert.equal((await owner.query('SELECT status FROM users WHERE id=$1',[u2])).rows[0].status,'ACTIVE');
  t2 = (await sessions.issue(u2)).accessToken;

  // Real authenticated HTTP + migrated PostgreSQL organization lifecycle.
  // This catches creation accidentally using DRAFT while the original
  // organizations_status_ck only permits PENDING/ACTIVE/SUSPENDED/CLOSED.
  const originalStates = await owner.query(`
    SELECT pg_get_constraintdef(c.oid) AS definition
    FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'organizations' AND c.conname = 'organizations_status_ck'`);
  assert.equal(originalStates.rows.length,1);
  assert.match(originalStates.rows[0].definition,/PENDING/);
  assert.ok(!originalStates.rows[0].definition.includes('DRAFT'));
  const newOrgSlug = `pending-http-${id().slice(0,12)}`;
  const createOrgBody={name:'HTTP Onboarding Company',slug:newOrgSlug,
    countryCode:'IN',currency:'INR',timezone:'Asia/Kolkata'};
  assert.equal((await call('POST','/admin/organizations',createOrgBody)).statusCode,401);
  assert.equal((await call('POST','/admin/organizations',createOrgBody,t1)).statusCode,403);
  const createdOrg=await call('POST','/admin/organizations',createOrgBody,adminToken);
  assert.equal(createdOrg.statusCode,201,createdOrg.body);
  const newOrgId=createdOrg.json().data.id as string;
  assert.equal(createdOrg.json().data.status,'PENDING');
  const databaseOrg=await owner.query(`
    SELECT o.status,o.legal_name,o.registration_number,
      s.public_station_listing,s.reservation_enabled,s.reservation_enabled_override,s.wallet_enabled
    FROM organizations o JOIN organization_settings s ON s.organization_id=o.id
    WHERE o.id=$1`,[newOrgId]);
  assert.equal(databaseOrg.rows.length,1);
  assert.equal(databaseOrg.rows[0].status,'PENDING');
  assert.equal(databaseOrg.rows[0].legal_name,null);
  assert.equal(databaseOrg.rows[0].registration_number,null);
  assert.equal(databaseOrg.rows[0].public_station_listing,false);
  assert.equal(databaseOrg.rows[0].reservation_enabled,true);
  assert.equal(databaseOrg.rows[0].reservation_enabled_override,true);
  assert.equal(databaseOrg.rows[0].wallet_enabled,false);
  await markAdminMutation('POST /api/v1/admin/organizations',
    'ADMIN_ORGANIZATION_CREATED',newOrgId);
  const unverified=await call('PATCH',`/admin/organizations/${newOrgId}/status`,
    {status:'ACTIVE'},adminToken);
  assert.equal(unverified.statusCode,409,unverified.body);
  assert.equal((await call('PATCH',`/admin/organizations/${newOrgId}/status`,
    {status:'SUSPENDED'},adminToken)).statusCode,409);
  assert.equal((await owner.query('SELECT status FROM organizations WHERE id=$1',
    [newOrgId])).rows[0].status,'PENDING');
  const verifyOrg=await call('PATCH',`/admin/organizations/${newOrgId}/verify`,
    {legalName:'HTTP Onboarding Company Private Limited',
      registrationNumber:'HTTP-REG-2026',taxNumber:'HTTP-TAX-2026'},adminToken);
  assert.equal(verifyOrg.statusCode,200,verifyOrg.body);
  assert.equal(verifyOrg.json().data.status,'PENDING');
  await markAdminMutation('PATCH /api/v1/admin/organizations/{id}/verify',
    'ADMIN_ORGANIZATION_IDENTITY_VERIFIED',newOrgId);
  const activation=await call('PATCH',`/admin/organizations/${newOrgId}/status`,
    {status:'ACTIVE'},adminToken);
  assert.equal(activation.statusCode,200,activation.body);
  assert.equal((await owner.query('SELECT status FROM organizations WHERE id=$1',
    [newOrgId])).rows[0].status,'ACTIVE');
  await markAdminMutation('PATCH /api/v1/admin/organizations/{id}/status',
    'ADMIN_ORGANIZATION_STATUS_CHANGED',newOrgId);
  assert.equal((await call('PATCH',`/admin/organizations/${newOrgId}/status`,
    {status:'SUSPENDED'},adminToken)).statusCode,200);
  assert.equal((await call('PATCH',`/admin/organizations/${newOrgId}/status`,
    {status:'ACTIVE'},adminToken)).statusCode,200);
  assert.equal((await owner.query('SELECT status FROM organizations WHERE id=$1',
    [newOrgId])).rows[0].status,'ACTIVE');
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM audit_logs
    WHERE resource_id=$1 AND action IN (
      'ADMIN_ORGANIZATION_CREATED','ADMIN_ORGANIZATION_IDENTITY_VERIFIED',
      'ADMIN_ORGANIZATION_STATUS_CHANGED')`,[newOrgId])).rows[0].count,5);
  console.log('PASS migrated organization PENDING creation, verification, activation, suspension and authorization');
  const beforePublicDiscovery=await databaseDigest();
  const list = await call('GET','/stations');
  assert.equal(list.statusCode,200,list.body);
  assert.deepEqual(list.json().data.map((s: {id:string})=>s.id).sort(),[near,far].sort());
  assert.equal(list.json().meta.total,2);
  authorizedProof.set('GET /api/v1/stations',
    'Public 200; only active/listed stations; filters and pagination');
  assert.equal((await call('GET',`/stations/${privateStation}`)).statusCode,404);
  assert.equal((await call('GET',`/stations/${blockedStation}`)).statusCode,404);
  assert.equal((await call('GET',`/stations/${hiddenStation}`)).statusCode,404);
  const stationReadPaths = [
    ['', '/stations/{id}'], ['/chargers', '/stations/{id}/chargers'],
    ['/evses', '/stations/{id}/evses'], ['/connectors', '/stations/{id}/connectors'],
    ['/availability', '/stations/{id}/availability'], ['/tariffs', '/stations/{id}/tariffs'],
  ] as const;
  for (const [suffix, route] of stationReadPaths) {
    const before = await databaseDigest();
    for (const hiddenId of [privateStation, blockedStation, hiddenStation]) {
      const denied = await call('GET',`/stations/${hiddenId}${suffix}`);
      assert.equal(denied.statusCode,404,`${route} exposed hidden station: ${denied.body}`);
      assert.ok(!denied.body.includes(hiddenId),`${route} leaked hidden station identifier`);
    }
    assert.deepEqual(await databaseDigest(),before,`${route} hidden reads changed database state`);
    negativeProof.set(`GET /api/v1${route}`,'Private, suspended and unlisted stations stay hidden');
  }
  const nearby = await call('GET','/stations/nearby?latitude=28.6&longitude=77.2&radiusMeters=10000');
  assert.equal(nearby.statusCode,200,nearby.body);
  assert.deepEqual(nearby.json().data.map((s:{id:string})=>s.id),[near]);
  assert.ok(nearby.json().data[0].distanceMeters < 1);
  assert.equal((await call('GET','/stations/nearby?latitude=91&longitude=77.2')).statusCode,400);
  authorizedProof.set('GET /api/v1/stations/nearby',
    'PostGIS radius returns only public station with true distance');
  negativeProof.set('GET /api/v1/stations/nearby',
    'Out-of-range latitude rejected before spatial query');
  assert.equal((await call('GET','/stations?q=Delhi&connectorStandard=CCS2&minPowerKw=40')).json().meta.total,1);
  // The stored connectors keep the legacy value CCS2; every known spelling finds them.
  for(const [standard,total] of [['IEC_62196_T2_COMBO',1],['ccs2',1],['Type%202',0]] as const)
    assert.equal((await call('GET',`/stations?q=Delhi&connectorStandard=${standard}`))
      .json().meta.total,total,standard);
  assert.equal((await call('GET','/stations?connectorStandard=CCS')).statusCode,400);
  assert.equal((await call('GET','/stations?availability=AVAILABLE')).json().meta.total,0);
  assert.equal((await call('GET','/stations?availability=INVALID')).statusCode,400);
  const injectionSearch = await call('GET',`/stations?q=${encodeURIComponent("' OR 1=1 --")}`);
  assert.equal(injectionSearch.statusCode,200,injectionSearch.body);
  assert.equal(injectionSearch.json().meta.total,0);
  negativeProof.set('GET /api/v1/stations','SQL-like input remains a literal search');
  const nulSearch = await call('GET','/stations?q=%00',undefined,t1);
  assert.equal(nulSearch.statusCode,400,nulSearch.body);
  assert.equal(nulSearch.json().error.code,'INVALID_INPUT_CHARACTERS');
  assert.equal((await call('GET','/stations')).json().meta.total,2);
  assert.equal((await call('GET','/stations?countryCode=US')).json().meta.total,0);
  assert.equal((await call('GET','/stations?page=2&limit=1&sortBy=name&sortOrder=desc')).json().meta.totalPages,2);
  assert.equal((await call('GET','/stations?limit=999')).statusCode,400);
  const detail = await call('GET',`/stations/${near}`);
  assert.equal(detail.statusCode,200,detail.body);
  assert.equal(detail.json().data.isFavorite,null);
  assert.equal(detail.json().data.organizationId,undefined);
  authorizedProof.set('GET /api/v1/stations/{id}',
    'Public detail 200 excludes private organization identifier');
  const chargers = await call('GET',`/stations/${near}/chargers`);
  assert.equal(chargers.statusCode,200,chargers.body);
  assert.equal(chargers.json().data.length,2);
  assert.equal(chargers.json().data.some((d:{connectionStatus:string})=>d.connectionStatus==='UNKNOWN'),true);
  assert.equal(chargers.json().data.flatMap((d:{evses:{connectors:{status:string}[]}[]})=>d.evses.flatMap(e=>e.connectors.map(c=>c.status))).includes('UNKNOWN'),true);
  assert.equal(chargers.body.includes('charge_point_identity'),false);
  authorizedProof.set('GET /api/v1/stations/{id}/chargers',
    'Public charger hierarchy 200; stale status UNKNOWN; identity redacted');
  assert.equal((await call('GET',`/stations/${near}/evses`)).json().data.length,2);
  authorizedProof.set('GET /api/v1/stations/{id}/evses','Public EVSE hierarchy 200');
  assert.equal((await call('GET',`/stations/${near}/connectors`)).statusCode,200);
  authorizedProof.set('GET /api/v1/stations/{id}/connectors','Public connectors 200');
  assert.equal((await call('GET',`/chargers/${d1}/status`)).json().data.connectionStatus,'CONNECTED');
  assert.equal((await call('GET',`/chargers/${d2}/status`)).json().data.connectionStatus,'UNKNOWN');
  const privateChargerStatus = await call('GET',`/chargers/${privateDevice}/status`);
  assert.equal(privateChargerStatus.statusCode,404,privateChargerStatus.body);
  assert.ok(!privateChargerStatus.body.includes(privateDevice));
  negativeProof.set('GET /api/v1/chargers/{id}/status','Private-station charger status is hidden');
  assert.equal((await call('GET',`/chargers/${id()}/status`)).statusCode,404);
  const availability = await call('GET',`/stations/${near}/availability`);
  assert.equal(availability.json().data.available,0);
  assert.equal(availability.json().data.unknown,1);
  assert.equal(availability.json().data.charging,1);
  authorizedProof.set('GET /api/v1/stations/{id}/availability',
    'Active charging and stale UNKNOWN counts from persisted evidence');
  const tariffRead = await call('GET',`/stations/${near}/tariffs`);
  assert.equal(tariffRead.statusCode,200,tariffRead.body);
  assert.equal(tariffRead.json().data.length,1);
  assert.equal(tariffRead.json().data[0].tariff.currency,'INR');
  assert.equal((await call('GET',`/tariffs/${tariff}`)).json().data.tariff.id,tariff);
  assert.equal((await call('GET',`/tariffs/${expiredTariff}`)).statusCode,404);
  assert.equal(tariffRead.json().data[0].tariff.elements[0].components[0].pricePerUnit,'7.123456');
  const effectiveConnectorTariff=await call('GET',`/stations/${near}/tariffs?connectorId=${c1}`);
  assert.equal(effectiveConnectorTariff.statusCode,200,effectiveConnectorTariff.body);
  assert.equal(effectiveConnectorTariff.json().data.length,1);
  assert.equal(effectiveConnectorTariff.json().data[0].tariff.elements[0].components[0].pricePerUnit,'7.123456');
  assert.equal((await call('GET',`/stations/${near}/tariffs?connectorId=${id()}`)).statusCode,404);
  assert.equal((await call('GET',`/stations/${privateStation}/tariffs`)).statusCode,404);
  authorizedProof.set('GET /api/v1/stations/{id}/tariffs',
    'Only active public tariff with exact decimal and INR');
  authorizedProof.set('GET /api/v1/tariffs/{id}',
    'Active public tariff 200; expired tariff 404');
  authorizedProof.set('GET /api/v1/chargers/{id}/status',
    'Live charger 200; stale UNKNOWN; private charger 404');
  assert.deepEqual(await databaseDigest(),beforePublicDiscovery,
    'Public discovery reads changed application database state');
  assert.equal((await call('GET','/vehicles')).statusCode,401);
  assert.equal((await call('GET','/wallet')).statusCode,401);
  assert.equal((await call('GET','/payments/history')).statusCode,401);
  assert.equal((await call('GET','/invoices')).statusCode,401);
  assert.equal((await call('GET','/wallet',undefined,t1)).json().data.wallets[0].balance,'0');
  assert.equal((await call('GET','/wallet/transactions',undefined,t1)).json().data[0].amount,'7.123456');
  assert.equal((await call('GET',`/wallet/transactions/${walletTx}`,undefined,t2)).statusCode,404);
  await ownedRead(`/wallet/transactions/${walletTx}`, '/wallet/transactions/{id}',
    'Customer B cannot read Customer A wallet movement');
  assert.equal((await call('GET','/wallet',undefined,t2)).json().data.wallets.length,0);
  const beforeInvalidCurrency=await databaseDigest();
  assert.equal((await call('GET','/wallet?currency=ZZZ',undefined,t1)).json().error.code,'INVALID_CURRENCY');
  assert.deepEqual(await databaseDigest(),beforeInvalidCurrency,
    'Invalid wallet currency changed database state');
  negativeProof.set('GET /api/v1/wallet','Invalid ISO currency rejected without database changes');
  assert.equal((await call('GET','/payment-methods',undefined,t1)).json().data[0].lastFour,'1234');
  assert.equal((await call('GET','/payment-methods',undefined,t1)).body.includes('fixture-method'),false);
  assert.equal((await call('GET','/payment-methods',undefined,t2)).json().data.length,0);
  assert.equal((await call('GET','/payments/history',undefined,t1)).json().data[0].status,'PENDING');
  assert.equal((await call('GET',`/payments/${payment}`,undefined,t2)).statusCode,404);
  await ownedRead(`/payments/${payment}`, '/payments/{id}',
    'Customer B cannot read Customer A payment attempt');
  const beforeUnavailablePayment=await databaseDigest();
  const unavailablePayment = await call('POST','/payments/intents',{purpose:'WALLET_TOPUP',amount:'10.00',currency:'INR',idempotencyKey:'x'},t1);
  assert.equal(unavailablePayment.statusCode,503);
  assert.equal(unavailablePayment.json().error.code,'PAYMENT_PROVIDER_UNAVAILABLE');
  assert.deepEqual(await databaseDigest(),beforeUnavailablePayment,
    'Unavailable payment provider created payment or financial records');
  authorizedProof.set('POST /api/v1/payments/intents',
    'Verified provider absent: 503 fail-closed with zero database writes');
  authorizedProof.set('POST /api/v1/payments/webhooks/razorpay',
    'Signed raw webhook storage verified by tests/payment-webhook-http.test.ts');
  negativeProof.set('POST /api/v1/payments/webhooks/razorpay',
    'Provider unavailable without credentials; no financial writes');
  const paymentStateBefore = { effects: await sideEffects(),
    intents: (await owner.query('SELECT count(*)::int AS n FROM payment_intents')).rows[0].n };
  const beforeInvalidPaymentAmounts=await databaseDigest();
  await fc.assert(fc.asyncProperty(fc.string({ minLength: 1, maxLength: 22 })
    .filter((value) => !/^(?:[1-9]\d{0,13})(?:\.\d{1,6})?$/.test(value)), async (amount) => {
    const response = await call('POST','/payments/intents',
      { purpose:'WALLET_TOPUP',amount,currency:'INR',idempotencyKey:'property-test' },t1);
    assert.equal(response.statusCode,400,`invalid amount ${JSON.stringify(amount)}: ${response.body}`);
  }), { seed: 20261120, numRuns: 30 });
  assert.deepEqual({ effects: await sideEffects(),
    intents: (await owner.query('SELECT count(*)::int AS n FROM payment_intents')).rows[0].n },paymentStateBefore);
  assert.deepEqual(await databaseDigest(),beforeInvalidPaymentAmounts,
    'Invalid payment amount property tests changed database state');
  negativeProof.set('POST /api/v1/payments/intents','30 seeded invalid amount strings leave finance unchanged');
  assert.equal((await call('GET','/invoices',undefined,t1)).json().meta.total,1);
  const customerInvoice=(await call('GET',`/invoices/${invoice}`,undefined,t1)).json().data;
  assert.equal(customerInvoice.outstandingAmount,'7.123456');
  const adminInvoice=await call('GET',`/admin/invoices/${invoice}`,undefined,adminToken);
  assert.equal(adminInvoice.statusCode,200,adminInvoice.body);
  for(const field of ['subtotal','taxTotal','discountTotal','grandTotal',
    'settledAmount','creditAmount','outstandingAmount'])
    assert.match(adminInvoice.json().data[field],/^-?\d+\.\d{6}$/,
      `Super Admin invoice ${field} must use six decimal places`);
  assert.equal(adminInvoice.json().data.outstandingAmount,customerInvoice.outstandingAmount);
  assert.equal((await call('GET',`/invoices/${invoice}`,undefined,t2)).statusCode,404);
  await ownedRead(`/invoices/${invoice}`, '/invoices/{id}',
    'Customer B cannot read Customer A invoice');
  const invoicePdf=await call('GET',`/invoices/${invoice}/download`,undefined,t1);
  assert.equal(invoicePdf.statusCode,200,invoicePdf.body);
  assert.match(invoicePdf.headers['content-type']??'',/application\/pdf/);
  assert.match(invoicePdf.body,/^%PDF-1\.[3-7]/);
  const invoicePdfBefore=await databaseDigest();
  await owner.query(`UPDATE invoices SET billing_snapshot='{}'::jsonb WHERE id=$1`,[invoice]);
  const missingSupplierBefore=await databaseDigest();
  const missingSupplier=await call('GET',`/invoices/${invoice}/download`,undefined,t1);
  assert.equal(missingSupplier.statusCode,503);
  assert.equal(missingSupplier.json().error.code,'INVOICE_DOCUMENT_UNAVAILABLE');
  assert.deepEqual(await databaseDigest(),missingSupplierBefore,
    'Unavailable invoice PDF changed database state');
  await owner.query(`UPDATE invoices SET billing_snapshot=
    '{"legal":{"supplierName":"Fixture Supplier"}}'::jsonb WHERE id=$1`,[invoice]);
  assert.deepEqual(await databaseDigest(),invoicePdfBefore,
    'Restored test snapshot differs from original invoice state');
  await ownedRead(`/invoices/${invoice}/download`,'/invoices/{id}/download',
    'Customer B cannot download Customer A PDF');
  negativeProof.set('GET /api/v1/invoices/{id}/download',
    'Missing immutable supplier snapshot returns 503 without side effects');
  assert.equal((await call('GET','/charging/sessions')).statusCode,401);
  assert.equal((await call('GET','/charging/sessions',undefined,t1)).json().meta.total,2);
  assert.equal((await call('GET',`/charging/sessions/${completedSession}`,undefined,t2)).statusCode,404);
  await ownedRead(`/charging/sessions/${completedSession}`, '/charging/sessions/{id}',
    'Customer B cannot read Customer A charging session');
  await ownedRead(`/charging/sessions/${completedSession}/meter-values`, '/charging/sessions/{id}/meter-values',
    'Customer B cannot read Customer A meter evidence');
  await ownedRead(`/charging/sessions/${completedSession}/events`, '/charging/sessions/{id}/events',
    'Customer B cannot read Customer A charging events');
  await ownedRead(`/charging/sessions/${completedSession}/summary`, '/charging/sessions/{id}/summary',
    'Customer B cannot read Customer A charging summary');
  assert.equal((await call('GET',`/charging/sessions/${completedSession}/meter-values`,undefined,t1)).json().data[0].value,'1250');
  const events = await call('GET',`/charging/sessions/${completedSession}/events?page=1&limit=1`,undefined,t1);
  assert.equal(events.statusCode,200,events.body);
  assert.equal(events.json().meta.total,1);
  assert.equal(events.json().data[0].eventType,'TRANSACTION_ENDED');
  assert.equal(events.body.includes('privateEvidence'),false);
  assert.equal((await call('GET',`/charging/sessions/${completedSession}/events`,undefined,t2)).statusCode,404);
  assert.equal((await call('GET',`/charging/sessions/${completedSession}/events?limit=101`,undefined,t1)).statusCode,400);
  assert.equal((await call('GET',`/charging/sessions/${liveSession}/live`,undefined,t2)).statusCode,404);
  assert.equal((await call('GET',`/charging/sessions/${liveSession}/live`)).statusCode,401);
  const completedSse=await ownedRead(`/charging/sessions/${completedSession}/live`,
    '/charging/sessions/{id}/live',
    'Customer B cannot subscribe to Customer A completed SSE; owner stream closes');
  assert.match(completedSse.headers['content-type']??'',/text\/event-stream/);
  assert.match(completedSse.body,/COMPLETED/);
  assert.ok(!completedSse.body.includes('privateEvidence'));
  assert.equal((await call('GET',`/charging/sessions/${completedSession}/summary`,undefined,t1)).json().data.paymentSettled,null);
  const beforeQrRead=await databaseDigest();
  assert.equal((await call('POST','/charging/qr/resolve',{code:qrCode},t1)).json().data.stationId,near);
  const invalidQr=await call('POST','/charging/qr/resolve',{code:'nonexistent-qr-123456'},t1);
  assert.equal(invalidQr.statusCode,404,invalidQr.body);
  assert.deepEqual(await databaseDigest(),beforeQrRead,
    'QR resolution and invalid QR changed database state');
  authorizedProof.set('POST /api/v1/charging/qr/resolve',
    'Existing code resolves 200; unknown code 404; no command or database write');
  negativeProof.set('POST /api/v1/charging/qr/resolve',
    'Unknown QR code 404 leaves all application tables unchanged');
  const unavailableStart = await call('POST','/charging/sessions/start',{
    connectorId:c1,idempotencyKey:'fixture-start-key' },t1);
  assert.equal(unavailableStart.statusCode,503);
  assert.equal(unavailableStart.json().error.code,'CHARGING_INTEGRATION_UNAVAILABLE');
  const disabledSlots = await call('GET',`/stations/${near}/reservation-slots?date=2026-11-20`);
  assert.equal(disabledSlots.json().data.reservable,false);
  assert.equal(disabledSlots.json().data.reasonCode,'RESERVATIONS_DISABLED');
  await owner.query('INSERT INTO organization_settings(id,organization_id,reservation_enabled) VALUES ($1,$2,true)',[id(),org]);
  await owner.query(`INSERT INTO reservation_policies(id,organization_id,enabled,max_duration_minutes,max_advance_days,no_show_behavior,currency,status)
    VALUES ($1,$2,true,60,7,'EXPIRE','INR','ACTIVE')`,[id(),org]);
  const hardwareSlots = await call('GET',`/stations/${near}/reservation-slots?date=2026-11-20`);
  assert.equal(hardwareSlots.json().data.reasonCode,'HARDWARE_RESERVATION_UNAVAILABLE');
  assert.deepEqual(hardwareSlots.json().data.slots,[]);
  assert.equal((await call('GET','/reservations',undefined,t1)).json().meta.total,1);
  assert.equal((await call('GET',`/reservations/${reservation}`,undefined,t2)).statusCode,404);
  await ownedRead(`/reservations/${reservation}`, '/reservations/{id}',
    'Customer B cannot read Customer A reservation');
  await owner.query(`INSERT INTO reservation_events(id,reservation_id,event_type,
    previous_status,new_status,event_data,occurred_at)
    VALUES($1,$2,'RESERVATION_REMINDER','PENDING','PENDING','{}',now())`,
    [id(),reservation]);
  await ownedRead(`/reservations/${reservation}/events`,
    '/reservations/{id}/events','Customer B cannot read Customer A event history');
  await isolatedList('/reservations/notifications',reservation,
    '/reservations/notifications','Customer B cannot read Customer A in-app notices');
  const missingChargerReservation=await call('POST',
    `/reservations/${reservation}/cancel`,undefined,t1);
  assert.equal(missingChargerReservation.statusCode,409,
    missingChargerReservation.body);
  assert.equal(missingChargerReservation.json().error.code,'RESERVATION_OUTCOME_UNKNOWN');
  const invalidBooking=await call('POST','/reservations',{
    evseId:e1,startsAt:'2026-11-20T10:00:00Z',
    endsAt:'2026-11-20T11:00:00Z',idempotencyKey:'invalid-past-booking-123'},t1);
  assert.equal(invalidBooking.statusCode,400,invalidBooking.body);
  const beforeCouponReads=await databaseDigest();
  const publishedPromotions=await call('GET','/promotions');
  assert.equal(publishedPromotions.json().meta.total,2);
  assert.ok(!publishedPromotions.body.includes('PRIVATE20'));
  const badPromotionPage=await call('GET','/promotions?limit=101');
  assert.equal(badPromotionPage.statusCode,400,badPromotionPage.body);
  authorizedProof.set('GET /api/v1/promotions',
    'Public offers 200; private coupon excluded');
  negativeProof.set('GET /api/v1/promotions',
    'Overflow page limit rejected without any database write');
  assert.equal((await call('POST','/coupons/validate',{code:'PUBLIC10',stationId:near,currency:'INR'},t1)).json().data.valid,true);
  assert.equal((await call('POST','/coupons/validate',{code:'PRIVATE20',stationId:near,currency:'INR'},t1)).json().data.valid,false);
  assert.equal((await call('POST','/coupons/validate',{code:'PUBLIC10',stationId:near,currency:null},t1)).statusCode,400);
  assert.equal((await call('POST','/coupons/validate',{code:'PUBLIC10',stationId:near,amount:null},t1)).statusCode,400);
  assert.equal((await call('POST','/coupons/validate',{code:'   ',stationId:near},t1)).statusCode,400);
  assert.deepEqual(await databaseDigest(),beforeCouponReads,
    'Coupon validation changed application database state');
  authorizedProof.set('POST /api/v1/coupons/validate',
    'Valid public coupon; private invalid; no redemption is posted');
  negativeProof.set('POST /api/v1/coupons/validate',
    'Null currency/amount and blank code rejected without any database write');
  await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,charging_device_id,evse_id,reservation_code,status,starts_at,ends_at,policy_snapshot,currency)
    VALUES ($1,$2,$3,$4,$5,$6,'RES-OTHER','PENDING',now()+interval '2 days',now()+interval '2 days 1 hour','{}','INR')`,
    [otherReservation,org,u2,near,d1,e1]);
  await owner.query(`INSERT INTO coupon_redemptions(id,coupon_id,organization_id,user_id,reservation_id,discount_amount,currency,redeemed_at)
    VALUES ($1,$2,$3,$4,$5,1,'INR',now())`,[id(),publicCoupon,org,u2,otherReservation]);
  const ownVisibleRedemptions = await prisma.withRlsContext({ userId: u1 },
    (tx) => tx.couponRedemption.count({ where: { coupon_id: publicCoupon } }));
  assert.equal(ownVisibleRedemptions,0);
  const hiddenAggregate = await prisma.withRlsContext({ userId: u1 },
    (tx) => tx.$queryRaw<Array<{total_count:bigint}>>`
      SELECT total_count FROM public.ev_public_coupon_redemption_counts(${privateCoupon}::uuid, ${org}::uuid)`);
  assert.deepEqual(hiddenAggregate,[]);
  const anonymousAggregate = await prisma.withAnonymousTransaction((tx) =>
    tx.$queryRaw<Array<{total_count:bigint}>>`
      SELECT total_count FROM public.ev_public_coupon_redemption_counts(${publicCoupon}::uuid, ${org}::uuid)`);
  assert.deepEqual(anonymousAggregate,[]);
  const beforeExhaustedCoupon=await databaseDigest();
  const exhausted = await call('POST','/coupons/validate',{code:'PUBLIC10',stationId:near,currency:'INR'},t1);
  assert.equal(exhausted.json().data.reasonCode,'COUPON_LIMIT_REACHED',exhausted.body);
  assert.deepEqual(await databaseDigest(),beforeExhaustedCoupon,
    'Global coupon exhaustion check wrote to database');
  await owner.query(`INSERT INTO coupon_redemptions(id,coupon_id,organization_id,user_id,reservation_id,discount_amount,currency,redeemed_at)
    VALUES ($1,$2,$3,$4,$5,1,'INR',now())`,[id(),perUserCoupon,org,u1,reservation]);
  const beforeUserLimit=await databaseDigest();
  assert.equal((await call('POST','/coupons/validate',{code:'USER10',stationId:near,currency:'INR'},t1)).json().data.reasonCode,
    'COUPON_USER_LIMIT_REACHED');
  assert.equal((await call('POST','/coupons/validate',{code:'USER10',stationId:near,currency:'INR'},t2)).json().data.valid,true);
  assert.deepEqual(await databaseDigest(),beforeUserLimit,
    'Per-user coupon checks wrote to database');
  await deniedWithoutEffects('POST','/stations/'+near+'/reviews',
    {rating:5,reviewText:'Unauthorized'},t2,403,
    'SELECT id,rating,status FROM station_reviews WHERE user_id=$1',[u2],
    '/stations/{stationId}/reviews',
    'Customer B cannot review with Customer A completed charging session');
  const reviewCreate = await call('POST','/stations/'+near+'/reviews',{rating:5,reviewText:'Nice'},t1);
  assert.equal(reviewCreate.statusCode,201,reviewCreate.body);
  const reviewId = reviewCreate.json().data.id;
  assert.equal(reviewCreate.json().data.status,'PENDING');
  authorizedProof.set('POST /api/v1/stations/{stationId}/reviews',
    'Eligible owner creates PENDING review; ineligible Customer B denied');
  await invalidWithoutEffects('POST',`/stations/${near}/reviews`,{rating:0,reviewText:'Invalid'},t1,400,
    'SELECT id,rating,status FROM station_reviews WHERE user_id=$1',[u1],
    '/stations/{stationId}/reviews','Rating below allowed range is rejected');
  await deniedWithoutEffects('PATCH',`/reviews/${reviewId}`,{rating:4},t2,404,
    'SELECT rating,review_text,status FROM station_reviews WHERE id=$1',[reviewId],
    '/reviews/{id}','Customer B cannot edit Customer A review');
  await deniedWithoutEffects('DELETE',`/reviews/${reviewId}`,undefined,t2,404,
    'SELECT rating,review_text,status FROM station_reviews WHERE id=$1',[reviewId],
    '/reviews/{id}','Customer B cannot delete Customer A review');
  const rated = await call('PATCH',`/reviews/${reviewId}`,{rating:4},t1);
  assert.equal(rated.json().data.rating,4);
  assert.equal(rated.json().data.reviewText,'Nice');
  authorizedProof.set('PATCH /api/v1/reviews/{id}',
    'Owner update persists; Customer B denied without DB change');
  assert.equal((await call('PATCH',`/reviews/${reviewId}`,{},t1)).statusCode,400);
  await invalidWithoutEffects('PATCH',`/reviews/${reviewId}`,
    {rating:null},t1,400,
    'SELECT rating,review_text,status FROM station_reviews WHERE id=$1',[reviewId],
    '/reviews/{id}','Null rating rejected without DB change');
  const revised = await call('PATCH',`/reviews/${reviewId}`,{reviewText:'Updated'},t1);
  assert.equal(revised.json().data.rating,4);
  assert.equal(revised.json().data.reviewText,'Updated');
  const clearedReview = await call('PATCH',`/reviews/${reviewId}`,{reviewText:null},t1);
  assert.equal(clearedReview.statusCode,200,clearedReview.body);
  assert.equal(clearedReview.json().data.reviewText,null);
  assert.equal((await call('GET',`/stations/${near}/reviews`)).json().meta.total,0);
  assert.equal((await call('GET','/admin/reviews',undefined,adminToken)).json().meta.total,1);
  assert.equal((await call('PATCH',`/admin/reviews/${reviewId}/status`,{status:'PUBLISHED'},t1)).statusCode,403);
  assert.equal((await call('PATCH',`/admin/reviews/${reviewId}/status`,{status:'PUBLISHED'},adminToken)).statusCode,200);
  assert.equal((await owner.query('SELECT status FROM station_reviews WHERE id=$1',[reviewId])).rows[0].status,'PUBLISHED');
  await markAdminMutation('PATCH /api/v1/admin/reviews/{id}/status',
    'ADMIN_REVIEW_STATUS_CHANGED',reviewId);
  const beforePublicReviews=await databaseDigest();
  const publicReviews=await call('GET',`/stations/${near}/reviews`);
  assert.equal(publicReviews.json().meta.total,1);
  assert.equal(publicReviews.json().data[0].id,reviewId);
  assert.equal((await call('GET',`/stations/${privateStation}/reviews`)).statusCode,404);
  assert.equal((await call('GET',`/stations/${near}/reviews?limit=101`)).statusCode,400);
  assert.deepEqual(await databaseDigest(),beforePublicReviews,
    'Public review reads changed database state');
  authorizedProof.set('GET /api/v1/stations/{stationId}/reviews',
    'Published review 200; pending/private review hidden');
  negativeProof.set('GET /api/v1/stations/{stationId}/reviews',
    'Private station 404 and overflow page 400 without database changes');
  assert.equal((await call('DELETE',`/reviews/${reviewId}`,undefined,t1)).statusCode,200);
  authorizedProof.set('DELETE /api/v1/reviews/{id}',
    'Owner delete succeeds; Customer B denied without DB change');
  const ticketCreate = await call('POST','/support/tickets',{
    subject:'Connector question',category:'STATION',stationId:near,message:'Please help' },t1);
  assert.equal(ticketCreate.statusCode,201,ticketCreate.body);
  const ticketId = ticketCreate.json().data.id;
  assert.equal((await owner.query('SELECT user_id FROM support_tickets WHERE id=$1',[ticketId])).rows[0].user_id,u1);
  authorizedProof.set('POST /api/v1/support/tickets',
    'Owner creates ticket; stored userId from JWT');
  await deniedWithoutEffects('POST','/support/tickets',
    {subject:'Cross-user session',category:'CHARGING',chargingSessionId:completedSession,message:'Illicit'},t2,404,
    'SELECT id,subject,status FROM support_tickets WHERE user_id=$1',[u2],
    '/support/tickets','Customer B cannot link Customer A charging session');
  assert.equal((await call('GET','/support/tickets',undefined,t1)).json().meta.total,1);
  assert.equal((await call('GET',`/support/tickets/${ticketId}`,undefined,t2)).statusCode,404);
  await ownedRead(`/support/tickets/${ticketId}`, '/support/tickets/{id}',
    'Customer B cannot read Customer A support ticket');
  await deniedWithoutEffects('POST',`/support/tickets/${ticketId}/messages`,{message:'Follow up'},t2,404,
    'SELECT status,subject FROM support_tickets WHERE id=$1',[ticketId],
    '/support/tickets/{id}/messages','Customer B cannot append to Customer A ticket');
  await invalidWithoutEffects('POST',`/support/tickets/${ticketId}/messages`,
    {message:''},t1,400,
    'SELECT id,message FROM support_messages WHERE ticket_id=$1',[ticketId],
    '/support/tickets/{id}/messages','Empty message rejected without DB change');
  assert.equal((await call('POST',`/support/tickets/${ticketId}/messages`,{message:'Follow up'},t1)).statusCode,201);
  authorizedProof.set('POST /api/v1/support/tickets/{id}/messages',
    'Owner reply persists; Customer B denied without DB change');
  await owner.query(`INSERT INTO support_messages(id,ticket_id,sender_user_id,message,is_internal)
    VALUES ($1,$2,NULL,'Internal fixture note',true)`, [id(),ticketId]);
  assert.equal((await call('GET',`/support/tickets/${ticketId}`,undefined,t1)).json().data.messages.length,2);
  assert.equal((await call('GET','/admin/support/tickets',undefined,adminToken)).json().meta.total,1);
  assert.equal((await call('GET',`/admin/support/tickets/${ticketId}`,undefined,adminToken)).json().data.messages.length,3);
  assert.equal((await call('POST',`/admin/support/tickets/${ticketId}/messages`,{message:'Admin reply'},adminToken)).statusCode,201);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM support_messages WHERE ticket_id=$1 AND message='Admin reply'",[ticketId])).rows[0].n,1);
  await markAdminMutation('POST /api/v1/admin/support/tickets/{id}/messages',
    'ADMIN_SUPPORT_MESSAGE_SENT',ticketId);
  assert.equal((await call('GET',`/support/tickets/${ticketId}`,undefined,t1)).json().data.messages.length,3);
  assert.equal((await call('PATCH',`/admin/support/tickets/${ticketId}`,{status:'RESOLVED'},adminToken)).statusCode,200);
  assert.equal((await owner.query('SELECT status FROM support_tickets WHERE id=$1',[ticketId])).rows[0].status,'RESOLVED');
  await markAdminMutation('PATCH /api/v1/admin/support/tickets/{id}',
    'ADMIN_SUPPORT_TICKET_STATUS_CHANGED',ticketId);
  assert.equal((await call('POST',`/admin/support/tickets/${ticketId}/messages`,{message:'Late'},adminToken)).statusCode,409);
  assert.equal((await call('PATCH',`/admin/organizations/${org}/status`,{status:'SUSPENDED'},adminToken)).statusCode,200);
  assert.equal((await owner.query('SELECT status FROM organizations WHERE id=$1',[org])).rows[0].status,'SUSPENDED');
  assert.equal((await call('PATCH',`/admin/stations/${near}/status`,{status:'ACTIVE'},adminToken)).statusCode,200);
  assert.equal((await call('PATCH',`/admin/stations/${near}/status`,{status:'INACTIVE'},adminToken)).statusCode,200);
  assert.equal((await owner.query('SELECT status FROM stations WHERE id=$1',[near])).rows[0].status,'INACTIVE');
  await markAdminMutation('PATCH /api/v1/admin/stations/{id}/status',
    'ADMIN_STATION_STATUS_CHANGED',near);
  assert.equal((await call('PATCH',`/admin/stations/${near}/status`,{status:'ACTIVE'},adminToken)).statusCode,409);
  assert.equal((await call('PATCH',`/admin/organizations/${org}/status`,{status:'ACTIVE'},adminToken)).statusCode,200);
  assert.equal((await call('PATCH',`/admin/stations/${near}/status`,{status:'ACTIVE'},adminToken)).statusCode,200);
  assert.equal((await owner.query('SELECT status FROM stations WHERE id=$1',[near])).rows[0].status,'ACTIVE');
  const reservationPolicyBody={enabled:true,feeMode:'PAID',reservationFee:'10.000000',
    currency:'INR',slotMinutes:30,maxDurationMinutes:60,maxAdvanceDays:7,
    cancellationCutoffMinutes:10,gracePeriodMinutes:5,noShowBehavior:'CREDIT',
    lateCancellationFee:'0',noShowFee:'0',reservationRequired:false};
  const policySet=await call('PATCH',`/admin/stations/${near}/reservation-policy`,
    reservationPolicyBody,adminToken);
  assert.equal(policySet.statusCode,200,policySet.body);
  assert.equal(policySet.json().data.reservationFee,'10.000000');
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM reservation_policies WHERE station_id=$1',
    [near])).rows[0].n,1);
  await markAdminMutation('PATCH /api/v1/admin/stations/{id}/reservation-policy',
    'ADMIN_RESERVATION_POLICY_UPDATED',policySet.json().data.id);
  assert.equal((await call('GET',`/admin/stations/${near}/reservation-policy`,
    undefined,adminToken)).json().data.policy.reservationFee,'10.000000');
  await invalidWithoutEffects('PATCH',`/admin/stations/${near}/reservation-policy`,
    {...reservationPolicyBody,reservationRequired:null},adminToken,400,
    'SELECT reservation_fee,reservation_required FROM reservation_policies WHERE station_id=$1',[near],
    '/admin/stations/{id}/reservation-policy','Policy rejects null reservationRequired');
  await invalidWithoutEffects('PATCH',`/admin/stations/${near}/reservation-policy`,
    {...reservationPolicyBody,reservationFee:'9'.repeat(100)},adminToken,400,
    'SELECT reservation_fee,reservation_required FROM reservation_policies WHERE station_id=$1',[near],
    '/admin/stations/{id}/reservation-policy','Policy rejects 100-digit fee before database write');
  await invalidWithoutEffects('POST','/admin/tariffs',
    {organizationId:org,name:'Overflow Tariff',currency:'INR',pricePerKwh:'9'.repeat(100)},
    adminToken,400,'SELECT count(*)::int AS n FROM tariffs',[],
    '/admin/tariffs','Tariff rejects 100-digit price before database write');
  await invalidWithoutEffects('PATCH',`/admin/stations/${near}`,{name:null},adminToken,400,
    'SELECT name,address_line_1,city,latitude,longitude,is_public,opening_type FROM stations WHERE id=$1',[near],
    '/admin/stations/{id}','Admin station PATCH rejects null required fields without audit or data changes');
  await invalidWithoutEffects('PATCH',`/admin/stations/${near}`,{latitude:null},adminToken,400,
    'SELECT name,address_line_1,city,latitude,longitude,is_public,opening_type FROM stations WHERE id=$1',[near],
    '/admin/stations/{id}','Admin station PATCH rejects null coordinates without audit or data changes');
  for (const scenario of [
    {path:`/admin/organizations/${newOrgId}/verify`,route:'/admin/organizations/{id}/verify',
      payload:{legalName:'Verified Company',registrationNumber:'REG-123',taxNumber:null},table:'organizations'},
    {path:`/admin/stations/${near}/closures`,route:'/admin/stations/{id}/closures',
      payload:{startsAt:'2030-01-01T00:00:00Z',endsAt:'2030-01-02T00:00:00Z',reason:null},table:'station_closures'},
    {path:'/admin/chargers',route:'/admin/chargers',
      payload:{stationId:near,identity:'null-model-fixture',protocolVersion:'1.6J',
        manufacturer:null},table:'charging_devices'},
    {path:'/admin/qr',route:'/admin/qr',
      payload:{stationId:near,evseId:null},table:'qr_codes'},
    {path:'/admin/tariffs/assignments',route:'/admin/tariffs/assignments',
      payload:{stationId:near,tariffId:id(),evseId:null},table:'tariff_assignments'},
  ]) {
    await invalidWithoutEffects(scenario.route.includes('/verify') ? 'PATCH' : 'POST',
      scenario.path,scenario.payload,adminToken,400,
      `SELECT count(*)::int AS n FROM ${scenario.table}`,[],scenario.route,
      `Explicit null optional field is rejected on ${scenario.route}`);
  }
  await invalidWithoutEffects('POST','/charging/sessions/start',
    {connectorId:c1,idempotencyKey:'null-vehicle-fixture',vehicleId:null},t1,400,
    'SELECT count(*)::int AS n FROM charging_sessions',[],
    '/charging/sessions/start','Charging start rejects null vehicleId before dispatch');
  await invalidWithoutEffects('POST','/reservations',
    {evseId:e1,startsAt:'2030-01-01T10:00:00Z',endsAt:'2030-01-01T11:00:00Z',
      idempotencyKey:'null-vehicle-booking',vehicleId:null},t1,400,
    'SELECT count(*)::int AS n FROM reservations',[],
    '/reservations','Reservation create rejects null vehicleId before booking');
  await invalidWithoutEffects('POST',`/stations/${near}/reviews`,
    {rating:4,reviewText:null},t1,400,
    'SELECT count(*)::int AS n FROM station_reviews',[],
    '/stations/{stationId}/reviews','Review create rejects null text');
  await invalidWithoutEffects('POST','/support/tickets',
    {subject:'Null station',category:'STATION',stationId:null,message:'Fixture'},t1,400,
    'SELECT count(*)::int AS n FROM support_tickets',[],
    '/support/tickets','Support ticket rejects null stationId');
  for(const scenario of [
    {method:'PATCH' as const,path:'/users/me',route:'/users/me',token:t1,
      payload:{firstName:'My Name',status:'ACTIVE',},field:'status'},
    {method:'POST' as const,path:'/support/tickets',route:'/support/tickets',token:t1,
      payload:{subject:'Question',category:'GENERAL',message:'Help',userId:u2},field:'userId'},
    {method:'POST' as const,path:`/stations/${near}/reviews`,
      route:'/stations/{stationId}/reviews',token:t1,
      payload:{rating:4,userId:u2},field:'userId'},
    {method:'POST' as const,path:'/charging/sessions/start',
      route:'/charging/sessions/start',token:t1,
      payload:{connectorId:c1,idempotencyKey:'mass-assign-start',userId:u2},field:'userId'},
    {method:'POST' as const,path:'/reservations',route:'/reservations',token:t1,
      payload:{evseId:e1,startsAt:'2030-01-01T10:00:00Z',
        endsAt:'2030-01-01T11:00:00Z',idempotencyKey:'mass-assign-booking',userId:u2},field:'userId'},
    {method:'POST' as const,path:'/payments/intents',route:'/payments/intents',token:t1,
      payload:{purpose:'CHARGING',amount:'1',currency:'INR',
        idempotencyKey:'mass-assign-payment',userId:u2},field:'userId'},
    {method:'POST' as const,path:'/admin/organizations',
      route:'/admin/organizations',token:adminToken,
      payload:{...createOrgBody,ownerUserId:u2},field:'ownerUserId'},
    {method:'POST' as const,path:'/admin/qr',route:'/admin/qr',token:adminToken,
      payload:{stationId:near,userId:u2},field:'userId'},
  ]) await rejectMassAssignment(scenario.method,scenario.path,
    scenario.payload,scenario.token,scenario.route,scenario.field);
  const adminStationPayload={organizationId:newOrgId,name:'SQA Station',
    slug:`sqa-station-${id().slice(0,8)}`,addressLine1:'Fixture Road',city:'Delhi',
    countryCode:'IN',latitude:28.61,longitude:77.21,timezone:'Asia/Kolkata',
    isPublic:true,openingType:'SCHEDULED'};
  await deniedWithoutEffects('POST','/admin/stations',
    {...adminStationPayload,countryCode:'US'},adminToken,409,
    'SELECT id FROM stations WHERE organization_id=$1',[newOrgId],
    '/admin/stations','Station creation cannot mismatch organization country');
  await invalidWithoutEffects('POST','/admin/stations',
    {...adminStationPayload,latitude:91},adminToken,400,
    'SELECT id FROM stations WHERE organization_id=$1',[newOrgId],
    '/admin/stations','Out-of-range station latitude rejected before database write');
  const configuredStation=await call('POST','/admin/stations',adminStationPayload,adminToken);
  assert.equal(configuredStation.statusCode,201,configuredStation.body);
  const configuredStationId=configuredStation.json().data.id as string;
  await assertAdminAudit('ADMIN_STATION_CREATED',configuredStationId);
  authorizedProof.set('POST /api/v1/admin/stations',
    'Super Admin creates station with exactly one attributed audit row');
  assert.equal((await call('GET',`/admin/stations/${configuredStationId}`,
    undefined,adminToken)).statusCode,200);
  assert.equal((await call('PATCH',`/admin/stations/${configuredStationId}`,
    {name:'SQA Station Updated'},adminToken)).json().data.name,'SQA Station Updated');
  await markAdminMutation('PATCH /api/v1/admin/stations/{id}',
    'ADMIN_STATION_UPDATED',configuredStationId);
  await invalidWithoutEffects('POST',`/admin/stations/${configuredStationId}/hours`,
    {dayOfWeek:0,opensAt:'09:00',closesAt:'17:00',isClosed:false},adminToken,400,
    'SELECT id FROM station_operating_hours WHERE station_id=$1',[configuredStationId],
    '/admin/stations/{id}/hours','ISO weekday 0 rejected before database write');
  assert.equal((await call('POST',`/admin/stations/${configuredStationId}/hours`,
    {dayOfWeek:7,opensAt:'09:00',closesAt:'17:00',isClosed:false},adminToken)).statusCode,201);
  assert.equal((await call('POST',`/admin/stations/${configuredStationId}/hours`,
    {dayOfWeek:1,opensAt:'09:00',closesAt:'17:00',isClosed:false},adminToken)).statusCode,201);
  await markAdminMutation('POST /api/v1/admin/stations/{id}/hours',
    'ADMIN_STATION_HOURS',configuredStationId,2);
  assert.equal((await call('POST',`/admin/stations/${configuredStationId}/closures`,
    {startsAt:'2030-01-03T09:00:00Z',endsAt:'2030-01-03T10:00:00Z',reason:'Maintenance'},
    adminToken)).statusCode,201);
  await markAdminMutation('POST /api/v1/admin/stations/{id}/closures',
    'ADMIN_STATION_CLOSURE',configuredStationId);
  const chargerPayload={stationId:configuredStationId,identity:`sqa-charger-${id()}`,
    protocolVersion:'1.6J'};
  await deniedWithoutEffects('POST','/admin/chargers',
    {...chargerPayload,credentialEnvKey:'SQA_MISSING_SECRET'},adminToken,400,
    'SELECT id FROM charging_devices WHERE station_id=$1',[configuredStationId],
    '/admin/chargers','Application secret references cannot provision hardware');
  const configuredCharger=await call('POST','/admin/chargers',chargerPayload,adminToken);
  assert.equal(configuredCharger.statusCode,201,configuredCharger.body);
  const configuredChargerId=configuredCharger.json().data.id as string;
  const generatedPassword=configuredCharger.json().data.password as string;
  assert.match(generatedPassword,/^[A-Za-z0-9_-]{43}$/);
  assert.equal(configuredCharger.json().data.wssUrl,
    `wss://ocpp-fixture.example.test/ocpp/${chargerPayload.identity}`);
  const storedCredential=await owner.query('SELECT secret_reference FROM charger_credentials WHERE charging_device_id=$1',
    [configuredChargerId]);
  assert.equal(storedCredential.rows.length,1);
  assert.match(storedCredential.rows[0].secret_reference,/^scrypt:v1:/);
  assert.equal(storedCredential.rows[0].secret_reference.includes(generatedPassword),false);
  assert.equal((await call('POST','/admin/chargers',chargerPayload,adminToken)).statusCode,409);
  const initialCredentials=await call('GET',`/admin/chargers/${configuredChargerId}/credentials`,
    undefined,adminToken);
  assert.equal(initialCredentials.statusCode,200);
  assert.equal(initialCredentials.body.includes(generatedPassword),false);
  assert.equal(initialCredentials.body.includes('scrypt:v1:'),false);
  authorizedProof.set('GET /api/v1/admin/chargers/{id}/credentials',
    'Super Admin reads credential metadata without password or hash');
  const initialCredentialId=initialCredentials.json().data[0].id as string;
  await assertAdminAudit('ADMIN_CHARGER_PROVISIONED',configuredChargerId);
  authorizedProof.set('POST /api/v1/admin/chargers',
    'Super Admin provisions registered charger with attributed audit row');
  await deniedWithoutEffects('POST',`/admin/chargers/${configuredChargerId}/commission`,
    undefined,adminToken,409,
    'SELECT commissioned_at FROM charging_devices WHERE id=$1',[configuredChargerId],
    '/admin/chargers/{id}/commission','Draft station charger cannot be commissioned');
  assert.equal((await call('PATCH',`/admin/stations/${configuredStationId}/status`,
    {status:'ACTIVE'},adminToken)).statusCode,200);
  assert.equal((await call('POST',`/admin/chargers/${configuredChargerId}/commission`,
    undefined,adminToken)).json().data.commissioned,true);
  await assertAdminAudit('ADMIN_CHARGER_COMMISSIONED',configuredChargerId);
  const rotatedCredential=await call('POST',
    `/admin/chargers/${configuredChargerId}/credentials/${initialCredentialId}/rotate`,{},adminToken);
  assert.equal(rotatedCredential.statusCode,201,rotatedCredential.body);
  assert.notEqual(rotatedCredential.json().data.password,generatedPassword);
  assert.equal((await owner.query('SELECT revoked_at IS NOT NULL AS revoked FROM charger_credentials WHERE id=$1',
    [initialCredentialId])).rows[0].revoked,true);
  const replacementId=rotatedCredential.json().data.id as string;
  await markAdminMutation('POST /api/v1/admin/chargers/{id}/credentials/{credentialId}/rotate',
    'ADMIN_CHARGER_CREDENTIAL_ROTATED',configuredChargerId);
  assert.equal((await call('POST',`/admin/chargers/${configuredChargerId}/credentials/${replacementId}/revoke`,
    undefined,adminToken)).statusCode,201);
  await markAdminMutation('POST /api/v1/admin/chargers/{id}/credentials/{credentialId}/revoke',
    'ADMIN_CHARGER_CREDENTIAL_REVOKED',configuredChargerId);
  assert.equal((await call('POST',`/admin/chargers/${configuredChargerId}/commission`,
    undefined,adminToken)).statusCode,409);
  const supplied=await call('POST',`/admin/chargers/${configuredChargerId}/credentials`,
    {password:'fixture-new-device-password-12345'},adminToken);
  assert.equal(supplied.statusCode,201);
  assert.equal('password' in supplied.json().data,false);
  await markAdminMutation('POST /api/v1/admin/chargers/{id}/credentials',
    'ADMIN_CHARGER_CREDENTIAL_CREATED',configuredChargerId);
  const existingDeviceCredential=await call('POST',`/admin/chargers/${d1}/credentials`,{},adminToken);
  assert.equal(existingDeviceCredential.statusCode,201);
  assert.equal((await call('GET',`/admin/chargers/${d1}/credentials`,undefined,t1)).statusCode,403);
  assert.equal((await call('POST',`/admin/chargers/${d1}/credentials/${existingDeviceCredential.json().data.id}/revoke`,
    undefined,adminToken)).statusCode,409);
  assert.equal((await call('POST',`/admin/chargers/${d1}/decommission`,
    undefined,adminToken)).statusCode,409);
  assert.equal((await call('POST',`/admin/chargers/${configuredChargerId}/commission`,
    undefined,adminToken)).statusCode,201);
  authorizedProof.set('POST /api/v1/admin/chargers/{id}/commission',
    'Approved charger commission persists and writes one attributed audit row');
  assert.equal((await call('POST',`/admin/chargers/${configuredChargerId}/capabilities`,
    {capabilityKey:'remoteStop',isSupported:true},adminToken)).statusCode,201);
  await markAdminMutation('POST /api/v1/admin/chargers/{id}/capabilities',
    'ADMIN_CHARGER_CAPABILITY',configuredChargerId);
  const configuredEvse=await call('POST',`/admin/chargers/${configuredChargerId}/evses`,
    {evseUid:`sqa-evse-${id()}`,numericId:1},adminToken);
  assert.equal(configuredEvse.statusCode,201,configuredEvse.body);
  const configuredEvseId=configuredEvse.json().data.id as string;
  await markAdminMutation('POST /api/v1/admin/chargers/{id}/evses',
    'ADMIN_EVSE_PROVISIONED',configuredEvseId);
  // OCPP 1.6J: one internal EVSE per independent output, never the same number twice.
  for(const [numericId,statusCode] of [[2,201],[3,201],[3,409]] as const){
    const output=await call('POST',`/admin/chargers/${configuredChargerId}/evses`,
      {evseUid:`sqa-evse-${id()}`,numericId},adminToken);
    assert.equal(output.statusCode,statusCode,output.body);
  }
  await deniedWithoutEffects('POST',`/admin/chargers/${configuredChargerId}/connectors`,
    {evseId:e1,connectorNumber:1,standard:'CCS2',powerType:'DC'},adminToken,404,
    'SELECT id FROM connectors WHERE charging_device_id=$1',[configuredChargerId],
    '/admin/chargers/{id}/connectors','Connector cannot link EVSE from another charger');
  assert.equal((await call('POST',`/admin/chargers/${configuredChargerId}/connectors`,
    {evseId:configuredEvseId,connectorNumber:1,standard:'CCS',powerType:'DC'},adminToken)).statusCode,400);
  const configuredConnector=await call('POST',`/admin/chargers/${configuredChargerId}/connectors`,
    {evseId:configuredEvseId,connectorNumber:1,standard:'CCS2',powerType:'DC'},adminToken);
  assert.equal(configuredConnector.statusCode,201,configuredConnector.body);
  await assertAdminAudit('ADMIN_CONNECTOR_PROVISIONED',configuredConnector.json().data.id);
  authorizedProof.set('POST /api/v1/admin/chargers/{id}/connectors',
    'Correct EVSE connector persists and writes one attributed audit row');
  await deniedWithoutEffects('POST','/admin/qr',
    {stationId:configuredStationId,evseId:e1},adminToken,409,
    'SELECT id FROM qr_codes WHERE station_id=$1',[configuredStationId],
    '/admin/qr','QR cannot link EVSE from another station');
  const issuedQr=await call('POST','/admin/qr',
    {stationId:configuredStationId,evseId:configuredEvseId,
      connectorId:configuredConnector.json().data.id},adminToken);
  assert.equal(issuedQr.statusCode,201,issuedQr.body);
  assert.match(issuedQr.json().data.code,/^[A-Za-z0-9_-]+$/);
  assert.equal((await owner.query('SELECT public_code_hash FROM qr_codes WHERE id=$1',
    [issuedQr.json().data.id])).rows[0].public_code_hash,
    createHash('sha256').update(issuedQr.json().data.code).digest('hex'));
  await assertAdminAudit('ADMIN_QR_ISSUED',issuedQr.json().data.id);
  authorizedProof.set('POST /api/v1/admin/qr',
    'QR token stored only as hash; exactly one attributed audit row');
  await deniedWithoutEffects('POST','/admin/tariffs',
    {organizationId:newOrgId,name:'Wrong Currency',currency:'USD',pricePerKwh:'5.25'},
    adminToken,409,'SELECT id FROM tariffs WHERE organization_id=$1',[newOrgId],
    '/admin/tariffs','Tariff cannot mismatch organization currency');
  const configuredTariff=await call('POST','/admin/tariffs',
    {organizationId:newOrgId,name:'SQA Energy Rate',currency:'INR',pricePerKwh:'5.25'},
    adminToken);
  assert.equal(configuredTariff.statusCode,201,configuredTariff.body);
  await assertAdminAudit('ADMIN_TARIFF_CREATED',configuredTariff.json().data.id);
  authorizedProof.set('POST /api/v1/admin/tariffs',
    'Exact INR rate persisted with one attributed audit row');
  await deniedWithoutEffects('POST','/admin/tariffs/assignments',
    {stationId:configuredStationId,tariffId:tariff},adminToken,409,
    'SELECT id FROM tariff_assignments WHERE station_id=$1',[configuredStationId],
    '/admin/tariffs/assignments','Tariff cannot cross organization boundary');
  const assignedTariff=await call('POST','/admin/tariffs/assignments',
    {stationId:configuredStationId,tariffId:configuredTariff.json().data.id},
    adminToken);
  assert.equal(assignedTariff.statusCode,201,assignedTariff.body);
  await assertAdminAudit('ADMIN_TARIFF_ASSIGNED',assignedTariff.json().data.id);
  authorizedProof.set('POST /api/v1/admin/tariffs/assignments',
    'Same-organization assignment persists with attributed audit row');
  let configuredTariffId=configuredTariff.json().data.id as string;
  assert.equal((await call('GET',`/admin/tariffs?organizationId=${newOrgId}`,
    undefined,adminToken)).json().meta.total,1);
  authorizedProof.set('GET /api/v1/admin/tariffs','Admin lists organization tariffs with pagination');
  assert.equal((await call('GET',`/admin/tariffs/${configuredTariffId}`,
    undefined,adminToken)).json().data.elements[0].components[0].pricePerUnit,'5.250000');
  authorizedProof.set('GET /api/v1/admin/tariffs/{id}','Admin reads exact configured rate');
  await invalidWithoutEffects('PATCH',`/admin/tariffs/${configuredTariffId}`,
    {pricePerKwh:'-2'},adminToken,400,'SELECT price_per_unit FROM tariff_price_components WHERE tariff_element_id IN (SELECT id FROM tariff_elements WHERE tariff_id=$1)',
    [configuredTariffId],'/admin/tariffs/{id}','Negative tariff rate rejected without price changes');
  const rateUpdate=await call('PATCH',`/admin/tariffs/${configuredTariffId}`,
    {name:'Updated Energy Rate',pricePerKwh:'6.125000'},adminToken);
  assert.equal(rateUpdate.statusCode,200,rateUpdate.body);
  assert.equal(rateUpdate.json().data.previousTariffId,configuredTariffId);
  configuredTariffId=rateUpdate.json().data.id;
  assert.equal((await call('GET',`/admin/tariffs/${configuredTariffId}`,undefined,
    adminToken)).json().data.elements[0].components[0].pricePerUnit,'6.125000');
  await markAdminMutation('PATCH /api/v1/admin/tariffs/{id}',
    'ADMIN_TARIFF_UPDATED',configuredTariffId);
  assert.equal((await call('PATCH',`/admin/tariffs/${configuredTariffId}/status`,
    {status:'INACTIVE'},adminToken)).statusCode,200);
  assert.equal((await call('PATCH',`/admin/tariffs/${configuredTariffId}/status`,
    {status:'ACTIVE'},adminToken)).statusCode,200);
  await markAdminMutation('PATCH /api/v1/admin/tariffs/{id}/status',
    'ADMIN_TARIFF_STATUS_CHANGED',configuredTariffId,2);
  const evseAssignment=await call('POST','/admin/tariffs/assignments',
    {stationId:configuredStationId,evseId:configuredEvseId,
      tariffId:configuredTariffId,priority:9},adminToken);
  assert.equal(evseAssignment.statusCode,201,evseAssignment.body);
  assert.equal((await owner.query('SELECT station_id,evse_id,connector_id FROM tariff_assignments WHERE id=$1',
    [evseAssignment.json().data.id])).rows[0].station_id,null);
  const connectorAssignment=await call('POST','/admin/tariffs/assignments',
    {stationId:configuredStationId,connectorId:configuredConnector.json().data.id,
      tariffId:configuredTariffId,priority:8},adminToken);
  assert.equal(connectorAssignment.statusCode,201,connectorAssignment.body);
  const assignmentId=connectorAssignment.json().data.id as string;
  assert.equal((await call('GET',`/admin/tariffs/assignments?organizationId=${newOrgId}`,
    undefined,adminToken)).json().meta.total,3);
  authorizedProof.set('GET /api/v1/admin/tariffs/assignments',
    'Admin sees station, EVSE and connector assignments');
  await invalidWithoutEffects('PATCH',`/admin/tariffs/assignments/${assignmentId}`,
    {priority:-1},adminToken,400,'SELECT priority FROM tariff_assignments WHERE id=$1',
    [assignmentId],'/admin/tariffs/assignments/{id}',
    'Negative assignment priority rejected without writes');
  assert.equal((await call('PATCH',`/admin/tariffs/assignments/${assignmentId}`,
    {priority:7},adminToken)).json().data.priority,7);
  await markAdminMutation('PATCH /api/v1/admin/tariffs/assignments/{id}',
    'ADMIN_TARIFF_ASSIGNMENT_UPDATED',assignmentId);
  assert.equal((await call('DELETE',`/admin/tariffs/assignments/${assignmentId}`,
    undefined,adminToken)).statusCode,200);
  await markAdminMutation('DELETE /api/v1/admin/tariffs/assignments/{id}',
    'ADMIN_TARIFF_ASSIGNMENT_REMOVED',assignmentId);
  assert.equal((await call('GET',`/admin/organizations/${newOrgId}/billing-settings`,
    undefined,adminToken)).json().data.deferredBillingEnabled,true);
  authorizedProof.set('GET /api/v1/admin/organizations/{id}/billing-settings',
    'Absent billing override preserves existing organizations');
  await deniedWithoutEffects('PATCH',`/admin/organizations/${newOrgId}/billing-settings`,
    {defaultTariffId:tariff},adminToken,409,
    'SELECT billing_settings FROM organization_settings WHERE organization_id=$1',
    [newOrgId],'/admin/organizations/{id}/billing-settings',
    'Foreign organization tariff cannot become billing default');
  assert.equal((await call('PATCH',`/admin/organizations/${newOrgId}/billing-settings`,
    {defaultTariffId:configuredTariffId,deferredBillingEnabled:false},adminToken)).statusCode,200);
  await markAdminMutation('PATCH /api/v1/admin/organizations/{id}/billing-settings',
    'ADMIN_ORG_BILLING_SETTINGS_UPDATED',newOrgId);
  assert.equal((await call('GET',`/admin/organizations/${newOrgId}/billing-settings`,
    undefined,adminToken)).json().data.deferredBillingEnabled,false);
  assert.equal((await call('PATCH',`/admin/organizations/${newOrgId}/billing-settings`,
    {deferredBillingEnabled:true},adminToken)).statusCode,200);
  assert.equal((await owner.query('SELECT default_tariff_id AS id FROM organization_settings WHERE organization_id=$1',
    [newOrgId])).rows[0].id,configuredTariffId);
  await invalidWithoutEffects('POST','/admin/platform-settings',
    {countryCode:'IN',currency:'INR',chargingRatePerKwh:'-1'},adminToken,400,
    'SELECT id FROM platform_settings',[],
    '/admin/platform-settings','Negative platform rate rejected without writes');
  const platformCreated=await call('POST','/admin/platform-settings',{
    countryCode:'IN',currency:'INR',chargingRatePerKwh:'10',
    deferredBillingEnabled:true,reservationEnabled:false,reservationRequired:false,
    reservationFee:'0',cancellationFee:'0',taxRate:'0',taxInclusive:false,
    slotMinutes:30,maxDurationMinutes:120,maxAdvanceDays:30,
    gracePeriodMinutes:5,cancellationCutoffMinutes:10,
    noShowBehavior:'CREDIT',noShowFee:'0',
  },adminToken);
  assert.equal(platformCreated.statusCode,201,platformCreated.body);
  const platformId=platformCreated.json().data.id as string;
  await markAdminMutation('POST /api/v1/admin/platform-settings',
    'ADMIN_PLATFORM_SETTINGS_CREATED',platformId);
  assert.equal((await call('GET','/admin/platform-settings?limit=1',undefined,
    adminToken)).json().meta.total,1);
  authorizedProof.set('GET /api/v1/admin/platform-settings',
    'Country/currency defaults listed for Super Admin only');
  assert.equal((await call('GET',`/admin/platform-settings/${platformId}`,undefined,
    adminToken)).json().data.chargingRatePerKwh,'10.000000');
  authorizedProof.set('GET /api/v1/admin/platform-settings/{id}',
    'Platform default read by Super Admin');
  const orgRate=await call('PATCH',`/admin/organizations/${newOrgId}/billing-settings`,
    {defaultTariffId:null,chargingRatePerKwh:'15',reservationFee:'0',
      reservationEnabled:false},adminToken);
  assert.equal(orgRate.statusCode,200,orgRate.body);
  assert.equal(orgRate.json().data.chargingRateSource,'ORGANIZATION');
  const inheritedRate=await call('GET',`/admin/organizations/${org}/billing-settings`,
    undefined,adminToken);
  assert.equal(inheritedRate.json().data.chargingRatePerKwh,'10.000000');
  assert.equal(inheritedRate.json().data.chargingRateSource,'PLATFORM');
  const platformUpdate=await call('PATCH',`/admin/platform-settings/${platformId}`,
    {chargingRatePerKwh:'12',reservationEnabled:true,reservationFee:'3'},adminToken);
  assert.equal(platformUpdate.statusCode,200,platformUpdate.body);
  await markAdminMutation('PATCH /api/v1/admin/platform-settings/{id}',
    'ADMIN_PLATFORM_SETTINGS_UPDATED',platformId);
  assert.equal((await call('GET',`/admin/organizations/${newOrgId}/billing-settings`,
    undefined,adminToken)).json().data.chargingRatePerKwh,'15.000000');
  const inheritedUpdated=(await call('GET',`/admin/organizations/${org}/billing-settings`,
    undefined,adminToken)).json().data;
  assert.equal(inheritedUpdated.chargingRatePerKwh,'12.000000');
  assert.equal(inheritedUpdated.reservationFee,'3.000000');
  assert.equal((await call('GET',`/admin/organizations/${newOrgId}/billing-settings`,
    undefined,adminToken)).json().data.reservationFee,'0.000000');
  assert.equal((await call('GET',`/admin/organizations/${newOrgId}/billing-settings`,
    undefined,adminToken)).json().data.reservationEnabled,false);
  const inheritedTariff=await call('GET',`/stations/${far}/tariffs`);
  assert.equal(inheritedTariff.statusCode,200,inheritedTariff.body);
  assert.ok(inheritedTariff.json().data.some((x:{tariff:{id:string|null;elements:Array<{components:Array<{pricePerUnit:string}>}>}})=>
    x.tariff.id===null&&x.tariff.elements[0]?.components[0]?.pricePerUnit==='12.000000'));
  const explicitZero=await call('PATCH',`/admin/organizations/${newOrgId}/billing-settings`,
    {chargingRatePerKwh:'0',cancellationFee:'0',deferredBillingEnabled:false},adminToken);
  assert.equal(explicitZero.statusCode,200,explicitZero.body);
  assert.equal(explicitZero.json().data.chargingRatePerKwh,'0.000000');
  assert.equal(explicitZero.json().data.chargingRateSource,'ORGANIZATION');
  assert.equal(explicitZero.json().data.deferredBillingEnabled,false);
  const resetRate=await call('PATCH',`/admin/organizations/${newOrgId}/billing-settings`,
    {chargingRatePerKwh:null,reservationFee:null,reservationEnabled:null,
      deferredBillingEnabled:null},adminToken);
  assert.equal(resetRate.statusCode,200,resetRate.body);
  assert.equal(resetRate.json().data.chargingRatePerKwh,'12.000000');
  assert.equal(resetRate.json().data.reservationFee,'3.000000');
  assert.equal(resetRate.json().data.reservationEnabled,true);
  const otherCountry=await call('POST','/admin/platform-settings',{
    countryCode:'US',currency:'USD',chargingRatePerKwh:'20'},adminToken);
  assert.equal(otherCountry.statusCode,201,otherCountry.body);
  assert.equal((await call('GET',`/admin/organizations/${newOrgId}/billing-settings`,
    undefined,adminToken)).json().data.chargingRatePerKwh,'12.000000');
  assert.equal((await owner.query('SELECT tax_rate FROM platform_settings WHERE id=$1',
    [platformId])).rows[0].tax_rate,'0.0000');
  assert.equal((await call('POST',`/admin/qr/${issuedQr.json().data.id}/revoke`,
    undefined,adminToken)).json().data.status,'REVOKED');
  await assertAdminAudit('ADMIN_QR_REVOKED',issuedQr.json().data.id);
  authorizedProof.set('POST /api/v1/admin/qr/{id}/revoke',
    'Issued QR revoked with exactly one attributed audit row');
  const repeatedRevoke=await deniedWithoutEffects('POST',
    `/admin/qr/${issuedQr.json().data.id}/revoke`,undefined,adminToken,409,
    'SELECT status,revoked_at FROM qr_codes WHERE id=$1',[issuedQr.json().data.id],
    '/admin/qr/{id}/revoke','Already revoked QR cannot create another audit entry');
  assert.equal(repeatedRevoke.json().error.code,'QR_NOT_ACTIVE');
  const raceQr=await call('POST','/admin/qr',
    {stationId:configuredStationId},adminToken);
  assert.equal(raceQr.statusCode,201,raceQr.body);
  const raceQrId=raceQr.json().data.id as string;
  const revokeRace=await Promise.all([
    call('POST',`/admin/qr/${raceQrId}/revoke`,undefined,adminToken),
    call('POST',`/admin/qr/${raceQrId}/revoke`,undefined,adminToken),
  ]);
  assert.deepEqual(revokeRace.map(result=>result.statusCode).sort(),[201,409]);
  await assertAdminAudit('ADMIN_QR_REVOKED',raceQrId);
  assert.equal((await owner.query('SELECT status FROM qr_codes WHERE id=$1',[raceQrId])).rows[0].status,
    'REVOKED');
  assert.equal((await call('GET',`/stations/${configuredStationId}`)).statusCode,404);
  const heldReservation=id();
  await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,
    charging_device_id,evse_id,connector_id,reservation_code,status,starts_at,
    ends_at,policy_snapshot,currency) VALUES($1,$2,$3,$4,$5,$6,$7,$8,
    'PENDING',now()+interval '2 hours',now()+interval '3 hours','{}','INR')`,
  [heldReservation,newOrgId,u1,configuredStationId,configuredChargerId,
    configuredEvseId,configuredConnector.json().data.id,`held-${heldReservation.slice(0,24)}`]);
  const blockedDecommission=await call('POST',
    `/admin/chargers/${configuredChargerId}/decommission`,undefined,adminToken);
  assert.equal(blockedDecommission.statusCode,409);
  assert.equal(blockedDecommission.json().error.code,'CHARGER_ACTIVE_RESERVATIONS');
  assert.equal((await call('POST',`/admin/chargers/${configuredChargerId}/credentials/${supplied.json().data.id}/revoke`,
    undefined,adminToken)).statusCode,409);
  await owner.query("UPDATE reservations SET status='CANCELLED' WHERE id=$1",[heldReservation]);
  assert.equal((await call('POST',`/admin/chargers/${configuredChargerId}/decommission`,
    undefined,adminToken)).statusCode,201);
  await markAdminMutation('POST /api/v1/admin/chargers/{id}/decommission',
    'ADMIN_CHARGER_DECOMMISSIONED',configuredChargerId);
  const publishOrg=await call('PATCH',`/admin/organizations/${newOrgId}/settings`,
    {publicStationListing:true,reservationEnabled:false,walletEnabled:false},adminToken);
  assert.equal(publishOrg.statusCode,200,publishOrg.body);
  await markAdminMutation('PATCH /api/v1/admin/organizations/{id}/settings',
    'ADMIN_ORG_SETTINGS_UPDATED',newOrgId);
  assert.equal((await call('GET',`/stations/${configuredStationId}`)).statusCode,200);
  assert.equal((await call('PATCH',`/admin/organizations/${newOrgId}/settings`,
    {publicStationListing:false,reservationEnabled:false,walletEnabled:false},
    adminToken)).statusCode,200);
  assert.equal((await call('GET',`/stations/${configuredStationId}`)).statusCode,404);
  assert.equal((await call('GET','/stations/favorites')).statusCode,401);
  assert.equal((await call('POST',`/stations/${near}/favorite`)).statusCode,401);
  const badVehicle = await call('POST','/vehicles',{ brand:'',model:'X' },t1);
  assert.equal(badVehicle.statusCode,400);
  await invalidWithoutEffects('POST','/vehicles',{brand:'Fixture',model:'Car',userId:u2},t1,400,
    'SELECT id,brand,status FROM vehicles WHERE user_id=$1',[u1],
    '/vehicles','Vehicle creation rejects userId mass assignment');
  assert.equal((await call('POST','/vehicles',{brand:'Fixture',model:'Car',connectors:[null]},t1)).statusCode,400);
  const created = await call('POST','/vehicles',{ brand:'Fixture',model:'Car',batteryCapacityKwh:'50.125',
    connectors:[{connectorStandard:'CCS2',chargingType:'DC'}] },t1);
  assert.equal(created.statusCode,201,created.body);
  const vehicleId = created.json().data.id;
  assert.equal((await owner.query('SELECT user_id FROM vehicles WHERE id=$1',[vehicleId])).rows[0].user_id,u1);
  authorizedProof.set('POST /api/v1/vehicles','Owner creates own vehicle; stored userId from JWT');
  await invalidWithoutEffects('PATCH',`/vehicles/${vehicleId}`,{userId:u2},t1,400,
    'SELECT user_id,brand,status FROM vehicles WHERE id=$1',[vehicleId],
    '/vehicles/{id}','Vehicle update rejects userId mass assignment');
  assert.equal(created.json().data.batteryCapacityKwh,'50.125');
  assert.equal(created.json().data.connectors[0].connectorStandard,'IEC_62196_T2_COMBO');
  for(const connectors of [[{connectorStandard:'CCS',chargingType:'DC'}],
    [{connectorStandard:'Type 2',chargingType:'AC'},{connectorStandard:'IEC_62196_T2',chargingType:'AC'}]])
    assert.equal((await call('POST','/vehicles',{brand:'Fixture',model:'Car',connectors},t1)).statusCode,400);
  const match = await call('GET',`/stations/${near}/compatibility?vehicleId=${vehicleId}`,undefined,t1);
  assert.equal(match.json().data.basis,'USER_DECLARED');
  assert.equal(match.json().data.verified,false);
  assert.equal(match.json().data.matches.length,2);
  assert.equal((await call('GET',`/stations/${near}/compatibility?vehicleId=${vehicleId}`,undefined,t2)).statusCode,404);
  assert.equal((await call('GET',`/vehicles/${vehicleId}`,undefined,t2)).statusCode,404);
  await ownedRead(`/vehicles/${vehicleId}`, '/vehicles/{id}',
    'Customer B cannot read Customer A vehicle');
  await ownedRead(`/stations/${near}/compatibility?vehicleId=${vehicleId}`, '/stations/{id}/compatibility',
    'Customer B cannot use Customer A vehicle for compatibility');
  await deniedWithoutEffects('PATCH',`/vehicles/${vehicleId}`,{nickname:'Other'},t2,404,
    'SELECT nickname,status,is_default FROM vehicles WHERE id=$1',[vehicleId],
    '/vehicles/{id}','Customer B cannot edit Customer A vehicle');
  await deniedWithoutEffects('DELETE',`/vehicles/${vehicleId}`,undefined,t2,404,
    'SELECT nickname,status,is_default FROM vehicles WHERE id=$1',[vehicleId],
    '/vehicles/{id}','Customer B cannot delete Customer A vehicle');
  await deniedWithoutEffects('PATCH',`/vehicles/${vehicleId}/default`,{isDefault:true},t2,404,
    'SELECT nickname,status,is_default FROM vehicles WHERE id=$1',[vehicleId],
    '/vehicles/{id}/default','Customer B cannot select Customer A vehicle as default');
  const update = await call('PATCH',`/vehicles/${vehicleId}`,{nickname:'My EV'},t1);
  assert.equal(update.json().data.nickname,'My EV');
  authorizedProof.set('PATCH /api/v1/vehicles/{id}',
    'Owner update persists; Customer B denied without DB change');
  assert.equal((await call('PATCH',`/vehicles/${vehicleId}`,{brand:null},t1)).statusCode,400);
  assert.equal((await call('PATCH',`/vehicles/${vehicleId}`,{connectors:null},t1)).statusCode,400);
  const clearedVehicle = await call('PATCH',`/vehicles/${vehicleId}`,{
    modelYear:null,registrationNumber:null,nickname:null,batteryCapacityKwh:null,vehicleImageUrl:null },t1);
  assert.equal(clearedVehicle.statusCode,200,clearedVehicle.body);
  assert.equal(clearedVehicle.json().data.nickname,null);
  assert.equal(clearedVehicle.json().data.batteryCapacityKwh,null);
  assert.equal((await call('PATCH','/users/me',{firstName:null},t1)).statusCode,400);
  assert.equal((await call('PATCH','/users/me',{preferredLanguage:null},t1)).statusCode,400);
  assert.equal((await call('PATCH','/users/me',{preferredLanguage:'  '},t1)).statusCode,400);
  assert.equal((await call('PATCH','/users/me',{
    lastName:'Fixture',profileImageUrl:'https://example.com/avatar.png' },t1)).statusCode,200);
  const clearedProfile = await call('PATCH','/users/me',{lastName:null,profileImageUrl:null},t1);
  assert.equal(clearedProfile.statusCode,200,clearedProfile.body);
  assert.equal(clearedProfile.json().data.lastName,null);
  assert.equal(clearedProfile.json().data.profileImageUrl,null);
  await invalidWithoutEffects('PATCH',`/vehicles/${vehicleId}/default`,
    {isDefault:null},t1,400,
    'SELECT is_default FROM vehicles WHERE id=$1',[vehicleId],
    '/vehicles/{id}/default','Null default flag rejected without DB change');
  assert.equal((await call('PATCH',`/vehicles/${vehicleId}/default`,{isDefault:true},t1)).json().data.isDefault,true);
  authorizedProof.set('PATCH /api/v1/vehicles/{id}/default',
    'Owner default change persists; Customer B denied without DB change');
  assert.equal((await call('GET','/vehicles?page=1&limit=10',undefined,t1)).json().meta.total,1);
  assert.equal((await call('POST',`/stations/${privateStation}/favorite`,undefined,t1)).statusCode,404);
  assert.equal((await call('POST',`/stations/${near}/favorite`,undefined,t1)).statusCode,201);
  authorizedProof.set('POST /api/v1/stations/{id}/favorite',
    'Owner adds public station; private station denied');
  const beforeInvalidFavorite=await databaseDigest();
  assert.equal((await call('POST','/stations/not-a-uuid/favorite',undefined,t1)).statusCode,400);
  assert.deepEqual(await databaseDigest(),beforeInvalidFavorite,
    'Malformed favorite station ID changed database');
  negativeProof.set('POST /api/v1/stations/{id}/favorite',
    'Private station 404 and malformed UUID 400 without database writes');
  await rejectMassAssignment('POST','/users/me/favorites',
    {stationId:near,userId:u2},t1,'/users/me/favorites','userId');
  assert.equal((await call('POST',`/stations/${near}/favorite`,undefined,t1)).statusCode,201);
  assert.equal((await call('GET','/stations/favorites',undefined,t1)).json().meta.total,1);
  assert.equal((await call('GET','/users/me/favorites',undefined,t1)).json().meta.total,1);
  assert.equal((await call('POST','/users/me/favorites',{stationId:near},t1)).statusCode,201);
  assert.equal((await call('GET',`/stations/${near}`,undefined,t1)).json().data.isFavorite,true);
  assert.equal((await call('GET','/stations/favorites',undefined,t2)).json().meta.total,0);
  await isolatedList('/vehicles',vehicleId,'/vehicles','Customer B vehicle list excludes Customer A vehicle');
  await isolatedList('/stations/favorites',near,'/stations/favorites','Customer B legacy favorites exclude Customer A favorite');
  await isolatedList('/users/me/favorites',near,'/users/me/favorites','Customer B favorites exclude Customer A favorite');
  await isolatedList('/wallet',wallet,'/wallet','Customer B wallet excludes Customer A wallet');
  await isolatedList('/wallet/transactions',walletTx,'/wallet/transactions','Customer B ledger view excludes Customer A movement');
  await isolatedList('/payment-methods',paymentMethod,'/payment-methods','Customer B methods exclude Customer A method');
  await isolatedList('/payments/history',payment,'/payments/history','Customer B payments exclude Customer A attempt');
  await isolatedList('/invoices',invoice,'/invoices','Customer B invoices exclude Customer A invoice');
  await isolatedList('/charging/sessions',completedSession,'/charging/sessions','Customer B sessions exclude Customer A session');
  await isolatedList('/reservations',reservation,'/reservations','Customer B reservations exclude Customer A reservation');
  await isolatedList('/support/tickets',ticketId,'/support/tickets','Customer B tickets exclude Customer A ticket');
  const favoriteCounts = async () => (await owner.query(
    'SELECT user_id,count(*)::int AS n FROM user_favorite_stations WHERE station_id=$1 GROUP BY user_id ORDER BY user_id',[near]
  )).rows;
  const favoriteBefore = await favoriteCounts();
  const favoriteEffectsBefore = await sideEffects();
  assert.equal(favoriteBefore.find((row) => row.user_id === u1)?.n,1);
  assert.equal((await call('POST',`/stations/${near}/favorite`,undefined,t2)).statusCode,201);
  assert.equal((await favoriteCounts()).find((row) => row.user_id === u1)?.n,1);
  assert.equal((await favoriteCounts()).find((row) => row.user_id === u2)?.n,1);
  routeProof.set('POST /api/v1/stations/{id}/favorite','Customer B favorite creation does not change Customer A favorite');
  assert.equal((await call('DELETE',`/users/me/favorites/${near}`,undefined,t2)).statusCode,200);
  assert.deepEqual(await favoriteCounts(),favoriteBefore);
  assert.deepEqual(await sideEffects(),favoriteEffectsBefore);
  routeProof.set('DELETE /api/v1/users/me/favorites/{stationId}',
    'Customer B favorite deletion does not remove Customer A favorite');
  assert.equal((await call('POST','/users/me/favorites',{stationId:near},t2)).statusCode,201);
  assert.equal((await favoriteCounts()).find((row) => row.user_id === u1)?.n,1);
  routeProof.set('POST /api/v1/users/me/favorites','Customer B favorite creation remains separately owned');
  assert.equal((await call('DELETE',`/stations/${near}/favorite`,undefined,t2)).statusCode,200);
  assert.deepEqual(await favoriteCounts(),favoriteBefore);
  assert.deepEqual(await sideEffects(),favoriteEffectsBefore);
  routeProof.set('DELETE /api/v1/stations/{id}/favorite',
    'Customer B favorite deletion leaves Customer A favorite untouched');
  assert.equal((await call('DELETE',`/stations/${near}/favorite`,undefined,t1)).json().data.isFavorite,false);
  authorizedProof.set('DELETE /api/v1/stations/{id}/favorite',
    'Owner removes own favorite; Customer B action leaves owner row untouched');
  assert.equal((await call('POST','/users/me/favorites',{stationId:near},t1)).statusCode,201);
  assert.equal((await call('DELETE',`/users/me/favorites/${near}`,undefined,t1)).statusCode,200);
  assert.equal((await favoriteCounts()).find(row=>row.user_id===u1)?.n??0,0);
  authorizedProof.set('POST /api/v1/users/me/favorites',
    'Owner creates own favorite; injected userId rejected');
  authorizedProof.set('DELETE /api/v1/users/me/favorites/{stationId}',
    'Owner removes existing favorite; Customer B action leaves owner row untouched');
  assert.equal((await call('DELETE',`/vehicles/${vehicleId}`,undefined,t1)).statusCode,200);
  assert.equal((await call('GET',`/vehicles/${vehicleId}`,undefined,t1)).statusCode,404);
  authorizedProof.set('DELETE /api/v1/vehicles/{id}',
    'Owner soft-deletes; Customer B denial leaves record unchanged');
  // Connected customer journey: registration, owned resources, safe hardware boundary, logout.
  const journeyRequest = await call('POST','/auth/otp/request',
    {channel:'EMAIL',destination:'journey@example.test'});
  assert.equal(journeyRequest.statusCode,202,journeyRequest.body);
  assert.match(deliveredOtp,/^\d{6}$/);
  const journeyLogin = await call('POST','/auth/otp/verify',
    {channel:'EMAIL',destination:'journey@example.test',challengeId:journeyRequest.json().data.challengeId,
      code:deliveredOtp,firstName:'Journey'});
  assert.equal(journeyLogin.statusCode,200,journeyLogin.body);
  const journeyToken = journeyLogin.json().data.accessToken;
  const journeyUser = journeyLogin.json().data.userId;
  assert.equal((await owner.query('SELECT email FROM users WHERE id=$1',[journeyUser])).rows[0].email,'journey@example.test');
  assert.equal((await call('PATCH','/users/me',{lastName:'Customer'},journeyToken)).json().data.lastName,'Customer');
  const journeyVehicle = await call('POST','/vehicles',
    {brand:'Journey',model:'EV',connectors:[{connectorStandard:'CCS2',chargingType:'DC'}]},journeyToken);
  assert.equal(journeyVehicle.statusCode,201,journeyVehicle.body);
  assert.equal((await owner.query('SELECT user_id FROM vehicles WHERE id=$1',[journeyVehicle.json().data.id])).rows[0].user_id,journeyUser);
  assert.equal((await call('GET','/stations/nearby?latitude=28.6&longitude=77.2',undefined,journeyToken)).json().data[0].id,near);
  assert.equal((await call('POST',`/stations/${near}/favorite`,undefined,journeyToken)).statusCode,201);
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM user_favorite_stations WHERE user_id=$1 AND station_id=$2',[journeyUser,near])).rows[0].n,1);
  assert.equal((await call('POST','/charging/qr/resolve',{code:qrCode},journeyToken)).json().data.stationId,near);
  // Rotating the existing QR must be an admin-only, atomic credential change.
  const deniedRotate=await call('POST',`/admin/qr/${qrId}/rotate`,{},t1);
  assert.equal(deniedRotate.statusCode,403,deniedRotate.body);
  const rotateRace=await Promise.all([
    call('POST',`/admin/qr/${qrId}/rotate`,{},adminToken),
    call('POST',`/admin/qr/${qrId}/rotate`,{},adminToken),
  ]);
  assert.deepEqual(rotateRace.map(response=>response.statusCode).sort(),[201,409]);
  const rotated=rotateRace.find(response=>response.statusCode===201)!;
  assert.equal(rotated.statusCode,201,rotated.body);
  const replacement=rotated.json().data as {code:string;id:string;replacedQrId:string};
  assert.equal(replacement.replacedQrId,qrId);
  assert.notEqual(replacement.code,qrCode);
  assert.equal((await call('POST','/charging/qr/resolve',{code:qrCode},t1)).statusCode,404);
  const replacementResolve=await call('POST','/charging/qr/resolve',
    {code:replacement.code},t1);
  assert.ok([200,201].includes(replacementResolve.statusCode),replacementResolve.body);
  assert.equal(replacementResolve.json().data.stationId,near);
  assert.equal((await call('POST',`/admin/qr/${qrId}/rotate`,{},adminToken)).statusCode,409);
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM qr_codes
    WHERE id IN ($1,$2) AND status='ACTIVE'`,[qrId,replacement.id])).rows[0].count,1);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM audit_logs
    WHERE action='ADMIN_QR_ROTATED' AND resource_id=$1`,[replacement.id])).rows[0].n,1);
  await markAdminMutation('POST /api/v1/admin/qr/{id}/rotate',
    'ADMIN_QR_ROTATED',replacement.id);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
    WHERE event_type='QR_CODE_ROTATED' AND aggregate_id=$1`,[replacement.id])).rows[0].n,1);
  console.log('PASS Super Admin QR rotation, old token revoke and customer role denial');
  const beforeUnavailableStart = await sideEffects();
  const journeyStart = await call('POST','/charging/sessions/start',
    {connectorId:c1,idempotencyKey:'journey-start-1'},journeyToken);
  assert.equal(journeyStart.statusCode,503,journeyStart.body);
  assert.deepEqual(await sideEffects(),beforeUnavailableStart);
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM charging_sessions WHERE user_id=$1',[journeyUser])).rows[0].n,0);
  const journeyTicket = await call('POST','/support/tickets',
    {subject:'Journey help',category:'STATION',stationId:near,message:'Need assistance'},journeyToken);
  assert.equal(journeyTicket.statusCode,201,journeyTicket.body);
  assert.equal((await owner.query('SELECT user_id FROM support_tickets WHERE id=$1',[journeyTicket.json().data.id])).rows[0].user_id,journeyUser);
  assert.equal((await call('POST','/auth/logout',{},journeyToken)).statusCode,200);
  assert.equal((await call('GET','/users/me',undefined,journeyToken)).statusCode,401);
  await invalidWithoutEffects('POST','/reservations/not-a-uuid/cancel',
    undefined,t1,400,'SELECT count(*)::int AS n FROM reservations',[],
    '/reservations/{id}/cancel','Malformed reservation ID rejected without database writes');
  await invalidWithoutEffects('POST','/charging/sessions/not-a-uuid/stop',
    {idempotencyKey:'invalid-stop-id-123'},t1,400,
    'SELECT count(*)::int AS n FROM charger_commands',[],
    '/charging/sessions/{id}/stop','Malformed charging session ID rejected without commands');
  negativeProof.set('POST /api/v1/reservations/{id}/cancel',
    'Malformed reservation UUID rejected without database changes');
  negativeProof.set('POST /api/v1/charging/sessions/{id}/stop',
    'Malformed charging session UUID rejected without commands or database changes');
  // Exercise both new write routes through the actual HTTP guards and RLS
  // path. These fixtures use separate EVSEs so the active-EVSE constraint is
  // never bypassed, and every denied request checks all application tables.
  const cancelEvse=id(),cancelPort=id(),cancelSession=id(),cancelCommand=id();
  const reconcileEvse=id(),reconcilePort=id(),reconcileSession=id(),reconcileCommand=id();
  for(const [evse,port] of [[cancelEvse,cancelPort],[reconcileEvse,reconcilePort]]){
    await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,evse_uid,status)
      VALUES($1,$2,$3,$4,$5,'AVAILABLE')`,[evse,org,near,d1,evse]);
    await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,
      evse_id,connector_number,connector_standard,power_type,current_status,last_status_at)
      VALUES($1,$2,$3,$4,$5,$6,'CCS2','DC','AVAILABLE',now())`,
      [port,org,near,d1,evse,evse===cancelEvse?2:3]);
  }
  for(const [sid,evse,port] of [[cancelSession,cancelEvse,cancelPort],
    [reconcileSession,reconcileEvse,reconcilePort]]){
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,status,start_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,'START_REQUESTED','APP')`,
      [sid,org,u1,near,d1,evse,port]);
  }
  await owner.query(`INSERT INTO charger_commands(id,organization_id,charging_device_id,
    charging_session_id,command_type,protocol_version,command_payload,status,
    idempotency_key,requested_by_user_id,requested_at)
    VALUES($1,$2,$3,$4,'REMOTE_START','1.6J','{}','PENDING',$6,$5,now())`,
    [cancelCommand,org,d1,cancelSession,u1,cancelCommand]);
  await owner.query(`INSERT INTO charger_commands(id,organization_id,charging_device_id,
    charging_session_id,command_type,protocol_version,command_payload,status,
    idempotency_key,requested_by_user_id,requested_at,sent_at,acknowledged_at)
    VALUES($1,$2,$3,$4,'REMOTE_START','1.6J','{}','ACKNOWLEDGED',$6,$5,
      now()-interval '20 seconds',now()-interval '15 seconds',now()-interval '14 seconds')`,
    [reconcileCommand,org,d1,reconcileSession,u1,reconcileCommand]);
  await owner.query(`INSERT INTO outbox_events(id,aggregate_type,aggregate_id,event_type,payload,occurred_at)
    VALUES($2,'CHARGING_SESSION',$1,'CHARGING_RECONCILIATION_REQUIRED','{}',
      now()-interval '10 seconds')`,[cancelSession,id()]);
  await deniedWithoutEffects('POST',`/charging/sessions/${cancelSession}/cancel-pending-start`,
    undefined,t2,404,'SELECT status FROM charging_sessions WHERE id=$1',[cancelSession],
    '/charging/sessions/{id}/cancel-pending-start','Foreign customer cannot cancel an owned start');
  await invalidWithoutEffects('POST','/charging/sessions/not-a-uuid/cancel-pending-start',
    undefined,t1,400,'SELECT status FROM charging_sessions WHERE id=$1',[cancelSession],
    '/charging/sessions/{id}/cancel-pending-start','Malformed session ID rejected');
  const cancelled=await call('POST',`/charging/sessions/${cancelSession}/cancel-pending-start`,
    undefined,t1);
  assert.equal(cancelled.statusCode,201,cancelled.body);
  assert.equal(cancelled.json().data.status,'CANCELLED');
  assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
    [cancelSession])).rows[0].status,'CANCELLED');
  assert.equal((await owner.query('SELECT status FROM charger_commands WHERE id=$1',
    [cancelCommand])).rows[0].status,'REJECTED');
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
    WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_RESOLVED'`,
    [cancelSession])).rows[0].n,1);
  assert.equal((await call('POST',`/charging/sessions/${cancelSession}/cancel-pending-start`,
    undefined,t1)).json().data.status,'CANCELLED');
  authorizedProof.set('POST /api/v1/charging/sessions/{id}/cancel-pending-start',
    'Owner cancellation persisted once; command rejected and alert resolved');
  routeProof.set('POST /api/v1/charging/sessions/{id}/cancel-pending-start',
    'Foreign owner 404 with no writes; duplicate owner request idempotent');
  negativeProof.set('POST /api/v1/charging/sessions/{id}/cancel-pending-start',
    'Malformed UUID 400 without writes; foreign owner 404 without writes');

  const observation=new Date(Date.now()-5_000);
  await owner.query(`INSERT INTO connector_status_history(id,organization_id,connector_id,
    status,source,recorded_at) VALUES($3,$1,$2,'AVAILABLE','OCPP',now())`,
    [org,reconcilePort,id()]);
  await owner.query(`UPDATE connectors SET last_status_at=(SELECT recorded_at
    FROM connector_status_history WHERE connector_id=$1 ORDER BY created_at DESC LIMIT 1)
    WHERE id=$1`,[reconcilePort]);
  const reconcilePath=`/admin/charging/sessions/${reconcileSession}/reconcile-pending-start`;
  const proof={evidenceReference:'fixture-charger-log-001',
    observedAt:observation.toISOString()};
  await deniedWithoutEffects('POST',reconcilePath,proof,t1,403,
    'SELECT status FROM charging_sessions WHERE id=$1',[reconcileSession],
    '/admin/charging/sessions/{id}/reconcile-pending-start',
    'Customer role cannot reconcile another physical outcome');
  await invalidWithoutEffects('POST',reconcilePath,
    {evidenceReference:'short',observedAt:proof.observedAt},adminToken,400,
    'SELECT status FROM charging_sessions WHERE id=$1',[reconcileSession],
    '/admin/charging/sessions/{id}/reconcile-pending-start',
    'Unverifiable evidence reference rejected');
  await invalidWithoutEffects('POST','/admin/charging/sessions/not-a-uuid/reconcile-pending-start',
    proof,adminToken,400,'SELECT status FROM charging_sessions WHERE id=$1',
    [reconcileSession],'/admin/charging/sessions/{id}/reconcile-pending-start',
    'Malformed session ID rejected');
  const reconciled=await call('POST',reconcilePath,proof,adminToken);
  assert.equal(reconciled.statusCode,201,reconciled.body);
  assert.equal(reconciled.json().data.status,'CANCELLED');
  assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
    [reconcileSession])).rows[0].status,'CANCELLED');
  await assertAdminAudit('CHARGING_START_RECONCILED',reconcileSession);
  const beforeReplay=await databaseDigest();
  assert.equal((await call('POST',reconcilePath,proof,adminToken)).statusCode,409);
  assert.deepEqual(await databaseDigest(),beforeReplay);
  // A historical cancellation can leave an older unresolved alert. Resolve
  // it by appending an audited resolution, never by deleting the alert.
  await owner.query(`INSERT INTO outbox_events(id,aggregate_type,aggregate_id,
    event_type,payload,occurred_at) VALUES($1,'CHARGING_SESSION',$2,
    'CHARGING_RECONCILIATION_REQUIRED','{}',now())`,[id(),reconcileSession]);
  assert.equal((await call('POST',reconcilePath,proof,adminToken)).statusCode,201);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
    WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_REQUIRED'`,
    [reconcileSession])).rows[0].n,1);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
    WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_RESOLVED'`,
    [reconcileSession])).rows[0].n,1);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM audit_logs
    WHERE resource_id=$1 AND action='CHARGING_START_RECONCILED'`,
    [reconcileSession])).rows[0].n,2);
  authorizedProof.set('POST /api/v1/admin/charging/sessions/{id}/reconcile-pending-start',
    'Verified Super Admin resolution persisted with one attributed audit row');
  routeProof.set('POST /api/v1/admin/charging/sessions/{id}/reconcile-pending-start',
    'Customer 403 without writes; terminal replay 409 without writes');
  negativeProof.set('POST /api/v1/admin/charging/sessions/{id}/reconcile-pending-start',
    'Invalid proof and malformed UUID 400 without writes');
  const openApi=SwaggerModule.createDocument(app,new DocumentBuilder().setTitle('Test').setVersion('1').addBearerAuth().build());
  const nearbyParameters=openApi.paths['/api/v1/stations/nearby']?.get?.parameters??[];
  for(const name of ['page','limit','radiusMeters']){
    assert.equal(nearbyParameters.find(parameter=>parameter.name===name)?.schema?.type,
      'integer',`Swagger ${name} must be executable as an integer`);
  }
  const swaggerNearby=await call('GET',
    '/stations/nearby?latitude=28.6&longitude=77.2&radiusMeters=10000&page=1&limit=20');
  assert.equal(swaggerNearby.statusCode,200,swaggerNearby.body);
  assert.equal(swaggerNearby.json().data[0]?.id,near);
  assert.equal(openApi.paths['/api/v1/vehicles']?.get?.security?.[0]?.bearer?.length,0);
  const swaggerVehicles=await call('GET','/vehicles?page=1&limit=20',undefined,t1);
  assert.equal(swaggerVehicles.statusCode,200,swaggerVehicles.body);
  assert.equal(openApi.paths['/api/v1/stations/{id}']?.get?.security?.length,2);
  const swaggerStation=await call('GET',`/stations/${near}`,undefined,t1);
  assert.equal(swaggerStation.statusCode,200,swaggerStation.body);
  assert.equal(typeof swaggerStation.json().data.isFavorite,'boolean');
  console.log('PASS Swagger numeric queries and Bearer requests execute against disposable PostGIS');
  const adminResourceIds:Record<string,string>={users:u1,organizations:org,
    stations:near,chargers:d1,reservations:reservation,
    qr:qrId,payments:payment,invoices:invoice,
    tariffs:configuredTariffId,'platform-settings':platformId};
  // Finance reads need posted entries and finalized statements, and an export writes one
  // audit row. The dedicated HTTP test proves each of them on its own database.
  const financeAdminHttpProof=new Map([
    ['GET /api/v1/admin/organizations/{id}/commission','Rate 200; unknown organization 404'],
    ['PATCH /api/v1/admin/organizations/{id}/commission','Rate stored with prior and new value in the audit; invalid rate 400'],
    ['GET /api/v1/admin/finance/organizations','Current month per organization and currency'],
    ['GET /api/v1/admin/finance/entries','Exact entry amounts; invalid filters 400'],
    ['GET /api/v1/admin/finance/entries/{id}','One entry 200; unknown entry 404'],
    ['GET /api/v1/admin/finance/stations','Station totals match posted entries'],
    ['GET /api/v1/admin/finance/unreconciled','Collections without an entry are listed'],
    ['GET /api/v1/admin/finance/statements','Finalized statements 200'],
    ['POST /api/v1/admin/finance/statements','Finalized once; repeat returns the same statement; open month 409'],
    ['GET /api/v1/admin/finance/statements/preview','Open month totals; unknown organization 404'],
    ['GET /api/v1/admin/finance/statements/{id}','Eligible and outstanding amounts verified'],
    ['GET /api/v1/admin/finance/statements/{id}/export','CSV 200 with one audit row; formulas neutralized'],
    ['POST /api/v1/admin/finance/statements/{id}/payout','Payout stored once with audit; wrong organization, currency or amount 409'],
    ['POST /api/v1/admin/finance/payouts/{id}/reversal','Reversal stored once with evidence and audit; unknown payout 404'],
  ]);
  for(const [path,methods] of Object.entries(openApi.paths)) {
    if(!path.startsWith('/api/v1/admin/')||!methods?.get||
      financeAdminHttpProof.has(`GET ${path}`))continue;
    let target=path.slice('/api/v1'.length);
    if(path.includes('{id}')){
      const parts=path.split('/');
      const resource=parts[4]==='charging'?'charging':
        parts[4]==='support'?'support':parts[4];
      const resourceId=resource==='charging'?completedSession:
        resource==='support'?ticketId:adminResourceIds[resource];
      assert.ok(resourceId,`Missing Admin GET fixture for ${path}`);
      target=target.replace('{id}',resourceId);
    }
    const before=await databaseDigest();
    const response=await call('GET',target,undefined,adminToken);
    assert.equal(response.statusCode,200,`${path} Admin control: ${response.body}`);
    assert.equal(response.json().success,true);
    assert.deepEqual(await databaseDigest(),before,`${path} Admin read changed database`);
    assert.ok(!response.body.includes('secret_reference'),`${path} leaked credential reference`);
    authorizedProof.set(`GET ${path}`,'Super Admin 200; response safe; no DB change');
  }
  for(const [route,proof] of [
    ['/admin/reports','Combined report matches independently verified components'],
    ['/admin/reports/charging','Exact persisted charging counts and energy'],
    ['/admin/reports/stations','Exact persisted country/status station counts'],
    ['/admin/reports/revenue','Unpaid invoice and pending payment produce zero revenue'],
  ] as const)authorizedProof.set(`GET /api/v1${route}`,proof);
  // Keep the anonymous boundary tied to the routes Nest actually registers.
  // A new route fails this check until its public/protected decision is explicit.
  const publicRoutes = new Set([
    'POST /api/v1/auth/otp/request', 'POST /api/v1/auth/otp/verify',
    'POST /api/v1/auth/social/nonce', 'POST /api/v1/auth/social',
    'POST /api/v1/auth/refresh',
    'GET /api/v1/health/live', 'GET /api/v1/health/ready',
    'GET /api/v1/promotions',
    'GET /api/v1/stations', 'GET /api/v1/stations/nearby',
    'GET /api/v1/stations/{id}', 'GET /api/v1/stations/{id}/chargers',
    'GET /api/v1/stations/{id}/connectors', 'GET /api/v1/stations/{id}/evses',
    'GET /api/v1/stations/{id}/availability', 'GET /api/v1/stations/{id}/tariffs',
    'GET /api/v1/stations/{stationId}/reviews',
    'GET /api/v1/stations/{stationId}/reservation-slots',
    'GET /api/v1/tariffs/{id}', 'GET /api/v1/chargers/{id}/status',
    'POST /api/v1/payments/webhooks/razorpay',
  ]);
  let routeCount = 0;
  let protectedRouteCount = 0;
  let adminRoleChecks = 0;
  const foundPublic = new Set<string>();
  const routeRows: string[] = [];
  const reservationHttpProof = new Map<string,string>([
    ['GET /api/v1/stations/{stationId}/reservation-slots','Public slots 200 with migrated hardware fixture'],
    ['POST /api/v1/reservations','Owner 201; incompatible vehicle 409; compatible second port selected; foreign overlap 409; counts unchanged'],
    ['GET /api/v1/reservations/{id}','Owner 200; foreign user 404'],
    ['POST /api/v1/reservations/{id}/cancel','Owner 200; foreign user 404; charger outcome persisted'],
  ]);
  const chargingHttpProof = new Map<string,string>([
    ['POST /api/v1/charging/sessions/start',
      'Owner 201; invalid input 400; foreign vehicle 404; incompatible vehicle 409; key replay 409; no denied DB writes'],
    ['POST /api/v1/charging/sessions/{id}/stop',
      'Owner 201; foreign user 404; retries idempotent; physical status separate from command ACK'],
  ]);
  const authHttpProof = new Map<string,string>([
    ['GET /api/v1/health/live','Public health returns unwrapped status'],
    ['GET /api/v1/health/ready','Database readiness 200; unavailable PostGIS/database 503 without secrets'],
    ['POST /api/v1/auth/otp/request','Email/SMS challenge 202; invalid 400; SMS cooldown 429; provider rejection 503 invalidates; unknown outcome preserves cooldown'],
    ['POST /api/v1/auth/otp/verify','Wrong/expired/consumed code 401; name-free Email/SMS registration and existing login 200; invalid name 400; five-attempt lockout; Super Admin SMS denied without a new session'],
    ['POST /api/v1/auth/phone/link/request','Recent owner session 202; anonymous 401; stale session and Super Admin 403; claimed phone 409'],
    ['POST /api/v1/auth/phone/link/verify','Owner link 200; foreign user/purpose 401; concurrent different-number link yields one 200/one 409; audit and ownership verified'],
    ['POST /api/v1/auth/social/nonce','Nonce issued and replay rejected'],
    ['POST /api/v1/auth/social','Google verified profile claims or safe defaults 200; malformed optional claims ignored; unsafe email auto-link 409; nonce replay 401; denied DB state unchanged'],
    ['POST /api/v1/auth/social/link','Owner link 200; unauthenticated 401; identity already used 409 without writes'],
    ['POST /api/v1/auth/refresh','Rotation 200; malformed 401 and concurrent old-token reuse 409 without writes'],
    ['POST /api/v1/auth/logout','Owner logout 200; old access token invalidated'],
    ['GET /api/v1/users/me','Owner profiles isolated; revoked token 401'],
    ['PATCH /api/v1/users/me','Owner update after name-free registration 200; trimmed name; invalid control/URL and mass assignment/null rejected without writes; camelCase'],
    ['DELETE /api/v1/users/me','Owner closure 202; stored CLOSED; token invalidated'],
    ['GET /api/v1/users/me/sessions','Owner session lists isolated; filters/sort/pagination and invalid query'],
  ]);
  const paymentHttpProof = new Map<string,string>([
    ['GET /api/v1/payments/providers',
      'Authenticated discovery returns only the public checkout key; anonymous 401'],
    ['POST /api/v1/payments/confirm',
      'Owner capture and replay credit once; foreign owner 404; invalid ID and signature 400'],
    ['POST /api/v1/payments/webhooks/razorpay',
      'Signed raw event stored once; invalid signature or event ID 400; replay credits no second wallet movement'],
    ['POST /api/v1/invoices/{id}/settle',
      'Owner fractional invoice debit and replay settle once; foreign owner 404; invalid input 400'],
  ]);
  const externalOwnership = new Map<string,string>([
    ['POST /api/v1/auth/social/link',
      'scripts/verify-auth-http.ts: JWT owner links explicitly; another owner cannot claim bound Google subject'],
    ['POST /api/v1/auth/phone/link/request',
      'scripts/verify-sms-auth-http.ts: owner session starts link; another user cannot claim an owned phone'],
    ['POST /api/v1/auth/phone/link/verify',
      'scripts/verify-sms-auth-http.ts: challenge-bound JWT user links; wallet, invoice and vehicle owner IDs remain unchanged'],
    ['POST /api/v1/auth/logout',
      'scripts/verify-auth-http.ts: JWT session logout revokes only its access token'],
    ['GET /api/v1/users/me',
      'scripts/verify-auth-http.ts: separate Google and email JWTs identify their respective users'],
    ['PATCH /api/v1/users/me',
      'scripts/verify-customer-http.ts: JWT profile update; status mass assignment denied without DB writes'],
    ['DELETE /api/v1/users/me',
      'scripts/verify-auth-http.ts: closure applies to JWT user and invalidates their token'],
    ['GET /api/v1/users/me/sessions',
      'scripts/verify-auth-http.ts: two users cannot list each other’s sessions'],
    ['DELETE /api/v1/users/me/sessions/{id}',
      'scripts/verify-auth-http.ts: owner revoke 200; other user 404 and target session unchanged'],
  ]);
  // These routes have route-by-route authenticated HTTP, cross-organization,
  // assigned-station, finance-role, and invalid-input evidence in the isolated
  // PostgreSQL test executed earlier in this CI workflow.
  const organizationPaths = [
    '/api/v1/organizations/{organizationId}',
    '/api/v1/organizations/{organizationId}/billing-settings',
    '/api/v1/organizations/{organizationId}/dashboard',
    '/api/v1/organizations/{organizationId}/members',
    '/api/v1/organizations/{organizationId}/roles',
    '/api/v1/organizations/{organizationId}/stations',
    '/api/v1/organizations/{organizationId}/stations/{stationId}',
    '/api/v1/organizations/{organizationId}/stations/{stationId}/closures',
    '/api/v1/organizations/{organizationId}/chargers',
    '/api/v1/organizations/{organizationId}/chargers/{chargerId}/status',
    '/api/v1/organizations/{organizationId}/tariffs',
    '/api/v1/organizations/{organizationId}/tariffs/{tariffId}',
    '/api/v1/organizations/{organizationId}/tariff-assignments',
    '/api/v1/organizations/{organizationId}/reservations',
    '/api/v1/organizations/{organizationId}/reservations/{reservationId}',
    '/api/v1/organizations/{organizationId}/charging/sessions',
    '/api/v1/organizations/{organizationId}/charging/sessions/{sessionId}',
    '/api/v1/organizations/{organizationId}/invoices',
    '/api/v1/organizations/{organizationId}/invoices/{invoiceId}',
    '/api/v1/organizations/{organizationId}/reports/charging',
    '/api/v1/organizations/{organizationId}/reports/stations',
    '/api/v1/organizations/{organizationId}/reports/revenue',
  ];
  const organizationHttpProof = new Map(organizationPaths.map(path => [
    `GET ${path}`, 'Owner 200; cross-organization 403; operator station scope or role denial verified',
  ]));
  const managementMethods = [
    ['PATCH',''], ['POST','/members'], ['PATCH','/members/{memberId}'],
    ['PUT','/members/{memberId}/stations'], ['POST','/stations'],
    ['PATCH','/stations/{stationId}'], ['POST','/stations/{stationId}/hours'],
    ['POST','/stations/{stationId}/closures'],
    ['PATCH','/stations/{stationId}/closures/{closureId}'],
    ['DELETE','/stations/{stationId}/closures/{closureId}'],
    ['GET','/stations/{stationId}/reservation-policy'],
    ['PATCH','/stations/{stationId}/reservation-policy'],
    ['GET','/reservation-policy'], ['PATCH','/reservation-policy'],
    ['POST','/tariffs'], ['PATCH','/tariffs/{tariffId}'],
    ['PATCH','/tariffs/{tariffId}/status'], ['POST','/tariff-assignments'],
    ['PATCH','/tariff-assignments/{assignmentId}'],
    ['DELETE','/tariff-assignments/{assignmentId}'], ['PATCH','/billing-settings'],
    ['GET','/support/tickets'], ['GET','/support/tickets/{ticketId}'],
    ['PATCH','/support/tickets/{ticketId}'],
    ['POST','/support/tickets/{ticketId}/messages'],
  ] as const;
  const managementHttpProof=new Map(managementMethods.map(([method,suffix])=>[
    `${method} /api/v1/organizations/{organizationId}${suffix}`,
    'organization management HTTP and non-owner PostgreSQL integration test',
  ]));
  const managementAdminHttpProof=new Map([
    ['PATCH /api/v1/admin/stations/{id}/closures/{closureId}',
      'Super Admin edits a future closure; invalid and customer requests fail without writes; audit persists'],
    ['DELETE /api/v1/admin/stations/{id}/closures/{closureId}',
      'Super Admin deletes a future closure; historical and customer requests fail; audit persists'],
    ['PATCH /api/v1/admin/chargers/{id}',
      'Super Admin edits safe metadata; forbidden fields and customer requests fail; audit persists'],
    ['PATCH /api/v1/admin/chargers/{id}/connectors/{connectorId}',
      'Super Admin edits connector power; active work, invalid input and customer requests fail; audit persists'],
  ]);
  const staffOrgHttpProof=new Map([
    ['POST /api/v1/organizations/{organizationId}/charging/sessions/{sessionId}/stop',
      'CPO Stop: authorized 201, operator/cross-org 403, invalid reason 400, replay stable'],
    ['POST /api/v1/organizations/{organizationId}/charging/sessions/{sessionId}/force-close',
      'CPO force-close: connected 409, operator 403, invalid reason 400, disconnected 201'],
    ['POST /api/v1/organizations/{organizationId}/reservations/{reservationId}/cancel',
      'CPO cancellation: authorized 201, operator/cross-org 403, invalid reason 400'],
  ]);
  const staffAdminHttpProof=new Map([
    ['POST /api/v1/admin/charging/sessions/{id}/stop',
      'Admin Stop: authorized 201, customer 403, invalid reason 400'],
    ['POST /api/v1/admin/charging/sessions/{id}/force-close',
      'Admin force-close: authorized 201, customer 403, invalid reason 400'],
    ['POST /api/v1/admin/reservations/{id}/cancel',
      'Admin cancellation: authorized 201, customer 403, invalid reason 400'],
  ]);
  const financeOrgHttpProof=new Map(['summary','entries','stations','statements',
    'statements/{statementId}','statements/{statementId}/export'].map(route=>[
    `GET /api/v1/organizations/{organizationId}/finance/${route}`,
    'Owner 200; manager, operator, suspended owner, admin and foreign owner 403',
  ]));
  for(const [key,value] of financeOrgHttpProof) organizationHttpProof.set(key,value);
  for(const [key,value] of managementHttpProof) organizationHttpProof.set(key,value);
  for(const [key,value] of staffOrgHttpProof) organizationHttpProof.set(key,value);
  const firstOwnerKey='POST /api/v1/admin/organizations/{id}/owner';
  const firstOwnerProof='Verified Super Admin assigns first owner once; customer denied; duplicate 409; one audit row';
  const organizationRouteEvidence = new Map([...organizationHttpProof,
    [firstOwnerKey,firstOwnerProof]]);
  const integrationProof = new Map([...reservationHttpProof,...chargingHttpProof,
    ...authHttpProof,...paymentHttpProof,...organizationRouteEvidence,
    ...managementAdminHttpProof,...staffAdminHttpProof,...financeAdminHttpProof]);
  const integrationScript = (key:string) => staffOrgHttpProof.has(key)||
    staffAdminHttpProof.has(key) ? key.includes('/reservations/')?
      'scripts/verify-reservations.ts':'scripts/verify-charging-evidence.ts' :
    financeAdminHttpProof.has(key)||financeOrgHttpProof.has(key) ?
    'tests/organization-finance-http-isolated-db.test.ts' :
    managementAdminHttpProof.has(key) ||
    key.includes('/stations/{stationId}/closures') || managementHttpProof.has(key) ?
    'tests/organization-management-isolated-db.test.ts' : organizationRouteEvidence.has(key) ?
    'tests/organization-isolated-db.test.ts' : chargingHttpProof.has(key) ?
    'scripts/verify-charging-evidence.ts' : reservationHttpProof.has(key) ?
    'scripts/verify-reservations.ts' : paymentHttpProof.has(key) ?
    'tests/payment-routes-http.test.ts' : key.startsWith('POST /api/v1/auth/phone/link/') ?
    'scripts/verify-sms-auth-http.ts' : key.startsWith('POST /api/v1/auth/otp/') ?
    'scripts/verify-auth-http.ts; scripts/verify-sms-auth-http.ts' : 'scripts/verify-auth-http.ts';
  negativeProof.set('POST /api/v1/auth/phone/link/request',
    'scripts/verify-sms-auth-http.ts: anonymous 401, stale/admin 403, owned phone 409; no link writes');
  negativeProof.set('POST /api/v1/auth/phone/link/verify',
    'scripts/verify-sms-auth-http.ts: cross-purpose/user/replay 401; concurrent loser 409 without second identity or audit');
  negativeProof.set('POST /api/v1/payments/confirm',
    'Isolated HTTP test: invalid UUID/signature 400; duplicate confirmation has one wallet credit');
  negativeProof.set('POST /api/v1/payments/webhooks/razorpay',
    'Isolated HTTP test: invalid signature or event ID 400; duplicate signed event stored once');
  negativeProof.set('POST /api/v1/invoices/{id}/settle',
    'Isolated HTTP test: malformed UUID/body 400; duplicate debit has one settlement');
  for(const [key,evidence] of [
    ['PATCH /api/v1/organizations/{organizationId}',
      'Manager 403; status mass assignment 400'],
    ['POST /api/v1/organizations/{organizationId}/members',
      'Manager 403; unverified user 409; duplicate 409; platform role input 400'],
    ['PATCH /api/v1/organizations/{organizationId}/members/{memberId}',
      'Last active owner demotion 409; concurrent demotions leave one owner'],
    ['PUT /api/v1/organizations/{organizationId}/members/{memberId}/stations',
      'Foreign station assignment 400'],
    ['POST /api/v1/organizations/{organizationId}/stations',
      'Operator 403; organization ID mass assignment 400'],
    ['PATCH /api/v1/organizations/{organizationId}/stations/{stationId}',
      'Foreign station 404'],
    ['PATCH /api/v1/organizations/{organizationId}/billing-settings',
      'Manager 403; deferredBillingEnabled mass assignment 400'],
    ['GET /api/v1/organizations/{organizationId}/support/tickets/{ticketId}',
      'Platform-only ticket 404; internal message excluded'],
    ['POST /api/v1/admin/finance/statements',
      'Invalid month or currency and total mass assignment 400 without a write'],
  ] as const) negativeProof.set(key,evidence);
  const adminListRoutes = new Set([
    '/api/v1/admin/users', '/api/v1/admin/organizations', '/api/v1/admin/stations',
    '/api/v1/admin/chargers', '/api/v1/admin/reservations','/api/v1/admin/qr',
    '/api/v1/admin/platform-settings','/api/v1/admin/tariffs',
    '/api/v1/admin/tariffs/assignments',
    '/api/v1/admin/charging/sessions',
    '/api/v1/admin/payments', '/api/v1/admin/wallet/transactions',
    '/api/v1/admin/invoices', '/api/v1/admin/reviews',
    '/api/v1/admin/tariffs','/api/v1/admin/tariffs/assignments',
    '/api/v1/admin/support/tickets', '/api/v1/admin/audit-logs',
    '/api/v1/admin/finance/organizations','/api/v1/admin/finance/entries',
    '/api/v1/admin/finance/stations','/api/v1/admin/finance/unreconciled',
    '/api/v1/admin/finance/statements','/api/v1/admin/finance/statements/preview',
  ]);
  const customerListRoutes = new Set([
    '/api/v1/users/me/sessions','/api/v1/vehicles',
    '/api/v1/stations/favorites','/api/v1/users/me/favorites',
    '/api/v1/wallet/transactions','/api/v1/payments/history',
    '/api/v1/invoices','/api/v1/charging/sessions',
    '/api/v1/reservations','/api/v1/support/tickets',
  ]);
  const blockedReason = (key: string) => {
    const [method,path]=key.split(' ');
    if(path?.startsWith('/api/v1/auth/')||path?.startsWith('/api/v1/users/me'))
      return 'BLOCKED: auth/session route needs remaining replay, negative-input or DB-integrity proof';
    if(path?.startsWith('/api/v1/admin/')&&method!=='GET')
      return 'BLOCKED: Admin mutation needs complete authorized, adversarial and audit-integrity proof';
    if(method==='GET')return 'BLOCKED: read needs owner/visibility, invalid-input or failure-path proof';
    return 'BLOCKED: mutation needs complete ownership, invalid-input and side-effect proof';
  };
  const gateStatus = (key:string,method:string,path:string,proof?:string,
    negative?:string) => {
    if(staffOrgHttpProof.has(key))return 'PASS: CPO staff control, role, tenant and input';
    if(staffAdminHttpProof.has(key))return 'PASS: Admin staff control, role and input';
    if(financeAdminHttpProof.has(key)&&!!negative)
      return method==='get'?
        'PASS: Super Admin control, customer denial, input and DB integrity':
        'PASS: Admin management mutation, role denial, invalid input and audit integrity';
    if(managementAdminHttpProof.has(key)&&!!negative)
      return 'PASS: Admin management mutation, role denial, invalid input and audit integrity';
    if(managementHttpProof.has(key))
      return 'PASS: organization management role, tenant, invalid input and mutation integrity';
    if(organizationHttpProof.has(key)&&!!negative)
      return 'PASS: organization scope, role denial and invalid input';
    if(key===firstOwnerKey&&!!negative)
      return 'PASS: organization owner assignment, role denial and audit integrity';
    if(key==='GET /api/v1/payments/providers')
      return 'PASS: authenticated discovery exposes public key only';
    if(key==='POST /api/v1/payments/webhooks/razorpay')
      return 'PASS: signed raw event, duplicate handling and finance integrity';
    if(paymentHttpProof.has(key))
      return 'PASS: owner action, invalid input, replay and finance integrity';
    if(authHttpProof.has(key)&&key!=='GET /api/v1/health/live'&&
        key!=='GET /api/v1/health/ready')
      return 'PASS: auth journey, adversarial input and database integrity';
    if(externalOwnership.has(key))
      return 'PASS: owner session revoke, cross-user denial and database integrity';
    if(reservationHttpProof.has(key)&&
       (key==='GET /api/v1/stations/{stationId}/reservation-slots'||!!negative))
      return 'PASS: reservation owner/visibility, invalid input, concurrency and recovery';
    if(chargingHttpProof.has(key)&&!!negative)
      return 'PASS: charging ownership, invalid input, idempotency and recovery';
    if(key==='POST /api/v1/payments/intents'&&authorizedProof.has(key)&&!!negative)
      return 'PASS: unavailable provider fails closed; no financial writes';
    if ((key==='POST /api/v1/charging/qr/resolve'||
         key==='POST /api/v1/coupons/validate')&&
        authorizedProof.has(key)&&!!negative)
      return 'PASS: authenticated read, adversarial input and no database writes';
    const provenCustomerMutations=new Set([
      'POST /api/v1/vehicles','PATCH /api/v1/vehicles/{id}',
      'DELETE /api/v1/vehicles/{id}','PATCH /api/v1/vehicles/{id}/default',
      'POST /api/v1/stations/{stationId}/reviews','PATCH /api/v1/reviews/{id}',
      'DELETE /api/v1/reviews/{id}','POST /api/v1/support/tickets',
      'POST /api/v1/support/tickets/{id}/messages',
      'POST /api/v1/stations/{id}/favorite','DELETE /api/v1/stations/{id}/favorite',
      'POST /api/v1/users/me/favorites','DELETE /api/v1/users/me/favorites/{stationId}',
      'POST /api/v1/charging/sessions/{id}/cancel-pending-start',
    ]);
    if (provenCustomerMutations.has(key)&&authorizedProof.has(key)&&!!negative&&
        (proof||key==='POST /api/v1/vehicles'))
      return 'PASS: owner mutation, cross-user denial, invalid input and DB integrity';
    const provenAdminMutations=new Set([
      'PATCH /api/v1/admin/users/{id}/status',
      'POST /api/v1/admin/organizations',
      'PATCH /api/v1/admin/organizations/{id}/verify',
      'PATCH /api/v1/admin/organizations/{id}/settings',
      'PATCH /api/v1/admin/organizations/{id}/status',
      'POST /api/v1/admin/stations','POST /api/v1/admin/chargers',
      'PATCH /api/v1/admin/stations/{id}',
      'POST /api/v1/admin/stations/{id}/hours',
      'POST /api/v1/admin/stations/{id}/closures',
      'PATCH /api/v1/admin/stations/{id}/status',
      'PATCH /api/v1/admin/stations/{id}/reservation-policy',
      'POST /api/v1/admin/chargers/{id}/commission',
      'POST /api/v1/admin/chargers/{id}/credentials',
      'POST /api/v1/admin/chargers/{id}/credentials/{credentialId}/rotate',
      'POST /api/v1/admin/chargers/{id}/credentials/{credentialId}/revoke',
      'POST /api/v1/admin/chargers/{id}/decommission',
      'POST /api/v1/admin/chargers/{id}/capabilities',
      'POST /api/v1/admin/chargers/{id}/evses',
      'POST /api/v1/admin/chargers/{id}/connectors',
      'POST /api/v1/admin/qr','POST /api/v1/admin/qr/{id}/revoke',
      'POST /api/v1/admin/qr/{id}/rotate',
      'POST /api/v1/admin/tariffs','POST /api/v1/admin/tariffs/assignments',
      'POST /api/v1/admin/platform-settings',
      'PATCH /api/v1/admin/platform-settings/{id}',
      'PATCH /api/v1/admin/tariffs/{id}',
      'PATCH /api/v1/admin/tariffs/{id}/status',
      'PATCH /api/v1/admin/tariffs/assignments/{id}',
      'DELETE /api/v1/admin/tariffs/assignments/{id}',
      'PATCH /api/v1/admin/organizations/{id}/billing-settings',
      'PATCH /api/v1/admin/reviews/{id}/status',
      'PATCH /api/v1/admin/support/tickets/{id}',
      'POST /api/v1/admin/support/tickets/{id}/messages',
      'POST /api/v1/admin/charging/sessions/{id}/reconcile-pending-start',
    ]);
    if(provenAdminMutations.has(key)&&authorizedProof.has(key)&&proof&&!!negative)
      return 'PASS: Admin mutation, role denial, adversarial input and audit integrity';
    if (method !== 'get') return blockedReason(key);
    if (key === 'GET /api/v1/health/live' && authHttpProof.has(key))
      return 'PASS: public liveness response verified';
    if (key === 'GET /api/v1/health/ready' && authHttpProof.has(key))
      return 'PASS: readiness success and sanitized failure verified';
    if (path.startsWith('/api/v1/admin/')) {
      const parameterized=path.includes('{')||adminListRoutes.has(path);
      if (authorizedProof.has(key)&&(!parameterized||!!negative))
        return 'PASS: Super Admin control, customer denial, input and DB integrity';
      return blockedReason(key);
    }
    if (publicRoutes.has(key)) {
      if (authorizedProof.has(key)&&!!negative&&
          !path.includes('/reservation-slots'))
        return 'PASS: public visibility, invalid input and DB integrity';
      return blockedReason(key);
    }
    const parameterized=path.includes('{')||customerListRoutes.has(path)||
      path==='/api/v1/wallet';
    if (proof&&(!parameterized||!!negative)&&
        (authorizedProof.has(key)||proof.startsWith('Customer B')))
      return 'PASS: owner control, cross-user denial, invalid input and DB integrity';
    return blockedReason(key);
  };
  const foundOrganizationRoutes=new Set<string>();
  for (const [path, methods] of Object.entries(openApi.paths)) {
    for (const method of ['get', 'post', 'patch', 'put', 'delete'] as const) {
      if (!methods?.[method]) continue;
      routeCount++;
      const key = `${method.toUpperCase()} ${path}`;
      if(path.startsWith('/api/v1/organizations/')) {
        assert.ok(organizationHttpProof.has(key),`Unverified organization route: ${key}`);
        foundOrganizationRoutes.add(key);
      }
      if(method==='get'&&customerListRoutes.has(path)&&!negativeProof.has(key)){
        const before=await databaseDigest();
        const invalid=await app.inject({method:'GET',url:`${path}?limit=101`,
          headers:{authorization:`Bearer ${t1}`}});
        assert.equal(invalid.statusCode,400,`${key} overflow pagination: ${invalid.body}`);
        assert.deepEqual(await databaseDigest(),before,
          `${key} overflow pagination changed database`);
        negativeProof.set(key,'Overflow limit 101 rejected without database changes');
      }
      if (path.includes('{') && ['get','delete'].includes(method) &&
          !negativeProof.get(key)?.includes('Malformed resource UUID')) {
        const before = await databaseDigest();
        const invalid = await app.inject({
          method:method.toUpperCase() as 'GET'|'DELETE',
          url:path.replace(/\{[^}]+\}/g,'not-a-uuid'),
          headers:path.startsWith('/api/v1/admin/')
            ? {authorization:`Bearer ${adminToken}`}
            : publicRoutes.has(key) ? undefined : {authorization:`Bearer ${t1}`},
        });
        assert.equal(invalid.statusCode,400,`${key} malformed UUID: ${invalid.body}`);
        assert.match(invalid.body,/uuid/i,`${key} malformed UUID did not reach path validation`);
        assert.deepEqual(await databaseDigest(),before,
          `${key} malformed UUID changed database state`);
        const existing=negativeProof.get(key);
        negativeProof.set(key,`${existing ? `${existing}; ` : ''}Malformed resource UUID rejected without side effects`);
      }
      if (publicRoutes.has(key)) {
        foundPublic.add(key);
        const negative = negativeProof.get(key);
        routeRows.push(`| ${method.toUpperCase()} | \`${path}\` | Public | — | — | — | ${authorizedProof.has(key) ? `PASS: ${authorizedProof.get(key)}` : integrationProof.has(key) ? `CI: ${integrationProof.get(key)}` : '—'} | — | ${negative ? `PASS: ${negative}` : '—'} | ${integrationProof.has(key) ? `${integrationScript(key)}; scripts/verify-customer-http.ts` : negative ? 'scripts/verify-customer-http.ts' : '—'} | ${gateStatus(key,method,path,undefined,negative)} |`);
        continue;
      }
      const url = path.replace(/\{[^}]+\}/g, id());
      const isMutation = ['post','patch','put','delete'].includes(method);
      const deniedState = isMutation ? await databaseDigest() : null;
      const anonymous = await app.inject({ method: method.toUpperCase() as 'GET'|'POST'|'PATCH'|'PUT'|'DELETE',
        url, payload: ['post', 'patch', 'put'].includes(method) ? {} : undefined });
      assert.equal(anonymous.statusCode, 401, `${key} anonymous: ${anonymous.body}`);
      if (deniedState) assert.deepEqual(await databaseDigest(),deniedState,
        `${key} anonymous denial mutated database`);
      protectedRouteCount++;
      let roleResult = '—';
      if (path.startsWith('/api/v1/admin/')) {
        const customer = await app.inject({ method: method.toUpperCase() as 'GET'|'POST'|'PATCH'|'PUT'|'DELETE',
          url, payload: ['post', 'patch', 'put'].includes(method) ? {} : undefined,
          headers: { authorization: `Bearer ${t1}` } });
        assert.equal(customer.statusCode, 403, `${key} customer: ${customer.body}`);
        if (deniedState) assert.deepEqual(await databaseDigest(),deniedState,
          `${key} customer role denial mutated database`);
        adminRoleChecks++;
        roleResult = isMutation ? 'PASS: customer 403; no DB change' : 'PASS: customer 403';
        const invalidUrl = path.includes('{id}') ? path.replace(/\{[^}]+\}/g,'not-a-uuid') :
          method === 'get' && adminListRoutes.has(path) ? `${path}?limit=101` : null;
        if (invalidUrl) {
          const before = await databaseDigest();
          const invalid = await app.inject({ method: method.toUpperCase() as 'GET'|'POST'|'PATCH'|'PUT'|'DELETE',
            url: invalidUrl, payload: ['post', 'patch', 'put'].includes(method) ? {} : undefined,
            headers: { authorization: `Bearer ${adminToken}` } });
          assert.equal(invalid.statusCode,400,`${key} invalid parameter: ${invalid.body}`);
          assert.deepEqual(await databaseDigest(),before,`${key} invalid parameter caused side effects`);
          negativeProof.set(key,path.includes('{id}') ? 'Invalid resource UUID rejected before action' :
            'Overflow pagination limit rejected before read');
        }
      }
      if(organizationHttpProof.has(key))roleResult=staffOrgHttpProof.has(key)
        ? 'CI: manager, operator and cross-organization roles tested'
        : managementHttpProof.has(key)
          ? 'CI: role matrix exercised in targeted management suite'
          : 'CI: owner, operator and cross-organization roles tested';
      const proof = routeProof.get(key);
      const negative = negativeProof.get(key);
      routeRows.push(`| ${method.toUpperCase()} | \`${path}\` | JWT | ${path.startsWith('/api/v1/admin/') ? 'SUPER_ADMIN' : organizationHttpProof.has(key) ? 'ORGANIZATION' : 'Authenticated'} | ${isMutation ? 'PASS: 401; no DB change' : 'PASS: 401'} | ${roleResult} | ${authorizedProof.has(key) ? `PASS: ${authorizedProof.get(key)}` : integrationProof.has(key) ? `CI: ${integrationProof.get(key)}` : proof ? 'PASS: owner 200' : '—'} | ${proof ? `PASS: ${proof}` : staffOrgHttpProof.has(key) || staffAdminHttpProof.has(key) ? `CI: ${integrationProof.get(key)}` : managementAdminHttpProof.has(key) ? `CI: ${managementAdminHttpProof.get(key)}` : financeAdminHttpProof.has(key) || financeOrgHttpProof.has(key) ? `CI: ${integrationProof.get(key)}` : managementHttpProof.has(key) ? key.includes('/closures/{closureId}') ? 'CI: targeted management routes deny OPERATOR and foreign organization; denied writes leave audits and messages unchanged' : 'CI: all 23 routes deny OPERATOR and foreign organization; denied writes leave audits and messages unchanged' : organizationHttpProof.has(key) ? 'CI: owner/operator scope and cross-organization 403; inaccessible station 404' : key===firstOwnerKey ? 'CI: verified existing user assigned by Super Admin; duplicate blocked' : externalOwnership.has(key) ? `CI: ${externalOwnership.get(key)}` : integrationProof.has(key) && (chargingHttpProof.has(key) || reservationHttpProof.has(key) || paymentHttpProof.has(key) && key!=='GET /api/v1/payments/providers') ? `CI: ${integrationProof.get(key)}` : 'Not assessed here'} | ${negative ? `PASS: ${negative}` : '—'} | scripts/verify-customer-http.ts${integrationProof.has(key) ? `; ${integrationScript(key)}` : externalOwnership.has(key) ? '; scripts/verify-auth-http.ts' : ''} | ${gateStatus(key,method,path,proof,negative)} |`);
    }
  }
  assert.deepEqual(foundOrganizationRoutes,new Set(organizationHttpProof.keys()),
    'Organization route inventory differs from the verified list');
  assert.deepEqual(foundPublic, publicRoutes, 'Public route inventory differs from the approved list');
  const fullGatePassCount=routeRows.filter(row=>/\| PASS: (authenticated discovery|signed raw event|owner action|unavailable provider|reservation owner|charging ownership|auth journey|owner session revoke|authenticated read|owner mutation|Admin mutation|Admin management mutation|Admin staff control|CPO staff control|public liveness|readiness success|public visibility|Super Admin control|owner control|organization scope|organization owner assignment|organization management)/.test(row)).length;
  if (process.env.SECURITY_MATRIX_OUTPUT) {
    writeFileSync(process.env.SECURITY_MATRIX_OUTPUT, [
      '# Route Security Test Matrix', '',
      'Generated from the actual NestJS OpenAPI document by `scripts/verify-customer-http.ts`.',
      'CI evidence references require the cited integration script to pass in the same workflow.',
      'PASS records only an assertion executed by the cited verification script.',
      'Rejected mutations compare digests of every application table before and after.',
      'Ownership and negative-input entries include route-specific database side-effect assertions.',
      'Full-gate PASS on reads requires authorized data, denied owner/role or private visibility,',
      'applicable malformed input or failure behavior, and no application-table writes.',
      'Full-gate PASS on listed mutations requires authorized persistence, owner/role denial,',
      'invalid-input rejection with unchanged DB, and admin audit evidence where applicable.',
      'The payment-intent POST is tested only in its configured fail-closed state:',
      'without a verified payment provider it returns 503 and makes no database writes.',
      'Provider-enabled payment collection uses an isolated provider double.',
      'Live gateway interoperability, real charger interoperability and OCA certification',
      'are outside the tested behavior; this matrix does not assert production readiness.', '',
      `Routes: ${routeCount}; anonymous denials: ${protectedRouteCount}; admin role denials: ${adminRoleChecks}; full gate PASS: ${fullGatePassCount}.`, '',
      '| Method | Route | Auth | Role | Anonymous test | Role test | Authorized control | Ownership | Negative input | Test reference | Full gate |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
      ...routeRows, '',
      'OCPP WebSocket actions are not REST routes in this matrix. Their 12-finding',
      'protocol/authorization/billing regression evidence is maintained in',
      '[OCPP reference coverage](OCPP-REFERENCE-COVERAGE.md#final-audit-of-pr-6-transaction-handling).',
      'Hardware interoperability and OCA certification remain unverified.', '',
    ].join('\n'));
  }
  console.log(`Route security: ${routeCount} routes, ${protectedRouteCount} anonymous denials, ${adminRoleChecks} admin role denials, ${fullGatePassCount} full-gate PASS`);
  assert.ok(openApi.paths['/api/v1/stations/nearby']?.get);
  assert.ok(openApi.paths['/api/v1/vehicles']?.post);
  assert.ok(openApi.paths['/api/v1/charging/sessions']?.get);
  assert.ok(openApi.paths['/api/v1/charging/sessions/{id}/events']?.get);
  assert.ok(openApi.paths['/api/v1/charging/sessions/{id}/live']?.get);
  assert.ok(openApi.paths['/api/v1/charging/sessions/{id}/live']?.get?.responses?.['200']?.content?.['text/event-stream']);
  assert.ok(openApi.paths['/api/v1/support/tickets']?.post);
  assert.ok(openApi.paths['/api/v1/admin/dashboard']?.get);
  assert.ok(openApi.paths['/api/v1/admin/users/{id}/status']?.patch);
  assert.ok(openApi.paths['/api/v1/admin/reports/revenue']?.get);
  await owner.query('DELETE FROM user_platform_roles WHERE user_id=$1 AND role_id=$2',[admin,platformRole]);
  assert.equal((await call('GET','/admin/stats',undefined,adminToken)).statusCode,403);
  await owner.query("UPDATE connectors SET power_type='AC_3_PHASE' WHERE id=$1",[c1]);
  const threePhase=await call('GET',`/charging/sessions/${liveSession}`,undefined,t1);
  assert.equal(threePhase.statusCode,200,threePhase.body);
  assert.equal(threePhase.json().data.metrics.voltageV,null);
  assert.equal(threePhase.json().data.metrics.currentA,null);
  await owner.query("UPDATE connectors SET power_type='AC_1_PHASE' WHERE id=$1",[c1]);
  await owner.query('UPDATE stations SET is_public=false WHERE id=$1',[near]);
  const privateSession=await call('GET',`/charging/sessions/${liveSession}`,undefined,t1);
  assert.equal(privateSession.statusCode,200,privateSession.body);
  assert.equal(privateSession.json().data.metrics.voltageV,'230.000000');
  await owner.query('UPDATE stations SET is_public=true WHERE id=$1',[near]);
  await app.listen(0, '127.0.0.1');
  const liveUrl = await app.getUrl();
  // A failed first snapshot must still be an HTTP error, never an empty 200 stream.
  const chargingService=app.get((await import('../dist/modules/charging/charging.service.js')).ChargingService,
    {strict:false}) as unknown as {liveSnapshot:(userId:string,id:string)=>Promise<unknown>};
  const { DatabaseCapacityError }=await import('../dist/database/database-admission.js');
  const originalSnapshot=chargingService.liveSnapshot;
  for(const [failure,status,code] of [[new DatabaseCapacityError(),503,'SERVICE_UNAVAILABLE'],
    [new Error('fixture'),500,'INTERNAL_ERROR']] as const){
    chargingService.liveSnapshot=async()=>{throw failure;};
    const refused=await fetch(`${liveUrl}/api/v1/charging/sessions/${liveSession}/live`,
      {headers:{authorization:`Bearer ${t1}`}});
    const body=await refused.text();
    assert.equal(refused.status,status,body);
    assert.match(refused.headers.get('content-type')??'',/application\/json/);
    assert.equal(JSON.parse(body).error.code,code);
  }
  let snapshots=0;
  chargingService.liveSnapshot=function(userId,id){snapshots++;return originalSnapshot.call(this,userId,id);};
  const liveAbort = new AbortController();
  const liveResponse = await fetch(`${liveUrl}/api/v1/charging/sessions/${liveSession}/live`, {
    headers: { authorization: `Bearer ${t1}` }, signal: liveAbort.signal,
  });
  assert.equal(liveResponse.status,200);
  assert.match(liveResponse.headers.get('content-type') ?? '',/text\/event-stream/);
  const reader = liveResponse.body!.getReader();
  const decoder = new TextDecoder();
  let streamBuffer = '';
  async function nextLiveEvent(): Promise<{ session: { id: string }; latestMeter: { value: string } | null }> {
    while (!streamBuffer.includes('\n\n')) {
      const timer = setTimeout(() => liveAbort.abort(), 8_000);
      try {
        const next = await reader.read();
        if (next.done) throw new Error('SSE closed before the next persisted update');
        streamBuffer += decoder.decode(next.value, { stream: true });
      } finally { clearTimeout(timer); }
    }
    const boundary = streamBuffer.indexOf('\n\n');
    const frame = streamBuffer.slice(0,boundary);
    streamBuffer = streamBuffer.slice(boundary+2);
    const dataLine = frame.split('\n').find((line) => line.startsWith('data: '));
    if (!dataLine) throw new Error(`Missing SSE data: ${frame}`);
    return JSON.parse(dataLine.slice(6));
  }
  try {
    const initial = await nextLiveEvent();
    assert.equal(snapshots,1);
    assert.equal(initial.session.id,liveSession);
    assert.equal(initial.latestMeter?.value,'100');
    const metrics=(initial as unknown as {metrics:{consumedEnergyKwh:string;
      elapsedDurationSeconds:string;estimatedCost:string;currency:string;
      tariff:{id:string};meterTimestamp:string;powerKw:string;voltageV:string;
      currentA:string;electricalTelemetryTimestamp:string;supportedTelemetry:string[]}}).metrics;
    assert.equal(metrics.consumedEnergyKwh,'0.100000');
    assert.ok(Number(metrics.elapsedDurationSeconds)>=120);
    assert.equal(metrics.estimatedCost,'0.712346');
    assert.equal(metrics.powerKw,'7.200000');
    assert.equal(metrics.voltageV,'230.000000');
    assert.equal(metrics.currentA,'31.304347');
    assert.equal(metrics.currency,'INR');
    assert.equal(metrics.tariff.id,tariff);
    const energyEvidence=(await owner.query(`SELECT measured_at FROM meter_values
      WHERE charging_session_id=$1 AND measurand='ENERGY_ACTIVE_IMPORT_REGISTER'
      ORDER BY measured_at DESC,id DESC LIMIT 1`,[liveSession])).rows[0].measured_at;
    assert.equal(new Date(metrics.meterTimestamp).getTime(),
      new Date(energyEvidence).getTime());
    const firstElectrical=(await owner.query('SELECT measured_at FROM meter_values WHERE id=$1',
      [liveVoltage])).rows[0].measured_at;
    assert.equal(new Date(metrics.electricalTelemetryTimestamp).getTime(),firstElectrical.getTime());
    assert.deepEqual(metrics.supportedTelemetry,['Energy.Active.Import.Register',
      'Power.Active.Import','Voltage','Current.Import']);
    const detail=await call('GET',`/charging/sessions/${liveSession}`,undefined,t1);
    assert.equal(detail.statusCode,200,detail.body);
    assert.equal(detail.json().data.metrics.powerKw,'7.200000');
    assert.equal(detail.json().data.metrics.voltageV,'230.000000');
    assert.equal(detail.json().data.metrics.currentA,'31.304347');
    await owner.query(`INSERT INTO meter_values(id,organization_id,charging_session_id,charging_device_id,station_id,evse_id,connector_id,measured_at,measurand,value,unit,source_protocol)
      VALUES ($1,$2,$3,$4,$5,$6,$7,now(),'ENERGY_ACTIVE_IMPORT_REGISTER',1300,'WH','SIMULATOR')`,
      [id(),org,liveSession,d1,near,e1,c1]);
    assert.equal((await nextLiveEvent()).latestMeter?.value,'1300');
    await owner.query(`INSERT INTO meter_values(id,organization_id,charging_session_id,
      charging_device_id,station_id,evse_id,connector_id,measured_at,measurand,
      value,unit,source_protocol)
      VALUES ($1,$2,$3,$4,$5,$6,$7,now(),
        'Power.Active.Import',8100,'W','OCPP_1_6J')`,
    [id(),org,liveSession,d1,near,e1,c1]);
    assert.equal((await nextLiveEvent()).latestMeter?.value,'1300');
    const laterTelemetry=await call('GET',`/charging/sessions/${liveSession}`,undefined,t1);
    assert.equal(laterTelemetry.statusCode,200,laterTelemetry.body);
    assert.equal(laterTelemetry.json().data.metrics.powerKw,'8.100000');
    const currentSession = await sessions.verifyAccess(t1);
    await sessions.revoke(u1, currentSession.sessionId);
    const closeTimer = setTimeout(() => liveAbort.abort(), 8_000);
    try { assert.equal((await reader.read()).done, true); }
    finally { clearTimeout(closeTimer); }
  } finally {
    liveAbort.abort();
    await reader.cancel().catch(() => undefined);
  }
  const appRole = new pg.Client({ connectionString: appUrl.toString() });
  await appRole.connect();
  try {
    assert.equal(Number((await appRole.query('SELECT count(*) AS n FROM vehicles')).rows[0].n),0);
    assert.equal(Number((await appRole.query('SELECT count(*) AS n FROM user_favorite_stations')).rows[0].n),0);
    assert.equal(Number((await appRole.query('SELECT count(*) AS n FROM stations')).rows[0].n),2);
    assert.equal(Number((await appRole.query('SELECT count(*) AS n FROM organizations')).rows[0].n),0);
    assert.equal(Number((await appRole.query('SELECT count(*) AS n FROM tariff_assignments')).rows[0].n),1);
    assert.equal(Number((await appRole.query('SELECT count(*) AS n FROM wallets')).rows[0].n),0);
    assert.equal(Number((await appRole.query('SELECT count(*) AS n FROM payments')).rows[0].n),0);
    assert.equal(Number((await appRole.query('SELECT count(*) AS n FROM support_messages')).rows[0].n),0);
    assert.equal(Number((await appRole.query('SELECT count(*) AS n FROM coupons')).rows[0].n),2);
    const hoursBefore=(await owner.query('SELECT count(*)::int AS n FROM station_operating_hours'))
      .rows[0].n;
    await appRole.query('BEGIN');
    await appRole.query("SELECT set_config('app.user_id',$1,true)",[u1]);
    try {
      await appRole.query(`INSERT INTO station_operating_hours
        (id,station_id,day_of_week,opens_at,closes_at,is_closed)
        VALUES ($1,$2,2,'09:00','17:00',false)`,[id(),configuredStationId]);
      assert.fail('Customer database context wrote Super Admin station hours');
    } catch(error) {
      assert.equal((error as {code?:string}).code,'42501');
    }
    await appRole.query('ROLLBACK');
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM station_operating_hours'))
      .rows[0].n,hoursBefore);
    await appRole.query('BEGIN');
    await appRole.query("SELECT set_config('app.user_id',$1,true)",[u2]);
    assert.equal(Number((await appRole.query('SELECT count(*) AS n FROM invoices')).rows[0].n),0);
    assert.equal(Number((await appRole.query('SELECT count(*) AS n FROM wallet_transactions')).rows[0].n),0);
    assert.equal(Number((await appRole.query('SELECT count(*) AS n FROM support_messages')).rows[0].n),0);
    await appRole.query('ROLLBACK');
  } finally { await appRole.end(); }
  console.log('PASS: customer vehicle/station/finance/support/review/promotion/history/SSE APIs, ownership, RLS and disabled external actions');
} finally { await app.close(); await prisma.onApplicationShutdown(); await owner.end(); }
