// Real PostgreSQL state transitions with a deterministic Razorpay test transport.
import 'dotenv/config';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { Test } from '@nestjs/testing';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';

const db = process.env.DB_VERIFY_DATABASE;
if (!/^ev_charger_payments_checkout_verify(?:_[a-z0-9]+)?$/.test(db ?? ''))
  throw new Error('Use only a disposable payment checkout verification database');
const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl = new URL(process.env.DATABASE_URL!);
ownerUrl.pathname = appUrl.pathname = `/${db}`;
if (ownerUrl.hostname !== '127.0.0.1' || appUrl.hostname !== '127.0.0.1')
  throw new Error('Payment checkout verification requires local PostgreSQL');
const owner = new pg.Client({ connectionString: ownerUrl.toString() });
await owner.connect();
const userId = randomUUID(), otherUserId = randomUUID();
const keyId = 'rzp_test_checkout_fixture';
const keySecret = 'disposable-checkout-signature-key';
try {
  await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
  await owner.query('GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA public TO ev_charger_app');
  await owner.query(`INSERT INTO users(id,first_name,email,status) VALUES
    ($1,'Checkout','checkout@example.test','ACTIVE'),
    ($2,'Other','other-checkout@example.test','ACTIVE')`, [userId,otherUserId]);
  process.env.DATABASE_URL = appUrl.toString();
  process.env.PAYMENT_TEST_MODE_ENABLED = 'true';
  process.env.RAZORPAY_TEST_KEY_ID = keyId;
  process.env.RAZORPAY_TEST_KEY_SECRET = keySecret;
  process.env.RAZORPAY_TEST_WEBHOOK_SECRET = 'disposable-webhook-key';
  process.env.AUTH_SIGNING_KEY_BASE64 = randomBytes(32).toString('base64');
  process.env.OTP_HASH_KEY_BASE64 = randomBytes(32).toString('base64');
  process.env.OCPP_PUBLIC_WSS_BASE_URL = 'wss://ocpp-fixture.example.test';
  const [{ PrismaService }, { PaymentCheckoutService }, { RazorpayAdapter }] = await Promise.all([
    import('../src/database/prisma.service.js'),
    import('../src/modules/payments/payment-checkout.service.js'),
    import('../src/modules/payments/razorpay.adapter.js'),
  ]);
  let fetchedStatus = 'authorized';
  let createCalls = 0;
  const transport = (async (url: string | URL | Request, options?: RequestInit) => {
    const path = String(url);
    if (path.endsWith('/orders') && options?.method === 'POST') {
      createCalls++;
      const body = JSON.parse(String(options.body));
      return Response.json({ id: 'order_checkout123', amount: body.amount,
        currency: body.currency, status: 'created' });
    }
    if (path.endsWith('/payments/pay_checkout123')) return Response.json({
      id: 'pay_checkout123', order_id: 'order_checkout123', amount: 1234,
      currency: 'INR', status: fetchedStatus });
    throw new Error('Unexpected provider request');
  }) as typeof fetch;
  const prisma = new PrismaService();
  const workflow = new PaymentCheckoutService(prisma,
    new RazorpayAdapter({ keyId, keySecret, webhookSecret: 'disposable-webhook-key' }, transport),
    keyId);
  try {
    const request = { amount: '12.34', currency: 'INR', idempotencyKey: randomUUID() };
    const checkout = await workflow.createWalletTopup(userId, request);
    assert.equal(checkout.amountMinor, 1234);
    assert.equal(checkout.orderId, 'order_checkout123');
    assert.deepEqual(await workflow.createWalletTopup(userId, request), checkout);
    assert.equal(createCalls, 1);
    await assert.rejects(workflow.createWalletTopup(userId, { ...request, amount: '15.00' }),
      (error: Error & { code?: string }) => error.code === 'IDEMPOTENCY_CONFLICT');
    await assert.rejects(workflow.createWalletTopup(userId, { ...request,
      idempotencyKey: randomUUID(), amount: '0.001' }),
      (error: Error & { code?: string }) => error.code === 'INVALID_TOPUP_AMOUNT');
    const signature = createHmac('sha256', keySecret)
      .update('order_checkout123|pay_checkout123').digest('hex');
    const confirmation = { intentId: checkout.intentId,
      paymentId: 'pay_checkout123', signature };
    await assert.rejects(workflow.confirmWalletTopup(otherUserId, confirmation),
      (error: Error & { code?: string }) => error.code === 'PAYMENT_ORDER_NOT_FOUND');
    await assert.rejects(workflow.confirmWalletTopup(userId, {
      ...confirmation, signature: '0'.repeat(64) }),
      (error: Error & { code?: string }) => error.code === 'PAYMENT_SIGNATURE_INVALID');
    assert.deepEqual(await workflow.confirmWalletTopup(userId, confirmation),
      { status: 'AUTHORIZED', credited: false });
    fetchedStatus = 'failed';
    assert.deepEqual(await workflow.confirmWalletTopup(userId, confirmation),
      { status: 'FAILED', credited: false });
    const failedEventId='evt_checkout_failed';
    const failedRaw=Buffer.from(JSON.stringify({event:'payment.failed',
      payload:{payment:{entity:{id:'pay_checkout123',
        customer_email:'must-not-persist@example.test'}}}}));
    const failedSignature=createHmac('sha256','disposable-webhook-key')
      .update(failedRaw).digest('hex');
    assert.deepEqual(await workflow.acceptWebhook(failedRaw,failedSignature,failedEventId),
      {status:'FAILED',credited:false});
    assert.deepEqual(await workflow.acceptWebhook(failedRaw,failedSignature,failedEventId),
      {status:'FAILED',credited:false});
    const failureProof=await owner.query(`SELECT p.status,p.amount_captured::text AS captured,
      pi.status AS intent_status,
      (SELECT count(*)::int FROM payment_webhook_events WHERE provider_event_id=$2
        AND payload->>'customer_email' IS NOT NULL) AS sensitive_events
      FROM payments p JOIN payment_intents pi ON pi.id=p.payment_intent_id
      WHERE p.provider_payment_id=$1`,['pay_checkout123',failedEventId]);
    assert.deepEqual(failureProof.rows[0],{status:'FAILED',captured:'0.000000',
      intent_status:'FAILED',sensitive_events:0});
    const before = await owner.query('SELECT balance_cached::text AS balance FROM wallets WHERE user_id=$1',
      [userId]);
    assert.equal(before.rows[0]?.balance, '0.000000');
    fetchedStatus = 'captured';
    const confirmed = await Promise.all([
      workflow.confirmWalletTopup(userId, confirmation),
      workflow.confirmWalletTopup(userId, confirmation),
    ]);
    assert.deepEqual(confirmed, [{ status: 'CAPTURED', credited: true },
      { status: 'CAPTURED', credited: true }]);
    // A delayed failed event cannot regress a provider-confirmed capture.
    assert.deepEqual(await workflow.acceptWebhook(failedRaw,failedSignature,
      'evt_checkout_failed_late'),{status:'CAPTURED',credited:true});
    const proof = await owner.query(`SELECT w.balance_cached::text AS balance,
      (SELECT count(*)::int FROM wallet_transactions WHERE wallet_id=w.id AND status='POSTED') AS credits,
      (SELECT count(*)::int FROM payments WHERE user_id=w.user_id AND status='CAPTURED') AS captures,
      (SELECT count(*)::int FROM financial_ledger_entries WHERE user_id=w.user_id) AS ledger_entries
      FROM wallets w WHERE w.user_id=$1`, [userId]);
    assert.deepEqual(proof.rows[0], { balance: '12.340000', credits: 1,
      captures: 1, ledger_entries: 2 });
    const orgId=randomUUID(), stationId=randomUUID(), deviceId=randomUUID();
    const evseId=randomUUID(), connectorId=randomUUID(), sessionId=randomUUID();
    const invoiceId=randomUUID(), holdId=randomUUID();
    await owner.query(`INSERT INTO organizations(id,name,slug,country_code,default_currency,
      default_timezone,status) VALUES($1,'Finance fixture','finance-fixture','IN','INR',
      'Asia/Kolkata','ACTIVE')`, [orgId]);
    await owner.query(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,
      country_code,latitude,longitude,timezone,status,opening_type)
      VALUES($1,$2,'Finance station','finance-station','Street','Delhi','IN',28.6,77.2,
      'Asia/Kolkata','ACTIVE','24_HOURS')`, [stationId,orgId]);
    await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,
      protocol_version,charge_point_identity,connection_status)
      VALUES($1,$2,$3,'1.6J','finance-fixture-cp','DISCONNECTED')`, [deviceId,orgId,stationId]);
    await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,
      evse_uid,status) VALUES($1,$2,$3,$4,'1','AVAILABLE')`, [evseId,orgId,stationId,deviceId]);
    await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,
      evse_id,connector_number,connector_standard,power_type,current_status)
      VALUES($1,$2,$3,$4,$5,1,'CCS2','DC','AVAILABLE')`,
    [connectorId,orgId,stationId,deviceId,evseId]);
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,status,start_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP')`,
    [sessionId,orgId,userId,stationId,deviceId,evseId,connectorId]);
    await owner.query(`INSERT INTO invoices(id,organization_id,user_id,charging_session_id,
      invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
      VALUES($1,$2,$3,$4,'FIN-1','INR',7.123456,0,7.123456,'ISSUED','{}',now())`,
    [invoiceId,orgId,userId,sessionId]);
    const foreignWalletSettle=workflow.settleInvoiceFromWallet(otherUserId,invoiceId,
      {idempotencyKey:'foreign'});
    await assert.rejects(foreignWalletSettle,
      (error: Error & {code?:string})=>error.code==='INVOICE_NOT_FOUND');
    const partial=await workflow.settleInvoiceFromWallet(userId,invoiceId,
      {amount:'3.000000',idempotencyKey:'partial'});
    assert.deepEqual(partial,{invoiceId,amountApplied:'3.000000',
      status:'PARTIALLY_PAID',idempotent:false});
    const replay=await workflow.settleInvoiceFromWallet(userId,invoiceId,
      {amount:'3.000000',idempotencyKey:'partial'});
    assert.equal(replay.idempotent,true);
    await assert.rejects(workflow.settleInvoiceFromWallet(userId,invoiceId,
      {amount:'2.000000',idempotencyKey:'partial'}),
    (error: Error & {code?:string})=>error.code==='IDEMPOTENCY_CONFLICT');
    const walletId=(await owner.query('SELECT id FROM wallets WHERE user_id=$1',[userId])).rows[0]?.id;
    await owner.query(`INSERT INTO wallet_holds(id,wallet_id,user_id,currency,
      charging_session_id,amount,status,idempotency_key)
      VALUES($1,$2,$3,'INR',$4,8,'ACTIVE','held-fixture')`,
    [holdId,walletId,userId,sessionId]);
    await assert.rejects(workflow.settleInvoiceFromWallet(userId,invoiceId,
      {idempotencyKey:'final'}),
    (error: Error & {code?:string})=>error.code==='WALLET_INSUFFICIENT_BALANCE');
    await owner.query("UPDATE wallet_holds SET status='RELEASED',released_at=now() WHERE id=$1",
      [holdId]);
    const final=await workflow.settleInvoiceFromWallet(userId,invoiceId,
      {idempotencyKey:'final'});
    assert.deepEqual(final,{invoiceId,amountApplied:'4.123456',
      status:'PAID',idempotent:false});
    const settled=await owner.query(`SELECT w.balance_cached::text AS balance,i.status,
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=i.id) AS settlements,
      (SELECT count(*)::int FROM financial_ledger_entries WHERE user_id=w.user_id)
        AS ledger_entries
      FROM wallets w CROSS JOIN invoices i WHERE w.user_id=$1 AND i.id=$2`,
    [userId,invoiceId]);
    assert.deepEqual(settled.rows[0],{balance:'5.216544',status:'PAID',
      settlements:2,ledger_entries:6});
    // Two distinct completed sessions contend for the same remaining wallet funds.
    // Only one invoice may settle; the other stays issued with no debit or ledger.
    const competing = [randomUUID(), randomUUID()].map((id) => ({
      sessionId: randomUUID(), invoiceId: id }));
    for (const [index, row] of competing.entries()) {
      await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
        charging_device_id,evse_id,connector_id,status,start_source)
        VALUES($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP')`,
      [row.sessionId,orgId,userId,stationId,deviceId,evseId,connectorId]);
      await owner.query(`INSERT INTO invoices(id,organization_id,user_id,charging_session_id,
        invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
        VALUES($1,$2,$3,$4,$5,'INR',4,0,4,'ISSUED','{}',now())`,
      [row.invoiceId,orgId,userId,row.sessionId,`FIN-C${index}`]);
    }
    const contention=await Promise.allSettled(competing.map((row,index) =>
      workflow.settleInvoiceFromWallet(userId,row.invoiceId,
        {idempotencyKey:`competing-${index}`})));
    assert.equal(contention.filter(result=>result.status==='fulfilled').length,1);
    const denied=contention.find(result=>result.status==='rejected');
    assert.equal(denied?.status,'rejected');
    if (denied?.status==='rejected') assert.equal(denied.reason.code,
      'WALLET_INSUFFICIENT_BALANCE');
    const competitionProof=await owner.query(`SELECT
      (SELECT balance_cached::text FROM wallets WHERE id=$1) AS balance,
      (SELECT count(*)::int FROM invoices WHERE id=ANY($2::uuid[]) AND status='PAID') AS paid,
      (SELECT count(*)::int FROM invoices WHERE id=ANY($2::uuid[]) AND status='ISSUED') AS issued,
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=ANY($2::uuid[])) AS settlements`,
    [walletId,competing.map(row=>row.invoiceId)]);
    assert.deepEqual(competitionProof.rows[0],{balance:'1.216544',paid:1,
      issued:1,settlements:1});
    const reservationId=randomUUID(), reservationInvoiceId=randomUUID();
    await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,reservation_code,status,starts_at,ends_at,
      policy_snapshot,reservation_fee,currency)
      VALUES($1,$2,$3,$4,$5,$6,$7,'FIN-RES-1','COMPLETED',
        now()-interval '2 hours',now()-interval '1 hour','{}',1,'INR')`,
    [reservationId,orgId,userId,stationId,deviceId,evseId,connectorId]);
    await owner.query(`INSERT INTO invoices(id,organization_id,user_id,reservation_id,
      invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
      VALUES($1,$2,$3,$4,'FIN-RES-INV','INR',1,0,1,'ISSUED','{}',now())`,
    [reservationInvoiceId,orgId,userId,reservationId]);
    const reservationSettlement=await workflow.settleInvoiceFromWallet(userId,
      reservationInvoiceId,{idempotencyKey:'reservation-settlement'});
    assert.deepEqual(reservationSettlement,{invoiceId:reservationInvoiceId,
      amountApplied:'1.000000',status:'PAID',idempotent:false});
    const reservationProof=await owner.query(`SELECT t.transaction_type,
      t.reservation_id,t.charging_session_id,w.balance_cached::text AS balance
      FROM invoice_settlements s JOIN wallet_transactions t
        ON t.id=s.wallet_transaction_id JOIN wallets w ON w.id=t.wallet_id
      WHERE s.invoice_id=$1`,[reservationInvoiceId]);
    assert.deepEqual(reservationProof.rows[0],{transaction_type:'RESERVATION',
      reservation_id:reservationId,charging_session_id:null,balance:'0.216544'});
    const platformDb = new pg.Client({ connectionString: appUrl.toString() });
    await platformDb.connect();
    try {
      await platformDb.query('BEGIN');
      await platformDb.query('SELECT set_config($1,$2,true)',
        ['app.is_platform_admin','true']);
      await assert.rejects(platformDb.query(`UPDATE wallet_transactions SET amount=1
        WHERE wallet_id=$1 AND status='POSTED' AND direction='DEBIT'`,[walletId]),
      (error:Error & {code?:string})=>error.code==='P0001');
      await platformDb.query('ROLLBACK');
    } finally { await platformDb.end(); }
    const eventId = 'evt_checkout123';
    const raw = Buffer.from(JSON.stringify({ event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_checkout123',
        customer_email: 'must-not-persist@example.test' } } } }));
    const webhookSignature = createHmac('sha256', 'disposable-webhook-key')
      .update(raw).digest('hex');
    await assert.rejects(workflow.acceptWebhook(Buffer.from(raw.toString() + ' '),
      webhookSignature, eventId),
    (error: Error & { code?: string }) => error.code === 'PAYMENT_WEBHOOK_INVALID');
    assert.deepEqual(await workflow.acceptWebhook(raw, webhookSignature, eventId),
      { status: 'CAPTURED', credited: true });
    assert.deepEqual(await workflow.acceptWebhook(raw, webhookSignature, eventId),
      { status: 'CAPTURED', credited: true });
    const webhook = await owner.query(`SELECT processing_status,payload::text AS payload
      FROM payment_webhook_events WHERE provider_event_id=$1`, [eventId]);
    assert.equal(webhook.rowCount, 1);
    assert.equal(webhook.rows[0]?.processing_status, 'PROCESSED');
    assert.equal(webhook.rows[0]?.payload.includes('must-not-persist'), false);
    const customerDb = new pg.Client({ connectionString: appUrl.toString() });
    await customerDb.connect();
    try {
      await customerDb.query('BEGIN');
      await customerDb.query('SELECT set_config($1,$2,true)', ['app.user_id',userId]);
      assert.equal((await customerDb.query('SELECT count(*)::int AS n FROM payment_webhook_events'))
        .rows[0]?.n,0);
      await assert.rejects(customerDb.query(`INSERT INTO payment_webhook_events(provider,
        provider_event_id,event_type,payload,signature_verified,processing_status,received_at)
        VALUES('RAZORPAY','evt_forged','payment.captured','{}',true,'PROCESSED',now())`),
      (error: Error & { code?: string }) => error.code === '42501');
      await customerDb.query('ROLLBACK');
    } finally { await customerDb.end(); }
    const [{ AppModule }, { SessionTokenService }, { HttpExceptionFilter },
      { RejectNulPipe }] = await Promise.all([
      import('../dist/app.module.js'), import('../dist/modules/auth/session-tokens.js'),
      import('../dist/common/http-exception.filter.js'),
      import('../dist/common/reject-nul.pipe.js'),
    ]);
    const tokenService = new SessionTokenService(prisma,
      Buffer.from(process.env.AUTH_SIGNING_KEY_BASE64!, 'base64'));
    const ownerToken = (await tokenService.issue(userId)).accessToken;
    const otherToken = (await tokenService.issue(otherUserId)).accessToken;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = transport;
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter(),
      { rawBody: true });
    try {
      app.setGlobalPrefix('api');
      app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
      app.useGlobalPipes(new RejectNulPipe(), new ValidationPipe({
        whitelist: true, forbidNonWhitelisted: true, transform: true }));
      app.useGlobalFilters(new HttpExceptionFilter());
      await app.init(); await app.getHttpAdapter().getInstance().ready();
      const topupUrl = '/api/v1/payments/intents';
      const confirmUrl = '/api/v1/payments/confirm';
      const topupBody = { purpose: 'WALLET_TOPUP', ...request };
      const anonymous = await app.inject({ method: 'POST', url: topupUrl, payload: topupBody });
      assert.equal(anonymous.statusCode, 401);
      const badAmount = await app.inject({ method: 'POST', url: topupUrl,
        payload: { ...topupBody, amount: '0.001' },
        headers: { authorization: `Bearer ${ownerToken}` } });
      assert.equal(badAmount.statusCode, 400);
      const ownerCheckout = await app.inject({ method: 'POST', url: topupUrl,
        payload: topupBody, headers: { authorization: `Bearer ${ownerToken}` } });
      assert.equal(ownerCheckout.statusCode, 201, ownerCheckout.body);
      assert.equal(ownerCheckout.json().data.orderId, checkout.orderId);
      const foreign = await app.inject({ method: 'POST', url: confirmUrl,
        payload: confirmation, headers: { authorization: `Bearer ${otherToken}` } });
      assert.equal(foreign.statusCode, 404, foreign.body);
      const ownerConfirmed = await app.inject({ method: 'POST', url: confirmUrl,
        payload: confirmation, headers: { authorization: `Bearer ${ownerToken}` } });
      assert.equal(ownerConfirmed.statusCode, 201, ownerConfirmed.body);
      assert.equal(ownerConfirmed.json().data.status, 'CAPTURED');
      const noSignature = await app.inject({ method: 'POST',
        url: '/api/v1/payments/webhooks/razorpay', payload: raw.toString(),
        headers: { 'content-type': 'application/json' } });
      assert.equal(noSignature.statusCode, 403, noSignature.body);
      const signed = await app.inject({ method: 'POST',
        url: '/api/v1/payments/webhooks/razorpay', payload: raw.toString(),
        headers: { 'content-type': 'application/json',
          'x-razorpay-signature': webhookSignature, 'x-razorpay-event-id': eventId } });
      assert.equal(signed.statusCode, 201, signed.body);
      assert.equal(signed.json().data.status, 'CAPTURED');
      const settleUrl=`/api/v1/payments/invoices/${invoiceId}/wallet-settle`;
      const invalidInvoiceId=await app.inject({method:'POST',
        url:'/api/v1/payments/invoices/not-a-uuid/wallet-settle',
        payload:{idempotencyKey:'bad-id'},
        headers:{authorization:`Bearer ${ownerToken}`}});
      assert.equal(invalidInvoiceId.statusCode,400,invalidInvoiceId.body);
      const invalidWalletAmount=await app.inject({method:'POST',url:settleUrl,
        payload:{idempotencyKey:'bad-amount',amount:'-1'},
        headers:{authorization:`Bearer ${ownerToken}`}});
      assert.equal(invalidWalletAmount.statusCode,400,invalidWalletAmount.body);
      const foreignSettle=await app.inject({method:'POST',url:settleUrl,
        payload:{idempotencyKey:'final'},
        headers:{authorization:`Bearer ${otherToken}`}});
      assert.equal(foreignSettle.statusCode,404,foreignSettle.body);
      const replaySettle=await app.inject({method:'POST',url:settleUrl,
        payload:{idempotencyKey:'final'},
        headers:{authorization:`Bearer ${ownerToken}`}});
      assert.equal(replaySettle.statusCode,201,replaySettle.body);
      assert.equal(replaySettle.json().data.idempotent,true);
    } finally { await app.close(); globalThis.fetch = originalFetch; }
  } finally { await prisma.onApplicationShutdown(); }
  console.log('PASS: test checkout, failed/captured webhook ordering, charging/reservation wallet settlement, held funds, concurrent debit and balanced ledger');
} finally { await owner.end(); }
