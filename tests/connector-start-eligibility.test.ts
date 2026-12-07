import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectorStartEligible } from '../src/modules/ocpp/connector-start-eligibility.js';

const now=new Date();
const port={id:'port',charging_device_id:'device',connector_number:1,
  current_status:'AVAILABLE',last_status_at:now,
  evse:{evse_numeric_id:1,status:'AVAILABLE'}};
function tx(controller='AVAILABLE') {
  return {$queryRaw:async()=>[{status:controller}]} as never;
}

test('1.6J allows fresh cable-first evidence but controller faults veto starts',async()=>{
  const preparing={...port,current_status:'PREPARING',evse:{...port.evse,status:'PREPARING'}};
  assert.equal(await connectorStartEligible(tx(),preparing,'1.6J',false,
    new Date(now.getTime()-1000)),true);
  assert.equal(await connectorStartEligible(tx('FAULTED'),preparing,'1.6J',false,
    new Date(now.getTime()-1000)),false);
  assert.equal(await connectorStartEligible(tx('UNAVAILABLE'),port,'1.6J',false,
    new Date(now.getTime()-1000)),false);
  assert.equal(await connectorStartEligible(tx(),{...preparing,evse:{...port.evse,
    status:'CHARGING'}},'1.6J',false,new Date(now.getTime()-1000)),false);
});

test('idle status remains current on one connection; reconnect and Occupied remain blocked',async()=>{
  assert.equal(await connectorStartEligible(tx(),port,'2.0.1',false,
    new Date(now.getTime()+1000)),false);
  assert.equal(await connectorStartEligible(tx(),{...port,
    last_status_at:new Date(now.getTime()-6*60_000)},'2.0.1',false,
    new Date(now.getTime()-7*60_000)),true);
  assert.equal(await connectorStartEligible(tx(),{...port,current_status:'UNKNOWN',
    evse:{...port.evse,status:'UNKNOWN'}},'2.0.1',false,
    new Date(now.getTime()-1000)),false);
  assert.equal(await connectorStartEligible(tx(),port,'2.0.1',false,
    new Date(now.getTime()-1000)),true);
});

test('reservation and busy-state protections remain strict',async()=>{
  assert.equal(await connectorStartEligible(tx(),{...port,current_status:'RESERVED',
    evse:{...port.evse,status:'RESERVED'}},'1.6J',false,
    new Date(now.getTime()-1000)),false);
  assert.equal(await connectorStartEligible(tx(),{...port,current_status:'RESERVED',
    evse:{...port.evse,status:'RESERVED'}},'1.6J',true,
    new Date(now.getTime()-1000)),true);
  assert.equal(await connectorStartEligible(tx(),{...port,current_status:'FAULTED'},
    '1.6J',true,new Date(now.getTime()-1000)),false);
});
