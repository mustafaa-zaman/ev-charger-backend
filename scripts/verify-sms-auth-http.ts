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
const call = (path: string, payload?: object, token?: string, method: 'GET'|'POST' = 'POST') =>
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
  assert.equal((await verify(phone, first, initialCode)).statusCode, 400);
  const created = await verify(phone, first, initialCode, 'Mobile');
  assert.equal(created.statusCode, 200, created.body);
  const userId = created.json().data.userId as string;
  assert.equal((await owner.query('SELECT phone_verified_at FROM users WHERE id=$1', [userId])).rows[0].phone_verified_at instanceof Date, true);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM auth_identities WHERE user_id=$1 AND provider='PHONE_OTP'", [userId])).rows[0].n, 1);
  assert.equal((await verify(phone, first, initialCode)).statusCode, 401);
  const token = created.json().data.accessToken as string;
  assert.equal((await call('/users/me', undefined, token, 'GET')).json().data.id, userId);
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
  assert.equal((await call('/auth/phone/link/verify', { destination: linkPhone,
    challengeId: linkChallenge, code: linkCode }, emailToken)).statusCode, 401);
  assert.equal((await owner.query('SELECT phone_e164 FROM users WHERE id=$1', [emailUser])).rows[0].phone_e164, linkPhone);
  await owner.query("UPDATE otp_challenges SET created_at=created_at-INTERVAL '61 seconds' WHERE destination=$1", [linkPhone]);
  const linkedLoginId = await request(linkPhone);
  const linkedLogin = await verify(linkPhone, linkedLoginId, codes.get(linkPhone)!);
  assert.equal(linkedLogin.statusCode, 200, linkedLogin.body);
  assert.equal(linkedLogin.json().data.userId, emailUser);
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
  assert.equal((await verify(supersedePhone, replacementId, codes.get(supersedePhone)!, 'New')).statusCode, 200);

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
  console.log('PASS: SMS registration/login, phone linking, cross-purpose and cross-user protection, replay, cooldown, expiry, five-attempt lockout, supersede, concurrent request/registration, provider failure, Email compatibility, refresh/logout and Swagger');
} finally {
  await app.close();
  await owner.end();
}
