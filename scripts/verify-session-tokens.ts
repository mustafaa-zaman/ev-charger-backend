// Run only against a disposable, migrated ev_charger_session_verify database.
import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';

if (process.env.DB_VERIFY_DATABASE !== 'ev_charger_session_verify') {
  throw new Error('Use the disposable ev_charger_session_verify database');
}
const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl = new URL(process.env.DATABASE_URL!);
ownerUrl.pathname = appUrl.pathname = '/ev_charger_session_verify';
const owner = new pg.Client({ connectionString: ownerUrl.toString() });
await owner.connect();
const userId = randomUUID();
await owner.query(`INSERT INTO users(id,first_name,email,status)
  VALUES ($1,'Auth Test','session-test@example.com','ACTIVE')`, [userId]);
await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
await owner.query('GRANT SELECT ON users TO ev_charger_app');
await owner.query('GRANT SELECT,INSERT,UPDATE ON user_sessions TO ev_charger_app');

process.env.DATABASE_URL = appUrl.toString();
const { PrismaService } = await import('../src/prisma/prisma.service.js');
const { SessionTokenService } = await import('../src/auth/session-tokens.js');
const prisma = new PrismaService();
const sessions = new SessionTokenService(prisma, randomBytes(32));
try {
  const issued = await sessions.issue(userId, { id: 'test-device' });
  assert.equal((await sessions.verifyAccess(issued.accessToken)).userId, userId);
  const [header, payload, signature] = issued.accessToken.split('.');
  const tampered = `${header}.${payload}.${signature?.startsWith('a') ? 'b' : 'a'}${signature?.slice(1)}`;
  await assert.rejects(sessions.verifyAccess(tampered), /Invalid access token/);
  const rotated = await sessions.rotate(issued.refreshToken);
  assert.notEqual(rotated.refreshToken, issued.refreshToken);
  await assert.rejects(sessions.rotate(issued.refreshToken), /Invalid refresh token/);
  const active = await sessions.verifyAccess(rotated.accessToken);
  await sessions.revoke(userId, active.sessionId);
  await assert.rejects(sessions.verifyAccess(rotated.accessToken), /revoked/);
  await assert.rejects(sessions.rotate(rotated.refreshToken), /Invalid refresh token/);
  console.log('PASS: access validation, refresh rotation, replay rejection and immediate revocation');
} finally {
  await prisma.onModuleDestroy();
  await owner.end();
}
