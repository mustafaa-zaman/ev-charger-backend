import assert from 'node:assert/strict';
import test from 'node:test';
import { validOcpp16TransactionId } from '../src/modules/ocpp/ocpp16-transaction-id.js';

test('OCPP 1.6J remote stop accepts real positive decimal transaction IDs',()=>{
  for(const id of ['1','42','1002',String(Number.MAX_SAFE_INTEGER)])
    assert.equal(validOcpp16TransactionId(id),true,id);
});

test('OCPP 1.6J remote stop rejects malformed or overflowing IDs',()=>{
  for(const id of ['0','-1','01','1.0','1e3','42 OR 1=1','9007199254740992',''])
    assert.equal(validOcpp16TransactionId(id),false,id);
});
