import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { test } from 'node:test';
import WebSocket from 'ws';
import { OcppSchemaValidator } from '../src/modules/ocpp/schema-validator.js';
import { OcppCommandRouter, OcppCommandNotSentError, OcppCommandUnavailableError } from
  '../src/modules/ocpp/ocpp-command-router.js';
import { OcppGatewayService } from '../src/modules/ocpp/ocpp-gateway.service.js';
import { OcppCommandOutbox } from '../src/modules/ocpp/ocpp-command-outbox.service.js';
import { OcppOperatorService } from '../src/modules/ocpp/ocpp-operator.service.js';
import { assertRemoteStartProfile16, nextStartProfile, operatorRequest } from
  '../src/modules/ocpp/ocpp-operator-commands.js';
import { DatabaseAdmission, DatabaseCapacityError, withDatabaseWorkload } from
  '../src/database/database-admission.js';
import { HealthController } from '../src/modules/health/health.controller.js';
import { diagnosticAction, diagnosticCode, diagnosticId, diagnosticPort,
  diagnosticUntrustedIdentity,traceOcppSocket } from
  '../src/modules/ocpp/ocpp-diagnostics.js';

test('station-level trigger scope: 1.6J connectorId 0 is valid, 2.0.1 rejects it',()=>{
  assert.deepEqual(operatorRequest('TRIGGER','1.6J','device',
    {message:'StatusNotification',port:0},1).wire,
    {requestedMessage:'StatusNotification',connectorId:0});
  assert.throws(()=>operatorRequest('TRIGGER','2.0.1','device',
    {message:'StatusNotification',port:0},1),/Station-level trigger scope is unsupported/);
  for(const version of ['1.6J','2.0.1'] as const){
    const request=operatorRequest('TRIGGER',version,'device',
      {message:'StatusNotification',port:1},1);
    assert.deepEqual(request.wire,version==='1.6J'?
      {requestedMessage:'StatusNotification',connectorId:1}:
      {requestedMessage:'StatusNotification',evse:{id:1}});
  }
});

test('2.0.1 credential response must match the complete variable target',()=>{
  const operator=new OcppOperatorService({} as never,{} as never) as unknown as {
    sanitizedResult:(row:unknown,wire:unknown,reply:unknown)=>{status:string};
  };
  const row={command_type:'OPERATOR_ROTATE',protocol_version:'2.0.1'};
  const wire={setVariableData:[{attributeType:'Actual',component:{name:'SecurityCtrlr'},
    variable:{name:'BasicAuthPassword'}}]};
  const response=(component:Record<string,unknown>,variable:Record<string,unknown>,
    attributeType='Actual')=>({setVariableResult:[{attributeStatus:'Accepted',
      attributeType,component,variable}]});
  const component={name:'SecurityCtrlr'},variable={name:'BasicAuthPassword'};
  assert.equal(operator.sanitizedResult(row,wire,response(component,variable)).status,'Accepted');
  assert.equal(operator.sanitizedResult(row,wire,{setVariableResult:[{
    attributeStatus:'RebootRequired',component,variable}]}).status,'RebootRequired');
  for(const mismatch of [
    response({...component,instance:'other'},variable),
    response(component,{...variable,instance:'other'}),
    response(component,variable,'Target'),
    response({...component,evse:{id:1}},variable),
  ])assert.throws(()=>operator.sanitizedResult(row,wire,mismatch),
    /Uncertain configuration outcome/);
});

test('2.0.1 variable replies use schema defaults and case-insensitive full target identity',()=>{
  const operator=new OcppOperatorService({} as never,{} as never) as unknown as {
    sanitizedResult:(row:unknown,wire:unknown,reply:unknown)=>{status:string;result?:unknown};
  };
  const target={component:{name:'SecurityCtrlr',instance:'Primary',evse:{id:2,connectorId:1}},
    variable:{name:'BasicAuthPassword',instance:'Local'}};
  const matched={component:{name:'securityctrlr',instance:'PRIMARY',evse:{id:2,connectorId:1}},
    variable:{name:'basicauthpassword',instance:'local'}};
  const rotate={command_type:'OPERATOR_ROTATE',protocol_version:'2.0.1'};
  const setWire={setVariableData:[{attributeType:'Actual',...target}]};
  assert.equal(operator.sanitizedResult(rotate,setWire,{setVariableResult:[{
    attributeStatus:'Accepted',...matched}]}).status,'Accepted');
  for(const wrong of [
    {...matched,component:{...matched.component,instance:'other'}},
    {...matched,variable:{...matched.variable,instance:'other'}},
    {...matched,component:{...matched.component,evse:{id:2,connectorId:2}}},
  ])assert.throws(()=>operator.sanitizedResult(rotate,setWire,{setVariableResult:[{
    attributeStatus:'Accepted',...wrong}]}),/Uncertain configuration outcome/);
  assert.throws(()=>operator.sanitizedResult(rotate,setWire,{setVariableResult:[
    {attributeStatus:'Accepted',...matched},{attributeStatus:'Accepted',...matched}]}),
  /Uncertain configuration outcome/);

  const read={command_type:'OPERATOR_CONFIG_READ',protocol_version:'2.0.1'};
  const readWire={getVariableData:[{...target}]};
  const valid=operator.sanitizedResult(read,readWire,{getVariableResult:[{
    attributeStatus:'Accepted',attributeValue:'redacted-value',...matched}]});
  assert.equal(valid.status,'Accepted');
  assert.equal((valid.result as unknown[]).length,1);
  for(const result of [
    [{attributeStatus:'Accepted',attributeValue:'wrong',...matched,
      component:{...matched.component,evse:{id:3,connectorId:1}}}],
    [{attributeStatus:'Accepted',attributeValue:'one',...matched},
      {attributeStatus:'Accepted',attributeValue:'two',...matched}],
  ])assert.equal(operator.sanitizedResult(read,readWire,
    {getVariableResult:result}).status,'ResponseMismatch');
});

test('1.6J composite ACK distinguishes wire acceptance from a usable target schedule',()=>{
  const operator=new OcppOperatorService({} as never,{} as never) as unknown as {
    sanitizedResult:(row:unknown,wire:unknown,reply:unknown)=>{
      status:string;result?:Record<string,unknown>};
  };
  const row={command_type:'OPERATOR_COMPOSITE',protocol_version:'1.6J'};
  const wire={connectorId:1,duration:900};
  const schedule={chargingRateUnit:'A',chargingSchedulePeriod:[{startPeriod:0,limit:16}]};
  for(const reply of [{status:'Accepted'},
    {status:'Accepted',connectorId:2,scheduleStart:new Date().toISOString(),chargingSchedule:schedule}]){
    const result=operator.sanitizedResult(row,wire,reply);
    assert.equal(result.status,'ResponseMismatch');
    assert.equal(result.result?.reportedStatus,'Accepted');
  }
  const valid=operator.sanitizedResult(row,wire,{status:'Accepted',connectorId:1,
    scheduleStart:new Date().toISOString(),chargingSchedule:schedule});
  assert.equal(valid.status,'Accepted');
  assert.deepEqual(valid.result?.periods,[{startPeriod:0,limit:16}]);
});

test('1.6J staged remote-start profile rejects an expired validity window',()=>{
  const expired=new Date(Date.now()-60_000).toISOString();
  const profile={chargingProfileId:25,stackLevel:0,chargingProfilePurpose:'TxProfile',
    chargingProfileKind:'Relative',validTo:expired,chargingSchedule:{duration:600,
      chargingRateUnit:'A',chargingSchedulePeriod:[{startPeriod:0,limit:16}]}};
  assert.throws(()=>assertRemoteStartProfile16(2,profile),
    {code:'INVALID_OCPP_OPERATOR_REQUEST'});
  assert.throws(()=>nextStartProfile({connectorId:2,chargingProfileId:25,stackLevel:0,
    chargingProfilePurpose:'TxProfile',chargingProfileKind:'Relative',validTo:expired,
    chargingRateUnit:'A',duration:600,periods:[{startPeriod:0,limit:16}]}),
  {code:'INVALID_OCPP_OPERATOR_REQUEST'});
});

function fakeSocket(): WebSocket {
  return {
    readyState: WebSocket.OPEN,
    send: (_message: string, done: (error?: Error) => void) => done(),
    close: () => {},
  } as unknown as WebSocket;
}

function bindReadyFixture(gateway:OcppGatewayService,socket:WebSocket,
  credentialId='credential'){
  const internal=gateway as unknown as {connections:Map<string,WebSocket>;
    connectionEpochs:Map<string,bigint>;connectionCredentials:Map<string,string>;
    commands:OcppCommandRouter};
  internal.connections.set('charger',socket);
  internal.connectionEpochs.set('charger',1n);
  internal.connectionCredentials.set('charger',credentialId);
  internal.commands.connected('charger','1.6J',socket);
  internal.commands.bootAccepted('charger',socket);
}

for(const version of ['1.6J','2.0.1'] as const){
  test(`${version} failed credential confirmation releases only its owned lease`,async()=>{
    const released:bigint[]=[];
    const socket=new class extends EventEmitter {
      readyState:number=WebSocket.OPEN;
      close(code:number){this.readyState=WebSocket.CLOSED;this.emit('close',code);}
      ping(){}
    }() as unknown as WebSocket;
    const leases={acquire:async()=>2n,localEpoch:()=>2n,
      release:async(_id:string,epoch:bigint)=>{released.push(epoch);return true;}};
    const gateway=new OcppGatewayService({connectionAuthorized:async()=>true,
      hasAcceptedBoot:async()=>true} as never,undefined as never,undefined as never,
    leases as never,undefined as never,{bind(){},unbind(){}} as never,
    {confirmRotation:async()=>{throw new Error('confirmation unavailable');}} as never);
    const internal=gateway as unknown as {
      connected(identity:Record<string,unknown>,socket:WebSocket):void;
    };
    internal.connected({id:'charger',organizationId:'org',credentialId:'credential',
      chargePointIdentity:'fixture',hadPriorConnection:true,version,
      protocol:version==='1.6J'?'ocpp1.6':'ocpp2.0.1'},socket);
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(released,[2n]);
    assert.equal(socket.readyState,WebSocket.CLOSED);
    await gateway.onModuleDestroy();
  });

  test(`${version} delayed reconnect confirmation cannot route Stop to an older socket`,async()=>{
    let nextEpoch=0n;
    let currentEpoch=0n;
    let releaseRotation:()=>void=()=>{};
    const rotationHeld=new Promise<void>(resolve=>{releaseRotation=resolve;});
    const sent=new Map<number,string[]>();
    const sockets=Array.from({length:3},(_,index)=>{
      sent.set(index,[]);
      return new class extends EventEmitter {
        readyState:number=WebSocket.OPEN;
        send(raw:string,done?:(error?:Error)=>void){sent.get(index)!.push(raw);done?.();}
        close(code:number){this.readyState=WebSocket.CLOSED;this.emit('close',code);}
        ping(){}
      }() as unknown as WebSocket;
    });
    const leases={acquire:async()=>{currentEpoch=++nextEpoch;return currentEpoch;},
      localEpoch:()=>currentEpoch,hasLocalLease:()=>true,
      valid:async()=>true,renew:async()=>true,
      renewAuthorized:async()=>({authorized:true,owned:true}),release:async()=>true};
    const devices={connectionAuthorized:async()=>true,hasAcceptedBoot:async()=>true,
      markStopDispatch:async()=>true};
    const gateway=new OcppGatewayService(devices as never,undefined as never,
      undefined as never,leases as never,undefined as never,{bind(){},unbind(){}} as never,
      {confirmRotation:async(_identity:unknown,_credential:string,epoch:bigint)=>{
        if(epoch===2n)await rotationHeld;
      }} as never);
    const internal=gateway as unknown as {
      connected(identity:Record<string,unknown>,socket:WebSocket):void;
      connections:Map<string,WebSocket>;commands:OcppCommandRouter;
    };
    const connect=(socket:WebSocket)=>internal.connected({id:'charger',organizationId:'org',
      credentialId:'credential',chargePointIdentity:'fixture',hadPriorConnection:true,version,
      protocol:version==='1.6J'?'ocpp1.6':'ocpp2.0.1'},socket);
    const tick=()=>new Promise(resolve=>setImmediate(resolve));
    try{
      connect(sockets[0]!);
      await tick();
      internal.commands.bootAccepted('charger',sockets[0]!);
      connect(sockets[1]!);
      await tick();
      assert.equal(gateway.isLocalChargerReady('charger',version),false);
      assert.deepEqual(gateway.readyLocalDeviceIds(),[]);
      assert.equal(await gateway.isLocalLeaseValid('charger',version),false);
      await assert.rejects(gateway.sendCommand('charger',version,'CancelReservation',
        {reservationId:42},1_000),OcppCommandNotSentError);
      assert.deepEqual(sent.get(0),[]);
      const stopAction=version==='1.6J'?'RemoteStopTransaction':'RequestStopTransaction';
      const stopPayload=version==='1.6J'?{transactionId:42}: {transactionId:'tx-42'};
      await assert.rejects(gateway.sendCommand('charger',version,stopAction,
        stopPayload,1_000,{commandId:'stop-id',sessionId:'session-id'}),
      OcppCommandNotSentError);
      assert.deepEqual(sent.get(0),[]);
      connect(sockets[2]!);
      await tick();
      assert.equal(internal.connections.get('charger'),sockets[2]);
      releaseRotation();
      await tick();
      assert.equal(internal.connections.get('charger'),sockets[2]);
      assert.equal(internal.commands.ready('charger',version),false);
      internal.commands.bootAccepted('charger',sockets[2]!);
      assert.equal(internal.commands.ready('charger',version),true);
      assert.deepEqual(sent.get(1),[]);
    }finally{
      releaseRotation();
      for(const socket of sockets)if(socket.readyState===WebSocket.OPEN)socket.close(1000);
      await gateway.onModuleDestroy();
    }
  });

  test(`${version} authenticated reconnect persists progress without opening outbound commands`,async()=>{
    const progress:string[]=[];
    let attempts=0;
    const socket=new class extends EventEmitter {
      readyState:number=WebSocket.OPEN;
      send(raw:string){this.emit('reply',JSON.parse(raw));}
      close(code:number){this.readyState=WebSocket.CLOSED;this.emit('close',code);}
      ping(){}
    }() as unknown as WebSocket;
    const gateway=new OcppGatewayService({connectionAuthorized:async()=>true,
      hasAcceptedBoot:async()=>true} as never,undefined as never,undefined as never,
    {acquire:async()=>1n,localEpoch:()=>1n,hasLocalLease:()=>true,
      renewAuthorized:async()=>({authorized:true,owned:true}),release:async()=>true} as never,
    undefined as never,{bind(){},unbind(){}} as never,
    {confirmRotation:async()=>{},recordProgress:async(_identity:unknown,_id:string,
      action:string)=>{attempts++;if(attempts===1)throw new Error('transient storage failure');
        progress.push(action);}} as never);
    const internal=gateway as unknown as {
      connected(identity:Record<string,unknown>,socket:WebSocket):void;
    };
    try{
      internal.connected({id:'charger',organizationId:'org',credentialId:'credential',
        chargePointIdentity:'fixture',hadPriorConnection:true,version,
        protocol:version==='1.6J'?'ocpp1.6':'ocpp2.0.1'},socket);
      await new Promise(resolve=>setImmediate(resolve));
      const action=version==='1.6J'?'DiagnosticsStatusNotification':'LogStatusNotification';
      const payload=version==='1.6J'?{status:'Uploaded'}:{status:'Uploaded',requestId:1};
      const original=Buffer.from(JSON.stringify([2,'progress',action,payload]));
      const failed=once(socket as unknown as EventEmitter,'reply');
      (socket as unknown as EventEmitter).emit('message',
        original,false);
      assert.equal((await failed)[0][0],4);
      const changed=once(socket as unknown as EventEmitter,'reply');
      (socket as unknown as EventEmitter).emit('message',Buffer.from(JSON.stringify(
        [2,'progress',action,{...payload,status:'UploadFailed'}])),false);
      assert.equal((await changed)[0][2],'ProtocolError');
      const reply=once(socket as unknown as EventEmitter,'reply');
      (socket as unknown as EventEmitter).emit('message',original,false);
      assert.equal((await reply)[0][0],3);
      assert.deepEqual(progress,[action]);
      assert.equal(attempts,2);
      assert.equal(gateway.isLocalChargerReady('charger',version),false);
    }finally{
      if(socket.readyState===WebSocket.OPEN)socket.close(1000);
      await gateway.onModuleDestroy();
    }
  });
}

test('readiness distinguishes admission and checkout pressure from database failure',async()=>{
  let failure:Error|undefined;
  const health=new HealthController({async checkDatabase(){
    if(failure)throw failure;
    return {connected:true,postgis:true};
  }} as never);
  assert.deepEqual(await health.ready(),{status:'ready'});
  for(const source of ['admission','checkout'] as const){
    failure=new DatabaseCapacityError(source);
    await assert.rejects(health.ready(),{message:'Database capacity is temporarily unavailable',status:503});
  }
  failure=new Error('driver details must not be returned');
  await assert.rejects(health.ready(),{message:'Database or PostGIS is unavailable',status:503});
});

for(const version of ['1.6J','2.0.1'] as const){
  test(`${version} valid traffic extends socket liveness without Heartbeat`,async t=>{
    t.mock.timers.enable({apis:['setInterval','Date']});
    let activityWrites=0;
    const devices={connectionAuthorized:async()=>true,recordBoot:async()=>{},
      recordStatus:async()=>{},recordProtocolActivity:async()=>{activityWrites++;return true;}};
    const leases={acquire:async()=>1n,localEpoch:()=>1n,
      renewAuthorized:async()=>({authorized:true,owned:true}),release:async()=>true};
    const gateway=new OcppGatewayService(devices as never,undefined as never,
      undefined as never,leases as never,undefined as never,{bind(){},unbind(){}} as never,{confirmRotation:async()=>{}} as never);
    const internal=gateway as unknown as {
      connected(identity:Record<string,unknown>,socket:WebSocket):void;
      discoverConnectionTimeout():Promise<boolean>;
    };
    internal.discoverConnectionTimeout=async()=>true;
    const socket=new class extends EventEmitter {
      readyState:number=WebSocket.OPEN;
      closeReason?:string;
      replyToPing=true;
      pings=0;
      send(raw:string){this.emit('reply',JSON.parse(raw));}
      ping(nonce:Buffer){
        this.pings++;
        if(this.replyToPing)this.emit('pong',nonce);
      }
      close(code:number,reason:string){
        this.readyState=WebSocket.CLOSED;
        this.closeReason=reason;
        this.emit('close',code);
      }
      terminate(){this.close(1006,'Terminated');}
    }();
    internal.connected({id:'charger',organizationId:'org',credentialId:'credential',
      chargePointIdentity:'fixture',hadPriorConnection:false,version,
      protocol:version==='1.6J'?'ocpp1.6':'ocpp2.0.1'},socket as unknown as WebSocket);
    const exchange=async (id:string,action:string,payload:object)=>{
      const reply=once(socket,'reply');
      socket.emit('message',Buffer.from(JSON.stringify([2,id,action,payload])),false);
      return (await reply)[0] as unknown[];
    };
    try {
      const boot=version==='1.6J'?{chargePointVendor:'Fixture',chargePointModel:'Fixture'}:
        {chargingStation:{vendorName:'Fixture',model:'Fixture'},reason:'PowerUp'};
      assert.equal((await exchange('boot','BootNotification',boot))[0],3);
      for(let i=0;i<4;i++)t.mock.timers.tick(45_000);
      assert.equal(socket.readyState,WebSocket.OPEN);
      assert.equal(socket.pings,4);
      assert.equal(activityWrites,1,'Pong frames must not refresh protocol readiness');
      const status=version==='1.6J'?{connectorId:1,errorCode:'NoError',status:'Available'}:
        {evseId:1,connectorId:1,connectorStatus:'Available',timestamp:new Date().toISOString()};
      assert.equal((await exchange('status','StatusNotification',status))[0],3);
      assert.equal(activityWrites,2);
      socket.replyToPing=false;
      t.mock.timers.tick(45_000);
      assert.equal((await exchange('invalid','StatusNotification',{}))[0],4);
      assert.equal(activityWrites,2);
      t.mock.timers.tick(30_000);
      assert.equal(socket.closeReason,'Terminated');
    } finally {
      await gateway.onModuleDestroy();
      t.mock.timers.reset();
    }
  });
}

test('worker scans keep using free charger slots while one response is pending',async()=>{
  const devices=Array.from({length:6},(_,i)=>`charger-${i}`);
  let rows=devices.map(device=>({id:device,charging_device_id:device,protocol_version:'1.6J'}));
  const prisma={withPlatformTransaction:async(work:(tx:unknown)=>unknown)=>
    work({$queryRaw:async()=>rows})};
  const gateway={readyLocalDeviceIds:()=>devices,isLocalChargerReady:()=>true};
  const outbox=new OcppCommandOutbox(prisma as never,gateway as never,{} as never);
  const inFlight=new Map<string,()=>void>();
  const started:string[]=[];
  outbox.dispatch=async id=>{
    started.push(id);
    await new Promise<void>(resolve=>inFlight.set(id,resolve));
    return true;
  };
  try {
    assert.equal(await outbox.drainLocalPending(16,false),4);
    assert.equal(inFlight.size,4);
    assert.equal(await outbox.drainLocalPending(16,false),0);
    for(const device of devices.slice(1,4))inFlight.get(device)!();
    await new Promise(resolve=>setImmediate(resolve));
    rows=[rows[0]!,...rows.slice(4)];
    assert.equal(await outbox.drainLocalPending(16,false),2);
    assert.deepEqual(started,devices);
  } finally {
    for(const release of inFlight.values())release();
  }
});

test('Stop can dispatch in its reserved slot while all general CALL slots await ACK',async()=>{
  const devices=Array.from({length:6},(_,i)=>`charger-${i}`);
  const rows=devices.map((device,i)=>({id:device,charging_device_id:device,
    protocol_version:i%2?'2.0.1':'1.6J',command_type:i===5?'REMOTE_STOP':'REMOTE_START'}));
  const prisma={withPlatformTransaction:async(work:(tx:unknown)=>unknown)=>
    work({$queryRaw:async()=>rows})};
  const gateway={readyLocalDeviceIds:()=>devices,isLocalChargerReady:()=>true};
  const outbox=new OcppCommandOutbox(prisma as never,gateway as never,{} as never);
  const inflight=new Map<string,PromiseWithResolvers<boolean>>();
  outbox.dispatch=async id=>{
    const completion=Promise.withResolvers<boolean>();
    inflight.set(id,completion);
    return completion.promise;
  };
  let wakes=0;
  try {
    assert.equal(await outbox.drainLocalPending(16,false,()=>wakes++),5);
    assert.deepEqual([...inflight.keys()],[...devices.slice(0,4),devices[5]]);
    assert.equal(await outbox.drainLocalPending(16,false,()=>wakes++),0);
    inflight.get(devices[0]!)!.resolve(true);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(wakes,1);
    inflight.get(devices[1]!)!.resolve(false);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(wakes,1,'An empty claim must not create an immediate rescan loop');
  }finally{for(const pending of inflight.values())pending.resolve(false);}
});

test('response persistence frees a CALL slot within a bounded per-device budget',async()=>{
  const devices=Array.from({length:12},(_,index)=>`charger-${index}`);
  let eligible=devices.slice(0,11).map(device=>({id:device,charging_device_id:device,
    protocol_version:'1.6J',command_type:'REMOTE_START'}));
  const gateway={readyLocalDeviceIds:()=>devices,isLocalChargerReady:()=>true};
  const prisma={withPlatformTransaction:async(work:(tx:unknown)=>unknown)=>
    work({$queryRaw:async()=>eligible})};
  const outbox=new OcppCommandOutbox(prisma as never,gateway as never,{} as never);
  const pending=new Map<string,{respond:()=>void;finish:(value:boolean)=>void}>();
  outbox.dispatch=async (device,respond)=>{
    assert(!pending.has(device),'Device was dispatched again before ACK persistence');
    const completion=Promise.withResolvers<boolean>();
    pending.set(device,{respond:respond!,finish:completion.resolve});
    return completion.promise;
  };
  let wakes=0;
  const drain=()=>outbox.drainLocalPending(16,false,()=>wakes++);
  try {
    assert.equal(await drain(),4);
    for(const slot of [...pending.values()])slot.respond();
    assert.equal(wakes,4);
    assert.equal(await drain(),4);
    for(const slot of [...pending.values()].slice(4))slot.respond();
    assert.equal(await drain(),1);
    pending.get(devices[8]!)!.respond();
    assert.equal(await drain(),0,'Ordinary ACK persistence filled its total budget');
    eligible=[...eligible,{id:devices[11]!,charging_device_id:devices[11]!,
      protocol_version:'2.0.1',command_type:'REMOTE_STOP'}];
    assert.equal(await drain(),1);
    assert.equal(pending.size,10);
    assert(pending.has(devices[11]!));
  }finally{for(const slot of pending.values())slot.finish(false);}
});

test('ordinary work can use seven of ten permits while protocol, Stop and lease each retain one',async()=>{
  const admission=new DatabaseAdmission(10,1,40);
  const release=Promise.withResolvers<void>();
  const filled=Promise.withResolvers<void>();
  let running=0;
  const hold=async()=>{if(++running===10)filled.resolve();await release.promise;};
  const busy=Array.from({length:7},()=>admission.run(hold));
  for(const lane of ['protocol','stop','lease'] as const)
    busy.push(withDatabaseWorkload(lane,()=>admission.run(hold)));
  let expiredWorkRan=false;
  const expired=assert.rejects(admission.run(async()=>{expiredWorkRan=true;}),DatabaseCapacityError);
  try {
    await assert.rejects(admission.run(async()=>{}),DatabaseCapacityError);
    await filled.promise;
    assert.equal(running,10);
    await expired;
    assert.equal(expiredWorkRan,false);
  }finally{release.resolve();await Promise.all(busy);}
  assert.equal(await admission.run(async()=>true),true);
});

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
  const failure=assert.rejects(pending,(error:unknown)=>
    error instanceof OcppCommandUnavailableError &&
    !(error instanceof OcppCommandNotSentError) && /replaced/i.test(error.message));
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

test('socket replacement during final admission cannot dispatch an old queued frame',async()=>{
  const router=new OcppCommandRouter(new OcppSchemaValidator());
  const sent:string[]=[];
  const original={readyState:WebSocket.OPEN,
    send:(raw:string,done:(error?:Error)=>void)=>{sent.push(raw);done();},
    close:()=>{}} as unknown as WebSocket;
  const replacement=fakeSocket();
  router.connected('charger','1.6J',original);
  router.bootAccepted('charger',original);
  let release!: (allowed:boolean)=>void;
  const admission=new Promise<boolean>(resolve=>{release=resolve;});
  const pending=router.sendCommand('charger','1.6J','RemoteStartTransaction',
    {idTag:'safe-token',connectorId:1},5_000,undefined,()=>admission);
  const unsent=assert.rejects(pending,OcppCommandNotSentError);
  router.connected('charger','1.6J',replacement);
  release(true);
  await unsent;
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sent.length,0);
  router.shutdown();
});

test('expired credentials reject new commands as proven unsent before router dispatch',async()=>{
  const devices={connectionAuthorized:async(_deviceId:string,_credentialId:string,
    allowRecovery=false)=>allowRecovery};
  const leases={localEpoch:()=>1n,valid:async()=>true};
  const gateway=new OcppGatewayService(devices as never,undefined as never,
    undefined as never,leases as never,undefined as never,undefined as never,{confirmRotation:async()=>{}} as never);
  const internals=gateway as unknown as {
    connectionCredentials:Map<string,string>;
    commands:{sendCommand:()=>Promise<Record<string,unknown>>};
  };
  internals.connectionCredentials.set('charger','expired-credential');
  bindReadyFixture(gateway,fakeSocket(),'expired-credential');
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
  const devices={connectionAuthorized:async()=>true,
    commandTargetHardwareReady:async()=>true};
  const leases={localEpoch:()=>1n,valid:async()=>true};
  const gateway=new OcppGatewayService(devices as never,undefined as never,
    undefined as never,leases as never,undefined as never,undefined as never,{confirmRotation:async()=>{}} as never);
  const internals=gateway as unknown as {connectionCredentials:Map<string,string>};
  internals.connectionCredentials.set('charger','valid-credential');
  bindReadyFixture(gateway,fakeSocket(),'valid-credential');
  await assert.rejects(gateway.sendCommand('charger','1.6J',
    'UnknownAction',{},15_000),OcppCommandNotSentError);
});

test('queued physical work dispatches after occupancy clears only while admission remains valid',async()=>{
  const active=true;
  const devices={connectionAuthorized:async()=>active,
    commandTargetHardwareReady:async()=>true};
  const leases={localEpoch:()=>1n,valid:async()=>true};
  const gateway=new OcppGatewayService(devices as never,undefined as never,
    undefined as never,leases as never,undefined as never,undefined as never,{confirmRotation:async()=>{}} as never);
  const internal=gateway as unknown as {
    connectionCredentials:Map<string,string>;commands:OcppCommandRouter;
  };
  const sent:string[]=[];
  const socket={readyState:WebSocket.OPEN,
    send:(raw:string,done:(error?:Error)=>void)=>{sent.push(raw);done();},
    close:()=>{}} as unknown as WebSocket;
  internal.connectionCredentials.set('charger','credential');
  bindReadyFixture(gateway,socket);
  try{
    const first=gateway.sendCommand('charger','1.6J','Reset',{type:'Soft'},5_000);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(sent.length,1);
    const second=gateway.sendCommand('charger','1.6J','RemoteStartTransaction',
      {idTag:'safe-token',connectorId:1},5_000,
      {commandId:'start-command',sessionId:'start-session'});
    await new Promise(resolve=>setImmediate(resolve));
    const firstId=JSON.parse(sent[0]!)[1] as string;
    internal.commands.receiveResponse('charger',socket,{type:'CALLRESULT',
      messageId:firstId,payload:{status:'Accepted'}});
    assert.deepEqual(await first,{status:'Accepted'});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(sent.length,2);
    const secondId=JSON.parse(sent[1]!)[1] as string;
    internal.commands.receiveResponse('charger',socket,{type:'CALLRESULT',
      messageId:secondId,payload:{status:'Accepted'}});
    assert.deepEqual(await second,{status:'Accepted'});
  }finally{internal.commands.shutdown();}
});

test('queued physical work is proven unsent if organization suspends before socket dispatch',async()=>{
  let active=true;
  const devices={connectionAuthorized:async()=>active,
    commandTargetHardwareReady:async()=>active};
  const leases={localEpoch:()=>1n,valid:async()=>true};
  const gateway=new OcppGatewayService(devices as never,undefined as never,
    undefined as never,leases as never,undefined as never,undefined as never,{confirmRotation:async()=>{}} as never);
  const internal=gateway as unknown as {
    connectionCredentials:Map<string,string>;commands:OcppCommandRouter;
  };
  const sent:string[]=[];
  const socket={readyState:WebSocket.OPEN,
    send:(raw:string,done:(error?:Error)=>void)=>{sent.push(raw);done();},
    close:()=>{}} as unknown as WebSocket;
  internal.connectionCredentials.set('charger','credential');
  bindReadyFixture(gateway,socket);
  try {
    const first=gateway.sendCommand('charger','1.6J','Reset',{type:'Soft'},5_000);
    await new Promise(resolve=>setImmediate(resolve));
    const second=gateway.sendCommand('charger','1.6J','RemoteStartTransaction',
      {idTag:'safe-token',connectorId:1},5_000,
      {commandId:'start-command',sessionId:'start-session'});
    const rejected=assert.rejects(second,OcppCommandNotSentError);
    await new Promise(resolve=>setImmediate(resolve));
    active=false;
    const firstId=JSON.parse(sent[0]!)[1] as string;
    internal.commands.receiveResponse('charger',socket,{type:'CALLRESULT',
      messageId:firstId,payload:{status:'Accepted'}});
    assert.deepEqual(await first,{status:'Accepted'});
    await rejected;
    assert.equal(sent.length,1);
  } finally { internal.commands.shutdown(); }
});

for(const changed of ['credential','controller fault','lease'] as const){
  test(`queued start is unsent if ${changed} changes before dispatch`,async()=>{
    let authorized=true,hardware=true,lease=true;
    const devices={connectionAuthorized:async()=>authorized,
      commandTargetHardwareReady:async()=>hardware};
    const leases={localEpoch:()=>1n,valid:async()=>lease};
    const gateway=new OcppGatewayService(devices as never,undefined as never,
      undefined as never,leases as never,undefined as never,undefined as never,{confirmRotation:async()=>{}} as never);
    const internal=gateway as unknown as {
      connectionCredentials:Map<string,string>;commands:OcppCommandRouter;
    };
    const sent:string[]=[];
    const socket={readyState:WebSocket.OPEN,
      send:(raw:string,done:(error?:Error)=>void)=>{sent.push(raw);done();},
      close:()=>{}} as unknown as WebSocket;
    internal.connectionCredentials.set('charger','credential');
    bindReadyFixture(gateway,socket);
    try {
      const first=gateway.sendCommand('charger','1.6J','Reset',{type:'Soft'},5_000);
      await new Promise(resolve=>setImmediate(resolve));
      const next=gateway.sendCommand('charger','1.6J','RemoteStartTransaction',
        {idTag:'safe-token',connectorId:1},5_000,{commandId:'start-command'});
      const unsent=assert.rejects(next,OcppCommandNotSentError);
      await new Promise(resolve=>setImmediate(resolve));
      if(changed==='credential')authorized=false;
      if(changed==='controller fault')hardware=false;
      if(changed==='lease')lease=false;
      const firstId=JSON.parse(sent[0]!)[1] as string;
      internal.commands.receiveResponse('charger',socket,{type:'CALLRESULT',
        messageId:firstId,payload:{status:'Accepted'}});
      await first;
      await unsent;
      assert.equal(sent.length,1);
    } finally { internal.commands.shutdown(); }
  });
}

test('diagnostic fields keep safe identifiers but never echo token-like protocol input',()=>{
  const uuid='123e4567-e89b-42d3-a456-426614174000';
  assert.equal(diagnosticId(uuid),uuid);
  const secret='Bearer-sensitive-charger-token';
  assert.match(diagnosticId(secret)??'',/^sha256:[0-9a-f]{16}$/);
  assert.equal((diagnosticId(secret)??'').includes(secret),false);
  assert.match(diagnosticUntrustedIdentity(secret),/^sha256:[0-9a-f]{16}$/);
  assert.equal(diagnosticAction('BootNotification'),'BootNotification');
  assert.equal(diagnosticAction('idToken=secret'),'[invalid]');
  assert.equal(diagnosticCode('PropertyConstraintViolation'),'PropertyConstraintViolation');
  assert.equal(diagnosticCode('secret value'),'INVALID_CODE');
  assert.deepEqual(diagnosticPort({evseId:2,connectorId:1,idToken:'private'}),
    {evseNumericId:2,connectorNumber:1});
  assert.deepEqual(diagnosticPort({evseId:'private',connectorId:-1}),{});
});

test('outgoing command logs correlate safe command, session and OCPP message IDs',async()=>{
  const router=new OcppCommandRouter(new OcppSchemaValidator());
  const events:Record<string,unknown>[]=[];
  (router as unknown as {logger:{log:(entry:Record<string,unknown>)=>void;
    warn:(entry:Record<string,unknown>)=>void}}).logger={
    log:entry=>events.push(entry),warn:entry=>events.push(entry)};
  let sent='';
  const socket={readyState:WebSocket.OPEN,
    send:(raw:string,done:(error?:Error)=>void)=>{sent=raw;done();},
    close:()=>{}} as unknown as WebSocket;
  router.connected('charger-id','1.6J',socket);
  router.bootAccepted('charger-id',socket);
  const pending=router.sendCommand('charger-id','1.6J','Reset',{type:'Soft'},5_000,
    {commandId:'command-id',sessionId:'session-id',requestedAtMs:Date.now()-250});
  const messageId=JSON.parse(sent)[1] as string;
  assert.equal(router.receiveResponse('charger-id',socket,{type:'CALLRESULT',
    messageId,payload:{status:'Rejected'}}),true);
  await pending;
  assert.deepEqual(events.map(e=>e.message),
    ['OCPP command dispatching','OCPP command response received']);
  assert.equal(events[0]?.commandId,'command-id');
  assert.equal(events[0]?.sessionId,'session-id');
  assert.equal(events[0]?.ocppMessageId,messageId);
  assert.ok(Number(events[0]?.dispatchLatencyMs)>=250);
  assert.equal(events[1]?.responseStatus,'Rejected');
  assert.equal(JSON.stringify(events).includes('Soft'),false);
  router.shutdown();
});

test('upgrade diagnostics identify auth and subprotocol failures without logging headers',async()=>{
  const gateway=new OcppGatewayService(undefined as never,undefined as never,
    undefined as never,undefined as never,undefined as never,undefined as never,{confirmRotation:async()=>{}} as never);
  const events:Record<string,unknown>[]=[];
  const internal=gateway as unknown as {
    logger:{warn:(entry:Record<string,unknown>)=>void};
    authenticate:()=>Promise<unknown>;
    handleUpgrade:(request:unknown,socket:unknown,head:Buffer)=>Promise<void>;
  };
  internal.logger={warn:entry=>events.push(entry)};
  const statuses:string[]=[];
  const socket={remoteAddress:'127.0.0.1',encrypted:true,
    end:(response:string)=>statuses.push(response)};
  const request={url:'/ocpp/TEST-CHARGER',socket,
    headers:{authorization:'Basic SECRET_MUST_NOT_APPEAR',
      'sec-websocket-protocol':'ocpp1.6'}};
  internal.authenticate=async()=>null;
  await internal.handleUpgrade(request,socket,Buffer.alloc(0));
  assert.match(statuses[0]??'',/401/);
  assert.equal(events[0]?.errorCode,'AUTHENTICATION_FAILED');
  assert.equal(events[0]?.chargePointIdentity,undefined);
  assert.match(String(events[0]?.chargePointIdentityHash),/^sha256:[0-9a-f]{16}$/);
  internal.authenticate=async()=>({id:'device-id',organizationId:'org-id',
    version:'2.0.1',protocol:'ocpp2.0.1',credentialId:'private',
    chargePointIdentity:'TEST-CHARGER'});
  await internal.handleUpgrade(request,socket,Buffer.alloc(0));
  assert.match(statuses[1]??'',/400/);
  assert.equal(events[1]?.errorCode,'SUBPROTOCOL_MISMATCH');
  assert.equal(JSON.stringify(events).includes('SECRET_MUST_NOT_APPEAR'),false);
  assert.equal(JSON.stringify(events).includes('private'),false);
});

test('a probe waits for a slow charger but yields to any queued command',async t=>{
  // The router's timers are unref'd; without a socket the test must keep the process alive itself.
  const alive=setInterval(()=>{},1_000);
  t.after(()=>clearInterval(alive));
  class Socket extends EventEmitter{
    readyState:number=WebSocket.OPEN;readonly sent:string[]=[];
    send(frame:string){this.sent.push(frame);}
    close(){}
  }
  const router=new OcppCommandRouter(new OcppSchemaValidator());
  const socket=new Socket();
  router.connected('device','1.6J',socket as unknown as WebSocket);
  router.bootAccepted('device',socket as unknown as WebSocket);
  const probe=()=>router.sendCommand('device','1.6J','GetConfiguration',{key:['ConnectionTimeOut']},
    2_000,undefined,undefined,undefined,100);
  const stop=()=>router.sendCommand('device','1.6J','RemoteStopTransaction',{transactionId:1},2_000);
  const reply=(index:number,payload:Record<string,unknown>)=>router.receiveResponse('device',
    socket as unknown as WebSocket,{type:'CALLRESULT',
      messageId:(JSON.parse(socket.sent[index]!) as string[])[1]!,payload});
  const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
  // Alone, the probe keeps waiting well past the yield bound and accepts the late answer.
  const alone=probe();await wait(250);
  assert.equal(reply(0,{configurationKey:[]}),true);
  assert.deepEqual(await alone,{configurationKey:[]});
  // A Stop queued behind it is held for at most the yield bound, not the response wait.
  const blocked=assert.rejects(probe(),/timed out/);await wait(10);
  const queuedAt=Date.now(),stopped=stop();
  await blocked;await wait(10);
  assert.equal(socket.sent.length,3);
  assert.ok(Date.now()-queuedAt<1_000);
  reply(2,{status:'Accepted'});
  assert.deepEqual(await stopped,{status:'Accepted'});
  // A command already waiting when the probe is written also shortens the wait.
  const firstStop=stop(),waiting=assert.rejects(probe(),/timed out/),secondStop=stop();
  await wait(10);const released=Date.now();reply(3,{status:'Accepted'});
  await firstStop;await waiting;await wait(10);
  assert.ok(Date.now()-released<1_000);
  reply(5,{status:'Accepted'});
  assert.deepEqual(await secondStop,{status:'Accepted'});
});

test('every socket event and frame is logged, with credentials left out',()=>{
  class Socket extends EventEmitter{readonly sent:string[]=[];send(frame:string){this.sent.push(frame);}}
  const socket=new Socket(),entries:Array<Record<string,unknown>>=[];
  traceOcppSocket(socket as never,entry=>entries.push(entry));
  const receive=(frame:unknown)=>socket.emit('message',Buffer.from(JSON.stringify(frame)));
  receive([2,'1','StopTransaction',{transactionId:4,meterStop:458,idTag:'PRIVATE-TAG',reason:'Remote'}]);
  socket.send(JSON.stringify([3,'1',{idTagInfo:{status:'Accepted',parentIdTag:'PRIVATE-PARENT'}}]));
  socket.send(JSON.stringify([2,'2','ChangeConfiguration',{key:'AuthorizationKey',value:'PRIVATE-KEY'}]));
  socket.send(JSON.stringify([2,'3','SetVariables',{setVariableData:[{attributeValue:'PRIVATE-PASS',
    component:{name:'SecurityCtrlr'},variable:{name:'BasicAuthPassword'}}]}]));
  socket.send(JSON.stringify([2,'4','SetNetworkProfile',{connectionData:{
    apn:{apnPassword:'PRIVATE-APN',simPin:1234},vpn:{key:'PRIVATE-VPN'}}}]));
  receive([2,'5','DataTransfer',{vendorId:'VendorX',data:'free text'}]);
  socket.emit('message',Buffer.from('PRIVATE-garbage'));
  for(const [name,value] of [['ping'],['pong'],['close',1006],['error',new Error('PRIVATE')],
    ['unexpected-event']] as const){
    if(name==='error')socket.once('error',()=>{});
    socket.emit(name,value);
  }
  const logged=JSON.stringify(entries);
  assert.equal(logged.includes('PRIVATE'),false,logged);
  assert.equal(logged.includes('1234'),false);
  assert.match(logged,/"meterStop":458/);
  assert.match(logged,/"vendorId":"VendorX","data":"free text"/);
  assert.deepEqual(entries.filter(e=>e.event!=='newListener').map(e=>e.event),
    ['message','send','send','send','send','message','message','ping','pong','close','error',
      'unexpected-event']);
  assert.equal(entries.find(e=>e.event==='close')!.closeCode,1006);
  assert.equal(socket.sent.length,4);
});
