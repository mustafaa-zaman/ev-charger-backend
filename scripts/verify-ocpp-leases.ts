// Durable multi-instance charger lease and split-brain regression against disposable Postgres.
import 'dotenv/config';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

if (!/^ev_charger_lease_verify(?:_[a-z0-9]+)?$/.test(process.env.DB_VERIFY_DATABASE ?? '')) {
  throw new Error('Use only the disposable lease verification database');
}
const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl = new URL(process.env.DATABASE_URL!);
ownerUrl.pathname = appUrl.pathname = `/${process.env.DB_VERIFY_DATABASE}`;
const owner = new pg.Client({ connectionString: ownerUrl.toString() });
await owner.connect();
try {
  await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
  await owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ev_charger_app');
  const org=randomUUID(),station=randomUUID(),device=randomUUID();
  await owner.query(`INSERT INTO organizations(id,name,slug,country_code,default_currency,
    default_timezone,status) VALUES($1,'Lease fixture',$2,'IN','INR','Asia/Kolkata','ACTIVE')`,
    [org,`ocpp-lease-${org.slice(0,8)}`]);
  await owner.query(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,
    country_code,latitude,longitude,timezone,status,opening_type,is_public)
    VALUES($1,$2,'Lease Station','lease-station','Fixture','Delhi','IN',28.6,77.2,
      'Asia/Kolkata','ACTIVE','24_HOURS',true)`,[station,org]);
  await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,
    protocol_version,charge_point_identity,connection_status)
    VALUES ($1,$2,$3,'1.6J','fenced-lease-device','DISCONNECTED')`,[device,org,station]);
  process.env.DATABASE_URL=appUrl.toString();
  const [{ PrismaService }, { OcppConnectionLeaseService },
    { OcppOperationsService }] = await Promise.all([
    import('../dist/database/prisma.service.js'),
    import('../dist/modules/ocpp/ocpp-connection-lease.service.js'),
    import('../dist/modules/ocpp/ocpp-operations.service.js'),
  ]);
  const prisma = new PrismaService();
  try {
    const expiredEvent=randomUUID();
    let transactionAttempts=0;
    await assert.rejects(prisma.withPlatformTransaction(async tx=>{
      transactionAttempts++;
      await tx.outboxEvent.create({data:{id:expiredEvent,aggregate_type:'CHARGING_DEVICE',
        aggregate_id:device,event_type:'OCPP_TEST_TRANSACTION_EXPIRED',payload:{},occurred_at:new Date()}});
      // Model a stalled fixture after a write. The normal transaction budget
      // expires and neither a commit nor an automatic retry is permitted.
      await delay(5_150);
    }),{code:'P2028'});
    assert.equal(transactionAttempts,1);
    assert.equal((await owner.query('SELECT count(*)::int AS count FROM outbox_events WHERE id=$1',
      [expiredEvent])).rows[0].count,0);
    console.log('PASS expired Prisma transaction rolls back and releases the database permit without retry');
    const operations=new OcppOperationsService(prisma);
    const first=new OcppConnectionLeaseService(prisma);
    const competitor=new OcppConnectionLeaseService(prisma);
    const epoch1=await first.acquire(device);
    assert.ok(epoch1 && epoch1>0n);
    assert.equal((await operations.snapshot()).activeGatewayLeases,1);
    assert.equal(first.hasLocalLease(device),true);
    assert.equal(await competitor.acquire(device),null);
    assert.equal(await first.valid(device,epoch1!),true);
    assert.equal(await first.renew(device,epoch1!),true);
    const reconnect=await first.acquire(device);
    assert.ok(reconnect && reconnect>epoch1);
    assert.equal(await first.valid(device,epoch1!),false);
    assert.equal(await first.release(device,epoch1!),false);
    assert.equal((await owner.query('SELECT connection_status FROM charging_devices WHERE id=$1',
      [device])).rows[0].connection_status,'CONNECTED');
    // Simulate dead node / GC pause: expired owner must be fenced and replaced.
    await owner.query(`UPDATE ocpp_connection_leases SET expires_at=now()-interval '1 second'
      WHERE charging_device_id=$1`,[device]);
    const epoch3=await competitor.acquire(device);
    assert.ok(epoch3 && epoch3>reconnect);
    assert.equal(await first.renew(device,reconnect!),false);
    assert.equal(await first.valid(device,reconnect!),false);
    assert.equal(await first.release(device,reconnect!),false);
    assert.equal(await competitor.valid(device,epoch3!),true);
    assert.equal((await owner.query('SELECT connection_status FROM charging_devices WHERE id=$1',
      [device])).rows[0].connection_status,'CONNECTED');
    assert.equal(await competitor.release(device,epoch3!),true);
    assert.equal(await competitor.release(device,epoch3!),false);
    assert.equal((await owner.query('SELECT connection_status FROM charging_devices WHERE id=$1',
      [device])).rows[0].connection_status,'DISCONNECTED');
    // A crashed owner leaves a stale CONNECTED projection until cleanup;
    // lease reaping must repair the projection without disturbing live leases.
    const abandoned=await first.acquire(device);
    assert.ok(abandoned && abandoned>epoch3);
    assert.equal(await first.release(device,reconnect),false);
    assert.equal(await first.renew(device,reconnect),false);
    assert.equal(await first.valid(device,abandoned),true);
    await owner.query(`UPDATE ocpp_connection_leases
      SET expires_at=now()-interval '1 second' WHERE charging_device_id=$1`,[device]);
    assert.equal(await competitor.reapExpired(),1);
    assert.equal(await competitor.reapExpired(),0);
    assert.equal(await first.renew(device,abandoned!),false);
    assert.equal((await owner.query('SELECT connection_status FROM charging_devices WHERE id=$1',
      [device])).rows[0].connection_status,'DISCONNECTED');
    const afterReap=await first.acquire(device);
    assert.ok(afterReap && afterReap>abandoned);
    assert.equal(await first.release(device,abandoned),false);
    assert.equal(await first.renew(device,abandoned),false);
    assert.equal(await first.valid(device,afterReap),true);
    assert.equal(await first.release(device,afterReap),true);
    const secondDevice=randomUUID();
    await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,
      protocol_version,charge_point_identity,connection_status)
      VALUES($1,$2,$3,'2.0.1','fenced-lease-device-201','DISCONNECTED')`,
    [secondDevice,org,station]);
    const locker=new pg.Client({connectionString:ownerUrl.toString()});
    await locker.connect();
    try {
      const lockerPid=(await locker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      for(const id of [device,secondDevice]){
        const previous=await first.acquire(id);
        assert.ok(previous);
        await owner.query(`UPDATE ocpp_connection_leases
          SET expires_at=clock_timestamp()+interval '1500 milliseconds'
          WHERE charging_device_id=$1`,[id]);
        await locker.query('BEGIN');
        // Hold a row lock without creating a new tuple version. UPDATE can
        // otherwise qualify the old expiry before waiting for this lock.
        await locker.query('SELECT epoch FROM ocpp_connection_leases WHERE charging_device_id=$1 FOR UPDATE',[id]);
        const renewal=first.renew(id,previous);
        try {
          let waiting=false;
          for(let attempt=0;attempt<100 && !waiting;attempt++){
            waiting=(await owner.query(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
              WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting`,[lockerPid])).rows[0].waiting;
            if(!waiting)await delay(10);
          }
          assert.equal(waiting,true,'renewal should reach the PostgreSQL row lock');
          await owner.query(`SELECT pg_sleep(GREATEST(0,
            EXTRACT(epoch FROM expires_at-clock_timestamp()))::double precision+0.05)
            FROM ocpp_connection_leases WHERE charging_device_id=$1`,[id]);
        } finally {
          await locker.query('COMMIT');
        }
        assert.equal(await renewal,false);
        const successor=await competitor.acquire(id);
        assert.ok(successor && successor>previous);
        assert.equal(await first.release(id,previous),false);
        assert.equal(await first.renew(id,previous),false);
        assert.equal(await competitor.valid(id,successor),true);
        assert.equal(await competitor.release(id,successor),true);
      }
    } finally {
      await locker.end();
    }
    console.log('PASS both charger versions reject a renewal delayed beyond expiry by a row lock');
    // Race many independent nodes: exactly one wins an unexpired lease.
    const racers=Array.from({length:8},()=>new OcppConnectionLeaseService(prisma));
    const claims=await Promise.all(racers.map(async lease=>({lease,epoch:await lease.acquire(device)})));
    assert.equal(claims.filter(x=>x.epoch!==null).length,1);
    const winner=claims.find(x=>x.epoch!==null)!;
    assert.equal(await winner.lease.release(device,winner.epoch!),true);
    const snapshot=await winner.lease.inspect();
    assert.equal(snapshot.active,0);
    assert.equal(snapshot.expired,0);
    assert.equal((await operations.snapshot()).activeGatewayLeases,0);
    const backlogFixture=randomUUID();
    await owner.query(`INSERT INTO outbox_events(id,aggregate_type,aggregate_id,
      event_type,payload,occurred_at) VALUES($1,'CHARGING_DEVICE',$2,
      'OCPP_SEQUENCE_GAP_DETECTED','{}'::jsonb,now()-interval '1 hour')`,
      [backlogFixture,device]);
    const backlog=await operations.snapshot();
    assert.equal(backlog.reconciliationBacklog,1);
    assert.ok(backlog.oldestReconciliationPendingAgeSeconds!==null &&
      backlog.oldestReconciliationPendingAgeSeconds>=3500,
      JSON.stringify(backlog));
    await owner.query('DELETE FROM outbox_events WHERE id=$1',[backlogFixture]);
    const alertSession=randomUUID(), physicalAlert=randomUUID(), meterAlert=randomUUID(),
      billingAlert=randomUUID();
    await owner.query(`INSERT INTO outbox_events(id,aggregate_type,aggregate_id,
      event_type,payload,occurred_at) VALUES
      ($1,'CHARGING_SESSION',$3,'CHARGING_RECONCILIATION_REQUIRED','{}',now()),
      ($2,'CHARGING_SESSION',$3,'CHARGING_METER_RECONCILIATION_REQUIRED','{}',now()),
      ($4,'CHARGING_SESSION',$3,'CHARGING_RECONCILIATION_REQUIRED',
        '{"reason":"INVOICE_UNRESOLVED"}',now())`,
    [physicalAlert,meterAlert,alertSession,billingAlert]);
    assert.equal((await operations.snapshot()).reconciliationBacklog,3);
    await owner.query(`INSERT INTO outbox_events(id,aggregate_type,aggregate_id,
      event_type,payload,occurred_at) VALUES
      ($1,'CHARGING_SESSION',$2,'CHARGING_RECONCILIATION_RESOLVED',
        jsonb_build_object('alertId',$3::text),now())`,
    [randomUUID(),alertSession,physicalAlert]);
    assert.equal((await operations.snapshot()).reconciliationBacklog,2);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM outbox_events
      WHERE id IN ($1,$2,$3)`,[physicalAlert,meterAlert,billingAlert])).rows[0].n,3);
    const { Ocpp201SequenceService, Ocpp201SequenceRejectedError } =
      await import('../dist/modules/ocpp/ocpp201-sequence.service.js');
    const sequences=new Ocpp201SequenceService(prisma);
    const raw0={eventType:'Started',seqNo:0,transactionInfo:{transactionId:'seq-fixture'}};
    const raw1={eventType:'Updated',seqNo:1,transactionInfo:{transactionId:'seq-fixture'}};
    assert.equal(await sequences.check(device,'seq-fixture',0,raw0),'NEW');
    await sequences.record(device,'seq-fixture',0,raw0);
    assert.equal(await new Ocpp201SequenceService(prisma).check(device,'seq-fixture',0,raw0),'REPLAY');
    await assert.rejects(sequences.check(device,'seq-fixture',0,
      {...raw0,eventType:'Ended'}),Ocpp201SequenceRejectedError);
    await sequences.record(device,'seq-fixture',2,
      {...raw1,seqNo:2});
    const gaps=await owner.query(`SELECT payload FROM outbox_events
      WHERE aggregate_id=$1 AND event_type='OCPP_SEQUENCE_GAP_DETECTED'`,
      [device]);
    assert.equal(gaps.rows.length,1);
    assert.equal(gaps.rows[0].payload.expectedSeq,1);
    assert.equal(gaps.rows[0].payload.receivedSeq,2);
    assert.equal(await sequences.check(device,'seq-fixture',1,raw1),'HISTORICAL');
    assert.equal(await sequences.check(device,'seq-fixture',3,
      {...raw1,seqNo:3}),'NEW');
    const pendingDevice=randomUUID(),pendingTx='concurrent-pending-fixture';
    await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,
      protocol_version,charge_point_identity,connection_status)
      VALUES($1,$2,$3,'2.0.1',$4,'DISCONNECTED')`,
      [pendingDevice,org,station,`pending-${pendingDevice}`]);
    const { OcppTransactionRepository,UnmatchedTransactionEvidenceError } =
      await import('../dist/modules/ocpp/ocpp-transaction.repository.js');
    const pendingRepository=new OcppTransactionRepository(prisma);
    const pendingIdentity={id:pendingDevice,organizationId:org,version:'2.0.1' as const};
    const pendingRaw={eventType:'Updated',timestamp:new Date().toISOString(),
      triggerReason:'MeterValuePeriodic',seqNo:1,
      transactionInfo:{transactionId:pendingTx},
      idToken:{idToken:'private-test-token',type:'Central'}};
    assert.deepEqual(await Promise.all([
      pendingRepository.stageUnmatched201(pendingIdentity,'concurrent-a',pendingRaw,pendingTx),
      pendingRepository.stageUnmatched201(pendingIdentity,'concurrent-b',pendingRaw,pendingTx),
    ]),[true,true]);
    assert.equal(await sequences.check(pendingDevice,pendingTx,1,pendingRaw,org),'PENDING');
    assert.equal(await pendingRepository.stageUnmatched201(pendingIdentity,
      'concurrent-a',pendingRaw,pendingTx),true);
    const reordered={idToken:pendingRaw.idToken,transactionInfo:pendingRaw.transactionInfo,
      seqNo:1,triggerReason:pendingRaw.triggerReason,timestamp:pendingRaw.timestamp,
      eventType:pendingRaw.eventType};
    assert.equal(await pendingRepository.stageUnmatched201(pendingIdentity,
      'concurrent-reordered',reordered,pendingTx),true);
    await sequences.record(pendingDevice,pendingTx,1,pendingRaw);
    const pendingNext={...pendingRaw,seqNo:2};
    assert.equal(await pendingRepository.stageUnmatched201(pendingIdentity,
      'concurrent-next',pendingNext,pendingTx),true);
    await sequences.record(pendingDevice,pendingTx,2,pendingNext);
    await assert.rejects(sequences.check(pendingDevice,pendingTx,1,
      {...pendingRaw,triggerReason:'EVDetected'},org),Ocpp201SequenceRejectedError);
    await assert.rejects(pendingRepository.stageUnmatched201(pendingIdentity,
      'concurrent-conflict',{...pendingRaw,triggerReason:'EVDetected'},pendingTx),
      UnmatchedTransactionEvidenceError);
    const staged=await owner.query(`SELECT payload,processing_status FROM charger_events
      WHERE charging_device_id=$1 AND action='TransactionEvent'`,[pendingDevice]);
    assert.equal(staged.rows.length,2);
    assert.ok(staged.rows.every(row=>row.processing_status==='PENDING'));
    assert.ok(staged.rows.every(row=>!JSON.stringify(row.payload).includes('private-test-token')));
    console.log('PASS OCPP 2.0.1 durable seqNo, replay fingerprint and unseen historical frames');
    console.log('PASS concurrent pending sequence deduplication, canonical replay and protected token audit');
    console.log('PASS Postgres multi-owner lease collision, epoch fencing, stale release, recovery and races');
  } finally {
    await prisma.onApplicationShutdown();
  }
} finally {
  await owner.end();
}
