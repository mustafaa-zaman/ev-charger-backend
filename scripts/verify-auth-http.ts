// Disposable database only; injects a fake OTP delivery adapter into Nest tests.
import 'dotenv/config';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import pg from 'pg';
import { Test } from '@nestjs/testing';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';

if (process.env.DB_VERIFY_DATABASE !== 'ev_charger_auth_http_verify') {
  throw new Error('Use disposable ev_charger_auth_http_verify database');
}
const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl = new URL(process.env.DATABASE_URL!);
ownerUrl.pathname = appUrl.pathname = '/ev_charger_auth_http_verify';
const owner = new pg.Client({ connectionString: ownerUrl.toString() });
await owner.connect();
await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
await owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ev_charger_app');

process.env.DATABASE_URL = appUrl.toString();
process.env.AUTH_SIGNING_KEY_BASE64 = randomBytes(32).toString('base64');
process.env.OTP_HASH_KEY_BASE64 = randomBytes(32).toString('base64');
const { AppModule } = await import('../dist/app.module.js');
const { OTP_DELIVERY } = await import('../dist/auth/auth.service.js');
const { SocialVerifier } = await import('../dist/auth/social-verifier.js');
const { HttpExceptionFilter } = await import('../dist/http-exception.filter.js');
const { privateKey, publicKey } = await generateKeyPair('RS256');
const publicJwk = { ...await exportJWK(publicKey), kid: 'http-test' };
const localKeys = createLocalJWKSet({ keys: [publicJwk] });
const socialVerifier = new SocialVerifier(
  { google: ['http-google-client'], apple: ['http-apple-client'] },
  { google: localKeys, apple: localKeys },
);
const signSocial = (provider: 'GOOGLE' | 'APPLE', nonce: string) => new SignJWT({
  nonce, email: `${provider.toLowerCase()}-http@example.com`, email_verified: true,
}).setProtectedHeader({ alg: 'RS256', kid: 'http-test' })
  .setIssuer(provider === 'GOOGLE' ? 'https://accounts.google.com' : 'https://appleid.apple.com')
  .setAudience(provider === 'GOOGLE' ? 'http-google-client' : 'http-apple-client')
  .setSubject(`${provider.toLowerCase()}-subject`).setIssuedAt().setExpirationTime('5m').sign(privateKey);
let deliveredCode = '';
const module = await Test.createTestingModule({ imports: [AppModule] })
  .overrideProvider(OTP_DELIVERY).useValue({ async send(input: { code: string }) { deliveredCode = input.code; } })
  .overrideProvider(SocialVerifier).useValue(socialVerifier)
  .compile();
const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
app.setGlobalPrefix('api');
app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
app.useGlobalFilters(new HttpExceptionFilter());
await app.init();
await app.getHttpAdapter().getInstance().ready();

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, payload?: object, token?: string) =>
  app.inject({ method, url: `/api/v1${path}`, payload,
    headers: token ? { authorization: `Bearer ${token}` } : undefined });
try {
  assert.equal((await call('GET', '/users/me')).statusCode, 401);
  assert.equal((await call('POST', '/auth/otp/request', { channel: 'EMAIL' })).statusCode, 400);
  const requested = await call('POST', '/auth/otp/request', {
    channel: 'EMAIL', destination: 'http-test@example.com',
  });
  assert.equal(requested.statusCode, 202, requested.body);
  const challengeId = requested.json().challengeId;
  assert.match(deliveredCode, /^\d{6}$/);
  const wrong = deliveredCode === '000000' ? '000001' : '000000';
  assert.equal((await call('POST', '/auth/otp/verify', {
    channel: 'EMAIL', destination: 'http-test@example.com', challengeId, code: wrong, firstName: 'HTTP',
  })).statusCode, 401);
  const verified = await call('POST', '/auth/otp/verify', {
    channel: 'EMAIL', destination: 'http-test@example.com', challengeId,
    code: deliveredCode, firstName: 'HTTP', deviceId: 'test-phone',
  });
  assert.equal(verified.statusCode, 200, verified.body);
  const { accessToken, refreshToken, userId } = verified.json();
  assert.equal((await call('GET', '/users/me', undefined, accessToken)).json().email, 'http-test@example.com');
  const updated = await call('PATCH', '/users/me', { firstName: 'Updated' }, accessToken);
  assert.equal(updated.statusCode, 200, updated.body);
  assert.equal(updated.json().first_name, 'Updated');
  const sessions = await call('GET', '/users/me/sessions', undefined, accessToken);
  assert.equal(sessions.statusCode, 200, sessions.body);
  assert.equal(sessions.json().length, 1);
  assert.equal(sessions.json()[0].device_id, 'test-phone');
  const rotated = await call('POST', '/auth/refresh', { refreshToken });
  assert.equal(rotated.statusCode, 200, rotated.body);
  assert.notEqual(rotated.json().refreshToken, refreshToken);
  assert.equal((await call('POST', '/auth/refresh', { refreshToken })).statusCode, 409);
  for (const provider of ['GOOGLE', 'APPLE'] as const) {
    const socialNonce = await call('POST', '/auth/social/nonce');
    assert.equal(socialNonce.statusCode, 201, socialNonce.body);
    const idToken = await signSocial(provider, socialNonce.json().nonce);
    const socialLogin = await call('POST', '/auth/social', {
      provider, idToken, nonce: socialNonce.json().nonce, firstName: provider,
    });
    assert.equal(socialLogin.statusCode, 200, socialLogin.body);
    assert.equal((await call('GET', '/users/me', undefined, socialLogin.json().accessToken)).json().email,
      `${provider.toLowerCase()}-http@example.com`);
    assert.equal((await call('POST', '/auth/social', {
      provider, idToken, nonce: socialNonce.json().nonce, firstName: provider,
    })).statusCode, 401);
  }
  const logout = await call('POST', '/auth/logout', {}, rotated.json().accessToken);
  assert.equal(logout.statusCode, 204, logout.body);
  assert.equal((await call('GET', '/users/me', undefined, rotated.json().accessToken)).statusCode, 401);

  const requestedAgain = await call('POST', '/auth/otp/request', {
    channel: 'EMAIL', destination: 'http-test@example.com',
  });
  const verifiedAgain = await call('POST', '/auth/otp/verify', {
    channel: 'EMAIL', destination: 'http-test@example.com',
    challengeId: requestedAgain.json().challengeId, code: deliveredCode,
  });
  assert.equal(verifiedAgain.statusCode, 200, verifiedAgain.body);
  const close = await call('DELETE', '/users/me', undefined, verifiedAgain.json().accessToken);
  assert.equal(close.statusCode, 204, close.body);
  assert.equal((await call('GET', '/users/me', undefined, verifiedAgain.json().accessToken)).statusCode, 401);
  const user = await owner.query('SELECT status FROM users WHERE id=$1', [userId]);
  assert.equal(user.rows[0]?.status, 'CLOSED');
  const phoneRequest = await call('POST', '/auth/otp/request', {
    channel: 'SMS', destination: '+919876543210',
  });
  assert.equal(phoneRequest.statusCode, 202, phoneRequest.body);
  const phoneLogin = await call('POST', '/auth/otp/verify', {
    channel: 'SMS', destination: '+919876543210',
    challengeId: phoneRequest.json().challengeId, code: deliveredCode, firstName: 'Phone',
  });
  assert.equal(phoneLogin.statusCode, 200, phoneLogin.body);
  const phoneToken = phoneLogin.json().accessToken;
  const phoneProfile = await call('GET', '/users/me', undefined, phoneToken);
  assert.equal(phoneProfile.json().phone_e164, '+919876543210');
  const phoneSessions = await call('GET', '/users/me/sessions', undefined, phoneToken);
  assert.equal(phoneSessions.json().length, 1);
  const revoke = await call('DELETE', `/users/me/sessions/${phoneSessions.json()[0].id}`, undefined, phoneToken);
  assert.equal(revoke.statusCode, 204, revoke.body);
  assert.equal((await call('GET', '/users/me', undefined, phoneToken)).statusCode, 401);
  for (let index = 0; index < 1; index++) {
    const limited = await call('POST', '/auth/otp/request', {
      channel: 'EMAIL', destination: `limit-${index}@example.com`,
    });
    assert.equal(limited.statusCode, 202, limited.body);
  }
  assert.equal((await call('POST', '/auth/otp/request', {
    channel: 'EMAIL', destination: 'limit-final@example.com',
  })).statusCode, 429);

  const unconfiguredModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const unconfiguredApp = unconfiguredModule.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  unconfiguredApp.setGlobalPrefix('api');
  unconfiguredApp.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  unconfiguredApp.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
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
  console.log('PASS: HTTP email/phone OTP, Google/Apple JWT login, profile, sessions, replay, rate limit, closure and unconfigured paths');
} finally {
  await app.close();
  await owner.end();
}
