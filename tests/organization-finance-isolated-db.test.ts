import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { closeFinanceDatabase, lockWaiter, money, openFinanceDatabase, owner,
  setClock } from './support/finance-database.js';
import { createAdmin, createOrganization, createStation, createUser, FinanceApplication, MemoryProvider,
  setRate, type Organization } from './support/finance-fixtures.js';
import { OcppAdmissionState } from '../src/modules/ocpp/ocpp-admission-state.js';
import { OrganizationFinanceManageService } from '../src/modules/organization-finance/organization-finance-manage.service.js';
import { OrganizationFinanceReadService } from '../src/modules/organization-finance/organization-finance-read.service.js';
import { postOrganizationRefund, postOrganizationSettlement } from '../src/modules/organization-finance/organization-ledger.js';
import { ReservationsService } from '../src/modules/reservations/reservations.service.js';

const page = { page: 1, limit: 100, sortOrder: 'asc' as const };
let app: FinanceApplication, other: FinanceApplication;
let manage: OrganizationFinanceManageService, reads: OrganizationFinanceReadService;
let admin: string, user: string;

before(async () => {
  await openFinanceDatabase();
  app = new FinanceApplication();
  other = new FinanceApplication(app.provider);
  manage = new OrganizationFinanceManageService(app.prisma);
  reads = new OrganizationFinanceReadService(app.prisma);
  admin = await createAdmin();
});
beforeEach(async () => { await setClock(); user = await createUser('Finance Customer'); });
after(async () => {
  const deadlocks = await money(`SELECT deadlocks FROM pg_stat_database
    WHERE datname = current_database()`, []);
  await Promise.all([app.close(), other.close()]);
  await closeFinanceDatabase();
  assert.deepEqual(deadlocks, ['0'], 'no scenario may cause a PostgreSQL deadlock');
});

const code = (expected: string) => (error: { code?: string }) => error.code === expected;
/** Every entry of an organization as [type, gross, tax, commission, payable], oldest first. */
async function entries(o: Organization): Promise<string[][]> {
  const result = await owner.query({ rowMode: 'array', values: [o.id], text: `SELECT entry_type,
    gross_amount::text, tax_amount::text, commission_amount::text, payable_amount::text
    FROM organization_financial_entries WHERE organization_id=$1 ORDER BY posted_at,id` });
  return result.rows as string[][];
}
const balance = async (o: Organization) => (await money(`SELECT COALESCE(SUM(payable_amount),0)::numeric(20,6)
  FROM organization_financial_entries WHERE organization_id=$1`, [o.id]))[0];
const invoiceStatus = async (id: string) =>
  (await money('SELECT status FROM invoices WHERE id=$1', [id]))[0];

/** Entries equal their sources, and the customer's wallet and ledger stay balanced. */
async function assertReconciled(o: Organization) {
  assert.deepEqual(await money(`SELECT
    (SELECT COUNT(*) FROM invoice_settlements s JOIN invoices i ON i.id=s.invoice_id
      LEFT JOIN organization_financial_entries e ON e.invoice_settlement_id=s.id
      WHERE i.organization_id=$1 AND i.billing_snapshot ? 'commission'
        AND (e.gross_amount IS DISTINCT FROM s.amount_applied OR e.currency IS DISTINCT FROM s.currency)),
    (SELECT COUNT(*) FROM wallet_transactions w JOIN invoices i ON i.reservation_id=w.reservation_id
      LEFT JOIN organization_financial_entries e ON e.wallet_transaction_id=w.id
      WHERE i.organization_id=$1 AND i.billing_snapshot ? 'commission' AND w.transaction_type='REFUND'
        AND e.gross_amount IS DISTINCT FROM -w.amount),
    (SELECT COUNT(*) FROM wallets w WHERE w.balance_cached <> (SELECT COALESCE(SUM(CASE t.direction
        WHEN 'CREDIT' THEN t.amount ELSE -t.amount END),0) FROM wallet_transactions t
      WHERE t.wallet_id=w.id AND t.status='POSTED')),
    (SELECT COUNT(*) FROM (SELECT transaction_group_id FROM financial_ledger_entries
      GROUP BY transaction_group_id HAVING SUM(debit_amount) <> SUM(credit_amount)) g)`, [o.id]),
  ['0', '0', '0', '0'], 'entries, wallets and the customer ledger must reconcile');
}
/** A partial collection. No customer API creates one, but the accounting must support it. */
async function settlePart(application: FinanceApplication, payer: string, invoiceId: string, amount: string) {
  return application.inPayment(async tx => {
    await tx.$queryRaw`SELECT id FROM invoices WHERE id=${invoiceId}::uuid FOR UPDATE`;
    const [invoice] = await tx.$queryRaw<Array<{ reservation_id: string | null;
      charging_session_id: string | null; currency: string; wallet: string }>>`
      SELECT i.reservation_id, i.charging_session_id, i.currency, w.id AS wallet FROM invoices i
      JOIN wallets w ON w.user_id=i.user_id AND w.currency=i.currency WHERE i.id=${invoiceId}::uuid`;
    const movement = await tx.walletTransaction.create({ data: { wallet_id: invoice!.wallet, user_id: payer,
      currency: invoice!.currency, transaction_type: invoice!.reservation_id ? 'RESERVATION' : 'CHARGING',
      direction: 'DEBIT', amount, reservation_id: invoice!.reservation_id,
      charging_session_id: invoice!.charging_session_id, idempotency_key: randomUUID(), status: 'POSTED' } });
    const settlement = await tx.invoiceSettlement.create({ data: { invoice_id: invoiceId, user_id: payer,
      wallet_transaction_id: movement.id, amount_applied: amount, currency: invoice!.currency,
      applied_at: new Date(), idempotency_key: randomUUID() } });
    await tx.invoice.update({ where: { id: invoiceId }, data: { status: 'PARTIALLY_PAID' } });
    await postOrganizationSettlement(tx, settlement.id);
  });
}
async function refundPart(invoiceId: string, reservation: string, amount: string, currency = 'INR') {
  return app.inPayment(async tx => {
    await tx.$queryRaw`SELECT id FROM invoices WHERE id=${invoiceId}::uuid FOR UPDATE`;
    const wallet = await tx.wallet.findUniqueOrThrow({ where: { user_id_currency: { user_id: user, currency } } });
    const movement = await tx.walletTransaction.create({ data: { wallet_id: wallet.id, user_id: user, currency,
      transaction_type: 'REFUND', direction: 'CREDIT', amount, reservation_id: reservation,
      idempotency_key: randomUUID(), status: 'POSTED' } });
    await postOrganizationRefund(tx, invoiceId, movement.id);
    return movement.id;
  });
}
/** Evidence that the charger was usable for the whole grace period, so a no-show fee may stand. */
async function proveAvailability(device: string) {
  await owner.query(`UPDATE stations SET updated_at=now()-interval '1 hour'
    WHERE id=(SELECT station_id FROM charging_devices WHERE id=$1)`, [device]);
  await owner.query(`UPDATE evses SET status='AVAILABLE',updated_at=now()-interval '1 hour'
    WHERE charging_device_id=$1`, [device]);
  await owner.query(`UPDATE charging_devices SET connection_status='CONNECTED',
    last_connected_at=now()-interval '1 hour',last_heartbeat_at=now() WHERE id=$1`, [device]);
  await owner.query(`INSERT INTO connector_status_history(id,organization_id,connector_id,status,source,
    recorded_at,created_at) SELECT gen_random_uuid(),organization_id,id,'AVAILABLE','OCPP',
    now()-interval '1 hour',now()-interval '1 hour' FROM connectors WHERE charging_device_id=$1`, [device]);
  await owner.query(`INSERT INTO charger_events(id,organization_id,charging_device_id,protocol_version,
    action,direction,payload,received_at,processing_status)
    SELECT gen_random_uuid(),organization_id,id,'1.6J','Heartbeat','IN','{}',
      now()-interval '6 minutes'+minute*interval '1 minute','PROCESSED'
    FROM charging_devices, generate_series(0,6) AS minute WHERE id=$1`, [device]);
}
const finalize = (o: Organization, statementMonth: string, currency = o.currency) =>
  manage.finalizeStatement(admin, { organizationId: o.id, currency, statementMonth });
let reference = 0;
const payout = (o: Organization, amount: string, bankEventAt: string, extra: Record<string, string> = {}) =>
  ({ organizationId: o.id, currency: o.currency, amount, bankEventAt,
    bankReference: `UTR${String(++reference).padStart(9, '0')}`, idempotencyKey: randomUUID(), ...extra });
/** Pays one charging invoice at the given moment of the posting clock. */
async function collect(o: Organization, instant: string, price: string) {
  await setClock(instant);
  const invoice = await app.chargingInvoice(o, user, { price });
  await app.topUp(user, price);
  await app.payByWallet(user, invoice);
  return invoice;
}

// A. Commission and settlement

for (const [rate, commission, payable] of [['0', '0.000000', '118.000000'],
  ['10', '10.000000', '108.000000'], ['12.3456', '12.345600', '105.654400'],
  ['100', '100.000000', '18.000000']] as const)
  test(`commission ${rate}% applies to the amount before tax`, async () => {
    const o = await createOrganization({ rate });
    const invoice = await app.chargingInvoice(o, user, { price: '100', taxRate: '0.1800' });
    assert.deepEqual(await entries(o), [], 'an unpaid invoice creates no earnings');
    await app.topUp(user, '200');
    assert.deepEqual(await entries(o), [], 'a wallet top-up creates no earnings');
    await app.payByWallet(user, invoice);
    assert.deepEqual(await entries(o), [['SETTLEMENT', '118.000000', '18.000000', commission, payable]]);
    assert.deepEqual(await money(`SELECT station_id, commission_rate_percent, currency
      FROM organization_financial_entries WHERE organization_id=$1`, [o.id]),
    [o.station, Number(rate).toFixed(4), 'INR']);
    await assertReconciled(o);
  });

test('direct provider settlement, failed payment and tax-inclusive price', async () => {
  const o = await createOrganization({ rate: '10' });
  const invoice = await app.chargingInvoice(o, user, { price: '118', taxRate: '0.1800', taxInclusive: true });
  const order = await app.order(user, invoice);
  await app.payments.applyPayment(app.provider.failed(order));
  assert.deepEqual(await entries(o), [], 'a failed payment creates no earnings');
  const captured = app.provider.capture(order);
  await app.payments.applyPayment(captured);
  await app.payments.applyPayment(captured);
  assert.deepEqual(await entries(o), [['SETTLEMENT', '118.000000', '18.000000', '10.000000', '108.000000']]);
  assert.equal(await invoiceStatus(invoice), 'PAID');
  await assertReconciled(o);
});

test('partial payments from several sources keep the issued rate and settle every residual', async () => {
  const o = await createOrganization({ rate: '7.3333' });
  const invoice = await app.chargingInvoice(o, user, { price: '84.75', taxRate: '0.1800' });
  await app.topUp(user, '100');
  await setRate(o.id, '50');
  await settlePart(app, user, invoice, '33.333333');
  await setRate(o.id, '0');
  await settlePart(app, user, invoice, '11.671667');
  await app.payByProvider(user, invoice);
  // 100.005 with 15.255 tax: 7.3333% of 84.75 is 6.21497175.
  const rows = await entries(o);
  assert.deepEqual(rows.map(row => row[1]), ['33.333333', '11.671667', '55.000000']);
  assert.deepEqual(await money(`SELECT SUM(gross_amount), SUM(tax_amount), SUM(commission_amount),
    SUM(payable_amount), COUNT(DISTINCT commission_rate_percent)
    FROM organization_financial_entries WHERE organization_id=$1`, [o.id]),
  ['100.005000', '15.255000', '6.214972', '93.790028', '1']);
  assert.equal(await invoiceStatus(invoice), 'PAID');
  await assertReconciled(o);
});

test('an unconfigured organization keeps charging and is reported as unreconciled', async () => {
  const o = await createOrganization();
  const invoice = await app.chargingInvoice(o, user, { price: '40' });
  await app.topUp(user, '40');
  await app.payByWallet(user, invoice);
  assert.equal(await invoiceStatus(invoice), 'PAID');
  assert.deepEqual(await entries(o), []);
  await setRate(o.id, '10');
  const report = await reads.unreconciled(admin, { page: 1, limit: 20, organizationId: o.id });
  const beyond = await reads.unreconciled(admin, { page: 9, limit: 20, organizationId: o.id });
  assert.deepEqual([beyond.meta.total, beyond.data.length], [report.meta.total, 0]);
  assert.equal(report.meta.total, 1);
  assert.deepEqual({ ...report.data[0], issuedAt: null }, { organizationId: o.id, invoiceId: invoice,
    invoiceNumber: report.data[0]!.invoiceNumber, currency: 'INR', collectedAmount: '40.000000',
    refundedAmount: '0.000000', reason: 'NO_COMMISSION_TERMS', issuedAt: null });
  assert.deepEqual(await entries(o), [], 'a later rate never recognizes older collections');
});

test('commission settings refuse invalid rates and keep an audit trail', async () => {
  const o = await createOrganization();
  assert.deepEqual(await manage.commission(admin, o.id),
    { organizationId: o.id, configured: false, commissionRatePercent: null });
  for (const rate of ['-1', '100.0001', '101'])
    await assert.rejects(manage.updateCommission(admin, o.id, rate));
  assert.deepEqual(await manage.updateCommission(admin, o.id, '0'),
    { organizationId: o.id, configured: true, commissionRatePercent: '0.0000' });
  await manage.updateCommission(admin, o.id, '12.5');
  const audit = await owner.query(`SELECT actor_user_id, before_data, after_data FROM audit_logs
    WHERE organization_id=$1 AND action='ADMIN_ORG_COMMISSION_UPDATED' ORDER BY created_at`, [o.id]);
  assert.deepEqual(audit.rows, [
    { actor_user_id: admin, before_data: { configured: false, commissionRatePercent: null },
      after_data: { configured: true, commissionRatePercent: '0.0000' } },
    { actor_user_id: admin, before_data: { configured: true, commissionRatePercent: '0.0000' },
      after_data: { configured: true, commissionRatePercent: '12.5000' } }]);
  await assert.rejects(manage.updateCommission(user, o.id, '1'), code('PLATFORM_ADMIN_REQUIRED'));
  await assert.rejects(manage.updateCommission(admin, randomUUID(), '1'), code('ORGANIZATION_NOT_FOUND'));
});

// B. Refunds

const staffCancel = (id: string, application = app) =>
  new ReservationsService(application.prisma, new OcppAdmissionState())
    .cancelForStaff(admin, id, 'Station maintenance');

test('full refund returns every amount to zero at the issued rate', async () => {
  const o = await createOrganization({ rate: '12.5' });
  const booking = await app.reservation(o, user, { price: '100', taxRate: '0.1800' });
  await app.topUp(user, '118');
  await app.payByWallet(user, booking.invoice);
  await setRate(o.id, '80');
  await staffCancel(booking.id);
  await staffCancel(booking.id);
  assert.deepEqual(await entries(o), [
    ['SETTLEMENT', '118.000000', '18.000000', '12.500000', '105.500000'],
    ['REFUND', '-118.000000', '-18.000000', '-12.500000', '-105.500000']]);
  assert.deepEqual(await money('SELECT balance_cached FROM wallets WHERE user_id=$1', [user]), ['118.000000']);
  await assertReconciled(o);
});

test('a late cancellation keeps the fee and refunds the rest', async () => {
  const o = await createOrganization({ rate: '10' });
  const booking = await app.reservation(o, user, { price: '100', taxRate: '0.1800' },
    { cancellationCutoffMinutes: 100_000, lateCancellationFee: '59' });
  await app.topUp(user, '118');
  await app.payByWallet(user, booking.invoice);
  await app.cancelReservation(o, booking);
  assert.deepEqual(await entries(o), [
    ['SETTLEMENT', '118.000000', '18.000000', '10.000000', '108.000000'],
    ['REFUND', '-59.000000', '-9.000000', '-5.000000', '-54.000000']]);
  await assertReconciled(o);
});

test('an unpaid credit note reverses no earnings; a part-paid one refunds only collected money', async () => {
  const o = await createOrganization({ rate: '10' });
  const unpaid = await app.reservation(o, user, { price: '100' });
  await staffCancel(unpaid.id);
  assert.equal(await invoiceStatus(unpaid.invoice), 'CREDITED');
  assert.deepEqual(await entries(o), []);
  // 40 of 100 collected: 60 is credited on the invoice and 40 returns to the wallet.
  const partial = await app.reservation(o, user, { price: '100' });
  await app.topUp(user, '40');
  await settlePart(app, user, partial.invoice, '40');
  await staffCancel(partial.id);
  assert.deepEqual(await money('SELECT SUM(amount) FROM credit_notes WHERE invoice_id=$1',
    [partial.invoice]), ['60.000000']);
  assert.deepEqual(await entries(o), [
    ['SETTLEMENT', '40.000000', '0.000000', '4.000000', '36.000000'],
    ['REFUND', '-40.000000', '0.000000', '-4.000000', '-36.000000']]);
  await assertReconciled(o);
});

for (const [behavior, available, refunded] of [['RETAIN_FEE', true, []], ['CREDIT', true, ['-100.000000']],
  ['EXPIRE', true, ['-70.000000']], ['RETAIN_FEE', false, ['-100.000000']]] as const)
  test(`no-show with ${behavior} and ${available ? 'an available' : 'an unavailable'} charger`, async () => {
    const o = await createOrganization({ rate: '10' });
    const booking = await app.reservation(o, user, { price: '100' },
      { gracePeriodMinutes: 1, noShowBehavior: behavior, noShowFee: '30' });
    await app.topUp(user, '100');
    await app.payByWallet(user, booking.invoice);
    await owner.query(`UPDATE reservations SET starts_at=now()-interval '5 minutes',
      ends_at=now()+interval '20 minutes' WHERE id=$1`, [booking.id]);
    if (available) await proveAvailability(booking.device);
    await new ReservationsService(app.prisma, new OcppAdmissionState()).reconcile();
    const event = await owner.query(`SELECT event_data->>'reason' AS reason FROM reservation_events
      WHERE reservation_id=$1 AND event_type='NO_SHOW'`, [booking.id]);
    assert.equal(event.rows[0]?.reason === 'NO_CHARGING_DURING_GRACE', available);
    assert.deepEqual((await entries(o)).slice(1).map(row => row[1]), refunded);
    await assertReconciled(o);
  });

test('several refunds follow the cumulative calculation and never exceed the collection', async () => {
  const o = await createOrganization({ rate: '7.3333' });
  const booking = await app.reservation(o, user, { price: '100', taxRate: '0.1800' });
  await app.topUp(user, '118');
  await app.payByWallet(user, booking.invoice);
  const first = await refundPart(booking.invoice, booking.id, '33.333333');
  await assert.rejects(app.inPayment(tx => postOrganizationRefund(tx, booking.invoice, first)),
    'one wallet refund has one organization effect');
  await refundPart(booking.invoice, booking.id, '0.000001');
  await assert.rejects(refundPart(booking.invoice, booking.id, '84.666667'));
  await refundPart(booking.invoice, booking.id, '84.666666');
  assert.deepEqual(await money(`SELECT SUM(gross_amount), SUM(tax_amount), SUM(commission_amount),
    SUM(payable_amount), COUNT(*) FROM organization_financial_entries WHERE organization_id=$1`, [o.id]),
  ['0.000000', '0.000000', '0.000000', '0.000000', '4']);
  await assertReconciled(o);
});

// C. Monthly statements

for (const [name, timezone, month, start, end] of [
  ['India', 'Asia/Kolkata', '2026-01', '2025-12-31T18:30:00.000Z', '2026-01-31T18:30:00.000Z'],
  ['December to January', 'Asia/Karachi', '2025-12', '2025-11-30T19:00:00.000Z', '2025-12-31T19:00:00.000Z'],
  ['leap February', 'Asia/Kolkata', '2024-02', '2024-01-31T18:30:00.000Z', '2024-02-29T18:30:00.000Z'],
  ['daylight saving starts', 'America/New_York', '2026-03', '2026-03-01T05:00:00.000Z', '2026-04-01T04:00:00.000Z'],
  ['daylight saving ends', 'Europe/London', '2025-10', '2025-09-30T23:00:00.000Z', '2025-11-01T00:00:00.000Z'],
] as const)
  test(`month boundaries: ${name}`, async () => {
    const o = await createOrganization({ rate: '10', timezone });
    const at = (instant: string, offset: number) => new Date(Date.parse(instant) + offset).toISOString();
    await collect(o, start, '10');
    await collect(o, at(end, -3_000), '20');
    await collect(o, end, '40');
    await setClock(at(end, 60_000));
    const statement = await finalize(o, month);
    assert.deepEqual([statement.periodStart.toISOString(), statement.periodEnd.toISOString(),
      statement.timezone], [start, end, timezone]);
    assert.deepEqual([statement.grossCollected, statement.netCommission, statement.closingBalance],
      ['30.000000', '3.000000', '27.000000']);
    const preview = await reads.preview(admin, { organizationId: o.id });
    assert.deepEqual([preview!.openingBalance, preview!.grossCollected, preview!.closingBalance],
      ['27.000000', '40.000000', '63.000000']);
    assert.equal(preview!.periodStart.toISOString(), end);
  });

test('statement chain: empty month, late refund, negative carry and unchanged history', async () => {
  const o = await createOrganization({ rate: '10' });
  await setClock('2026-01-20T10:00:00+05:30');
  await app.topUp(user, '300');
  const booking = await app.reservation(o, user, { price: '100' });
  const unpaid = await app.chargingInvoice(o, user, { price: '50' });
  await app.payByWallet(user, booking.invoice);
  await assert.rejects(finalize(o, '2026-01'), code('STATEMENT_PERIOD_OPEN'));
  await setClock('2026-02-01T00:00:01+05:30');
  await assert.rejects(finalize(o, '2025-12'), code('STATEMENT_OUT_OF_ORDER'));
  const january = await finalize(o, '2026-01');
  assert.deepEqual([january.openingBalance, january.closingBalance, january.eligiblePayoutAmount],
    ['0.000000', '90.000000', '90.000000']);
  assert.equal((await finalize(o, '2026-01')).id, january.id, 'a repeat returns the same statement');
  assert.deepEqual(await money(`SELECT COUNT(*) FROM audit_logs WHERE organization_id=$1
    AND action='ADMIN_ORG_STATEMENT_FINALIZED'`, [o.id]), ['1']);
  await setClock('2026-03-05T10:00:00+05:30');
  await assert.rejects(finalize(o, '2026-03'), code('STATEMENT_PERIOD_OPEN'));
  const february = await finalize(o, '2026-02');
  assert.deepEqual([february.openingBalance, february.grossCollected, february.closingBalance],
    ['90.000000', '0.000000', '90.000000']);
  // The January payout happens, then the customer is refunded and an old invoice is paid.
  await manage.recordPayout(admin, february.id, payout(o, '90.00', '2026-03-04T10:00:00+05:30'));
  await staffCancel(booking.id);
  await setClock('2026-04-02T10:00:00+05:30');
  const march = await finalize(o, '2026-03');
  assert.deepEqual([march.openingBalance, march.grossRefunded, march.commissionReversed,
    march.payoutsTotal, march.closingBalance, march.eligiblePayoutAmount],
  ['90.000000', '100.000000', '10.000000', '90.000000', '-90.000000', '0.000000']);
  await assert.rejects(manage.recordPayout(admin, march.id,
    payout(o, '1.00', '2026-04-02T09:00:00+05:30')), code('PAYOUT_EXCEEDS_ELIGIBLE_BALANCE'));
  await app.payByWallet(user, unpaid);
  await setClock('2026-05-02T10:00:00+05:30');
  const april = await finalize(o, '2026-04');
  assert.deepEqual([april.openingBalance, april.grossCollected, april.closingBalance],
    ['-90.000000', '50.000000', '-45.000000']);
  const history = await reads.statement(admin, january.id);
  assert.deepEqual({ ...history, outstandingPayable: '', eligiblePayoutAmount: '' },
    { ...january, outstandingPayable: '', eligiblePayoutAmount: '' }, 'a closed month never changes');
  await assertReconciled(o);
});

test('organizations and currencies never share a balance', async () => {
  const first = await createOrganization({ rate: '10' }), second = await createOrganization({ rate: '20' });
  const rupees = new FinanceApplication(new MemoryProvider('PKR'));
  try {
    await collect(first, '2026-01-10T00:00:00Z', '100');
    await collect(second, '2026-01-10T00:00:00Z', '100');
    const invoice = await rupees.chargingInvoice({ ...first, currency: 'PKR' }, user, { price: '100' });
    await rupees.topUp(user, '100');
    await rupees.payByWallet(user, invoice);
    await setClock('2026-02-02T00:00:00Z');
    const [inr, pkr, secondInr] = [await finalize(first, '2026-01'),
      await finalize(first, '2026-01', 'PKR'), await finalize(second, '2026-01')];
    assert.deepEqual([inr.closingBalance, pkr.closingBalance, secondInr.closingBalance],
      ['90.000000', '90.000000', '80.000000']);
    const overview = await reads.organizations(admin, { page: 1, limit: 100 });
    const accounts = overview.data.find(row => row.organizationId === first.id)!.accounts;
    assert.deepEqual(accounts.map(account => [account.currency, account.closingBalance]),
      [['INR', '90.000000'], ['PKR', '90.000000']]);
    assert.equal((await reads.preview(admin, { organizationId: second.id, currency: 'PKR' }))!
      .nextStatementMonth, null);
    await assertReconciled(first);
  } finally { await rupees.close(); }
});

test('the worker closes every completed month once, on any instance', async () => {
  const o = await createOrganization({ rate: '10' }), broken = await createOrganization({ rate: '10' });
  await collect(o, '2026-01-10T00:00:00Z', '100');
  await collect(broken, '2026-01-10T00:00:00Z', '100');
  await owner.query(`UPDATE organizations SET default_timezone='+05:30' WHERE id=$1`, [broken.id]);
  await setClock('2026-04-15T00:00:00Z');
  const second = new OrganizationFinanceManageService(other.prisma);
  await Promise.all([manage.finalizeCompletedMonths(), second.finalizeCompletedMonths()]);
  assert.equal(await manage.finalizeCompletedMonths(), 0);
  const months = await owner.query(`SELECT to_char(statement_month,'YYYY-MM') AS month, closing_balance::text,
    finalized_by_user_id FROM organization_statements WHERE organization_id=$1 ORDER BY 1`, [o.id]);
  assert.deepEqual(months.rows, ['2026-01', '2026-02', '2026-03'].map(month =>
    ({ month, closing_balance: '90.000000', finalized_by_user_id: null })));
  assert.deepEqual(await money(`SELECT COUNT(*), COUNT(actor_user_id) FROM audit_logs
    WHERE organization_id=$1 AND action='SYSTEM_ORG_STATEMENT_FINALIZED'`, [o.id]), ['3', '0']);
  assert.deepEqual(await money('SELECT COUNT(*) FROM organization_statements WHERE organization_id=$1',
    [broken.id]), ['0'], 'one organization with an unusable timezone does not stop the others');
});

// D. Manual payouts

test('payout and reversal rules', async () => {
  const o = await createOrganization({ rate: '10' }), stranger = await createOrganization({ rate: '10' });
  await collect(o, '2026-01-10T00:00:00Z', '1000');
  await setClock('2026-02-05T00:00:00Z');
  const january = await finalize(o, '2026-01'), at = '2026-02-04T10:00:00Z';
  await assert.rejects(manage.recordPayout(admin, randomUUID(), payout(o, '900', at)), code('STATEMENT_NOT_FOUND'));
  await assert.rejects(manage.recordPayout(admin, january.id, payout(stranger, '900', at)), code('PAYOUT_STATEMENT_MISMATCH'));
  await assert.rejects(manage.recordPayout(admin, january.id, payout(o, '900', at, { currency: 'PKR' })),
    code('PAYOUT_STATEMENT_MISMATCH'));
  await assert.rejects(manage.recordPayout(admin, january.id, payout(o, '900.01', at)),
    code('PAYOUT_EXCEEDS_ELIGIBLE_BALANCE'));
  await assert.rejects(manage.recordPayout(admin, january.id, payout(o, '899.999', at)), code('PAYOUT_AMOUNT_INVALID'));
  await assert.rejects(manage.recordPayout(admin, january.id, payout(o, '900', '2026-01-20T00:00:00Z')),
    code('BANK_EVENT_TIME_INVALID'));
  await assert.rejects(manage.recordPayout(admin, january.id, payout(o, '900', '2026-02-06T00:00:00Z')),
    code('BANK_EVENT_TIME_INVALID'));
  const request = payout(o, '900.00', at);
  const recorded = await manage.recordPayout(admin, january.id, request);
  assert.deepEqual([recorded.type, recorded.payableAmount, recorded.bankReference, recorded.recordedByUserId,
    recorded.bankEventAt?.toISOString()], ['PAYOUT', '-900.000000', request.bankReference, admin,
    '2026-02-04T10:00:00.000Z']);
  assert.equal((await manage.recordPayout(admin, january.id, request)).id, recorded.id);
  await assert.rejects(manage.recordPayout(admin, january.id, { ...request, amount: '1.00' }), code('IDEMPOTENCY_CONFLICT'));
  await assert.rejects(manage.recordPayout(admin, january.id, payout(o, '1', at)), code('STATEMENT_ALREADY_PAID'));
  const paid = await reads.statement(admin, january.id);
  assert.deepEqual([paid.paidAmount, paid.outstandingPayable, paid.eligiblePayoutAmount],
    ['900.000000', '0.000000', '0.000000']);
  const audit = await owner.query(`SELECT actor_user_id, after_data->>'bankReference' AS reference,
    after_data->>'payableAmount' AS amount FROM audit_logs WHERE organization_id=$1
    AND action='ADMIN_ORG_PAYOUT_RECORDED'`, [o.id]);
  assert.deepEqual(audit.rows, [{ actor_user_id: admin, reference: request.bankReference, amount: '-900.000000' }]);

  const returned = { reversalType: 'RETURNED' as const, bankReference: 'RETURN0001', reason: 'Account closed',
    bankEventAt: '2026-02-04T12:00:00Z', idempotencyKey: randomUUID() };
  await assert.rejects(manage.reversePayout(admin, january.id, returned), code('PAYOUT_NOT_FOUND'));
  await assert.rejects(manage.reversePayout(admin, recorded.id, { ...returned, bankEventAt: undefined }),
    code('BANK_EVENT_TIME_INVALID'));
  await assert.rejects(manage.reversePayout(admin, recorded.id, { ...returned, reversalType: 'RECORDED_IN_ERROR' }),
    code('BANK_EVENT_TIME_INVALID'));
  await assert.rejects(manage.reversePayout(admin, recorded.id, { ...returned, bankReference: request.bankReference }),
    code('BANK_REFERENCE_ALREADY_RECORDED'));
  await assert.rejects(manage.reversePayout(admin, recorded.id, { ...returned, bankEventAt: '2026-02-04T09:00:00Z' }),
    code('BANK_EVENT_TIME_INVALID'));
  const reversal = await manage.reversePayout(admin, recorded.id, returned);
  assert.deepEqual([reversal.payableAmount, reversal.reversesEntryId], ['900.000000', recorded.id]);
  assert.equal((await manage.reversePayout(admin, recorded.id, returned)).id, reversal.id);
  await assert.rejects(manage.reversePayout(admin, recorded.id, { ...returned, bankReference: 'RETURN0002',
    idempotencyKey: randomUUID() }), code('PAYOUT_ALREADY_REVERSED'));
  await assert.rejects(manage.recordPayout(admin, january.id, payout(o, '900', at,
    { bankReference: request.bankReference.toLowerCase() })), code('BANK_REFERENCE_ALREADY_RECORDED'));
  await manage.recordPayout(admin, january.id, payout(o, '900', at));
  assert.equal(await balance(o), '0.000000');
});

test('older unpaid statements and later refunds never allow a double payment', async () => {
  const o = await createOrganization({ rate: '10' });
  await setClock('2026-01-10T00:00:00Z');
  await app.topUp(user, '200.005');
  const booking = await app.reservation(o, user, { price: '100' });
  await app.payByWallet(user, booking.invoice);
  await collect(o, '2026-02-10T00:00:00Z', '100');
  await setClock('2026-03-05T00:00:00Z');
  const january = await finalize(o, '2026-01'), february = await finalize(o, '2026-02');
  assert.deepEqual([january.eligiblePayoutAmount, february.eligiblePayoutAmount], ['90.000000', '180.000000']);
  await manage.recordPayout(admin, february.id, payout(o, '180', '2026-03-03T00:00:00Z'));
  await assert.rejects(manage.recordPayout(admin, january.id, payout(o, '90', '2026-03-03T00:00:00Z')),
    code('PAYOUT_EXCEEDS_ELIGIBLE_BALANCE'));
  assert.equal((await reads.statement(admin, january.id)).eligiblePayoutAmount, '0.000000');

  // A transfer that the bank completed before a refund is recorded in full, with its reason.
  const late = await createOrganization({ rate: '10' });
  await setClock('2026-01-10T00:00:00Z');
  await app.topUp(user, '100');
  const refunded = await app.reservation(late, user, { price: '100' });
  await app.payByWallet(user, refunded.invoice);
  await setClock('2026-02-05T00:00:00Z');
  const statement = await finalize(late, '2026-01');
  await staffCancel(refunded.id);
  assert.equal((await reads.statement(admin, statement.id)).eligiblePayoutAmount, '0.000000');
  const transfer = payout(late, '90', '2026-02-04T00:00:00Z');
  await assert.rejects(manage.recordPayout(admin, statement.id, transfer), code('PAYOUT_EXCEEDS_ELIGIBLE_BALANCE'));
  await manage.recordPayout(admin, statement.id, { ...transfer, reason: 'Transferred before the refund' });
  assert.equal(await balance(late), '-90.000000');
});

test('the payable is paid in whole minor units and the remainder carries forward', async () => {
  const o = await createOrganization({ rate: '33.3333' });
  await collect(o, '2026-01-10T00:00:00Z', '10');
  await setClock('2026-02-05T00:00:00Z');
  const statement = await finalize(o, '2026-01');
  assert.deepEqual([statement.closingBalance, statement.eligiblePayoutAmount], ['6.666670', '6.660000']);
  await manage.recordPayout(admin, statement.id, payout(o, '6.66', '2026-02-04T00:00:00Z'));
  await setClock('2026-03-05T00:00:00Z');
  const next = await finalize(o, '2026-02');
  assert.deepEqual([next.closingBalance, next.eligiblePayoutAmount], ['0.006670', '0.000000']);
});

// F. Concurrency and recovery

test('duplicate webhooks on two instances create one entry', async () => {
  const o = await createOrganization({ rate: '10' });
  const invoice = await app.chargingInvoice(o, user, { price: '100' });
  const payment = app.provider.capture(await app.order(user, invoice));
  const body = Buffer.from(JSON.stringify({ paymentId: payment.id }));
  await Promise.all([app, other, app].map((instance, index) =>
    instance.payments.webhook(body, 'valid', `${payment.id}-${index % 2}`)));
  const held = app.holdNext('withPaymentTransaction', async tx =>
    await tx.organizationFinancialEntry.count({ where: { invoice_id: invoice } }) > 0);
  const first = app.payments.processPendingEvents();
  await held.reached;
  const second = other.payments.applyPayment(payment);
  await lockWaiter();
  held.release();
  await Promise.all([first, second]);
  await other.payments.processPendingEvents();
  assert.deepEqual((await entries(o)).map(row => row[0]), ['SETTLEMENT']);
  assert.deepEqual(await money(`SELECT COUNT(*) FROM payment_webhook_events
    WHERE payload->>'paymentId'=$1 AND processing_status='PROCESSED'`, [payment.id]), ['2']);
  await assertReconciled(o);
});

test('two wallet requests, or a wallet and a provider payment, settle an invoice once', async () => {
  const o = await createOrganization({ rate: '10' });
  await app.topUp(user, '500');
  const twice = await app.chargingInvoice(o, user, { price: '100' });
  let held = app.holdNext('withPaymentTransaction');
  const winner = app.payByWallet(user, twice);
  await held.reached;
  const loser = assert.rejects(other.payByWallet(user, twice), code('INVOICE_NOT_PAYABLE'));
  await lockWaiter();
  held.release();
  await Promise.all([winner, loser]);

  const mixed = await app.chargingInvoice(o, user, { price: '100' });
  const order = await app.order(user, mixed);
  held = app.holdNext('withPaymentTransaction');
  // The wallet request saw no capture yet and is about to retire the provider order.
  const wallet = app.payByWallet(user, mixed);
  await held.reached;
  const provider = other.payments.applyPayment(app.provider.capture(order));
  await lockWaiter();
  held.release();
  assert.deepEqual([(await wallet).status, (await provider).status], ['PAID', 'RECONCILIATION_REQUIRED']);
  assert.deepEqual((await entries(o)).map(row => row[1]), ['100.000000', '100.000000']);
  await assertReconciled(o);
});

test('settlement and refund of one booking serialize in either order', async () => {
  const o = await createOrganization({ rate: '10' });
  await app.topUp(user, '200');
  const paidFirst = await app.reservation(o, user, { price: '100' });
  let held = app.holdNext('withPaymentTransaction');
  const paying = app.payByWallet(user, paidFirst.invoice);
  await held.reached;
  const refunding = staffCancel(paidFirst.id, other);
  await lockWaiter();
  held.release();
  await Promise.all([paying, refunding]);
  assert.deepEqual((await entries(o)).map(row => row[1]), ['100.000000', '-100.000000']);

  const cancelledFirst = await app.reservation(o, user, { price: '100' });
  held = app.holdNext('withVerifiedPlatformTransaction');
  const cancelling = staffCancel(cancelledFirst.id);
  await held.reached;
  const late = assert.rejects(other.payByWallet(user, cancelledFirst.invoice), code('INVOICE_NOT_PAYABLE'));
  await lockWaiter();
  held.release();
  await Promise.all([cancelling, late]);
  assert.equal((await entries(o)).length, 2);
  assert.deepEqual(await money('SELECT balance_cached FROM wallets WHERE user_id=$1', [user]), ['200.000000']);
  await assertReconciled(o);
});

test('finalization waits for a posting in progress, and a posting waits for finalization', async () => {
  const o = await createOrganization({ rate: '10' });
  await setClock('2026-01-31T12:00:00Z');
  await app.topUp(user, '300');
  const [january, february] = [await app.chargingInvoice(o, user, { price: '100' }),
    await app.chargingInvoice(o, user, { price: '100' })];
  let held = app.holdNext('withPaymentTransaction');
  const paying = app.payByWallet(user, january);
  await held.reached;
  await setClock('2026-02-01T00:00:00Z');
  const closing = finalize(o, '2026-01');
  await lockWaiter();
  held.release();
  await paying;
  assert.equal((await closing).closingBalance, '90.000000', 'the January posting is not lost');

  await setClock('2026-03-01T00:00:00Z');
  held = app.holdNext('withVerifiedPlatformTransaction');
  const february2 = finalize(o, '2026-02');
  await held.reached;
  const posting = other.payByWallet(user, february);
  await lockWaiter();
  held.release();
  assert.equal((await february2).closingBalance, '90.000000');
  await posting;
  await setClock('2026-04-01T00:00:00Z');
  assert.equal((await finalize(o, '2026-03')).grossCollected, '100.000000', 'it belongs to the next month');
  await assertReconciled(o);
});

test('independent payments of one organization do not wait for each other', async () => {
  const o = await createOrganization({ rate: '10' }), second = await createUser('Second Customer');
  const [one, two] = [await app.chargingInvoice(o, user, { price: '100' }),
    await app.chargingInvoice(o, second, { price: '100' })];
  await app.topUp(user, '100');
  await app.topUp(second, '100');
  const held = app.holdNext('withPaymentTransaction');
  const waiting = app.payByWallet(user, one);
  await held.reached;
  assert.equal((await other.payByWallet(second, two)).status, 'PAID');
  held.release();
  await waiting;
  await assertReconciled(o);
});

test('concurrent finalization and payout requests take effect once', async () => {
  const o = await createOrganization({ rate: '10' });
  await collect(o, '2026-01-10T00:00:00Z', '100');
  await setClock('2026-02-05T00:00:00Z');
  const second = new OrganizationFinanceManageService(other.prisma);
  let held = app.holdNext('withVerifiedPlatformTransaction');
  const first = finalize(o, '2026-01');
  await held.reached;
  const repeated = second.finalizeStatement(admin, { organizationId: o.id, currency: 'INR', statementMonth: '2026-01' });
  await lockWaiter();
  held.release();
  const statement = await first;
  assert.equal((await repeated).id, statement.id);

  const request = payout(o, '90', '2026-02-04T00:00:00Z');
  held = app.holdNext('withVerifiedPlatformTransaction');
  const paying = manage.recordPayout(admin, statement.id, request);
  await held.reached;
  const same = second.recordPayout(admin, statement.id, request);
  await lockWaiter();
  const different = assert.rejects(second.recordPayout(admin, statement.id,
    payout(o, '90', '2026-02-04T00:00:00Z')), code('STATEMENT_ALREADY_PAID'));
  held.release();
  assert.equal((await same).id, (await paying).id);
  await different;
  assert.deepEqual(await money(`SELECT COUNT(*) FILTER (WHERE action='ADMIN_ORG_STATEMENT_FINALIZED'),
    COUNT(*) FILTER (WHERE action='ADMIN_ORG_PAYOUT_RECORDED') FROM audit_logs WHERE organization_id=$1`,
  [o.id]), ['1', '1']);
  assert.equal(await balance(o), '0.000000');
});

test('a rollback or a lost connection leaves nothing behind and a retry succeeds', async () => {
  const o = await createOrganization({ rate: '10' });
  const invoice = await app.chargingInvoice(o, user, { price: '100' });
  await app.topUp(user, '100');
  const untouched = async () => {
    assert.deepEqual(await entries(o), []);
    assert.equal(await invoiceStatus(invoice), 'ISSUED');
    assert.deepEqual(await money('SELECT balance_cached FROM wallets WHERE user_id=$1', [user]), ['100.000000']);
  };
  const key = randomUUID();
  let held = app.holdNext('withPaymentTransaction');
  const failing = assert.rejects(app.payments.settleInvoice(user, invoice, key), /after the accounting write/);
  await held.reached;
  held.fail(new Error('after the accounting write'));
  await failing;
  await untouched();

  held = app.holdNext('withPaymentTransaction');
  const interrupted = assert.rejects(app.payments.settleInvoice(user, invoice, key));
  await held.reached;
  const lost = await owner.query(`SELECT pid, pg_terminate_backend(pid) FROM pg_stat_activity
    WHERE datname=current_database() AND usename='ev_charger_app' AND state='idle in transaction'`);
  assert.equal(lost.rowCount, 1);
  while ((await owner.query('SELECT 1 FROM pg_stat_activity WHERE pid=$1', [lost.rows[0].pid])).rowCount);
  held.release();
  await interrupted;
  await untouched();

  const settled = await app.payments.settleInvoice(user, invoice, key);
  assert.equal((await app.payments.settleInvoice(user, invoice, key)).settlementId, settled.settlementId);
  assert.deepEqual(await entries(o), [['SETTLEMENT', '100.000000', '0.000000', '10.000000', '90.000000']]);
  await assertReconciled(o);
});

// Reports

test('station report and entry list add up to the same amounts', async () => {
  const o = await createOrganization({ rate: '10' });
  const annex = { ...o, ...await createStation(o.id, 'Annex') };
  await app.topUp(user, '1000');
  for (const [station, price] of [[o, '100'], [annex, '50'], [annex, '25']] as const)
    await app.payByWallet(user, await app.chargingInvoice(station, user, { price }));
  const window = { from: new Date(Date.now() - 3_600_000).toISOString(), to: new Date(Date.now() + 3_600_000).toISOString() };
  const report = await reads.stations(admin, { page: 1, limit: 1, ...window, organizationId: o.id });
  assert.deepEqual([report.meta.total, report.data.length, report.data[0]!.stationName,
    report.data[0]!.organizationEarnings], [2, 1, 'Annex', '67.500000']);
  const beyond = await reads.stations(admin, { page: 9, limit: 1, ...window, organizationId: o.id });
  assert.deepEqual([beyond.meta.total, beyond.data.length], [2, 0]);
  const list = await reads.entries(admin, { ...page, organizationId: o.id, stationId: annex.station });
  assert.deepEqual(list.data.map(row => row.payableAmount), ['45.000000', '22.500000']);
  await assert.rejects(reads.stations(admin, { page: 1, limit: 1, from: window.to, to: window.from }),
    code('INVALID_REPORT_WINDOW'));
});

test('entry pages follow posting order across organizations and currencies for every filter', async () => {
  const [sample] = (await owner.query<{ organization_id: string; station_id: string; statement_id: string }>(
    `SELECT organization_id, (SELECT station_id FROM organization_financial_entries s
        WHERE s.organization_id=p.organization_id AND s.station_id IS NOT NULL LIMIT 1) AS station_id, statement_id
      FROM organization_financial_entries p WHERE entry_type='PAYOUT_REVERSAL' ORDER BY posted_at,id LIMIT 1`)).rows;
  assert.ok(sample?.station_id);
  const [shared] = await money(`SELECT organization_id FROM organization_financial_entries
    GROUP BY 1 HAVING COUNT(DISTINCT currency) > 1 LIMIT 1`, []);
  assert.ok(shared, 'an organization with two currencies takes part');
  const window = { from: '2026-01-01T00:00:00Z', to: '2026-03-01T00:00:00Z' };
  const cases: Array<[object, string]> = [
    [{}, 'true'],
    [{ organizationId: shared }, `organization_id='${shared}'`],
    [{ organizationId: shared, currency: 'PKR' }, `organization_id='${shared}' AND currency='PKR'`],
    [{ currency: 'INR' }, `currency='INR'`],
    [{ type: 'REFUND' }, `entry_type='REFUND'`],
    [{ type: 'PAYOUT' }, `entry_type='PAYOUT'`],
    [{ stationId: sample.station_id }, `station_id='${sample.station_id}'`],
    [{ statementId: sample.statement_id }, `statement_id='${sample.statement_id}'`],
    [window, `posted_at>='${window.from}' AND posted_at<'${window.to}'`],
  ];
  for (const [filter, condition] of cases)
    for (const sortOrder of ['asc', 'desc'] as const) {
      const expected = (await owner.query<{ id: string }>(`SELECT id FROM organization_financial_entries
        WHERE ${condition} ORDER BY posted_at ${sortOrder}, id`)).rows.map(row => row.id);
      assert.ok(expected.length > 0, condition);
      const listed: string[] = [];
      for (let number = 1; ; number++) {
        const result = await reads.entries(admin, { page: number, limit: 25, sortOrder, ...filter });
        assert.equal(result.meta.total, expected.length, condition);
        if (!result.data.length) break;
        listed.push(...result.data.map(row => row.id));
      }
      assert.deepEqual(listed, expected, `${condition} ${sortOrder}`);
    }
});
