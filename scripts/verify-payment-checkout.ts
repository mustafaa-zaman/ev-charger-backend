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
await owner.query(`COMMENT ON DATABASE ${db} IS 'STOSHI_DISPOSABLE_PAYMENT_TEST'`);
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
  let paymentFetches = 0;
  const extraPaymentStatuses = new Map<string,string>();
  const invoiceOrders = new Map<string, { amount: number; paymentId: string }>();
  const invoiceExtraPayments = new Map<string,{orderId:string;amount:number}>();
  const invoicePaymentStatuses = new Map<string, string>();
  let ambiguousReceipt = '';
  let concurrentReceipt = '';
  let releaseConcurrentOrder: (() => void) | undefined;
  let enteredConcurrentOrder: (() => void) | undefined;
  const concurrentOrderGate = new Promise<void>(resolve => { releaseConcurrentOrder = resolve; });
  const concurrentOrderEntered = new Promise<void>(resolve => { enteredConcurrentOrder = resolve; });
  const transport = (async (url: string | URL | Request, options?: RequestInit) => {
    const path = String(url);
    if (path.endsWith('/orders') && options?.method === 'POST') {
      createCalls++;
      const body = JSON.parse(String(options.body));
      if (createCalls === 2) {
        ambiguousReceipt = body.receipt;
        throw new Error('Synthetic provider response loss');
      }
      if (createCalls === 3) {
        concurrentReceipt = body.receipt;
        enteredConcurrentOrder?.();
        await concurrentOrderGate;
      }
      const orderId = createCalls === 1 ? 'order_checkout123'
        : createCalls === 3 ? 'order_checkout125' : `order_invoice${createCalls}`;
      if (createCalls > 3) invoiceOrders.set(orderId,
        { amount: body.amount, paymentId: `pay_invoice${createCalls}` });
      return Response.json({ id: orderId, amount: body.amount,
        currency: body.currency, status: 'created' });
    }
    if (path.includes('/orders?') && options?.method === 'GET') {
      const receipt = new URL(path).searchParams.get('receipt');
      if (receipt === ambiguousReceipt) return Response.json({ items: [{
        id: 'order_checkout124', receipt, amount: 300, currency: 'INR',
        status: 'created' }] });
      if (receipt === concurrentReceipt) return Response.json({ items: [] });
      throw new Error('Unexpected provider receipt');
    }
    if (options?.method === 'GET' && path.includes('/orders/order_')) {
      const url=new URL(path);
      const orderId=url.pathname.split('/')[3]!;
      if(url.pathname.endsWith('/payments')) return Response.json({items:
        orderId==='order_checkout123' ? [
          {id:'pay_checkout123'},
          ...[...extraPaymentStatuses.keys()].map(id=>({id}))] : []});
      const amount=orderId==='order_checkout124'?300:orderId==='order_checkout123'
        ?1234:orderId==='order_checkout125'?400:invoiceOrders.get(orderId)?.amount;
      if(amount!==undefined) return Response.json({id:orderId,amount,
        currency:'INR',status:'created'});
    }
    if (path.endsWith('/payments/pay_checkout123')) {
      paymentFetches++;
      return Response.json({
      id: 'pay_checkout123', order_id: 'order_checkout123', amount: 1234,
      currency: 'INR', status: fetchedStatus });
    }
    const extraPaymentId=path.split('/').at(-1)!;
    if(extraPaymentStatuses.has(extraPaymentId)) return Response.json({
      id:extraPaymentId,order_id:'order_checkout123',amount:1234,
      currency:'INR',status:extraPaymentStatuses.get(extraPaymentId)});
    const invoicePayment = [...invoiceOrders.entries()].find(([, value]) =>
      path.endsWith(`/payments/${value.paymentId}`));
    if (invoicePayment) return Response.json({ id: invoicePayment[1].paymentId,
      order_id: invoicePayment[0], amount: invoicePayment[1].amount,
      currency: 'INR', status: invoicePaymentStatuses.get(invoicePayment[1].paymentId)
        ?? 'captured' });
    const invoiceExtraId=path.split('/').at(-1)!;
    const invoiceExtra=invoiceExtraPayments.get(invoiceExtraId);
    if(invoiceExtra) return Response.json({id:invoiceExtraId,
      order_id:invoiceExtra.orderId,amount:invoiceExtra.amount,
      currency:'INR',status:'captured'});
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
    const ambiguousRequest = { amount: '3.00', currency: 'INR',
      idempotencyKey: randomUUID() };
    await assert.rejects(workflow.createWalletTopup(userId, ambiguousRequest),
      (error:Error & {code?:string})=>error.code==='PAYMENT_ORDER_RECONCILIATION_REQUIRED');
    const pendingOrder = await owner.query(`SELECT id FROM provider_orders
      WHERE receipt=$1 AND status='CREATING'`,[ambiguousReceipt]);
    assert.equal(pendingOrder.rowCount,1);
    await owner.query(`UPDATE provider_orders SET created_at=now()-interval '1 minute',
      reconcile_after=now()-interval '1 minute'
      WHERE id=$1`,[pendingOrder.rows[0]?.id]);
    assert.deepEqual(await workflow.reconcileStaleOrders(),
      {inspected:1,unresolved:0,backlog:0,unallocated:0});
    assert.equal((await workflow.createWalletTopup(userId,ambiguousRequest)).orderId,
      'order_checkout124');
    assert.equal(createCalls,2,'Uncertain order must never be recreated');
    const concurrentRequest = { amount: '4.00', currency: 'INR',
      idempotencyKey: randomUUID() };
    const firstConcurrent = workflow.createWalletTopup(userId,concurrentRequest);
    await concurrentOrderEntered;
    await assert.rejects(workflow.createWalletTopup(userId,concurrentRequest),
      (error:Error & {code?:string})=>error.code==='PAYMENT_ORDER_RECONCILIATION_REQUIRED');
    releaseConcurrentOrder?.();
    assert.equal((await firstConcurrent).orderId,'order_checkout125');
    assert.equal((await workflow.createWalletTopup(userId,concurrentRequest)).orderId,
      'order_checkout125');
    assert.equal(createCalls,3,'Concurrent retries must share one provider order');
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
      {status:'RECEIVED',credited:false});
    const fetchesAfterFailure=paymentFetches;
    assert.deepEqual(await workflow.acceptWebhook(failedRaw,failedSignature,failedEventId),
      {status:'RECEIVED',credited:false});
    assert.equal(paymentFetches,fetchesAfterFailure,
      'Accepted webhook must not fetch provider in the request path');
    const competingWorkers=await Promise.all([
      workflow.processPendingWebhooks(),workflow.processPendingWebhooks()]);
    assert.equal(competingWorkers.reduce((n,result)=>n+result.inspected,0),1);
    assert.equal(competingWorkers.reduce((n,result)=>n+result.unresolved,0),0);
    const failureProof=await owner.query(`SELECT p.status,p.amount_captured::text AS captured,
      pi.status AS intent_status,
      (SELECT count(*)::int FROM payment_webhook_events WHERE provider_event_id=$2
        AND payload->>'customer_email' IS NOT NULL) AS sensitive_events
      FROM payments p JOIN payment_intents pi ON pi.id=p.payment_intent_id
      WHERE p.provider_payment_id=$1`,['pay_checkout123',failedEventId]);
    assert.deepEqual(failureProof.rows[0],{status:'FAILED',captured:'0.000000',
      intent_status:'AUTHORIZED',sensitive_events:0});
    const before = await owner.query('SELECT balance_cached::text AS balance FROM wallets WHERE user_id=$1',
      [userId]);
    assert.equal(before.rows[0]?.balance, '0.000000');
    fetchedStatus = 'authorized';
    assert.deepEqual(await workflow.confirmWalletTopup(userId, confirmation),
      { status: 'AUTHORIZED', credited: false });
    fetchedStatus = 'captured';
    const confirmed = await Promise.all([
      workflow.confirmWalletTopup(userId, confirmation),
      workflow.confirmWalletTopup(userId, confirmation),
    ]);
    assert.deepEqual(confirmed, [{ status: 'CAPTURED', credited: true },
      { status: 'CAPTURED', credited: true }]);
    // A delayed failed event cannot regress a provider-confirmed capture.
    assert.deepEqual(await workflow.acceptWebhook(failedRaw,failedSignature,
      'evt_checkout_failed_late'),{status:'RECEIVED',credited:false});
    assert.deepEqual(await workflow.processPendingWebhooks(),
      {inspected:1,unresolved:0});
    const proof = await owner.query(`SELECT w.balance_cached::text AS balance,
      (SELECT count(*)::int FROM wallet_transactions WHERE wallet_id=w.id AND status='POSTED') AS credits,
      (SELECT count(*)::int FROM payments WHERE user_id=w.user_id AND status='CAPTURED') AS captures,
      (SELECT count(*)::int FROM financial_ledger_entries WHERE user_id=w.user_id) AS ledger_entries
      FROM wallets w WHERE w.user_id=$1`, [userId]);
    assert.deepEqual(proof.rows[0], { balance: '12.340000', credits: 1,
      captures: 1, ledger_entries: 2 });
    // A second captured attempt is recorded as a liability, never a second top-up.
    extraPaymentStatuses.set('pay_checkoutextra','captured');
    const secondCapture=await workflow.confirmWalletTopup(userId,{
      ...confirmation,paymentId:'pay_checkoutextra',
      signature:createHmac('sha256',keySecret)
        .update('order_checkout123|pay_checkoutextra').digest('hex')});
    assert.deepEqual(secondCapture,{status:'RECONCILIATION_REQUIRED',credited:false});
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM payments
      WHERE provider_payment_id='pay_checkoutextra' AND status='CAPTURED'`)).rows[0]?.n,1);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM
      financial_ledger_entries WHERE account_code='CUSTOMER_PAYMENT_UNALLOCATED'
      AND payment_id=(SELECT id FROM payments
      WHERE provider_payment_id='pay_checkoutextra')`)).rows[0]?.n,1);
    assert.equal((await owner.query(`SELECT balance_cached::text AS n FROM wallets
      WHERE user_id=$1`,[userId])).rows[0]?.n,'12.340000');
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
    const longSettlementKey='f'.repeat(150);
    const final=await workflow.settleInvoiceFromWallet(userId,invoiceId,
      {idempotencyKey:longSettlementKey});
    assert.deepEqual(final,{invoiceId,amountApplied:'4.123456',
      status:'PAID',idempotent:false});
    assert.equal((await workflow.settleInvoiceFromWallet(userId,invoiceId,
      {idempotencyKey:longSettlementKey})).idempotent,true);
    const storedKey=await owner.query(`SELECT idempotency_key FROM wallet_transactions
      WHERE wallet_id=(SELECT id FROM wallets WHERE user_id=$1)
        AND direction='DEBIT' AND idempotency_key LIKE 'invoice:%'`,[userId]);
    assert.ok(storedKey.rows.some(row=>row.idempotency_key.length<=150));
    const settled=await owner.query(`SELECT w.balance_cached::text AS balance,i.status,
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=i.id) AS settlements,
      (SELECT count(*)::int FROM financial_ledger_entries WHERE user_id=w.user_id)
        AS ledger_entries
      FROM wallets w CROSS JOIN invoices i WHERE w.user_id=$1 AND i.id=$2`,
    [userId,invoiceId]);
    assert.deepEqual(settled.rows[0],{balance:'5.216544',status:'PAID',
      settlements:2,ledger_entries:8});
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
    const directSessionId=randomUUID(), directInvoiceId=randomUUID();
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,status,start_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP')`,
    [directSessionId,orgId,userId,stationId,deviceId,evseId,connectorId]);
    await owner.query(`INSERT INTO invoices(id,organization_id,user_id,charging_session_id,
      invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
      VALUES($1,$2,$3,$4,'FIN-DIRECT','INR',4,0,4,'ISSUED','{}',now())`,
    [directInvoiceId,orgId,userId,directSessionId]);
    const directInput={purpose:'CHARGING',invoiceId:directInvoiceId,
      amount:'2.00',currency:'INR',idempotencyKey:randomUUID()};
    await assert.rejects(workflow.createInvoiceCheckout(otherUserId,directInput),
      (error:Error & {code?:string})=>error.code==='INVOICE_NOT_FOUND');
    await assert.rejects(workflow.createInvoiceCheckout(userId,
      {...directInput,purpose:'RESERVATION'}),
      (error:Error & {code?:string})=>error.code==='INVOICE_NOT_PAYABLE');
    await assert.rejects(workflow.createInvoiceCheckout(userId,
      {...directInput,amount:'4.01'}),
      (error:Error & {code?:string})=>error.code==='INVALID_SETTLEMENT_AMOUNT');
    await assert.rejects(workflow.createInvoiceCheckout(userId,
      {...directInput,amount:'2.001'}),
      (error:Error & {code?:string})=>error.code==='PAYMENT_ROUNDING_APPROVAL_REQUIRED');
    const directCreateCalls=createCalls;
    const directConcurrent=await Promise.allSettled([
      workflow.createInvoiceCheckout(userId,directInput),
      workflow.createInvoiceCheckout(userId,directInput)]);
    assert.equal(createCalls,directCreateCalls+1,
      'Concurrent invoice retries must create only one provider order');
    for(const result of directConcurrent) if(result.status==='rejected')
      assert.equal(result.reason.code,'PAYMENT_ORDER_RECONCILIATION_REQUIRED');
    const firstDirect=await workflow.createInvoiceCheckout(userId,directInput);
    for(const result of directConcurrent) if(result.status==='fulfilled')
      assert.deepEqual(result.value,firstDirect);
    await assert.rejects(workflow.createInvoiceCheckout(userId,
      {...directInput,idempotencyKey:randomUUID()}),
      (error:Error & {code?:string})=>error.code==='PAYMENT_INVOICE_PENDING');
    const firstDirectPayment=invoiceOrders.get(firstDirect.orderId)!;
    const firstDirectSignature=createHmac('sha256',keySecret)
      .update(`${firstDirect.orderId}|${firstDirectPayment.paymentId}`).digest('hex');
    const firstDirectConfirm={intentId:firstDirect.intentId,
      paymentId:firstDirectPayment.paymentId,signature:firstDirectSignature};
    await assert.rejects(workflow.confirmPayment(otherUserId,firstDirectConfirm),
      (error:Error & {code?:string})=>error.code==='PAYMENT_ORDER_NOT_FOUND');
    const directConfirm=await Promise.all([
      workflow.confirmPayment(userId,firstDirectConfirm),
      workflow.confirmPayment(userId,firstDirectConfirm)]);
    assert.deepEqual(directConfirm,[{status:'CAPTURED',credited:false,settled:true},
      {status:'CAPTURED',credited:false,settled:true}]);
    const secondDirect=await workflow.createInvoiceCheckout(userId,
      {...directInput,amount:undefined,idempotencyKey:randomUUID()});
    assert.equal(secondDirect.amountMinor,200);
    const secondDirectPayment=invoiceOrders.get(secondDirect.orderId)!;
    assert.deepEqual(await workflow.confirmPayment(userId,{
      intentId:secondDirect.intentId,paymentId:secondDirectPayment.paymentId,
      signature:createHmac('sha256',keySecret).update(
        `${secondDirect.orderId}|${secondDirectPayment.paymentId}`).digest('hex')}),
    {status:'CAPTURED',credited:false,settled:true});
    const directProof=await owner.query(`SELECT i.status,
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=i.id) AS settlements,
      (SELECT COALESCE(sum(amount_applied),0)::text FROM invoice_settlements
        WHERE invoice_id=i.id) AS applied,
      (SELECT count(*)::int FROM financial_ledger_entries e
        JOIN payments p ON p.id=e.payment_id JOIN payment_intents pi
        ON pi.id=p.payment_intent_id WHERE pi.invoice_id=i.id) AS ledger_entries
      FROM invoices i WHERE i.id=$1`,[directInvoiceId]);
    assert.deepEqual(directProof.rows[0],{status:'PAID',settlements:2,
      applied:'4.000000',ledger_entries:4});
    const paidRetry=await workflow.createInvoiceCheckout(userId,directInput);
    assert.equal(paidRetry.orderId,firstDirect.orderId);
    assert.equal(paidRetry.status,'PAID');
    invoiceExtraPayments.set('pay_invoiceextra',{
      orderId:firstDirect.orderId,amount:firstDirectPayment.amount});
    assert.deepEqual(await workflow.confirmPayment(userId,{
      intentId:firstDirect.intentId,paymentId:'pay_invoiceextra',
      signature:createHmac('sha256',keySecret)
        .update(`${firstDirect.orderId}|pay_invoiceextra`).digest('hex')}),
    {status:'RECONCILIATION_REQUIRED',credited:false,settled:false});
    const extraInvoiceProof=await owner.query(`SELECT
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=$1) AS settlements,
      (SELECT count(*)::int FROM financial_ledger_entries WHERE payment_id=
        (SELECT id FROM payments WHERE provider_payment_id='pay_invoiceextra')
        AND account_code='CUSTOMER_PAYMENT_UNALLOCATED') AS unallocated`,
    [directInvoiceId]);
    assert.deepEqual(extraInvoiceProof.rows[0],{settlements:2,unallocated:1});
    const directReservationId=randomUUID(),directReservationInvoice=randomUUID();
    await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,reservation_code,status,starts_at,ends_at,
      policy_snapshot,reservation_fee,currency)
      VALUES($1,$2,$3,$4,$5,$6,$7,'FIN-RES-DIRECT','COMPLETED',
        now()-interval '2 hours',now()-interval '1 hour','{}',1,'INR')`,
    [directReservationId,orgId,userId,stationId,deviceId,evseId,connectorId]);
    await owner.query(`INSERT INTO invoices(id,organization_id,user_id,reservation_id,
      invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
      VALUES($1,$2,$3,$4,'FIN-RES-DIRECT-INV','INR',1,0,1,'ISSUED','{}',now())`,
    [directReservationInvoice,orgId,userId,directReservationId]);
    const reservationOrder=await workflow.createInvoiceCheckout(userId,
      {purpose:'RESERVATION',invoiceId:directReservationInvoice,currency:'INR',
        idempotencyKey:randomUUID()});
    const reservationPayment=invoiceOrders.get(reservationOrder.orderId)!;
    const reservationRaw=Buffer.from(JSON.stringify({event:'payment.captured',
      payload:{payment:{entity:{id:reservationPayment.paymentId}}}}));
    const reservationSignature=createHmac('sha256','disposable-webhook-key')
      .update(reservationRaw).digest('hex');
    assert.deepEqual(await workflow.acceptWebhook(reservationRaw,reservationSignature,
      'evt_reservation_direct'),{status:'RECEIVED',credited:false});
    assert.deepEqual(await workflow.acceptWebhook(reservationRaw,reservationSignature,
      'evt_reservation_direct'),{status:'RECEIVED',credited:false});
    assert.deepEqual(await workflow.processPendingWebhooks(),
      {inspected:1,unresolved:0});
    assert.equal((await owner.query(`SELECT status FROM invoices WHERE id=$1`,
      [directReservationInvoice])).rows[0]?.status,'PAID');
    const failureSessionId=randomUUID(),failureInvoiceId=randomUUID();
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,status,start_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP')`,
    [failureSessionId,orgId,userId,stationId,deviceId,evseId,connectorId]);
    await owner.query(`INSERT INTO invoices(id,organization_id,user_id,charging_session_id,
      invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
      VALUES($1,$2,$3,$4,'FIN-FAIL-THEN-CAPTURE','INR',1,0,1,'ISSUED','{}',now())`,
    [failureInvoiceId,orgId,userId,failureSessionId]);
    const failureOrder=await workflow.createInvoiceCheckout(userId,
      {purpose:'CHARGING',invoiceId:failureInvoiceId,currency:'INR',
        idempotencyKey:randomUUID()});
    const failurePayment=invoiceOrders.get(failureOrder.orderId)!;
    const failureConfirmation={intentId:failureOrder.intentId,
      paymentId:failurePayment.paymentId,signature:createHmac('sha256',keySecret)
        .update(`${failureOrder.orderId}|${failurePayment.paymentId}`).digest('hex')};
    invoicePaymentStatuses.set(failurePayment.paymentId,'failed');
    assert.deepEqual(await workflow.confirmPayment(userId,failureConfirmation),
      {status:'FAILED',credited:false});
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoice_settlements
      WHERE invoice_id=$1`,[failureInvoiceId])).rows[0]?.n,0);
    invoicePaymentStatuses.set(failurePayment.paymentId,'captured');
    assert.deepEqual(await workflow.confirmPayment(userId,failureConfirmation),
      {status:'CAPTURED',credited:false,settled:true});
    const shrinkSessionId=randomUUID(),shrinkInvoiceId=randomUUID();
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,status,start_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP')`,
    [shrinkSessionId,orgId,userId,stationId,deviceId,evseId,connectorId]);
    await owner.query(`INSERT INTO invoices(id,organization_id,user_id,charging_session_id,
      invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
      VALUES($1,$2,$3,$4,'FIN-SHRINK','INR',2,0,2,'ISSUED','{}',now())`,
    [shrinkInvoiceId,orgId,userId,shrinkSessionId]);
    const shrinkOrder=await workflow.createInvoiceCheckout(userId,
      {purpose:'CHARGING',invoiceId:shrinkInvoiceId,currency:'INR',
        idempotencyKey:randomUUID()});
    await owner.query(`INSERT INTO credit_notes(id,invoice_id,credit_note_number,amount,
      currency,reason,issued_at) VALUES($1,$2,'FIN-SHRINK-NOTE',1,'INR',
      'Disposable fixture',now())`,[randomUUID(),shrinkInvoiceId]);
    const shrinkPayment=invoiceOrders.get(shrinkOrder.orderId)!;
    const shrinkConfirm={intentId:shrinkOrder.intentId,paymentId:shrinkPayment.paymentId,
      signature:createHmac('sha256',keySecret)
        .update(`${shrinkOrder.orderId}|${shrinkPayment.paymentId}`).digest('hex')};
    assert.deepEqual(await workflow.confirmPayment(userId,shrinkConfirm),
      {status:'RECONCILIATION_REQUIRED',credited:false,settled:false});
    assert.deepEqual(await workflow.confirmPayment(userId,shrinkConfirm),
      {status:'RECONCILIATION_REQUIRED',credited:false,settled:false});
    const shrinkProof=await owner.query(`SELECT i.status,
      (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=i.id) AS settlements,
      (SELECT count(*)::int FROM financial_ledger_entries e JOIN payments p
        ON p.id=e.payment_id JOIN payment_intents pi ON pi.id=p.payment_intent_id
        WHERE pi.invoice_id=i.id) AS ledger_entries
      FROM invoices i WHERE i.id=$1`,[shrinkInvoiceId]);
    assert.deepEqual(shrinkProof.rows[0],{status:'ISSUED',settlements:0,
      ledger_entries:2});
    const nonCentSession=randomUUID(),nonCentInvoice=randomUUID();
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,status,start_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP')`,
    [nonCentSession,orgId,userId,stationId,deviceId,evseId,connectorId]);
    await owner.query(`INSERT INTO invoices(id,organization_id,user_id,charging_session_id,
      invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
      VALUES($1,$2,$3,$4,'FIN-NONCENT','INR',1.001,0,1.001,'ISSUED','{}',now())`,
    [nonCentInvoice,orgId,userId,nonCentSession]);
    await assert.rejects(workflow.createInvoiceCheckout(userId,
      {...directInput,invoiceId:nonCentInvoice,amount:undefined,
        idempotencyKey:randomUUID()}),
      (error:Error & {code?:string})=>error.code==='PAYMENT_ROUNDING_APPROVAL_REQUIRED');
    const httpSessionId=randomUUID(),httpInvoiceId=randomUUID();
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,status,start_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP')`,
    [httpSessionId,orgId,userId,stationId,deviceId,evseId,connectorId]);
    await owner.query(`INSERT INTO invoices(id,organization_id,user_id,charging_session_id,
      invoice_number,currency,subtotal,tax_total,grand_total,status,billing_snapshot,issued_at)
      VALUES($1,$2,$3,$4,'FIN-HTTP','INR',1,0,1,'ISSUED','{}',now())`,
    [httpInvoiceId,orgId,userId,httpSessionId]);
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
      { status: 'RECEIVED', credited: false });
    const fetchesAfterCapture=paymentFetches;
    assert.deepEqual(await workflow.acceptWebhook(raw, webhookSignature, eventId),
      { status: 'RECEIVED', credited: false });
    assert.equal(paymentFetches,fetchesAfterCapture,
      'Accepted captured webhook should not fetch provider in request path');
    assert.deepEqual(await workflow.processPendingWebhooks(),
      {inspected:1,unresolved:0});
    const fetchesAfterProcessing=paymentFetches;
    const conflictingRaw=Buffer.from(JSON.stringify({event:'payment.captured',
      payload:{payment:{entity:{id:'pay_conflicting'}}}}));
    const conflictingSignature=createHmac('sha256','disposable-webhook-key')
      .update(conflictingRaw).digest('hex');
    await assert.rejects(workflow.acceptWebhook(conflictingRaw,
      conflictingSignature,eventId),
    (error:Error & {code?:string})=>error.code==='PAYMENT_WEBHOOK_CONFLICT');
    assert.equal(paymentFetches,fetchesAfterProcessing);
    await owner.query(`INSERT INTO payment_webhook_events(id,provider,provider_event_id,
      event_type,payload,signature_verified,processing_status,received_at)
      VALUES($1,'RAZORPAY','evt_recover_received','payment.captured',$2,true,'RECEIVED',now())`,
    [randomUUID(),JSON.stringify({paymentId:'pay_checkout123'})]);
    assert.deepEqual(await workflow.acceptWebhook(raw,webhookSignature,
      'evt_recover_received'),{status:'RECEIVED',credited:false});
    assert.deepEqual(await workflow.processPendingWebhooks(),
      {inspected:1,unresolved:0});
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
      const invoiceBody={purpose:'CHARGING',invoiceId:httpInvoiceId,currency:'INR',
        idempotencyKey:randomUUID()};
      const foreignInvoice=await app.inject({method:'POST',url:topupUrl,
        payload:invoiceBody,headers:{authorization:`Bearer ${otherToken}`}});
      assert.equal(foreignInvoice.statusCode,404,foreignInvoice.body);
      const invalidInvoice=await app.inject({method:'POST',url:topupUrl,
        payload:{...invoiceBody,invoiceId:'not-a-uuid'},
        headers:{authorization:`Bearer ${ownerToken}`}});
      assert.equal(invalidInvoice.statusCode,400,invalidInvoice.body);
      const ownerInvoice=await app.inject({method:'POST',url:topupUrl,
        payload:invoiceBody,headers:{authorization:`Bearer ${ownerToken}`}});
      assert.equal(ownerInvoice.statusCode,201,ownerInvoice.body);
      assert.equal(ownerInvoice.json().data.amountMinor,100);
      const invoiceOrderId=ownerInvoice.json().data.orderId as string;
      const invoicePaymentId=invoiceOrders.get(invoiceOrderId)!.paymentId;
      const invoiceConfirmation={intentId:ownerInvoice.json().data.intentId as string,
        paymentId:invoicePaymentId,signature:createHmac('sha256',keySecret)
          .update(`${invoiceOrderId}|${invoicePaymentId}`).digest('hex')};
      const foreignInvoiceConfirm=await app.inject({method:'POST',url:confirmUrl,
        payload:invoiceConfirmation,headers:{authorization:`Bearer ${otherToken}`}});
      assert.equal(foreignInvoiceConfirm.statusCode,404,foreignInvoiceConfirm.body);
      const ownerInvoiceConfirm=await app.inject({method:'POST',url:confirmUrl,
        payload:invoiceConfirmation,headers:{authorization:`Bearer ${ownerToken}`}});
      assert.equal(ownerInvoiceConfirm.statusCode,201,ownerInvoiceConfirm.body);
      assert.equal(ownerInvoiceConfirm.json().data.settled,true);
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
      assert.equal(signed.json().data.status, 'RECEIVED');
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
        payload:{idempotencyKey:longSettlementKey},
        headers:{authorization:`Bearer ${otherToken}`}});
      assert.equal(foreignSettle.statusCode,404,foreignSettle.body);
      const replaySettle=await app.inject({method:'POST',url:settleUrl,
        payload:{idempotencyKey:longSettlementKey},
        headers:{authorization:`Bearer ${ownerToken}`}});
      assert.equal(replaySettle.statusCode,201,replaySettle.body);
      assert.equal(replaySettle.json().data.idempotent,true);
    } finally { await app.close(); globalThis.fetch = originalFetch; }
    await owner.query(`COMMENT ON DATABASE ${db} IS NULL`);
    await assert.rejects(workflow.assertDisposableDatabase(),
      /marked disposable database/);
    await owner.query(`COMMENT ON DATABASE ${db} IS 'STOSHI_DISPOSABLE_PAYMENT_TEST'`);
    // Failed due orders must back off so a later healthy order is not starved
    // by the bounded, multi-instance claim batch.
    await owner.query(`UPDATE provider_orders SET reconcile_after=now()+interval '1 hour'`);
    const fairIntent=checkout.intentId;
    for(let attempt=100;attempt<113;attempt++) await owner.query(`
      INSERT INTO provider_orders(id,payment_intent_id,user_id,provider,
        attempt_number,receipt,amount_minor,currency,status,reconcile_after)
      VALUES($1,$2,$3,'RAZORPAY',$4,$5,1234,'INR','CREATING',
        now()-interval '2 minutes')`,
    [randomUUID(),fairIntent,userId,attempt,`stfair${attempt}`]);
    await owner.query(`UPDATE provider_orders SET reconcile_after=now()-interval '1 minute'
      WHERE provider_order_id='order_checkout125'`);
    const firstBatch=await workflow.reconcileStaleOrders();
    assert.equal(firstBatch.inspected,12);
    assert.equal(firstBatch.unresolved,12);
    const secondBatch=await workflow.reconcileStaleOrders();
    assert.equal(secondBatch.inspected,2);
    assert.equal(secondBatch.unresolved,1);
    assert.equal((await owner.query(`SELECT reconcile_attempts,reconcile_error_code
      FROM provider_orders WHERE provider_order_id='order_checkout125'`))
      .rows[0]?.reconcile_error_code,null);
  } finally { await prisma.onApplicationShutdown(); }
  console.log('PASS: test checkout, failed/captured webhook ordering, charging/reservation wallet settlement, held funds, concurrent debit and balanced ledger');
} finally { await owner.end(); }
