// Real database integration against a migrated disposable DB. No external hardware or payments.
import 'dotenv/config';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { Test } from '@nestjs/testing';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Prisma } from '../src/generated/prisma/client.js';

if (!/^ev_charger_charging_verify(?:_[a-z0-9]+)?$/.test(process.env.DB_VERIFY_DATABASE ?? '')) {
  throw new Error('Use the disposable charging verification database');
}
const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl = new URL(process.env.DATABASE_URL!);
ownerUrl.pathname = appUrl.pathname = `/${process.env.DB_VERIFY_DATABASE}`;
const owner = new pg.Client({ connectionString: ownerUrl.toString() });
await owner.connect();
try {
  await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
  await owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ev_charger_app');
  const ids = {
    org: randomUUID(), user: randomUUID(), station: randomUUID(), device: randomUUID(),
    evse: randomUUID(), connector: randomUUID(), authorization: randomUUID(), session: randomUUID(),
  };
  await owner.query(`INSERT INTO users(id,first_name,email,status)
    VALUES ($1,'Synthetic Charger Customer','charge-verify@example.test','ACTIVE')`,[ids.user]);
  await owner.query(`INSERT INTO organizations(id,name,slug,country_code,default_currency,default_timezone,status)
    VALUES ($1,'Charging Fixture','charging-evidence-fixture','IN','INR','Asia/Kolkata','ACTIVE')`,[ids.org]);
  await owner.query(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,country_code,latitude,longitude,timezone,status,opening_type,is_public)
    VALUES ($1,$2,'Fixture Station','charging-evidence-station','Fixture St','Delhi','IN',28.6,77.2,'Asia/Kolkata','ACTIVE','24_HOURS',true)`,
    [ids.station,ids.org]);
  await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,protocol_version,charge_point_identity,connection_status)
    VALUES ($1,$2,$3,'1.6J','charging-evidence-device','CONNECTED')`,[ids.device,ids.org,ids.station]);
  await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,evse_uid,evse_numeric_id,status)
    VALUES ($1,$2,$3,$4,'charging-evse',1,'UNKNOWN')`,[ids.evse,ids.org,ids.station,ids.device]);
  await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,evse_id,connector_number,connector_standard,power_type,current_status)
    VALUES ($1,$2,$3,$4,$5,1,'IEC_62196_T2','AC_3_PHASE','UNKNOWN')`,
    [ids.connector,ids.org,ids.station,ids.device,ids.evse]);
  await owner.query(`INSERT INTO charging_authorizations(
    id,user_id,organization_id,station_id,charging_device_id,evse_id,connector_id,
    authorization_method,status,authorized_at,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,'APP','AUTHORIZED',now()-interval '1 minute',now()+interval '1 hour')`,
    [ids.authorization,ids.user,ids.org,ids.station,ids.device,ids.evse,ids.connector]);
  await owner.query(`INSERT INTO charging_sessions(
    id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,
    authorization_id,status,start_source)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'START_REQUESTED','APP')`,
    [ids.session,ids.org,ids.user,ids.station,ids.device,ids.evse,ids.connector,ids.authorization]);
  process.env.DATABASE_URL = appUrl.toString();
  process.env.AUTH_SIGNING_KEY_BASE64 = randomBytes(32).toString('base64');
  process.env.OTP_HASH_KEY_BASE64 = randomBytes(32).toString('base64');
  const [{ PrismaService },{ ChargingEvidenceStore },{ SimulatorAdapter },
    {OcppAdmissionState},{hashChargerPassword}] = await Promise.all([
    import('../dist/database/prisma.service.js'),
    import('../dist/modules/charging/charging-evidence.store.js'),
    import('../dist/modules/charging/simulator.adapter.js'),
    import('../dist/modules/ocpp/ocpp-admission-state.js'),
    import('../dist/modules/ocpp/charger-password.js'),
  ]);
  const prisma = new PrismaService();
  const admission=new OcppAdmissionState();
  const admissionCredentialId=randomUUID();
  await owner.query(`INSERT INTO charger_credentials(id,charging_device_id,
    credential_type,secret_reference,valid_from)
    VALUES($1,$2,'BASIC_AUTH',$3,now()-interval '1 minute')`,
  [admissionCredentialId,ids.device,await hashChargerPassword('charging-evidence-fixture')]);
  await owner.query(`INSERT INTO ocpp_connection_leases(charging_device_id,owner_id,epoch,expires_at)
    VALUES($1,$2,1,now()+interval '15 minutes')`,[ids.device,randomUUID()]);
  admission.bind(ids.device,admissionCredentialId,1n);
  try {
    const store = new ChargingEvidenceStore(prisma);
    const port = {
      organizationId:ids.org,stationId:ids.station,deviceId:ids.device,
      evseId:ids.evse,connectorId:ids.connector,
    };
    const simulator = new SimulatorAdapter((evidence) => store.ingest(evidence));
    assert.deepEqual((await simulator.capabilities(port)).pauseResume,false);
    const beginAck = await simulator.start({
      sessionId:ids.session,authorizationId:ids.authorization,commandId:randomUUID(),
      idempotencyKey:'verified-start',port,
    });
    assert.equal(beginAck.outcome,'ACCEPTED');
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',[ids.session])).rows[0].status,
      'START_REQUESTED'); // An ACK never proves charging.
    const transaction = await simulator.begin(port,100n);
    const started = await owner.query('SELECT status,protocol_transaction_id FROM charging_sessions WHERE id=$1',[ids.session]);
    assert.equal(started.rows[0].status,'CHARGING');
    assert.equal(started.rows[0].protocol_transaction_id,transaction);
    await simulator.meter(port,1100n);
    await assert.rejects(simulator.meter(port,900n),/Meter cannot decrease/);
    // Feature-gated user stop is one database transaction and requires a
    // pre-existing physically active session, verified capability and owner.
    await owner.query(`UPDATE charging_devices
      SET commissioned_at=now(), security_profile=2,protocol_version='2.0.1' WHERE id=$1`,[ids.device]);
    await owner.query(`INSERT INTO charger_capabilities(
      id,charging_device_id,capability_key,is_supported,verified_at)
      VALUES ($1,$2,'remoteStop',true,now())`,[randomUUID(),ids.device]);
    process.env.OCPP_COMMAND_WORKER_ENABLED='true';
    const { OcppCustomerStopService } =
      await import('../dist/modules/ocpp/ocpp-customer-stop.service.js');
    const userStops=new OcppCustomerStopService(prisma);
    const requested=await userStops.requestStop(ids.user,ids.session,'user-stop-verified-123');
    assert.equal(requested.status,'STOP_REQUESTED');
    assert.deepEqual(await userStops.requestStop(ids.user,ids.session,'user-stop-verified-123'),
      requested);
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM charger_commands
      WHERE charging_session_id=$1`,[ids.session])).rows[0].count,1);
    await assert.rejects(userStops.requestStop(randomUUID(),ids.session,'different-user-123'));
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [ids.session])).rows[0].status,'STOP_REQUESTED');
    await owner.query(`UPDATE charger_commands SET status='REJECTED',
      error_code='CHARGER_REJECTED' WHERE id=$1`,[requested.commandId]);
    const { ChargingReconciliationService: RejectRecovery } =
      await import('../dist/modules/charging/charging-reconciliation.service.js');
    const rejected=new RejectRecovery(prisma);
    assert.equal(await rejected.reconcileRejected(),1);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [ids.session])).rows[0].status,'CHARGING');
    const retry=await userStops.requestStop(ids.user,ids.session,'retry-stop-after-rejection-123');
    assert.equal(retry.status,'STOP_REQUESTED');
    assert.equal(await rejected.reconcileRejected(),0); // older rejection cannot unwind newer retry.
    const { OcppCommandOutbox: StopOutbox } =
      await import('../dist/modules/ocpp/ocpp-command-outbox.service.js');
    const stopOutbox=new StopOutbox(prisma,{} as never,{} as never);
    await owner.query("UPDATE charger_commands SET expires_at=now()-interval '5 minutes' WHERE id=$1",
      [retry.commandId]);
    assert.equal(await stopOutbox.reconcileExpired(),1);
    await owner.query("UPDATE charger_commands SET sent_at=now() WHERE id=$1",[retry.commandId]);
    assert.equal(await rejected.reconcileRejected(),0);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [ids.session])).rows[0].status,'STOP_REQUESTED');
    await owner.query("UPDATE charger_commands SET sent_at=NULL WHERE id=$1",[retry.commandId]);
    await owner.query("UPDATE charger_commands SET error_code='COMMAND_OUTCOME_UNKNOWN' WHERE id=$1",
      [retry.commandId]);
    assert.equal(await rejected.reconcileRejected(),0);
    await owner.query("UPDATE charger_commands SET error_code='EXPIRED_BEFORE_SEND' WHERE id=$1",
      [retry.commandId]);
    assert.equal((await Promise.all([rejected.reconcileRejected(),
      new RejectRecovery(prisma).reconcileRejected()])).reduce((a,b)=>a+b),1);
    assert.deepEqual((await owner.query(
      'SELECT status,stopped_at,protocol_transaction_id FROM charging_sessions WHERE id=$1',
      [ids.session])).rows[0],{status:'CHARGING',stopped_at:null,protocol_transaction_id:transaction});
    assert.equal((await owner.query('SELECT status FROM evses WHERE id=$1',[ids.evse]))
      .rows[0].status,'CHARGING');
    assert.deepEqual((await owner.query(
      'SELECT status,error_code,sent_at FROM charger_commands WHERE id=$1',
      [retry.commandId])).rows[0],{status:'UNKNOWN',error_code:'EXPIRED_BEFORE_SEND',sent_at:null});
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_RESOLVED'`,
      [retry.commandId])).rows[0].count,1);
    assert.equal(await rejected.reconcileRejected(),0);
    const nextStop=await userStops.requestStop(ids.user,ids.session,'retry-after-unsent-stop-123');
    assert.notEqual(nextStop.commandId,retry.commandId);
    assert.equal(await rejected.reconcileRejected(),0);
    await owner.query(`UPDATE charger_commands SET status='REJECTED',
      error_code='COMMAND_PRECONDITION_CHANGED',sent_at=now() WHERE id=$1`,[nextStop.commandId]);
    assert.equal(await rejected.reconcileRejected(),0);
    await owner.query('UPDATE charger_commands SET sent_at=NULL WHERE id=$1',[nextStop.commandId]);
    assert.equal(await rejected.reconcileRejected(),1);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [ids.session])).rows[0].status,'CHARGING');
    const finalStop=await userStops.requestStop(ids.user,ids.session,'retry-after-stop-precondition');
    process.env.OCPP_COMMAND_WORKER_ENABLED='false';
    const stopAck = await simulator.stop({
      commandId:randomUUID(),sessionId:ids.session,protocolTransactionId:transaction,
      idempotencyKey:'verified-stop',port,
    });
    assert.equal(stopAck.outcome,'ACCEPTED');
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',[ids.session])).rows[0].status,
      'STOP_REQUESTED'); // ACK alone cannot finish physical charging.
    await owner.query("UPDATE charger_commands SET expires_at=now()-interval '5 minutes' WHERE id=$1",
      [finalStop.commandId]);
    assert.equal(await stopOutbox.reconcileExpired(),1);
    await simulator.finish(port,2350n,'EVDisconnected');
    const { OcppOperationsService } = await import('../dist/modules/ocpp/ocpp-operations.service.js');
    const operations=new OcppOperationsService(prisma);
    const beforeResolution=await operations.snapshot();
    assert.equal(beforeResolution.unknownCommands,1);
    await Promise.all([rejected.resolveCompletedStopAlerts(),
      new RejectRecovery(prisma).resolveCompletedStopAlerts()]);
    const afterResolution=await operations.snapshot();
    assert.equal(afterResolution.unknownCommands,0);
    assert.equal(afterResolution.reconciliationBacklog,beforeResolution.reconciliationBacklog-1);
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_RESOLVED'`,
      [finalStop.commandId])).rows[0].count,1);
    assert.equal((await owner.query('SELECT status FROM charger_commands WHERE id=$1',
      [finalStop.commandId])).rows[0].status,'UNKNOWN');
    const historicalStop=randomUUID();
    await owner.query(`INSERT INTO charger_commands(id,organization_id,charging_device_id,
      charging_session_id,command_type,protocol_version,command_payload,status,
      idempotency_key,requested_at,sent_at,error_code)
      VALUES($1,$2,$3,$4,'REMOTE_STOP','1.6J',$5::jsonb,'UNKNOWN',$6,
        now()-interval '2 minutes',now()-interval '1 minute','COMMAND_OUTCOME_UNKNOWN')`,
    [historicalStop,ids.org,ids.device,ids.session,
      JSON.stringify({protocolTransactionId:transaction}),`historical-stop-${historicalStop}`]);
    const stopAlertIds=[] as string[];
    for(const reason of ['COMMAND_TIMEOUT','CONNECTION_LOST']){
      const alert=(await owner.query(`INSERT INTO outbox_events(id,aggregate_type,
        aggregate_id,event_type,payload,occurred_at) VALUES(gen_random_uuid(),
          'CHARGER_COMMAND',$1,'OCPP_COMMAND_RECONCILIATION_REQUIRED',$2::jsonb,now())
        RETURNING id`,[historicalStop,JSON.stringify({reason})])).rows[0].id as string;
      stopAlertIds.push(alert);
    }
    assert.equal((await operations.snapshot()).unknownCommands,1);
    await Promise.all([rejected.resolveCompletedStopAlerts(),
      new RejectRecovery(prisma).resolveCompletedStopAlerts()]);
    assert.equal((await operations.snapshot()).unknownCommands,0);
    const closed=(await owner.query(`SELECT payload->>'alertId' AS id FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_RESOLVED'`,
    [historicalStop])).rows.map((row:{id:string})=>row.id);
    assert.deepEqual(new Set(closed),new Set(stopAlertIds));
    assert.equal((await owner.query(`SELECT status FROM charger_commands WHERE id=$1`,
      [historicalStop])).rows[0].status,'UNKNOWN');
    const final = (await owner.query(`SELECT status,energy_kwh::text AS energy,protocol_transaction_id,
      start_meter_wh::text AS initial,end_meter_wh::text AS final
      FROM charging_sessions WHERE id=$1`,[ids.session])).rows[0];
    assert.equal(final.status,'COMPLETED');
    assert.equal(Number(final.energy),2.25);
    assert.equal(Number(final.initial),100);
    assert.equal(Number(final.final),2350);
    assert.equal((await owner.query('SELECT count(*)::int AS count FROM meter_values WHERE charging_session_id=$1',
      [ids.session])).rows[0].count,3);
    assert.equal((await owner.query('SELECT count(*)::int AS count FROM charging_session_events WHERE charging_session_id=$1',
      [ids.session])).rows[0].count,10);
    assert.equal((await owner.query('SELECT count(*)::int AS count FROM payments')).rows[0].count,0);
    // The physical outcome can be quoted and invoiced as a DRAFT without
    // representing any provider payment as captured or legally issued.
    const approvedSnapshot={version:1,legal:{supplierName:'Synthetic Test Operator'},
      components:[{type:'ENERGY',unit:'KWH',stepSizeWh:1,pricePerUnit:'7.000000',
        taxRateFraction:'0',taxInclusive:false}]};
    await owner.query(`INSERT INTO session_tariff_snapshots(
      id,organization_id,charging_session_id,currency,snapshot,calculated_at)
      VALUES ($1,$2,$3,'INR',$4::jsonb,now())`,
      [randomUUID(),ids.org,ids.session,JSON.stringify(approvedSnapshot)]);
    const { ChargingDraftInvoiceService }=await import('../dist/modules/charging/charging-draft-invoice.service.js');
    const invoices=new ChargingDraftInvoiceService(prisma);
    const draft=await invoices.prepare(ids.session);
    assert.equal(draft.amount,'15.750000');
    assert.equal(draft.currency,'INR');
    assert.deepEqual(await invoices.prepare(ids.session),draft);
    const draftRows=await owner.query(`SELECT id,status,grand_total::text AS total
      FROM invoices WHERE charging_session_id=$1`,[ids.session]);
    assert.equal(draftRows.rows.length,1);
    assert.equal(draftRows.rows[0].status,'DRAFT');
    assert.equal(Number(draftRows.rows[0].total),15.75);
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM invoice_items
      WHERE invoice_id=$1`,[draft.invoiceId])).rows[0].count,1);
    const draftItem=(await owner.query(`SELECT id,quantity::text AS quantity FROM invoice_items
      WHERE invoice_id=$1`,[draft.invoiceId])).rows[0];
    await owner.query(`UPDATE invoice_items SET quantity=quantity+1 WHERE id=$1`,[draftItem.id]);
    await assert.rejects(invoices.prepare(ids.session),
      /Existing draft invoice conflicts with verified meter or tariff evidence/);
    await owner.query(`UPDATE invoice_items SET quantity=$2 WHERE id=$1`,
      [draftItem.id,draftItem.quantity]);
    assert.deepEqual(await invoices.prepare(ids.session),draft);
    assert.equal((await owner.query('SELECT count(*)::int AS count FROM payments')).rows[0].count,0);
    console.log('PASS idempotent draft billing from immutable snapshots without money movement');
    console.log('PASS simulator physical lifecycle persisted with financial separation');
    // Internal, opt-in remote command outbox never bypasses authorization or
    // the physical evidence state machine. No hardware or payment is contacted.
    const token='outbox-test-token';
    const tokenHash=createHash('sha256').update(token).digest('hex');
    const tokenId=randomUUID(), authId=randomUUID(), commandSession=randomUUID();
    await owner.query(`UPDATE charging_devices SET commissioned_at=now(),security_profile=2,
      protocol_version='1.6J',last_heartbeat_at=now(),last_connected_at=now()-interval '10 seconds',
      connection_status='CONNECTED' WHERE id=$1`,
      [ids.device]);
    const {OcppDeviceRepository}=await import('../dist/modules/ocpp/ocpp-device.repository.js');
    const statusRepository=new OcppDeviceRepository(prisma);
    await statusRepository.recordStatus({id:ids.device,
      organizationId:ids.org,version:'1.6J',protocol:'ocpp1.6'},
    'charging-fixture-available',{connectorId:1,status:'Available',errorCode:'NoError'},
    {connectorNumber:1,status:'AVAILABLE',errorCode:null,info:null,reportedAt:new Date()});
    await owner.query(`INSERT INTO charger_capabilities(
      id,charging_device_id,capability_key,is_supported,verified_at)
      VALUES ($1,$2,'remoteStart',true,now())`,
      [randomUUID(),ids.device]);
    await owner.query(`INSERT INTO charging_tokens(id,user_id,token_uid_hash,token_type,status)
      VALUES ($1,$2,$3,'APP','ACTIVE')`,[tokenId,ids.user,tokenHash]);
    await owner.query(`INSERT INTO charging_authorizations(
      id,user_id,charging_token_id,organization_id,station_id,charging_device_id,evse_id,connector_id,
      authorization_method,status,authorized_at,expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'APP','AUTHORIZED',
        now()-interval '1 minute',now()+interval '1 hour')`,
      [authId,ids.user,tokenId,ids.org,ids.station,ids.device,ids.evse,ids.connector]);
    await owner.query(`INSERT INTO charging_sessions(
      id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,
      charging_token_id,authorization_id,status,start_source)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'START_REQUESTED','APP')`,
      [commandSession,ids.org,ids.user,ids.station,ids.device,ids.evse,ids.connector,tokenId,authId]);
    // A valid charger token alone is NOT enough to energize hardware:
    // remote start additionally requires a verified provider authorization.
    const fundingIntent=randomUUID(),fundingPayment=randomUUID();
    await owner.query(`INSERT INTO payment_intents(
      id,user_id,organization_id,purpose,charging_session_id,amount,currency,status,
      idempotency_key,expires_at)
      VALUES ($1,$2,$3,'CHARGING',$4,100,'INR','AUTHORIZED','funding-test-123',now()+interval '1 hour')`,
      [fundingIntent,ids.user,ids.org,commandSession]);
    await owner.query(`INSERT INTO payments(
      id,payment_intent_id,user_id,provider,amount_authorized,amount_captured,
      currency,status,authorized_at)
      VALUES ($1,$2,$3,'test',100,0,'INR','AUTHORIZED',now())`,
      [fundingPayment,fundingIntent,ids.user]);
    process.env.OCPP_COMMAND_KEY_BASE64=randomBytes(32).toString('base64');
    const { OcppCommandOutbox } = await import('../dist/modules/ocpp/ocpp-command-outbox.service.js');
    const calls:{action:string;payload:unknown}[]=[];
    const gateway={localDeviceIds:()=>[ids.device],readyLocalDeviceIds:()=>[ids.device],
      isLocalChargerReady:(_device:string,_version:string)=>true,
      isLocalLeaseValid:async (_device:string,_version:string)=>true,
      sendCommand:async (_device:string,_version:string,action:string,payload:unknown)=>{
      calls.push({action,payload});return {status:'Accepted'};
    }};
    const outbox=new OcppCommandOutbox(prisma,gateway as never,{} as never);
    const idempotencyKey='verified-outbox-123';
    const outboxInput={sessionId:commandSession,action:'REMOTE_START' as const,
      idempotencyKey,requestedByUserId:ids.user,token};
    await owner.query("UPDATE payment_intents SET status='PENDING' WHERE id=$1",
      [fundingIntent]);
    await assert.rejects(outbox.enqueue(outboxInput),/payment hold/i);
    await owner.query("UPDATE payment_intents SET status='AUTHORIZED' WHERE id=$1",
      [fundingIntent]);
    const commandId=await outbox.enqueue(outboxInput);
    assert.equal(await outbox.enqueue(outboxInput),commandId);
    const queued=(await owner.query(`SELECT status,command_payload FROM charger_commands
      WHERE id=$1`,[commandId])).rows[0];
    assert.equal(queued.status,'PENDING');
    assert.ok(!JSON.stringify(queued.command_payload).includes(token));
    await assert.rejects(outbox.enqueue({...outboxInput,token:'invalid-token'}));
    const dbBeforeAck=(await owner.query('SELECT clock_timestamp() AS at')).rows[0].at as Date;
    const RealDate=globalThis.Date;
    globalThis.Date=new Proxy(RealDate,{
      construct(target,args){return Reflect.construct(target,args.length?args:[target.now()-350]);},
      get(target,key,receiver){return key==='now'?()=>target.now()-350:
        Reflect.get(target,key,receiver);},
    });
    try{await outbox.dispatch(commandId);}finally{globalThis.Date=RealDate;}
    const dbAfterAck=(await owner.query('SELECT clock_timestamp() AS at')).rows[0].at as Date;
    assert.equal(calls.length,1);
    assert.equal(calls[0]?.action,'RemoteStartTransaction');
    assert.deepEqual(calls[0]?.payload,{idTag:token,connectorId:1});
    const command=(await owner.query('SELECT status,acknowledged_at FROM charger_commands WHERE id=$1',
      [commandId])).rows[0];
    assert.equal(command.status,'ACKNOWLEDGED');
    assert.ok(command.acknowledged_at>=dbBeforeAck && command.acknowledged_at<=dbAfterAck,
      'ACK must use the database clock shared with status receipt chronology');
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [commandSession])).rows[0].status,'START_REQUESTED');
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM outbox_events
      WHERE aggregate_id=$1`,[commandId])).rows[0].count,1);
    console.log('PASS encrypted durable remote start outbox and ACK/physical separation');
    const { ChargingReconciliationService } =
      await import('../dist/modules/charging/charging-reconciliation.service.js');
    const reconciliation=new ChargingReconciliationService(prisma);
    await owner.query(`UPDATE charging_sessions SET updated_at=now()-interval '3 minutes'
      WHERE id=$1`,[commandSession]);
    assert.equal(await reconciliation.scan(),1);
    assert.equal(await reconciliation.scan(),0); // operator signal is idempotent.
    const notices=await owner.query(`SELECT event_type,payload FROM outbox_events
      WHERE aggregate_type='CHARGING_SESSION' AND aggregate_id=$1`,[commandSession]);
    assert.equal(notices.rows.length,1);
    assert.equal(notices.rows[0].payload.reason,'COMMAND_OUTCOME_UNCONFIRMED');
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [commandSession])).rows[0].status,'START_REQUESTED');
    console.log('PASS stalled physical outcome detection without state mutation');
    // A pending command that aged out is never sent again by a reconnecting worker.
    const staleCommand=randomUUID();
    await owner.query(`INSERT INTO charger_commands(
      id,organization_id,charging_device_id,charging_session_id,command_type,
      protocol_version,command_payload,status,idempotency_key,requested_by_user_id,
      requested_at,expires_at)
      VALUES($1,$2,$3,$4,'REMOTE_START','1.6J','{}'::jsonb,'PENDING',
        'expired-fixture-123',$5,now()-interval '4 minutes',now()-interval '2 minutes')`,
      [staleCommand,ids.org,ids.device,commandSession,ids.user]);
    assert.equal(await outbox.reconcileExpired(),1);
    assert.equal((await owner.query('SELECT status FROM charger_commands WHERE id=$1',
      [staleCommand])).rows[0].status,'UNKNOWN');
    assert.equal(await outbox.reconcileExpired(),0);
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'`,
      [staleCommand])).rows[0].count,1);
    const dispatchedBeforeCrash=randomUUID();
    await owner.query(`INSERT INTO charger_commands(
      id,organization_id,charging_device_id,charging_session_id,command_type,
      protocol_version,command_payload,status,idempotency_key,requested_by_user_id,
      requested_at,sent_at,expires_at)
      VALUES($1,$2,$3,$4,'REMOTE_START','1.6J','{}'::jsonb,'SENDING',
        'crash-with-microsecond-marker',$5,now()-interval '80 seconds',
        date_trunc('second',clock_timestamp())-interval '75 seconds'+interval '123456 microseconds',
        now()-interval '1 second')`,[dispatchedBeforeCrash,ids.org,ids.device,commandSession,ids.user]);
    assert.equal(await outbox.reconcileExpired(),1);
    assert.deepEqual((await owner.query(`SELECT status,error_code,
      to_char(sent_at,'US') AS micros FROM charger_commands WHERE id=$1`,
    [dispatchedBeforeCrash])).rows[0],{status:'UNKNOWN',error_code:'SENDING_STALE',micros:'123456'});
    assert.equal(await outbox.reconcileExpired(),0);
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'`,
    [dispatchedBeforeCrash])).rows[0].count,1);
    assert.equal(calls.length,1);
    console.log('PASS expired pending commands become UNKNOWN without replay');

    // Deferred charging preserves the wallet and invoice flow; card capture deferred.
    const freeEvse=randomUUID(),freeConnector=randomUUID();
    await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,
      evse_uid,evse_numeric_id,status)
      VALUES ($1,$2,$3,$4,'free-evse-fixture',2,'AVAILABLE')`,
      [freeEvse,ids.org,ids.station,ids.device]);
    await owner.query(`INSERT INTO connectors(id,organization_id,station_id,
      charging_device_id,evse_id,connector_number,connector_standard,power_type,current_status,last_status_at)
      VALUES ($1,$2,$3,$4,$5,1,'IEC_62196_T2','AC_3_PHASE','AVAILABLE',now()-interval '5 seconds')`,
      [freeConnector,ids.org,ids.station,ids.device,freeEvse]);
    const chargingTariff=randomUUID(),chargingElement=randomUUID();
    await owner.query(`INSERT INTO tariffs(id,organization_id,name,currency,tariff_type,is_public,status)
      VALUES($1,$2,'Verified charging rate','INR','ENERGY',true,'ACTIVE')`,
      [chargingTariff,ids.org]);
    await owner.query(`INSERT INTO tariff_elements(id,tariff_id,sequence,restrictions)
      VALUES($1,$2,1,'{}')`,[chargingElement,chargingTariff]);
    await owner.query(`INSERT INTO tariff_price_components(id,tariff_element_id,component_type,
      price_per_unit,step_size,tax_rate,unit) VALUES($1,$2,'ENERGY',10,1,0,'KWH')`,
      [randomUUID(),chargingElement]);
    await owner.query(`INSERT INTO tariff_assignments(id,organization_id,tariff_id,station_id,priority)
      VALUES($1,$2,$3,$4,100)`,[randomUUID(),ids.org,chargingTariff,ids.station]);
    // No freeCharging capability: this is an invoiced, deferred paid session.
    process.env.OCPP_COMMAND_WORKER_ENABLED='true';
    const { OcppCustomerStartService } =
      await import('../dist/modules/ocpp/ocpp-customer-start.service.js');
    const { ChargingTariffSnapshotService } =
      await import('../dist/modules/charging/charging-tariff-snapshot.service.js');
    const pilot=new OcppCustomerStartService(prisma,new ChargingTariffSnapshotService(),admission);
    const commandInput={connectorId:freeConnector,idempotencyKey:'free-start-fixture-123'};
    const beforePayments=Number((await owner.query('SELECT count(*)::int AS count FROM payments')).rows[0].count);
    const beforeInvoices=Number((await owner.query('SELECT count(*)::int AS count FROM invoices')).rows[0].count);
    // Private station must never become publicly chargeable just because the
    // customer endpoint uses the platform-level DB transaction context.
    await owner.query('UPDATE stations SET is_public=false WHERE id=$1',[ids.station]);
    const otherOrg=randomUUID(),otherUser=randomUUID();
    await owner.query(`INSERT INTO organizations(
      id,name,slug,country_code,default_currency,default_timezone,status)
      VALUES($1,'Other Tenant',$2,'IN','INR','Asia/Kolkata','ACTIVE')`,
      [otherOrg,`other-tenant-${otherOrg.slice(0,8)}`]);
    await owner.query(`INSERT INTO users(id,first_name,email,status)
      VALUES($1,'Other Tenant User',$2,'ACTIVE')`,
      [otherUser,`other-${otherUser.slice(0,8)}@example.test`]);
    await assert.rejects(pilot.requestStart(ids.user,commandInput),
      /not available to this customer/);
    await assert.rejects(pilot.requestStart(otherUser,commandInput),
      /not available to this customer/);
    await owner.query('UPDATE stations SET is_public=true WHERE id=$1',[ids.station]);
    await owner.query(`INSERT INTO organization_settings(
      id,organization_id,public_station_listing) VALUES($1,$2,false)`,
      [randomUUID(),ids.org]);
    await assert.rejects(pilot.requestStart(ids.user,commandInput),
      /not available to this customer/);
    await owner.query('UPDATE organization_settings SET public_station_listing=true WHERE organization_id=$1',
      [ids.org]);
    console.log('PASS private station, cross-tenant and unlisted organization start denials');
    // QR discovery does not authorize charging; the subsequent authenticated
    // request revalidates ownership, public station policy and charger state.
    const qrCode='qr-customer-e2e-fixture-123456';
    await owner.query(`INSERT INTO qr_codes(id,organization_id,station_id,evse_id,
      connector_id,public_code_hash,status,issued_at)
      VALUES($1,$2,$3,$4,$5,$6,'ACTIVE',now())`,
      [randomUUID(),ids.org,ids.station,freeEvse,freeConnector,
        createHash('sha256').update(qrCode).digest('hex')]);
    const { ChargingService }=await import('../dist/modules/charging/charging.service.js');
    const qrResolved=await new ChargingService(prisma,{} as never,
      new ChargingTariffSnapshotService(),admission).resolveQr(ids.user,qrCode);
    assert.equal(qrResolved.connectorId,freeConnector);
    assert.equal(qrResolved.canStart,true);
    assert.equal(qrResolved.reasonCode,null);
    const initiated=await pilot.requestStart(ids.user,{
      ...commandInput,connectorId:qrResolved.connectorId!,
    });
    assert.equal(initiated.status,'START_REQUESTED');
    assert.deepEqual(await pilot.requestStart(ids.user,commandInput),initiated);
    await assert.rejects(pilot.requestStart(randomUUID(),commandInput));
    await assert.rejects(pilot.requestStart(ids.user,{
      connectorId:freeConnector,idempotencyKey:'free-duplicate-fixture-123',
    }),/already|available|busy/i);
    const free=(await owner.query(`SELECT status,authorization_id,charging_token_id FROM charging_sessions
      WHERE id=$1`,[initiated.sessionId])).rows[0];
    assert.equal(free.status,'START_REQUESTED');
    assert.ok(free.authorization_id && free.charging_token_id);
    const transition=await owner.query(`SELECT previous_status,new_status FROM charging_session_events
      WHERE charging_session_id=$1 AND event_type='START_REQUESTED'`,
      [initiated.sessionId]);
    assert.equal(transition.rows.length,1);
    assert.deepEqual(transition.rows[0],{
      previous_status:'PENDING',new_status:'START_REQUESTED',
    });
    const remote=(await owner.query(`SELECT status,command_payload FROM charger_commands WHERE id=$1`,
      [initiated.commandId])).rows[0];
    assert.equal(remote.command_payload.deferredBilling,true);
    assert.ok(remote.command_payload.encryptedToken);
    assert.equal(remote.status,'PENDING');
    assert.equal(Number((await owner.query('SELECT count(*)::int AS count FROM payments')).rows[0].count),
      beforePayments);
    assert.equal(Number((await owner.query('SELECT count(*)::int AS count FROM invoices')).rows[0].count),
      beforeInvoices);
    const callsBefore=calls.length;
    assert.ok(await outbox.drainLocalPending(16) >= 1);
    assert.equal(calls.length,callsBefore+1);
    const freeToken=(calls[calls.length-1]!.payload as {idTag:string}).idTag;
    assert.match(freeToken,/^[a-f0-9]{20}$/);
    const expectedHash=createHash('sha256').update(freeToken).digest('hex');
    const storedHash=(await owner.query('SELECT token_uid_hash FROM charging_tokens WHERE id=$1',
      [free.charging_token_id])).rows[0].token_uid_hash;
    assert.equal(expectedHash,storedHash);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [initiated.sessionId])).rows[0].status,'START_REQUESTED');
    // The simulator records its accepted wire call but does not write the
    // gateway's PostgreSQL socket marker. Model that marker explicitly here.
    await owner.query(`UPDATE charger_commands SET status='UNKNOWN',
      error_code='SENDING_STALE',sent_at=clock_timestamp()
      WHERE id=$1 AND status='ACKNOWLEDGED'`,[initiated.commandId]);
    await owner.query(`INSERT INTO outbox_events(id,aggregate_type,aggregate_id,event_type,
      payload,occurred_at) VALUES($1,'CHARGER_COMMAND',$2,
      'OCPP_COMMAND_RECONCILIATION_REQUIRED',$3::jsonb,now())`,
    [randomUUID(),initiated.commandId,JSON.stringify({commandId:initiated.commandId,
      reason:'SENDING_STALE'})]);
    const freePort={...port,evseId:freeEvse,connectorId:freeConnector};
    await store.ingest({sessionId:initiated.sessionId,port:freePort,
      eventKey:'pilot-physical-begin-1',occurredAt:new Date(),source:'OCPP_1_6J',
      type:'TRANSACTION_STARTED',protocolTransactionId:'1002',meterWh:'0'});
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_RESOLVED'
        AND payload->>'reason'='TRANSACTION_STARTED'`,[initiated.commandId])).rows[0].n,1);
    assert.equal((await owner.query(`SELECT status FROM charger_commands WHERE id=$1`,
      [initiated.commandId])).rows[0].status,'UNKNOWN');
    const lateAlert=randomUUID();
    await owner.query(`INSERT INTO outbox_events(id,aggregate_type,aggregate_id,event_type,
      payload,occurred_at) VALUES($1,'CHARGER_COMMAND',$2,
      'OCPP_COMMAND_RECONCILIATION_REQUIRED',$3::jsonb,now())`,
    [lateAlert,initiated.commandId,JSON.stringify({commandId:initiated.commandId,
      reason:'SENDING_STALE'})]);
    await reconciliation.resolveStartedCommandAlerts();
    await reconciliation.resolveStartedCommandAlerts();
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_RESOLVED'
        AND payload->>'alertId'=$2`,[initiated.commandId,lateAlert])).rows[0].n,1);
    await store.ingest({sessionId:initiated.sessionId,port:freePort,
      eventKey:'pilot-physical-meter-1',occurredAt:new Date(),source:'OCPP_1_6J',
      type:'METER_READING',protocolTransactionId:'1002',meterWh:'1450'});
    const customerStop=await userStops.requestStop(ids.user,initiated.sessionId,
      'qr-customer-stop-e2e-123');
    assert.equal(customerStop.status,'STOP_REQUESTED');
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [initiated.sessionId])).rows[0].status,'STOP_REQUESTED');
    const physicalStopAt=new Date();
    await store.ingest({sessionId:initiated.sessionId,port:freePort,
      eventKey:'pilot-physical-end-1',occurredAt:physicalStopAt,source:'OCPP_1_6J',
      type:'TRANSACTION_ENDED',protocolTransactionId:'1002',meterWh:'1450'});
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [initiated.sessionId])).rows[0].status,'COMPLETED');
    assert.equal((await owner.query('SELECT status FROM evses WHERE id=$1',
      [freeEvse])).rows[0].status,'FINISHING');
    await statusRepository.recordStatus({id:ids.device,organizationId:ids.org,
      version:'1.6J',protocol:'ocpp1.6'},'delayed-pre-stop-available',
    {connectorId:1,status:'Available',errorCode:'NoError'},
    {evseNumericId:2,connectorNumber:1,status:'AVAILABLE',errorCode:null,
      info:null,reportedAt:new Date(physicalStopAt.getTime()-1)});
    assert.equal((await owner.query('SELECT status FROM evses WHERE id=$1',
      [freeEvse])).rows[0].status,'FINISHING');
    await statusRepository.recordStatus({id:ids.device,organizationId:ids.org,
      version:'1.6J',protocol:'ocpp1.6'},'free-port-recovered',
    {connectorId:1,status:'Available',errorCode:'NoError'},
    {evseNumericId:2,connectorNumber:1,status:'AVAILABLE',errorCode:null,
      info:null,reportedAt:new Date(physicalStopAt.getTime()+1)});
    assert.equal((await owner.query('SELECT status FROM evses WHERE id=$1',
      [freeEvse])).rows[0].status,'AVAILABLE');
    const { ChargingInvoiceAccrualService } =
      await import('../dist/modules/charging/charging-invoice-accrual.service.js');
    const accrual = new ChargingInvoiceAccrualService(prisma,new ChargingDraftInvoiceService(prisma));
    // Older completed, already-drafted sessions also become properly issued.
    assert.equal(await accrual.recoverMissing(),2);
    assert.equal(await accrual.recoverMissing(),0);
    const issued=await accrual.accrue(initiated.sessionId);
    assert.equal(issued.currency,'INR');
    assert.equal(issued.amount,'14.500000');
    const recorded = await owner.query(`SELECT status,tax_total,grand_total,issued_at
      FROM invoices WHERE charging_session_id=$1`,[initiated.sessionId]);
    assert.equal(recorded.rows.length,1);
    assert.equal(recorded.rows[0].status,'ISSUED');
    assert.equal(Number(recorded.rows[0].tax_total),0);
    assert.ok(recorded.rows[0].issued_at);
    const { InvoicesService }=await import('../dist/modules/invoices/invoices.service.js');
    const invoiceDocuments=new InvoicesService(prisma);
    const pdf=await invoiceDocuments.download(ids.user,issued.invoiceId);
    assert.equal(pdf.getHeaders().type,'application/pdf');
    const chunks:Buffer[]=[];
    for await(const chunk of pdf.getStream()) chunks.push(Buffer.from(chunk as Buffer));
    const bytes=Buffer.concat(chunks);
    assert.match(bytes.subarray(0,10).toString('ascii'),/^%PDF-1\.[3-7]/);
    assert.match(bytes.toString('latin1'),/\/ToUnicode/);
    assert.match(bytes.toString('latin1'),/\/FontFile[23]?/);
    await assert.rejects(invoiceDocuments.download(randomUUID(),issued.invoiceId),
      /Invoice not found/);
    console.log('PASS issued invoice PDF renders and enforces owner-only download');
    const { WalletService } = await import('../dist/modules/wallet/wallet.service.js');
    const balances=await new WalletService(prisma).balances(ids.user,{currency:'INR'});
    const debt=balances.outstandingBills.find(x=>x.currency==='INR');
    assert.equal(debt?.amountDue,'30.250000');
    assert.equal(debt?.invoiceCount,2);
    assert.equal(Number((await owner.query('SELECT count(*)::int AS count FROM payments')).rows[0].count),
      beforePayments);
    assert.equal(Number((await owner.query('SELECT count(*)::int AS count FROM invoices')).rows[0].count),
      beforeInvoices+1);
    const neverSent = await pilot.requestStart(ids.user,{
      connectorId:freeConnector,idempotencyKey:'pilot-never-sent-123',
    });
    await owner.query(`UPDATE charger_commands
      SET expires_at=now()-interval '2 minutes'
      WHERE id=$1`,[neverSent.commandId]);
    assert.equal(await outbox.reconcileExpired(),1);
    await owner.query(`UPDATE charging_sessions
      SET updated_at=now()-interval '3 minutes'
      WHERE id=$1`,[neverSent.sessionId]);
    await owner.query(`UPDATE charger_commands SET acknowledged_at=now()
      WHERE id=$1`,[neverSent.commandId]);
    assert.equal(await reconciliation.recoverNeverSent(),0,
      'a contradictory ACK marker must veto never-sent recovery');
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [neverSent.sessionId])).rows[0].status,'START_REQUESTED');
    await owner.query(`UPDATE charger_commands SET acknowledged_at=NULL
      WHERE id=$1`,[neverSent.commandId]);
    const commandAlert=(await owner.query(`INSERT INTO outbox_events
      (id,aggregate_type,aggregate_id,event_type,payload,occurred_at)
      VALUES (gen_random_uuid(),'CHARGING_SESSION',$1,
        'CHARGING_RECONCILIATION_REQUIRED',
        '{"reason":"COMMAND_OUTCOME_UNCONFIRMED"}'::jsonb,now()) RETURNING id`,
      [neverSent.sessionId])).rows[0].id;
    const meterAlert=(await owner.query(`INSERT INTO outbox_events
      (id,aggregate_type,aggregate_id,event_type,payload,occurred_at)
      VALUES (gen_random_uuid(),'CHARGING_SESSION',$1,
        'CHARGING_RECONCILIATION_REQUIRED',
        '{"reason":"METER_EVIDENCE_UNCONFIRMED"}'::jsonb,now()+interval '1 millisecond')
      RETURNING id`,[neverSent.sessionId])).rows[0].id;
    assert.equal(await reconciliation.recoverNeverSent(),1);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_RESOLVED'
        AND payload->>'reason'='REMOTE_START_NEVER_SENT'`,[neverSent.commandId])).rows[0].n,1);
    const alertResolution=(await owner.query(`SELECT payload->>'alertId' AS id
      FROM outbox_events WHERE aggregate_type='CHARGING_SESSION' AND aggregate_id=$1
        AND event_type='CHARGING_RECONCILIATION_RESOLVED'`,[neverSent.sessionId]))
      .rows.map((row:{id:string})=>row.id);
    assert.ok(alertResolution.includes(commandAlert));
    assert.ok(!alertResolution.includes(meterAlert),
      'a recovered start must not resolve an unrelated meter alert');
    assert.equal(await reconciliation.recoverNeverSent(),0);
    const recovered=(await owner.query(`SELECT s.status,t.status AS token_status
      FROM charging_sessions s JOIN charging_tokens t ON t.id=s.charging_token_id
      WHERE s.id=$1`,[neverSent.sessionId])).rows[0];
    assert.equal(recovered.status,'FAILED');
    assert.equal(recovered.token_status,'REVOKED');

    const faulted=await pilot.requestStart(ids.user,{
      connectorId:freeConnector,idempotencyKey:'pilot-fault-before-send-123',
    });
    const beforeFaultDispatch=calls.length;
    await statusRepository.recordStatus({id:ids.device,organizationId:ids.org,
      version:'1.6J',protocol:'ocpp1.6'},'free-port-fault-before-dispatch',
    {connectorId:1,status:'Faulted',errorCode:'GroundFailure'},
    {evseNumericId:2,connectorNumber:1,status:'FAULTED',errorCode:'GroundFailure',
      info:null,reportedAt:new Date()});
    await outbox.dispatch(faulted.commandId);
    assert.equal(calls.length,beforeFaultDispatch);
    assert.deepEqual((await owner.query(`SELECT status,error_code FROM charger_commands
      WHERE id=$1`,[faulted.commandId])).rows[0],{
      status:'REJECTED',error_code:'COMMAND_PRECONDITION_CHANGED'});
    await owner.query(`UPDATE charging_sessions SET updated_at=now()-interval '3 minutes'
      WHERE id=$1`,[faulted.sessionId]);
    assert.equal(await reconciliation.recoverNeverSent(),1);
    await statusRepository.recordStatus({id:ids.device,organizationId:ids.org,
      version:'1.6J',protocol:'ocpp1.6'},'free-port-fault-cleared',
    {connectorId:1,status:'Available',errorCode:'NoError'},
    {evseNumericId:2,connectorNumber:1,status:'AVAILABLE',errorCode:null,
      info:null,reportedAt:new Date(Date.now()+1)});
    console.log('PASS fault after start request blocks worker dispatch with proven-unsent recovery');

    const suspended=await pilot.requestStart(ids.user,{
      connectorId:freeConnector,idempotencyKey:'pilot-suspend-before-send-123'});
    const beforeSuspendDispatch=calls.length;
    await owner.query("UPDATE organizations SET status='SUSPENDED' WHERE id=$1",[ids.org]);
    await outbox.dispatch(suspended.commandId);
    assert.equal(calls.length,beforeSuspendDispatch);
    assert.deepEqual((await owner.query(`SELECT status,error_code FROM charger_commands
      WHERE id=$1`,[suspended.commandId])).rows[0],{
      status:'REJECTED',error_code:'COMMAND_PRECONDITION_CHANGED'});
    await assert.rejects(pilot.requestStart(ids.user,{
      connectorId:freeConnector,idempotencyKey:'pilot-new-while-suspended-123'}));
    await owner.query("UPDATE organizations SET status='ACTIVE' WHERE id=$1",[ids.org]);
    await owner.query(`UPDATE charging_sessions SET updated_at=now()-interval '3 minutes'
      WHERE id=$1`,[suspended.sessionId]);
    assert.equal(await reconciliation.recoverNeverSent(),1);
    console.log('PASS suspension prevents proven-unsent remote start dispatch');

    const ambiguous = await pilot.requestStart(ids.user,{
      connectorId:freeConnector,idempotencyKey:'pilot-ambiguous-outcome-123',
    });
    await owner.query(`UPDATE charger_commands
      SET status='UNKNOWN',error_code='COMMAND_OUTCOME_UNKNOWN'
      WHERE id=$1`,[ambiguous.commandId]);
    await owner.query(`UPDATE charging_sessions
      SET updated_at=now()-interval '3 minutes'
      WHERE id=$1`,[ambiguous.sessionId]);
    assert.equal(await reconciliation.recoverNeverSent(),0);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [ambiguous.sessionId])).rows[0].status,'START_REQUESTED');
    await owner.query(`UPDATE charger_commands SET status='REJECTED',
      error_code='CHARGER_REJECTED' WHERE id=$1`,[ambiguous.commandId]);
    assert.equal(await rejected.reconcileRejected(),1);
    assert.equal(await rejected.reconcileRejected(),0);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [ambiguous.sessionId])).rows[0].status,'FAILED');
    const rejectedAlert=(await owner.query(`INSERT INTO outbox_events(id,aggregate_type,
      aggregate_id,event_type,payload,occurred_at)
      VALUES(gen_random_uuid(),'CHARGER_COMMAND',$1,
        'OCPP_COMMAND_RECONCILIATION_REQUIRED','{}'::jsonb,now()) RETURNING id`,
    [ambiguous.commandId])).rows[0].id;
    await rejected.resolveStartedCommandAlerts();
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
      WHERE aggregate_type='CHARGER_COMMAND' AND aggregate_id=$1
        AND event_type='CHARGING_RECONCILIATION_RESOLVED'
        AND payload->>'alertId'=$2`,[ambiguous.commandId,rejectedAlert])).rows[0].n,1);
    await rejected.resolveStartedCommandAlerts();
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
      WHERE aggregate_type='CHARGER_COMMAND' AND aggregate_id=$1
        AND event_type='CHARGING_RECONCILIATION_RESOLVED'`,
    [ambiguous.commandId])).rows[0].n,1);
    const lateIncident=randomUUID();
    await owner.query(`INSERT INTO charger_events(id,organization_id,charging_device_id,
      protocol_version,action,message_id,direction,payload,received_at,processing_status)
      VALUES($1,$2,$3,'1.6J','LateStartIncident',$4,'IN',
        jsonb_build_object('sessionId',$5::uuid),now(),'PENDING')`,
    [lateIncident,ids.org,ids.device,`late-${lateIncident}`,ambiguous.sessionId]);
    const heldAlert=(await owner.query(`INSERT INTO outbox_events(id,aggregate_type,
      aggregate_id,event_type,payload,occurred_at)
      VALUES(gen_random_uuid(),'CHARGER_COMMAND',$1,
        'OCPP_COMMAND_RECONCILIATION_REQUIRED','{}'::jsonb,now()) RETURNING id`,
    [ambiguous.commandId])).rows[0].id;
    await rejected.resolveStartedCommandAlerts();
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_RESOLVED'
        AND payload->>'alertId'=$2`,[ambiguous.commandId,heldAlert])).rows[0].n,0);
    await owner.query(`UPDATE charger_events SET processing_status='PROCESSED',processed_at=now()
      WHERE id=$1`,[lateIncident]);
    await rejected.resolveStartedCommandAlerts();
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_RESOLVED'
        AND payload->>'alertId'=$2`,[ambiguous.commandId,heldAlert])).rows[0].n,1);
    assert.equal(Number((await owner.query('SELECT count(*)::int AS count FROM payments')).rows[0].count),
      beforePayments);
    assert.equal(Number((await owner.query('SELECT count(*)::int AS count FROM invoices')).rows[0].count),
      beforeInvoices+1);
    // Separate idempotency keys racing on one EVSE must yield exactly
    // one successful session, one meaningful conflict (not HTTP 500).
    const attempts=await Promise.allSettled([
      pilot.requestStart(ids.user,{
        connectorId:freeConnector,idempotencyKey:'parallel-evse-a-123',
      }),
      pilot.requestStart(ids.user,{
        connectorId:freeConnector,idempotencyKey:'parallel-evse-b-123',
      }),
    ]);
    assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(attempts.filter(x=>x.status==='rejected').length,1);
    const failure=attempts.find(x=>x.status==='rejected');
    assert.match(String(failure && 'reason' in failure ? failure.reason : ''),
      /EVSE|busy|active charging request/i);
    const active=(await owner.query(`SELECT count(*)::int AS count
      FROM charging_sessions WHERE evse_id=$1 AND status IN
      ('PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED')`,
      [freeEvse])).rows[0].count;
    assert.equal(active,1);

    // A separate physically completed 2.0.1 transaction has no trustworthy
    // boundary registers at end. It must not bill from periodic readings.
    const gapEvse=randomUUID(),gapConnector=randomUUID(),gapAuth=randomUUID(),
      gapSession=randomUUID(),gapTx='meter-recovery-201';
    await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,
      evse_uid,evse_numeric_id,status)
      VALUES($1,$2,$3,$4,'recovery-evse',3,'AVAILABLE')`,
      [gapEvse,ids.org,ids.station,ids.device]);
    await owner.query(`INSERT INTO connectors(id,organization_id,station_id,
      charging_device_id,evse_id,connector_number,connector_standard,power_type,current_status)
      VALUES($1,$2,$3,$4,$5,3,'IEC_62196_T2','AC_3_PHASE','AVAILABLE')`,
      [gapConnector,ids.org,ids.station,ids.device,gapEvse]);
    await owner.query(`INSERT INTO charging_authorizations(
      id,user_id,organization_id,station_id,charging_device_id,evse_id,connector_id,
      authorization_method,status,authorized_at,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,'APP','AUTHORIZED',
        now()-interval '2 minutes',now()+interval '1 hour')`,
      [gapAuth,ids.user,ids.org,ids.station,ids.device,gapEvse,gapConnector]);
    await owner.query(`INSERT INTO charging_sessions(
      id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,
      authorization_id,status,start_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'START_REQUESTED','APP')`,
      [gapSession,ids.org,ids.user,ids.station,ids.device,gapEvse,gapConnector,gapAuth]);
    await owner.query(`INSERT INTO session_tariff_snapshots(
      id,organization_id,charging_session_id,currency,snapshot,calculated_at)
      VALUES($1,$2,$3,'INR',$4::jsonb,now())`,
      [randomUUID(),ids.org,gapSession,JSON.stringify(approvedSnapshot)]);
    const gapPort={...port,evseId:gapEvse,connectorId:gapConnector};
    const gapStart=new Date(Date.now()-5000), gapEnd=new Date(Date.now()-1000);
    await store.ingest({sessionId:gapSession,port:gapPort,
      eventKey:'meterless-start-201',occurredAt:gapStart,source:'OCPP_2_0_1',
      type:'TRANSACTION_STARTED',protocolTransactionId:gapTx});
    // Model the database portion of a concurrent StatusNotification while its
    // device/EVSE locks are held. Completion must see this newer connector
    // evidence after the status transaction commits, never overwrite it.
    const statusWriter=new pg.Client({connectionString:ownerUrl.toString()});
    await statusWriter.connect();
    try {
      await statusWriter.query('BEGIN');
      await statusWriter.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
        [`device-lifecycle:${ids.device}`]);
      await statusWriter.query('SELECT id FROM evses WHERE id=$1 FOR UPDATE',[gapEvse]);
      await statusWriter.query(`UPDATE connectors SET current_status='AVAILABLE',
        last_status_at=$2 WHERE id=$1`,[gapConnector,new Date(gapEnd.getTime()+1)]);
      await statusWriter.query(`UPDATE evses SET status='CHARGING' WHERE id=$1`,[gapEvse]);
      const ending=store.ingest({sessionId:gapSession,port:gapPort,
        eventKey:'meterless-end-201',occurredAt:gapEnd,source:'OCPP_2_0_1',
        type:'TRANSACTION_ENDED',protocolTransactionId:gapTx});
      // A read-committed projection can race with an uncommitted status frame.
      await new Promise(resolve=>setTimeout(resolve,150));
      await statusWriter.query('COMMIT');
      await ending;
    } finally {
      await statusWriter.query('ROLLBACK').catch(()=>{});
      await statusWriter.end();
    }
    assert.equal((await owner.query('SELECT status FROM evses WHERE id=$1',
      [gapEvse])).rows[0].status,'AVAILABLE');
    assert.equal(await rejected.recoverMissingMeters(),0);
    assert.equal((await operations.snapshot()).completedUnbilledMeterSessions,1);
    assert.equal((await operations.snapshot()).completedUninvoicedSessions,1);
    assert.equal((await owner.query('SELECT count(*)::int AS count FROM invoices WHERE charging_session_id=$1',
      [gapSession])).rows[0].count,0);
    const { OcppTransactionRepository } =
      await import('../dist/modules/ocpp/ocpp-transaction.repository.js');
    const meterRepo=new OcppTransactionRepository(prisma);
    const gapIdentity={id:ids.device,organizationId:ids.org,version:'2.0.1' as const};
    const meterRaw=(at:Date,wh:number,context:string)=>({
      eventType:'Updated',timestamp:at.toISOString(),triggerReason:'MeterValuePeriodic',
      seqNo:context==='Transaction.Begin'?2:3,
      transactionInfo:{transactionId:gapTx},
      meterValue:[{timestamp:at.toISOString(),sampledValue:[{
        value:wh,measurand:'Energy.Active.Import.Register',context,
      }]}],
    });
    const endRaw=meterRaw(gapEnd,1250,'Transaction.End');
    await meterRepo.recordMeterEvidence(gapIdentity,'late-end-201','TransactionEvent',
      endRaw,{protocolTransactionId:gapTx,samples:[{reportedAt:gapEnd,meterWh:new Prisma.Decimal(1250),context:'Transaction.End'}]});
    assert.equal(await rejected.recoverMissingMeters(),0);
    assert.equal((await owner.query('SELECT count(*)::int AS count FROM invoices WHERE charging_session_id=$1',
      [gapSession])).rows[0].count,0);
    const badRaw=meterRaw(gapStart,200,'Sample.Periodic');
    await assert.rejects(meterRepo.recordMeterEvidence(
      gapIdentity,'unverified-boundary-201','TransactionEvent',badRaw,{
        protocolTransactionId:gapTx,samples:[{reportedAt:gapStart,meterWh:new Prisma.Decimal(200),context:'Sample.Periodic'}],
      }),/boundary evidence/);
    const beginRaw=meterRaw(gapStart,100,'Transaction.Begin');
    await meterRepo.recordMeterEvidence(gapIdentity,'late-begin-201','TransactionEvent',
      beginRaw,{protocolTransactionId:gapTx,samples:[{reportedAt:gapStart,meterWh:new Prisma.Decimal(100),context:'Transaction.Begin'}]});
    assert.equal(await rejected.recoverMissingMeters(),1);
    assert.equal(await rejected.recoverMissingMeters(),0);
    assert.equal((await operations.snapshot()).completedUnbilledMeterSessions,0);
    assert.equal(await accrual.recoverMissing(),1);
    assert.equal((await operations.snapshot()).completedUninvoicedSessions,0);
    const restored=await accrual.accrue(gapSession);
    assert.equal(restored.amount,'8.050000'); // 1.15 kWh * 7 in snapshot
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM invoices
      WHERE charging_session_id=$1`,[gapSession])).rows[0].count,1);
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM charging_session_events
      WHERE charging_session_id=$1 AND event_type='METER_EVIDENCE_RECOVERED'`,
      [gapSession])).rows[0].count,1);
    for(let index=0;index<41;index++){
      await owner.query(`INSERT INTO charger_commands(id,organization_id,charging_device_id,
        charging_session_id,command_type,protocol_version,command_payload,status,
        idempotency_key,requested_at,error_code)
        VALUES($1,$2,$3,$4,'REMOTE_START','2.0.1','{}','REJECTED',$5,
          now()-interval '2 hours','CHARGER_REJECTED')`,
        [randomUUID(),ids.org,ids.device,gapSession,`historic-rejection-${index}`]);
    }
    const newRejectedSession=randomUUID(),newRejectedCommand=randomUUID();
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,
      station_id,charging_device_id,evse_id,connector_id,authorization_id,
      status,start_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'START_REQUESTED','APP')`,
      [newRejectedSession,ids.org,ids.user,ids.station,ids.device,
        gapEvse,gapConnector,gapAuth]);
    await owner.query(`INSERT INTO charger_commands(id,organization_id,charging_device_id,
      charging_session_id,command_type,protocol_version,command_payload,status,
      idempotency_key,requested_at,error_code)
      VALUES($1,$2,$3,$4,'REMOTE_START','2.0.1','{}','REJECTED',
        'new-rejected-after-history',now(),'CHARGER_REJECTED')`,
      [newRejectedCommand,ids.org,ids.device,newRejectedSession]);
    const anotherWorker=new RejectRecovery(prisma);
    const rejectedRace=await Promise.all([
      rejected.reconcileRejected(40),anotherWorker.reconcileRejected(40)]);
    assert.equal(rejectedRace.reduce((sum,count)=>sum+count,0),1);
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [newRejectedSession])).rows[0].status,'FAILED');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charging_session_events
      WHERE charging_session_id=$1 AND event_type='START_REJECTED'`,
      [newRejectedSession])).rows[0].n,1);
    assert.equal(await new RejectRecovery(prisma).reconcileRejected(40),0);
    console.log('PASS 41 historic rejected commands cannot starve new rejection; concurrent workers reconcile once');

    const missingHistory:string[]=[];
    for(let index=0;index<41;index++){
      const oldId=randomUUID();missingHistory.push(oldId);
      await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,
        station_id,charging_device_id,evse_id,connector_id,status,start_source,
        protocol_transaction_id,started_at,stopped_at,completed_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP',$8,
          now()-interval '30 minutes',now()-interval '29 minutes',
          now()-interval '29 minutes')`,
        [oldId,ids.org,ids.user,ids.station,ids.device,gapEvse,gapConnector,
          `unresolved-meter-${index}`]);
    }
    const fairSession=randomUUID(),fairAuth=randomUUID(),fairTx='meter-fair-201';
    await owner.query(`INSERT INTO charging_authorizations(id,user_id,organization_id,
      station_id,charging_device_id,evse_id,connector_id,authorization_method,
      status,authorized_at,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,'APP','AUTHORIZED',
        now()-interval '2 minutes',now()+interval '1 hour')`,
      [fairAuth,ids.user,ids.org,ids.station,ids.device,gapEvse,gapConnector]);
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,
      station_id,charging_device_id,evse_id,connector_id,authorization_id,
      status,start_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'START_REQUESTED','APP')`,
      [fairSession,ids.org,ids.user,ids.station,ids.device,
        gapEvse,gapConnector,fairAuth]);
    await owner.query(`INSERT INTO session_tariff_snapshots(id,organization_id,
      charging_session_id,currency,snapshot,calculated_at)
      VALUES($1,$2,$3,'INR',$4::jsonb,now())`,
      [randomUUID(),ids.org,fairSession,JSON.stringify(approvedSnapshot)]);
    const fairStart=new Date(Date.now()-5000),fairEnd=new Date(Date.now()-1000);
    await store.ingest({sessionId:fairSession,port:gapPort,eventKey:'fair-start',
      occurredAt:fairStart,source:'OCPP_2_0_1',type:'TRANSACTION_STARTED',
      protocolTransactionId:fairTx});
    await store.ingest({sessionId:fairSession,port:gapPort,eventKey:'fair-end',
      occurredAt:fairEnd,source:'OCPP_2_0_1',type:'TRANSACTION_ENDED',
      protocolTransactionId:fairTx});
    const fairMeter=(at:Date,wh:number,context:string)=>({
      ...meterRaw(at,wh,context),transactionInfo:{transactionId:fairTx},
    });
    for(const [key,at,wh,context] of [
      ['fair-boundary-begin',fairStart,0,'Transaction.Begin'],
      ['fair-boundary-end',fairEnd,1000,'Transaction.End'],
    ] as const){
      await meterRepo.recordMeterEvidence(gapIdentity,key,'TransactionEvent',
        fairMeter(at,wh,context),{protocolTransactionId:fairTx,
          samples:[{reportedAt:at,meterWh:new Prisma.Decimal(wh),context}]});
    }
    const meterRace=await Promise.all([
      rejected.recoverMissingMeters(40),
      new RejectRecovery(prisma).recoverMissingMeters(40),
    ]);
    assert.equal(meterRace.reduce((sum,count)=>sum+count,0),1);
    assert.equal(await new RejectRecovery(prisma).recoverMissingMeters(40),0);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charging_session_events
      WHERE charging_session_id=$1 AND event_type='METER_EVIDENCE_RECOVERED'`,
      [fairSession])).rows[0].n,1);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoices
      WHERE charging_session_id=$1`,[fairSession])).rows[0].n,0);
    console.log('PASS 41 unresolved meter sessions cannot starve later verified boundary evidence');
    await owner.query(`UPDATE charging_sessions SET start_meter_wh=0,end_meter_wh=1,
      energy_kwh=0.001,duration_seconds=60,completed_at=now()
      WHERE id=ANY($1::uuid[])`,[missingHistory]);
    assert.equal(await accrual.recoverMissing(30),1);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
      WHERE event_type='CHARGING_INVOICE_RECOVERY_DEFERRED'`)).rows[0].n,29);
    const restartedAccrual=new ChargingInvoiceAccrualService(prisma,
      new ChargingDraftInvoiceService(prisma));
    assert.equal(await restartedAccrual.recoverMissing(30),0);
    assert.equal(await restartedAccrual.recoverMissing(30),0);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
      WHERE event_type='CHARGING_INVOICE_RECOVERY_DEFERRED'`)).rows[0].n,41);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoices
      WHERE charging_session_id=$1`,[fairSession])).rows[0].n,1);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM wallet_transactions
      WHERE charging_session_id=$1`,[fairSession])).rows[0].n,0);
    console.log('PASS 41 unresolved invoices defer durably across worker restart; valid invoice issued once');
    const mixedSession=randomUUID(),mixedTx='mixed-register-201';
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,
      station_id,charging_device_id,evse_id,connector_id,authorization_id,
      status,start_source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'START_REQUESTED','APP')`,
    [mixedSession,ids.org,ids.user,ids.station,ids.device,gapEvse,gapConnector,fairAuth]);
    await owner.query(`INSERT INTO session_tariff_snapshots(id,organization_id,
      charging_session_id,currency,snapshot,calculated_at)
      VALUES($1,$2,$3,'INR',$4::jsonb,now())`,
    [randomUUID(),ids.org,mixedSession,JSON.stringify(approvedSnapshot)]);
    const mixedStart=new Date(Date.now()-4000),mixedEnd=new Date(Date.now()-1000);
    await store.ingest({sessionId:mixedSession,port:gapPort,eventKey:'mixed-start',
      occurredAt:mixedStart,source:'OCPP_2_0_1',type:'TRANSACTION_STARTED',
      protocolTransactionId:mixedTx,meterWh:'1000',meterLocation:'Outlet'});
    const inletRaw={eventType:'Updated',timestamp:new Date(mixedStart.getTime()+1000).toISOString(),
      triggerReason:'MeterValuePeriodic',seqNo:2,transactionInfo:{transactionId:mixedTx},
      meterValue:[{timestamp:new Date(mixedStart.getTime()+1000).toISOString(),
        sampledValue:[{value:5000,measurand:'Energy.Active.Import.Register',
          context:'Sample.Periodic',location:'Inlet'}]}]};
    await meterRepo.recordMeterEvidence(gapIdentity,'mixed-inlet','TransactionEvent',inletRaw,{
      protocolTransactionId:mixedTx,samples:[{reportedAt:new Date(mixedStart.getTime()+1000),
        meterWh:new Prisma.Decimal(5000),context:'Sample.Periodic',location:'Inlet'}]});
    await store.ingest({sessionId:mixedSession,port:gapPort,eventKey:'mixed-end',
      occurredAt:mixedEnd,source:'OCPP_2_0_1',type:'TRANSACTION_ENDED',
      protocolTransactionId:mixedTx,meterWh:'5100',meterLocation:'Inlet'});
    const mixedState=(await owner.query(`SELECT status,energy_kwh,end_meter_wh
      FROM charging_sessions WHERE id=$1`,[mixedSession])).rows[0];
    assert.equal(mixedState.status,'COMPLETED');
    assert.equal(mixedState.energy_kwh,null);
    assert.equal(mixedState.end_meter_wh,null);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoices
      WHERE charging_session_id=$1`,[mixedSession])).rows[0].n,0);
    const mixedMeterAlert=(await owner.query<{id:string}>(`SELECT id FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='CHARGING_METER_RECONCILIATION_REQUIRED'
      ORDER BY occurred_at DESC LIMIT 1`,[mixedSession])).rows[0]?.id;
    assert.ok(mixedMeterAlert);
    const lateOutlet={eventType:'Updated',timestamp:mixedEnd.toISOString(),
      triggerReason:'MeterValuePeriodic',seqNo:3,transactionInfo:{transactionId:mixedTx},
      meterValue:[{timestamp:mixedEnd.toISOString(),sampledValue:[{
        value:1100,measurand:'Energy.Active.Import.Register',
        context:'Transaction.End',location:'Outlet'}]}]};
    await meterRepo.recordMeterEvidence(gapIdentity,'mixed-outlet-end','TransactionEvent',
      lateOutlet,{protocolTransactionId:mixedTx,samples:[{reportedAt:mixedEnd,
        meterWh:new Prisma.Decimal(1100),context:'Transaction.End',location:'Outlet'}]});
    assert.equal(await rejected.recoverMissingMeters(),1);
    assert.equal((await accrual.accrue(mixedSession)).amount,'0.700000');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoices
      WHERE charging_session_id=$1`,[mixedSession])).rows[0].n,1);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='CHARGING_RECONCILIATION_RESOLVED'
        AND payload->>'alertId'=$2`,[mixedSession,mixedMeterAlert])).rows[0].n,1);
    const lowerSession=randomUUID(),lowerTx='lower-alternate-register-201';
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,
      station_id,charging_device_id,evse_id,connector_id,authorization_id,
      status,start_source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'START_REQUESTED','APP')`,
    [lowerSession,ids.org,ids.user,ids.station,ids.device,gapEvse,gapConnector,fairAuth]);
    await store.ingest({sessionId:lowerSession,port:gapPort,eventKey:'lower-start',
      occurredAt:mixedStart,source:'OCPP_2_0_1',type:'TRANSACTION_STARTED',
      protocolTransactionId:lowerTx,meterWh:'5000',meterLocation:'Outlet'});
    await store.ingest({sessionId:lowerSession,port:gapPort,eventKey:'lower-end',
      occurredAt:mixedEnd,source:'OCPP_2_0_1',type:'TRANSACTION_ENDED',
      protocolTransactionId:lowerTx,meterWh:'1100',meterLocation:'Inlet'});
    const lowerState=(await owner.query(`SELECT status,energy_kwh,end_meter_wh
      FROM charging_sessions WHERE id=$1`,[lowerSession])).rows[0];
    assert.equal(lowerState.status,'COMPLETED');
    assert.equal(lowerState.energy_kwh,null);
    assert.equal(lowerState.end_meter_wh,null);
    assert.equal((await owner.query(`SELECT payload->>'reason' AS reason FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='CHARGING_METER_RECONCILIATION_REQUIRED'`,
    [lowerSession])).rows[0].reason,'METER_LOCATION_MISMATCH');
    for(const [location,expectRejected] of [['Inlet',false],['Outlet',true]] as const){
      const missingOpenSession=randomUUID(),missingOpenTx=`missing-open-${location}`;
      await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,
        station_id,charging_device_id,evse_id,connector_id,authorization_id,
        status,start_source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'START_REQUESTED','APP')`,
      [missingOpenSession,ids.org,ids.user,ids.station,ids.device,gapEvse,gapConnector,fairAuth]);
      await store.ingest({sessionId:missingOpenSession,port:gapPort,
        eventKey:`missing-open-start-${location}`,occurredAt:mixedStart,
        source:'OCPP_2_0_1',type:'TRANSACTION_STARTED',protocolTransactionId:missingOpenTx});
      const periodicAt=new Date(mixedStart.getTime()+1000);
      const periodicRaw={eventType:'Updated',timestamp:periodicAt.toISOString(),
        triggerReason:'MeterValuePeriodic',seqNo:2,
        transactionInfo:{transactionId:missingOpenTx},
        meterValue:[{timestamp:periodicAt.toISOString(),sampledValue:[{
          value:5050,measurand:'Energy.Active.Import.Register',
          context:'Sample.Periodic',location}]}]};
      await meterRepo.recordMeterEvidence(gapIdentity,`missing-open-periodic-${location}`,
        'TransactionEvent',periodicRaw,{protocolTransactionId:missingOpenTx,
          samples:[{reportedAt:periodicAt,meterWh:new Prisma.Decimal(5050),
            context:'Sample.Periodic',location}]});
      const end={sessionId:missingOpenSession,port:gapPort,
        eventKey:`missing-open-end-${location}`,occurredAt:mixedEnd,
        source:'OCPP_2_0_1' as const,type:'TRANSACTION_ENDED' as const,
        protocolTransactionId:missingOpenTx,meterWh:'1100',meterLocation:'Outlet'};
      if(expectRejected){
        await assert.rejects(store.ingest(end),/Decreasing energy reading/);
        await store.ingest({...end,eventKey:`missing-open-valid-end-${location}`,
          meterWh:'5100'});
      }else await store.ingest(end);
      const state=(await owner.query(`SELECT status,start_meter_wh,end_meter_wh,energy_kwh
        FROM charging_sessions WHERE id=$1`,[missingOpenSession])).rows[0];
      assert.equal(state.status,'COMPLETED');
      assert.equal(state.start_meter_wh,null);
      assert.equal(state.energy_kwh,null);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoices
        WHERE charging_session_id=$1`,[missingOpenSession])).rows[0].n,0);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
        WHERE aggregate_id=$1 AND event_type='CHARGING_METER_RECONCILIATION_REQUIRED'`,
      [missingOpenSession])).rows[0].n,1);
    }
    console.log('PASS missing opening with alternate periodic register completes unbilled; same-register decrease rejects');
    console.log('PASS mixed Outlet/Inlet physical end holds billing; delayed matching register recovers one invoice');
    console.log('PASS delayed 2.0.1 boundary meters recover once; missing or periodic meters never bill');
    console.log('PASS concurrent start race: one winner and one customer EVSE_BUSY error');
    console.log('PASS never-sent deferred start auto-recovery and ambiguous outcome fencing');
    // Exercise the enabled customer HTTP boundary with real authorization and
    // durable database writes. The synthetic charger evidence stays test-only.
    const httpEvse=randomUUID(),httpConnector=randomUUID();
    await owner.query(`INSERT INTO evses(id,organization_id,station_id,
      charging_device_id,evse_uid,evse_numeric_id,status)
      VALUES($1,$2,$3,$4,'http-evse-fixture',3,'AVAILABLE')`,
      [httpEvse,ids.org,ids.station,ids.device]);
    await owner.query(`INSERT INTO connectors(id,organization_id,station_id,
      charging_device_id,evse_id,connector_number,connector_standard,power_type,current_status,last_status_at)
      VALUES($1,$2,$3,$4,$5,1,'IEC_62196_T2','AC_3_PHASE','AVAILABLE',now())`,
      [httpConnector,ids.org,ids.station,ids.device,httpEvse]);
    await owner.query('DELETE FROM tariff_assignments WHERE tariff_id=$1',[chargingTariff]);
    const missingPrice=()=>prisma.withPlatformTransaction(tx=>
      new ChargingTariffSnapshotService().resolve(tx,{organizationId:ids.org,
        stationId:ids.station,evseId:httpEvse,connectorId:httpConnector,at:new Date()}));
    await assert.rejects(missingPrice(),(error:unknown)=>
      error instanceof Error && error.message.includes('No applicable charging price'));
    const platformId=randomUUID();
    await owner.query(`INSERT INTO platform_settings(id,country_code,currency,
      charging_rate_per_kwh,deferred_billing_enabled) VALUES($1,'IN','INR',10,true)`,
      [platformId]);
    await owner.query(`INSERT INTO platform_settings(id,country_code,currency,
      charging_rate_per_kwh) VALUES($1,'US','USD',20)`,[randomUUID()]);
    await owner.query('UPDATE organization_settings SET charging_rate_per_kwh=15 WHERE organization_id=$1',
      [ids.org]);
    assert.equal((await missingPrice()).components[0]?.pricePerUnit,'15.000000');
    await owner.query('UPDATE organization_settings SET charging_rate_per_kwh=NULL WHERE organization_id=$1',
      [ids.org]);
    assert.equal((await missingPrice()).components[0]?.pricePerUnit,'10.000000');
    const httpQr='http-price-qr-fixture-123';
    await owner.query(`INSERT INTO qr_codes(id,organization_id,station_id,evse_id,
      connector_id,public_code_hash,status,issued_at)
      VALUES($1,$2,$3,$4,$5,$6,'ACTIVE',now())`,
      [randomUUID(),ids.org,ids.station,httpEvse,httpConnector,
        createHash('sha256').update(httpQr).digest('hex')]);
    assert.equal((await new ChargingService(prisma,{} as never,
      new ChargingTariffSnapshotService(),admission).resolveQr(ids.user,httpQr)).canStart,true);
    const compatibleVehicle=randomUUID(),incompatibleVehicle=randomUUID();
    await owner.query(`INSERT INTO vehicles(id,user_id,brand,model) VALUES
      ($1,$3,'Test','Compatible'),($2,$3,'Test','Incompatible')`,
      [compatibleVehicle,incompatibleVehicle,ids.user]);
    await owner.query(`INSERT INTO vehicle_connectors(
      vehicle_id,connector_standard,charging_type) VALUES
      ($1,'IEC_62196_T2','AC'),($2,'CCS2','DC')`,
      [compatibleVehicle,incompatibleVehicle]);
    const [{AppModule},{OcppCommandWorker},{SessionTokenService},
      {HttpExceptionFilter},{RejectNulPipe},{OTP_DELIVERY}]=await Promise.all([
      import('../dist/app.module.js'),
      import('../dist/modules/ocpp/ocpp-command-worker.service.js'),
      import('../dist/modules/auth/session-tokens.js'),
      import('../dist/common/http-exception.filter.js'),
      import('../dist/common/reject-nul.pipe.js'),
      import('../dist/modules/auth/auth.service.js'),
    ]);
    const module=await Test.createTestingModule({imports:[AppModule]})
      .overrideProvider(OcppCommandWorker).useValue({notifyCommitted() {}})
      .overrideProvider(OTP_DELIVERY).useValue({send:async()=>{throw new Error('OTP not used')}})
      .compile();
    const app=module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    app.enableVersioning({type:VersioningType.URI,defaultVersion:'1'});
    app.useGlobalPipes(new RejectNulPipe(),new ValidationPipe({whitelist:true,
      forbidNonWhitelisted:true,transform:true}));
    app.useGlobalFilters(new HttpExceptionFilter());
    try{
      await app.init();await app.getHttpAdapter().getInstance().ready();
      app.get(OcppAdmissionState).bind(ids.device,admissionCredentialId,1n);
      const tokens=new SessionTokenService(prisma,
        Buffer.from(process.env.AUTH_SIGNING_KEY_BASE64,'base64'));
      const ownerToken=(await tokens.issue(ids.user)).accessToken;
      const otherToken=(await tokens.issue(otherUser)).accessToken;
      const request=(path:string,token:string,payload:object)=>app.inject({
        method:'POST',url:`/api/v1${path}`,payload,
        headers:{authorization:`Bearer ${token}`},
      });
      const snapshot=()=>owner.query(`SELECT
        (SELECT count(*)::int FROM charging_sessions) AS sessions,
        (SELECT count(*)::int FROM charger_commands) AS commands,
        (SELECT count(*)::int FROM outbox_events) AS outbox,
        (SELECT count(*)::int FROM payments) AS payments,
        (SELECT count(*)::int FROM wallet_transactions) AS wallet,
        (SELECT count(*)::int FROM invoices) AS invoices`);
      const startBody={connectorId:httpConnector,vehicleId:compatibleVehicle,
        idempotencyKey:'http-charging-start-123'};
      const beforeDenied=(await snapshot()).rows[0];
      const invalid=await request('/charging/sessions/start',ownerToken,
        {...startBody,vehicleId:null});
      assert.equal(invalid.statusCode,400,invalid.body);
      const foreignVehicle=await request('/charging/sessions/start',otherToken,
        {...startBody,vehicleId:compatibleVehicle});
      assert.equal(foreignVehicle.statusCode,404,foreignVehicle.body);
      const incompatible=await request('/charging/sessions/start',ownerToken,
        {...startBody,vehicleId:incompatibleVehicle});
      assert.equal(incompatible.statusCode,409,incompatible.body);
      assert.equal(incompatible.json().error.code,'VEHICLE_CONNECTOR_INCOMPATIBLE');
      assert.deepEqual((await snapshot()).rows[0],beforeDenied);
      await owner.query(`INSERT INTO station_closures(id,station_id,starts_at,ends_at)
        VALUES($1,$2,now()-interval '1 minute',now()+interval '1 hour')`,
        [randomUUID(),ids.station]);
      const closedStart=await request('/charging/sessions/start',ownerToken,startBody);
      assert.equal(closedStart.statusCode,409,closedStart.body);
      assert.equal(closedStart.json().error.code,'STATION_CLOSED');
      assert.deepEqual((await snapshot()).rows[0],beforeDenied);
      await owner.query('DELETE FROM station_closures WHERE station_id=$1',[ids.station]);
      const startedHttp=await request('/charging/sessions/start',ownerToken,startBody);
      assert.equal(startedHttp.statusCode,201,startedHttp.body);
      const httpSessionId=startedHttp.json().data.sessionId as string;
      assert.equal((await owner.query(`SELECT snapshot->'components'->0->>'pricePerUnit' AS rate
        FROM session_tariff_snapshots WHERE charging_session_id=$1`,[httpSessionId])).rows[0].rate,
        '10.000000');
      await owner.query('UPDATE platform_settings SET charging_rate_per_kwh=12 WHERE id=$1',
        [platformId]);
      assert.equal((await owner.query(`SELECT snapshot->'components'->0->>'pricePerUnit' AS rate
        FROM session_tariff_snapshots WHERE charging_session_id=$1`,[httpSessionId])).rows[0].rate,
        '10.000000');
      assert.equal((await missingPrice()).components[0]?.pricePerUnit,'12.000000');
      const httpCommandId=startedHttp.json().data.commandId as string;
      assert.equal(startedHttp.json().data.status,'START_REQUESTED');
      const afterStart=(await snapshot()).rows[0];
      const duplicate=await request('/charging/sessions/start',ownerToken,startBody);
      assert.equal(duplicate.statusCode,201,duplicate.body);
      assert.deepEqual(duplicate.json().data,startedHttp.json().data);
      const replayOther=await request('/charging/sessions/start',otherToken,startBody);
      assert.equal(replayOther.statusCode,409,replayOther.body);
      assert.deepEqual((await snapshot()).rows[0],afterStart);
      assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
        [httpSessionId])).rows[0].status,'START_REQUESTED');
      assert.equal((await owner.query('SELECT status FROM charger_commands WHERE id=$1',
        [httpCommandId])).rows[0].status,'PENDING');
      const httpPort={...port,evseId:httpEvse,connectorId:httpConnector};
      await store.ingest({sessionId:httpSessionId,port:httpPort,
        eventKey:'http-physical-begin-1',occurredAt:new Date(),source:'OCPP_1_6J',
        type:'TRANSACTION_STARTED',protocolTransactionId:'1003',meterWh:'0'});
      const beforeForeignStop=(await snapshot()).rows[0];
      const stopBody={idempotencyKey:'http-charging-stop-123'};
      const foreignStop=await request(`/charging/sessions/${httpSessionId}/stop`,
        otherToken,stopBody);
      assert.equal(foreignStop.statusCode,404,foreignStop.body);
      assert.deepEqual((await snapshot()).rows[0],beforeForeignStop);
      await owner.query("UPDATE stations SET status='INACTIVE' WHERE id=$1",[ids.station]);
      await owner.query("UPDATE organizations SET status='SUSPENDED' WHERE id=$1",[ids.org]);
      const stoppedHttp=await request(`/charging/sessions/${httpSessionId}/stop`,
        ownerToken,stopBody);
      assert.equal(stoppedHttp.statusCode,201,stoppedHttp.body);
      await owner.query("UPDATE organizations SET status='ACTIVE' WHERE id=$1",[ids.org]);
      await owner.query("UPDATE stations SET status='ACTIVE' WHERE id=$1",[ids.station]);
      assert.equal(stoppedHttp.json().data.status,'STOP_REQUESTED');
      const afterStop=(await snapshot()).rows[0];
      const duplicateStop=await request(`/charging/sessions/${httpSessionId}/stop`,
        ownerToken,stopBody);
      assert.equal(duplicateStop.statusCode,201,duplicateStop.body);
      assert.deepEqual(duplicateStop.json().data,stoppedHttp.json().data);
      assert.deepEqual((await snapshot()).rows[0],afterStop);
      assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
        [httpSessionId])).rows[0].status,'STOP_REQUESTED');
      console.log('PASS authenticated HTTP charging start/stop, ownership, idempotency and ACK separation');
    }finally{await app.close();}
    process.env.OCPP_COMMAND_WORKER_ENABLED='false';
    console.log('PASS authorized tariff-backed deferred charging and invoice accrual');
    const beforeFractional=await new WalletService(prisma).balances(ids.user,{currency:'INR'});
    const dueBefore=new Prisma.Decimal(beforeFractional.outstandingBills.find(x=>
      x.currency==='INR')?.amountDue??'0');
    const financialBefore=(await owner.query(`SELECT
      (SELECT count(*)::int FROM payments) AS payments,
      (SELECT count(*)::int FROM wallet_transactions) AS wallet`)).rows[0];
    for(const [opening,closing,energy,expected] of [
      ['1000.5','6000.5','5.000000','35.000000'],
      ['1000.5','1001.0','0.000500','0.007000'],
    ]){
      const fractionalSession=randomUUID();
      await owner.query(`INSERT INTO charging_sessions(
        id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,
        authorization_id,status,start_source,started_at,stopped_at,completed_at,
        start_meter_wh,end_meter_wh,energy_kwh,duration_seconds)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'COMPLETED','APP',
          now()-interval '1 minute',now(),now(),$9,$10,$11,60)`,
      [fractionalSession,ids.org,ids.user,ids.station,ids.device,ids.evse,
        ids.connector,ids.authorization,opening,closing,energy]);
      await owner.query(`INSERT INTO session_tariff_snapshots(
        id,organization_id,charging_session_id,currency,snapshot,calculated_at)
        VALUES($1,$2,$3,'INR',$4::jsonb,now())`,
      [randomUUID(),ids.org,fractionalSession,JSON.stringify(approvedSnapshot)]);
      const result=await accrual.accrue(fractionalSession);
      assert.equal(result.amount,expected);
      assert.deepEqual(await accrual.accrue(fractionalSession),result);
      const rows=await owner.query(`SELECT i.status,i.grand_total::text AS total,
        count(item.id)::int AS items FROM invoices i
        JOIN invoice_items item ON item.invoice_id=i.id
        WHERE i.charging_session_id=$1 GROUP BY i.id`,[fractionalSession]);
      assert.equal(rows.rows.length,1);
      assert.equal(rows.rows[0].status,'ISSUED');
      assert.equal(new Prisma.Decimal(rows.rows[0].total).toFixed(6),expected);
      assert.equal(rows.rows[0].items,1);
    }
    const afterFractional=await new WalletService(prisma).balances(ids.user,{currency:'INR'});
    const dueAfter=new Prisma.Decimal(afterFractional.outstandingBills.find(x=>
      x.currency==='INR')?.amountDue??'0');
    assert.equal(dueAfter.minus(dueBefore).toFixed(6),'35.007000');
    const financialAfter=(await owner.query(`SELECT
      (SELECT count(*)::int FROM payments) AS payments,
      (SELECT count(*)::int FROM wallet_transactions) AS wallet`)).rows[0];
    assert.deepEqual(financialAfter,financialBefore);
    console.log('PASS fractional register billing, step rounding, issued items and wallet liability without settlement');
    const historicalSessions:string[]=[];
    const createHistorical=async(txId:string,startAt:Date,stopAt:Date)=>{
      const sessionId=randomUUID();
      await owner.query(`INSERT INTO charging_sessions(
        id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,
        authorization_id,status,start_source,protocol_transaction_id,
        started_at,stopped_at,completed_at,duration_seconds)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'COMPLETED','APP',$9,$10,$11,$11,$12)`,
      [sessionId,ids.org,ids.user,ids.station,ids.device,gapEvse,gapConnector,
        gapAuth,txId,startAt,stopAt,
        BigInt(Math.floor((stopAt.getTime()-startAt.getTime())/1000)).toString()]);
      await owner.query(`INSERT INTO session_tariff_snapshots(
        id,organization_id,charging_session_id,currency,snapshot,calculated_at)
        VALUES($1,$2,$3,'INR',$4::jsonb,now())`,
      [randomUUID(),ids.org,sessionId,JSON.stringify(approvedSnapshot)]);
      historicalSessions.push(sessionId);
      return sessionId;
    };
    const addHistoricalMeter=async(sessionId:string,txId:string,at:Date,
      value:string,context:string)=>{
      const rawId=randomUUID();
      await owner.query(`INSERT INTO charger_events(id,organization_id,
        charging_device_id,protocol_version,action,message_id,direction,
        payload,received_at,processing_status)
        VALUES($1,$2,$3,'2.0.1','TransactionEvent',$4,'IN',$5::jsonb,
          now(),'PROCESSED')`,[rawId,ids.org,ids.device,randomUUID(),
          JSON.stringify({frame:{transactionInfo:{transactionId:txId},
            meterValue:[{timestamp:at.toISOString(),sampledValue:[{
              value:Number(value),measurand:'Energy.Active.Import.Register',
              context,location:'Outlet',
            }]}]}})]);
      await owner.query(`INSERT INTO meter_values(id,organization_id,
        charging_session_id,charging_device_id,station_id,evse_id,connector_id,
        measured_at,measurand,value,unit,context,source_protocol,raw_event_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,
          'Energy.Active.Import.Register',$9,'Wh',$10,'2.0.1',$11)`,
      [randomUUID(),ids.org,sessionId,ids.device,ids.station,gapEvse,gapConnector,
        at,value,context,rawId]);
    };
    const longStart=new Date(Date.now()-3*60*60_000);
    const longStop=new Date(Date.now()-60*60_000);
    const invalidStartId=await createHistorical('historical-mid-start',longStart,longStop);
    await addHistoricalMeter(invalidStartId,'historical-mid-start',
      new Date(longStart.getTime()+60*60_000),'100','Transaction.Begin');
    await addHistoricalMeter(invalidStartId,'historical-mid-start',longStop,
      '5100','Transaction.End');
    const invalidEndId=await createHistorical('historical-mid-end',longStart,longStop);
    await addHistoricalMeter(invalidEndId,'historical-mid-end',longStart,
      '100','Transaction.Begin');
    await addHistoricalMeter(invalidEndId,'historical-mid-end',
      new Date(longStart.getTime()+60*60_000),'5100','Transaction.End');
    const shortStart=new Date(Date.now()-2*60*60_000);
    const shortStop=new Date(shortStart.getTime()+6*60_000);
    const reversedId=await createHistorical('historical-reversed',shortStart,shortStop);
    await addHistoricalMeter(reversedId,'historical-reversed',
      new Date(shortStart.getTime()+4*60_000),'100','Transaction.Begin');
    await addHistoricalMeter(reversedId,'historical-reversed',
      new Date(shortStart.getTime()+2*60_000),'5100','Transaction.End');
    const conflictId=await createHistorical('historical-conflict',longStart,longStop);
    await addHistoricalMeter(conflictId,'historical-conflict',longStart,
      '100','Transaction.Begin');
    await addHistoricalMeter(conflictId,'historical-conflict',longStart,
      '101','Transaction.Begin');
    await addHistoricalMeter(conflictId,'historical-conflict',longStop,
      '5100','Transaction.End');
    const validId=await createHistorical('historical-valid-delayed',longStart,longStop);
    await addHistoricalMeter(validId,'historical-valid-delayed',
      new Date(longStart.getTime()+2*60_000),'1000.5','Transaction.Begin');
    await addHistoricalMeter(validId,'historical-valid-delayed',
      new Date(longStop.getTime()-2*60_000),'6000.5','Transaction.End');
    assert.equal(await rejected.recoverMissingMeters(),1);
    assert.equal(await rejected.recoverMissingMeters(),0);
    for(const invalidId of [invalidStartId,invalidEndId,reversedId,conflictId]){
      const state=(await owner.query(`SELECT energy_kwh FROM charging_sessions
        WHERE id=$1`,[invalidId])).rows[0];
      assert.equal(state.energy_kwh,null);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoices
        WHERE charging_session_id=$1`,[invalidId])).rows[0].n,0);
    }
    const historicalRecovered=await owner.query(`SELECT start_meter_wh::text AS opening,
      end_meter_wh::text AS closing,energy_kwh::text AS energy
      FROM charging_sessions WHERE id=$1`,[validId]);
    assert.equal(historicalRecovered.rows[0].opening,'1000.500000');
    assert.equal(historicalRecovered.rows[0].closing,'6000.500000');
    assert.equal(historicalRecovered.rows[0].energy,'5.000000');
    assert.equal((await accrual.accrue(validId)).amount,'35.000000');
    assert.equal((await accrual.accrue(validId)).amount,'35.000000');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoices
      WHERE charging_session_id=$1`,[validId])).rows[0].n,1);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM wallet_transactions
      WHERE charging_session_id=$1`,[validId])).rows[0].n,0);
    assert.equal(historicalSessions.length,5);
    console.log('PASS historical boundary timestamps, conflicts, delayed fractional recovery and one invoice');
    const addPhysicalBoundary=async(sessionId:string,txId:string,
      type:'TRANSACTION_STARTED'|'TRANSACTION_ENDED',eventAt:Date,
      measuredAt:Date,value:string)=>{
      const eventKey=`physical-boundary:${sessionId}:${type}`;
      await owner.query(`INSERT INTO charging_session_events(id,organization_id,
        charging_session_id,event_type,previous_status,new_status,source,
        occurred_at,event_data) VALUES($1,$2,$3,$4,'CHARGING','COMPLETED',
          'OCPP_2_0_1',$5,$6::jsonb)`,[randomUUID(),ids.org,sessionId,type,eventAt,
          JSON.stringify({eventKey,type,protocolTransactionId:txId,meterWh:value,
            meterLocation:'Outlet'})]);
      await owner.query(`INSERT INTO meter_values(id,organization_id,
        charging_session_id,charging_device_id,station_id,evse_id,connector_id,
        measured_at,measurand,value,unit,source_protocol,source_message_key)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,
          'Energy.Active.Import.Register',$9,'Wh','OCPP_2_0_1',$10)`,
      [randomUUID(),ids.org,sessionId,ids.device,ids.station,gapEvse,gapConnector,
        measuredAt,value,eventKey]);
    };
    const partialStart=new Date(Date.now()-60*60_000);
    const partialStop=new Date(partialStart.getTime()+6*60_000);
    const dueBeforePartial=new Prisma.Decimal((await new WalletService(prisma)
      .balances(ids.user,{currency:'INR'})).outstandingBills.find(x=>
      x.currency==='INR')?.amountDue??'0');
    const partialCases=[
      {tx:'partial-invalid-start',existing:'start',existingOffset:4,
        recoveredOffset:2,valid:false},
      {tx:'partial-valid-start',existing:'start',existingOffset:1,
        recoveredOffset:5,valid:true},
      {tx:'partial-invalid-end',existing:'end',existingOffset:2,
        recoveredOffset:4,valid:false},
      {tx:'partial-valid-end',existing:'end',existingOffset:5,
        recoveredOffset:1,valid:true},
      {tx:'partial-unverifiable-start',existing:'unverifiable',existingOffset:0,
        recoveredOffset:5,valid:false},
    ] as const;
    const partialIds=new Map<string,string>();
    for(const scenario of partialCases){
      const partialId=await createHistorical(scenario.tx,partialStart,partialStop);
      partialIds.set(scenario.tx,partialId);
      const existingStart=scenario.existing!=='end';
      await owner.query(`UPDATE charging_sessions SET
        start_meter_wh=$2,end_meter_wh=$3 WHERE id=$1`,
      [partialId,existingStart?'1000.5':null,existingStart?null:'6000.5']);
      if(scenario.existing!=='unverifiable'){
        await addPhysicalBoundary(partialId,scenario.tx,
          existingStart?'TRANSACTION_STARTED':'TRANSACTION_ENDED',
          existingStart?partialStart:partialStop,
          new Date(partialStart.getTime()+scenario.existingOffset*60_000),
          existingStart?'1000.5':'6000.5');
      }
      await addHistoricalMeter(partialId,scenario.tx,
        new Date(partialStart.getTime()+scenario.recoveredOffset*60_000),
        existingStart?'6000.5':'1000.5',
        existingStart?'Transaction.End':'Transaction.Begin');
    }
    assert.equal(await rejected.recoverMissingMeters(),2);
    assert.equal(await rejected.recoverMissingMeters(),0);
    for(const scenario of partialCases){
      const partialId=partialIds.get(scenario.tx)!;
      const row=(await owner.query(`SELECT energy_kwh::text AS energy
        FROM charging_sessions WHERE id=$1`,[partialId])).rows[0];
      assert.equal(row.energy,scenario.valid?'5.000000':null,scenario.tx);
      if(scenario.valid){
        assert.equal((await accrual.accrue(partialId)).amount,'35.000000');
        assert.equal((await accrual.accrue(partialId)).amount,'35.000000');
      }
      assert.equal((await owner.query(`SELECT count(*)::int AS n
        FROM invoices WHERE charging_session_id=$1`,[partialId])).rows[0].n,
        scenario.valid?1:0);
      assert.equal((await owner.query(`SELECT count(*)::int AS n
        FROM wallet_transactions WHERE charging_session_id=$1`,[partialId])).rows[0].n,0);
    }
    const dueAfterPartial=new Prisma.Decimal((await new WalletService(prisma)
      .balances(ids.user,{currency:'INR'})).outstandingBills.find(x=>
      x.currency==='INR')?.amountDue??'0');
    assert.equal(dueAfterPartial.minus(dueBeforePartial).toFixed(6),'70.000000');
    console.log('PASS partial boundary recovery uses actual persisted meter chronology');

    // Whole-Wh boundaries and last fractional readings from successful STOSHI-TEST
    // sessions, plus an explicitly synthetic terminal boundary for the unresolved case.
    const integerStops=[
      {name:'dec10',opening:'42',last:'127.9',closing:'135',start:'2026-12-10T07:31:01Z',stop:'2026-12-10T07:37:22Z',
        offsets:[-14_000],energy:'0.093000'},
      {name:'dec15-delayed',opening:'135',last:'197.7',closing:'428',start:'2026-12-15T10:40:23Z',stop:'2026-12-15T11:00:55Z',
        offsets:[-923_000],energy:'0.293000'},
      {name:'dec15-remote',opening:'428',last:'450.6',closing:'458',start:'2026-12-15T12:17:12Z',stop:'2026-12-15T12:19:52Z',
        offsets:[-27_000],energy:'0.030000'},
      {name:'synthetic-458',opening:'458',last:'458.1',closing:'458',start:'2026-12-16T11:19:08Z',stop:'2026-12-16T11:19:49Z',
        offsets:[-33_000,27_000,3_984_000],energy:'0.000000'},
    ];
    for(const sample of integerStops){
      const endedAt=new Date(sample.stop);
      const startedAt=new Date(sample.start);
      const sessionId=randomUUID();
      const protocolTransactionId=`whole-wh-${sample.name}`;
      await owner.query(`INSERT INTO charging_sessions(
        id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,
        authorization_id,status,start_source,protocol_transaction_id,started_at,start_meter_wh)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'STOP_REQUESTED','APP',$9,$10,$11)`,
      [sessionId,ids.org,ids.user,ids.station,ids.device,gapEvse,gapConnector,gapAuth,
        protocolTransactionId,startedAt,sample.opening]);
      await owner.query(`INSERT INTO session_tariff_snapshots(
        id,organization_id,charging_session_id,currency,snapshot,calculated_at)
        VALUES($1,$2,$3,'INR',$4::jsonb,now())`,
      [randomUUID(),ids.org,sessionId,JSON.stringify(approvedSnapshot)]);
      await owner.query(`INSERT INTO charging_session_events(id,organization_id,
        charging_session_id,event_type,previous_status,new_status,source,
        occurred_at,event_data) VALUES($1,$2,$3,'TRANSACTION_STARTED',
          'START_REQUESTED','CHARGING','OCPP_1_6J',$4,$5::jsonb)`,
      [randomUUID(),ids.org,sessionId,startedAt,JSON.stringify({
        eventKey:`${protocolTransactionId}:start`,type:'TRANSACTION_STARTED',
        protocolTransactionId,meterWh:sample.opening,meterLocation:'Outlet',
      })]);
      const hardwarePort={...port,evseId:gapEvse,connectorId:gapConnector};
      for(const offset of sample.offsets){
        await store.ingest({eventKey:`${protocolTransactionId}:meter:${offset}`,
          source:'OCPP_1_6J',type:'METER_READING',port:hardwarePort,sessionId,protocolTransactionId,
          occurredAt:new Date(endedAt.getTime()+offset),meterWh:sample.last});
      }
      const terminal={eventKey:`${protocolTransactionId}:stop`,source:'OCPP_1_6J',
        type:'TRANSACTION_ENDED',port:hardwarePort,sessionId,protocolTransactionId,
        occurredAt:endedAt,meterWh:sample.closing,integerMeterStop16:true} as const;
      await store.ingest(terminal);
      await store.ingest(terminal);
      const {rows:[row]}=await owner.query(`SELECT status,end_meter_wh::text AS closing,
        energy_kwh::text AS energy,stopped_at FROM charging_sessions WHERE id=$1`,[sessionId]);
      assert.deepEqual(row,{status:'COMPLETED',closing:Number(sample.closing).toFixed(6),
        energy:sample.energy,stopped_at:endedAt});
      const invoice=await accrual.accrue(sessionId);
      assert.equal(invoice.amount,new Prisma.Decimal(sample.energy).times(7).toFixed(6));
      assert.deepEqual(await accrual.accrue(sessionId),invoice);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoices WHERE charging_session_id=$1`,
        [sessionId])).rows[0].n,1);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM wallet_transactions WHERE charging_session_id=$1`,
        [sessionId])).rows[0].n,0);
    }
    console.log('PASS historical whole-Wh billing, buffered zero-energy fixture and idempotent invoices');
    const precisionSession=randomUUID(),precisionTx='precision-hold-201';
    const precisionStart=new Date(Date.now()-5000),precisionEnd=new Date(Date.now()-1000);
    await owner.query(`INSERT INTO charging_sessions(
      id,organization_id,user_id,station_id,charging_device_id,evse_id,connector_id,
      authorization_id,status,start_source,protocol_transaction_id,started_at,start_meter_wh)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'STOP_REQUESTED','APP',$9,$10,100)`,
    [precisionSession,ids.org,ids.user,ids.station,ids.device,gapEvse,gapConnector,gapAuth,
      precisionTx,precisionStart]);
    await owner.query(`INSERT INTO charging_session_events(id,organization_id,
      charging_session_id,event_type,previous_status,new_status,source,
      occurred_at,event_data) VALUES($1,$2,$3,'TRANSACTION_STARTED',
        'START_REQUESTED','CHARGING','OCPP_2_0_1',$4,$5::jsonb)`,
    [randomUUID(),ids.org,precisionSession,precisionStart,JSON.stringify({
      eventKey:'precision-start-201',type:'TRANSACTION_STARTED',
      protocolTransactionId:precisionTx,meterWh:'100',meterLocation:'Outlet',
    })]);
    await store.ingest({eventKey:'precision-end-201',source:'OCPP_2_0_1',
      type:'TRANSACTION_ENDED',port:gapPort,sessionId:precisionSession,
      protocolTransactionId:precisionTx,occurredAt:precisionEnd,meterWh:'100.0001'});
    const precision=await owner.query(`SELECT status,start_meter_wh::text AS opening,
      end_meter_wh::text AS closing,energy_kwh::text AS energy
      FROM charging_sessions WHERE id=$1`,[precisionSession]);
    assert.deepEqual(precision.rows[0],{status:'COMPLETED',opening:'100.000000',
      closing:'100.000100',energy:null});
    assert.equal((await owner.query(`SELECT payload->>'reason' AS reason FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='CHARGING_METER_RECONCILIATION_REQUIRED'`,
    [precisionSession])).rows[0].reason,'UNSUPPORTED_METER_PRECISION');
    assert.equal(await rejected.recoverMissingMeters(),0);
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM invoices
      WHERE charging_session_id=$1`,[precisionSession])).rows[0].count,0);
    console.log('PASS precision-only completed meter hold remains visible and cannot bill automatically');

  } finally {
    await prisma.onApplicationShutdown();
  }
} finally {
  await owner.end();
}
