// Run after verify-database.mjs against the same disposable finance fixture.
import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const db = process.env.DB_VERIFY_DATABASE;
if (!/^ev_charger_review_verify(?:_[a-z0-9]+)?$/.test(db ?? ''))
  throw new Error('Use only a disposable review verification database');
const url = new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl = new URL(process.env.DATABASE_URL!);
url.pathname = `/${db}`;
appUrl.pathname = `/${db}`;
if (url.hostname !== '127.0.0.1' || appUrl.hostname !== '127.0.0.1')
  throw new Error('Wallet hold verification requires local PostgreSQL');
const client = new pg.Client({ connectionString: url.toString() });
const app = new pg.Client({ connectionString: appUrl.toString() });
await client.connect();
await app.connect();
try {
  const fixture = await client.query<{wallet_id:string;user_id:string;currency:string;
    balance:string;session_id:string}>(`SELECT w.id AS wallet_id,w.user_id,w.currency,
      w.balance_cached::text AS balance,s.id AS session_id
    FROM wallets w JOIN users u ON u.id=w.user_id
    JOIN charging_sessions s ON s.user_id=w.user_id
    WHERE u.email='db-review@example.test' ORDER BY s.created_at,s.id LIMIT 1`);
  const row = fixture.rows[0];
  assert.ok(row, 'Run existing disposable database guard fixture first');
  const balance = Number(row.balance);
  assert.ok(balance >= 20);
  const holdId = randomUUID();
  const insert = `INSERT INTO wallet_holds(id,wallet_id,user_id,currency,
    charging_session_id,amount,status,idempotency_key)
    VALUES ($1,$2,$3,$4,$5,$6,'ACTIVE',$7)`;
  await client.query(insert,[holdId,row.wallet_id,row.user_id,row.currency,
    row.session_id,20,randomUUID()]);
  await client.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
  await app.query('BEGIN');
  await app.query('SELECT set_config($1,$2,true)',['app.user_id',row.user_id]);
  assert.equal((await app.query('SELECT count(*)::int AS n FROM wallet_holds')).rows[0]?.n,1);
  const customerUpdate=await app.query(
    "UPDATE wallet_holds SET status='RELEASED',released_at=now() WHERE id=$1",[holdId]);
  assert.equal(customerUpdate.rowCount,0);
  await app.query('ROLLBACK');
  await app.query('BEGIN');
  await app.query('SELECT set_config($1,$2,true)',['app.user_id',randomUUID()]);
  assert.equal((await app.query('SELECT count(*)::int AS n FROM wallet_holds')).rows[0]?.n,0);
  await app.query('ROLLBACK');

  async function rejects(sql:string,params:unknown[],code='P0001') {
    await client.query('SAVEPOINT expected_failure');
    try {
      await assert.rejects(client.query(sql,params),
        (error:Error & {code?:string})=>error.code===code);
    } finally { await client.query('ROLLBACK TO SAVEPOINT expected_failure'); }
  }
  await client.query('BEGIN');
  await rejects(insert,[randomUUID(),row.wallet_id,row.user_id,row.currency,
    row.session_id,balance-19,randomUUID()]);
  await client.query('SAVEPOINT linked_credit');
  try {
    await assert.rejects(client.query(`INSERT INTO wallet_transactions(wallet_id,user_id,
      currency,transaction_type,direction,amount,charging_session_id,wallet_hold_id,
      idempotency_key,status) VALUES($1,$2,$3,'TOPUP','CREDIT',5,$4,$5,$6,'POSTED')`,
    [row.wallet_id,row.user_id,row.currency,row.session_id,holdId,randomUUID()]),
    (error:Error & {code?:string})=>error.code==='P0001' &&
      error.message.includes('wallet hold may only back a debit'));
  } finally { await client.query('ROLLBACK TO SAVEPOINT linked_credit'); }
  const debit = `INSERT INTO wallet_transactions(id,wallet_id,user_id,currency,
    transaction_type,direction,amount,charging_session_id,wallet_hold_id,
    idempotency_key,status)
    VALUES ($1,$2,$3,$4,'CHARGING','DEBIT',$5,$6,$7,$8,'POSTED')`;
  await rejects(debit,[randomUUID(),row.wallet_id,row.user_id,row.currency,
    balance-19,row.session_id,null,randomUUID()]);
  await client.query('ROLLBACK');
  assert.equal((await client.query<{balance:string}>(
    'SELECT balance_cached::text AS balance FROM wallets WHERE id=$1',
    [row.wallet_id])).rows[0]?.balance,row.balance);

  // A timer or one update cannot silently free funds without a posted debit.
  await client.query('BEGIN');
  await client.query("UPDATE wallet_holds SET status='CONSUMED' WHERE id=$1",[holdId]);
  await assert.rejects(client.query('COMMIT'),
    (error:Error & {code?:string})=>error.code==='P0001');
  await client.query('ROLLBACK');
  assert.equal((await client.query<{status:string}>(
    'SELECT status FROM wallet_holds WHERE id=$1',[holdId])).rows[0]?.status,'ACTIVE');

  await client.query('BEGIN');
  await client.query("UPDATE wallet_holds SET status='CONSUMED' WHERE id=$1",[holdId]);
  await rejects(`INSERT INTO wallet_transactions(id,wallet_id,user_id,currency,
    transaction_type,direction,amount,charging_session_id,wallet_hold_id,
    idempotency_key,status) VALUES($1,$2,$3,$4,'RESERVATION','DEBIT',5,$5,$6,$7,'POSTED')`,
  [randomUUID(),row.wallet_id,row.user_id,row.currency,row.session_id,holdId,randomUUID()]);
  await client.query(debit,[randomUUID(),row.wallet_id,row.user_id,row.currency,
    15,row.session_id,holdId,randomUUID()]);
  await client.query('COMMIT');
  const current=await client.query<{balance:string;status:string}>(
    `SELECT w.balance_cached::text AS balance,h.status
      FROM wallets w JOIN wallet_holds h ON h.wallet_id=w.id WHERE h.id=$1`,[holdId]);
  assert.equal(Number(current.rows[0]?.balance),balance-15);
  assert.equal(current.rows[0]?.status,'CONSUMED');
  const other=new pg.Client({connectionString:url.toString()});
  await other.connect();
  try {
    const holdArgs=(id:string)=>[id,row.wallet_id,row.user_id,row.currency,
      row.session_id,10,randomUUID()];
    const attempts=await Promise.allSettled([
      client.query(insert,holdArgs(randomUUID())),
      other.query(insert,holdArgs(randomUUID())),
    ]);
    assert.equal(attempts.filter(result=>result.status==='fulfilled').length,1);
    assert.equal((await client.query<{n:number}>(
      "SELECT count(*)::int AS n FROM wallet_holds WHERE wallet_id=$1 AND status='ACTIVE'",
      [row.wallet_id])).rows[0]?.n,1);
  } finally { await other.end(); }
  process.env.DATABASE_URL = appUrl.toString();
  const [{ WalletService }, { PrismaService }] = await Promise.all([
    import('../src/modules/wallet/wallet.service.js'),
    import('../src/database/prisma.service.js'),
  ]);
  const prisma = new PrismaService();
  try {
    const result = await new WalletService(prisma).balances(row.user_id, { currency: row.currency });
    const wallet = result.wallets.find(item => item.id === row.wallet_id);
    assert.ok(wallet);
    assert.equal(Number(wallet.balance), balance - 15);
    assert.equal(Number(wallet.heldBalance), 10);
    assert.equal(Number(wallet.availableBalance), balance - 25);
  } finally { await prisma.onApplicationShutdown(); }
  console.log('PASS: wallet holds reserve value, enforce RLS, serialize races and require atomic consumption');
} finally { await app.end(); await client.end(); }
