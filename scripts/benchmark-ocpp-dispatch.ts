import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { setTimeout as wait } from 'node:timers/promises';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { ValidationPipe, VersioningType, type ArgumentsHost } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import WebSocket from 'ws';
import { hashChargerPassword } from '../src/modules/ocpp/charger-password.js';

const database=process.env.DB_VERIFY_DATABASE ?? '';
assert.match(database,/^ev_charger_ocpp_verify_[a-z0-9]+$/);
const ownerUrl=new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl=new URL(process.env.DATABASE_URL!);
const syntheticEndpoint=process.env.PERF_NEON_ENDPOINT;
for(const url of [ownerUrl,appUrl]){
  if(syntheticEndpoint){
    assert.match(syntheticEndpoint,/^ep-[a-z0-9-]+(?:\.[a-z0-9-]+)*\.us-east-1\.aws\.neon\.tech$/);
    assert.equal(url.hostname.replace(/-pooler(?=\.)/,''),syntheticEndpoint);
    assert.equal(url.pathname,'/'+database,'Use the named synthetic staging database');
    url.searchParams.set('sslmode','verify-full');
  }else assert.equal(url.hostname,'127.0.0.1','Use a disposable loopback database');
  url.pathname='/'+database;
}
assert(!ownerUrl.hostname.includes('-pooler'),'Owner connection must be direct');
assert.notEqual(ownerUrl.username,appUrl.username,'Use a distinct application role');
const count=Number(process.env.PERF_CHARGERS ?? 2);
const cycles=Number(process.env.PERF_CYCLES ?? 1);
const delay=Number(process.env.PERF_ONE_WAY_DB_DELAY_MS ?? 0);
const batch=Number(process.env.PERF_BATCH_SIZE ?? count);
const gap=Number(process.env.PERF_BATCH_GAP_MS ?? 0);
const sseClients=Number(process.env.PERF_SSE_CLIENTS ?? 0);
const extraMeterUpdates=Number(process.env.PERF_EXTRA_METER_UPDATES ?? 0);
const meterIntervalMs=Number(process.env.PERF_METER_INTERVAL_MS ?? 2_000);
const crashTest=process.env.PERF_CRASH_TEST==='1';
const physicalTrace=process.env.PERF_PHYSICAL_TRACE==='1';
const startRegisterWh=physicalTrace?428:0;
const endRegisterWh=physicalTrace?458:20;
assert(Number.isInteger(count)&&count>=2&&count<=200);
assert(Number.isInteger(cycles)&&cycles>=1&&cycles<=20);
assert(Number.isInteger(delay)&&delay>=0&&delay<=100);
assert(Number.isInteger(batch)&&batch>=1&&batch<=count);
assert(Number.isInteger(gap)&&gap>=0&&gap<=10_000);
assert(Number.isInteger(sseClients)&&sseClients>=0&&sseClients<=count);
assert(Number.isInteger(extraMeterUpdates)&&extraMeterUpdates>=0&&extraMeterUpdates<=9);
assert(Number.isInteger(meterIntervalMs)&&meterIntervalMs>=500&&meterIntervalMs<=60_000);
if(crashTest)assert(!syntheticEndpoint&&count===4&&cycles===1&&delay===0,
  'Crash experiment requires four disposable loopback fixtures, one cycle and no SQL delay');
let sampling=false,peakQueuedCheckouts=0,peakPoolConnections=0,peakDatabaseLockWaiters=0;
const checkoutTimesMs:number[]=[];
const originalConnect=pg.Pool.prototype.connect;
pg.Pool.prototype.connect=function(this:pg.Pool,...args:unknown[]){
  const started=performance.now();
  const measure=sampling;
  const completed=()=>{
    if(measure)checkoutTimesMs.push(performance.now()-started);
  };
  const callbackIndex=args.findIndex(arg=>typeof arg==='function');
  if(callbackIndex>=0){
    const callback=args[callbackIndex] as (...params:unknown[])=>void;
    args[callbackIndex]=(...params:unknown[])=>{completed();callback(...params);};
  }
  const result=Reflect.apply(originalConnect,this,args);
  if(measure){
    peakQueuedCheckouts=Math.max(peakQueuedCheckouts,this.waitingCount);
    peakPoolConnections=Math.max(peakPoolConnections,this.totalCount);
  }
  return callbackIndex<0&&result instanceof Promise?result.finally(completed):result;
} as typeof originalConnect;
if(delay){
  // Complete real SQL first, then delay delivery to the runtime client.
  // This models serial round-trip cost without TCP proxy buffering artifacts.
  const originalQuery=pg.Client.prototype.query;
  pg.Client.prototype.query=function(this:pg.Client,...args:unknown[]){
    if(this.user!==decodeURIComponent(appUrl.username))return Reflect.apply(originalQuery,this,args);
    const callbackIndex=args.findIndex(arg=>typeof arg==='function');
    if(callbackIndex>=0){
      const callback=args[callbackIndex] as (...params:unknown[])=>void;
      args[callbackIndex]=(...params:unknown[])=>setTimeout(()=>callback(...params),delay*2);
      return Reflect.apply(originalQuery,this,args);
    }
    const result=Reflect.apply(originalQuery,this,args);
    return result instanceof Promise?result.then(async value=>{await wait(delay*2);return value;}):result;
  } as typeof originalQuery;
}
process.env.DATABASE_URL=appUrl.toString();
process.env.NODE_ENV='test';
process.env.OCPP_COMMAND_WORKER_ENABLED='true';
process.env.AUTH_SIGNING_KEY_BASE64=randomBytes(32).toString('base64');
process.env.OTP_HASH_KEY_BASE64=randomBytes(32).toString('base64');
process.env.OCPP_COMMAND_KEY_BASE64=randomBytes(32).toString('base64');

const {AppModule}=await import('../dist/app.module.js');
const {PrismaService}=await import('../dist/database/prisma.service.js');
const {SessionTokenService}=await import('../dist/modules/auth/session-tokens.js');
const {OcppGatewayService}=await import('../dist/modules/ocpp/ocpp-gateway.service.js');
const {RejectNulPipe}=await import('../dist/common/reject-nul.pipe.js');
const {HttpExceptionFilter}=await import('../dist/common/http-exception.filter.js');
class BenchmarkExceptionFilter extends HttpExceptionFilter {
  override catch(exception:unknown,host:ArgumentsHost):void {
    if(exception instanceof Error && !('getStatus' in exception)){
      const code='code' in exception && typeof exception.code==='string' &&
        /^[A-Z0-9_]+$/.test(exception.code) ? exception.code : null;
      const category=/expired transaction/i.test(exception.message)?'transaction-expired':
        /unable to start a transaction/i.test(exception.message)?'transaction-acquire-timeout':null;
      console.error(JSON.stringify({failure:'unhandled HTTP error',errorType:exception.name,code,category}));
    }
    super.catch(exception,host);
  }
}
const owner=new pg.Client({connectionString:ownerUrl.toString()});
const sockets=new Set<WebSocket>();
const timers=new Set<ReturnType<typeof setInterval>>();
const socketCloseCodes:Record<string,number>={};
const eventLoop=monitorEventLoopDelay({resolution:10});
const password=randomBytes(24).toString('base64url');
const passwordHash=await hashChargerPassword(password);
const org=randomUUID(),station=randomUUID();
const headers=(token:string)=>({authorization:'Bearer '+token});
const protocol=(version:string)=>version==='1.6J'?'ocpp1.6':'ocpp2.0.1';
type Frame=[number,string,string|Record<string,unknown>,Record<string,unknown>?];
type Fixture={version:string;socket:WebSocket;connector:string;bearer:string;ip:string;
  identity:string;device:string};
type Trial={version:string;startHttp?:number;stopHttp?:number;startDispatchMs?:number;
  stopDispatchMs?:number;physicalStart?:boolean;physicalEnd?:boolean;sseMs?:number;
  startHttpMs?:number;stopHttpMs?:number};
type Result={version:string;startDispatchMs:number;stopDispatchMs:number;startApiMs:number;stopApiMs:number;
  startAckMarkerMs:number;stopAckMarkerMs:number;startQueueToMarkerMs:number;stopQueueToMarkerMs:number;
  physicalStartMs:number;physicalEndMs:number;
  invoiceMs:number;sessionId:string};
let app:NestFastifyApplication|undefined;
let backend:ChildProcess|undefined;
let tokenPrisma:InstanceType<typeof PrismaService>|undefined;

function waitFrame(socket:WebSocket,match:(frame:Frame)=>boolean,timeout=35_000,signal?:AbortSignal){
  const pending=new Promise<{frame:Frame;at:number}>((resolve,reject)=>{
    if(socket.readyState!==WebSocket.OPEN){reject(new Error('Charger socket closed'));return;}
    const cleanup=()=>{
      clearTimeout(timer);socket.off('message',onMessage);socket.off('close',onClose);
      signal?.removeEventListener('abort',onAbort);
    };
    const timer=setTimeout(()=>{cleanup();reject(new Error('Timed out waiting for an OCPP frame'));},timeout);
    const onClose=()=>{cleanup();reject(new Error('Charger socket closed'));};
    const onAbort=()=>{cleanup();reject(new Error('HTTP command admission failed'));};
    const onMessage=(data:WebSocket.RawData)=>{
      const frame=JSON.parse(data.toString()) as Frame;
      if(!match(frame))return;
      cleanup();resolve({frame,at:performance.now()});
    };
    socket.on('message',onMessage);
    socket.once('close',onClose);
    signal?.addEventListener('abort',onAbort,{once:true});
  });
  void pending.catch(()=>{});
  return pending;
}
async function call(socket:WebSocket,action:string,payload:Record<string,unknown>){
  const id=randomUUID();
  const pending=waitFrame(socket,frame=>frame[1]===id);
  socket.send(JSON.stringify([2,id,action,payload]));
  const result=(await pending).frame;
  assert.equal(result[0],3,action+' OCPP CALL was rejected');
  return result[2] as Record<string,unknown>;
}
async function connect(url:string,identity:string,version:string){
  const socket=new WebSocket(url.replace(/^http/,'ws')+'/ocpp/'+identity,protocol(version),
    {headers:{authorization:'Basic '+Buffer.from(identity+':'+password).toString('base64')}});
  sockets.add(socket);
  socket.once('close',code=>{
    sockets.delete(socket);
    if(sampling)socketCloseCodes[code]=(socketCloseCodes[code]??0)+1;
  });
  await once(socket,'open');
  socket.on('message',data=>{
    const frame=JSON.parse(data.toString()) as Frame;
    if(frame[0]!==2)return;
    if(frame[2]==='GetConfiguration')socket.send(JSON.stringify([3,frame[1],
      {configurationKey:[{key:'ConnectionTimeOut',readonly:true,value:'120'}]}]));
    if(frame[2]==='GetVariables')socket.send(JSON.stringify([3,frame[1],{getVariableResult:[
      {attributeStatus:'Accepted',attributeValue:'120',component:{name:'TxCtrlr'},
        variable:{name:'EVConnectionTimeout'}}]}]));
  });
  return socket;
}

async function bootFixture(url:string,f:Omit<Fixture,'socket'>):Promise<Fixture>{
  for(let attempt=1;;attempt++){
    let socket:WebSocket|undefined;
    try{
      socket=await connect(url,f.identity,f.version);
      await call(socket,'BootNotification',f.version==='1.6J'
        ?{chargePointVendor:'Benchmark',chargePointModel:'Fixture'}
        :{chargingStation:{vendorName:'Benchmark',model:'Fixture'},reason:'PowerUp'});
      const fixture={...f,socket};
      await status(fixture,'available');
      const connected=socket;
      const heartbeat=setInterval(()=>{
        if(connected.readyState===WebSocket.OPEN)
          connected.send(JSON.stringify([2,randomUUID(),'Heartbeat',{}]));
      },30_000+137*(Number(f.ip.split('.').at(-1))%23));
      heartbeat.unref();
      timers.add(heartbeat);
      socket.once('close',()=>{clearInterval(heartbeat);timers.delete(heartbeat);});
      return fixture;
    }catch(error){
      socket?.terminate();
      console.log(JSON.stringify({phase:'simulator bootstrap retry',protocol:f.version,attempt}));
      if(attempt===3)throw error;
      await wait(500*attempt);
    }
  }
}

async function launchBackend(port?:number){
  if(port===undefined){
    const listener=createServer();
    await new Promise<void>(resolve=>listener.listen(0,'127.0.0.1',resolve));
    const address=listener.address();
    assert(address&&typeof address==='object');
    port=address.port;
    await new Promise<void>(resolve=>listener.close(()=>resolve()));
  }
  const base='http://127.0.0.1:'+port;
  backend=spawn(process.execPath,[...process.execArgv,'dist/main.js'],{
    env:{...process.env,HOST:'127.0.0.1',PORT:String(port)},stdio:'ignore',
  });
  for(let attempt=0;attempt<80;attempt++){
    if(backend.exitCode!==null)throw new Error('Isolated backend exited before readiness');
    const ready=await fetch(base+'/api/v1/health/ready',{signal:AbortSignal.timeout(1_000)}).catch(()=>null);
    if(ready?.ok)return {base,port};
    await wait(200);
  }
  throw new Error('Isolated backend did not become ready');
}

async function verifyWorkerCrash(base:string,port:number,fixtures:Fixture[]){
  const fenced=fixtures.slice(0,2);
  const transmitted=fixtures.slice(2);
  const startAction=(f:Fixture)=>f.version==='1.6J'?'RemoteStartTransaction':'RequestStartTransaction';
  const frames=new Set<string>();
  for(const f of fixtures)f.socket.on('message',data=>{
    const frame=JSON.parse(data.toString()) as Frame;
    if(frame[0]===2&&frame[2]===startAction(f))frames.add(f.device);
  });
  const lock=new pg.Client({connectionString:ownerUrl.toString()});
  await lock.connect();
  const commandIds:string[]=[];
  try{
    await lock.query('BEGIN');
    // Hold the final lease fence for one charger of each version. The other
    // two can send their CALLs, but the simulator deliberately withholds ACKs.
    await lock.query('SELECT charging_device_id FROM ocpp_connection_leases WHERE charging_device_id=ANY($1::uuid[]) FOR UPDATE',
      [fenced.map(f=>f.device)]);
    for(const f of fixtures){
      const reply=await fetch(base+'/api/v1/charging/sessions/start',{method:'POST',
        headers:{...headers(f.bearer),'Content-Type':'application/json'},
        body:JSON.stringify({connectorId:f.connector,idempotencyKey:randomUUID()})});
      assert.equal(reply.status,201);
      commandIds.push((await reply.json()).data.commandId);
    }
    for(let i=0;i<100;i++){
      const {rows}=await owner.query(`SELECT charging_device_id,status,sent_at
        FROM charger_commands WHERE id=ANY($1::uuid[])`,[commandIds]);
      if(rows.length===4&&rows.every(row=>row.status==='SENDING')&&
        transmitted.every(f=>frames.has(f.device))){
        assert(rows.filter(row=>fenced.some(f=>f.device===row.charging_device_id))
          .every(row=>row.sent_at===null));
        assert(fenced.every(f=>!frames.has(f.device)));
        break;
      }
      if(i===99)throw Error('Could not observe both crash boundaries');
      await wait(20);
    }
    const stopped=once(backend!,'exit');
    backend!.kill('SIGKILL');
    assert.equal((await stopped)[1],'SIGKILL');
  }finally{await lock.end();}
  const next=await launchBackend(port);
  assert.equal(next.base,base);
  // Recover through the real worker expiry scan and normal lease takeover.
  const deadline=performance.now()+80_000;
  while(performance.now()<deadline){
    const {rows}=await owner.query(`SELECT status,error_code FROM charger_commands
      WHERE id=ANY($1::uuid[]) ORDER BY error_code`,[commandIds]);
    if(rows.length===4&&rows.every(row=>row.status==='UNKNOWN')){
      assert.deepEqual(rows.map(row=>row.error_code),[
        'EXPIRED_BEFORE_SEND','EXPIRED_BEFORE_SEND','SENDING_STALE','SENDING_STALE',
      ]);
      const duplicateFrames:string[]=[];
      for(const f of fixtures){
        const sock=await connect(base,f.identity,f.version);
        sock.on('message',data=>{
          const frame=JSON.parse(data.toString()) as Frame;
          if(frame[0]===2&&frame[2]===startAction(f))duplicateFrames.push(f.version);
        });
        assert.ok((await call(sock,'Heartbeat',{})).currentTime);
      }
      await wait(1_500);
      assert.equal(duplicateFrames.length,0);
      const {rows:[counts]}=await owner.query(`SELECT
        (SELECT count(*)::int FROM invoices WHERE organization_id=$1) AS invoices,
        (SELECT count(*)::int FROM charging_sessions WHERE organization_id=$1 AND started_at IS NOT NULL) AS starts`,[org]);
      assert.deepEqual(counts,{invoices:0,starts:0});
      console.log(JSON.stringify({crashTest:'PASS',protocols:['1.6J','2.0.1'],
        provenUnsent:2,uncertain:2,duplicateFrames:0,physicalStarts:0,invoices:0}));
      return;
    }
    await wait(1_000);
  }
  throw new Error('Worker did not reconcile both crash boundaries');
}
async function http(instance:NestFastifyApplication,fixture:Fixture,path:string,payload:object,
  observe:(status:number)=>void){
  // Inject through the real Fastify guard/controller pipeline with a distinct
  // synthetic source address per concurrently simulated customer.
  const response=await instance.inject({method:'POST',url:'/api/v1/charging/sessions/'+path,
    remoteAddress:fixture.ip,headers:headers(fixture.bearer),payload});
  observe(response.statusCode);
  assert.equal(response.statusCode,201,'Customer command request failed');
  return {body:response.json().data as {commandId:string;sessionId:string},at:performance.now()};
}

async function requestWireCommand(instance:NestFastifyApplication,f:Fixture,path:string,
  body:object,action:string,observeHttp:(status:number)=>void,observeWire:(at:number)=>void){
  const waiting=new AbortController();
  const receipt=waitFrame(f.socket,frame=>frame[0]===2&&frame[2]===action,35_000,waiting.signal)
    .then(frame=>{observeWire(frame.at);return frame;});
  const request=http(instance,f,path,body,observeHttp).catch(error=>{
    waiting.abort();
    throw error;
  });
  // A failing socket must not hide the HTTP status or a durable command.
  const [wire,response]=await Promise.allSettled([receipt,request]);
  if(response.status==='rejected')throw response.reason;
  if(wire.status==='rejected')throw wire.reason;
  return {wire:wire.value,response:response.value};
}
function status(f:Fixture,state:'available'|'charging'|'finishing'){
  return call(f.socket,'StatusNotification',f.version==='1.6J'
    ?{connectorId:1,status:{available:'Available',charging:'Charging',finishing:'Finishing'}[state],
      errorCode:'NoError',timestamp:new Date().toISOString()}
    :{evseId:1,connectorId:1,connectorStatus:state==='available'?'Available':'Occupied',timestamp:new Date().toISOString()});
}
async function waitLiveEnergy(instance:NestFastifyApplication,f:Fixture,sessionId:string,
  signal:AbortSignal,onSnapshot:()=>void){
  const response=await fetch((await instance.getUrl())+'/api/v1/charging/sessions/'+sessionId+'/live',{
    headers:headers(f.bearer),signal:AbortSignal.any([signal,AbortSignal.timeout(12_000)]),
  });
  assert.equal(response.status,200,'SSE request failed');
  assert.match(response.headers.get('content-type')??'',/^text\/event-stream/);
  const reader=response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer='';
  try {
    for(;;){
      const {done,value}=await reader.read();
      if(done)throw new Error('SSE terminated before the meter update');
      buffer+=value;
      let end:number;
      while((end=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,end).trimEnd();
        buffer=buffer.slice(end+1);
        if(!line.startsWith('data:'))continue;
        const event=JSON.parse(line.slice(5));
        onSnapshot();
        if(Number(event.metrics?.consumedEnergyKwh)===0.01)return performance.now();
      }
    }
  } finally { await reader.cancel().catch(()=>{}); }
}
async function run(instance:NestFastifyApplication,f:Fixture,trial:Trial,watchSse:boolean):Promise<Result>{
  const old=f.version==='1.6J';
  const start=performance.now();
  const {wire:sentStart,response:started}=await requestWireCommand(instance,f,'start',
    {connectorId:f.connector,idempotencyKey:randomUUID()},old?'RemoteStartTransaction':'RequestStartTransaction',
    value=>{trial.startHttp=value;trial.startHttpMs=performance.now()-start;},
    at=>{trial.startDispatchMs=at-start;});
  const startFrame=sentStart.frame;
  f.socket.send(JSON.stringify([3,startFrame[1],{status:'Accepted'}]));
  const afterStartAck=performance.now();
  const wire=startFrame[3]!;
  let transactionId:string;
  if(old){
    const evidence=await call(f.socket,'StartTransaction',{connectorId:1,idTag:wire.idTag,
      meterStart:startRegisterWh,timestamp:new Date().toISOString()});
    transactionId=String(evidence.transactionId);
  }else{
    transactionId=randomUUID();
    await call(f.socket,'TransactionEvent',{eventType:'Started',timestamp:new Date().toISOString(),
      triggerReason:'RemoteStart',seqNo:0,transactionInfo:{transactionId,remoteStartId:wire.remoteStartId},
      evse:{id:1,connectorId:1},idToken:wire.idToken,
      meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:startRegisterWh,context:'Transaction.Begin'}]}]});
  }
  const physicalStart=performance.now();
  trial.physicalStart=true;
  await status(f,'charging');
  const sse=watchSse?new AbortController():undefined;
  const initial=sse?Promise.withResolvers<void>():undefined;
  const live=sse&&initial?waitLiveEnergy(instance,f,started.body.sessionId,sse.signal,initial.resolve):undefined;
  void live?.catch(error=>initial?.reject(error));
  const reportMeter=(offset:number)=>old
    ?call(f.socket,'MeterValues',{connectorId:1,transactionId:Number(transactionId),
      meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:String(startRegisterWh+10+offset),unit:'Wh'}]}]})
    :call(f.socket,'TransactionEvent',{eventType:'Updated',timestamp:new Date().toISOString(),
      triggerReason:'MeterValuePeriodic',seqNo:1+offset,transactionInfo:{transactionId},evse:{id:1,connectorId:1},
      meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:startRegisterWh+10+offset}]}]});
  try {
    // Add the sample only after the stream has emitted an initial snapshot.
    // Compare subsequent-poll delivery without measuring subscription jitter.
    if(initial)await initial.promise;
    await reportMeter(0);
    const meterAck=performance.now();
    if(live)trial.sseMs=Math.max(0,await live-meterAck);
  } finally { sse?.abort(); }
  for(let update=1;update<=extraMeterUpdates;update++){
    await wait(meterIntervalMs);
    await reportMeter(update);
  }
  const stop=performance.now();
  const {wire:sentStop,response:stopped}=await requestWireCommand(instance,f,started.body.sessionId+'/stop',
    {idempotencyKey:randomUUID()},old?'RemoteStopTransaction':'RequestStopTransaction',
    value=>{trial.stopHttp=value;trial.stopHttpMs=performance.now()-stop;},
    at=>{trial.stopDispatchMs=at-stop;});
  const target=sentStop.frame[3]!.transactionId;
  assert.equal(String(target),transactionId);
  f.socket.send(JSON.stringify([3,sentStop.frame[1],{status:'Accepted'}]));
  const afterStopAck=performance.now();
  if(old)await call(f.socket,'StopTransaction',{transactionId:Number(transactionId),
    meterStop:endRegisterWh,timestamp:new Date().toISOString()});
  else await call(f.socket,'TransactionEvent',{eventType:'Ended',timestamp:new Date().toISOString(),
    triggerReason:'RemoteStop',seqNo:2+extraMeterUpdates,transactionInfo:{transactionId},evse:{id:1,connectorId:1},
    meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:endRegisterWh,context:'Transaction.End'}]}]});
  const physicalEnd=performance.now();
  trial.physicalEnd=true;
  await status(f,'finishing');
  await status(f,'available');
  const deadline=performance.now()+40_000;
  while(performance.now()<deadline){
    const {rows}=await owner.query<{status:string;invoices:number;energy:string|null}>(`
      SELECT s.status,s.energy_kwh::text AS energy,(SELECT count(*)::int FROM invoices i
        WHERE i.charging_session_id=s.id AND i.status='ISSUED') AS invoices
      FROM charging_sessions s WHERE s.id=$1`,[started.body.sessionId]);
    if(rows[0]?.status==='COMPLETED'&&rows[0].invoices===1){
      assert.equal(rows[0].energy,((endRegisterWh-startRegisterWh)/1_000).toFixed(6));
      if(physicalTrace){
        const events=await owner.query<{event_type:string;new_status:string}>(`
          SELECT event_type,new_status FROM charging_session_events WHERE charging_session_id=$1
          AND event_type IN ('START_REQUESTED','TRANSACTION_STARTED','STOP_REQUESTED','TRANSACTION_ENDED')
          ORDER BY occurred_at,id`,[started.body.sessionId]);
        assert.deepEqual(events.rows.map(event=>event.new_status),[
          'START_REQUESTED','CHARGING','STOP_REQUESTED','COMPLETED',
        ]);
      }
      const invoiceMs=performance.now()-physicalEnd;
      const markers=await owner.query<{command_type:string;ack_ms:number;queue_to_marker_ms:number}>(`
        SELECT c.command_type,
          1000*extract(epoch FROM c.acknowledged_at-c.sent_at)::float8 AS ack_ms,
          1000*extract(epoch FROM c.sent_at-q.created_at)::float8 AS queue_to_marker_ms
        FROM charger_commands c JOIN outbox_events q ON q.aggregate_id=c.id
          AND q.aggregate_type='CHARGER_COMMAND' AND q.event_type='CHARGER_COMMAND_QUEUED'
        WHERE c.charging_session_id=$1 AND c.status='ACKNOWLEDGED'`,[started.body.sessionId]);
      const [startMarker]=markers.rows.filter(row=>row.command_type==='REMOTE_START');
      const [stopMarker]=markers.rows.filter(row=>row.command_type==='REMOTE_STOP');
      if(!startMarker||!stopMarker){await wait(100);continue;}
      return {version:f.version,startDispatchMs:sentStart.at-start,stopDispatchMs:sentStop.at-stop,
        startApiMs:started.at-start,stopApiMs:stopped.at-stop,startAckMarkerMs:startMarker.ack_ms,
        stopAckMarkerMs:stopMarker.ack_ms,startQueueToMarkerMs:startMarker.queue_to_marker_ms,
        stopQueueToMarkerMs:stopMarker.queue_to_marker_ms,physicalStartMs:physicalStart-afterStartAck,
        physicalEndMs:physicalEnd-afterStopAck,invoiceMs,sessionId:started.body.sessionId};
    }
    assert((rows[0]?.invoices??0)<=1);
    await wait(200);
  }
  throw new Error('Completed session invoice did not appear');
}
function distribution(values:number[]){
  if(!values.length)return null;
  const sorted=values.toSorted((a,b)=>a-b);
  const p=(n:number)=>Math.round(sorted[Math.ceil(n*sorted.length)-1]!);
  return {n:values.length,p50:p(.5),p95:p(.95),p99:p(.99),max:p(1)};
}
async function probeDatabase(){
  const runtime=new pg.Client({connectionString:appUrl.toString()});
  const connecting=performance.now();
  await runtime.connect();
  const connectMs=Math.round(performance.now()-connecting);
  const roundTrips:number[]=[],transactions:number[]=[];
  try{
    for(let i=0;i<20;i++){
      const query=performance.now();
      await runtime.query('SELECT 1');
      roundTrips.push(performance.now()-query);
      const transaction=performance.now();
      await runtime.query('BEGIN');
      await runtime.query('SELECT 1');
      await runtime.query('COMMIT');
      transactions.push(performance.now()-transaction);
    }
    const {rows}=await runtime.query('EXPLAIN (ANALYZE, FORMAT JSON) SELECT 1');
    return {connectMs,warmSqlMs:distribution(roundTrips),transactionMs:distribution(transactions),
      serverExecutionMs:rows[0]?.['QUERY PLAN']?.[0]?.['Execution Time']};
  }finally{await runtime.end();}
}
try{
  await owner.connect();
  if(syntheticEndpoint)await owner.query("SELECT set_config('app.is_platform_admin','true',false)");
  const {rows:[dataset]}=await owner.query(`SELECT NOT EXISTS (
    SELECT 1 FROM organizations WHERE name<>'Benchmark' OR slug<>id::text
  ) AS synthetic`);
  assert.equal(dataset?.synthetic,true,'Benchmark requires a synthetic database');
  if(!syntheticEndpoint){
    await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
    await owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ev_charger_app');
  }
  const databaseProbe=await probeDatabase();
  await owner.query("INSERT INTO organizations(id,name,slug,country_code,default_currency,default_timezone,status) VALUES($1,'Benchmark',$2,'IN','INR','Asia/Kolkata','ACTIVE')",[org,org]);
  await owner.query("INSERT INTO organization_settings(id,organization_id,charging_rate_per_kwh,deferred_billing_enabled) VALUES($1,$2,16,true)",[randomUUID(),org]);
  await owner.query(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,country_code,latitude,longitude,timezone,status,opening_type,is_public)
    VALUES($1,$2,'Benchmark',$3,'Test Street','Delhi','IN',28.6,77.2,'Asia/Kolkata','ACTIVE','24_HOURS',true)`,[station,org,station]);
  let base:string,port:number|undefined;
  if(crashTest){
    ({base,port}=await launchBackend());
    tokenPrisma=new PrismaService();
  }else{
    const module=await Test.createTestingModule({imports:[AppModule]}).compile();
    app=module.createNestApplication<NestFastifyApplication>(new FastifyAdapter(),{logger:false});
    app.useLogger(['error']);
    app.setGlobalPrefix('api');
    app.enableVersioning({type:VersioningType.URI,defaultVersion:'1'});
    app.useGlobalPipes(new RejectNulPipe(),new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));
    app.useGlobalFilters(new BenchmarkExceptionFilter());
    app.get(OcppGatewayService).attach(app.getHttpServer());
    await app.listen(0,'127.0.0.1');
    base=await app.getUrl();
  }
  const sessions=new SessionTokenService(tokenPrisma??app!.get(PrismaService),
    Buffer.from(process.env.AUTH_SIGNING_KEY_BASE64,'base64'));
  const fixtures:Fixture[]=[];
  for(let i=0;i<count;i++){
    const device=randomUUID(),connector=randomUUID(),evse=randomUUID(),user=randomUUID();
    const version=i%2===0?'1.6J':'2.0.1',identity='benchmark-'+device;
    await owner.query("INSERT INTO users(id,first_name,email,status) VALUES($1,'Benchmark',$2,'ACTIVE')",[user,user+'@example.test']);
    await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,protocol_version,charge_point_identity,connection_status,security_profile,commissioned_at)
      VALUES($1,$2,$3,$4,$5,'DISCONNECTED',2,now())`,[device,org,station,version,identity]);
    await owner.query(`INSERT INTO charger_credentials(id,charging_device_id,credential_type,secret_reference)
      VALUES($1,$2,'BASIC_AUTH',$3)`,[randomUUID(),device,passwordHash]);
    await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,evse_uid,evse_numeric_id,status)
      VALUES($1,$2,$3,$4,$5,1,'UNKNOWN')`,[evse,org,station,device,evse]);
    await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,evse_id,connector_number,connector_standard,power_type,current_status)
      VALUES($1,$2,$3,$4,$5,1,'IEC_62196_T2','AC_3_PHASE','UNKNOWN')`,[connector,org,station,device,evse]);
    await owner.query(`INSERT INTO charger_capabilities(id,charging_device_id,capability_key,is_supported,verified_at)
      VALUES($1,$2,'remoteStart',true,now()),($3,$2,'remoteStop',true,now())`,[randomUUID(),device,randomUUID()]);
    const bearer=(await sessions.issue(user)).accessToken;
    fixtures.push(await bootFixture(base,{version,connector,bearer,identity,device,ip:'192.0.2.'+String(i+1)}));
  }
  if(!crashTest)for(const [i,f] of fixtures.entries()){
    if(f.socket.readyState===WebSocket.OPEN)continue;
    console.log(JSON.stringify({phase:'simulator reconnected before workload',protocol:f.version}));
    fixtures[i]=await bootFixture(base,f);
  }
  if(app)await exerciseLoad(app,fixtures,databaseProbe);
  else await verifyWorkerCrash(base,port!,fixtures);
} finally {
  for(const timer of timers)clearInterval(timer);
  for(const socket of sockets)socket.terminate();
  if(app)await app.close();
  if(tokenPrisma)await tokenPrisma.onApplicationShutdown();
  if(backend && backend.signalCode===null && backend.exitCode===null){
    const exited=once(backend,'exit');
    backend.kill('SIGTERM');
    await exited;
  }
  await owner.end();
}

async function exerciseLoad(app:NestFastifyApplication,fixtures:Fixture[],
  databaseProbe:Awaited<ReturnType<typeof probeDatabase>>){
  const observer=new pg.Client({connectionString:ownerUrl.toString()});
  await observer.connect();
  let lockSample:Promise<unknown>|undefined;
  const sampleLocks=setInterval(()=>{
    if(lockSample)return;
    lockSample=observer.query<{n:number}>(`SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname=current_database() AND usename=$1 AND wait_event_type='Lock'`,
    [decodeURIComponent(appUrl.username)]).then(({rows})=>{
      peakDatabaseLockWaiters=Math.max(peakDatabaseLockWaiters,rows[0]?.n??0);
    }).catch(()=>{}).finally(()=>{lockSample=undefined;});
  },333);
  sampleLocks.unref();
  eventLoop.enable();
  sampling=true;
  console.log(JSON.stringify({phase:'dispatch workload started',count,cycles,oneWayDatabaseDelayMs:delay}));
  const records:PromiseSettledResult<Result>[]=[];
  const trials:Trial[]=[];
  try{
    for(let cycle=0;cycle<cycles;cycle++){
      const wave=fixtures.map((f,index)=>{
        const trial:Trial={version:f.version};
        trials.push(trial);
        return (async()=>{
          if(gap && index>=batch)await wait(gap*Math.floor(index/batch));
          return run(app,f,trial,index<sseClients);
        })();
      });
      records.push(...await Promise.allSettled(wave));
    }
  }finally{
    sampling=false;
    clearInterval(sampleLocks);
    await lockSample;
    await observer.end();
    eventLoop.disable();
  }
  const passed=records.flatMap(r=>r.status==='fulfilled'?[r.value]:[]);
  const result=Object.fromEntries(['1.6J','2.0.1','all'].map(version=>{
    const rows=passed.filter(p=>version==='all'||p.version===version);
    const keys=['startDispatchMs','stopDispatchMs','startApiMs','stopApiMs','startAckMarkerMs','stopAckMarkerMs',
      'startQueueToMarkerMs','stopQueueToMarkerMs','physicalStartMs','physicalEndMs','invoiceMs'] as const;
    return [version,Object.fromEntries(keys.map(key=>[key,distribution(rows.map(p=>p[key]))]))];
  }));
  const {rows:sessionStates}=await owner.query(`SELECT status,count(*)::int AS count
    FROM charging_sessions WHERE organization_id=$1 GROUP BY status ORDER BY status`,[org]);
  const {rows:commandStates}=await owner.query(`SELECT command_type,status,error_code,
    sent_at IS NOT NULL AS dispatch_marker,count(*)::int AS count FROM charger_commands
    WHERE organization_id=$1 GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`,[org]);
  const dispatch=Object.fromEntries(['1.6J','2.0.1','all'].map(version=>{
    const rows=trials.filter(t=>version==='all'||t.version===version);
    const countByStatus=(values:(number|undefined)[])=>{
      const histogram:Record<string,number>={};
      for(const value of values){const key=value??'no-response';histogram[key]=(histogram[key]??0)+1;}
      return histogram;
    };
    return [version,{startHttp:countByStatus(rows.map(t=>t.startHttp)),
      stopHttp:countByStatus(rows.filter(t=>t.physicalStart).map(t=>t.stopHttp)),
      startHttpMs:distribution(rows.flatMap(t=>t.startHttpMs===undefined?[]:[t.startHttpMs])),
      stopHttpMs:distribution(rows.flatMap(t=>t.stopHttpMs===undefined?[]:[t.stopHttpMs])),
      admittedStarts:rows.filter(t=>t.startHttp===201).length,
      admittedStops:rows.filter(t=>t.stopHttp===201).length,
      startFrames:distribution(rows.flatMap(t=>t.startDispatchMs===undefined?[]:[t.startDispatchMs])),
      stopFrames:distribution(rows.flatMap(t=>t.stopDispatchMs===undefined?[]:[t.stopDispatchMs])),
      physicalStarts:rows.filter(t=>t.physicalStart).length,
      physicalEnds:rows.filter(t=>t.physicalEnd).length,
      sseMeterDeliveryMs:distribution(rows.flatMap(t=>t.sseMs===undefined?[]:[t.sseMs]))}];
  }));
  console.log(JSON.stringify({count,cycles,batch,gap,sseClients,extraMeterUpdates,meterIntervalMs,physicalTrace,
    oneWayDatabaseDelayMs:delay,attempted:records.length,
    succeeded:passed.length,failed:records.length-passed.length,eventLoopP99Ms:Math.round(eventLoop.percentile(99)/1e6),
    poolCheckoutMs:distribution(checkoutTimesMs),peakQueuedCheckouts,peakPoolConnections,peakDatabaseLockWaiters,
    databaseProbe,dispatch,sessionStates,commandStates,socketCloseCodes,
    databaseAdmission:app.get(PrismaService).databaseAdmissionSnapshot?.(),result}));
  if(passed.length!==records.length){
    const failures=records.flatMap(r=>r.status==='rejected'&&r.reason instanceof Error?[r.reason.message]:[]);
    console.error(JSON.stringify({failures}));
    process.exitCode=1;
  }
}
