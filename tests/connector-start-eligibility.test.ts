import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectorStartEligible } from '../src/modules/ocpp/connector-start-eligibility.js';

const now=new Date();
const port={id:'port',evse_id:'evse',charging_device_id:'device',connector_number:1,
  current_status:'AVAILABLE',last_status_at:now,
  evse:{evse_numeric_id:1,status:'AVAILABLE'}};
function tx(controller='AVAILABLE',current=true,incident=false) {
  return {$queryRaw:async()=>[{eligible:current&&!incident,
    controller_ready:controller==='AVAILABLE'}]} as never;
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
  assert.equal(await connectorStartEligible(tx('AVAILABLE',false),port,'2.0.1',false,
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
  assert.equal(await connectorStartEligible(tx('AVAILABLE',true,true),port,'1.6J',false,
    new Date(now.getTime()-1000)),false);
});

test('unresolved late physical start incident fences sibling connectors on the EVSE',async()=>{
  const database={$queryRaw:async(strings:TemplateStringsArray,...parameters:unknown[])=>{
    const sql=strings.join('');
    assert.match(sql,/e.payload->'connectorId'=to_jsonb\(c.id\)/);
    assert.match(sql,/e.payload->'evseId'=to_jsonb\(/);
    assert.ok(parameters.includes(port.evse_id));
    return [{eligible:false,controller_ready:true}];
  }} as never;
  assert.equal(await connectorStartEligible(database,{...port,id:'sibling-port'},'1.6J',false,
    new Date(now.getTime()-1000)),false);
});

test('validated current-connection evidence tolerates charger clock lag',async()=>{
  const connected=new Date(now.getTime()-30_000);
  const skewed={...port,last_status_at:new Date(now.getTime()-4*60_000)};
  assert.equal(await connectorStartEligible(tx(),skewed,'2.0.1',false,connected),true);
  assert.equal(await connectorStartEligible(tx('AVAILABLE',false),
    skewed,'2.0.1',false,connected),false);
  assert.equal(await connectorStartEligible(tx(),{...port,
    last_status_at:new Date(now.getTime()+120_000)},'2.0.1',false,connected),false);
});

test('one controller query serves multiple ports on the same charger',async()=>{
  let controllerQueries=0;
  const database={$queryRaw:async(_strings:TemplateStringsArray,...parameters:unknown[])=>{
    const controller=parameters.find(param=>(param as {sql?:string}).sql?.includes('ControllerStatus'));
    if (controller) controllerQueries++;
    return [{eligible:true,controller_ready:true}];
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
  const connectedAt=new Date(now.getTime()-1000);
  assert.deepEqual(await Promise.all([
    connectorHardwareEvidenceSafe(database,port,'1.6J',connectedAt,cache),
    connectorHardwareEvidenceSafe(database,{...port,id:'second-port'},'1.6J',connectedAt,cache),
  ]),[true,true]);
  assert.equal(controllerQueries,1);
});
