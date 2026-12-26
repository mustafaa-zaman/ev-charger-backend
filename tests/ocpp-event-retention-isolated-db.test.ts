import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import type { Prisma } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { OcppEventRetentionService } from '../src/modules/ocpp/ocpp-event-retention.service.js';
import { connectorHardwareEvidenceSafe } from '../src/modules/ocpp/connector-start-eligibility.js';

class CountingRetentionService extends OcppEventRetentionService {
  detailedQueries=0;
  protected override deleteDetailed(tx:Prisma.TransactionClient,limit:number):Promise<number>{
    this.detailedQueries++;
    return super.deleteDetailed(tx,limit);
  }
}

const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL ?? '');
const appUrl = new URL(process.env.DATABASE_URL ?? '');
for (const url of [ownerUrl, appUrl]) {
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/ev_payment_test')
    throw new Error('Event retention test requires isolated ev_payment_test URLs');
}

test('bounded event cleanup retains physical and latest availability evidence under RLS', async () => {
  const owner = new pg.Client({ connectionString: ownerUrl.toString() });
  await owner.connect();
  const prisma = new PrismaService();
  const cleanup = new OcppEventRetentionService(prisma);
  const org = randomUUID(), station = randomUUID(), device = randomUUID();
  const evse = randomUUID(), connector = randomUUID(), user = randomUUID(), session = randomUUID();
  const tag = randomUUID().replaceAll('-', '').slice(0, 16);
  try {
    await owner.query(`INSERT INTO users(id,first_name,email,status)
      VALUES($1,'Retention',$2,'ACTIVE')`,[user,`retention-${tag}@example.test`]);
    await owner.query(`INSERT INTO organizations(id,name,slug,country_code,default_currency,
      default_timezone,status) VALUES($1,'Retention',$2,'IN','INR','Asia/Kolkata','ACTIVE')`,
    [org,`retention-${tag}`]);
    await owner.query(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,
      country_code,latitude,longitude,timezone,status,opening_type)
      VALUES($1,$2,'Retention',$3,'Road','Delhi','IN',28.6,77.2,'Asia/Kolkata','ACTIVE','24_HOURS')`,
    [station,org,`retention-station-${tag}`]);
    await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,
      protocol_version,charge_point_identity,connection_status,commissioned_at,last_connected_at)
      VALUES($1,$2,$3,'1.6J',$4,'CONNECTED',now()-interval '30 days',now()-interval '1 hour')`,
    [device,org,station,`retention-${tag}`]);
    await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,
      evse_uid,status) VALUES($1,$2,$3,$4,'1','AVAILABLE')`,[evse,org,station,device]);
    await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,
      evse_id,connector_number,connector_standard,power_type,current_status,last_status_at)
      VALUES($1,$2,$3,$4,$5,1,'CCS2','DC','AVAILABLE',now()-interval '5 minutes')`,
    [connector,org,station,device,evse]);
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,status,start_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP')`,
    [session,org,user,station,device,evse,connector]);
    const rows = [
      ['Heartbeat','PROCESSED',20],['StatusNotification','PROCESSED',20],
      ['ControllerStatus','PROCESSED',20],['ControllerStatus','PROCESSED',15],
      ['BootNotification','PROCESSED',20],['BootNotification','PROCESSED',15],
      ['Heartbeat','PENDING',20],['Heartbeat','PROCESSED',1],
      ['LateStartIncident','PROCESSED',20],['StartTransaction','PROCESSED',20],
      ['StopTransaction','PROCESSED',20],['MeterValues','PROCESSED',20],
      ['TransactionEvent','PROCESSED',20],['StatusNotification','PROCESSED',20],
    ] as const;
    const ids: string[] = [];
    for (const [action,status,days] of rows) {
      const id = randomUUID();
      ids.push(id);
      await owner.query(`INSERT INTO charger_events(id,organization_id,charging_device_id,
        protocol_version,action,message_id,direction,payload,received_at,processed_at,processing_status)
        VALUES($1,$2,$3,'1.6J',$4,$5,'IN',$6::jsonb,
          now()-$7::integer*interval '1 day',now()-$7::integer*interval '1 day',$8)`,
      [id,org,device,action,`retention-${id}`,JSON.stringify({status:'AVAILABLE',
        reportedAt:new Date(Date.now()-days*86_400_000).toISOString()}),days,status]);
    }
    await owner.query(`INSERT INTO meter_values(id,organization_id,charging_session_id,
      charging_device_id,station_id,evse_id,connector_id,measured_at,measurand,value,
      unit,source_protocol,raw_event_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,now(),'Energy.Active.Import.Register',1,
        'Wh','1.6J',$8)`,[randomUUID(),org,session,device,station,evse,connector,ids[13]]);
    const removed = await Promise.all([cleanup.cleanup(2),cleanup.cleanup(2)]);
    let total = removed[0]! + removed[1]!;
    while (true) {
      const count = await cleanup.cleanup(2);
      if (!count) break;
      total += count;
    }
    assert.equal(total,4);
    const remaining = (await owner.query(`SELECT id FROM charger_events
      WHERE charging_device_id=$1`,[device])).rows.map(row=>row.id as string);
    assert.deepEqual(remaining.sort(),ids.slice(3).filter((_,index)=>index!==1).sort());
    const eligible = await prisma.withPlatformTransaction(tx => connectorHardwareEvidenceSafe(tx,
      {id:connector,charging_device_id:device,evse_id:evse,current_status:'AVAILABLE',
        last_status_at:new Date(Date.now()-5*60_000),evse:{status:'AVAILABLE'}},
      '1.6J',new Date(Date.now()-60*60_000)));
    assert.equal(eligible,true);
  } finally {
    await prisma.onApplicationShutdown();
    await owner.end();
  }
});

test('detailed cleanup cools down hourly and drains a multi-batch backlog',async()=>{
  const owner=new pg.Client({connectionString:ownerUrl.toString()});
  await owner.connect();
  const prisma=new PrismaService();
  const cleanup=new CountingRetentionService(prisma);
  const org=randomUUID(),station=randomUUID(),device=randomUUID();
  const tag=randomUUID().replaceAll('-','').slice(0,16);
  try{
    await owner.query(`INSERT INTO organizations(id,name,slug,country_code,
      default_currency,default_timezone,status)
      VALUES($1,'Retention backlog',$2,'IN','INR','Asia/Kolkata','ACTIVE')`,
      [org,`retention-backlog-${tag}`]);
    await owner.query(`INSERT INTO stations(id,organization_id,name,slug,
      address_line_1,city,country_code,latitude,longitude,timezone,status,
      opening_type) VALUES($1,$2,'Retention backlog',$3,'Road','Delhi','IN',
        28.6,77.2,'Asia/Kolkata','ACTIVE','24_HOURS')`,
      [station,org,`retention-backlog-station-${tag}`]);
    await owner.query(`INSERT INTO charging_devices(id,organization_id,
      station_id,protocol_version,charge_point_identity,connection_status)
      VALUES($1,$2,$3,'1.6J',$4,'DISCONNECTED')`,
      [device,org,station,`retention-backlog-${tag}`]);
    const oldIds:string[]=[];
    for(let day=20;day>15;day--){
      const id=randomUUID();oldIds.push(id);
      await owner.query(`INSERT INTO charger_events(id,organization_id,
        charging_device_id,protocol_version,action,direction,payload,
        received_at,processing_status) VALUES($1,$2,$3,'1.6J',
          'ControllerStatus','IN','{}',now()-$4::integer*interval '1 day',
          'PROCESSED')`,[id,org,device,day]);
    }
    const latest=randomUUID();
    await owner.query(`INSERT INTO charger_events(id,organization_id,
      charging_device_id,protocol_version,action,direction,payload,
      received_at,processing_status) VALUES($1,$2,$3,'1.6J',
        'ControllerStatus','IN','{}',now()-interval '1 day','PROCESSED')`,
      [latest,org,device]);
    assert.equal(await cleanup.cleanup(2),2);
    assert.equal(await cleanup.cleanup(2),2);
    assert.equal(await cleanup.cleanup(2),1);
    assert.equal(cleanup.detailedQueries,3);
    assert.equal(await cleanup.cleanup(2),0);
    assert.equal(cleanup.detailedQueries,3);
    const heartbeat=randomUUID();
    await owner.query(`INSERT INTO charger_events(id,organization_id,
      charging_device_id,protocol_version,action,direction,payload,
      received_at,processing_status) VALUES($1,$2,$3,'1.6J',
        'Heartbeat','IN','{}',now()-interval '20 days','PROCESSED')`,
      [heartbeat,org,device]);
    assert.equal(await cleanup.cleanup(2),1);
    assert.equal(cleanup.detailedQueries,3);
    const remaining=(await owner.query(`SELECT id FROM charger_events
      WHERE charging_device_id=$1`,[device])).rows.map(row=>row.id as string);
    assert.deepEqual(remaining,[latest]);
    assert.equal((await owner.query(`SELECT count(*)::integer AS n FROM charger_events
      WHERE id=ANY($1::uuid[])`,[oldIds])).rows[0].n,0);
  }finally{
    await prisma.onApplicationShutdown();
    await owner.end();
  }
});
