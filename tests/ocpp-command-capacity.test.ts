import assert from 'node:assert/strict';
import { test } from 'node:test';
import WebSocket from 'ws';
import { OcppSchemaValidator } from '../src/modules/ocpp/schema-validator.js';
import { OcppCommandRouter, OcppCommandNotSentError, OcppCommandUnavailableError } from
  '../src/modules/ocpp/ocpp-command-router.js';
import { OcppGatewayService } from '../src/modules/ocpp/ocpp-gateway.service.js';

function fakeSocket(): WebSocket {
  return {
    readyState: WebSocket.OPEN,
    send: (_message: string, done: (error?: Error) => void) => done(),
    close: () => {},
  } as unknown as WebSocket;
}

test('per-charger command flood is capped at 32 pending calls and cleans up on shutdown', async () => {
  const router = new OcppCommandRouter(new OcppSchemaValidator());
  const socket = fakeSocket();
  router.connected('charger-a', '1.6J', socket);
  router.bootAccepted('charger-a', socket);
  const pending = Array.from({length:32},()=>router.sendCommand(
    'charger-a', '1.6J', 'Reset', {type:'Soft'}, 30_000));
  const failures = pending.map(command =>
    assert.rejects(command, /shutting down/i));
  assert.throws(()=>router.sendCommand('charger-a','1.6J','Reset',
    {type:'Soft'},30_000),OcppCommandUnavailableError);
  router.shutdown();
  await Promise.all(failures);
  assert.throws(()=>router.sendCommand('charger-a','1.6J','Reset',
    {type:'Soft'}),OcppCommandUnavailableError);
});

test('replacing a charger socket invalidates old pending commands and requires new Boot', async () => {
  const router = new OcppCommandRouter(new OcppSchemaValidator());
  const original=fakeSocket(),replacement=fakeSocket();
  router.connected('charger-b','1.6J',original);
  router.bootAccepted('charger-b',original);
  const pending=router.sendCommand('charger-b','1.6J','Reset',{type:'Soft'});
  const failure=assert.rejects(pending,/replaced/i);
  router.connected('charger-b','1.6J',replacement);
  await failure;
  assert.equal(router.ready('charger-b','1.6J'),false);
  assert.throws(()=>router.sendCommand('charger-b','1.6J','Reset',
    {type:'Soft'}),OcppCommandUnavailableError);
  router.bootAccepted('charger-b',replacement);
  assert.equal(router.ready('charger-b','1.6J'),true);
  router.disconnected('charger-b',original); // displaced close must not tear down successor.
  assert.equal(router.ready('charger-b','1.6J'),true);
  router.shutdown();
});

test('outgoing CALLs serialize per charger while independent chargers progress', async()=>{
  const router=new OcppCommandRouter(new OcppSchemaValidator());
  const sentA:string[]=[],sentB:string[]=[];
  const socketA={readyState:WebSocket.OPEN,
    send:(raw:string,done:(error?:Error)=>void)=>{sentA.push(raw);done();},close:()=>{}} as unknown as WebSocket;
  const socketB={readyState:WebSocket.OPEN,
    send:(raw:string,done:(error?:Error)=>void)=>{sentB.push(raw);done();},close:()=>{}} as unknown as WebSocket;
  router.connected('a','1.6J',socketA);router.bootAccepted('a',socketA);
  router.connected('b','1.6J',socketB);router.bootAccepted('b',socketB);
  const first=router.sendCommand('a','1.6J','Reset',{type:'Soft'});
  const second=router.sendCommand('a','1.6J','Reset',{type:'Hard'});
  const independent=router.sendCommand('b','1.6J','Reset',{type:'Soft'});
  assert.equal(sentA.length,1);
  assert.equal(sentB.length,1);
  assert.deepEqual(router.readyDeviceIds().sort(),['a','b']);
  const firstId=JSON.parse(sentA[0]!)[1] as string;
  assert.equal(router.receiveResponse('a',socketA,{type:'CALLRESULT',messageId:firstId,
    payload:{status:'Accepted'}}),true);
  assert.deepEqual(await first,{status:'Accepted'});
  assert.equal(sentA.length,2);
  const secondId=JSON.parse(sentA[1]!)[1] as string;
  assert.equal(router.receiveResponse('a',socketA,{type:'CALLERROR',messageId:secondId,
    code:'NotSupported',description:'No',details:{}}),true);
  await assert.rejects(second,/CALLERROR/);
  const otherId=JSON.parse(sentB[0]!)[1] as string;
  router.receiveResponse('b',socketB,{type:'CALLRESULT',messageId:otherId,
    payload:{status:'Accepted'}});
  assert.deepEqual(await independent,{status:'Accepted'});
  router.shutdown();
});

test('a queued CALL can expire before any socket write and is never sent',async()=>{
  const router=new OcppCommandRouter(new OcppSchemaValidator());
  const sent:string[]=[];
  const socket={readyState:WebSocket.OPEN,
    send:(raw:string,done:(error?:Error)=>void)=>{sent.push(raw);done();},
    close:()=>{}} as unknown as WebSocket;
  router.connected('charger','1.6J',socket);router.bootAccepted('charger',socket);
  const first=router.sendCommand('charger','1.6J','Reset',{type:'Soft'},5_000);
  const queued=router.sendCommand('charger','1.6J','Reset',{type:'Hard'},50);
  const expired=assert.rejects(queued,OcppCommandNotSentError);
  // The router deliberately unrefs production timeouts. Keep this synthetic
  // socket test alive long enough for the queued deadline to execute.
  await new Promise(resolve=>setTimeout(resolve,100));
  await expired;
  assert.equal(sent.length,1);
  const id=JSON.parse(sent[0]!)[1] as string;
  router.receiveResponse('charger',socket,{type:'CALLRESULT',messageId:id,
    payload:{status:'Accepted'}});
  assert.deepEqual(await first,{status:'Accepted'});
  assert.equal(sent.length,1);
  router.shutdown();
});

test('expired credentials reject new commands as proven unsent before router dispatch',async()=>{
  const devices={connectionAuthorized:async(_deviceId:string,_credentialId:string,
    allowRecovery=false)=>allowRecovery};
  const gateway=new OcppGatewayService(devices as never,undefined as never,
    undefined as never,undefined as never,undefined as never,undefined as never);
  const internals=gateway as unknown as {
    connectionCredentials:Map<string,string>;
    commands:{sendCommand:()=>Promise<Record<string,unknown>>};
  };
  internals.connectionCredentials.set('charger','expired-credential');
  let dispatches=0;
  internals.commands.sendCommand=async()=>{dispatches++;return {status:'Accepted'};};
  await assert.rejects(gateway.sendCommand('charger','1.6J',
    'RemoteStartTransaction',{idTag:'test'},15_000),OcppCommandNotSentError);
  await assert.rejects(gateway.sendCommand('charger','1.6J',
    'ReserveNow',{reservationId:1},15_000),OcppCommandNotSentError);
  assert.equal(dispatches,0);
  assert.deepEqual(await gateway.sendCommand('charger','1.6J',
    'RemoteStopTransaction',{transactionId:1},15_000),{status:'Accepted'});
  assert.equal(dispatches,1);
});

test('gateway classifies a router preflight rejection as unsent',async()=>{
  const devices={connectionAuthorized:async()=>true};
  const gateway=new OcppGatewayService(devices as never,undefined as never,
    undefined as never,undefined as never,undefined as never,undefined as never);
  const internals=gateway as unknown as {connectionCredentials:Map<string,string>};
  internals.connectionCredentials.set('charger','valid-credential');
  await assert.rejects(gateway.sendCommand('charger','1.6J',
    'RemoteStartTransaction',{idTag:'test'},15_000),OcppCommandNotSentError);
});
