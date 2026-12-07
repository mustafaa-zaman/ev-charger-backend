import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectedEvseStatus } from '../src/modules/ocpp/evse-status-projection.js';

const stopAt=new Date('2026-12-07T10:00:00Z');
const before=new Date(stopAt.getTime()-1000);
const after=new Date(stopAt.getTime()+1000);
const physical={id:'physical',current_status:'AVAILABLE',last_status_at:before};
const second={id:'second',current_status:'AVAILABLE',last_status_at:after};

function state(ports:typeof physical[],active=false,ended=true){
  const tx={connector:{findMany:async()=>ports},
    chargingSession:{findFirst:async(arg:{where:{status?:unknown}})=>
      arg.where.status?(active?{id:'active'}:null):
        ended?{connector_id:'physical',stopped_at:stopAt}:null}};
  return projectedEvseStatus(tx as never,'evse');
}

test('pre-stop availability and another connector cannot release an ended EVSE',async()=>{
  assert.equal(await state([physical,second]),'FINISHING');
  assert.equal(await state([physical,second],true),'CHARGING');
});

test('post-stop physical status, even observed before delayed end, releases EVSE',async()=>{
  assert.equal(await state([{...physical,last_status_at:after},second]),'AVAILABLE');
  assert.equal(await state([{...physical,last_status_at:after,
    current_status:'FAULTED'},second]),'FAULTED');
});

test('out-of-order duplicate evidence does not clear finishing state',async()=>{
  assert.equal(await state([{...physical,last_status_at:stopAt},second]),'FINISHING');
  assert.equal(await state([{...physical,current_status:'PREPARING'},second]),'FINISHING');
});
