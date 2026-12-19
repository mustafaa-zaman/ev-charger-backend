import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChargerEvidence, ChargingPort } from '../src/modules/charging/contract.js';
import { decideChargingTransition } from '../src/modules/charging/lifecycle.js';
import { SimulatorAdapter } from '../src/modules/charging/simulator.adapter.js';
import { ChargingService } from '../src/modules/charging/charging.service.js';
import { ChargingDraftInvoiceService } from '../src/modules/charging/charging-draft-invoice.service.js';
import { Prisma } from '../src/generated/prisma/client.js';

const port: ChargingPort = {
  organizationId: 'org', stationId: 'station', deviceId: 'device',
  evseId: 'evse', connectorId: 'connector',
};

test('charging history releases the customer transaction before reading pending command progress',async()=>{
  let held=false;
  const now=new Date();
  const prisma={
    withRlsContext:async(_scope:unknown,work:(tx:unknown)=>Promise<unknown>)=>{
      held=true;
      try{return await work({chargingSession:{count:async()=>1,findMany:async()=>[{
        id:'session',status:'START_REQUESTED',created_at:now,started_at:null,stopped_at:null,
        energy_kwh:null,duration_seconds:null,
      }]}});}
      finally{held=false;}
    },
    withPlatformTransaction:async(work:(tx:unknown)=>Promise<unknown>)=>{
      assert.equal(held,false);
      return work({chargerCommand:{findMany:async()=>[]},
        chargingSessionEvent:{findMany:async()=>[{charging_session_id:'session'}]}});
    },
  };
  const charging=new ChargingService(prisma as never,{} as never,{} as never);
  const history=await charging.list('user',{page:1,limit:10});
  assert.equal(history.data[0]?.cancellationStatus,'PENDING');
});

test('acknowledgements never prove a physical start or stop', () => {
  assert.equal(decideChargingTransition('PENDING', { type: 'START_REQUESTED' }).status, 'START_REQUESTED');
  assert.equal(decideChargingTransition('START_REQUESTED', { type: 'START_ACKNOWLEDGED' }).status, 'START_REQUESTED');
  assert.equal(decideChargingTransition('START_REQUESTED', { type: 'TRANSACTION_STARTED' }).status, 'CHARGING');
  assert.equal(decideChargingTransition('CHARGING', { type: 'STOP_REQUESTED' }).status, 'STOP_REQUESTED');
  assert.equal(decideChargingTransition('STOP_REQUESTED', { type: 'STOP_ACKNOWLEDGED' }).status, 'STOP_REQUESTED');
  assert.equal(decideChargingTransition('STOP_REQUESTED', { type: 'TRANSACTION_ENDED' }).status, 'COMPLETED');
  assert.throws(() => decideChargingTransition('START_REQUESTED', { type: 'TRANSACTION_ENDED' }));
});

test('uncertain outcomes remain active for reconciliation', () => {
  assert.deepEqual(decideChargingTransition('CHARGING', { type: 'TIMEOUT' }), {
    status: 'CHARGING', changed: false, requiresReconciliation: true,
  });
  assert.deepEqual(decideChargingTransition('STOP_REQUESTED', {
    type: 'PHYSICAL_FAILURE', physicalOutcomeConfirmed: false,
  }), { status: 'STOP_REQUESTED', changed: false, requiresReconciliation: true });
  assert.equal(decideChargingTransition('CHARGING', {
    type: 'PHYSICAL_FAILURE', physicalOutcomeConfirmed: true,
  }).status, 'FAILED');
});

test('simulator emits distinct physical evidence after command acknowledgements', async () => {
  const evidence: ChargerEvidence[] = [];
  const simulator = new SimulatorAdapter(async (event) => { evidence.push(event); });
  const start = { commandId: 'start-1', sessionId: 'session-1', authorizationId: 'auth-1', idempotencyKey: 'tap-1', port };
  assert.equal((await simulator.start(start)).outcome, 'ACCEPTED');
  assert.deepEqual(await simulator.start(start), { commandId: 'start-1', outcome: 'ACCEPTED' });
  assert.equal(evidence.length, 0);
  const transactionId = await simulator.begin(port);
  assert.equal(evidence[0]?.type, 'TRANSACTION_STARTED');
  await simulator.meter(port, 1200n);
  assert.equal(evidence[1]?.type, 'METER_READING');
  await assert.rejects(simulator.meter(port, 1199n), /decrease/);
  assert.equal((await simulator.stop({
    commandId: 'stop-1', sessionId: 'session-1', protocolTransactionId: transactionId,
    idempotencyKey: 'tap-1', port,
  })).outcome, 'ACCEPTED');
  assert.equal(evidence.length, 2);
  await simulator.finish(port, 1500n);
  assert.equal(evidence[2]?.type, 'TRANSACTION_ENDED');
  assert.equal((evidence[2] as Extract<ChargerEvidence, { type: 'TRANSACTION_ENDED' }>).meterWh, '1500');
});

test('offline and busy ports reject commands; uncertain faults retain the transaction', async () => {
  const events: ChargerEvidence[] = [];
  const simulator = new SimulatorAdapter(async (event) => { events.push(event); });
  simulator.setOnline(port.deviceId, false);
  assert.equal((await simulator.start({
    commandId: 'offline', sessionId: 's1', authorizationId: 'a1', idempotencyKey: 'offline', port,
  })).reason, 'DEVICE_OFFLINE');
  simulator.setOnline(port.deviceId, true);
  assert.equal((await simulator.start({
    commandId: 'start', sessionId: 's1', authorizationId: 'a1', idempotencyKey: 'start', port,
  })).outcome, 'ACCEPTED');
  assert.equal((await simulator.start({
    commandId: 'busy', sessionId: 's2', authorizationId: 'a2', idempotencyKey: 'busy', port,
  })).reason, 'PORT_BUSY');
  await simulator.begin(port);
  await simulator.fault(port, 'CONNECTOR_FAULT', false);
  assert.equal(events.at(-1)?.type, 'PHYSICAL_FAILURE');
  await simulator.meter(port, 10n);
  await simulator.fault(port, 'DISCONNECTED', true);
  await assert.rejects(simulator.meter(port, 11n), /No matching/);
});

test('meter locations block a draft invoice only when registers provably differ',async()=>{
  const run=(boundaries:Array<[string,Record<string,unknown>]>)=>{
    const tx={$queryRaw:async()=>[],
      chargingSession:{findUnique:async()=>({status:'COMPLETED',duration_seconds:60n,
        start_meter_wh:new Prisma.Decimal(100),end_meter_wh:new Prisma.Decimal(200)})},
      invoice:{findFirst:async()=>null},
      chargingSessionEvent:{findMany:async()=>boundaries.map(([event_type,event_data])=>
        ({event_type,event_data}))},
      sessionTariffSnapshot:{findUnique:async()=>null}};
    return new ChargingDraftInvoiceService({withPlatformTransaction:
      async(work:(client:unknown)=>Promise<unknown>)=>work(tx)} as never).prepare('session');
  };
  // Reaching the tariff lookup means the location check accepted the records.
  const accepted=/tariff snapshot missing/,blocked=/meter locations are not verified/;
  const start='TRANSACTION_STARTED',end='TRANSACTION_ENDED';
  await assert.rejects(run([[start,{}],[end,{}]]),accepted);
  await assert.rejects(run([[start,{}],[end,{meterLocation:'Outlet'}]]),accepted);
  await assert.rejects(run([[start,{meterLocation:'Outlet'}],[end,{meterLocation:'Inlet'}]]),blocked);
  const mismatch:[string,Record<string,unknown>]=
    [end,{meterLocation:'Inlet',meterLocationMismatch:true}];
  await assert.rejects(run([[start,{meterLocation:'Outlet'}],mismatch]),blocked);
  await assert.rejects(run([[start,{meterLocation:'Outlet'}],mismatch,
    ['METER_EVIDENCE_RECOVERED',{meterLocation:'Outlet'}]]),accepted);
});
