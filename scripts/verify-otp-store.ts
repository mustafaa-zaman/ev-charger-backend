// Run only against a disposable, migrated ev_charger_auth_verify database.
import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import type { OtpDelivery } from '../src/modules/auth/otp-delivery.js';

if (!/^ev_charger_auth_verify(?:_[a-z0-9]+)?$/.test(process.env.DB_VERIFY_DATABASE ?? '')) {
  throw new Error('Use the disposable ev_charger_auth_verify database');
}
const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl = new URL(process.env.DATABASE_URL!);
ownerUrl.pathname = appUrl.pathname = `/${process.env.DB_VERIFY_DATABASE}`;
const owner = new pg.Client({ connectionString: ownerUrl.toString() });
await owner.connect();
await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
await owner.query('GRANT SELECT,INSERT,UPDATE ON otp_challenges TO ev_charger_app');

process.env.DATABASE_URL = appUrl.toString();
const { PrismaService } = await import('../src/database/prisma.service.js');
const { PrismaOtpChallengeStore } = await import('../src/modules/auth/prisma-otp-store.js');
const { OtpChallengeService, OtpRateLimitError } = await import('../src/modules/auth/otp-challenge.js');
const prisma = new PrismaService();
const store = new PrismaOtpChallengeStore(prisma);
let sentCode = '';
let failDelivery = false;
const delivery: OtpDelivery = { async send(input) {
  if (failDelivery) throw new Error('provider unavailable');
  sentCode = input.code;
} };
const service = new OtpChallengeService(store, delivery, randomBytes(32));
try {
  const first = await service.request('EMAIL', 'Test.User@Example.Com');
  const firstCode = sentCode;
  assert.match(sentCode, /^\d{6}$/);
  const stored = await owner.query<{ destination: string; otp_hash: string }>(
    'SELECT destination,otp_hash FROM otp_challenges WHERE id=$1', [first.challengeId],
  );
  assert.equal(stored.rows[0]?.destination, 'test.user@example.com');
  assert.notEqual(stored.rows[0]?.otp_hash, sentCode);
  assert.equal(await service.verify(first.challengeId, 'EMAIL', 'test.user@example.com', firstCode), true);
  // A wrong code must fail and count; use a guaranteed different value.
  const second = await service.request('EMAIL', 'second@example.com');
  const wrong = sentCode === '000000' ? '000001' : '000000';
  assert.equal(await service.verify(second.challengeId, 'EMAIL', 'second@example.com', wrong), false);
  assert.equal(await service.verify(second.challengeId, 'EMAIL', 'second@example.com', sentCode), true);
  assert.equal(await service.verify(second.challengeId, 'EMAIL', 'second@example.com', sentCode), false);

  const retry = await service.request('EMAIL', 'transaction-retry@example.com');
  const retryCode = sentCode;
  const retryHash = service.verificationHash(retry.challengeId, retryCode)!;
  await assert.rejects(store.consumeAndRun(retry.challengeId, 'transaction-retry@example.com',
    retryHash, new Date(), async () => { throw new Error('user creation failed'); }), /user creation failed/);
  assert.equal(await service.verify(retry.challengeId, 'EMAIL', 'transaction-retry@example.com', retryCode), true);

  for (let i = 0; i < 5; i++) await service.request('EMAIL', 'rate-limited@example.com');
  await assert.rejects(service.request('EMAIL', 'rate-limited@example.com'), OtpRateLimitError);
  failDelivery = true;
  await assert.rejects(service.request('EMAIL', 'failed@example.com'), /provider unavailable/);
  const failed = await owner.query<{ expires_at: Date }>(
    "SELECT expires_at FROM otp_challenges WHERE destination='failed@example.com'",
  );
  assert.ok(failed.rows[0]?.expires_at.getTime() < Date.now());
  console.log('PASS: OTP hashing, normalization, transactional rollback, attempts, one-time use, rate limit and delivery failure');
} finally {
  await prisma.onApplicationShutdown();
  await owner.end();
}
