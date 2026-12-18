/**
 * Certification lab fixtures and triggers for an ISOLATED database only. It adds no API:
 * triggers queue the existing operator commands, and the running CSMS dispatches them.
 *
 *   fixtures <chargerId> <customerUserId>
 *   trigger  <chargerId> <adminUserId> <SET_NETWORK_PROFILE|SEND_LOCAL_LIST|CONFIG_READ_ALL> '<json>'
 *
 * Requires DB_VERIFY_DATABASE naming the connected database (*_verify* or *_cert*), and
 * the application's own environment. Run `npm run build` first.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';

const [command, chargerId = '', actorOrUser = '', kind = '', body = '{}'] = process.argv.slice(2);
const database = process.env.DB_VERIFY_DATABASE ?? '';
assert.notEqual(process.env.NODE_ENV, 'production', 'Lab tooling never runs against production');
assert.match(database, /^ev_charger_[a-z0-9_]*(verify|cert)[a-z0-9_]*$/, 'DB_VERIFY_DATABASE must name an isolated database');
for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL])
  assert.equal(new URL(url ?? 'postgres://invalid/').pathname.slice(1), database, 'Both database URLs must use the isolated database');
assert.match(chargerId, /^[0-9a-f-]{36}$/i, 'A charger id is required');
assert.match(actorOrUser, /^[0-9a-f-]{36}$/i, 'A user id is required');

if (command === 'fixtures') {
  const { accountGroupId } = await import('../dist/modules/ocpp/ocpp-group-id.js');
  const owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await owner.connect();
  try {
    const device = (await owner.query<{ organization_id: string }>(
      'SELECT organization_id FROM charging_devices WHERE id=$1', [chargerId])).rows[0];
    assert.ok(device, 'Unknown charger');
    const validUntil = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const token = () => `L${randomBytes(8).toString('hex')}`;
    const cards = [token(), token()], master = token(), masterGroup = `MASTER-${randomBytes(6).toString('hex')}`;
    await owner.query('BEGIN');
    for (const card of cards)
      await owner.query(`INSERT INTO charging_tokens(id,user_id,token_uid_hash,token_type,issuer_organization_id,status,valid_until)
        VALUES($1,$2,$3,'RFID',$4,'ACTIVE',$5)`,
      [randomUUID(), actorOrUser, createHash('sha256').update(card).digest('hex'), device.organization_id, validUntil]);
    await owner.query(`INSERT INTO charger_capabilities(id,charging_device_id,capability_key,is_supported,configuration,verified_at)
      VALUES($1,$2,'masterPass',true,$3,now())
      ON CONFLICT (charging_device_id,capability_key)
      DO UPDATE SET is_supported=true,configuration=EXCLUDED.configuration,verified_at=now()`,
    [randomUUID(), chargerId, JSON.stringify({ groupIdToken: masterGroup,
      tokens: [{ hash: createHash('sha256').update(master).digest('hex'), validUntil }] })]);
    await owner.query('COMMIT');
    // Lab-only test values, shown once for the test tool configuration.
    console.log(JSON.stringify({ cards, accountGroupId: accountGroupId(device.organization_id, actorOrUser),
      masterPassToken: master, masterPassGroupId: masterGroup, validUntil }, null, 2));
  } finally {
    await owner.end();
  }
} else if (command === 'trigger') {
  assert.ok(['SET_NETWORK_PROFILE', 'SEND_LOCAL_LIST', 'CONFIG_READ_ALL'].includes(kind), 'Unsupported lab trigger');
  // The running CSMS owns dispatch; this process only queues the command.
  process.env.OCPP_COMMAND_WORKER_ENABLED = 'true';
  const { PrismaService } = await import('../dist/database/prisma.service.js');
  const { OcppAdmissionState } = await import('../dist/modules/ocpp/ocpp-admission-state.js');
  const { OcppOperatorService } = await import('../dist/modules/ocpp/ocpp-operator.service.js');
  const prisma = new PrismaService();
  try {
    console.log(await new OcppOperatorService(prisma, new OcppAdmissionState()).enqueue(actorOrUser, chargerId,
      kind as 'CONFIG_READ_ALL', `lab-${randomUUID()}`, JSON.parse(body)));
  } finally {
    await prisma.onApplicationShutdown();
  }
} else {
  assert.fail('Use "fixtures" or "trigger"');
}
