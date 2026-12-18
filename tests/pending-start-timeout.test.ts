import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { connectionTimeoutEvidence, connectionTimeoutMatches, pendingStartDeadline,
  reportedConnectionTimeout } from '../src/modules/ocpp/pending-start-timeout.js';
import { OcppCommandWorker } from '../src/modules/ocpp/ocpp-command-worker.service.js';

test('1.6J and 2.0.1 use only charger-reported connection timeouts',()=>{
  assert.equal(reportedConnectionTimeout('1.6J',{
    configurationKey:[{key:'ConnectionTimeOut',value:'45'}]}),45);
  assert.equal(reportedConnectionTimeout('2.0.1',{
    getVariableResult:[{attributeStatus:'Accepted',attributeValue:'120',
      component:{name:'TxCtrlr'},variable:{name:'EVConnectionTimeout'}}]}),120);
  assert.equal(reportedConnectionTimeout('1.6J',{
    configurationKey:[{key:'ConnectionTimeOut',value:'0'}]}),null);
  assert.equal(reportedConnectionTimeout('2.0.1',{
    getVariableResult:[{attributeStatus:'UnknownVariable',attributeValue:'120',
      component:{name:'TxCtrlr'},variable:{name:'EVConnectionTimeout'}}]}),null);
  assert.equal(reportedConnectionTimeout('1.6J',{}),null);
  assert.equal(reportedConnectionTimeout('1.6J',{
    configurationKey:[{key:'ConnectionTimeOut',value:'1'},
      {key:'ConnectionTimeOut',value:'45'}]}),null);
  assert.equal(reportedConnectionTimeout('1.6J',{
    configurationKey:[{key:'ConnectionTimeOut',value:'1'}],
    unknownKey:['ConnectionTimeOut']}),null);
  assert.equal(reportedConnectionTimeout('2.0.1',{
    getVariableResult:[{attributeStatus:'Accepted',attributeValue:'1',
      attributeType:'Target',component:{name:'TxCtrlr'},variable:{name:'EVConnectionTimeout'}},
      {attributeStatus:'Accepted',attributeValue:'45',
        component:{name:'TxCtrlr'},variable:{name:'EVConnectionTimeout'}}]}),null);
  assert.equal(reportedConnectionTimeout('2.0.1',{
    getVariableResult:[{attributeStatus:'Accepted',attributeValue:'1',
      component:{name:'TxCtrlr',instance:'other'},variable:{name:'EVConnectionTimeout'}}]}),null);
  assert.equal(reportedConnectionTimeout('2.0.1',{
    getVariableResult:[{attributeStatus:'Accepted',attributeValue:'45',
      component:{name:'txctrlr'},variable:{name:'evconnectiontimeout'}}]}),45);
});

test('reconnect invalidates cached timeout and absence never invents a deadline',()=>{
  const first=new Date('2026-01-01T00:00:00Z');
  const later=new Date('2026-01-01T00:01:00Z');
  const evidence={ocppConnectionTimeout:{seconds:45,verifiedAt:first.toISOString()}};
  assert.equal(connectionTimeoutEvidence(evidence,first)?.seconds,45);
  assert.equal(connectionTimeoutEvidence(evidence,later),null);
  assert.equal(connectionTimeoutMatches(evidence,first,45,first.toISOString()),true);
  assert.equal(connectionTimeoutMatches(evidence,later,45,first.toISOString()),false);
  assert.equal(pendingStartDeadline(first,45)?.toISOString(),
    '2026-01-01T00:00:45.000Z');
  assert.equal(pendingStartDeadline(first,null),null);
  assert.equal(pendingStartDeadline(null,45),null);
});

test('December 10 incident has no justified firmware deadline without charger configuration',()=>{
  const dispatched=new Date('2026-12-10T07:14:36Z');
  const accepted=new Date('2026-12-10T07:14:39Z');
  const preparing=new Date('2026-12-10T07:19:17Z');
  const manualCancellation=new Date('2026-12-10T07:29:06Z');
  assert.ok(dispatched<accepted && accepted<preparing &&
    preparing<manualCancellation);
  assert.equal(pendingStartDeadline(accepted,null),null);
  // This is a deliberately synthetic reported value, not STOSHI-TEST firmware.
  // An ACK-based deadline is later than a dispatch-based deadline; recovery
  // additionally requires a subsequent server-received AVAILABLE frame.
  const reportedSeconds=45;
  assert.equal(pendingStartDeadline(accepted,reportedSeconds)?.toISOString(),
    '2026-12-10T07:15:24.000Z');
  assert.ok(pendingStartDeadline(accepted,reportedSeconds)!>
    pendingStartDeadline(dispatched,reportedSeconds)!);
});

test('recovery ordering does not hide a newer eligible candidate behind 40 stale ones',()=>{
  const candidates=Array.from({length:41},(_,index)=>({
    id:`stale-${index}`,freshAvailable:true,currentTimeout:false,createdAt:index,
  }));
  candidates.push({id:'new-eligible',freshAvailable:true,currentTimeout:true,createdAt:42});
  const ordered=[...candidates].sort((a,b)=>{
    const aRank=a.freshAvailable&&a.currentTimeout?0:1;
    const bRank=b.freshAvailable&&b.currentTimeout?0:1;
    return aRank-bRank||a.createdAt-b.createdAt;
  });
  assert.equal(ordered[0]!.id,'new-eligible');
  const source=readFileSync(new URL('../src/modules/ocpp/ocpp-pending-start.service.ts',import.meta.url),'utf8');
  assert.match(source,/ORDER BY CASE WHEN c\.current_status='AVAILABLE'/);
  assert.match(source,/d\.vendor_configuration->'ocppConnectionTimeout'/);
  assert.match(source,/\$\{currentAvailableAfterStartTimeout\}/);
  const evidence=readFileSync(new URL('../src/modules/ocpp/connector-start-eligibility.ts',import.meta.url),'utf8');
  assert.match(evidence,/available\.recorded_at >= COALESCE/);
  assert.match(evidence,/p\.status='PREPARING'/);
  assert.match(evidence,/p\.created_at<=available\.created_at/);
  assert.match(evidence,/other\.status<>'PREPARING'/);
  assert.match(evidence,/GROUP BY latest\.recorded_at/);
});

test('independent recovery failures leave subsequent work and heartbeat running',async()=>{
  const called:string[]=[];
  const step=(name:string)=>async()=>{called.push(name);return 0;};
  const worker=new OcppCommandWorker(
    {reconcileExpired:step('commands.reconcile'),
      drainLocalPending:step('commands.dispatch')} as never,
    {reconcileRejected:step('sessions.rejected'),
      resolveStartedCommandAlerts:async()=>{called.push('starts.resolveAlerts');
        throw new Error('start alert fixture');},
      recoverNeverSent:step('sessions.unsent'),scan:step('sessions.scan'),
      recoverMissingMeters:step('meters.reconcile'),
      resolveCompletedStopAlerts:step('stops.resolveAlerts')} as never,
    {recoverMissing:async()=>{called.push('invoices.recover');throw new Error('invoice fixture');}} as never,
    {snapshot:async()=>{called.push('worker.heartbeat');return {unknownCommands:0,expiredGatewayLeases:0,
      reconciliationBacklog:0,stalledChargingSessions:0,
      completedUnbilledMeterSessions:0,completedUninvoicedSessions:0};}} as never,
    {reapExpired:step('leases.reap')} as never,
    {reconcilePending201:step('gateway.reconcile')} as never,
    {reconcile:async()=>{called.push('reservations.reconcile');throw new Error('reservation fixture');},
      remind:step('reservations.remind')} as never,
    {recoverTimedOut:async()=>{called.push('pending.recover');
      throw new Error('fixture failure');}} as never);
  await worker.tick();
  assert.deepEqual(called,['commands.dispatch','leases.reap','commands.reconcile','starts.resolveAlerts',
    'sessions.rejected',
    'sessions.unsent','pending.recover','sessions.scan',
    'meters.reconcile','gateway.reconcile','invoices.recover',
    'reservations.reconcile','stops.resolveAlerts','worker.heartbeat']);
  await worker.onModuleDestroy();
});

test('an active maintenance pass cannot block the next dispatch scan',async()=>{
  let release!:()=>void;
  const hold=new Promise<void>(resolve=>{release=resolve;});
  let scans=0;
  const worker=new OcppCommandWorker({
    drainLocalPending:async(_limit:number,wait:boolean)=>{assert.equal(wait,false);scans++;},
  } as never,{} as never,{} as never,{} as never,{
    reapExpired:async()=>{await hold;throw new Error('fixture maintenance failure');},
  } as never,{} as never,{} as never,{} as never);
  try{
    const active=assert.rejects(worker.tick(),/fixture maintenance failure/);
    await new Promise(resolve=>setImmediate(resolve));
    await worker.tick();
    assert.equal(scans,2);
    release();
    await active;
  } finally { release(); await worker.onModuleDestroy(); }
});

test('commit hints coalesce during a busy scan and trigger one follow-up scan',async()=>{
  const first=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const followUp=Promise.withResolvers<void>();
  let scans=0;
  const worker=new OcppCommandWorker({
    drainLocalPending:async()=>{
      if(++scans===1){first.resolve();await release.promise;}
      else followUp.resolve();
    },
  } as never,{} as never,{} as never,{} as never,{
    assertReady:async()=>{},
  } as never,{} as never,{} as never,{} as never);
  const previousEnabled=process.env.OCPP_COMMAND_WORKER_ENABLED;
  const previousKey=process.env.OCPP_COMMAND_KEY_BASE64;
  process.env.OCPP_COMMAND_WORKER_ENABLED='true';
  process.env.OCPP_COMMAND_KEY_BASE64=Buffer.alloc(32).toString('base64');
  const deadline=setTimeout(()=>followUp.reject(new Error('Wake did not run')),500);
  try {
    await worker.onModuleInit();
    worker.notifyCommitted();
    await Promise.race([first.promise,followUp.promise]);
    worker.notifyCommitted();
    worker.notifyCommitted();
    assert.equal(scans,1);
    release.resolve();
    await followUp.promise;
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(scans,2);
  } finally {
    clearTimeout(deadline);
    release.resolve();
    await worker.onModuleDestroy();
    if(previousEnabled===undefined)delete process.env.OCPP_COMMAND_WORKER_ENABLED;
    else process.env.OCPP_COMMAND_WORKER_ENABLED=previousEnabled;
    if(previousKey===undefined)delete process.env.OCPP_COMMAND_KEY_BASE64;
    else process.env.OCPP_COMMAND_KEY_BASE64=previousKey;
  }
});
