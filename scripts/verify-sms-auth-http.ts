// Disposable PostGIS database only. No SMS leaves this process.
import 'dotenv/config';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { Test } from '@nestjs/testing';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

if (!/^ev_charger_sms_auth_verify(?:_[a-z0-9]+)?$/.test(process.env.DB_VERIFY_DATABASE ?? ''))
  throw new Error('Use disposable ev_charger_sms_auth_verify database');
const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl = new URL(process.env.DATABASE_URL!);
ownerUrl.pathname = appUrl.pathname = `/${process.env.DB_VERIFY_DATABASE}`;
const owner = new pg.Client({ connectionString: ownerUrl.toString() });
await owner.connect();
await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
await owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ev_charger_app');
process.env.DATABASE_URL = appUrl.toString();
process.env.AUTH_SIGNING_KEY_BASE64 = randomBytes(32).toString('base64');
process.env.OTP_HASH_KEY_BASE64 = randomBytes(32).toString('base64');
process.env.SMS_OTP_ENABLED = 'true';
process.env.TEXTBEE_API_KEY = 'test-only-not-a-real-key';
process.env.TEXTBEE_DEVICE_ID = 'test-device';

const { AppModule } = await import('../dist/app.module.js');
const { OTP_DELIVERY } = await import('../dist/modules/auth/auth.service.js');
const { ChannelOtpDelivery } = await import('../dist/modules/auth/channel-otp.delivery.js');
const { TextBeeOtpDelivery } = await import('../dist/integrations/sms/textbee-otp.delivery.js');
const { HttpExceptionFilter } = await import('../dist/common/http-exception.filter.js');
const { RejectNulPipe } = await import('../dist/common/reject-nul.pipe.js');

const codes = new Map<string, string>();
let gatewayStatus = 200;
const sms = new TextBeeOtpDelivery('test-only-not-a-real-key', 'test-device', 2000,
  (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.recipients.length, 1);
    assert.equal((init?.headers as Record<string, string>)['x-api-key'], 'test-only-not-a-real-key');
    codes.set(body.recipients[0], String(body.message.match(/\b(\d{6})\b/)?.[1]));
    return new Response(JSON.stringify({ data: { success: gatewayStatus === 200,
      smsBatchId: randomUUID(), recipientCount: 1 } }), { status: gatewayStatus });
  }) as typeof fetch);
const delivery = new ChannelOtpDelivery({ async send(input) { codes.set(input.destination, input.code); } }, sms);
const module = await Test.createTestingModule({ imports: [AppModule] })
  .overrideProvider(OTP_DELIVERY).useValue(delivery).compile();
const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
app.setGlobalPrefix('api');
app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
app.useGlobalPipes(new RejectNulPipe(), new ValidationPipe({ whitelist: true,
  forbidNonWhitelisted: true, transform: true }));
app.useGlobalFilters(new HttpExceptionFilter());
await app.init();
await app.getHttpAdapter().getInstance().ready();
let requestIpIndex = 1;
const call = (path: string, payload?: object, token?: string, method: 'GET'|'POST'|'PATCH' = 'POST') =>
  app.inject({ method, url: `/api/v1${path}`, payload,
    remoteAddress: `127.0.1.${requestIpIndex++ % 200 + 1}`,
    headers: token ? { authorization: `Bearer ${token}` } : undefined });
const request = async (destination: string, token?: string) => {
  const response = await call(token ? '/auth/phone/link/request' : '/auth/otp/request',
    token ? { destination } : { channel: 'SMS', destination }, token);
  assert.equal(response.statusCode, 202, response.body);
  assert.equal(response.json().success, true);
  assert.equal(response.body.includes(codes.get(destination)!), false);
  return response.json().data.challengeId as string;
};
const verify = (destination: string, challengeId: string, code: string, firstName?: string) =>
  call('/auth/otp/verify', { channel: 'SMS', destination, challengeId, code,
    ...(firstName ? { firstName } : {}) });

try {
  const doc = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('SMS test')
    .setVersion('1').addBearerAuth().build());
  for (const path of ['/api/v1/auth/phone/link/request', '/api/v1/auth/phone/link/verify']) {
    assert.ok(doc.paths[path]?.post?.security?.length, `${path} missing bearer security`);
    assert.ok(doc.paths[path]?.post?.requestBody);
  }
  assert.ok(doc.paths['/api/v1/auth/otp/request']?.post?.requestBody);
  assert.equal((await call('/auth/phone/link/request', { destination: '+919876543210' })).statusCode, 401);
  for (const destination of ['9876543210', '+9112345', '+999123456789']) {
    const invalid = await call('/auth/otp/request', { channel: 'SMS', destination });
    assert.equal(invalid.statusCode, 400, invalid.body);
  }
  const phone = '+919876543210';
  const first = await request(phone);
  const initialCode = codes.get(phone)!;
  assert.equal((await call('/auth/otp/request', { channel: 'SMS', destination: '+91 98765 43210' })).statusCode, 429);
  const wrong = initialCode === '000000' ? '000001' : '000000';
  assert.equal((await verify(phone, first, wrong, 'Mobile')).statusCode, 401);
  for(const invalidName of ['   ','Bad\u0001Name','X'.repeat(101)])
    assert.equal((await verify(phone, first, initialCode, invalidName)).statusCode,400);
  assert.equal((await owner.query('SELECT attempts FROM otp_challenges WHERE id=$1',[first])).rows[0].attempts,1,
    'Invalid display names must not consume or increment a valid challenge');
  const created = await verify(phone, first, initialCode);
  assert.equal(created.statusCode, 200, created.body);
  const userId = created.json().data.userId as string;
  assert.equal((await owner.query('SELECT phone_verified_at FROM users WHERE id=$1', [userId])).rows[0].phone_verified_at instanceof Date, true);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM auth_identities WHERE user_id=$1 AND provider='PHONE_OTP'", [userId])).rows[0].n, 1);
  assert.equal((await verify(phone, first, initialCode)).statusCode, 401);
  const token = created.json().data.accessToken as string;
  assert.equal((await call('/users/me', undefined, token, 'GET')).json().data.id, userId);
  assert.equal((await call('/users/me', undefined, token, 'GET')).json().data.firstName,'Customer');
  const completedName=await call('/users/me',{firstName:'  Mobile Customer  '},token,'PATCH');
  assert.equal(completedName.statusCode,200,completedName.body);
  assert.equal(completedName.json().data.firstName,'Mobile Customer');
  const rotated = await call('/auth/refresh', { refreshToken: created.json().data.refreshToken });
  assert.equal(rotated.statusCode, 200, rotated.body);
  assert.equal((await call('/auth/logout', {}, rotated.json().data.accessToken)).statusCode, 200);
  assert.equal((await call('/users/me', undefined, rotated.json().data.accessToken, 'GET')).statusCode, 401);

  // The cooldown is persisted and shared across app instances. Advance only test DB rows.
  await owner.query("UPDATE otp_challenges SET created_at=created_at-INTERVAL '61 seconds' WHERE destination=$1", [phone]);
  const second = await request(phone);
  const existing = await verify(phone, second, codes.get(phone)!);
  assert.equal(existing.statusCode, 200, existing.body);
  assert.equal(existing.json().data.userId, userId);
  assert.equal((await call('/users/me', undefined, existing.json().data.accessToken, 'GET'))
    .json().data.firstName,'Mobile Customer');
  await owner.query("UPDATE users SET status='SUSPENDED' WHERE id=$1", [userId]);
  await owner.query("UPDATE otp_challenges SET created_at=created_at-INTERVAL '61 seconds' WHERE destination=$1", [phone]);
  const suspendedId = await request(phone);
  const suspended = await verify(phone, suspendedId, codes.get(phone)!);
  assert.equal(suspended.statusCode, 403, suspended.body);
  assert.equal(suspended.json().error.code, 'USER_NOT_ACTIVE');
  assert.equal((await owner.query('SELECT verified_at FROM otp_challenges WHERE id=$1', [suspendedId])).rows[0].verified_at, null);
  await owner.query("UPDATE users SET status='ACTIVE' WHERE id=$1", [userId]);

  const email = 'sms-link@example.com';
  const emailRequest = await call('/auth/otp/request', { channel: 'EMAIL', destination: email });
  assert.equal(emailRequest.statusCode, 202, emailRequest.body);
  const emailLogin = await call('/auth/otp/verify', { channel: 'EMAIL', destination: email,
    challengeId: emailRequest.json().data.challengeId, code: codes.get(email), firstName: 'Email' });
  assert.equal(emailLogin.statusCode, 200, emailLogin.body);
  const emailUser = emailLogin.json().data.userId as string;
  const emailToken = emailLogin.json().data.accessToken as string;
  const org = randomUUID(), station = randomUUID(), charger = randomUUID(), evse = randomUUID();
  const reservation = randomUUID(), wallet = randomUUID(), invoice = randomUUID(), vehicle = randomUUID();
  await owner.query(`INSERT INTO organizations(id,name,slug,country_code,default_currency,default_timezone,status)
    VALUES ($1,'SMS fixture','sms-fixture','IN','INR','Asia/Kolkata','ACTIVE')`, [org]);
  await owner.query(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,country_code,
    latitude,longitude,timezone,status,opening_type)
    VALUES ($1,$2,'SMS station','sms-station','Test Street','Mumbai','IN',19.1,72.9,'Asia/Kolkata','ACTIVE','24_HOURS')`,
  [station,org]);
  await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,protocol_version,charge_point_identity,connection_status)
    VALUES ($1,$2,$3,'1.6J','sms-fixture-charger','DISCONNECTED')`,[charger,org,station]);
  await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,evse_uid,status)
    VALUES ($1,$2,$3,$4,'sms-evse','AVAILABLE')`,[evse,org,station,charger]);
  await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,charging_device_id,evse_id,
    reservation_code,status,starts_at,ends_at,policy_snapshot,currency)
    VALUES ($1,$2,$3,$4,$5,$6,'SMS-RES','PENDING',now()+interval '1 day',
      now()+interval '1 day 1 hour','{}','INR')`,[reservation,org,emailUser,station,charger,evse]);
  await owner.query(`INSERT INTO invoices(id,organization_id,user_id,reservation_id,invoice_number,currency,
    subtotal,tax_total,grand_total,status,issued_at,billing_snapshot)
    VALUES ($1,$2,$3,$4,'SMS-INV','INR',1,0,1,'ISSUED',now(),'{}')`,[invoice,org,emailUser,reservation]);
  await owner.query("INSERT INTO wallets(id,user_id,currency,status) VALUES ($1,$2,'INR','ACTIVE')",[wallet,emailUser]);
  await owner.query("INSERT INTO vehicles(id,user_id,brand,model) VALUES ($1,$2,'Fixture','EV')",[vehicle,emailUser]);
  const linkPhone = '+923001234567';
  const linkChallenge = await request(linkPhone, emailToken);
  const linkCode = codes.get(linkPhone)!;
  assert.equal((await verify(linkPhone, linkChallenge, linkCode)).statusCode, 401);
  const foreign = await call('/auth/phone/link/verify', { destination: linkPhone,
    challengeId: linkChallenge, code: linkCode }, existing.json().data.accessToken);
  assert.equal(foreign.statusCode, 401, foreign.body);
  const linked = await call('/auth/phone/link/verify', { destination: linkPhone,
    challengeId: linkChallenge, code: linkCode }, emailToken);
  assert.equal(linked.statusCode, 200, linked.body);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM audit_logs WHERE actor_user_id=$1
    AND action='PHONE_IDENTITY_LINKED' AND resource_id=$1`,[emailUser])).rows[0].n,1);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events WHERE aggregate_id=$1
    AND event_type='PHONE_IDENTITY_LINKED'`,[emailUser])).rows[0].n,1);
  for (const [table, record] of [['wallets',wallet],['invoices',invoice],['vehicles',vehicle]] as const)
    assert.equal((await owner.query(`SELECT user_id FROM ${table} WHERE id=$1`,[record])).rows[0].user_id,emailUser);
  assert.equal((await call('/auth/phone/link/verify', { destination: linkPhone,
    challengeId: linkChallenge, code: linkCode }, emailToken)).statusCode, 401);
  assert.equal((await owner.query('SELECT phone_e164 FROM users WHERE id=$1', [emailUser])).rows[0].phone_e164, linkPhone);
  await owner.query("UPDATE otp_challenges SET created_at=created_at-INTERVAL '61 seconds' WHERE destination=$1", [linkPhone]);
  const linkedLoginId = await request(linkPhone);
  const linkedLogin = await verify(linkPhone, linkedLoginId, codes.get(linkPhone)!);
  assert.equal(linkedLogin.statusCode, 200, linkedLogin.body);
  assert.equal(linkedLogin.json().data.userId, emailUser);
  const linkedToken=linkedLogin.json().data.accessToken as string;
  const walletRead=await call('/wallet',undefined,linkedToken,'GET');
  assert.equal(walletRead.statusCode,200,walletRead.body);
  assert.ok(walletRead.json().data.wallets.some((row:{id:string})=>row.id===wallet));
  const invoiceRead=await call('/invoices',undefined,linkedToken,'GET');
  assert.equal(invoiceRead.statusCode,200,invoiceRead.body);
  assert.ok(invoiceRead.json().data.some((row:{id:string})=>row.id===invoice));
  const vehicleRead=await call('/vehicles',undefined,linkedToken,'GET');
  assert.equal(vehicleRead.statusCode,200,vehicleRead.body);
  assert.ok(vehicleRead.json().data.some((row:{id:string})=>row.id===vehicle));
  const inUse = await call('/auth/phone/link/request', { destination: phone }, emailToken);
  assert.equal(inUse.statusCode, 409, inUse.body);
  const otherEmail = 'sms-other@example.com';
  const otherEmailChallenge = await call('/auth/otp/request', { channel: 'EMAIL', destination: otherEmail });
  assert.equal(otherEmailChallenge.statusCode, 202);
  const otherEmailLogin = await call('/auth/otp/verify', { channel: 'EMAIL', destination: otherEmail,
    challengeId: otherEmailChallenge.json().data.challengeId, code: codes.get(otherEmail), firstName: 'Other' });
  assert.equal(otherEmailLogin.statusCode, 200, otherEmailLogin.body);
  const otherToken = otherEmailLogin.json().data.accessToken as string;
  const alreadyOwned = await call('/auth/phone/link/request', { destination: linkPhone }, otherToken);
  assert.equal(alreadyOwned.statusCode, 409, alreadyOwned.body);
  assert.equal(alreadyOwned.json().error.code, 'PHONE_IN_USE');
  assert.equal((await owner.query('SELECT phone_e164 FROM users WHERE id=$1',
    [otherEmailLogin.json().data.userId])).rows[0].phone_e164, null);
  const otherUser = otherEmailLogin.json().data.userId as string;
  const stalePhone='+447911123460';
  const staleChallenge=await request(stalePhone,otherToken);
  const staleSession = otherEmailLogin.json().data.refreshToken.split('.')[0] as string;
  await owner.query("UPDATE user_sessions SET created_at=now()-INTERVAL '11 minutes' WHERE id=$1",[staleSession]);
  const staleVerify=await call('/auth/phone/link/verify',{destination:stalePhone,
    challengeId:staleChallenge,code:codes.get(stalePhone)},otherToken);
  assert.equal(staleVerify.statusCode,403,staleVerify.body);
  assert.equal(staleVerify.json().error.code,'RECENT_AUTH_REQUIRED');
  assert.equal((await owner.query('SELECT verified_at FROM otp_challenges WHERE id=$1',[staleChallenge])).rows[0].verified_at,null);
  const stale = await call('/auth/phone/link/request', { destination: '+447911123465' },otherToken);
  assert.equal(stale.statusCode,403,stale.body);
  assert.equal(stale.json().error.code,'RECENT_AUTH_REQUIRED');
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM otp_challenges WHERE user_id=$1",[otherUser])).rows[0].n,1);

  const adminId=randomUUID(), adminRole=randomUUID(), adminPhone='+447911123461';
  await owner.query(`INSERT INTO users(id,first_name,email,phone_e164,phone_verified_at,status)
    VALUES ($1,'Admin','sms-admin@example.com',$2,now(),'ACTIVE')`,[adminId,adminPhone]);
  await owner.query(`INSERT INTO auth_identities(id,user_id,provider,provider_subject,verified_at)
    VALUES ($1,$2,'PHONE_OTP',$3,now())`,[randomUUID(),adminId,adminPhone]);
  await owner.query(`INSERT INTO roles(id,key,name,scope,is_system)
    VALUES ($1,'SUPER_ADMIN','Super Admin','PLATFORM',true)`,[adminRole]);
  await owner.query('INSERT INTO user_platform_roles(user_id,role_id) VALUES ($1,$2)',[adminId,adminRole]);
  const adminEmailChallenge = await call('/auth/otp/request', {channel:'EMAIL',destination:'sms-admin@example.com'});
  assert.equal(adminEmailChallenge.statusCode,202);
  const adminLogin = await call('/auth/otp/verify', {channel:'EMAIL',destination:'sms-admin@example.com',
    challengeId:adminEmailChallenge.json().data.challengeId,code:codes.get('sms-admin@example.com')});
  assert.equal(adminLogin.statusCode,200,adminLogin.body);
  const adminLink = await call('/auth/phone/link/request',{destination:'+447911123462'},adminLogin.json().data.accessToken);
  assert.equal(adminLink.statusCode,403,adminLink.body);
  assert.equal(adminLink.json().error.code,'PHONE_LINK_NOT_ALLOWED');
  const adminSmsId = await request(adminPhone);
  const adminSmsLogin = await verify(adminPhone,adminSmsId,codes.get(adminPhone)!);
  assert.equal(adminSmsLogin.statusCode,403,adminSmsLogin.body);
  assert.equal(adminSmsLogin.json().error.code,'SMS_LOGIN_NOT_ALLOWED');
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM user_sessions WHERE user_id=$1',[adminId])).rows[0].n,1,
    'SMS verification must not issue a second Super Admin session');

  const raceEmail='sms-race-link@example.com';
  const raceEmailChallenge=await call('/auth/otp/request',{channel:'EMAIL',destination:raceEmail});
  assert.equal(raceEmailChallenge.statusCode,202);
  const raceEmailLogin=await call('/auth/otp/verify',{channel:'EMAIL',destination:raceEmail,
    challengeId:raceEmailChallenge.json().data.challengeId,code:codes.get(raceEmail),firstName:'Race'});
  assert.equal(raceEmailLogin.statusCode,200,raceEmailLogin.body);
  const raceUser=raceEmailLogin.json().data.userId as string;
  const raceToken=raceEmailLogin.json().data.accessToken as string;
  const phoneA='+447911123463', phoneB='+447911123464';
  const challengeA=await request(phoneA,raceToken), challengeB=await request(phoneB,raceToken);
  const linkResults=await Promise.all([
    call('/auth/phone/link/verify',{destination:phoneA,challengeId:challengeA,code:codes.get(phoneA)},raceToken),
    call('/auth/phone/link/verify',{destination:phoneB,challengeId:challengeB,code:codes.get(phoneB)},raceToken),
  ]);
  assert.deepEqual(linkResults.map((r)=>r.statusCode).sort(),[200,409]);
  const persistedPhone=(await owner.query('SELECT phone_e164 FROM users WHERE id=$1',[raceUser])).rows[0].phone_e164;
  assert.ok([phoneA,phoneB].includes(persistedPhone));
  const identities=(await owner.query("SELECT provider_subject FROM auth_identities WHERE user_id=$1 AND provider='PHONE_OTP'",[raceUser])).rows;
  assert.deepEqual(identities.map((r:{provider_subject:string})=>r.provider_subject),[persistedPhone]);
  const rejectedChallenge=persistedPhone===phoneA?challengeB:challengeA;
  assert.equal((await owner.query('SELECT verified_at FROM otp_challenges WHERE id=$1',[rejectedChallenge])).rows[0].verified_at,null);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM audit_logs WHERE actor_user_id=$1 AND action='PHONE_IDENTITY_LINKED'",[raceUser])).rows[0].n,1);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM outbox_events WHERE aggregate_id=$1 AND event_type='PHONE_IDENTITY_LINKED'",[raceUser])).rows[0].n,1);

  const expiredPhone = '+447911123456';
  const expiredId = await request(expiredPhone);
  await owner.query("UPDATE otp_challenges SET expires_at=now()-INTERVAL '1 second' WHERE id=$1", [expiredId]);
  assert.equal((await verify(expiredPhone, expiredId, codes.get(expiredPhone)!, 'Expired')).statusCode, 401);

  const attemptsPhone = '+447911123457';
  const attemptsId = await request(attemptsPhone);
  const attemptsCode = codes.get(attemptsPhone)!;
  const badCode = attemptsCode === '000000' ? '000001' : '000000';
  for (let n = 0; n < 5; n++)
    assert.equal((await verify(attemptsPhone, attemptsId, badCode, 'Attempts')).statusCode, 401);
  assert.equal((await verify(attemptsPhone, attemptsId, attemptsCode, 'Attempts')).statusCode, 401);
  assert.equal((await owner.query('SELECT attempts FROM otp_challenges WHERE id=$1', [attemptsId])).rows[0].attempts, 5);

  const supersedePhone = '+447911123458';
  const supersededId = await request(supersedePhone);
  const supersededCode = codes.get(supersedePhone)!;
  await owner.query("UPDATE otp_challenges SET created_at=created_at-INTERVAL '61 seconds' WHERE id=$1", [supersededId]);
  const replacementId = await request(supersedePhone);
  assert.equal((await verify(supersedePhone, supersededId, supersededCode, 'Old')).statusCode, 401);
  const namedRegistration=await verify(supersedePhone, replacementId, codes.get(supersedePhone)!, ' New ');
  assert.equal(namedRegistration.statusCode,200,namedRegistration.body);
  assert.equal((await call('/users/me',undefined,namedRegistration.json().data.accessToken,'GET'))
    .json().data.firstName,'New');

  const racePhone = '+447911123459';
  const concurrentRequests = await Promise.all([
    call('/auth/otp/request', { channel: 'SMS', destination: racePhone }),
    call('/auth/otp/request', { channel: 'SMS', destination: racePhone }),
  ]);
  assert.deepEqual(concurrentRequests.map((response) => response.statusCode).sort(), [202, 429]);
  const raceId = concurrentRequests.find((response) => response.statusCode === 202)!.json().data.challengeId;
  const concurrentVerifies = await Promise.all([
    verify(racePhone, raceId, codes.get(racePhone)!, 'Race'),
    verify(racePhone, raceId, codes.get(racePhone)!, 'Race'),
  ]);
  assert.deepEqual(concurrentVerifies.map((response) => response.statusCode).sort(), [200, 401]);
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM users WHERE phone_e164=$1',
    [racePhone])).rows[0].n, 1);

  const rejectPhone = '+12025550123';
  gatewayStatus = 429;
  const rejected = await call('/auth/otp/request', { channel: 'SMS', destination: rejectPhone });
  assert.equal(rejected.statusCode, 503, rejected.body);
  assert.equal(rejected.json().error.code, 'SMS_PROVIDER_QUOTA_EXHAUSTED');
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM otp_challenges WHERE destination=$1 AND expires_at>now()',
    [rejectPhone])).rows[0].n, 0);
  gatewayStatus = 500;
  const unknownPhone = '+12025550124';
  const unknown = await call('/auth/otp/request', { channel: 'SMS', destination: unknownPhone });
  assert.equal(unknown.statusCode, 503, unknown.body);
  assert.equal(unknown.json().error.code, 'SMS_DELIVERY_UNKNOWN');
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM otp_challenges WHERE destination=$1 AND expires_at>now()',
    [unknownPhone])).rows[0].n, 1);
  assert.equal((await call('/auth/otp/request', { channel: 'SMS', destination: unknownPhone })).statusCode, 429);
  gatewayStatus = 200;
  console.log('PASS: SMS login/linking, Super Admin and stale-session denial, PostgreSQL concurrent linking, audit, wallet/invoice/vehicle ownership, OTP safety, Email compatibility, refresh/logout and Swagger');
} finally {
  await app.close();
  await owner.end();
}
