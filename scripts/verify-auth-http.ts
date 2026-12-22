// Disposable database only; intercepts Resend transport in Nest tests.
import 'dotenv/config';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import pg from 'pg';
import { Test } from '@nestjs/testing';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

if (!/^ev_charger_auth_http_verify(?:_[a-z0-9]+)?$/.test(process.env.DB_VERIFY_DATABASE ?? '')) {
  throw new Error('Use disposable ev_charger_auth_http_verify database');
}
const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl = new URL(process.env.DATABASE_URL!);
ownerUrl.pathname = appUrl.pathname = `/${process.env.DB_VERIFY_DATABASE}`;
const owner = new pg.Client({ connectionString: ownerUrl.toString() });
await owner.connect();
await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
await owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ev_charger_app');
const auditedTables=(await owner.query(`SELECT tablename FROM pg_tables
  WHERE schemaname='public' AND tablename NOT IN ('spatial_ref_sys','_prisma_migrations')
  ORDER BY tablename`)).rows.map((row:{tablename:string})=>row.tablename);
const digestQuery=`SELECT jsonb_object_agg(tablename,digest) AS state FROM (${auditedTables
  .map((name:string)=>`SELECT '${name.replaceAll("'","''")}' AS tablename,
    (SELECT md5(COALESCE(string_agg(t::text,chr(10) ORDER BY t::text),chr(1)))
     FROM "${name.replaceAll('"','""')}" t) AS digest`).join(' UNION ALL ')}) audited`;
const databaseDigest=async ()=>(await owner.query(digestQuery)).rows[0].state;

process.env.DATABASE_URL = appUrl.toString();
process.env.AUTH_SIGNING_KEY_BASE64 = randomBytes(32).toString('base64');
process.env.OTP_HASH_KEY_BASE64 = randomBytes(32).toString('base64');
const { AppModule } = await import('../dist/app.module.js');
const { OTP_DELIVERY } = await import('../dist/modules/auth/auth.service.js');
const { ResendOtpDelivery } = await import('../dist/integrations/email/resend-otp.delivery.js');
const { SocialVerifier } = await import('../dist/integrations/social/social-verifier.js');
const { HttpExceptionFilter } = await import('../dist/common/http-exception.filter.js');
const { RejectNulPipe } = await import('../dist/common/reject-nul.pipe.js');
const { privateKey, publicKey } = await generateKeyPair('RS256');
const publicJwk = { ...await exportJWK(publicKey), kid: 'http-test' };
const localKeys = createLocalJWKSet({ keys: [publicJwk] });
const socialVerifier = new SocialVerifier(
  { google: ['http-google-client'] }, { google: localKeys },
);
const signGoogle = (nonce: string, email = 'google-http@example.com', subject = 'google-subject',
  claims: Record<string, unknown> = {}) => new SignJWT({
  nonce, email, email_verified: true, ...claims,
}).setProtectedHeader({ alg: 'RS256', kid: 'http-test' })
  .setIssuer('https://accounts.google.com').setAudience('http-google-client')
  .setSubject(subject).setIssuedAt().setExpirationTime('5m').sign(privateKey);
let deliveredCode = '';
const emailDelivery = new ResendOtpDelivery('test-only-key', 'no-reply@example.test',
  (async (_url: string, init?: RequestInit) => {
    const message = JSON.parse(String(init?.body));
    assert.equal(message.from, 'no-reply@example.test');
    deliveredCode = String(message.html.match(/letter-spacing:8px">(\d{6})</)?.[1] ?? '');
    return new Response('{"id":"test-only"}', { status: 200 });
  }) as typeof fetch);
const module = await Test.createTestingModule({ imports: [AppModule] })
  .overrideProvider(OTP_DELIVERY).useValue(emailDelivery)
  .overrideProvider(SocialVerifier).useValue(socialVerifier)
  .compile();
const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
app.setGlobalPrefix('api');
app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
app.useGlobalPipes(new RejectNulPipe(), new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
app.useGlobalFilters(new HttpExceptionFilter());
await app.init();
await app.getHttpAdapter().getInstance().ready();

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, payload?: object, token?: string) =>
  app.inject({ method, url: `/api/v1${path}`, payload,
    headers: token ? { authorization: `Bearer ${token}` } : undefined });
try {
  const unauthenticated = await call('GET', '/users/me');
  assert.equal(unauthenticated.statusCode, 401);
  assert.deepEqual(Object.keys(unauthenticated.json()).sort(), ['data', 'error', 'message', 'success']);
  assert.equal(unauthenticated.json().success, false);
  assert.equal(unauthenticated.json().data, null);
  const beforeInvalidAuth=await databaseDigest();
  const invalidRequest = await call('POST', '/auth/otp/request', { channel: 'EMAIL' });
  assert.equal(invalidRequest.statusCode, 400);
  assert.equal(invalidRequest.json().error.code, 'VALIDATION_ERROR');
  assert.equal((await call('POST', '/auth/social', { provider: 'APPLE', idToken: 'x', nonce: 'x' })).statusCode, 400);
  assert.deepEqual(await databaseDigest(),beforeInvalidAuth,
    'Invalid OTP/social requests changed database state');
  const health = await call('GET', '/health/live');
  assert.deepEqual(health.json(), { status: 'ok' });
  const ready = await call('GET', '/health/ready');
  assert.equal(ready.statusCode,200,ready.body);
  assert.deepEqual(ready.json(), { status: 'ready' });
  const openApi = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('Test API')
    .setVersion('1').addBearerAuth().build());
  const loginResponse = openApi.paths['/api/v1/auth/otp/verify']?.post?.responses?.['200'];
  assert.ok(loginResponse && 'content' in loginResponse);
  assert.ok(openApi.paths['/api/v1/users/me/sessions']?.get?.responses?.['200']);
  const meSchema=openApi.components?.schemas?.UserMeResponseDto as
    {properties?:Record<string,unknown>}|undefined;
  assert.ok(meSchema?.properties?.roles);
  const patchSchema=openApi.components?.schemas?.UserProfileResponseDto as
    {properties?:Record<string,unknown>}|undefined;
  assert.equal(patchSchema?.properties?.roles,undefined);
  assert.ok(openApi.components?.schemas?.AuthTokensDto);
  assert.ok(openApi.components?.schemas?.ApiErrorResponseDto);
  const requested = await call('POST', '/auth/otp/request', {
    channel: 'EMAIL', destination: 'http-test@example.com',
  });
  assert.equal(requested.statusCode, 202, requested.body);
  assert.equal(requested.json().success, true);
  const challengeId = requested.json().data.challengeId;
  assert.match(deliveredCode, /^\d{6}$/);
  const wrong = deliveredCode === '000000' ? '000001' : '000000';
  const beforeWrong=(await owner.query(`SELECT verified_at,attempts FROM otp_challenges
    WHERE id=$1`,[challengeId])).rows[0];
  assert.equal((await call('POST', '/auth/otp/verify', {
    channel: 'EMAIL', destination: 'http-test@example.com', challengeId, code: wrong, firstName: 'HTTP',
  })).statusCode, 401);
  const afterWrong=(await owner.query(`SELECT verified_at,attempts FROM otp_challenges
    WHERE id=$1`,[challengeId])).rows[0];
  assert.equal(afterWrong.verified_at,beforeWrong.verified_at);
  assert.equal(afterWrong.attempts,beforeWrong.attempts+1);
  const beforeFailedCreation=await databaseDigest();
  const invalidName = await call('POST', '/auth/otp/verify', {
    channel: 'EMAIL', destination: 'http-test@example.com', challengeId, code: deliveredCode,
    firstName: '   ',
  });
  assert.equal(invalidName.statusCode, 400, invalidName.body);
  assert.equal(invalidName.json().error.code, 'INVALID_FIRST_NAME');
  assert.deepEqual(await databaseDigest(),beforeFailedCreation,
    'Failed user creation consumed OTP or wrote partial auth state');
  const nullName = await call('POST', '/auth/otp/verify', {
    channel: 'EMAIL', destination: 'http-test@example.com', challengeId,
    code: deliveredCode, firstName: null,
  });
  assert.equal(nullName.statusCode, 400, nullName.body);
  assert.equal(nullName.json().error.code, 'VALIDATION_ERROR');
  assert.deepEqual(await databaseDigest(),beforeFailedCreation,
    'Null firstName consumed OTP or wrote partial auth state');
  const verified = await call('POST', '/auth/otp/verify', {
    channel: 'EMAIL', destination: 'http-test@example.com', challengeId,
    code: deliveredCode, firstName: 'HTTP', deviceId: 'test-phone',
  });
  assert.equal(verified.statusCode, 200, verified.body);
  const { accessToken, refreshToken, userId } = verified.json().data;
  const existingUserId = randomUUID();
  await owner.query(`INSERT INTO users(id,first_name,email,status,email_verified_at)
    VALUES($1,'Existing','existing-email-otp@example.com','ACTIVE',NULL)`, [existingUserId]);
  const existingRequest = await call('POST', '/auth/otp/request', {
    channel: 'EMAIL', destination: 'existing-email-otp@example.com',
  });
  assert.equal(existingRequest.statusCode, 202, existingRequest.body);
  const existingVerified = await call('POST', '/auth/otp/verify', {
    channel: 'EMAIL', destination: 'existing-email-otp@example.com',
    challengeId: existingRequest.json().data.challengeId, code: deliveredCode,
  });
  assert.equal(existingVerified.statusCode, 200, existingVerified.body);
  assert.equal(existingVerified.json().data.userId, existingUserId);
  const existingVerification = (await owner.query(`SELECT u.email_verified_at, a.verified_at AS identity_verified_at
    FROM users u JOIN auth_identities a ON a.user_id=u.id AND a.provider='EMAIL_OTP'
    WHERE u.id=$1`, [existingUserId])).rows[0];
  assert.ok(existingVerification.email_verified_at);
  assert.ok(existingVerification.identity_verified_at);
  const beforeOtpReplay=await databaseDigest();
  assert.equal((await call('POST', '/auth/otp/verify', {
    channel: 'EMAIL', destination: 'http-test@example.com', challengeId,
    code: deliveredCode, firstName: 'HTTP',
  })).statusCode,401);
  assert.deepEqual(await databaseDigest(),beforeOtpReplay,
    'Consumed OTP replay changed database state');
  const ownProfile=(await call('GET', '/users/me', undefined, accessToken)).json().data;
  assert.equal(ownProfile.email, 'http-test@example.com');
  assert.deepEqual(ownProfile.roles,[]);
  const updated = await call('PATCH', '/users/me', { firstName: 'Updated' }, accessToken);
  assert.equal(updated.statusCode, 200, updated.body);
  assert.equal(updated.json().data.firstName, 'Updated');
  assert.equal(updated.json().data.first_name, undefined);
  for (const invalid of [{ firstName: '\u0001Bad' }, { firstName: '\nBad' },
    { lastName: 'Bad\u007f' },
    { profileImageUrl: 'http://example.com/avatar' }, { status: 'ACTIVE' }]) {
    const denied = await call('PATCH', '/users/me', invalid, accessToken);
    assert.equal(denied.statusCode, 400, denied.body);
  }
  assert.equal((await call('GET', '/users/me', undefined, accessToken)).json().data.firstName, 'Updated');
  const sessions = await call('GET', '/users/me/sessions', undefined, accessToken);
  assert.equal(sessions.statusCode, 200, sessions.body);
  assert.equal(sessions.json().data.length, 1);
  assert.deepEqual(sessions.json().meta, { page: 1, limit: 20, total: 1, totalPages: 1 });
  const emptyPage = await call('GET', '/users/me/sessions?page=2&limit=1', undefined, accessToken);
  assert.equal(emptyPage.statusCode, 200, emptyPage.body);
  assert.deepEqual(emptyPage.json().data, []);
  assert.deepEqual(emptyPage.json().meta, { page: 2, limit: 1, total: 1, totalPages: 1 });
  assert.equal((await call('GET', '/users/me/sessions?page=0', undefined, accessToken)).statusCode, 400);
  assert.equal((await call('GET', '/users/me/sessions?sortBy=lastUsedAt&sortOrder=asc',
    undefined, accessToken)).statusCode, 200);
  assert.deepEqual((await call('GET', '/users/me/sessions?platform=other',
    undefined, accessToken)).json().data, []);
  assert.equal((await call('GET', '/users/me/sessions?sortBy=invalid', undefined, accessToken)).statusCode, 400);
  assert.equal(sessions.json().data[0].deviceId, 'test-phone');
  const beforeInvalidRefresh=await databaseDigest();
  assert.equal((await call('POST', '/auth/refresh', { refreshToken: 'bad-token' })).statusCode,401);
  assert.deepEqual(await databaseDigest(),beforeInvalidRefresh,
    'Malformed refresh token changed database state');
  const rotated = await call('POST', '/auth/refresh', { refreshToken });
  assert.equal(rotated.statusCode, 200, rotated.body);
  assert.notEqual(rotated.json().data.refreshToken, refreshToken);
  const beforeConcurrent=await databaseDigest();
  const concurrent = await call('POST', '/auth/refresh', { refreshToken });
  assert.equal(concurrent.statusCode, 409);
  assert.equal(concurrent.json().error.code, 'REFRESH_IN_PROGRESS');
  assert.deepEqual(await databaseDigest(),beforeConcurrent,
    'Concurrent refresh rejection revoked or changed a valid session');
  const socialNonce = await call('POST', '/auth/social/nonce');
  assert.equal(socialNonce.statusCode, 201, socialNonce.body);
  const idToken = await signGoogle(socialNonce.json().data.nonce,
    'google-http@example.com', 'google-subject', {
      given_name: 'GoogleGiven', family_name: 'GoogleFamily',
      picture: 'https://lh3.googleusercontent.com/avatar',
    });
  const socialLogin = await call('POST', '/auth/social', {
    provider: 'GOOGLE', idToken, nonce: socialNonce.json().data.nonce, firstName: 'Fallback',
  });
  assert.equal(socialLogin.statusCode, 200, socialLogin.body);
  const googleProfile = (await call('GET', '/users/me', undefined,
    socialLogin.json().data.accessToken)).json().data;
  assert.equal(googleProfile.email, 'google-http@example.com');
  assert.equal(googleProfile.firstName, 'GoogleGiven');
  assert.equal(googleProfile.lastName, 'GoogleFamily');
  assert.equal(googleProfile.profileImageUrl, 'https://lh3.googleusercontent.com/avatar');
  assert.equal((await call('PATCH', '/users/me', { firstName: 'Manual Name' },
    socialLogin.json().data.accessToken)).statusCode, 200);
  const socialSessions = await call('GET', '/users/me/sessions', undefined, socialLogin.json().data.accessToken);
  const socialSessionId = socialSessions.json().data[0].id;
  assert.equal(socialSessions.json().data.some((session:{id:string})=>session.id===sessions.json().data[0].id),false);
  assert.equal((await call('GET', '/users/me/sessions',undefined,accessToken)).json().data
    .some((session:{id:string})=>session.id===socialSessionId),false);
  assert.equal((await call('GET', '/users/me',undefined,accessToken)).json().data.id,userId);
  const beforeNonceReplay=await databaseDigest();
  const reused = await call('POST', '/auth/social', {
    provider: 'GOOGLE', idToken, nonce: socialNonce.json().data.nonce, firstName: 'Google',
  });
  assert.equal(reused.statusCode, 401);
  assert.equal(reused.json().error.code, 'INVALID_SOCIAL_NONCE');
  assert.deepEqual(await databaseDigest(),beforeNonceReplay,
    'Social nonce replay changed database state');
  const linkNonce = await call('POST', '/auth/social/nonce');
  const linkIdToken = await signGoogle(linkNonce.json().data.nonce, 'http-test@example.com', 'link-subject');
  const beforeUnsafeLogin=await databaseDigest();
  const unsafeLogin = await call('POST', '/auth/social', {
    provider: 'GOOGLE', idToken: linkIdToken, nonce: linkNonce.json().data.nonce,
  });
  assert.equal(unsafeLogin.statusCode, 409, unsafeLogin.body);
  assert.equal(unsafeLogin.json().error.code, 'ACCOUNT_LINK_REQUIRED');
  assert.deepEqual(await databaseDigest(),beforeUnsafeLogin,
    'Rejected email-based Google auto-link changed database state');
  assert.equal((await call('POST', '/auth/social/link', {
    idToken: linkIdToken, nonce: linkNonce.json().data.nonce,
  })).statusCode, 401);
  const linked = await call('POST', '/auth/social/link', {
    idToken: linkIdToken, nonce: linkNonce.json().data.nonce,
  }, accessToken);
  assert.equal(linked.statusCode, 200, linked.body);
  assert.deepEqual(linked.json().data, { provider: 'GOOGLE', linked: true });
  const linkedLoginNonce = await call('POST', '/auth/social/nonce');
  const linkedLogin = await call('POST', '/auth/social', {
    provider: 'GOOGLE', idToken: await signGoogle(linkedLoginNonce.json().data.nonce,
      'http-test@example.com', 'link-subject'), nonce: linkedLoginNonce.json().data.nonce,
  });
  assert.equal(linkedLogin.statusCode, 200, linkedLogin.body);
  assert.equal(linkedLogin.json().data.userId, userId);
  assert.equal((await call('GET', '/users/me', undefined, linkedLogin.json().data.accessToken))
    .json().data.firstName, 'Updated', 'Google login changed an existing manual profile');
  const inUseNonce = await call('POST', '/auth/social/nonce');
  const beforeInUseLink=await databaseDigest();
  const inUseLink = await call('POST', '/auth/social/link', {
    idToken: await signGoogle(inUseNonce.json().data.nonce), nonce: inUseNonce.json().data.nonce,
  }, accessToken);
  assert.equal(inUseLink.statusCode, 409);
  assert.equal(inUseLink.json().error.code, 'GOOGLE_IDENTITY_IN_USE');
  assert.deepEqual(await databaseDigest(),beforeInUseLink,
    'Rejected Google identity takeover changed database state');
  const beforeForeignRevoke = (await owner.query(`SELECT user_id,revoked_at,
    refresh_token_hash FROM user_sessions WHERE id=$1`, [socialSessionId])).rows[0];
  const beforeForeignDigest=await databaseDigest();
  const crossUserRevoke = await call('DELETE', `/users/me/sessions/${socialSessionId}`, undefined, accessToken);
  assert.equal(crossUserRevoke.statusCode, 404);
  assert.equal(crossUserRevoke.json().error.code, 'SESSION_NOT_FOUND');
  assert.deepEqual((await owner.query(`SELECT user_id,revoked_at,
    refresh_token_hash FROM user_sessions WHERE id=$1`, [socialSessionId])).rows[0],
    beforeForeignRevoke, 'Cross-user revoke changed the target session');
  assert.deepEqual(await databaseDigest(),beforeForeignDigest,
    'Cross-user session revoke changed another database record');
  const ownRevoke = await call('DELETE', `/users/me/sessions/${socialSessionId}`,
    undefined, socialLogin.json().data.accessToken);
  assert.equal(ownRevoke.statusCode, 200, ownRevoke.body);
  assert.ok((await owner.query('SELECT revoked_at FROM user_sessions WHERE id=$1',
    [socialSessionId])).rows[0].revoked_at);
  assert.equal((await call('GET', '/users/me',undefined,
    socialLogin.json().data.accessToken)).statusCode,401);
  const existingGoogleNonce = await call('POST', '/auth/social/nonce');
  const existingGoogle = await call('POST', '/auth/social', {
    provider: 'GOOGLE', nonce: existingGoogleNonce.json().data.nonce,
    idToken: await signGoogle(existingGoogleNonce.json().data.nonce,
      'google-http@example.com', 'google-subject', { given_name: 'Changed Claim' }),
  });
  assert.equal(existingGoogle.statusCode, 200, existingGoogle.body);
  assert.equal(existingGoogle.json().data.userId, socialLogin.json().data.userId);
  assert.equal((await call('GET', '/users/me', undefined,
    existingGoogle.json().data.accessToken)).json().data.firstName, 'Manual Name');
  const logout = await call('POST', '/auth/logout', {}, rotated.json().data.accessToken);
  assert.equal(logout.statusCode, 200, logout.body);
  assert.deepEqual(logout.json(), { success: true, message: 'Operation successful', data: null });
  assert.equal((await call('GET', '/users/me', undefined, rotated.json().data.accessToken)).statusCode, 401);

  const requestedAgain = await call('POST', '/auth/otp/request', {
    channel: 'EMAIL', destination: 'http-test@example.com',
  });
  const verifiedAgain = await call('POST', '/auth/otp/verify', {
    channel: 'EMAIL', destination: 'http-test@example.com',
    challengeId: requestedAgain.json().data.challengeId, code: deliveredCode,
  });
  assert.equal(verifiedAgain.statusCode, 200, verifiedAgain.body);
  assert.equal((await call('GET', '/users/me', undefined,
    verifiedAgain.json().data.accessToken)).json().data.firstName, 'Updated');
  const close = await call('DELETE', '/users/me', undefined, verifiedAgain.json().data.accessToken);
  assert.equal(close.statusCode, 202, close.body);
  assert.equal(close.json().success, true);
  assert.equal((await call('GET', '/users/me', undefined, verifiedAgain.json().data.accessToken)).statusCode, 401);
  const user = await owner.query('SELECT status FROM users WHERE id=$1', [userId]);
  assert.equal(user.rows[0]?.status, 'CLOSED');
  const phoneRequest = await call('POST', '/auth/otp/request', {
    channel: 'SMS', destination: '+919876543210',
  });
  assert.equal(phoneRequest.statusCode, 503, phoneRequest.body);
  assert.equal(phoneRequest.json().error.code, 'SMS_OTP_UNAVAILABLE');
  const beforePhoneVerify=await databaseDigest();
  const phoneLogin = await call('POST', '/auth/otp/verify', {
    channel: 'SMS', destination: '+919876543210',
    challengeId, code: deliveredCode, firstName: 'Phone',
  });
  assert.equal(phoneLogin.statusCode, 503, phoneLogin.body);
  assert.equal(phoneLogin.json().error.code, 'SMS_OTP_UNAVAILABLE');
  assert.deepEqual(await databaseDigest(),beforePhoneVerify,
    'Disabled SMS login wrote authentication state');
  for (let index = 0; index < 1; index++) {
    const limited = await call('POST', '/auth/otp/request', {
      channel: 'EMAIL', destination: `limit-${index}@example.com`,
    });
    assert.equal(limited.statusCode, 202, limited.body);
  }
  const limitedFinal = await call('POST', '/auth/otp/request', {
    channel: 'EMAIL', destination: 'limit-final@example.com',
  });
  assert.equal(limitedFinal.statusCode, 429);
  assert.equal(limitedFinal.json().error.code, 'RATE_LIMITED');
  assert.equal((await owner.query(`SELECT count(*)::int AS total FROM otp_challenges
    WHERE destination='limit-final@example.com'`)).rows[0].total,0);

  const alternate = (path: string, payload: object, token?: string) => app.inject({
    method: 'POST', url: `/api/v1${path}`, payload, remoteAddress: '127.0.2.2',
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
  });
  const namelessEmail = 'no-name@example.com';
  const namelessRequest = await alternate('/auth/otp/request', { channel: 'EMAIL', destination: namelessEmail });
  assert.equal(namelessRequest.statusCode, 202, namelessRequest.body);
  const namelessLogin = await alternate('/auth/otp/verify', {
    channel: 'EMAIL', destination: namelessEmail,
    challengeId: namelessRequest.json().data.challengeId, code: deliveredCode,
  });
  assert.equal(namelessLogin.statusCode, 200, namelessLogin.body);
  const namelessUser = namelessLogin.json().data.userId;
  assert.equal((await call('GET', '/users/me', undefined,
    namelessLogin.json().data.accessToken)).json().data.firstName, 'Customer');
  const namelessRepeat = await alternate('/auth/otp/request', { channel: 'EMAIL', destination: namelessEmail });
  assert.equal(namelessRepeat.statusCode, 202, namelessRepeat.body);
  const namelessExisting = await alternate('/auth/otp/verify', {
    channel: 'EMAIL', destination: namelessEmail,
    challengeId: namelessRepeat.json().data.challengeId, code: deliveredCode,
  });
  assert.equal(namelessExisting.statusCode, 200, namelessExisting.body);
  assert.equal(namelessExisting.json().data.userId, namelessUser);
  const completed = await call('PATCH', '/users/me', { firstName: '  Completed  ' },
    namelessExisting.json().data.accessToken);
  assert.equal(completed.statusCode, 200, completed.body);
  assert.equal(completed.json().data.firstName, 'Completed');
  const noClaimsNonce = await alternate('/auth/social/nonce', {});
  assert.equal(noClaimsNonce.statusCode, 201, noClaimsNonce.body);
  const noClaimsGoogle = await alternate('/auth/social', {
    provider: 'GOOGLE', nonce: noClaimsNonce.json().data.nonce,
    idToken: await signGoogle(noClaimsNonce.json().data.nonce,
      'google-no-claims@example.com', 'google-no-claims'),
  });
  assert.equal(noClaimsGoogle.statusCode, 200, noClaimsGoogle.body);
  assert.equal((await call('GET', '/users/me', undefined,
    noClaimsGoogle.json().data.accessToken)).json().data.firstName, 'Customer');
  const malformedClaimsNonce = await alternate('/auth/social/nonce', {});
  const malformedClaimsGoogle = await alternate('/auth/social', {
    provider: 'GOOGLE', nonce: malformedClaimsNonce.json().data.nonce,
    idToken: await signGoogle(malformedClaimsNonce.json().data.nonce,
      'google-malformed-claims@example.com', 'google-malformed-claims', {
        given_name: 'x'.repeat(101), family_name: { unexpected: true },
        picture: 'http://example.com/avatar',
      }),
  });
  assert.equal(malformedClaimsGoogle.statusCode, 200, malformedClaimsGoogle.body);
  const malformedProfile = (await call('GET', '/users/me', undefined,
    malformedClaimsGoogle.json().data.accessToken)).json().data;
  assert.equal(malformedProfile.firstName, 'Customer');
  assert.equal(malformedProfile.lastName, null);
  assert.equal(malformedProfile.profileImageUrl, null);

  const unconfiguredModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const unconfiguredApp = unconfiguredModule.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  unconfiguredApp.setGlobalPrefix('api');
  unconfiguredApp.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  unconfiguredApp.useGlobalPipes(new RejectNulPipe(), new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  unconfiguredApp.useGlobalFilters(new HttpExceptionFilter());
  await unconfiguredApp.init();
  await unconfiguredApp.getHttpAdapter().getInstance().ready();
  try {
    const unavailable = await unconfiguredApp.inject({ method: 'POST', url: '/api/v1/auth/otp/request',
      payload: { channel: 'EMAIL', destination: 'no-provider@example.com' } });
    assert.equal(unavailable.statusCode, 503, unavailable.body);
    const unavailableSocial = await unconfiguredApp.inject({ method: 'POST', url: '/api/v1/auth/social',
      payload: { provider: 'GOOGLE', idToken: 'fake', nonce: 'test-nonce' } });
    assert.equal(unavailableSocial.statusCode, 503, unavailableSocial.body);
  } finally { await unconfiguredApp.close(); }
  const { PrismaService } = await import('../dist/database/prisma.service.js');
  const unavailableDbModule = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PrismaService).useValue({
      checkDatabase: async () => ({ connected: false, postgis: false }),
    }).compile();
  const unavailableDbApp = unavailableDbModule.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  unavailableDbApp.setGlobalPrefix('api');
  unavailableDbApp.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  unavailableDbApp.useGlobalFilters(new HttpExceptionFilter());
  try {
    await unavailableDbApp.init();
    await unavailableDbApp.getHttpAdapter().getInstance().ready();
    const notReady = await unavailableDbApp.inject({ method: 'GET', url: '/api/v1/health/ready' });
    assert.equal(notReady.statusCode,503,notReady.body);
    assert.ok(!notReady.body.includes('postgresql://'));
  } finally { await unavailableDbApp.close(); }
  console.log('PASS: HTTP OTP rollback, Google login/linking, JWT protection, camelCase responses, sessions, replay, rate limit and closure');
} finally {
  await app.close();
  await owner.end();
}
