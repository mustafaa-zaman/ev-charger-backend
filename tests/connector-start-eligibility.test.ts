import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectorStartEligible } from '../src/modules/ocpp/connector-start-eligibility.js';

const now=new Date();
const port={id:'port',evse_id:'evse',charging_device_id:'device',connector_number:1,
  current_status:'AVAILABLE',last_status_at:now,
  evse:{evse_numeric_id:1,status:'AVAILABLE'}};
function tx(controller='AVAILABLE',receivedAt=now,accepted=true) {
  let calls=0;
  return {chargerEvent:{findFirst:async()=>null},
    $queryRaw:async()=>++calls%2===1?
      (accepted?[{created_at:receivedAt}]:[]):[{status:controller}]} as never;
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

test('unresolved late physical start incident vetoes another admission',async()=>{
  const database={...tx(),chargerEvent:{findFirst:async()=>({id:'incident'})}} as never;
  assert.equal(await connectorStartEligible(database,port,'1.6J',false,
    new Date(now.getTime()-1000)),false);
});

test('unresolved late physical start incident fences sibling connectors on the EVSE',async()=>{
  const database={...tx(),chargerEvent:{findFirst:async(options:{where:{OR?:unknown[]}})=>{
    assert.equal(options.where.OR?.length,2);
    return {id:'incident'};
  }}} as never;
  assert.equal(await connectorStartEligible(database,{...port,id:'sibling-port'},'1.6J',false,
    new Date(now.getTime()-1000)),false);
});

test('server receipt proves current connection despite charger clock lag',async()=>{
  const connected=new Date(now.getTime()-30_000);
  const skewed={...port,last_status_at:new Date(now.getTime()-4*60_000)};
  assert.equal(await connectorStartEligible(tx(),skewed,'2.0.1',false,connected),true);
  assert.equal(await connectorStartEligible(tx('AVAILABLE',new Date(connected.getTime()-1)),
    skewed,'2.0.1',false,connected),false);
  assert.equal(await connectorStartEligible(tx('AVAILABLE',now,false),
    skewed,'2.0.1',false,connected),false);
  assert.equal(await connectorStartEligible(tx(),{...port,
    last_status_at:new Date(now.getTime()+4*60_000)},'2.0.1',false,connected),true);
  assert.equal(await connectorStartEligible(tx(),{...port,
    last_status_at:new Date(now.getTime()+6*60_000)},'2.0.1',false,connected),false);
});

test('one controller query serves multiple ports on the same charger',async()=>{
  let controllerQueries=0;
  const database={chargerEvent:{findFirst:async()=>null},
    $queryRaw:async(strings:TemplateStringsArray)=>{
    if(strings.join('').includes('ControllerStatus')){
      controllerQueries++;
      return [{status:'AVAILABLE'}];
    }
    return [{created_at:now}];
  }} as never;
  const cache=new Map<string,Promise<boolean>>();
  assert.equal(await connectorStartEligible(database,port,'1.6J',false,
    new Date(now.getTime()-1000)),true);
  assert.equal(await connectorStartEligible(database,{...port,id:'second-port'},
    '1.6J',false,new Date(now.getTime()-1000)),true);
  assert.equal(controllerQueries,2); // No cache when called through single-port policy.
  controllerQueries=0;
  const {connectorHardwareEvidenceSafe}=await import(
    '../src/modules/ocpp/connector-start-eligibility.js');
  assert.equal(await connectorHardwareEvidenceSafe(database,port,'1.6J',
    new Date(now.getTime()-1000),cache),true);
  assert.equal(await connectorHardwareEvidenceSafe(database,{...port,id:'second-port'},
    '1.6J',new Date(now.getTime()-1000),cache),true);
  assert.equal(controllerQueries,1);
});
