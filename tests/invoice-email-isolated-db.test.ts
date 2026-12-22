import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { PrismaService } from '../src/database/prisma.service.js';
import { InvoiceEmailOutboxService } from
  '../src/modules/invoices/invoice-email-outbox.service.js';
import { ResendInvoiceDelivery } from '../src/integrations/email/resend-invoice.delivery.js';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const TEST_ISSUED_AT = new Date('2026-12-22T00:00:00.000Z');
if (!ownerUrl || new URL(ownerUrl).hostname !== '127.0.0.1' ||
  new URL(ownerUrl).pathname !== '/ev_invoice_email_test')
  throw new Error('Invoice email test requires the disposable ev_invoice_email_test database');

test('invoice outbox: both types, historical events, verified recipient and crash retry', async () => {
  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  await owner.query(`TRUNCATE TABLE outbox_events, invoice_items, invoices,
    charging_sessions, connectors, evses, charging_devices, stations, users,
    organizations CASCADE`);
  const prisma = new PrismaService();
  const first = new InvoiceEmailOutboxService(prisma);
  const second = new InvoiceEmailOutboxService(prisma);
  const sent: Array<{ key: string; body: string }> = [];
  const provider = new ResendInvoiceDelivery('test-only', async (_url, options) => {
    sent.push({ key: String((options?.headers as Record<string, string>)['Idempotency-Key']),
      body: String(options?.body) });
    return new Response(JSON.stringify({ id: `provider-${sent.length}` }), { status: 200 });
  });
  for (const worker of [first, second]) {
    (worker as unknown as { delivery: ResendInvoiceDelivery; from: string }).delivery = provider;
    (worker as unknown as { from: string }).from = 'billing@example.test';
    (worker as unknown as { enabled: boolean }).enabled = true;
  }
  const org = randomUUID(), verified = randomUUID(), unverified = randomUUID();
  const noEmail = randomUUID();
  const station = randomUUID(), device = randomUUID(), evse = randomUUID(), connector = randomUUID();
  const verifiedEmail = `verified-${verified.slice(0, 8)}@example.test`;
  const unverifiedEmail = `unverified-${unverified.slice(0, 8)}@example.test`;
  const issued = new Date(TEST_ISSUED_AT.getTime() + 60_000);
  const old = new Date(TEST_ISSUED_AT.getTime() - 60_000);
  const create = async (eventType: string, userId: string, date: Date, snapshot: object) => {
    const invoiceId = randomUUID(), eventId = randomUUID(), sessionId = randomUUID();
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,status,start_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP')`,
      [sessionId, org, userId, station, device, evse, connector]);
    await owner.query(`INSERT INTO invoices(id,organization_id,user_id,charging_session_id,invoice_number,currency,
      subtotal,tax_total,grand_total,status,issued_at,billing_snapshot)
      VALUES ($1,$2,$3,$4,$5,'PKR',100.000000,15.000000,115.000000,'ISSUED',$6,$7)`,
      [invoiceId, org, userId, sessionId, `INV-${invoiceId}`, date, snapshot]);
    await owner.query(`INSERT INTO invoice_items(id,invoice_id,description,item_type,quantity,
      unit_price,tax_amount,line_total) VALUES ($1,$2,'Service','ENERGY',1,100,15,115)`,
      [randomUUID(), invoiceId]);
    await owner.query(`INSERT INTO outbox_events(id,aggregate_type,aggregate_id,event_type,
      payload,occurred_at) VALUES ($1,'INVOICE',$2,$3,$4,$5)`,
      [eventId, invoiceId, eventType, JSON.stringify({ invoiceId }), date]);
    return { invoiceId, eventId };
  };
  try {
    await owner.query(`INSERT INTO organizations(id,name,slug,country_code,default_currency,
      default_timezone,status) VALUES ($1,'Test',$2,'PK','PKR','Asia/Karachi','ACTIVE')`,
      [org, `test-email-${org.slice(0, 8)}`]);
    await owner.query(`INSERT INTO users(id,first_name,email,phone_e164,status,email_verified_at) VALUES
      ($1,'Verified',$3,NULL,'ACTIVE',now()),
      ($2,'Unverified',$4,NULL,'ACTIVE',NULL),
      ($5,'No email',NULL,'+923001234567','ACTIVE',NULL)`, [verified, unverified,
      verifiedEmail, unverifiedEmail, noEmail]);
    await owner.query(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,
      country_code,latitude,longitude,timezone,status,opening_type)
      VALUES($1,$2,'Test station',$3,'Road','Lahore','PK',31.5,74.3,
      'Asia/Karachi','ACTIVE','24_HOURS')`, [station, org, `test-station-${station.slice(0, 8)}`]);
    await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,
      protocol_version,charge_point_identity,connection_status)
      VALUES($1,$2,$3,'1.6J',$4,'DISCONNECTED')`,
      [device, org, station, `email-test-${device.slice(0, 8)}`]);
    await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,
      evse_uid,status) VALUES($1,$2,$3,$4,'1','AVAILABLE')`,
      [evse, org, station, device]);
    await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,
      evse_id,connector_number,connector_standard,power_type,current_status)
      VALUES($1,$2,$3,$4,$5,1,'TYPE2','AC_1_PHASE','AVAILABLE')`,
      [connector, org, station, device, evse]);
    const charging = await create('CHARGING_INVOICE_ISSUED', verified, issued,
      { tariff: { legal: { supplierName: 'Test Supplier' } } });
    const reservation = await create('RESERVATION_INVOICE_ISSUED', verified, issued,
      { legal: { supplierName: 'Test Supplier' } });
    const missingEmail = await create('CHARGING_INVOICE_ISSUED', unverified, issued,
      { tariff: { legal: { supplierName: 'Test Supplier' } } });
    const nullEmail = await create('CHARGING_INVOICE_ISSUED', noEmail, issued,
      { tariff: { legal: { supplierName: 'Test Supplier' } } });
    await owner.query(`INSERT INTO outbox_events(id,aggregate_type,aggregate_id,event_type,
      payload,occurred_at) VALUES ($1,'INVOICE',$2,'CHARGING_INVOICE_ISSUED',$3,$4)`,
      [randomUUID(), charging.invoiceId, JSON.stringify({ invoiceId: charging.invoiceId }),
        new Date(issued.getTime() + 1)]);
    await owner.query(`INSERT INTO outbox_events(id,aggregate_type,aggregate_id,event_type,
      payload,occurred_at) VALUES ($1,'CHARGER',$2,'CHARGING_RECONCILIATION_REQUIRED','{}',$3)`,
      [randomUUID(), charging.invoiceId, issued]);

    await Promise.all([first.drain(8), second.drain(8)]);
    assert.equal(sent.length, 2);
    assert.deepEqual(new Set(sent.map(item => item.key)), new Set([
      `invoice-issued/${charging.invoiceId}`, `invoice-issued/${reservation.invoiceId}`]));
    for (const item of sent) {
      const body = JSON.parse(item.body) as { to: string[]; attachments: Array<{ content: string }>;
        text: string };
      assert.deepEqual(body.to, [verifiedEmail]);
      assert.match(body.text, /Tax: 15.000000 PKR/);
      assert.ok(Buffer.from(body.attachments[0]!.content, 'base64').subarray(0, 4)
        .equals(Buffer.from('%PDF')));
    }
    const states = await owner.query(`SELECT id,published_at,last_error FROM outbox_events
      WHERE id=ANY($1::uuid[])`, [[missingEmail.eventId, nullEmail.eventId]]);
    assert.match(states.rows.find(row => row.id === missingEmail.eventId)?.last_error,
      /^SKIPPED:/);
    assert.match(states.rows.find(row => row.id === nullEmail.eventId)?.last_error,
      /^SKIPPED:/);
    const markers = await owner.query(`SELECT aggregate_id,count(*)::int AS n FROM outbox_events
      WHERE event_type='INVOICE_EMAIL_SENT' GROUP BY aggregate_id`);
    assert.equal(markers.rows.length, 2);
    assert.ok(markers.rows.every(row => row.n === 1));
    const alert = await owner.query(`SELECT count(*)::int AS n FROM outbox_events
      WHERE event_type='CHARGING_RECONCILIATION_REQUIRED' AND published_at IS NULL`);
    assert.equal(alert.rows[0]?.n, 1);

    // Recreate the post-provider, pre-commit crash state in this disposable DB.
    const crashed = await create('CHARGING_INVOICE_ISSUED', verified, issued,
      { tariff: { legal: { supplierName: 'Test Supplier' } } });
    await first.drain(1);
    assert.equal(sent.length, 3);
    const firstBody = sent.find(item => item.key === `invoice-issued/${crashed.invoiceId}`)!.body;
    const clean = await owner.query(`SELECT payload ? 'invoiceEmail' AS has_snapshot
      FROM outbox_events WHERE id=$1`, [crashed.eventId]);
    assert.equal(clean.rows[0]?.has_snapshot, false);
    // Recreate a crash after the provider accepted but before the marker committed.
    await owner.query(`DELETE FROM outbox_events WHERE event_type='INVOICE_EMAIL_SENT'
      AND aggregate_id=$1`, [crashed.invoiceId]);
    await owner.query(`UPDATE outbox_events SET published_at=NULL,last_error='CLAIMED',
      updated_at=now()-interval '2 minutes',publish_attempts=8,
      payload=jsonb_set(payload,'{invoiceEmail}',$2::jsonb) WHERE id=$1`,
    [crashed.eventId, JSON.stringify({ body: firstBody, recipient: verifiedEmail,
      firstAttemptAt: new Date().toISOString(), uncertain: true })]);
    await first.drain(1);
    assert.equal(sent.length, 4);
    assert.equal(sent[3]?.body, firstBody);
    const afterCrash = await owner.query(`SELECT count(*)::int AS n FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='INVOICE_EMAIL_SENT'`, [crashed.invoiceId]);
    assert.equal(afterCrash.rows[0]?.n, 1);
    const finalAttempt = await owner.query(`SELECT publish_attempts,payload ? 'invoiceEmail' AS has_snapshot
      FROM outbox_events WHERE id=$1`, [crashed.eventId]);
    assert.equal(finalAttempt.rows[0]?.publish_attempts, 8);
    assert.equal(finalAttempt.rows[0]?.has_snapshot, false);

    const timedOut = await create('CHARGING_INVOICE_ISSUED', verified, issued,
      { tariff: { legal: { supplierName: 'Test Supplier' } } });
    let timeoutCalls = 0;
    (first as unknown as { delivery: ResendInvoiceDelivery }).delivery =
      new ResendInvoiceDelivery('test-only', async () => {
        timeoutCalls++;
        throw new Error('simulated timeout after provider acceptance');
      });
    await first.drain(1);
    assert.equal(timeoutCalls, 1);
    await owner.query(`UPDATE outbox_events SET updated_at=now()-interval '2 minutes',
      payload=jsonb_set(jsonb_set(payload,'{invoiceEmail,firstAttemptAt}',
        to_jsonb((now()-interval '25 hours')::text)),
        '{invoiceEmailRetryAt}',to_jsonb((now()-interval '1 minute')::text)) WHERE id=$1`,
      [timedOut.eventId]);
    await first.drain(1);
    assert.equal(timeoutCalls, 1, 'no resend beyond Resend idempotency window');
    const uncertain = await owner.query(`SELECT last_error,payload ? 'invoiceEmail' AS has_snapshot
      FROM outbox_events WHERE id=$1`,
      [timedOut.eventId]);
    assert.match(uncertain.rows[0]?.last_error, /^DELIVERY_UNCERTAIN:/);
    assert.equal(uncertain.rows[0]?.has_snapshot, false);

    const failed = await create('RESERVATION_INVOICE_ISSUED', verified, issued,
      { legal: { supplierName: 'Test Supplier' } });
    (first as unknown as { delivery: ResendInvoiceDelivery }).delivery =
      new ResendInvoiceDelivery('test-only', async () => new Response('', { status: 422 }));
    await first.drain(1);
    const dead = await owner.query(`SELECT last_error FROM outbox_events WHERE id=$1`,
      [failed.eventId]);
    assert.equal(dead.rows[0]?.last_error, 'DEAD:HTTP_422');

    await owner.query(`INSERT INTO notification_preferences(id,user_id,channel,category,enabled)
      VALUES($1,$2,'EMAIL','BILLING',false)`, [randomUUID(), verified]);
    const optedOut = await create('CHARGING_INVOICE_ISSUED', verified, issued,
      { tariff: { legal: { supplierName: 'Test Supplier' } } });
    await first.drain(1);
    const skipped = await owner.query(`SELECT last_error,published_at FROM outbox_events WHERE id=$1`,
      [optedOut.eventId]);
    assert.match(skipped.rows[0]?.last_error, /^SKIPPED:/);
    assert.ok(skipped.rows[0]?.published_at);

    await owner.query(`DELETE FROM notification_preferences WHERE user_id=$1`, [verified]);
    const slow = await create('CHARGING_INVOICE_ISSUED', verified, issued,
      { tariff: { legal: { supplierName: 'Test Supplier' } } });
    let entered!: () => void, release!: () => void;
    const inProvider = new Promise<void>(resolve => { entered = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    (first as unknown as { delivery: ResendInvoiceDelivery }).delivery =
      new ResendInvoiceDelivery('test-only', async () => {
        entered();
        await held;
        return new Response(JSON.stringify({ id: 'slow-provider' }), { status: 200 });
      });
    const background = first.drain(1);
    await inProvider;
    const started = performance.now();
    const readiness = await prisma.checkDatabase();
    const queryMs = performance.now() - started;
    console.log(`Invoice email provider wait: independent database readiness ${queryMs.toFixed(2)}ms`);
    assert.equal(readiness.connected, true);
    assert.ok(queryMs < 500, `database query waited ${queryMs.toFixed(1)}ms for email transport`);
    await owner.query('BEGIN');
    try {
      await owner.query('SELECT id FROM invoices WHERE id=$1 FOR UPDATE NOWAIT', [slow.invoiceId]);
    } finally { await owner.query('ROLLBACK'); }
    release();
    await background;

    const retry429 = await create('RESERVATION_INVOICE_ISSUED', verified, issued,
      { legal: { supplierName: 'Test Supplier' } });
    const attempts429: string[] = [];
    (first as unknown as { delivery: ResendInvoiceDelivery }).delivery =
      new ResendInvoiceDelivery('test-only', async (_url, options) => {
        attempts429.push(String(options?.body));
        return attempts429.length === 1
          ? new Response('', { status: 429, headers: { 'Retry-After': '600' } })
          : new Response(JSON.stringify({ id: 'recovered-429' }), { status: 200 });
      });
    await first.drain(1);
    const delayed = await owner.query(`SELECT last_error,payload->>'invoiceEmailRetryAt' AS retry_at
      FROM outbox_events WHERE id=$1`, [retry429.eventId]);
    assert.equal(delayed.rows[0]?.last_error, 'RETRY:HTTP_429');
    assert.ok(Date.parse(delayed.rows[0]?.retry_at) - Date.now() > 9 * 60_000);
    await owner.query(`UPDATE outbox_events SET updated_at=now()-interval '2 minutes',
      payload=jsonb_set(payload,'{invoiceEmailRetryAt}',
        to_jsonb((now()-interval '1 minute')::text)) WHERE id=$1`, [retry429.eventId]);
    await first.drain(1);
    assert.equal(attempts429.length, 2);
    assert.equal(attempts429[0], attempts429[1]);

    const config = await create('CHARGING_INVOICE_ISSUED', verified, issued,
      { tariff: { legal: { supplierName: 'Test Supplier' } } });
    const configBodies: string[] = [];
    (first as unknown as { delivery: ResendInvoiceDelivery }).delivery =
      new ResendInvoiceDelivery('test-only', async (_url, options) => {
        configBodies.push(String(options?.body));
        const code = configBodies.length === 1 ? 401 : configBodies.length === 2 ? 403 : 200;
        return new Response(code === 200 ? JSON.stringify({ id: 'recovered-config' }) : '',
          { status: code });
      });
    for (const expected of ['RETRY:CONFIG_HTTP_401', 'RETRY:CONFIG_HTTP_403']) {
      await first.drain(1);
      const state = await owner.query(`SELECT last_error FROM outbox_events WHERE id=$1`,
        [config.eventId]);
      assert.equal(state.rows[0]?.last_error, expected);
      await owner.query(`UPDATE outbox_events SET updated_at=now()-interval '2 minutes',
        payload=jsonb_set(payload,'{invoiceEmailRetryAt}',
          to_jsonb((now()-interval '1 minute')::text)) WHERE id=$1`, [config.eventId]);
    }
    await first.drain(1);
    assert.equal(configBodies.length, 3);
    assert.equal(new Set(configBodies).size, 1);

    const preferenceRetry = await create('CHARGING_INVOICE_ISSUED', verified, issued,
      { tariff: { legal: { supplierName: 'Test Supplier' } } });
    let preferenceCalls = 0;
    (first as unknown as { delivery: ResendInvoiceDelivery }).delivery =
      new ResendInvoiceDelivery('test-only', async () => {
        preferenceCalls++;
        return new Response('', { status: 429 });
      });
    await first.drain(1);
    await owner.query(`INSERT INTO notification_preferences(id,user_id,channel,category,enabled)
      VALUES($1,$2,'EMAIL','BILLING',false)`, [randomUUID(), verified]);
    await owner.query(`UPDATE outbox_events SET updated_at=now()-interval '2 minutes',
      payload=jsonb_set(payload,'{invoiceEmailRetryAt}',
        to_jsonb((now()-interval '1 minute')::text)) WHERE id=$1`, [preferenceRetry.eventId]);
    await first.drain(1);
    assert.equal(preferenceCalls, 1);
    const preferenceState = await owner.query(`SELECT last_error,published_at,
      payload ? 'invoiceEmail' AS has_snapshot FROM outbox_events WHERE id=$1`,
    [preferenceRetry.eventId]);
    assert.match(preferenceState.rows[0]?.last_error, /^SKIPPED:/);
    assert.ok(preferenceState.rows[0]?.published_at);
    assert.equal(preferenceState.rows[0]?.has_snapshot, false);
    await owner.query(`DELETE FROM notification_preferences WHERE user_id=$1`, [verified]);

    const exhausted = await create('CHARGING_INVOICE_ISSUED', verified, issued,
      { tariff: { legal: { supplierName: 'Test Supplier' } } });
    (first as unknown as { delivery: ResendInvoiceDelivery }).delivery =
      new ResendInvoiceDelivery('test-only', async () => new Response('', { status: 503 }));
    await first.drain(1);
    await owner.query(`UPDATE outbox_events SET publish_attempts=8,last_error='CLAIMED',
      updated_at=now()-interval '2 minutes',
      payload=jsonb_set(payload,'{invoiceEmailRetryAt}',
        to_jsonb((now()-interval '1 minute')::text)) WHERE id=$1`, [exhausted.eventId]);
    await first.drain(1);
    const exhaustedState = await owner.query(`SELECT last_error,payload ? 'invoiceEmail' AS has_snapshot
      FROM outbox_events WHERE id=$1`, [exhausted.eventId]);
    assert.match(exhaustedState.rows[0]?.last_error, /^DELIVERY_UNCERTAIN:RETRY_EXHAUSTED/);
    assert.equal(exhaustedState.rows[0]?.has_snapshot, false);

    for (const status of [401, 429]) {
      const confirmed = await create('CHARGING_INVOICE_ISSUED', verified, issued,
        { tariff: { legal: { supplierName: 'Test Supplier' } } });
      (first as unknown as { delivery: ResendInvoiceDelivery }).delivery =
        new ResendInvoiceDelivery('test-only', async () => new Response('', { status }));
      await first.drain(1);
      await owner.query(`UPDATE outbox_events SET publish_attempts=8,last_error='CLAIMED',
        updated_at=now()-interval '2 minutes',
        payload=jsonb_set(payload,'{invoiceEmailRetryAt}',
          to_jsonb((now()-interval '1 minute')::text)) WHERE id=$1`, [confirmed.eventId]);
      await first.drain(1);
      const state = await owner.query(`SELECT last_error,payload ? 'invoiceEmail' AS has_snapshot
        FROM outbox_events WHERE id=$1`, [confirmed.eventId]);
      assert.equal(state.rows[0]?.last_error, `DEAD:RETRY_EXHAUSTED_${status === 401
        ? 'CONFIG_HTTP_401' : 'HTTP_429'}`);
      assert.equal(state.rows[0]?.has_snapshot, false);
    }

    // A reclaimed claim keeps its retry count but must receive a new ownership
    // token. Hold both provider calls to deterministically exercise the stale write.
    for (const staleStatus of [429, 200]) {
      const raced = await create('CHARGING_INVOICE_ISSUED', verified, issued,
        { tariff: { legal: { supplierName: 'Test Supplier' } } });
      let firstEntered!: () => void, secondEntered!: () => void;
      let releaseFirst!: () => void, releaseSecond!: () => void;
      const firstAtProvider = new Promise<void>(resolve => { firstEntered = resolve; });
      const secondAtProvider = new Promise<void>(resolve => { secondEntered = resolve; });
      const firstHeld = new Promise<void>(resolve => { releaseFirst = resolve; });
      const secondHeld = new Promise<void>(resolve => { releaseSecond = resolve; });
      let racedCalls = 0;
      const racedProvider = new ResendInvoiceDelivery('test-only', async () => {
        racedCalls++;
        if (racedCalls === 1) {
          firstEntered();
          await firstHeld;
          return new Response(staleStatus === 200 ? JSON.stringify({ id: 'stale-owner' }) : '',
            { status: staleStatus });
        }
        secondEntered();
        await secondHeld;
        return new Response(JSON.stringify({ id: 'reclaimed-owner' }), { status: 200 });
      });
      for (const worker of [first, second])
        (worker as unknown as { delivery: ResendInvoiceDelivery }).delivery = racedProvider;
      const staleDrain = first.drain(1);
      await firstAtProvider;
      const originalClaim = await owner.query(`SELECT publish_attempts,
        payload->>'invoiceEmailClaimToken' AS token FROM outbox_events WHERE id=$1`,
      [raced.eventId]);
      await owner.query(`UPDATE outbox_events SET updated_at=now()-interval '2 minutes'
        WHERE id=$1`, [raced.eventId]);
      const activeDrain = second.drain(1);
      await secondAtProvider;
      const activeClaim = await owner.query(`SELECT publish_attempts,last_error,
        payload->>'invoiceEmailClaimToken' AS token FROM outbox_events WHERE id=$1`,
      [raced.eventId]);
      assert.equal(activeClaim.rows[0]?.publish_attempts,
        originalClaim.rows[0]?.publish_attempts);
      assert.notEqual(activeClaim.rows[0]?.token, originalClaim.rows[0]?.token);
      releaseFirst();
      await staleDrain;
      const afterStale = await owner.query(`SELECT last_error,published_at,
        payload->>'invoiceEmailClaimToken' AS token,
        payload ? 'invoiceEmailRetryAt' AS has_retry FROM outbox_events WHERE id=$1`,
      [raced.eventId]);
      assert.equal(afterStale.rows[0]?.last_error, 'CLAIMED');
      assert.equal(afterStale.rows[0]?.published_at, null);
      assert.equal(afterStale.rows[0]?.token, activeClaim.rows[0]?.token);
      assert.equal(afterStale.rows[0]?.has_retry, false);
      const prematureMarkers = await owner.query(`SELECT count(*)::int AS n FROM outbox_events
        WHERE aggregate_id=$1 AND event_type='INVOICE_EMAIL_SENT'`, [raced.invoiceId]);
      assert.equal(prematureMarkers.rows[0]?.n, 0);
      releaseSecond();
      await activeDrain;
      const afterActive = await owner.query(`SELECT published_at,
        payload ? 'invoiceEmailClaimToken' AS has_token FROM outbox_events WHERE id=$1`,
      [raced.eventId]);
      assert.ok(afterActive.rows[0]?.published_at);
      assert.equal(afterActive.rows[0]?.has_token, false);
      const raceMarkers = await owner.query(`SELECT count(*)::int AS n FROM outbox_events
        WHERE aggregate_id=$1 AND event_type='INVOICE_EMAIL_SENT'`, [raced.invoiceId]);
      assert.equal(raceMarkers.rows[0]?.n, 1);
      const marker = await owner.query(`SELECT payload->>'providerMessageId' AS provider_id
        FROM outbox_events WHERE aggregate_id=$1 AND event_type='INVOICE_EMAIL_SENT'`,
      [raced.invoiceId]);
      assert.equal(marker.rows[0]?.provider_id, 'reclaimed-owner');
    }
    (first as unknown as { delivery: ResendInvoiceDelivery }).delivery = provider;
    const historical = await create('CHARGING_INVOICE_ISSUED', verified, old,
      { tariff: { legal: { supplierName: 'Test Supplier' } } });
    const newlyIssued = await create('RESERVATION_INVOICE_ISSUED', verified, new Date(),
      { legal: { supplierName: 'Test Supplier' } });
    await first.drain(2);
    for (const event of [historical, newlyIssued]) {
      assert.ok(sent.some(item => item.key === `invoice-issued/${event.invoiceId}`));
      const delivered = await owner.query(`SELECT published_at FROM outbox_events WHERE id=$1`,
        [event.eventId]);
      assert.ok(delivered.rows[0]?.published_at);
    }
  } finally {
    await prisma.onApplicationShutdown();
    await owner.end();
  }
});
