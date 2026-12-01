// Run only against a disposable, freshly migrated database.
import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

if (!/^ev_charger_review_verify(?:_[a-z0-9]+)?$/.test(process.env.DB_VERIFY_DATABASE ?? '')) {
  throw new Error('Set DB_VERIFY_DATABASE to a disposable ev_charger_review_verify database');
}
const url = new URL(process.env.MIGRATION_DATABASE_URL);
url.pathname = `/${process.env.DB_VERIFY_DATABASE}`;
const client = new pg.Client({ connectionString: url.toString() });
await client.connect();
let checks = 0;
const id = () => randomUUID();
const query = (sql, values = []) => client.query(sql, values);
async function passes(sql, values = []) { await query(sql, values); checks++; }
async function rejects(sql, values = [], code) {
  await query('SAVEPOINT expected_failure');
  try {
    await query(sql, values);
    throw new Error(`Expected rejection: ${sql}`);
  } catch (error) {
    if (error.message.startsWith('Expected rejection:')) throw error;
    if (code) assert.equal(error.code, code, error.message);
    checks++;
  } finally {
    await query('ROLLBACK TO SAVEPOINT expected_failure');
    await query('RELEASE SAVEPOINT expected_failure');
  }
}

const orgA = id(), orgB = id(), user = id(), role = id(), station = id(), publicStation = id(), inactiveStation = id(), device = id();
const evse = id(), connector = id(), session = id(), invoice = id(), wallet = id();
const intent = id(), payment = id(), topupIntent = id(), topupPayment = id(), refund = id(), walletDebit = id();
try {
  await query('BEGIN');
  await passes(`INSERT INTO users(id,first_name,email,status) VALUES ($1,'Test','db-review@example.test','ACTIVE')`, [user]);
  for (const [org, slug] of [[orgA, 'review-a'], [orgB, 'review-b']]) {
    await passes(`INSERT INTO organizations(id,name,slug,country_code,default_currency,default_timezone,status)
      VALUES ($1,$2,$2,'IN','INR','Asia/Kolkata','ACTIVE')`, [org, slug]);
  }
  await passes(`INSERT INTO roles(id,organization_id,key,name,scope) VALUES ($1,$2,'OPERATOR','Operator','ORGANIZATION')`, [role, orgA]);
  await passes(`INSERT INTO organization_members(id,organization_id,user_id,role_id,status,access_scope)
    VALUES ($1,$2,$3,$4,'ACTIVE','ALL_STATIONS')`, [id(), orgA, user, role]);
  await passes(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,country_code,latitude,longitude,timezone,status,opening_type)
    VALUES ($1,$2,'Test Station','test-station','Street','Delhi','IN',28.6,77.2,'Asia/Kolkata','ACTIVE','24_HOURS')`, [station, orgA]);
  await passes('UPDATE stations SET is_public=false WHERE id=$1', [station]);
  await passes(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,country_code,latitude,longitude,timezone,status,opening_type)
    VALUES ($1,$2,'Public B','public-b','Street','Mumbai','IN',19.1,72.9,'Asia/Kolkata','ACTIVE','24_HOURS')`, [publicStation, orgB]);
  await passes(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,country_code,latitude,longitude,timezone,status,opening_type)
    VALUES ($1,$2,'Inactive B','inactive-b','Street','Mumbai','IN',19.2,72.9,'Asia/Kolkata','INACTIVE','24_HOURS')`, [inactiveStation, orgB]);
  const loc = await query('SELECT ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lon FROM stations WHERE id=$1', [station]);
  assert.equal(Number(loc.rows[0].lat), 28.6); assert.equal(Number(loc.rows[0].lon), 77.2); checks++;
  await passes(`INSERT INTO charging_devices(id,organization_id,station_id,protocol_version,charge_point_identity,connection_status)
    VALUES ($1,$2,$3,'1.6J','review-cp','DISCONNECTED')`, [device, orgA, station]);
  await rejects(`INSERT INTO charging_devices(id,organization_id,station_id,protocol_version,charge_point_identity,connection_status)
    VALUES ($1,$2,$3,'1.6J','wrong-tenant','DISCONNECTED')`, [id(), orgB, station], '23503');
  await passes(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,evse_uid,status)
    VALUES ($1,$2,$3,$4,'1','AVAILABLE')`, [evse, orgA, station, device]);
  await passes(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,evse_id,connector_number,connector_standard,power_type,current_status)
    VALUES ($1,$2,$3,$4,$5,1,'CCS2','DC','AVAILABLE')`, [connector, orgA, station, device, evse]);
  const booking = `INSERT INTO reservations(id,organization_id,user_id,station_id,charging_device_id,evse_id,reservation_code,status,starts_at,ends_at,policy_snapshot,reservation_fee,currency)
    VALUES ($1,$2,$3,$4,$5,$6,$7,'CONFIRMED','2030-01-01 10:00Z','2030-01-01 11:00Z','{}',0,'INR')`;
  await passes(booking, [id(), orgA, user, station, device, evse, 'R-ONE']);
  await rejects(booking, [id(), orgA, user, station, device, evse, 'R-TWO'], '23P01');
  await passes(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,status,start_source)
    VALUES ($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP')`, [session, orgA, user, station, device, evse, connector]);
  await passes(`INSERT INTO invoices(id,organization_id,user_id,charging_session_id,invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot)
    VALUES ($1,$2,$3,$4,'INV-1','INR',80,0,80,'ISSUED','{}')`, [invoice, orgA, user, session]);
  await passes(`INSERT INTO payment_intents(id,user_id,organization_id,purpose,charging_session_id,amount,currency,status,idempotency_key)
    VALUES ($1,$2,$3,'CHARGING',$4,100,'INR','CAPTURED','charge-1')`, [intent, user, orgA, session]);
  await passes(`INSERT INTO payments(id,payment_intent_id,user_id,provider,amount_captured,currency,status)
    VALUES ($1,$2,$3,'test',100,'INR','CAPTURED')`, [payment, intent, user]);
  // A second provider attempt cannot capture the same intent amount again.
  await rejects(`INSERT INTO payments(id,payment_intent_id,user_id,provider,amount_captured,currency,status)
    VALUES ($1,$2,$3,'test',1,'INR','CAPTURED')`, [id(), intent, user], 'P0001');
  await passes(`INSERT INTO payments(id,payment_intent_id,user_id,provider,amount_captured,currency,status)
    VALUES ($1,$2,$3,'test',0,'INR','FAILED')`, [id(), intent, user]);
  await rejects(`UPDATE payment_intents SET amount=99 WHERE id=$1`, [intent], 'P0001');
  await passes(`INSERT INTO refunds(id,payment_id,provider,amount,currency,status,idempotency_key)
    VALUES ($1,$2,'test',40,'INR','PROCESSING','refund-1')`, [refund, payment]);
  await passes(`INSERT INTO invoice_settlements(id,invoice_id,user_id,payment_id,amount_applied,currency,applied_at,idempotency_key)
    VALUES ($1,$2,$3,$4,60,'INR',now(),'settle-1')`, [id(), invoice, user, payment]);
  await rejects(`INSERT INTO refunds(id,payment_id,provider,amount,currency,status,idempotency_key)
    VALUES ($1,$2,'test',1,'INR','PROCESSING','refund-2')`, [id(), payment], 'P0001');
  await rejects(`UPDATE payments SET amount_captured=99 WHERE id=$1`, [payment], 'P0001');
  await passes(`UPDATE refunds SET status='SUCCEEDED',processed_at=now() WHERE id=$1`, [refund]);
  await rejects(`UPDATE refunds SET status='FAILED' WHERE id=$1`, [refund], 'P0001');
  await passes(`INSERT INTO wallets(id,user_id,currency,status) VALUES ($1,$2,'INR','ACTIVE')`, [wallet, user]);
  await passes(`INSERT INTO payment_intents(id,user_id,purpose,wallet_id,amount,currency,status,idempotency_key)
    VALUES ($1,$2,'WALLET_TOPUP',$3,50,'INR','CAPTURED','topup-1')`, [topupIntent, user, wallet]);
  await passes(`INSERT INTO payments(id,payment_intent_id,user_id,provider,amount_captured,currency,status)
    VALUES ($1,$2,$3,'test',50,'INR','CAPTURED')`, [topupPayment, topupIntent, user]);
  const topup = `INSERT INTO wallet_transactions(id,wallet_id,user_id,currency,transaction_type,direction,amount,topup_payment_id,idempotency_key,status)
    VALUES ($1,$2,$3,'INR','TOPUP','CREDIT',50,$4,$5,'POSTED')`;
  await passes(topup, [id(), wallet, user, topupPayment, 'topup-ledger-1']);
  await rejects(topup, [id(), wallet, user, topupPayment, 'topup-ledger-2'], '23505');
  await rejects(topup, [id(), wallet, user, payment, 'wrong-purpose-topup'], 'P0001');
  await rejects(`INSERT INTO refunds(id,payment_id,provider,amount,currency,status,idempotency_key)
    VALUES ($1,$2,'test',1,'INR','PROCESSING','topup-refund')`, [id(), topupPayment], 'P0001');
  await passes(`INSERT INTO wallet_transactions(id,wallet_id,user_id,currency,transaction_type,direction,amount,charging_session_id,idempotency_key,status)
    VALUES ($1,$2,$3,'INR','CHARGING','DEBIT',20,$4,'debit-1','POSTED')`, [walletDebit, wallet, user, session]);
  await passes(`INSERT INTO invoice_settlements(id,invoice_id,user_id,wallet_transaction_id,amount_applied,currency,applied_at,idempotency_key)
    VALUES ($1,$2,$3,$4,20,'INR',now(),'settle-wallet-1')`, [id(), invoice, user, walletDebit]);
  await rejects(`INSERT INTO invoice_settlements(id,invoice_id,user_id,payment_id,amount_applied,currency,applied_at,idempotency_key)
    VALUES ($1,$2,$3,$4,1,'INR',now(),'settle-extra')`, [id(), invoice, user, payment], 'P0001');
  const reversal = `INSERT INTO wallet_transactions(id,wallet_id,user_id,currency,transaction_type,direction,amount,reverses_transaction_id,idempotency_key,status)
    VALUES ($1,$2,$3,'INR','REVERSAL','CREDIT',$4,$5,$6,'POSTED')`;
  await rejects(reversal, [id(), wallet, user, 20, walletDebit, 'settled-reversal'], 'P0001');
  const spareDebit = id();
  await passes(`INSERT INTO wallet_transactions(id,wallet_id,user_id,currency,transaction_type,direction,amount,charging_session_id,idempotency_key,status)
    VALUES ($1,$2,$3,'INR','CHARGING','DEBIT',5,$4,'spare-debit','POSTED')`, [spareDebit, wallet, user, session]);
  await rejects(reversal, [id(), wallet, user, 4, spareDebit, 'bad-reversal'], 'P0001');
  await passes(reversal, [id(), wallet, user, 5, spareDebit, 'good-reversal']);
  await rejects(reversal, [id(), wallet, user, 5, spareDebit, 'duplicate-reversal'], '23505');
  await rejects(`INSERT INTO wallet_transactions(id,wallet_id,user_id,currency,transaction_type,direction,amount,charging_session_id,idempotency_key,status)
    VALUES ($1,$2,$3,'INR','CHARGING','DEBIT',31,$4,'debit-2','POSTED')`, [id(), wallet, user, session], 'P0001');
  const balance = await query('SELECT balance_cached FROM wallets WHERE id=$1', [wallet]);
  assert.equal(Number(balance.rows[0].balance_cached), 30); checks++;
  await query('SAVEPOINT wallet_tamper');
  await query('UPDATE wallets SET balance_cached=31 WHERE id=$1', [wallet]);
  try {
    await query('SET CONSTRAINTS wallet_balance_reconcile IMMEDIATE');
    throw new Error('Expected wallet reconciliation rejection');
  } catch (error) {
    if (error.message === 'Expected wallet reconciliation rejection') throw error;
    assert.equal(error.code, 'P0001'); checks++;
  } finally {
    await query('ROLLBACK TO SAVEPOINT wallet_tamper');
    await query('RELEASE SAVEPOINT wallet_tamper');
  }
  await query('COMMIT');

  // Two concurrent provider attempts must serialize on their shared intent.
  const concurrentIntent = id();
  await passes(`INSERT INTO payment_intents(id,user_id,organization_id,purpose,charging_session_id,amount,currency,status,idempotency_key)
    VALUES ($1,$2,$3,'CHARGING',$4,100,'INR','PENDING','concurrent-capture')`,
  [concurrentIntent, user, orgA, session]);
  const otherClient = new pg.Client({ connectionString: url.toString() });
  await otherClient.connect();
  try {
    const insertAttempt = (connection, paymentId) => connection.query(
      `INSERT INTO payments(id,payment_intent_id,user_id,provider,amount_captured,currency,status)
       VALUES ($1,$2,$3,'test',60,'INR','CAPTURED')`, [paymentId, concurrentIntent, user]);
    const outcomes = await Promise.allSettled([
      insertAttempt(client, id()), insertAttempt(otherClient, id()),
    ]);
    assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
    const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
    assert.equal(rejected?.reason?.code, 'P0001'); checks++;
    const total = await query('SELECT count(*)::int AS attempts, sum(amount_captured) AS captured FROM payments WHERE payment_intent_id=$1', [concurrentIntent]);
    assert.equal(total.rows[0].attempts, 1);
    assert.equal(Number(total.rows[0].captured), 60); checks++;
  } finally { await otherClient.end(); }

  // Invoice allocation is a separate invariant from the payment-intent cap.
  // Two distinct captured sources may each be valid alone but not together.
  const settlementSession = id(), settlementInvoice = id();
  await passes(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,status,start_source)
    VALUES ($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP')`,
  [settlementSession, orgA, user, station, device, evse, connector]);
  await passes(`INSERT INTO invoices(id,organization_id,user_id,charging_session_id,invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot)
    VALUES ($1,$2,$3,$4,'INV-CONCURRENT','INR',80,0,80,'ISSUED','{}')`,
  [settlementInvoice, orgA, user, settlementSession]);
  const sourcePayments = [];
  for (let index = 0; index < 2; index++) {
    const sourceIntent = id(), sourcePayment = id();
    await passes(`INSERT INTO payment_intents(id,user_id,organization_id,purpose,charging_session_id,amount,currency,status,idempotency_key)
      VALUES ($1,$2,$3,'CHARGING',$4,60,'INR','CAPTURED',$5)`,
    [sourceIntent, user, orgA, settlementSession, `settlement-source-${index}`]);
    await passes(`INSERT INTO payments(id,payment_intent_id,user_id,provider,amount_captured,currency,status)
      VALUES ($1,$2,$3,'test',60,'INR','CAPTURED')`, [sourcePayment, sourceIntent, user]);
    sourcePayments.push(sourcePayment);
  }
  const settlementClient = new pg.Client({ connectionString: url.toString() });
  await settlementClient.connect();
  try {
    const allocate = (connection, sourcePayment, key) => connection.query(
      `INSERT INTO invoice_settlements(id,invoice_id,user_id,payment_id,amount_applied,currency,applied_at,idempotency_key)
       VALUES ($1,$2,$3,$4,60,'INR',now(),$5)`,
      [id(), settlementInvoice, user, sourcePayment, key]);
    const outcomes = await Promise.allSettled([
      allocate(client, sourcePayments[0], 'concurrent-settle-1'),
      allocate(settlementClient, sourcePayments[1], 'concurrent-settle-2'),
    ]);
    assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
    assert.equal(outcomes.find((outcome) => outcome.status === 'rejected')?.reason?.code, 'P0001'); checks++;
    const allocated = await query('SELECT payment_id, amount_applied FROM invoice_settlements WHERE invoice_id=$1', [settlementInvoice]);
    assert.equal(allocated.rowCount, 1);
    assert.equal(Number(allocated.rows[0].amount_applied), 60); checks++;
    const usedPayment = allocated.rows[0].payment_id;
    const sourceIndexes = await query(`SELECT indexname,indexdef FROM pg_indexes
      WHERE schemaname='public' AND tablename='invoice_settlements'
      AND indexname IN ('invoice_settlements_payment_uq','invoice_settlements_wallet_uq')`);
    assert.equal(sourceIndexes.rowCount,2);
    assert.ok(sourceIndexes.rows.every((row) => /CREATE UNIQUE INDEX/.test(row.indexdef)));
    checks++;
    await query('BEGIN');
    await rejects(`INSERT INTO invoice_settlements(id,invoice_id,user_id,payment_id,amount_applied,currency,applied_at,idempotency_key)
      VALUES ($1,$2,$3,$4,1,'INR',now(),'duplicate-source')`,
    [id(), settlementInvoice, user, usedPayment], '23505');
    await query('COMMIT');
    const unchanged = await query('SELECT count(*)::int AS n, sum(amount_applied) AS total FROM invoice_settlements WHERE invoice_id=$1', [settlementInvoice]);
    assert.equal(unchanged.rows[0].n, 1);
    assert.equal(Number(unchanged.rows[0].total), 60); checks++;
  } finally { await settlementClient.end(); }

  // The application role is deliberately not the table owner or BYPASSRLS.
  await query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
  await query('GRANT SELECT ON ALL TABLES IN SCHEMA public TO ev_charger_app');
  await query('GRANT INSERT ON stations TO ev_charger_app');
  const appUrl = new URL(process.env.DATABASE_URL);
  appUrl.pathname = `/${process.env.DB_VERIFY_DATABASE}`;
  const appClient = new pg.Client({ connectionString: appUrl.toString() });
  await appClient.connect();
  try {
  await appClient.query('BEGIN');
  const empty = await appClient.query('SELECT count(*)::int AS n FROM stations');
  assert.equal(empty.rows[0].n, 1); checks++;
  const noOrg = await appClient.query('SELECT count(*)::int AS n FROM organizations');
  assert.equal(noOrg.rows[0].n, 0); checks++;
  await appClient.query(`SELECT set_config('app.organization_id',$1,true)`, [orgA]);
  const own = await appClient.query('SELECT count(*)::int AS n FROM stations');
  assert.equal(own.rows[0].n, 2); checks++;
  const ownOrg = await appClient.query('SELECT count(*)::int AS n FROM organizations');
  assert.equal(ownOrg.rows[0].n, 1); checks++;
  await appClient.query('SAVEPOINT cross_tenant_write');
  try {
    await appClient.query(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,country_code,latitude,longitude,timezone,status,opening_type)
      VALUES ($1,$2,'Illicit','illicit','Street','Mumbai','IN',19.3,72.9,'Asia/Kolkata','ACTIVE','24_HOURS')`, [id(), orgB]);
    throw new Error('Expected RLS write rejection');
  } catch (error) {
    if (error.message === 'Expected RLS write rejection') throw error;
    assert.equal(error.code, '42501'); checks++;
  } finally {
    await appClient.query('ROLLBACK TO SAVEPOINT cross_tenant_write');
    await appClient.query('RELEASE SAVEPOINT cross_tenant_write');
  }
  await appClient.query(`SELECT set_config('app.organization_id',$1,true)`, [orgB]);
  const other = await appClient.query('SELECT count(*)::int AS n FROM stations');
  assert.equal(other.rows[0].n, 2); checks++;
  const privateRows = await appClient.query('SELECT count(*)::int AS n FROM stations WHERE id=$1', [station]);
  assert.equal(privateRows.rows[0].n, 0); checks++;
  await appClient.query('COMMIT');
  await appClient.query('BEGIN');
  const cleared = await appClient.query('SELECT count(*)::int AS n FROM stations');
  assert.equal(cleared.rows[0].n, 1); checks++;
  await appClient.query('ROLLBACK');
  } finally { await appClient.end(); }
  console.log(`PASS: ${checks} database checks`);
} catch (error) {
  await query('ROLLBACK').catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  await client.end();
}
