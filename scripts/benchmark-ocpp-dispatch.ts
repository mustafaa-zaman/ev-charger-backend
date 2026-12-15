import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { setTimeout as wait } from 'node:timers/promises';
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
for(const url of [ownerUrl,appUrl]){
  assert.equal(url.hostname,'127.0.0.1','Use a disposable loopback database');
  url.pathname='/'+database;
}
const count=Number(process.env.PERF_CHARGERS ?? 2);
const cycles=Number(process.env.PERF_CYCLES ?? 1);
const delay=Number(process.env.PERF_ONE_WAY_DB_DELAY_MS ?? 0);
assert(Number.isInteger(count)&&count>=2&&count<=200);
assert(Number.isInteger(cycles)&&cycles>=1&&cycles<=20);
assert(Number.isInteger(delay)&&delay>=0&&delay<=100);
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
const eventLoop=monitorEventLoopDelay({resolution:10});
const password=randomBytes(24).toString('base64url');
const passwordHash=await hashChargerPassword(password);
const org=randomUUID(),station=randomUUID();
const headers=(token:string)=>({authorization:'Bearer '+token});
const protocol=(version:string)=>version==='1.6J'?'ocpp1.6':'ocpp2.0.1';
type Frame=[number,string,string|Record<string,unknown>,Record<string,unknown>?];
type Fixture={version:string;socket:WebSocket;connector:string;bearer:string;ip:string};
type Result={version:string;startDispatchMs:number;stopDispatchMs:number;startApiMs:number;stopApiMs:number;
  startAckMarkerMs:number;stopAckMarkerMs:number;startQueueToMarkerMs:number;stopQueueToMarkerMs:number;
  physicalStartMs:number;physicalEndMs:number;
  invoiceMs:number;sessionId:string};
let app:NestFastifyApplication|undefined;

function waitFrame(socket:WebSocket,match:(frame:Frame)=>boolean,timeout=35_000){
  return new Promise<{frame:Frame;at:number}>((resolve,reject)=>{
    const cleanup=()=>{clearTimeout(timer);socket.off('message',onMessage);socket.off('close',onClose);};
    const timer=setTimeout(()=>{cleanup();reject(new Error('Timed out waiting for an OCPP frame'));},timeout);
    const onClose=()=>{cleanup();reject(new Error('Charger socket closed'));};
    const onMessage=(data:WebSocket.RawData)=>{
      const frame=JSON.parse(data.toString()) as Frame;
      if(!match(frame))return;
      cleanup();resolve({frame,at:performance.now()});
    };
    socket.on('message',onMessage);
    socket.once('close',onClose);
  });
}
async function call(socket:WebSocket,action:string,payload:Record<string,unknown>){
  const id=randomUUID();
  const pending=waitFrame(socket,frame=>frame[1]===id);
  socket.send(JSON.stringify([2,id,action,payload]));
  const result=(await pending).frame;
  assert.equal(result[0],3,action+' OCPP CALL was rejected');
  return result[2] as Record<string,unknown>;
}
async function http(instance:NestFastifyApplication,fixture:Fixture,path:string,payload:object){
  // Inject through the real Fastify guard/controller pipeline with a distinct
  // synthetic source address per concurrently simulated customer.
  const response=await instance.inject({method:'POST',url:'/api/v1/charging/sessions/'+path,
    remoteAddress:fixture.ip,headers:headers(fixture.bearer),payload});
  assert.equal(response.statusCode,201,'Customer command request failed');
  return {body:response.json().data as {commandId:string;sessionId:string},at:performance.now()};
}
function status(f:Fixture,state:'available'|'charging'|'finishing'){
  return call(f.socket,'StatusNotification',f.version==='1.6J'
    ?{connectorId:1,status:{available:'Available',charging:'Charging',finishing:'Finishing'}[state],
      errorCode:'NoError',timestamp:new Date().toISOString()}
    :{evseId:1,connectorId:1,connectorStatus:state==='available'?'Available':'Occupied',timestamp:new Date().toISOString()});
}
async function run(instance:NestFastifyApplication,f:Fixture):Promise<Result>{
  const old=f.version==='1.6J';
  const start=performance.now();
  const wsStart=waitFrame(f.socket,x=>x[0]===2&&x[2]===(old?'RemoteStartTransaction':'RequestStartTransaction'));
  const apiStart=http(instance,f,'start',{connectorId:f.connector,idempotencyKey:randomUUID()});
  const [sentStart,started]=await Promise.all([wsStart,apiStart]);
  const startFrame=sentStart.frame;
  f.socket.send(JSON.stringify([3,startFrame[1],{status:'Accepted'}]));
  const afterStartAck=performance.now();
  const wire=startFrame[3]!;
  let transactionId:string;
  if(old){
    const evidence=await call(f.socket,'StartTransaction',{connectorId:1,idTag:wire.idTag,
      meterStart:0,timestamp:new Date().toISOString()});
    transactionId=String(evidence.transactionId);
  }else{
    transactionId=randomUUID();
    await call(f.socket,'TransactionEvent',{eventType:'Started',timestamp:new Date().toISOString(),
      triggerReason:'RemoteStart',seqNo:0,transactionInfo:{transactionId,remoteStartId:wire.remoteStartId},
      evse:{id:1,connectorId:1},idToken:wire.idToken,
      meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:0,context:'Transaction.Begin'}]}]});
  }
  const physicalStart=performance.now();
  await status(f,'charging');
  if(old){
    await call(f.socket,'MeterValues',{connectorId:1,transactionId:Number(transactionId),
      meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:'10',unit:'Wh'}]}]});
  }else{
    await call(f.socket,'TransactionEvent',{eventType:'Updated',timestamp:new Date().toISOString(),
      triggerReason:'MeterValuePeriodic',seqNo:1,transactionInfo:{transactionId},evse:{id:1,connectorId:1},
      meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:10}]}]});
  }
  const stop=performance.now();
  const wsStop=waitFrame(f.socket,x=>x[0]===2&&x[2]===(old?'RemoteStopTransaction':'RequestStopTransaction'));
  const [sentStop,stopped]=await Promise.all([wsStop,http(instance,f,started.body.sessionId+'/stop',{idempotencyKey:randomUUID()})]);
  const target=sentStop.frame[3]!.transactionId;
  assert.equal(String(target),transactionId);
  f.socket.send(JSON.stringify([3,sentStop.frame[1],{status:'Accepted'}]));
  const afterStopAck=performance.now();
  if(old)await call(f.socket,'StopTransaction',{transactionId:Number(transactionId),meterStop:20,timestamp:new Date().toISOString()});
  else await call(f.socket,'TransactionEvent',{eventType:'Ended',timestamp:new Date().toISOString(),
    triggerReason:'RemoteStop',seqNo:2,transactionInfo:{transactionId},evse:{id:1,connectorId:1},
    meterValue:[{timestamp:new Date().toISOString(),sampledValue:[{value:20,context:'Transaction.End'}]}]});
  const physicalEnd=performance.now();
  await status(f,'finishing');
  await status(f,'available');
  const deadline=performance.now()+40_000;
  while(performance.now()<deadline){
    const {rows}=await owner.query<{status:string;invoices:number}>(`
      SELECT s.status,(SELECT count(*)::int FROM invoices i
        WHERE i.charging_session_id=s.id AND i.status='ISSUED') AS invoices
      FROM charging_sessions s WHERE s.id=$1`,[started.body.sessionId]);
    if(rows[0]?.status==='COMPLETED'&&rows[0].invoices===1){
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
try{
  await owner.connect();
  await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
  await owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ev_charger_app');
  await owner.query("INSERT INTO organizations(id,name,slug,country_code,default_currency,default_timezone,status) VALUES($1,'Benchmark',$2,'IN','INR','Asia/Kolkata','ACTIVE')",[org,org]);
  await owner.query("INSERT INTO organization_settings(id,organization_id,charging_rate_per_kwh,deferred_billing_enabled) VALUES($1,$2,16,true)",[randomUUID(),org]);
  await owner.query(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,country_code,latitude,longitude,timezone,status,opening_type,is_public)
    VALUES($1,$2,'Benchmark',$3,'Test Street','Delhi','IN',28.6,77.2,'Asia/Kolkata','ACTIVE','24_HOURS',true)`,[station,org,station]);
  const module=await Test.createTestingModule({imports:[AppModule]}).compile();
  app=module.createNestApplication<NestFastifyApplication>(new FastifyAdapter(),{logger:false});
  app.useLogger(['error']);
  app.setGlobalPrefix('api');
  app.enableVersioning({type:VersioningType.URI,defaultVersion:'1'});
  app.useGlobalPipes(new RejectNulPipe(),new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));
  app.useGlobalFilters(new BenchmarkExceptionFilter());
  app.get(OcppGatewayService).attach(app.getHttpServer());
  await app.listen(0,'127.0.0.1');
  const wsBase=(await app.getUrl()).replace(/^http/,'ws');
  const sessions=new SessionTokenService(app.get(PrismaService),Buffer.from(process.env.AUTH_SIGNING_KEY_BASE64,'base64'));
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
    const socket=new WebSocket(wsBase+'/ocpp/'+identity,protocol(version),
      {headers:{authorization:'Basic '+Buffer.from(identity+':'+password).toString('base64')}});
    sockets.add(socket);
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
    await call(socket,'BootNotification',version==='1.6J'?{chargePointVendor:'Benchmark',chargePointModel:'Fixture'}
      :{chargingStation:{vendorName:'Benchmark',model:'Fixture'},reason:'PowerUp'});
    const bearer=(await sessions.issue(user)).accessToken;
    const f={version,socket,connector,bearer,ip:'192.0.2.'+String(i+1)};
    await status(f,'available');
    fixtures.push(f);
  }
  const heartbeats=setInterval(()=>{
    for(const f of fixtures)if(f.socket.readyState===WebSocket.OPEN)f.socket.send(JSON.stringify([2,randomUUID(),'Heartbeat',{}]));
  },30_000);
  heartbeats.unref();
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
  try{
    for(let cycle=0;cycle<cycles;cycle++)records.push(...await Promise.allSettled(fixtures.map(f=>run(app!,f))));
  }finally{
    sampling=false;
    clearInterval(heartbeats);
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
  const {rows:[integrity]}=await owner.query(`SELECT count(*) FILTER(WHERE status='COMPLETED')::int AS completed,
    (SELECT count(*)::int FROM charger_commands WHERE organization_id=$1 AND status='UNKNOWN') AS unknown_commands
    FROM charging_sessions WHERE organization_id=$1`,[org]);
  console.log(JSON.stringify({count,cycles,oneWayDatabaseDelayMs:delay,attempted:records.length,
    succeeded:passed.length,failed:records.length-passed.length,eventLoopP99Ms:Math.round(eventLoop.percentile(99)/1e6),
    poolCheckoutMs:distribution(checkoutTimesMs),peakQueuedCheckouts,peakPoolConnections,peakDatabaseLockWaiters,
    integrity,result}));
  if(passed.length!==records.length){
    const failures=records.flatMap(r=>r.status==='rejected'&&r.reason instanceof Error?[r.reason.message]:[]);
    console.error(JSON.stringify({failures}));
    process.exitCode=1;
  }
} finally {
  for(const socket of sockets)socket.terminate();
  if(app)await app.close();
  await owner.end();
}
