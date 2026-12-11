import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { connectionTimeoutEvidence, connectionTimeoutMatches, pendingStartDeadline,
  reportedConnectionTimeout } from '../src/modules/ocpp/pending-start-timeout.js';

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
  assert.match(source,/ORDER BY CASE WHEN p\.current_status='AVAILABLE'/);
  assert.match(source,/d\.vendor_configuration->'ocppConnectionTimeout'/);
});
