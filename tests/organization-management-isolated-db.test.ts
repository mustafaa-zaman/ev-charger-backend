import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { Test } from '@nestjs/testing';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { SessionTokenService } from '../src/modules/auth/session-tokens.js';
import { HttpExceptionFilter } from '../src/common/http-exception.filter.js';
import { RejectNulPipe } from '../src/common/reject-nul.pipe.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { AdminConfigurationService } from '../src/modules/admin/admin-configuration.service.js';
import { organizationBillingSettings } from '../src/modules/charging/billing-settings.js';
import { effectiveReservationPolicy } from '../src/modules/reservations/reservations.service.js';

const ownerUrl=process.env.MIGRATION_DATABASE_URL,appUrl=process.env.DATABASE_URL;
for(const value of [ownerUrl,appUrl]){
  if(!value || new URL(value).hostname!=='127.0.0.1' ||
    new URL(value).pathname!=='/ev_organization_test')
    throw new Error('Management tests require disposable ev_organization_test only');
}
const id=()=>randomUUID();

test('CPO management uses non-owner RLS, scoped roles, audit and existing workflows',async()=>{
  const owner=new pg.Client({connectionString:ownerUrl});
  await owner.connect();
  const prisma=new PrismaService(),admin=new AdminConfigurationService(prisma);
  const org=id(),foreignOrg=id(),ownerId=id(),secondOwner=id(),manager=id(),operator=id();
  const customer=id(),unverified=id(),adminId=id(),platformRole=id(),foreignStation=id();
  const tag=id().slice(0,8);
  try{
    await owner.query(`INSERT INTO users(id,first_name,email,status,email_verified_at) VALUES
      ($1,'Admin','phase2-admin-'||$8||'@example.test','ACTIVE',now()),
      ($2,'Owner','phase2-owner-'||$8||'@example.test','ACTIVE',now()),
      ($3,'Second','phase2-second-'||$8||'@example.test','ACTIVE',now()),
      ($4,'Manager','phase2-manager-'||$8||'@example.test','ACTIVE',now()),
      ($5,'Operator','phase2-operator-'||$8||'@example.test','ACTIVE',now()),
      ($6,'Customer','phase2-customer-'||$8||'@example.test','ACTIVE',now()),
      ($7,'Unverified','phase2-unverified-'||$8||'@example.test','ACTIVE',null)`,
      [adminId,ownerId,secondOwner,manager,operator,customer,unverified,tag]);
    const platform=(await owner.query(`SELECT id FROM roles WHERE key='SUPER_ADMIN'
      AND scope='PLATFORM' LIMIT 1`)).rows[0]?.id as string|undefined;
    if(!platform)await owner.query(`INSERT INTO roles(id,key,name,scope,is_system)
      VALUES($1,'SUPER_ADMIN','Super Admin','PLATFORM',true)`, [platformRole]);
    await owner.query(`INSERT INTO user_platform_roles(user_id,role_id) VALUES($1,$2)`,
      [adminId,platform??platformRole]);
    await owner.query(`INSERT INTO organizations(id,name,slug,country_code,
      default_currency,default_timezone,status) VALUES
      ($1,'Phase 2','phase2-org-'||$3,'PK','PKR','Asia/Karachi','ACTIVE'),
      ($2,'Foreign','phase2-foreign-'||$3,'PK','PKR','Asia/Karachi','ACTIVE')`,[org,foreignOrg,tag]);
    await owner.query(`INSERT INTO platform_settings(id,country_code,currency,
      charging_rate_per_kwh,tax_rate) VALUES($1,'PK','PKR',25,0.15)
      ON CONFLICT (country_code,currency) DO NOTHING`,[id()]);
    await admin.assignFirstOwner(adminId,org,ownerId);
    await admin.assignFirstOwner(adminId,foreignOrg,customer);
    await owner.query(`INSERT INTO stations(id,organization_id,name,slug,
      address_line_1,city,country_code,latitude,longitude,timezone,status,opening_type)
      VALUES($1,$2,'Foreign station','phase2-foreign-station-'||$3,'Road','Lahore','PK',
        31.5,74.3,'Asia/Karachi','ACTIVE','24_HOURS')`,[foreignStation,foreignOrg,tag]);
    const {AppModule}=await import('../dist/app.module.js');
    const module=await Test.createTestingModule({imports:[AppModule]}).compile();
    const app=module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    app.enableVersioning({type:VersioningType.URI,defaultVersion:'1'});
    app.useGlobalPipes(new RejectNulPipe(),new ValidationPipe({whitelist:true,
      forbidNonWhitelisted:true,transform:true}));
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    try{
      const sessions=new SessionTokenService(prisma,
        Buffer.from(process.env.AUTH_SIGNING_KEY_BASE64!,'base64'));
      const tokens={owner:(await sessions.issue(ownerId)).accessToken,
        second:(await sessions.issue(secondOwner)).accessToken,
        manager:(await sessions.issue(manager)).accessToken,
        operator:(await sessions.issue(operator)).accessToken};
      const call=(method:'GET'|'POST'|'PATCH'|'PUT'|'DELETE',path:string,
        token:string,body?:object)=>app.inject({method,
          url:`/api/v1/organizations/${org}${path}`,
          headers:{authorization:`Bearer ${token}`},payload:body});
      const stationBody={name:'CPO station',slug:`phase2-station-${tag}`,addressLine1:'Road',
        city:'Lahore',latitude:31.5,longitude:74.3,timezone:'Asia/Karachi',
        isPublic:true,openingType:'24_HOURS'};
      await owner.query('BEGIN');
      await owner.query("SELECT pg_advisory_xact_lock(hashtextextended('cpo:'||$1,0))",[org]);
      let upperEntered=false;
      const upperWork=prisma.withOrganizationTransaction(ownerId,org.toUpperCase(),
        'org.staff.manage',async()=>{upperEntered=true;},{write:true});
      await new Promise(resolve=>setTimeout(resolve,100));
      const enteredWhileLocked=upperEntered;
      await owner.query('COMMIT');
      await upperWork;
      assert.equal(enteredWhileLocked,false,
        'Uppercase and lowercase organization UUIDs must share one write mutex');
      assert.equal((await call('PATCH','',tokens.manager,{name:'Bad'})).statusCode,403);
      await owner.query('BEGIN');
      await owner.query('SELECT id FROM organizations WHERE id=$1 FOR SHARE',[org]);
      const release= (async()=>{await new Promise(resolve=>setTimeout(resolve,750));
        await owner.query('COMMIT');})();
      const deniedAt=performance.now();
      const denied=await call('PATCH','',tokens.manager,{name:'Bad'});
      const deniedMs=performance.now()-deniedAt;
      await release;
      assert.equal(denied.statusCode,403);
      assert.ok(deniedMs<600,
        'Unauthorized write must not wait for an exclusive organization row lock');
      assert.equal((await call('PATCH','',tokens.owner,{status:'ACTIVE'})).statusCode,400);
      for(const field of ['name','supportEmail','supportPhoneE164','logoUrl','brandColor'])
        assert.equal((await call('PATCH','',tokens.owner,{[field]:null})).statusCode,400);
      assert.equal((await call('PATCH','',tokens.owner,{name:'Updated CPO',
        supportEmail:'support@example.test',brandColor:'#0055aa'})).statusCode,200);
      assert.equal((await call('GET','',tokens.owner)).json().data.brandColor,'#0055aa');
      assert.equal((await call('POST','/members',tokens.owner,{userId:unverified,
        role:'MANAGER'})).statusCode,409);
      const createdManager=await call('POST','/members',tokens.owner,{userId:manager,
        role:'MANAGER'});
      assert.equal(createdManager.statusCode,201,createdManager.body);
      await owner.query('BEGIN');
      await owner.query("SELECT pg_advisory_xact_lock(hashtextextended('cpo:'||$1,0))",[org]);
      const releaseMutex=(async()=>{await new Promise(resolve=>setTimeout(resolve,750));
        await owner.query('COMMIT');})();
      const deniedRoleAt=performance.now();
      const deniedRole=await call('PATCH','',tokens.manager,{name:'Bad'});
      const deniedRoleMs=performance.now()-deniedRoleAt;
      await releaseMutex;
      assert.equal(deniedRole.statusCode,403);
      assert.ok(deniedRoleMs<600,'Unauthorized role must not wait on CPO write mutex');
      assert.equal((await call('POST','/members',tokens.owner,{userId:manager,
        role:'MANAGER'})).statusCode,409);
      assert.equal((await call('POST','/members',tokens.manager,{userId:operator,
        role:'OPERATOR'})).statusCode,403);
      assert.equal((await call('POST','/members',tokens.owner,{userId:operator,
        role:'SUPER_ADMIN'})).statusCode,400);
      assert.equal((await call('POST','/stations',tokens.operator,stationBody)).statusCode,403);
      assert.equal((await call('POST','/tariffs',tokens.operator,
        {name:'Forbidden',pricePerKwh:'1'})).statusCode,403);
      await owner.query('BEGIN');
      await owner.query('SELECT id FROM organizations WHERE id=$1 FOR SHARE',[org]);
      const releaseShared=(async()=>{await new Promise(resolve=>setTimeout(resolve,750));
        await owner.query('COMMIT');})();
      const createAt=performance.now();
      const created=await call('POST','/stations',tokens.manager,stationBody);
      const createMs=performance.now()-createAt;
      await releaseShared;
      assert.ok(createMs<600,'CPO station creation must coexist with charger organization FOR SHARE');
      assert.equal(created.statusCode,201,created.body);
      const stationId=created.json().data.id as string;
      assert.equal(created.json().data.status,'DRAFT');
      const readPaths=['/charging/sessions','/reservations','/invoices'];
      const readTimings=()=>Promise.all(readPaths.map(async path=>{
        const start=performance.now();
        const response=await call('GET',path,tokens.owner);
        return {path,status:response.statusCode,ms:performance.now()-start};
      }));
      await readTimings();
      const idleReads=await readTimings();
      for(const result of idleReads)assert.equal(result.status,200,result.path);
      let writeEntered!:()=>void;
      const writeReady=new Promise<void>(resolve=>{writeEntered=resolve;});
      const concurrentWrite=prisma.withOrganizationTransaction(ownerId,org,
        'org.stations.manage',async tx=>{
          writeEntered();
          await tx.$queryRaw`SELECT pg_sleep(0.75)::text`;
        },{write:true});
      await writeReady;
      const actualReads=await readTimings();
      await concurrentWrite;
      for(const result of actualReads){
        assert.equal(result.status,200,`${result.path} while CPO write is active`);
        assert.ok(result.ms<600,`${result.path} waited for CPO write mutex`);
      }
      console.log('Charging/reservation/invoice HTTP reads: idle versus CPO write',
        actualReads.map((r,i)=>`${r.path}=${idleReads[i]!.ms.toFixed(1)}/${r.ms.toFixed(1)}ms`).join(' '));
      assert.equal((await call('POST','/stations',tokens.manager,stationBody)).statusCode,409);
      assert.equal((await call('POST','/stations',tokens.manager,
        {...stationBody,slug:'wrong',organizationId:foreignOrg})).statusCode,400);
      assert.equal((await call('PATCH',`/stations/${foreignStation}`,tokens.manager,
        {name:'Wrong'})).statusCode,404);
      assert.equal((await call('PATCH',`/stations/${stationId}`,tokens.manager,
        {name:'Renamed'})).statusCode,200);
      assert.equal((await call('POST',`/stations/${stationId}/hours`,tokens.manager,
        {dayOfWeek:1,opensAt:'09:00',closesAt:'18:00',isClosed:false})).statusCode,201);
      assert.equal((await call('POST',`/stations/${stationId}/hours`,tokens.manager,
        {dayOfWeek:1,opensAt:'10:00',closesAt:'18:00',isClosed:false})).statusCode,201);
      const hour=(opensAt:string)=>({dayOfWeek:2,opensAt,closesAt:'18:00',isClosed:false});
      const concurrentHours=await Promise.all([
        call('POST',`/stations/${stationId}/hours`,tokens.manager,hour('09:00')),
        call('POST',`/stations/${stationId}/hours`,tokens.manager,hour('10:00')),
      ]);
      assert.deepEqual(concurrentHours.map(r=>r.statusCode),[201,201]);
      assert.equal((await owner.query(`SELECT count(*)::int n FROM station_operating_hours
        WHERE station_id=$1 AND day_of_week=2`,[stationId])).rows[0].n,1);
      await owner.query('BEGIN');
      await owner.query('SELECT id FROM stations WHERE id=$1 FOR SHARE',[stationId]);
      const releaseStation=(async()=>{await new Promise(resolve=>setTimeout(resolve,750));
        await owner.query('COMMIT');})();
      const hourAt=performance.now();
      const thirdHour=await call('POST',`/stations/${stationId}/hours`,tokens.manager,
        {dayOfWeek:3,opensAt:'09:00',closesAt:'18:00',isClosed:false});
      const hourMs=performance.now()-hourAt;
      await releaseStation;
      assert.equal(thirdHour.statusCode,201,thirdHour.body);
      assert.ok(hourMs<600,'Hours write must coexist with OCPP station FOR SHARE');
      const closureBody={startsAt:'2027-01-01T00:00:00Z',endsAt:'2027-01-02T00:00:00Z'};
      const firstClosure=await call('POST',`/stations/${stationId}/closures`,tokens.manager,
        closureBody);
      assert.equal(firstClosure.statusCode,201,firstClosure.body);
      const duplicateClosure=await call('POST',`/stations/${stationId}/closures`,tokens.manager,
        closureBody);
      assert.equal(duplicateClosure.statusCode,201,duplicateClosure.body);
      assert.equal(duplicateClosure.json().data.id,firstClosure.json().data.id);
      assert.equal((await call('PATCH','/billing-settings',tokens.manager,
        {chargingRatePerKwh:'20'})).statusCode,403);
      const billingBefore=await prisma.withRlsContext({userId:ownerId,organizationId:org},
        tx=>organizationBillingSettings(tx,org));
      assert.equal((await call('PATCH','/billing-settings',tokens.owner,
        {deferredBillingEnabled:false})).statusCode,400);
      assert.equal((await call('PATCH','/billing-settings',tokens.owner,
        {chargingRatePerKwh:'26.123456'})).statusCode,200);
      assert.equal((await call('PATCH','/billing-settings',tokens.owner,
        {reservationRequired:true,reservationEnabled:false})).statusCode,400);
      const billing=await prisma.withRlsContext({userId:ownerId,organizationId:org},
        tx=>organizationBillingSettings(tx,org));
      assert.equal(billing.chargingRatePerKwh?.toFixed(6),'26.123456');
      assert.equal(billing.chargingRateSource,'ORGANIZATION');
      assert.equal(billing.deferredBillingEnabled,billingBefore.deferredBillingEnabled);
      assert.equal(billing.billingSource,billingBefore.billingSource);
      const tariff=await call('POST','/tariffs',tokens.manager,
        {name:'Energy',pricePerKwh:'28.123456'});
      assert.equal(tariff.statusCode,201,tariff.body);
      const tariffId=tariff.json().data.id as string;
      assert.equal((await call('POST','/tariff-assignments',tokens.manager,
        {stationId:foreignStation,tariffId})).statusCode,409);
      const assignment=await call('POST','/tariff-assignments',tokens.manager,
        {stationId,tariffId});
      assert.equal(assignment.statusCode,201,assignment.body);
      const assignmentId=assignment.json().data.id as string;
      const successor=await call('PATCH',`/tariffs/${tariffId}`,tokens.manager,
        {pricePerKwh:'29.123456'});
      assert.equal(successor.statusCode,200,successor.body);
      assert.notEqual(successor.json().data.id,tariffId);
      assert.equal((await call('PATCH',`/tariffs/${tariffId}/status`,tokens.manager,
        {status:'INACTIVE'})).statusCode,200);
      assert.equal((await call('PATCH',`/tariff-assignments/${assignmentId}`,tokens.manager,
        {priority:5})).statusCode,200);
      const policy={enabled:true,feeMode:'FREE',reservationFee:'0',currency:'PKR',
        slotMinutes:30,maxDurationMinutes:60,maxAdvanceDays:30,
        cancellationCutoffMinutes:10,gracePeriodMinutes:5,noShowBehavior:'EXPIRE',
        lateCancellationFee:'0',noShowFee:'0'};
      assert.equal((await call('PATCH','/reservation-policy',tokens.manager,
        {...policy,enabled:false,reservationRequired:true})).statusCode,200);
      assert.equal((await call('PATCH','/reservation-policy',tokens.manager,policy)).statusCode,200);
      assert.equal((await call('GET','/reservation-policy',tokens.manager)).statusCode,200);
      assert.equal((await call('GET','/reservation-policy',tokens.operator)).statusCode,403);
      const inherited=await prisma.withRlsContext({userId:manager,organizationId:org},
        tx=>effectiveReservationPolicy(tx,org,stationId));
      assert.equal(inherited?.enabled,true);
      assert.equal(inherited?.slot_minutes,30);
      assert.equal(inherited?.currency,'PKR');
      assert.equal((await call('PATCH',`/stations/${stationId}/reservation-policy`,
        tokens.manager,policy)).statusCode,200);
      assert.equal((await call('PATCH',`/stations/${stationId}/reservation-policy`,
        tokens.manager,{...policy,enabled:false,reservationRequired:true})).statusCode,200);
      assert.equal((await call('PATCH',`/stations/${stationId}/reservation-policy`,
        tokens.manager,{...policy,enabled:false})).statusCode,200);
      assert.equal((await call('PATCH','/billing-settings',tokens.owner,
        {reservationEnabled:true})).statusCode,200);
      assert.equal((await call('PATCH','/billing-settings',tokens.owner,
        {reservationRequired:true})).statusCode,200);
      const stationOverride=await prisma.withRlsContext({userId:manager,organizationId:org},
        tx=>effectiveReservationPolicy(tx,org,stationId));
      assert.equal(stationOverride?.enabled,false);
      assert.equal((await call('PATCH',`/stations/${stationId}/reservation-policy`,
        tokens.manager,{...policy,reservationRequired:true})).statusCode,200);
      assert.equal((await call('PATCH','/billing-settings',tokens.owner,
        {reservationEnabled:false})).statusCode,400);
      assert.equal((await call('PATCH','/billing-settings',tokens.owner,
        {reservationRequired:false})).statusCode,200);
      assert.equal((await call('PATCH','/billing-settings',tokens.owner,
        {reservationEnabled:false})).statusCode,400);
      assert.equal((await call('PATCH',`/stations/${stationId}/reservation-policy`,
        tokens.manager,{...policy,enabled:false})).statusCode,200);
      assert.equal((await call('PATCH','/billing-settings',tokens.owner,
        {reservationEnabled:false})).statusCode,200);
      assert.equal((await call('GET',`/stations/${stationId}/reservation-policy`,
        tokens.manager)).statusCode,200);
      assert.equal((await call('GET',`/stations/${stationId}/reservation-policy`,
        tokens.operator)).statusCode,403);
      const stationPolicy=await prisma.withRlsContext({userId:manager,organizationId:org},
        tx=>effectiveReservationPolicy(tx,org,stationId));
      assert.equal(stationPolicy?.reservation_fee.toFixed(6),'0.000000');
      const operatorMember=await call('POST','/members',tokens.owner,{userId:operator,
        role:'OPERATOR',stationIds:[stationId]});
      assert.equal(operatorMember.statusCode,201,operatorMember.body);
      const operatorMemberId=operatorMember.json().data.id as string;
      assert.equal((await call('PUT',`/members/${operatorMemberId}/stations`,tokens.owner,
        {stationIds:[foreignStation]})).statusCode,400);
      assert.equal((await call('PUT',`/members/${operatorMemberId}/stations`,tokens.owner,
        {stationIds:[stationId]})).statusCode,200);
      assert.equal((await call('PATCH','/billing-settings',tokens.operator,
        {chargingRatePerKwh:'1'})).statusCode,403);
      assert.equal((await call('GET','/invoices',tokens.manager)).statusCode,403);
      const ticketId=id(),platformTicket=id();
      await owner.query(`INSERT INTO support_tickets(id,user_id,organization_id,
        station_id,ticket_number,subject,category,priority,status)
        VALUES($1,$2,$3,$4,'PHASE2-ORG-'||$6,'Help','GENERAL','NORMAL','OPEN'),
        ($5,$2,null,null,'PHASE2-PLATFORM-'||$6,'Platform','GENERAL','NORMAL','OPEN')`,
        [ticketId,customer,org,stationId,platformTicket,tag]);
      await owner.query(`INSERT INTO support_messages(id,ticket_id,sender_user_id,message,
        is_internal) VALUES($1,$2,$3,'Internal',true)`, [id(),ticketId,adminId]);
      const tickets=await call('GET','/support/tickets',tokens.manager);
      assert.equal(tickets.statusCode,200,tickets.body);
      assert.equal(tickets.json().meta.total,1);
      assert.equal((await call('GET','/support/tickets',tokens.operator)).statusCode,403);
      assert.equal((await call('GET',`/support/tickets/${platformTicket}`,tokens.manager)).statusCode,404);
      assert.equal((await call('GET',`/support/tickets/${ticketId}`,tokens.manager)).json()
        .data.messages.length,0);
      assert.equal((await call('POST',`/support/tickets/${ticketId}/messages`,tokens.manager,
        {message:'We can help'})).statusCode,201);
      assert.equal((await call('PATCH',`/support/tickets/${ticketId}`,tokens.manager,
        {status:'RESOLVED'})).statusCode,200);
      const routeCases: Array<['GET'|'POST'|'PATCH'|'PUT'|'DELETE',string,object?]>=[
        ['PATCH','',{name:'Denied'}],
        ['POST','/members',{userId:unverified,role:'MANAGER'}],
        ['PATCH',`/members/${operatorMemberId}`,{status:'SUSPENDED'}],
        ['PUT',`/members/${operatorMemberId}/stations`,{stationIds:[stationId]}],
        ['POST','/stations',stationBody],['PATCH',`/stations/${stationId}`,{name:'Denied'}],
        ['POST',`/stations/${stationId}/hours`,{dayOfWeek:1,opensAt:'09:00',
          closesAt:'18:00',isClosed:false}],
        ['POST',`/stations/${stationId}/closures`,closureBody],
        ['GET','/reservation-policy'],['PATCH','/reservation-policy',policy],
        ['GET',`/stations/${stationId}/reservation-policy`],
        ['PATCH',`/stations/${stationId}/reservation-policy`,policy],
        ['POST','/tariffs',{name:'Denied',pricePerKwh:'1'}],
        ['PATCH',`/tariffs/${tariffId}`,{name:'Denied'}],
        ['PATCH',`/tariffs/${tariffId}/status`,{status:'ACTIVE'}],
        ['POST','/tariff-assignments',{stationId,tariffId}],
        ['PATCH',`/tariff-assignments/${assignmentId}`,{priority:6}],
        ['DELETE',`/tariff-assignments/${assignmentId}`],
        ['PATCH','/billing-settings',{chargingRatePerKwh:'1'}],
        ['GET','/support/tickets'],['GET',`/support/tickets/${ticketId}`],
        ['PATCH',`/support/tickets/${ticketId}`,{status:'OPEN'}],
        ['POST',`/support/tickets/${ticketId}/messages`,{message:'Denied'}],
      ];
      assert.equal(routeCases.length,23);
      const beforeDenied=(await owner.query(`SELECT
        (SELECT count(*)::int FROM audit_logs WHERE organization_id=$1) AS audits,
        (SELECT count(*)::int FROM support_messages WHERE ticket_id=$2) AS messages,
        (SELECT count(*)::int FROM organization_members WHERE organization_id=$1) AS members,
        (SELECT count(*)::int FROM stations WHERE organization_id=$1) AS stations,
        (SELECT count(*)::int FROM station_operating_hours WHERE station_id=$3) AS hours,
        (SELECT count(*)::int FROM station_closures WHERE station_id=$3) AS closures,
        (SELECT count(*)::int FROM tariffs WHERE organization_id=$1) AS tariffs,
        (SELECT count(*)::int FROM tariff_assignments WHERE organization_id=$1) AS assignments,
        (SELECT name FROM organizations WHERE id=$1) AS name,
        (SELECT name FROM stations WHERE id=$3) AS station_name`,
        [org,ticketId,stationId])).rows[0];
      for(const [method,path,body] of routeCases){
        assert.equal((await call(method,path,tokens.operator,body)).statusCode,403,
          `OPERATOR ${method} ${path}`);
        const foreign=await app.inject({method,url:`/api/v1/organizations/${foreignOrg}${path}`,
          headers:{authorization:`Bearer ${tokens.owner}`},payload:body});
        assert.equal(foreign.statusCode,403,`foreign ${method} ${path}`);
        const invalidPath=path.includes(stationId)?path.replace(stationId,'bad-id'):
          path.includes(operatorMemberId)?path.replace(operatorMemberId,'bad-id'):
          path.includes(tariffId)?path.replace(tariffId,'bad-id'):
          path.includes(assignmentId)?path.replace(assignmentId,'bad-id'):
          path.includes(ticketId)?path.replace(ticketId,'bad-id'):
          method==='GET' && path==='/support/tickets'?path+'?page=0':path;
        const invalidOrg=method==='GET' && path==='/reservation-policy'?'bad-id':org;
        const invalid=await app.inject({method,
          url:`/api/v1/organizations/${invalidOrg}${invalidPath}`,
          headers:{authorization:`Bearer ${tokens.owner}`},
          payload:body?{...body,unexpected:true}:undefined});
        assert.equal(invalid.statusCode,400,`invalid ${method} ${path}: ${invalid.body}`);
      }
      for(const [method,path,body] of routeCases.filter(([,path])=>
        path==='' || path==='/billing-settings' || path.startsWith('/members')))
        assert.equal((await call(method,path,tokens.manager,body)).statusCode,403,
          `MANAGER ${method} ${path}`);
      const afterDenied=(await owner.query(`SELECT
        (SELECT count(*)::int FROM audit_logs WHERE organization_id=$1) AS audits,
        (SELECT count(*)::int FROM support_messages WHERE ticket_id=$2) AS messages,
        (SELECT count(*)::int FROM organization_members WHERE organization_id=$1) AS members,
        (SELECT count(*)::int FROM stations WHERE organization_id=$1) AS stations,
        (SELECT count(*)::int FROM station_operating_hours WHERE station_id=$3) AS hours,
        (SELECT count(*)::int FROM station_closures WHERE station_id=$3) AS closures,
        (SELECT count(*)::int FROM tariffs WHERE organization_id=$1) AS tariffs,
        (SELECT count(*)::int FROM tariff_assignments WHERE organization_id=$1) AS assignments,
        (SELECT name FROM organizations WHERE id=$1) AS name,
        (SELECT name FROM stations WHERE id=$3) AS station_name`,
        [org,ticketId,stationId])).rows[0];
      assert.deepEqual(afterDenied,beforeDenied);
      assert.equal((await call('DELETE',`/tariff-assignments/${assignmentId}`,
        tokens.manager)).statusCode,200);
      const policyNames=(await owner.query(`SELECT policyname FROM pg_policies
        WHERE policyname IN ('org_station_hours_insert','org_station_hours_update',
          'org_station_closures_insert','org_tariff_elements_insert',
          'org_tariff_components_insert','org_support_messages_select',
          'org_support_messages_insert')`)).rows;
      assert.equal(policyNames.length,7);
      const permission=await prisma.withRlsContext({userId:operator,organizationId:org},tx=>
        tx.$queryRaw<Array<{allowed:boolean}>>`
          SELECT ev_org_write_allowed(${org}::uuid,'org.stations.manage') AS allowed`);
      assert.equal(permission[0]?.allowed,false);
      const deniedUpdate=await prisma.withRlsContext({userId:operator,organizationId:org},
        tx=>tx.$executeRaw`UPDATE station_operating_hours SET is_closed=true
          WHERE station_id=${stationId}::uuid AND day_of_week=1`);
      assert.equal(deniedUpdate,0);
      await assert.rejects(prisma.withRlsContext({userId:operator,organizationId:org},
        tx=>tx.$executeRaw`INSERT INTO station_operating_hours
          (id,station_id,day_of_week,is_closed) VALUES(${id()}::uuid,${stationId}::uuid,2,true)`));
      await assert.rejects(prisma.withRlsContext({userId:operator,organizationId:org},
        tx=>tx.$executeRaw`INSERT INTO station_closures
          (id,station_id,starts_at,ends_at) VALUES(${id()}::uuid,${stationId}::uuid,
            '2027-02-01T00:00:00Z'::timestamptz,'2027-02-02T00:00:00Z'::timestamptz)`));
      await assert.rejects(prisma.withRlsContext({userId:operator,organizationId:org},
        tx=>tx.$executeRaw`INSERT INTO tariff_elements (id,tariff_id,sequence)
          VALUES(${id()}::uuid,${tariffId}::uuid,2)`));
      const element=(await owner.query(`SELECT id FROM tariff_elements WHERE tariff_id=$1 LIMIT 1`,
        [tariffId])).rows[0].id as string;
      await assert.rejects(prisma.withRlsContext({userId:operator,organizationId:org},
        tx=>tx.$executeRaw`INSERT INTO tariff_price_components
          (id,tariff_element_id,component_type,price_per_unit,step_size,unit)
          VALUES(${id()}::uuid,${element}::uuid,'ENERGY',1,1,'KWH')`));
      await assert.rejects(prisma.withRlsContext({userId:operator,organizationId:org},
        tx=>tx.$executeRaw`INSERT INTO support_messages
          (id,ticket_id,sender_user_id,message,is_internal)
          VALUES(${id()}::uuid,${ticketId}::uuid,${operator}::uuid,'Forbidden',false)`));
      const visible=(await call('GET',`/support/tickets/${ticketId}`,tokens.manager)).json().data;
      assert.equal(visible.messages.length,1);
      assert.equal(visible.messages[0].message,'We can help');
      const visibleRaw=await prisma.withRlsContext({userId:manager,organizationId:org},
        tx=>tx.$queryRaw<Array<{n:number}>>`SELECT count(*)::int n FROM support_messages
          WHERE ticket_id=${ticketId}::uuid`);
      assert.equal(visibleRaw[0]?.n,1);
      assert.equal((await call('PATCH',`/members/${operatorMemberId}`,tokens.owner,
        {status:'SUSPENDED'})).statusCode,200);
      assert.equal((await call('GET','/stations',tokens.operator)).statusCode,403);
      assert.equal((await call('PATCH',`/members/${operatorMemberId}`,tokens.owner,
        {status:'ACTIVE'})).statusCode,200);
      assert.equal((await call('PATCH',`/members/${operatorMemberId}`,tokens.owner,
        {status:'REVOKED'})).statusCode,200);
      assert.equal((await call('GET','/stations',tokens.operator)).statusCode,403);
      const ownerMember=(await owner.query(`SELECT id FROM organization_members
        WHERE organization_id=$1 AND user_id=$2`,[org,ownerId])).rows[0].id as string;
      assert.equal((await call('PATCH',`/members/${ownerMember}`,tokens.owner,
        {role:'MANAGER'})).statusCode,409);
      const addedOwner=await call('POST','/members',tokens.owner,
        {userId:secondOwner,role:'OWNER'});
      assert.equal(addedOwner.statusCode,201,addedOwner.body);
      const secondId=addedOwner.json().data.id as string;
      await owner.query(`UPDATE users SET status='SUSPENDED' WHERE id=$1`,[secondOwner]);
      assert.equal((await call('PATCH',`/members/${ownerMember}`,tokens.owner,
        {role:'MANAGER'})).statusCode,409);
      assert.equal((await call('PATCH',`/members/${secondId}`,tokens.owner,
        {role:'MANAGER'})).statusCode,200);
      await owner.query(`UPDATE users SET status='ACTIVE' WHERE id=$1`,[secondOwner]);
      assert.equal((await call('PATCH',`/members/${secondId}`,tokens.owner,
        {role:'OWNER'})).statusCode,200);
      await owner.query(`UPDATE organization_members SET access_scope='ASSIGNED_STATIONS'
        WHERE id=$1`,[secondId]);
      assert.equal((await call('PATCH',`/members/${ownerMember}`,tokens.owner,
        {role:'MANAGER'})).statusCode,409);
      await owner.query(`UPDATE organization_members SET access_scope='ALL_STATIONS'
        WHERE id=$1`,[secondId]);
      const [a,b]=await Promise.all([
        call('PATCH',`/members/${ownerMember}`,tokens.owner,{role:'MANAGER'}),
        app.inject({method:'PATCH',
          url:`/api/v1/organizations/${org.toUpperCase()}/members/${secondId}`,
          headers:{authorization:`Bearer ${tokens.second}`},payload:{role:'MANAGER'}}),
      ]);
      assert.equal([a.statusCode,b.statusCode].filter(code=>code===200).length,1);
      assert.ok([403,409].includes(a.statusCode===200?b.statusCode:a.statusCode));
      assert.equal((await owner.query(`SELECT count(*)::int n FROM organization_members m
        JOIN roles r ON r.id=m.role_id WHERE m.organization_id=$1
        AND m.status='ACTIVE' AND r.key='OWNER'`,[org])).rows[0].n,1);
      assert.ok((await owner.query(`SELECT count(*)::int n FROM audit_logs
        WHERE organization_id=$1 AND action LIKE 'ORG_%'`,[org])).rows[0].n>=5);
      const tariffAudit=(await owner.query(`SELECT actor_user_id,organization_id
        FROM audit_logs WHERE organization_id=$1 AND resource_id=$2
          AND action='ORG_TARIFF_CREATED'`,[org,tariffId])).rows;
      assert.equal(tariffAudit.length,1);
      assert.equal(tariffAudit[0].actor_user_id,manager);
      assert.equal(tariffAudit[0].organization_id,org);
      await owner.query(`DELETE FROM role_permissions rp USING roles r,permissions p
        WHERE rp.role_id=r.id AND rp.permission_id=p.id AND r.organization_id=$1
          AND r.key='MANAGER' AND p.key='org.stations.manage'`,[org]);
      assert.equal((await call('POST','/stations',tokens.manager,
        {...stationBody,slug:`revoked-${tag}`})).statusCode,403);
      await owner.query(`UPDATE users SET status='SUSPENDED' WHERE id=$1`,[manager]);
      assert.equal((await call('GET','/stations',tokens.manager)).statusCode,401);
      await owner.query(`UPDATE organizations SET status='SUSPENDED' WHERE id=$1`,[org]);
      assert.equal((await call('GET','/stations',tokens.owner)).statusCode,403);
    }finally{await app.close();}
  }finally{await prisma.onApplicationShutdown();await owner.end();}
});
