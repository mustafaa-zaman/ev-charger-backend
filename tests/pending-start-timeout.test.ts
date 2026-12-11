import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectionTimeoutEvidence, pendingStartDeadline,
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
  assert.equal(pendingStartDeadline(first,45)?.toISOString(),
    '2026-01-01T00:00:45.000Z');
  assert.equal(pendingStartDeadline(first,null),null);
  assert.equal(pendingStartDeadline(null,45),null);
});
