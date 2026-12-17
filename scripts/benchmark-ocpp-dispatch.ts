import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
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
const crashDuringAck=process.env.PERF_CRASH_DURING_ACK==='1';
const activeCrash=process.env.PERF_ACTIVE_CRASH==='1';
const safetyScenario=process.env.PERF_SAFETY_SCENARIO;
const ackLockTimeout=safetyScenario==='ack-timeout';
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
if(crashTest||activeCrash)assert(!syntheticEndpoint&&count===4&&cycles===1&&delay===0&&!safetyScenario,
  'Crash experiment requires four disposable loopback fixtures, one cycle and no SQL delay');
if(crashDuringAck)assert(crashTest&&!activeCrash,'ACK crash extends only the isolated worker crash fixture');
if(safetyScenario)assert(!syntheticEndpoint&&count===4&&cycles===1&&delay===0&&
  ['pressure','inbound','sse','cancel','ack','ack-timeout'].includes(safetyScenario),
  'Use four isolated synthetic devices');
if(ackLockTimeout)appUrl.searchParams.set('options','-c lock_timeout=1300ms');
let sampling=false,peakQueuedCheckouts=0,peakPoolConnections=0,peakDatabaseLockWaiters=0;
const checkoutTimesMs:number[]=[];
const traceEnabled=process.env.PERF_TRACE==='1';
type Span={stage:string;from:number;to:number;fingerprint?:string};
const traceContext=new AsyncLocalStorage<Span[]>();
const commandSpans=new Map<string,Span[]>();
const firstSelected=new Map<string,Span>();
const socketSent=new Map<string,number>();
const routerResponse=new Map<string,number>();
const queuedDriverCalls=new Map<string,number>();
function span(stage:string,from:number,detail?:string,trace=traceContext.getStore()){
  trace?.push({stage,from,to:performance.now(),...(detail?{fingerprint:detail}:{})});
}
const originalConnect=pg.Pool.prototype.connect;
pg.Pool.prototype.connect=function(this:pg.Pool,...args:unknown[]){
  const started=performance.now();
  const measure=sampling;
  const completed=()=>{
    if(measure)checkoutTimesMs.push(performance.now()-started);
    span('driver checkout (includes new connection if needed)',started);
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
if(delay||traceEnabled){
  const originalQuery=pg.Client.prototype.query;
  pg.Client.prototype.query=function(this:pg.Client,...args:unknown[]){
    if(this.user!==decodeURIComponent(appUrl.username))return Reflect.apply(originalQuery,this,args);
    const first=args[0];
    const statement=typeof first==='string'?first:
      (typeof first==='object'&&first!==null&&'text' in first?String(first.text):'');
    const trace=traceContext.getStore(),started=performance.now();
    const ranking=traceEnabled&&statement.includes('WITH pending AS');
    const fingerprint=traceEnabled?createHash('sha256').update(statement.replace(/\s+/g,' ').trim())
      .digest('hex').slice(0,16):undefined;
    if(traceEnabled&&(this as pg.Client&{_queryQueue?:unknown[]})._queryQueue?.length){
      const relation=statement.match(/\b(?:FROM|UPDATE|INTO)\s+((?:"public"\.)?"?[a-z_]+"?)/i)?.[1];
      const key=(relation??'unknown')+':'+fingerprint;
      queuedDriverCalls.set(key,(queuedDriverCalls.get(key)??0)+1);
    }
    const stage=/^\s*commit\b/i.test(statement)?'commit client round trip':/\bFOR (?:NO KEY )?UPDATE\b/i.test(statement)?
      'lock-bearing SQL client round trip':'SQL client round trip';
    const record=(value:unknown)=>{
      if(trace)span(stage,started,fingerprint,trace);
      if(ranking&&typeof value==='object'&&value!==null&&'rows' in value&&Array.isArray(value.rows)){
        for(const row of value.rows){
          const id=Array.isArray(row)?row[0]:row.id;
          if(typeof id==='string'&&!firstSelected.has(id))
            firstSelected.set(id,{stage:'first ranked selection observed',from:started,to:performance.now(),fingerprint});
        }
      }
    };
    const callbackIndex=args.findIndex(arg=>typeof arg==='function');
    if(callbackIndex>=0){
      const callback=args[callbackIndex] as (...params:unknown[])=>void;
      args[callbackIndex]=(...params:unknown[])=>{
        record(params[1]);
        if(delay)setTimeout(()=>callback(...params),delay*2);
        else callback(...params);
      };
      return Reflect.apply(originalQuery,this,args);
    }
    const result=Reflect.apply(originalQuery,this,args);
    return result instanceof Promise?result.then(async value=>{
      record(value);
      if(delay)await wait(delay*2);
      return value;
    },error=>{record(undefined);throw error;}):result;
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
if(traceEnabled){
  const {AccessGuard}=await import('../dist/modules/auth/access.guard.js');
  const {OcppCommandOutbox}=await import('../dist/modules/ocpp/ocpp-command-outbox.service.js');
  const {OcppCommandRouter}=await import('../dist/modules/ocpp/ocpp-command-router.js');
  const {DatabaseAdmission}=await import('../dist/database/database-admission.js').catch(()=>({DatabaseAdmission:undefined}));
  if(DatabaseAdmission){
    const admit=DatabaseAdmission.prototype.run;
    DatabaseAdmission.prototype.run=function<T>(this:InstanceType<typeof DatabaseAdmission>,work:()=>Promise<T>){
      const began=performance.now();
      return admit.call(this,()=>{
        span('application admission wait',began);
        return work();
      }) as Promise<T>;
    };
  }
  const canActivate=AccessGuard.prototype.canActivate;
  AccessGuard.prototype.canActivate=async function(...args){
    const began=performance.now();
    try{return await canActivate.apply(this,args);}
    finally{span('HTTP access guard inclusive',began);}
  };
  const dispatch=OcppCommandOutbox.prototype.dispatch;
  const claimTraces=new WeakSet<Span[]>();
  OcppCommandOutbox.prototype.dispatch=function(commandId,responseReceived){
    const started=performance.now();
    const trace:Span[]=[];
    claimTraces.add(trace);
    commandSpans.set(commandId,trace);
    return traceContext.run(trace,async()=>{
      try{return await dispatch.call(this,commandId,responseReceived);}
      finally{span('worker claim through durable outcome inclusive',started);}
    });
  };
  const platformTransaction=PrismaService.prototype.withPlatformTransaction;
  PrismaService.prototype.withPlatformTransaction=function<T>(
    this:InstanceType<typeof PrismaService>,work:Parameters<typeof platformTransaction<T>>[0]){
    const invoke=()=>Reflect.apply(platformTransaction,this,[work]) as Promise<T>;
    const trace=traceContext.getStore();
    if(!trace||!claimTraces.delete(trace))return invoke();
    const at=performance.now();
    return invoke().finally(()=>span('command claim transaction inclusive',at,undefined,trace));
  };
  const send=OcppCommandRouter.prototype.sendCommand;
  OcppCommandRouter.prototype.sendCommand=function(device,version,action,payload,timeout,metadata,fence,canWrite){
    const trace=traceContext.getStore(),start=performance.now();
    const sent=send.call(this,device,version,action,payload,timeout,metadata,fence&&(()=>{
      const at=performance.now();
      return traceContext.run(trace??[],async()=>{
        try{return await fence();}
        finally{span('final send fence inclusive',at);}
      });
    }),canWrite);
    return sent.finally(()=>span('router entry to protocol result inclusive',start,undefined,trace));
  };
  const socketSend=WebSocket.prototype.send;
  WebSocket.prototype.send=function(this:WebSocket,...args:unknown[]){
    const data=args[0];
    if(typeof data==='string'&&data.startsWith('[2,')){
      const [,id,action]=JSON.parse(data) as Frame;
      if(typeof action==='string'&&/^(Remote(?:Start|Stop)Transaction|Request(?:Start|Stop)Transaction)$/.test(action)){
        socketSent.set(id,performance.now());
      }
    }
    return Reflect.apply(socketSend,this,args);
  } as typeof socketSend;
  const receive=OcppCommandRouter.prototype.receiveResponse;
  OcppCommandRouter.prototype.receiveResponse=function(...args){
    const began=performance.now();
    const matched=receive.apply(this,args);
    if(matched)routerResponse.set(args[2].messageId,began);
    return matched;
  };
}
if(process.env.PERF_TRACE_PARITY_CHECK==='1'){
  const {OcppCommandRouter,OcppCommandNotSentError}=
    await import('../dist/modules/ocpp/ocpp-command-router.js');
  const {OcppSchemaValidator}=await import('../dist/modules/ocpp/schema-validator.js');
  for(const [version,action,payload] of [
    ['1.6J','RemoteStartTransaction',{idTag:'fixture',connectorId:1}],
    ['1.6J','RemoteStopTransaction',{transactionId:1}],
    ['2.0.1','RequestStartTransaction',{idToken:{idToken:'fixture',type:'Central'},remoteStartId:1,evseId:1}],
    ['2.0.1','RequestStopTransaction',{transactionId:'fixture'}],
  ] as const){
    let socketWrites=0,writeChecks=0;
    const socket={
      readyState:WebSocket.OPEN,
      send:()=>{socketWrites++;},
      close:()=>{},
    } as unknown as WebSocket;
    const router=new OcppCommandRouter(new OcppSchemaValidator());
    const device=randomUUID();
    router.connected(device,version,socket);
    router.bootAccepted(device,socket);
    await assert.rejects(router.sendCommand(device,version,action,payload,500,
      undefined,async()=>true,()=>{writeChecks++;return false;}),OcppCommandNotSentError);
    assert.equal(writeChecks,1,`${version} ${action} must retain the socket-write fence`);
    assert.equal(socketWrites,0,`${version} ${action} must not write after a failed fence`);
    router.shutdown();
  }
  console.log(JSON.stringify({phase:'trace socket-write parity',traceEnabled,result:'PASS',
    actions:4}));
}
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
  identity:string;device:string;user:string};
type MeterObservation={sent:number;ack?:number;visible?:number};
type Trial={version:string;startHttp?:number;stopHttp?:number;startDispatchMs?:number;
  stopDispatchMs?:number;physicalStart?:boolean;physicalEnd?:boolean;
  startHttpMs?:number;stopHttpMs?:number;startCommandId?:string;stopCommandId?:string;
  startOfferedAt?:number;stopOfferedAt?:number;
  startHttpTrace?:Span[];stopHttpTrace?:Span[];
  startAckSentAt?:number;stopAckSentAt?:number;
  startWireId?:string;stopWireId?:string;
  stream?:{updates:MeterObservation[];terminal:boolean;terminatedEarly:boolean;failed:boolean};};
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
  return exchange(socket,[2,randomUUID(),action,payload]);
}
async function exchange(socket:WebSocket,frame:Frame){
  const id=frame[1];
  const pending=waitFrame(socket,frame=>frame[1]===id);
  socket.send(JSON.stringify(frame));
  const result=(await pending).frame;
  assert.equal(result[0],3,frame[2]+' OCPP CALL was rejected');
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
  const frames=new Map<string,Frame>();
  for(const f of fixtures)f.socket.on('message',data=>{
    const frame=JSON.parse(data.toString()) as Frame;
    if(frame[0]===2&&frame[2]===startAction(f))frames.set(f.device,frame);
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
    if(crashDuringAck){
      const {rows:[lockOwner]}=await lock.query<{pid:number}>('SELECT pg_backend_pid() AS pid');
      assert.ok(lockOwner);
      await lock.query('SELECT id FROM charger_commands WHERE id=ANY($1::uuid[]) FOR UPDATE',
        [commandIds.slice(2)]);
      for(const f of transmitted)accepted(f,frames.get(f.device)!);
      const observer=new pg.Client({connectionString:appUrl.toString()});
      await observer.connect();
      try{
        await until(async()=>{
          const {rows:[row]}=await observer.query<{count:number}>(`SELECT count(*)::int AS count
            FROM pg_stat_activity WHERE datname=current_database()
              AND $1=ANY(pg_blocking_pids(pid)) AND query ILIKE 'UPDATE%charger_commands%'`,
          [lockOwner.pid]);
          return row?.count===transmitted.length ? true : undefined;
        },'Both received ACKs must reach PostgreSQL and wait for persistence before the crash',3_000);
      }finally{await observer.end();}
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
        crashDuringAck,
        provenUnsent:2,uncertain:2,duplicateFrames:0,physicalStarts:0,invoices:0}));
      return;
    }
    await wait(1_000);
  }
  throw new Error('Worker did not reconcile both crash boundaries');
}
async function http(instance:NestFastifyApplication,fixture:Fixture,path:string,payload:object,
  observe:(status:number,commandId?:string)=>void){
  // Inject through the real Fastify guard/controller pipeline with a distinct
  // synthetic source address per concurrently simulated customer.
  const response=await instance.inject({method:'POST',url:'/api/v1/charging/sessions/'+path,
    remoteAddress:fixture.ip,headers:headers(fixture.bearer),payload});
  const body=response.statusCode===201?response.json().data as {commandId:string;sessionId:string}:undefined;
  observe(response.statusCode,body?.commandId);
  assert.equal(response.statusCode,201,'Customer command request failed');
  return {body:body!,at:performance.now()};
}

async function requestWireCommand(instance:NestFastifyApplication,f:Fixture,path:string,
  body:object,action:string,observeHttp:(status:number,id?:string)=>void,observeWire:(at:number)=>void,
  trace?:Span[]){
  const waiting=new AbortController();
  const receipt=waitFrame(f.socket,frame=>frame[0]===2&&frame[2]===action,35_000,waiting.signal)
    .then(frame=>{observeWire(frame.at);return frame;});
  const perform=()=>http(instance,f,path,body,observeHttp);
  const request=(trace?traceContext.run(trace,perform):perform()).catch(error=>{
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
const startAction=(f:Fixture)=>f.version==='1.6J'?'RemoteStartTransaction':'RequestStartTransaction';
const stopAction=(f:Fixture)=>f.version==='1.6J'?'RemoteStopTransaction':'RequestStopTransaction';
const accepted=(f:Fixture,frame:Frame)=>f.socket.send(JSON.stringify([3,frame[1],{status:'Accepted'}]));
async function beginPhysical(f:Fixture,frame:Frame){
  accepted(f,frame);
  const payload=frame[3]!;
  if(f.version==='1.6J'){
    const evidence=await call(f.socket,'StartTransaction',{connectorId:1,idTag:payload.idTag,
      meterStart:startRegisterWh,timestamp:new Date().toISOString()});
    assert.equal((evidence.idTagInfo as {status:string}).status,'Accepted');
    assert(Number.isInteger(evidence.transactionId));
    return String(evidence.transactionId);
  }
  const transactionId=randomUUID();
  await call(f.socket,'TransactionEvent',{eventType:'Started',timestamp:new Date().toISOString(),
    triggerReason:'RemoteStart',seqNo:0,transactionInfo:{transactionId,remoteStartId:payload.remoteStartId},
    evse:{id:1,connectorId:1},idToken:payload.idToken,
    meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:startRegisterWh,context:'Transaction.Begin'}]}]});
  return transactionId;
}
function finalEvidence(f:Fixture,transactionId:string,seqNo:number):Frame {
  const timestamp=new Date().toISOString();
  return f.version==='1.6J'?[2,randomUUID(),'StopTransaction',{
    transactionId:Number(transactionId),meterStop:endRegisterWh,timestamp,
  }]:[2,randomUUID(),'TransactionEvent',{eventType:'Ended',timestamp,triggerReason:'RemoteStop',
    seqNo,transactionInfo:{transactionId},evse:{id:1,connectorId:1},
    meterValue:[{timestamp,sampledValue:[{value:endRegisterWh,context:'Transaction.End'}]}]}];
}
function meterEvidence(f:Fixture,transactionId:string,offset=0){
  const timestamp=new Date().toISOString();
  return f.version==='1.6J'
    ?call(f.socket,'MeterValues',{connectorId:1,transactionId:Number(transactionId),
      meterValue:[{timestamp,sampledValue:[{value:String(startRegisterWh+10+offset),unit:'Wh'}]}]})
    :call(f.socket,'TransactionEvent',{eventType:'Updated',timestamp,triggerReason:'MeterValuePeriodic',
      seqNo:1+offset,transactionInfo:{transactionId},evse:{id:1,connectorId:1},
      meterValue:[{timestamp,sampledValue:[{value:startRegisterWh+10+offset}]}]});
}
async function until<T>(check:()=>Promise<T|undefined>,message:string,timeout=30_000){
  const deadline=performance.now()+timeout;
  while(performance.now()<deadline){
    const result=await check();
    if(result!==undefined)return result;
    await wait(100);
  }
  throw new Error(message);
}
async function invoice(sessionId:string){
  return until(async()=>{
    const {rows:[row]}=await owner.query(`SELECT s.status,s.energy_kwh::text AS energy,
      count(i.id)::int AS invoices FROM charging_sessions s LEFT JOIN invoices i ON
      i.charging_session_id=s.id AND i.status='ISSUED' WHERE s.id=$1 GROUP BY s.id`,[sessionId]);
    assert((row?.invoices??0)<=1);
    if(row?.status==='COMPLETED'&&row.invoices===1){
      assert.equal(row.energy,((endRegisterWh-startRegisterWh)/1000).toFixed(6));
      return row;
    }
  },'Expected one issued invoice with verified energy');
}
async function lease(f:Fixture){
  const {rows:[row]}=await owner.query<{epoch:string;updated_at:Date}>(`SELECT epoch::text,updated_at
    FROM ocpp_connection_leases WHERE charging_device_id=$1`,[f.device]);
  assert.ok(row,'Fixture lease missing');
  return row;
}
async function commandUntil(commandId:string,check:(row:{status:string;error_code:string|null;sent_at:Date|null})=>boolean,
  timeout=30_000){
  return until(async()=>{
    const {rows:[row]}=await owner.query(`SELECT status,error_code,sent_at FROM charger_commands WHERE id=$1`,[commandId]);
    if(row&&check(row))return row;
  },'Expected durable command state',timeout);
}
async function fetchCommand(base:string,f:Fixture,path:string,payload:object,action:string){
  const frame=waitFrame(f.socket,value=>value[0]===2&&value[2]===action);
  const response=await fetch(base+'/api/v1/charging/sessions/'+path,{method:'POST',
    headers:{...headers(f.bearer),'Content-Type':'application/json'},body:JSON.stringify(payload)});
  assert.equal(response.status,201);
  const {data}=await response.json() as {data:{sessionId:string;commandId:string}};
  return {frame:(await frame).frame,...data};
}
async function readLive(instance:NestFastifyApplication,f:Fixture,sessionId:string,
  signal:AbortSignal,onSnapshot:(energy:number,status:string,at:number)=>void){
  const response=await fetch((await instance.getUrl())+'/api/v1/charging/sessions/'+sessionId+'/live',{
    headers:headers(f.bearer),signal:AbortSignal.any([signal,AbortSignal.timeout(180_000)]),
  });
  assert.equal(response.status,200,'SSE request failed');
  assert.match(response.headers.get('content-type')??'',/^text\/event-stream/);
  const reader=response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer='';
  try {
    for(;;){
      const {done,value}=await reader.read();
      if(done)return;
      buffer+=value;
      let end:number;
      while((end=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,end).trimEnd();
        buffer=buffer.slice(end+1);
        if(!line.startsWith('data:'))continue;
        const event=JSON.parse(line.slice(5));
        onSnapshot(Math.round(Number(event.metrics?.consumedEnergyKwh)*1000),
          event.session?.status,performance.now());
      }
    }
  } finally { await reader.cancel().catch(()=>{}); }
}
async function verifyStopPressure(instance:NestFastifyApplication,fixtures:Fixture[]){
  assert.equal(process.env.OCPP_MAX_CONCURRENT_CHARGERS,'3');
  assert.equal(process.env.DATABASE_POOL_MAX,'10');
  const base=await instance.getUrl();
  const {OcppConnectionLeaseService}=await import('../dist/modules/ocpp/ocpp-connection-lease.service.js');
  const {withDatabaseWorkload}=await import('../dist/database/database-admission.js');
  const leases=instance.get(OcppConnectionLeaseService);
  const active=await Promise.all(fixtures.slice(0,2).map(async f=>{
    const start=await fetchCommand(base,f,'start',{connectorId:f.connector,idempotencyKey:randomUUID()},startAction(f));
    return {f,sessionId:start.sessionId,transactionId:await beginPhysical(f,start.frame),epoch:await lease(f)};
  }));
  const blocked=await Promise.all(fixtures.slice(2).map(async f=>({f,...await fetchCommand(base,f,'start',
    {connectorId:f.connector,idempotencyKey:randomUUID()},startAction(f))})));
  const matches=new Map<string,number>();
  for(const f of fixtures)f.socket.on('message',raw=>{
    const frame=JSON.parse(raw.toString()) as Frame;
    if(frame[0]===2&&(frame[2]===startAction(f)||frame[2]===stopAction(f)))
      matches.set(f.device,(matches.get(f.device)??0)+1);
  });
  const streams=active.map(({f,sessionId})=>{
    const initial=Promise.withResolvers<void>(), controller=new AbortController();
    const states:string[]=[];
    const done=readLive(instance,f,sessionId,controller.signal,(_energy,state)=>{
      states.push(state);
      initial.resolve();
    }).catch(error=>{initial.reject(error);});
    return {initial,controller,states,done};
  });
  const release=Promise.withResolvers<void>();
  let open=0;
  const holdingPids:number[]=[];
  const allOpen=Promise.withResolvers<void>();
  const prisma=instance.get(PrismaService);
  let holds:Promise<void>[]=[];
  try {
    await Promise.all(streams.map(x=>x.initial.promise));
    const read=(path:string,fixture=active[0]!.f)=>instance.inject({method:'GET',
      url:'/api/v1/'+path,remoteAddress:fixture.ip,headers:headers(fixture.bearer)});
    const admin=fixtures[2]!;
    const role=randomUUID();
    await owner.query("INSERT INTO roles(id,key,name,scope,is_system) VALUES($1,'SUPER_ADMIN','Super Admin','PLATFORM',true)",[role]);
    await owner.query('INSERT INTO user_platform_roles(user_id,role_id) VALUES($1,$2)',[admin.user,role]);
    const ordinary=['users/me','stations','charging/sessions','invoices','reservations','admin/stats'];
    const readOrdinary=()=>Promise.all(ordinary.map(path=>read(path,path.startsWith('admin/')?admin:undefined)));
    const before=await readOrdinary();
    assert.deepEqual(before.map(response=>response.statusCode),[200,200,200,200,200,200]);
    assert.equal((await read('admin/stats')).statusCode,403);
    // Prove real pool occupancy before initiating the competing HTTP and OCPP work.
    holds=Array.from({length:7},()=>prisma.withPlatformTransaction(async tx=>{
      const [backend]=await tx.$queryRaw<Array<{pid:number}>>`SELECT pg_backend_pid() AS pid`;
      holdingPids.push(backend!.pid);
      if(++open===7)allOpen.resolve();
      await release.promise;
    }).catch(error=>{allOpen.reject(error);throw error;}));
    void Promise.allSettled(holds);
    await allOpen.promise;
    const peak=(await owner.query(`SELECT count(DISTINCT pid)::int AS n FROM pg_locks
      WHERE pid=ANY($1::int[]) AND locktype='virtualxid' AND granted`,[holdingPids])).rows[0]?.n;
    assert.equal(peak,7);
    const ordinaryWhileBusy=readOrdinary();
    const readiness=read('health/ready');
    const renewed=withDatabaseWorkload('lease',()=>leases.renew(active[0]!.f.device,BigInt(active[0]!.epoch.epoch)));
    const started=performance.now();
    const captured=await Promise.all(active.map(async item=>{
      const {f,sessionId,transactionId}=item;
      const stopPromise=fetchCommand(base,f,sessionId+'/stop',{idempotencyKey:randomUUID()},stopAction(f));
      await meterEvidence(f,transactionId);
      const stop=await stopPromise;
      const dispatchMs=performance.now()-started;
      assert(dispatchMs<2_000,'Stop waited behind customer transactions or unanswered Starts');
      assert.equal(String(stop.frame[3]?.transactionId),transactionId);
      const refreshed=await lease(f);
      assert.equal(refreshed.epoch,item.epoch.epoch);
      assert(refreshed.updated_at>item.epoch.updated_at);
      accepted(f,stop.frame);
      await commandUntil(stop.commandId,row=>row.status==='ACKNOWLEDGED');
      return {...item,commandId:stop.commandId,dispatchMs};
    }));
    const pressure=await readiness;
    assert.equal(await renewed,true);
    assert.equal(pressure.statusCode,503);
    assert.match(pressure.body,/Database capacity is temporarily unavailable/);
    const other=await ordinaryWhileBusy;
    assert.deepEqual(other.map(r=>r.statusCode),ordinary.map(()=>503));
    release.resolve();
    await Promise.all(holds);
    await Promise.all(blocked.map(async item=>{
      accepted(item.f,item.frame);
      await commandUntil(item.commandId,row=>row.status==='ACKNOWLEDGED');
    }));
    await Promise.all(captured.map(async ({f,sessionId,transactionId})=>{
      await exchange(f.socket,finalEvidence(f,transactionId,2));
      await invoice(sessionId);
    }));
    await Promise.all(streams.map(x=>x.done));
    assert(streams.every(s=>s.states.includes('CHARGING')&&s.states.at(-1)==='COMPLETED'));
    assert.deepEqual(fixtures.map(f=>matches.get(f.device)??0),[1,1,0,0]);
    assert.equal((await read('health/ready')).statusCode,200);
    console.log(JSON.stringify({scenario:'protected Stop SQL scan',result:'PASS',ordinaryHeld:peak,
      idleStatus:before.map(r=>r.statusCode),ordinaryStatus:other.map(r=>r.statusCode),
      leaseProgress:true,readinessBeforeRelease:pressure.statusCode,
      dispatch:captured.map(({f,commandId,dispatchMs})=>({protocol:f.version,commandId,dispatchMs})),
      terminalStreams:2,invoices:2,duplicatePhysicalCalls:0,
      ...(traceEnabled?{queuedDriverCalls:Object.fromEntries(queuedDriverCalls)}:{})}));
  }finally{
    release.resolve();
    await Promise.allSettled(holds);
    for(const stream of streams)stream.controller.abort();
  }
}

async function verifyAckPersistenceDoesNotOccupyWireSlot(instance:NestFastifyApplication,fixtures:Fixture[]){
  assert.equal(process.env.OCPP_MAX_CONCURRENT_CHARGERS,'2');
  const base=await instance.getUrl();
  const timings=[];
  for(const [first,second] of [[fixtures[0]!,fixtures[1]!],[fixtures[3]!,fixtures[2]!]]){
    const sent=await fetchCommand(base,first,'start',{connectorId:first.connector,
      idempotencyKey:randomUUID()},startAction(first));
    const readBeforeCommit=await owner.query('SELECT status FROM charger_commands WHERE id=$1',[sent.commandId]);
    assert.equal(readBeforeCommit.rows[0]?.status,'SENDING');
    const lock=new pg.Client({connectionString:ownerUrl.toString()});
    await lock.connect();
    let offered:ReturnType<typeof fetchCommand>|undefined;
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT id FROM charger_commands WHERE id=$1 FOR UPDATE',[sent.commandId]);
      const began=performance.now();
      accepted(first,sent.frame);
      offered=fetchCommand(base,second,'start',{connectorId:second.connector,
        idempotencyKey:randomUUID()},startAction(second));
      const next=await Promise.race([offered,wait(1_800).then(()=>{
        throw new Error('Second Start could not dispatch while first ACK was locked');
      })]);
      const elapsedMs=performance.now()-began;
      const stillPending=await owner.query('SELECT status FROM charger_commands WHERE id=$1',[sent.commandId]);
      assert.equal(stillPending.rows[0]?.status,'SENDING');
      accepted(second,next.frame);
      await commandUntil(next.commandId,row=>row.status==='ACKNOWLEDGED');
      if(ackLockTimeout)await wait(Math.max(0,1_500-(performance.now()-began)));
      timings.push({protocol:first.version,nextProtocol:second.version,elapsedMs});
    } finally {
      await lock.query('ROLLBACK');
      await lock.end();
      await offered?.catch(()=>{});
    }
    if(ackLockTimeout){
      const failed=await commandUntil(sent.commandId,row=>row.status==='UNKNOWN');
      assert.equal(failed.error_code,'COMMAND_OUTCOME_UNKNOWN');
      assert(failed.sent_at instanceof Date);
      const {rows:[alert]}=await owner.query(`SELECT count(*)::int AS count FROM outbox_events
        WHERE aggregate_id=$1 AND event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'`,[sent.commandId]);
      assert.equal(alert.count,1);
    }else await commandUntil(sent.commandId,row=>row.status==='ACKNOWLEDGED');
  }
  console.log(JSON.stringify({scenario:'wire slot released before durable ACK',
    ackLockTimeout,result:'PASS',timings}));
}

async function verifyInboundBoundary(instance:NestFastifyApplication,fixtures:Fixture[]){
  const base=await instance.getUrl();
  const lock=new pg.Client({connectionString:ownerUrl.toString()});
  await lock.connect();
  try{
    for(const f of fixtures.slice(0,2)){
      const start=await fetchCommand(base,f,'start',{connectorId:f.connector,idempotencyKey:randomUUID()},startAction(f));
      const transactionId=await beginPhysical(f,start.frame),oldLease=await lease(f);
      const stop=await fetchCommand(base,f,start.sessionId+'/stop',{idempotencyKey:randomUUID()},stopAction(f));
      const final=finalEvidence(f,transactionId,2);
      await lock.query('BEGIN');
      try{
        await lock.query('SELECT epoch FROM ocpp_connection_leases WHERE charging_device_id=$1 FOR UPDATE',[f.device]);
        const close=once(f.socket,'close');
        accepted(f,stop.frame);
        f.socket.send(JSON.stringify(final));
        for(let i=0;i<30;i++)f.socket.send(JSON.stringify([2,randomUUID(),'Heartbeat',{}]));
        const pong=once(f.socket,'pong');
        f.socket.ping();
        await pong; // The 32 preceding data frames reached the same server socket.
        assert.equal(f.socket.readyState,WebSocket.OPEN);
        const {rows:[stalled]}=await owner.query(`SELECT status,sent_at FROM charger_commands WHERE id=$1`,[stop.commandId]);
        assert.equal(stalled.status,'SENDING');
        assert(stalled.sent_at instanceof Date);
        f.socket.send(JSON.stringify([2,randomUUID(),'Heartbeat',{}]));
        assert.equal((await close)[0],1013);
      }finally{await lock.query('ROLLBACK');}
      await commandUntil(stop.commandId,row=>row.status==='UNKNOWN'&&row.sent_at!==null);
      const replacement=await connect(base,f.identity,f.version);
      let repeated=0;
      replacement.on('message',raw=>{
        const frame=JSON.parse(raw.toString()) as Frame;
        if(frame[0]===2&&(frame[2]===stopAction(f)||frame[2]===startAction(f)))repeated++;
      });
      assert.ok((await call(replacement,'Heartbeat',{})).currentTime);
      assert(BigInt((await lease(f)).epoch)>BigInt(oldLease.epoch));
      await exchange(replacement,final);
      await exchange(replacement,final);
      await invoice(start.sessionId);
      assert.equal(repeated,0);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_commands
        WHERE charging_session_id=$1 AND command_type='REMOTE_STOP'`,[start.sessionId])).rows[0]?.n,1);
      console.log(JSON.stringify({scenario:'single socket inbound limit',result:'PASS',
        protocol:f.version,acceptedBoundary:32,overflow:33,close:1013,commandId:stop.commandId,
        outcome:'UNKNOWN with send marker',replayedEvidence:2,invoices:1,repeatedCalls:repeated}));
    }
  }finally{await lock.end();}
}

async function verifyActiveCrash(base:string,port:number,fixtures:Fixture[]){
  const prepared=await Promise.all(fixtures.map(async(f,index)=>{
    const start=await fetchCommand(base,f,'start',{connectorId:f.connector,idempotencyKey:randomUUID()},startAction(f));
    const transactionId=await beginPhysical(f,start.frame);
    const stop=await fetchCommand(base,f,start.sessionId+'/stop',{idempotencyKey:randomUUID()},stopAction(f));
    return {f,start,stop,final:finalEvidence(f,transactionId,2),commitBeforeKill:index>=2};
  }));
  for(const item of prepared.filter(x=>x.commitBeforeKill)){
    // Freeze the simulator's read side before sending final evidence. The
    // database must commit before kill while the simulator observes no reply.
    item.f.socket.pause();
    item.f.socket.send(JSON.stringify(item.final));
    await until(async()=>{
      const {rows:[row]}=await owner.query('SELECT status,stopped_at FROM charging_sessions WHERE id=$1',[item.start.sessionId]);
      if(row?.status==='COMPLETED'&&row.stopped_at)return row;
    },'End evidence did not commit before process kill');
  }
  const exited=once(backend!,'exit');
  backend!.kill('SIGKILL');
  assert.equal((await exited)[1],'SIGKILL');
  for(const item of prepared)item.f.socket.terminate();
  await launchBackend(port);
  for(const item of prepared){
    await commandUntil(item.stop.commandId,row=>row.status==='UNKNOWN'&&row.sent_at!==null,80_000);
    const socket=await connect(base,item.f.identity,item.f.version);
    let duplicate=0;
    socket.on('message',raw=>{
      const frame=JSON.parse(raw.toString()) as Frame;
      if(frame[0]===2&&(frame[2]===startAction(item.f)||frame[2]===stopAction(item.f)))duplicate++;
    });
    assert.ok((await call(socket,'Heartbeat',{})).currentTime);
    await exchange(socket,item.final);
    await exchange(socket,item.final);
    await invoice(item.start.sessionId);
    assert.equal(duplicate,0);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_commands
      WHERE charging_session_id=$1 AND command_type IN ('REMOTE_START','REMOTE_STOP')`,[item.start.sessionId])).rows[0]?.n,2);
    console.log(JSON.stringify({scenario:'active worker process kill',result:'PASS',protocol:item.f.version,
      commandId:item.stop.commandId,stopSent:true,commitBeforeKill:item.commitBeforeKill,
      uncertainRetried:false,duplicateCalls:duplicate,invoices:1}));
  }
}

async function verifyStreamLifetime(instance:NestFastifyApplication,fixtures:Fixture[]){
  const base=await instance.getUrl();
  await Promise.all(fixtures.slice(0,2).map(async f=>{
    const start=await fetchCommand(base,f,'start',{connectorId:f.connector,idempotencyKey:randomUUID()},startAction(f));
    const transactionId=await beginPhysical(f,start.frame);
    const first=new AbortController(),replacement=new AbortController();
    try{
      const opened=performance.now(),states:string[]=[];
      await readLive(instance,f,start.sessionId,first.signal,(_energy,state)=>states.push(state));
      const lifetimeMs=performance.now()-opened;
      assert(lifetimeMs>=59_000&&lifetimeMs<65_000);
      assert(states.includes('CHARGING'));
      const snapshot=Promise.withResolvers<void>();
      const next=readLive(instance,f,start.sessionId,replacement.signal,(_energy,state)=>{
        assert.equal(state,'CHARGING');
        snapshot.resolve();
      }).catch(error=>{snapshot.reject(error);throw error;});
      void next.catch(()=>{});
      await Promise.race([snapshot.promise,wait(5_000).then(()=>{throw Error('Stream reconnect did not emit');})]);
      const logout=await instance.inject({method:'POST',url:'/api/v1/auth/logout',
        remoteAddress:f.ip,headers:headers(f.bearer)});
      assert.equal(logout.statusCode,200);
      const revoked=performance.now();
      await Promise.race([next,wait(5_000).then(()=>{throw Error('Revoked stream remained open');})]);
      const revocationCloseMs=performance.now()-revoked;
      assert.equal((await fetch(base+'/api/v1/charging/sessions/'+start.sessionId+'/live',
        {headers:headers(f.bearer)})).status,401);
      await exchange(f.socket,finalEvidence(f,transactionId,2));
      await invoice(start.sessionId);
      console.log(JSON.stringify({scenario:'SSE expiry, reconnect and logout',result:'PASS',
        protocol:f.version,lifetimeMs,reconnects:1,revocationCloseMs,
        unauthorizedReconnect:401,verifiedInvoice:1}));
    }finally{first.abort();replacement.abort();}
  }));
}

async function verifyCancellationBoundary(instance:NestFastifyApplication,fixtures:Fixture[]){
  const {OcppDeviceRepository}=await import('../dist/modules/ocpp/ocpp-device.repository.js');
  const {encryptToken}=await import('../dist/modules/ocpp/ocpp-command-outbox.service.js');
  const base=await instance.getUrl();
  const devices=instance.get(OcppDeviceRepository);
  const original=devices.commandTargetHardwareReady.bind(devices);
  for(const f of fixtures.slice(0,2)){
    const booking=randomUUID(),token=randomUUID(),reserve=randomUUID(),secret=randomBytes(10).toString('hex');
    await owner.query(`INSERT INTO charging_tokens(id,user_id,token_uid_hash,token_type,status,valid_from,valid_until)
      VALUES($1,$2,$3,'APP','ACTIVE',now()-interval '1 minute',now()+interval '1 hour')`,
    [token,f.user,createHash('sha256').update(secret).digest('hex')]);
    await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,charging_device_id,evse_id,
      connector_id,reservation_code,status,starts_at,ends_at,policy_snapshot,currency)
      SELECT $1,organization_id,$2,station_id,charging_device_id,evse_id,id,$3,
        'CONFIRMED',now()-interval '1 minute',now()+interval '30 minutes',$4,'INR'
      FROM connectors WHERE id=$5`,[booking,f.user,booking,{chargingTokenId:token},f.connector]);
    await owner.query(`INSERT INTO charger_commands(id,organization_id,charging_device_id,command_type,
      protocol_version,command_payload,status,idempotency_key,requested_at,sent_at,acknowledged_at)
      VALUES($1,$2,$3,'RESERVE',$4,$5,'ACKNOWLEDGED',$6,now(),now(),now())`,
    [reserve,org,f.device,f.version,{reservationId:booking,action:'ReserveNow',
      encryptedToken:encryptToken(secret,reserve+':'+booking)},'RESERVE:'+booking]);
    const reached=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
    devices.commandTargetHardwareReady=async(...args)=>{
      if(args[0]===f.device&&args[4]?.markDispatch){
        reached.resolve();
        await resume.promise;
      }
      return original(...args);
    };
    try {
      const starting=fetchCommand(base,f,'start',{connectorId:f.connector,idempotencyKey:randomUUID()},startAction(f));
      void starting.catch(()=>{});
      await Promise.race([reached.promise,starting.then(()=>{throw Error('Start crossed fence too early');}),
        wait(6_000).then(()=>{throw Error('Start did not reach the final send fence');})]);
      const cancel=await instance.inject({method:'POST',url:'/api/v1/reservations/'+booking+'/cancel',
        headers:headers(f.bearer),remoteAddress:f.ip});
      assert.equal(cancel.statusCode,409);
      assert.match(cancel.body,/RESERVATION_START_UNRESOLVED/);
      const {rows:[fenced]}=await owner.query(`SELECT r.status AS reservation,s.status AS session,
        c.status AS command,c.sent_at FROM reservations r JOIN charging_sessions s ON s.reservation_id=r.id
        JOIN charger_commands c ON c.charging_session_id=s.id AND c.command_type='REMOTE_START'
        WHERE r.id=$1`,[booking]);
      assert.deepEqual(fenced,{reservation:'CONFIRMED',session:'START_REQUESTED',command:'SENDING',sent_at:null});
      resume.resolve();
      const start=await starting;
      const transactionId=await beginPhysical(f,start.frame);
      await commandUntil(start.commandId,row=>row.status==='ACKNOWLEDGED'&&row.sent_at!==null);
      await exchange(f.socket,finalEvidence(f,transactionId,2));
      await invoice(start.sessionId);
      assert.equal((await owner.query('SELECT status FROM reservations WHERE id=$1',[booking])).rows[0]?.status,'COMPLETED');
      console.log(JSON.stringify({scenario:'authenticated cancellation at final Start fence',result:'PASS',
        protocol:f.version,cancelHttp:409,fenced,reservationFinal:'COMPLETED',verifiedInvoice:1}));
    }finally{resume.resolve();devices.commandTargetHardwareReady=original;}
  }
}
async function run(instance:NestFastifyApplication,f:Fixture,trial:Trial,watchSse:boolean):Promise<Result>{
  const old=f.version==='1.6J';
  const start=performance.now();
  trial.startOfferedAt=start;
  if(traceEnabled)trial.startHttpTrace=[];
  const {wire:sentStart,response:started}=await requestWireCommand(instance,f,'start',
    {connectorId:f.connector,idempotencyKey:randomUUID()},old?'RemoteStartTransaction':'RequestStartTransaction',
    (value,id)=>{trial.startHttp=value;trial.startCommandId=id;trial.startHttpMs=performance.now()-start;},
    at=>{trial.startDispatchMs=at-start;},trial.startHttpTrace);
  const startFrame=sentStart.frame;
  trial.startWireId=startFrame[1];
  f.socket.send(JSON.stringify([3,startFrame[1],{status:'Accepted'}]));
  const afterStartAck=performance.now();
  trial.startAckSentAt=afterStartAck;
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
  const stream=watchSse?{updates:[] as MeterObservation[],terminal:false,terminatedEarly:false,failed:false}:undefined;
  trial.stream=stream;
  const expected=new Map<number,MeterObservation>();
  const live=sse&&initial&&stream?readLive(instance,f,started.body.sessionId,sse.signal,(energy,state,at)=>{
    initial.resolve();
    if(state==='COMPLETED')stream.terminal=true;
    const update=expected.get(energy);
    if(update&&update.visible===undefined)update.visible=at;
  }).then(()=>{
    stream.terminatedEarly=!stream.terminal;
    if(stream.terminatedEarly)initial.reject(new Error('SSE ended before initial snapshot'));
  },error=>{
    if(!sse.signal.aborted)stream.failed=true;
    initial.reject(error);
  }):undefined;
  const reportMeter=(offset:number)=>old
    ?call(f.socket,'MeterValues',{connectorId:1,transactionId:Number(transactionId),
      meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:String(startRegisterWh+10+offset),unit:'Wh'}]}]})
    :call(f.socket,'TransactionEvent',{eventType:'Updated',timestamp:new Date().toISOString(),
      triggerReason:'MeterValuePeriodic',seqNo:1+offset,transactionInfo:{transactionId},evse:{id:1,connectorId:1},
      meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:startRegisterWh+10+offset}]}]});
  try {
    if(initial)await initial.promise;
    for(let index=0;index<=extraMeterUpdates;index++){
      if(index)await wait(meterIntervalMs);
      const update={sent:performance.now()} as MeterObservation;
      if(stream){stream.updates.push(update);expected.set(10+index,update);}
      await reportMeter(index);
      update.ack=performance.now();
    }
  const stop=performance.now();
  trial.stopOfferedAt=stop;
  if(traceEnabled)trial.stopHttpTrace=[];
  const {wire:sentStop,response:stopped}=await requestWireCommand(instance,f,started.body.sessionId+'/stop',
    {idempotencyKey:randomUUID()},old?'RemoteStopTransaction':'RequestStopTransaction',
    (value,id)=>{trial.stopHttp=value;trial.stopCommandId=id;trial.stopHttpMs=performance.now()-stop;},
    at=>{trial.stopDispatchMs=at-stop;},trial.stopHttpTrace);
  const target=sentStop.frame[3]!.transactionId;
  trial.stopWireId=sentStop.frame[1];
  assert.equal(String(target),transactionId);
  f.socket.send(JSON.stringify([3,sentStop.frame[1],{status:'Accepted'}]));
  const afterStopAck=performance.now();
  trial.stopAckSentAt=afterStopAck;
  if(old)await call(f.socket,'StopTransaction',{transactionId:Number(transactionId),
    meterStop:endRegisterWh,timestamp:new Date().toISOString()});
  else await call(f.socket,'TransactionEvent',{eventType:'Ended',timestamp:new Date().toISOString(),
    triggerReason:'RemoteStop',seqNo:2+extraMeterUpdates,transactionInfo:{transactionId},evse:{id:1,connectorId:1},
    meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:endRegisterWh,context:'Transaction.End'}]}]});
  const physicalEnd=performance.now();
  trial.physicalEnd=true;
  await status(f,'finishing');
  await status(f,'available');
  if(live)await live;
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
  }finally{sse?.abort();}
}
function distribution(values:number[]){
  if(!values.length)return null;
  const sorted=values.toSorted((a,b)=>a-b);
  const p=(n:number)=>Math.round(sorted[Math.ceil(n*sorted.length)-1]!);
  return {n:values.length,p50:p(.5),p95:p(.95),p99:p(.99),max:p(1)};
}
function commandTrace(id:string|undefined,wireId:string|undefined,offered:number|undefined,
  http:Span[]|undefined){
  if(!id||offered===undefined)return null;
  const wire=wireId?socketSent.get(wireId):undefined;
  const response=wireId?routerResponse.get(wireId):undefined;
  const spans=commandSpans.get(id)??[];
  const commitAfterResponse=response===undefined?undefined:
    spans.filter(s=>s.stage==='commit client round trip'&&s.from>=response).sort((a,b)=>a.to-b.to)[0]?.to;
  // Merge measured intervals before subtracting. SQL, guard, and transaction
  // spans can nest or overlap between HTTP admission and the worker.
  let unattributedToSocketMs:number|undefined;
  if(wire!==undefined){
    const intervals=[...http??[],...spans].filter(s=>!s.stage.startsWith('worker claim')&&
      !s.stage.startsWith('router entry')&&s.from<wire&&s.to>offered)
      .map(s=>({from:Math.max(offered,s.from),to:Math.min(wire,s.to)})).sort((a,b)=>a.from-b.from);
    let last=offered,covered=0;
    for(const interval of intervals){
      covered+=Math.max(0,interval.to-Math.max(last,interval.from));
      last=Math.max(last,interval.to);
    }
    unattributedToSocketMs=wire-offered-covered;
  }
  return {id,wireId,firstRankedSelectionObserved:firstSelected.get(id),socketSendInvoked:wire,
    routerResponseObserved:response,firstCommitAfterResponse:commitAfterResponse,
    unattributedToSocketMs,spans};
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
  // Require an empty migrated database, with only migration bookkeeping and
  // the PostGIS-owned lookup table exempt. RLS must not hide user/financial rows.
  await owner.query('SET row_security=off');
  const {rows:tables}=await owner.query<{name:string}>(`SELECT quote_ident(n.nspname)||'.'||quote_ident(c.relname) AS name
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p','m','f') AND c.relname<>'_prisma_migrations'
      AND NOT (c.relname='spatial_ref_sys' AND EXISTS (SELECT 1 FROM pg_depend d
        JOIN pg_extension e ON e.oid=d.refobjid WHERE d.classid='pg_class'::regclass
        AND d.refclassid='pg_extension'::regclass AND d.objid=c.oid AND d.deptype='e' AND e.extname='postgis'))
    ORDER BY name`);
  for(const {name} of tables){
    const {rows:[row]}=await owner.query(`SELECT EXISTS(SELECT 1 FROM ${name}) AS populated`);
    assert.equal(row?.populated,false,`Benchmark requires empty application relations: ${name}`);
  }
  await owner.query('RESET row_security');
  console.log(JSON.stringify({phase:'disposable database preflight',relationsEmpty:tables.length,
    exemptions:['_prisma_migrations','postgis.spatial_ref_sys'],seed:'generated by this harness'}));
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
  if(crashTest||activeCrash){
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
    fixtures.push(await bootFixture(base,{version,connector,bearer,identity,device,user,ip:'192.0.2.'+String(i+1)}));
  }
  if(!crashTest&&!activeCrash)for(const [i,f] of fixtures.entries()){
    if(f.socket.readyState===WebSocket.OPEN)continue;
    console.log(JSON.stringify({phase:'simulator reconnected before workload',protocol:f.version}));
    fixtures[i]=await bootFixture(base,f);
  }
  if(activeCrash)await verifyActiveCrash(base,port!,fixtures);
  else if(crashTest)await verifyWorkerCrash(base,port!,fixtures);
  else if(safetyScenario==='pressure')await verifyStopPressure(app!,fixtures);
  else if(safetyScenario==='ack'||ackLockTimeout)await verifyAckPersistenceDoesNotOccupyWireSlot(app!,fixtures);
  else if(safetyScenario==='inbound')await verifyInboundBoundary(app!,fixtures);
  else if(safetyScenario==='sse')await verifyStreamLifetime(app!,fixtures);
  else if(safetyScenario==='cancel')await verifyCancellationBoundary(app!,fixtures);
  else await exerciseLoad(app!,fixtures,databaseProbe);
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
  // PostgreSQL masks wait details for ordinary roles inspecting other roles.
  // Use a separate connection under the synthetic runtime role for sampling.
  const observer=new pg.Client({connectionString:appUrl.toString(),application_name:'ocpp-perf-observer'});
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
      sse:{opened:rows.filter(t=>t.stream).length,terminal:rows.filter(t=>t.stream?.terminal).length,
        terminatedEarly:rows.filter(t=>t.stream?.terminatedEarly).length,failures:rows.filter(t=>t.stream?.failed).length,
        missed:rows.flatMap(t=>t.stream?.updates??[]).filter(m=>m.visible===undefined).length,
        beforeAck:rows.flatMap(t=>t.stream?.updates??[]).filter(m=>m.visible!==undefined&&m.ack!==undefined&&m.visible<m.ack).length,
        meterSendToVisibleMs:distribution(rows.flatMap(t=>t.stream?.updates??[]).flatMap(m=>m.visible===undefined?[]:[m.visible-m.sent])),
        ackToVisibleMs:distribution(rows.flatMap(t=>t.stream?.updates??[]).flatMap(m=>m.visible===undefined||m.ack===undefined?[]:[m.visible-m.ack]))}}];
  }));
  console.log(JSON.stringify({count,cycles,batch,gap,sseClients,extraMeterUpdates,meterIntervalMs,physicalTrace,
    startOffered:trials.length,stopOffered:trials.filter(t=>t.stopOfferedAt!==undefined).length,
    measuredUtc:new Date().toISOString(),node:process.version,traceClock:'performance.now (process monotonic ms)',
    oneWayDatabaseDelayMs:delay,attempted:records.length,
    succeeded:passed.length,failed:records.length-passed.length,eventLoopP99Ms:Math.round(eventLoop.percentile(99)/1e6),
    poolCheckoutMs:distribution(checkoutTimesMs),peakQueuedCheckouts,peakPoolConnections,peakDatabaseLockWaiters,
    databaseProbe,dispatch,sessionStates,commandStates,socketCloseCodes,
    ...(traceEnabled?{queuedDriverCalls:Object.fromEntries(queuedDriverCalls)}:{}),
    databaseAdmission:app.get(PrismaService).databaseAdmissionSnapshot?.(),result,
    trials:trials.map((t,i)=>{
      const outcome=records[i]!;
      return {...t,complete:outcome.status==='fulfilled',
        ...(outcome.status==='fulfilled'?{lifecycle:outcome.value}:{}),
        ...(traceEnabled?{worker:{
          start:commandTrace(t.startCommandId,t.startWireId,t.startOfferedAt,t.startHttpTrace),
          stop:commandTrace(t.stopCommandId,t.stopWireId,t.stopOfferedAt,t.stopHttpTrace),
        }}:{})};
    })}));
  if(passed.length!==records.length){
    const failures=records.flatMap(r=>r.status==='rejected'&&r.reason instanceof Error?[r.reason.message]:[]);
    console.error(JSON.stringify({failures}));
    process.exitCode=1;
  }
}
