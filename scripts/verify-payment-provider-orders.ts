// Disposable migrated PostgreSQL only. Never point this at production.
import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const db = process.env.DB_VERIFY_DATABASE;
if (!/^ev_charger_payments_verify(?:_[a-z0-9]+)?$/.test(db ?? ''))
  throw new Error('Use only the disposable ev_charger_payments_verify database');
const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl = new URL(process.env.DATABASE_URL!);
ownerUrl.pathname = appUrl.pathname = `/${db}`;
if (ownerUrl.hostname !== '127.0.0.1' || appUrl.hostname !== '127.0.0.1')
  throw new Error('Payment verification requires local PostgreSQL');
const owner = new pg.Client({ connectionString: ownerUrl.toString() });
const app = new pg.Client({ connectionString: appUrl.toString() });
await owner.connect();
await app.connect();
const userA = randomUUID(), userB = randomUUID();
const walletA = randomUUID(), walletB = randomUUID();
const intentA = randomUUID(), intentB = randomUUID();
const orderA = randomUUID(), orderB = randomUUID();
const paymentA = randomUUID(), paymentB = randomUUID();

try {
  const providerIndexes=await owner.query<{indexname:string}>(`SELECT indexname FROM pg_indexes
    WHERE schemaname='public' AND indexname IN
      ('payments_provider_id_uq','refunds_provider_id_uq',
       'payments_provider_payment_id_uq','refunds_provider_refund_id_uq')
    ORDER BY indexname`);
  assert.deepEqual(providerIndexes.rows.map(row=>row.indexname),
    ['payments_provider_id_uq','refunds_provider_id_uq']);
  await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
  await owner.query('GRANT SELECT ON payment_intents TO ev_charger_app');
  await owner.query(`INSERT INTO users(id,first_name,email,status) VALUES
    ($1,'First','finance-first@example.test','ACTIVE'),
    ($2,'Second','finance-second@example.test','ACTIVE')`, [userA, userB]);
  await owner.query(`INSERT INTO wallets(id,user_id,currency,status) VALUES
    ($1,$2,'INR','ACTIVE'),($3,$4,'INR','ACTIVE')`, [walletA, userA, walletB, userB]);
  await owner.query(`INSERT INTO payment_intents(id,user_id,purpose,wallet_id,amount,currency,status,idempotency_key)
    VALUES ($1,$2,'WALLET_TOPUP',$3,10,'INR','PENDING','first'),
    ($4,$5,'WALLET_TOPUP',$6,10,'INR','PENDING','second')`,
  [intentA,userA,walletA,intentB,userB,walletB]);
  await owner.query(`INSERT INTO provider_orders(id,payment_intent_id,user_id,provider,attempt_number,
    provider_order_id,receipt,amount_minor,currency,status)
    VALUES ($1,$2,$3,'RAZORPAY',1,'order_A123','intent_A123',1000,'INR','CREATED'),
           ($4,$5,$6,'RAZORPAY',1,'order_B123','intent_B123',1000,'INR','CREATED')`,
  [orderA,intentA,userA,orderB,intentB,userB]);
  await owner.query(`INSERT INTO payments(id,payment_intent_id,user_id,provider,provider_payment_id,
    provider_order_id,amount_captured,currency,status) VALUES
    ($1,$2,$3,'RAZORPAY','pay_A123','order_A123',10,'INR','CAPTURED'),
    ($4,$5,$6,'RAZORPAY','pay_B123','order_B123',10,'INR','CAPTURED')`,
  [paymentA,intentA,userA,paymentB,intentB,userB]);
  await owner.query(`INSERT INTO refunds(id,payment_id,provider,provider_refund_id,amount,currency,
    status,idempotency_key) VALUES ($1,$2,'RAZORPAY','rfnd_A123',1,'INR','PROCESSING','first')`,
  [randomUUID(),paymentA]);
  await app.query('BEGIN');
  await app.query('SELECT set_config($1,$2,true)', ['app.user_id', userA]);
  const visible = await app.query('SELECT id FROM provider_orders ORDER BY id');
  assert.deepEqual(visible.rows.map((row) => row.id), [orderA]);
  await app.query('ROLLBACK');
  await app.query('BEGIN');
  await app.query('SELECT set_config($1,$2,true)', ['app.user_id', userB]);
  assert.deepEqual((await app.query('SELECT id FROM provider_orders')).rows.map((row) => row.id), [orderB]);
  await app.query('ROLLBACK');
  await app.query('BEGIN');
  await app.query('SELECT set_config($1,$2,true)', ['app.user_id', userA]);
  await assert.rejects(app.query(`INSERT INTO provider_orders(id,payment_intent_id,user_id,
    provider,attempt_number,receipt,amount_minor,currency,status)
    VALUES ($1,$2,$3,'RAZORPAY',2,'client_attempt',1000,'INR','CREATING')`,
  [randomUUID(),intentA,userA]), (error: Error & { code?: string }) => error.code === '42501');
  await app.query('ROLLBACK');

  async function duplicate(sql: string, params: unknown[]) {
    await owner.query('SAVEPOINT expected_duplicate');
    try {
      await assert.rejects(owner.query(sql, params), (error: Error & { code?: string }) =>
        error.code === '23505');
    } finally { await owner.query('ROLLBACK TO SAVEPOINT expected_duplicate'); }
  }
  await owner.query('BEGIN');
  const insert = `INSERT INTO provider_orders(id,payment_intent_id,user_id,provider,attempt_number,
    provider_order_id,receipt,amount_minor,currency,status)
    VALUES ($1,$2,$3,'RAZORPAY',$4,$5,$6,1000,'INR','CREATED')`;
  await duplicate(insert, [randomUUID(),intentA,userA,1,'order_C123','intent_C123']);
  await duplicate(insert, [randomUUID(),intentA,userA,2,'order_A123','intent_C123']);
  await duplicate(insert, [randomUUID(),intentA,userA,2,'order_C123','intent_A123']);
  await duplicate(`INSERT INTO payments(id,payment_intent_id,user_id,provider,
    provider_payment_id,amount_captured,currency,status)
    VALUES ($1,$2,$3,'RAZORPAY','pay_A123',0,'INR','PENDING')`, [randomUUID(),intentB,userB]);
  await duplicate(`INSERT INTO refunds(id,payment_id,provider,provider_refund_id,
    amount,currency,status,idempotency_key)
    VALUES ($1,$2,'RAZORPAY','rfnd_A123',1,'INR','PROCESSING','second')`, [randomUUID(),paymentB]);
  await owner.query('ROLLBACK');
  console.log('PASS: provider order/payment/refund uniqueness and customer read/write RLS');
} finally {
  await app.end();
  await owner.end();
}
