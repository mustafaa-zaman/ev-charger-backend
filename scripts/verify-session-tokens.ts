// Run only against a disposable, migrated ev_charger_session_verify database.
import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';

if (!/^ev_charger_session_verify(?:_[a-z0-9]+)?$/.test(process.env.DB_VERIFY_DATABASE ?? '')) {
  throw new Error('Use the disposable ev_charger_session_verify database');
}
const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl = new URL(process.env.DATABASE_URL!);
ownerUrl.pathname = appUrl.pathname = `/${process.env.DB_VERIFY_DATABASE}`;
const owner = new pg.Client({ connectionString: ownerUrl.toString() });
await owner.connect();
const userId = randomUUID();
await owner.query(`INSERT INTO users(id,first_name,email,status)
  VALUES ($1,'Auth Test','session-test@example.com','ACTIVE')`, [userId]);
await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
await owner.query('GRANT SELECT ON users TO ev_charger_app');
await owner.query('GRANT SELECT,INSERT,UPDATE ON user_sessions TO ev_charger_app');

process.env.DATABASE_URL = appUrl.toString();
const { PrismaService } = await import('../src/database/prisma.service.js');
const { SessionTokenService, ConcurrentRefreshError } = await import('../src/modules/auth/session-tokens.js');
const prisma = new PrismaService();
let now = new Date();
const sessions = new SessionTokenService(prisma, randomBytes(32), () => now);
try {
  const issued = await sessions.issue(userId, { id: 'test-device' });
  assert.equal((await sessions.verifyAccess(issued.accessToken)).userId, userId);
  const [header, payload, signature] = issued.accessToken.split('.');
  const tampered = `${header}.${payload}.${signature?.startsWith('a') ? 'b' : 'a'}${signature?.slice(1)}`;
  await assert.rejects(sessions.verifyAccess(tampered), /Invalid access token/);
  const rotations = await Promise.allSettled([
    sessions.rotate(issued.refreshToken), sessions.rotate(issued.refreshToken),
  ]);
  const successful = rotations.find((result) => result.status === 'fulfilled');
  const concurrent = rotations.find((result) => result.status === 'rejected');
  assert.ok(successful && successful.status === 'fulfilled');
  assert.ok(concurrent && concurrent.status === 'rejected');
  assert.ok(concurrent.reason instanceof ConcurrentRefreshError);
  assert.notEqual(successful.value.refreshToken, issued.refreshToken);
  const active = await sessions.verifyAccess(successful.value.accessToken);
  const forged = `${active.sessionId}.${'A'.repeat(43)}.${'B'.repeat(43)}`;
  await assert.rejects(sessions.rotate(forged), /Invalid refresh token/);
  assert.equal((await sessions.verifyAccess(successful.value.accessToken)).userId, userId);
  now = new Date(now.getTime() + 11_000);
  await assert.rejects(sessions.rotate(issued.refreshToken), /Invalid refresh token/);
  await assert.rejects(sessions.verifyAccess(successful.value.accessToken), /revoked/);
  const secondSession = await sessions.issue(userId);
  const secondActive = await sessions.verifyAccess(secondSession.accessToken);
  await sessions.revoke(userId, secondActive.sessionId);
  await assert.rejects(sessions.verifyAccess(secondSession.accessToken), /revoked/);
  console.log('PASS: concurrent refresh, forged token, stale replay revocation and access checks');
} finally {
  await prisma.onApplicationShutdown();
  await owner.end();
}
