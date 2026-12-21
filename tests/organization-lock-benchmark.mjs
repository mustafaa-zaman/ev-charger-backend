import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {PrismaService} from '../dist/database/prisma.service.js';

const url=process.env.MIGRATION_DATABASE_URL;
if(!url || new URL(url).hostname!=='127.0.0.1' ||
  new URL(url).pathname!=='/ev_organization_test')
  throw new Error('Disposable ev_organization_test URL required');
const writer=new pg.Client({connectionString:url});
const reader=new pg.Client({connectionString:url});
const monitor=new pg.Client({connectionString:url});
await Promise.all([writer.connect(),reader.connect(),monitor.connect()]);
const prisma=new PrismaService();
try {
  const org=randomUUID(),actor=randomUUID(),role=randomUUID(),member=randomUUID();
  const tag=org.slice(0,8);
  await writer.query(`INSERT INTO users(id,first_name,email,status,email_verified_at)
    VALUES($1,'Bench','cpo-bench-'||$2||'@example.test','ACTIVE',now())`,[actor,tag]);
  await writer.query(`INSERT INTO organizations(id,name,slug,country_code,
    default_currency,default_timezone,status)
    VALUES($1,'Benchmark','cpo-bench-'||$2,'PK','PKR','Asia/Karachi','ACTIVE')`,[org,tag]);
  await writer.query(`INSERT INTO roles(id,organization_id,key,name,scope,is_system)
    VALUES($1,$2,'OWNER','Owner','ORGANIZATION',true)`, [role,org]);
  await writer.query(`INSERT INTO role_permissions(role_id,permission_id)
    SELECT $1,id FROM permissions WHERE key='org.billing.manage'`,[role]);
  await writer.query(`INSERT INTO organization_members(id,organization_id,user_id,
    role_id,status,access_scope) VALUES($1,$2,$3,$4,'ACTIVE','ALL_STATIONS')`,
    [member,org,actor,role]);
  const probes={
    QR:['SELECT id FROM organizations WHERE id=$1 FOR SHARE',[org]],
    Start:['SELECT id FROM organizations WHERE id=$1',[org]],
    Stop:['SELECT count(*) FROM charging_sessions WHERE organization_id=$1',[org]],
    Reservation:['SELECT count(*) FROM reservations WHERE organization_id=$1',[org]],
    Invoice:['SELECT count(*) FROM invoices WHERE organization_id=$1',[org]],
  };
  const before=(await monitor.query(`SELECT deadlocks FROM pg_stat_database
    WHERE datname=current_database()`)).rows[0].deadlocks;
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const results=[];
  for(const [name,[sql,args]] of Object.entries(probes)){
    for(const mode of ['before','after']){
      const latencies=[];let waits=0,failures=0;
      for(let i=0;i<12;i++){
        let scopedWrite;
        if(mode==='before'){
          await writer.query('BEGIN');
          await writer.query('SELECT id FROM organizations WHERE id=$1 FOR UPDATE',[org]);
        }else{
          let entered;
          const ready=new Promise(resolve=>{entered=resolve;});
          scopedWrite=prisma.withOrganizationTransaction(actor,org,'org.billing.manage',
            async tx=>{entered();await tx.$queryRaw`SELECT pg_sleep(0.04)::text`;},
            {write:true});
          await ready;
        }
        const start=performance.now();
        const query=reader.query(sql,args).then(()=>performance.now()-start)
          .catch(error=>{failures++;return error;});
        await sleep(8);
        const blocked=(await monitor.query('SELECT pg_blocking_pids($1) AS pids',
          [reader.processID])).rows[0].pids;
        if(blocked.length)waits++;
        await sleep(32);
        if(mode==='before')await writer.query('COMMIT');
        else await scopedWrite;
        const elapsed=await query;
        if(typeof elapsed==='number')latencies.push(elapsed);
      }
      latencies.sort((a,b)=>a-b);
      results.push({operation:name,mode,medianMs:+latencies[5].toFixed(1),
        p95Ms:+latencies[11].toFixed(1),lockWaits:waits,failures});
    }
  }
  const after=(await monitor.query(`SELECT deadlocks FROM pg_stat_database
    WHERE datname=current_database()`)).rows[0].deadlocks;
  console.log(JSON.stringify({results,deadlocksBefore:before,
    deadlocksAfter:after},null,2));
} finally {await prisma.onApplicationShutdown();
  await Promise.all([writer.end(),reader.end(),monitor.end()]);}
