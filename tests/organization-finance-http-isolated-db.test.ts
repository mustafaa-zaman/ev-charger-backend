import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import { closeFinanceDatabase, money, openFinanceDatabase, owner, setClock } from './support/finance-database.js';
import { createAdmin, createOrganization, createUser, FinanceApplication,
  type Organization } from './support/finance-fixtures.js';

process.env.AUTH_SIGNING_KEY_BASE64 ??= randomBytes(32).toString('base64');
process.env.OTP_HASH_KEY_BASE64 ??= randomBytes(32).toString('base64');

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
let http: NestFastifyApplication, app: FinanceApplication;
let first: Organization, second: Organization, customer: string, january: string, payoutId: string;
const people: Record<string, string> = {}, tokens: Record<string, string> = {};
const payoutRequest = { currency: 'INR', amount: '900.00', bankReference: 'UTR-SECRET-000001',
  bankEventAt: '2026-02-03T10:00:00Z', idempotencyKey: 'finance-payout-0001' };

async function join(organization: string, user: string, role: 'OWNER' | 'MANAGER' | 'OPERATOR', status = 'ACTIVE') {
  const existing = await owner.query('SELECT id FROM roles WHERE organization_id=$1 AND key=$2', [organization, role]);
  const id = existing.rows[0]?.id ?? randomUUID();
  if (!existing.rowCount) {
    await owner.query(`INSERT INTO roles(id,organization_id,key,name,scope,is_system)
      VALUES($1,$2,$3,$3,'ORGANIZATION',true)`, [id, organization, role]);
    // Even a wrongly granted permission must not open finance to other roles.
    await owner.query(`INSERT INTO role_permissions(role_id,permission_id)
      SELECT $1,id FROM permissions WHERE key LIKE 'org.%'`, [id]);
  }
  await owner.query(`INSERT INTO organization_members(id,organization_id,user_id,role_id,status,access_scope)
    VALUES($1,$2,$3,$4,$5,$6)`, [randomUUID(), organization, user, id, status,
    role === 'OPERATOR' ? 'ASSIGNED_STATIONS' : 'ALL_STATIONS']);
}
const call = (method: Method, path: string, as?: string, payload?: object) => http.inject({ method,
  url: `/api/v1${path}`, payload, headers: as ? { authorization: `Bearer ${tokens[as]}` } : undefined });
const finance = (o: Organization, path: string) => `/organizations/${o.id}/finance/${path}`;
/** Everything a refused request must leave unchanged. */
const state = () => money(`SELECT (SELECT COUNT(*) FROM audit_logs),
  (SELECT md5(COALESCE(string_agg(e::text, '' ORDER BY id), '')) FROM organization_financial_entries e),
  (SELECT md5(COALESCE(string_agg(s::text, '' ORDER BY id), '')) FROM organization_statements s),
  (SELECT md5(COALESCE(string_agg(s::text, '' ORDER BY id), '')) FROM organization_settings s)`, []);

before(async () => {
  await openFinanceDatabase();
  app = new FinanceApplication();
  first = await createOrganization({ rate: '10' });
  second = await createOrganization({ rate: '10' });
  await owner.query(`UPDATE stations SET name='=HYPERLINK("http://example.test")' WHERE id=$1`, [first.station]);
  customer = people.customer = await createUser('Private Customer');
  people.admin = await createAdmin();
  for (const [name, organization, role, status] of [['owner', first, 'OWNER'], ['manager', first, 'MANAGER'],
    ['operator', first, 'OPERATOR'], ['stranger', second, 'OWNER'],
    ['suspended', first, 'OWNER', 'SUSPENDED']] as const) {
    people[name] = await createUser(name);
    await join(organization.id, people[name]!, role, status);
  }
  await setClock('2026-01-15T00:00:00Z');
  await app.topUp(customer, '3000');
  for (const [organization, price] of [[first, '1000'], [second, '500']] as const)
    await app.payByWallet(customer, await app.chargingInvoice(organization, customer, { price }));
  await setClock('2026-02-05T00:00:00Z');

  const { AppModule } = await import('../dist/app.module.js');
  const { HttpExceptionFilter } = await import('../dist/common/http-exception.filter.js');
  const { RejectNulPipe } = await import('../dist/common/reject-nul.pipe.js');
  const { SessionTokenService } = await import('../dist/modules/auth/session-tokens.js');
  const { PrismaService } = await import('../dist/database/prisma.service.js');
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  http = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  http.setGlobalPrefix('api');
  http.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  http.useGlobalPipes(new RejectNulPipe(), new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  http.useGlobalFilters(new HttpExceptionFilter());
  await http.init();
  await http.getHttpAdapter().getInstance().ready();
  const sessions = new SessionTokenService(http.get(PrismaService),
    Buffer.from(process.env.AUTH_SIGNING_KEY_BASE64!, 'base64'));
  for (const [name, id] of Object.entries(people)) tokens[name] = (await sessions.issue(id)).accessToken;
});
after(async () => {
  await http?.close();
  await app?.close();
  await closeFinanceDatabase();
});

test('Super Admin finalizes, pays and reads through the API', async () => {
  const body = { organizationId: first.id, currency: 'INR', statementMonth: '2026-01' };
  const finalized = await call('POST', '/admin/finance/statements', 'admin', body);
  assert.equal(finalized.statusCode, 201, finalized.body);
  january = finalized.json().data.id;
  assert.equal(finalized.json().data.eligiblePayoutAmount, '900.000000');
  assert.equal((await call('POST', '/admin/finance/statements', 'admin', body)).json().data.id, january);
  const early = await call('POST', '/admin/finance/statements', 'admin', { ...body, statementMonth: '2026-02' });
  assert.deepEqual([early.statusCode, early.json().error?.code ?? early.json().code], [409, 'STATEMENT_PERIOD_OPEN']);
  const payout = await call('POST', `/admin/finance/statements/${january}/payout`, 'admin',
    { ...payoutRequest, organizationId: first.id });
  assert.equal(payout.statusCode, 201, payout.body);
  payoutId = payout.json().data.id;
  assert.equal(payout.json().data.recordedByUserId, people.admin);
  const replay = await call('POST', `/admin/finance/statements/${january}/payout`, 'admin',
    { ...payoutRequest, organizationId: first.id });
  assert.deepEqual([replay.statusCode, replay.json().data.id], [201, payoutId]);
});

const window = 'from=2026-01-01T00:00:00Z&to=2026-03-01T00:00:00Z';
const ownerRoutes = () => ['summary', 'entries', `stations?${window}`, 'statements', `statements/${january}`,
  `statements/${january}/export`];
const adminRoutes = (): Array<[Method, string, object?]> => [
  ['GET', `/admin/organizations/${first.id}/commission`],
  ['PATCH', `/admin/organizations/${first.id}/commission`, { commissionRatePercent: '10' }],
  ['GET', '/admin/finance/organizations'], ['GET', '/admin/finance/entries'],
  ['GET', `/admin/finance/entries/${payoutId}`], ['GET', '/admin/finance/statements'],
  ['GET', `/admin/finance/statements/${january}`], ['GET', `/admin/finance/statements/${january}/export`],
  ['GET', `/admin/finance/statements/preview?organizationId=${first.id}`],
  ['GET', `/admin/finance/stations?${window}`], ['GET', '/admin/finance/unreconciled'],
  ['POST', '/admin/finance/statements', { organizationId: first.id, currency: 'INR', statementMonth: '2026-01' }],
  ['POST', `/admin/finance/statements/${january}/payout`, { ...payoutRequest, organizationId: first.id }],
  ['POST', `/admin/finance/payouts/${payoutId}/reversal`, { reversalType: 'RECORDED_IN_ERROR',
    bankReference: 'EVIDENCE-0001', reason: 'Wrong record', idempotencyKey: 'finance-reversal-01' }]];

test('every admin finance route allows only a Super Admin', async () => {
  for (const [method, path, body] of adminRoutes()) {
    const unchanged = await state();
    assert.equal((await call(method, path, undefined, body)).statusCode, 401, `anonymous ${path}`);
    for (const role of ['customer', 'owner', 'manager', 'operator', 'stranger', 'suspended'])
      assert.equal((await call(method, path, role, body)).statusCode, 403, `${role} ${method} ${path}`);
    assert.deepEqual(await state(), unchanged, `${method} ${path} changed data for a refused caller`);
  }
  for (const [method, path, body] of adminRoutes().slice(0, -1)) {
    const response = await call(method, path, 'admin', body);
    assert.ok([200, 201].includes(response.statusCode), `${method} ${path}: ${response.body}`);
  }
});

test('organization finance is readable only by its own active owner', async () => {
  for (const route of ownerRoutes()) {
    const path = finance(first, route), unchanged = await state();
    assert.equal((await call('GET', path)).statusCode, 401, `anonymous ${route}`);
    for (const role of ['customer', 'manager', 'operator', 'stranger', 'suspended', 'admin'])
      assert.equal((await call('GET', path, role)).statusCode, 403, `${role} ${route}`);
    assert.equal((await call('GET', finance(second, route), 'owner')).statusCode, 403, `foreign organization ${route}`);
    assert.deepEqual(await state(), unchanged);
    const allowed = await call('GET', path, 'owner');
    assert.equal(allowed.statusCode, 200, allowed.body);
    for (const hidden of ['recordedByUserId', 'idempotencyKey', payoutRequest.idempotencyKey, customer, people.admin!,
      'Private Customer', '@example.test', second.id])
      assert.ok(!allowed.body.includes(hidden), `${route} exposes ${hidden}`);
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE'] as const)
      assert.equal((await call(method, path, 'owner', {})).statusCode, 404, `${method} ${route}`);
  }
  const own = await call('POST', '/admin/finance/statements', 'admin',
    { organizationId: second.id, currency: 'INR', statementMonth: '2026-01' });
  const foreign = own.json().data.id;
  for (const suffix of ['', '/export'])
    assert.equal((await call('GET', finance(first, `statements/${foreign}${suffix}`), 'owner')).statusCode, 404);
  for (const filter of [`statementId=${foreign}`, `stationId=${second.station}`]) {
    const listed = await call('GET', finance(first, `entries?${filter}`), 'owner');
    assert.equal(listed.json().meta.total, 0);
  }
  assert.equal((await call('GET', finance(first, `entries?organizationId=${second.id}`), 'owner')).statusCode, 400);
  await owner.query(`UPDATE organization_members SET status='SUSPENDED' WHERE user_id=$1`, [people.stranger]);
  assert.equal((await call('GET', finance(second, 'summary'), 'stranger')).statusCode, 403, 'revoked membership');
});

test('responses carry exact amounts and currency', async () => {
  const summary = (await call('GET', finance(first, 'summary'), 'owner')).json().data;
  assert.deepEqual([summary.commissionRatePercent, summary.accounts.length], ['10.0000', 1]);
  assert.deepEqual([summary.accounts[0].currency, summary.accounts[0].openingBalance, summary.accounts[0].payoutsTotal,
    summary.accounts[0].closingBalance], ['INR', '900.000000', '900.000000', '0.000000']);
  const list = (await call('GET', finance(first, 'entries?type=PAYOUT'), 'owner')).json();
  assert.deepEqual([list.meta.total, list.data[0].bankReference, list.data[0].payableAmount],
    [1, payoutRequest.bankReference, '-900.000000']);
  const stations = (await call('GET', finance(first, `stations?${window}`), 'owner')).json();
  assert.deepEqual([stations.data[0].grossCollected, stations.data[0].netCommission, stations.data[0].organizationEarnings],
    ['1000.000000', '100.000000', '900.000000']);
});

test('the CSV export is audited, neutralizes formulas and omits internal data', async () => {
  const audits = () => money(`SELECT COUNT(*) FROM audit_logs WHERE resource_id=$1
    AND action IN ('ORG_FINANCE_EXPORTED','ADMIN_ORG_FINANCE_EXPORTED')`, [january]);
  const before = Number((await audits())[0]);
  for (const [path, role] of [[finance(first, `statements/${january}/export`), 'owner'],
    [`/admin/finance/statements/${january}/export`, 'admin']] as const) {
    const response = await call('GET', path, role);
    assert.equal(response.statusCode, 200);
    assert.match(String(response.headers['content-type']), /^text\/csv; charset=utf-8/);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.headers['content-disposition'], 'attachment; filename="statement-2026-01-INR.csv"');
    assert.ok(response.body.startsWith('\uFEFFfield,value\r\n'));
    assert.ok(response.body.includes('\r\nclosingBalance,900.000000\r\n'));
    assert.ok(response.body.includes(`"'=HYPERLINK(""http://example.test"")"`));
    assert.ok(response.body.includes(',10.0000,1000.000000,0.000000,100.000000,900.000000,'));
  }
  assert.equal(Number((await audits())[0]), before + 2);
});

test('invalid input and protected fields are refused without a write', async () => {
  const unchanged = await state();
  const payout = `/admin/finance/statements/${january}/payout`, valid = { ...payoutRequest, organizationId: first.id };
  const reversal = `/admin/finance/payouts/${payoutId}/reversal`;
  const reverse = { reversalType: 'RETURNED', bankReference: 'RETURN-0001', reason: 'Returned',
    bankEventAt: '2026-02-04T00:00:00Z', idempotencyKey: 'finance-reversal-02' };
  const month = { organizationId: first.id, currency: 'INR', statementMonth: '2026-01' };
  const cases: Array<[Method, string, object?]> = [
    ...['-1', '100.0001', '10.12345', '1e1', ' 10', 'NaN', '', null, 10].map(rate =>
      ['PATCH', `/admin/organizations/${first.id}/commission`, { commissionRatePercent: rate }] as [Method, string, object]),
    ['PATCH', `/admin/organizations/${first.id}/commission`, { commissionRatePercent: '10', organizationId: second.id }],
    ...['0', '0.00', '-1', '1.0000001', '01', '1e3', '123456789012345', 900].map(amount =>
      ['POST', payout, { ...valid, amount }] as [Method, string, object]),
    ...[{ bankReference: '12345' }, { bankReference: '------' }, { bankReference: 'UTR\u0000123456' },
      { bankEventAt: '2026-02-03' }, { bankEventAt: '2026-02-30T00:00:00Z' }, { currency: 'inr' }, { idempotencyKey: 'short' },
      { reason: '   ' }, { reason: null }, { commissionAmount: '1' }, { payableAmount: '-1' }, { recordedByUserId: people.owner },
      { organizationId: 'x' }].map(change => ['POST', payout, { ...valid, ...change }] as [Method, string, object]),
    ...[{ reversalType: 'OTHER' }, { reason: '' }, { bankReference: undefined }, { amount: '1' }, { bankEventAt: null }]
      .map(change => ['POST', reversal, { ...reverse, ...change }] as [Method, string, object]),
    ...[{ statementMonth: '2026-13' }, { statementMonth: '2026-1' }, { currency: 'RUPEE' }, { closingBalance: '1' }]
      .map(change => ['POST', '/admin/finance/statements', { ...month, ...change }] as [Method, string, object]),
    ...['limit=101', 'limit=0', 'page=0', 'from=2026-01-01', 'from=2026-01-01T00:00:00Z', 'type=OTHER', 'currency=x', 'sortOrder=up',
      'from=2024-01-01T00:00:00Z&to=2026-01-01T00:00:00Z', 'from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z']
      .map(query => ['GET', `/admin/finance/entries?${query}`] as [Method, string]),
    ['GET', '/admin/finance/stations'], ['GET', '/admin/finance/statements/preview'],
    ['GET', '/admin/finance/statements/not-a-uuid'], ['GET', '/admin/finance/organizations?limit=101'],
    ['GET', '/admin/finance/unreconciled?limit=101'], ['GET', '/admin/finance/statements?limit=101']];
  for (const [method, path, body] of cases) {
    const response = await call(method, path, 'admin', body);
    assert.equal(response.statusCode, 400, `${method} ${path} ${JSON.stringify(body)}: ${response.body}`);
  }
  for (const [method, path, body, status] of [
    ['POST', payout, { ...valid, organizationId: second.id }, 409], ['POST', payout, { ...valid, amount: '1.00' }, 409],
    ['POST', payout, { ...valid, currency: 'PKR' }, 409],
    ['POST', `/admin/finance/statements/${randomUUID()}/payout`, valid, 404],
    ['POST', `/admin/finance/payouts/${randomUUID()}/reversal`, reverse, 404],
    ['GET', `/admin/finance/entries/${randomUUID()}`, undefined, 404],
    ['GET', `/admin/organizations/${randomUUID()}/commission`, undefined, 404],
    ['GET', `/admin/finance/statements/preview?organizationId=${randomUUID()}`, undefined, 404],
    ['POST', '/admin/finance/statements', { ...month, organizationId: randomUUID() }, 404]] as const)
    assert.equal((await call(method, path, 'admin', body)).statusCode, status, `${method} ${path}`);
  const settings = await call('PATCH', `/organizations/${first.id}/billing-settings`, 'owner', { commissionRatePercent: '0' });
  assert.equal(settings.statusCode, 400, 'the owner settings API does not know the commission rate');
  assert.deepEqual(await state(), unchanged);
});

test('the runtime role cannot change history or read across organizations', async () => {
  const role = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await role.connect();
  const as = async <T>(context: { user?: string; organization?: string; admin?: boolean; payment?: boolean },
    work: () => Promise<T>) => {
    await role.query('BEGIN');
    await role.query(`SELECT set_config('app.user_id',$1,true),set_config('app.organization_id',$2,true),
      set_config('app.is_platform_admin',$3,true),set_config('app.payment_writer',$4,true)`,
    [context.user ?? '', context.organization ?? '', String(!!context.admin), String(!!context.payment)]);
    try { return await work(); } finally { await role.query('ROLLBACK'); }
  };
  const visible = async () => (await role.query(`SELECT organization_id FROM organization_financial_entries
    UNION SELECT organization_id FROM organization_statements`)).rows.map(row => row.organization_id);
  try {
    assert.deepEqual((await role.query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user`)).rows,
      [{ rolsuper: false, rolbypassrls: false }]);
    assert.deepEqual(await as({ user: people.owner, organization: first.id }, visible), [first.id]);
    // Row level security follows the granted permissions, so restore the real grants first.
    await owner.query(`DELETE FROM role_permissions rp USING roles r, permissions p WHERE r.id=rp.role_id
      AND p.id=rp.permission_id AND r.key IN ('MANAGER','OPERATOR') AND p.key='org.reports.finance.read'`);
    for (const context of [{}, { user: people.customer }, { user: people.manager, organization: first.id },
      { user: people.operator, organization: first.id }, { user: people.owner, organization: second.id },
      { user: people.suspended, organization: first.id }])
      assert.deepEqual(await as(context, visible), [], JSON.stringify(context));
    assert.deepEqual(await visible(), [], 'a pooled connection keeps no context from the previous transaction');
    for (const context of [{ user: people.owner, organization: first.id }, { user: people.admin, admin: true }, { payment: true }])
      for (const table of ['organization_financial_entries', 'organization_statements'])
        for (const statement of [`UPDATE ${table} SET currency='USD'`, `DELETE FROM ${table}`])
          assert.equal(await as(context, async () => (await role.query(statement)).rowCount), 0, statement);
    await assert.rejects(as({ user: people.owner, organization: first.id }, () => role.query(
      `UPDATE organization_settings SET commission_rate_percent=0 WHERE organization_id=$1`, [first.id])),
    /commission rate requires platform administration/);
    await assert.rejects(as({ user: people.owner, organization: first.id }, () => role.query(
      `INSERT INTO organization_financial_entries SELECT * FROM organization_financial_entries LIMIT 1`)));
  } finally { await role.end(); }
  for (const table of ['organization_financial_entries', 'organization_statements'])
    await assert.rejects(owner.query(`UPDATE ${table} SET currency='USD'`), 'not even the table owner rewrites history');
});

test('concurrent callers never see each other through the connection pool', async () => {
  await owner.query(`UPDATE organization_members SET status='ACTIVE' WHERE user_id=$1`, [people.stranger]);
  // Small rounds reuse the same connections and stay below the database admission limit.
  for (let round = 0; round < 4; round++)
    await Promise.all(Array.from({ length: 6 }, async (_, index) => {
      const [organization, role] = (index + round) % 2 ? [first, 'owner'] : [second, 'stranger'];
      const response = await call('GET', finance(organization, 'entries'), role);
      assert.equal(response.statusCode, 200, response.body);
      assert.ok(response.json().data.length > 0);
      assert.ok(response.json().data.every((row: { organizationId: string }) =>
        row.organizationId === organization.id));
    }));
});

test('refusals and logs never contain payout details', async () => {
  const written: string[] = [], stdout = process.stdout.write, stderr = process.stderr.write;
  const record = (stream: NodeJS.WriteStream, write: typeof stdout) => ((...args: Parameters<typeof stdout>) => {
    written.push(String(args[0]));
    return write.apply(stream, args);
  }) as typeof stdout;
  process.stdout.write = record(process.stdout, stdout);
  process.stderr.write = record(process.stderr, stderr);
  let refused, reversed;
  try {
    refused = await call('POST', `/admin/finance/statements/${january}/payout`, 'admin', { ...payoutRequest,
      organizationId: first.id, bankReference: 'UTR-SECRET-000002', idempotencyKey: 'finance-payout-0002' });
    reversed = await call('POST', `/admin/finance/payouts/${payoutId}/reversal`, 'admin', { reversalType: 'RETURNED',
      bankReference: 'UTR-SECRET-000003', reason: 'Account closed', bankEventAt: '2026-02-04T00:00:00Z',
      idempotencyKey: 'finance-reversal-03' });
  } finally { process.stdout.write = stdout; process.stderr.write = stderr; }
  assert.equal(refused.statusCode, 409, refused.body);
  assert.match(refused.body, /STATEMENT_ALREADY_PAID/);
  assert.ok(!/organization_financial_entries|UTR-SECRET|PrismaClient/.test(refused.body));
  assert.equal(reversed.statusCode, 201, reversed.body);
  assert.ok(!written.join('').includes('UTR-SECRET'));
  assert.equal((await call('GET', `/admin/finance/statements/${january}`, 'admin')).json().data.eligiblePayoutAmount, '900.000000');
});
