import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { SessionTokenService } from '../src/modules/auth/session-tokens.js';
import { HttpExceptionFilter } from '../src/common/http-exception.filter.js';
import { RejectNulPipe } from '../src/common/reject-nul.pipe.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { AdminConfigurationService } from '../src/modules/admin/admin-configuration.service.js';
import { StationClosureService } from '../src/modules/admin/station-closure.service.js';
import { ChargerHardwareService } from '../src/modules/admin/charger-hardware.service.js';
import { organizationBillingSettings } from '../src/modules/charging/billing-settings.js';
import { effectiveReservationPolicy } from '../src/modules/reservations/reservations.service.js';
import { UsersService } from '../src/modules/users/users.service.js';
import { ApiException } from '../src/common/api-exception.js';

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
  const prisma=new PrismaService(),admin=new AdminConfigurationService(prisma,
    new StationClosureService(prisma),new ChargerHardwareService(prisma));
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
      ON CONFLICT (country_code,currency) DO UPDATE SET
        charging_rate_per_kwh=EXCLUDED.charging_rate_per_kwh,
        tax_rate=EXCLUDED.tax_rate`,[id()]);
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
      const document=SwaggerModule.createDocument(app,new DocumentBuilder()
        .setTitle('Management contract').setVersion('1').addBearerAuth().build());
      const validator=new Ajv({strict:false,allErrors:true});
      addFormats(validator);
      for(const [name,schema] of Object.entries(document.components?.schemas??{}))
        validator.addSchema(schema,`#/components/schemas/${name}`);
      const assertGetContract=(path:string,response:{statusCode:number;json():unknown})=>{
        const described=document.paths[path]?.get?.responses?.[String(response.statusCode)];
        const schema=described&&'content' in described ?
          described.content?.['application/json']?.schema:undefined;
        assert.ok(schema,`GET ${path} must document HTTP ${response.statusCode}`);
        assert.equal(validator.validate(schema,response.json()),true,
          `GET ${path}: ${JSON.stringify(validator.errors)}`);
      };
      const sessions=new SessionTokenService(prisma,
        Buffer.from(process.env.AUTH_SIGNING_KEY_BASE64!,'base64'));
      const tokens={owner:(await sessions.issue(ownerId)).accessToken,
        second:(await sessions.issue(secondOwner)).accessToken,
        manager:(await sessions.issue(manager)).accessToken,
        operator:(await sessions.issue(operator)).accessToken,
        customer:(await sessions.issue(customer)).accessToken,
        admin:(await sessions.issue(adminId)).accessToken};
      const call=(method:'GET'|'POST'|'PATCH'|'PUT'|'DELETE',path:string,
        token:string,body?:object)=>app.inject({method,
          url:`/api/v1/organizations/${org}${path}`,
          headers:{authorization:`Bearer ${token}`},payload:body});
      const adminCall=(method:'GET'|'POST'|'PATCH'|'DELETE',path:string,
        token:string,body?:object)=>app.inject({method,url:`/api/v1/admin${path}`,
          headers:{authorization:`Bearer ${token}`},payload:body});
      const pendingCompanies=[] as string[];
      for(const suffix of ['one','two']){
        const created=await adminCall('POST','/organizations',tokens.admin,{
          name:`Company ${suffix}`,slug:`company-${suffix}-${tag}`,
          countryCode:'PK',currency:'PKR',timezone:'Asia/Karachi'});
        assert.equal(created.statusCode,201,created.body);
        pendingCompanies.push(created.json().data.id as string);
      }
      const company=pendingCompanies[0]!;
      const unverifiedStatus=await adminCall('PATCH',`/organizations/${company}/status`,
        tokens.admin,{status:'ACTIVE'});
      assert.equal(unverifiedStatus.statusCode,409,unverifiedStatus.body);
      assert.equal(unverifiedStatus.json().message,'Verify legal name before activation');
      assert.equal((await adminCall('PATCH',`/organizations/${company}/verify`,
        tokens.admin,{legalName:'Company One Ltd',registrationNumber:'  '})).statusCode,400);
      for(const [index,companyId] of pendingCompanies.entries()){
        const verified=await adminCall('PATCH',`/organizations/${companyId}/verify`,
          tokens.admin,{legalName:`Company ${index+1} Ltd`});
        assert.equal(verified.statusCode,200,verified.body);
        const activated=await adminCall('PATCH',`/organizations/${companyId}/status`,
          tokens.admin,{status:'ACTIVE'});
        assert.equal(activated.statusCode,200,activated.body);
      }
      const identityAudit=await owner.query(`SELECT before_data,after_data FROM audit_logs
        WHERE resource_id=$1 AND action='ADMIN_ORGANIZATION_IDENTITY_VERIFIED'`,[company]);
      assert.equal(identityAudit.rows[0].before_data.registrationNumberSet,false);
      assert.equal(identityAudit.rows[0].after_data.registrationNumberSet,false);
      assert.doesNotMatch(JSON.stringify(identityAudit.rows[0]),/registrationNumber\"?:\"/);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM organizations
        WHERE id=ANY($1::uuid[]) AND registration_number IS NULL AND status='ACTIVE'`,
      [pendingCompanies])).rows[0].n,2);
      const registrationNumber=`REG-${tag}`;
      const registered=await adminCall('PATCH',`/organizations/${company}/verify`,
        tokens.admin,{legalName:'Company One Ltd',registrationNumber});
      assert.equal(registered.statusCode,200,registered.body);
      assert.equal((await adminCall('PATCH',`/organizations/${company}/verify`,
        tokens.admin,{legalName:'Company One Limited'})).statusCode,200);
      assert.equal((await owner.query(`SELECT registration_number FROM organizations
        WHERE id=$1`,[company])).rows[0].registration_number,registrationNumber);
      const retainedAudit=await owner.query(`SELECT before_data,after_data FROM audit_logs
        WHERE resource_id=$1 AND action='ADMIN_ORGANIZATION_IDENTITY_VERIFIED'`,[company]);
      assert.ok(retainedAudit.rows.every(row=>
        !JSON.stringify(row).includes(registrationNumber) &&
        !JSON.stringify(row).includes('registrationNumber\":')));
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
      const stationAudit=(await owner.query(`SELECT before_data,after_data
        FROM audit_logs WHERE action='ORG_STATION_UPDATED' AND resource_id=$1
        ORDER BY occurred_at DESC LIMIT 1`,[stationId])).rows[0];
      assert.equal(stationAudit.before_data.name,'CPO station');
      assert.equal(stationAudit.after_data.name,'Renamed');
      assert.equal(stationAudit.after_data.city,'Lahore');
      assert.equal((await call('POST',`/stations/${stationId}/hours`,tokens.manager,
        {dayOfWeek:1,opensAt:'09:00',closesAt:'18:00',isClosed:false})).statusCode,201);
      assert.equal((await call('POST',`/stations/${stationId}/hours`,tokens.manager,
        {dayOfWeek:1,opensAt:'10:00',closesAt:'18:00',isClosed:false})).statusCode,201);
      const updatedHourAudit=(await owner.query(`SELECT before_data,after_data
        FROM audit_logs WHERE action='ORG_STATION_HOURS' AND resource_id=$1
        ORDER BY occurred_at DESC LIMIT 1`,[stationId])).rows[0];
      assert.equal(updatedHourAudit.before_data.opensAt,'09:00:00');
      assert.equal(updatedHourAudit.after_data.opensAt,'10:00:00');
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
      const emptyOrgClosures=await call('GET',`/stations/${stationId}/closures`,tokens.manager);
      const emptyAdminClosures=await adminCall('GET',`/stations/${stationId}/closures`,tokens.admin);
      for(const response of [emptyOrgClosures,emptyAdminClosures]){
        assert.equal(response.statusCode,200,response.body);
        assert.deepEqual(response.json().data,[]);
        assert.deepEqual(response.json().meta,
          {page:1,limit:20,total:0,totalPages:0});
      }
      const today=new Date();
      const futureUtcDay=(offset:number)=>new Date(Date.UTC(today.getUTCFullYear(),
        today.getUTCMonth(),today.getUTCDate()+offset));
      const closureStart=futureUtcDay(30),closureEnd=futureUtcDay(31);
      const removableStart=futureUtcDay(37),removableEnd=futureUtcDay(38);
      const adminStart=futureUtcDay(44),adminEnd=futureUtcDay(45);
      const paginationStart=futureUtcDay(60);
      const closureBody={startsAt:closureStart.toISOString(),
        endsAt:closureEnd.toISOString()};
      assert.equal((await call('POST',`/stations/${stationId}/closures`,tokens.manager,
        {...closureBody,startsAt:closureBody.startsAt.slice(0,-1)})).statusCode,400);
      const firstClosure=await call('POST',`/stations/${stationId}/closures`,tokens.manager,
        closureBody);
      assert.equal(firstClosure.statusCode,201,firstClosure.body);
      const duplicateClosure=await call('POST',`/stations/${stationId}/closures`,tokens.manager,
        closureBody);
      assert.equal(duplicateClosure.statusCode,201,duplicateClosure.body);
      assert.equal(duplicateClosure.json().data.id,firstClosure.json().data.id);
      const closureList=await call('GET',`/stations/${stationId}/closures`,tokens.manager);
      assert.equal(closureList.statusCode,200,closureList.body);
      assertGetContract(
        '/api/v1/organizations/{organizationId}/stations/{stationId}/closures',
        closureList);
      assert.equal(closureList.json().data[0].id,firstClosure.json().data.id);
      assert.deepEqual(closureList.json().meta,{page:1,limit:20,total:1,totalPages:1});
      assert.equal((await call('GET',`/stations/${stationId}/closures`,
        tokens.owner)).statusCode,200);
      assert.equal((await call('GET',`/stations/${stationId}/closures`,
        tokens.customer)).statusCode,403);
      assert.equal((await call('GET',`/stations/${foreignStation}/closures`,
        tokens.manager)).statusCode,404);
      assert.equal((await call('GET',`/stations/${stationId}/closures`,
        tokens.operator)).statusCode,403);
      const stationDetail=await call('GET',`/stations/${stationId}`,tokens.manager);
      assert.equal(stationDetail.statusCode,200,stationDetail.body);
      const customerInvoices=await app.inject({method:'GET',url:'/api/v1/invoices',
        headers:{authorization:`Bearer ${tokens.customer}`}});
      assert.equal(customerInvoices.statusCode,200,customerInvoices.body);
      assertGetContract('/api/v1/invoices',customerInvoices);
      assert.equal(stationDetail.json().data.organizationId,org);
      assert.equal(stationDetail.json().data.latitude,31.5);
      assert.equal(stationDetail.json().data.closures[0].id,firstClosure.json().data.id);
      const orgHour=stationDetail.json().data.hours[0];
      for(const [legacy,current] of [['day_of_week','dayOfWeek'],
        ['is_closed','isClosed']])
        assert.deepEqual(orgHour[legacy],orgHour[current]);
      assert.match(orgHour.opensAt,/^\d{2}:\d{2}:\d{2}$/);
      assert.match(orgHour.closesAt,/^\d{2}:\d{2}:\d{2}$/);
      assert.equal(orgHour.validFrom,null);
      assert.equal(orgHour.validUntil,null);
      const closedHour=await call('POST',`/stations/${stationId}/hours`,tokens.manager,
        {dayOfWeek:4,opensAt:'00:00',closesAt:'00:00',isClosed:true});
      assert.equal(closedHour.statusCode,201,closedHour.body);
      const closedDetail=await call('GET',`/stations/${stationId}`,tokens.manager);
      const closedDay=closedDetail.json().data.hours.find(
        (h:{dayOfWeek:number})=>h.dayOfWeek===4);
      assert.equal(closedDay.opensAt,null);
      assert.equal(closedDay.closesAt,null);
      const closedAdmin=await adminCall('GET',`/stations/${stationId}`,tokens.admin);
      const adminClosedDay=closedAdmin.json().data.hours.find(
        (h:{dayOfWeek:number})=>h.dayOfWeek===4);
      assert.equal(adminClosedDay.opensAt,null);
      assert.equal(adminClosedDay.closesAt,null);
      await owner.query(`INSERT INTO station_operating_hours
        (id,station_id,day_of_week,opens_at,closes_at,is_closed,valid_from,valid_until)
        VALUES (gen_random_uuid(),$1,5,time '08:00:00',time '17:00:00',false,
          date '2027-01-01',date '2027-12-31')`,[stationId]);
      const dated=await call('GET',`/stations/${stationId}`,tokens.manager);
      const datedHour=dated.json().data.hours.find(
        (h:{dayOfWeek:number})=>h.dayOfWeek===5);
      assert.equal(datedHour.validFrom,'2027-01-01');
      assert.equal(datedHour.validUntil,'2027-12-31');
      assert.equal(datedHour.opensAt,'08:00:00');
      assert.equal(datedHour.closesAt,'17:00:00');
      const datedAdmin=await adminCall('GET',`/stations/${stationId}`,tokens.admin);
      const adminDated=datedAdmin.json().data.hours.find(
        (h:{dayOfWeek:number})=>h.dayOfWeek===5);
      assert.equal(adminDated.validFrom,'2027-01-01');
      assert.equal(adminDated.validUntil,'2027-12-31');
      const orgClosure=stationDetail.json().data.closures[0];
      for(const [legacy,current] of [['starts_at','startsAt'],
        ['ends_at','endsAt'],['created_at','createdAt'],
        ['updated_at','updatedAt']])
        assert.deepEqual(orgClosure[legacy],orgClosure[current]);
      const adminStationDetail=await adminCall('GET',`/stations/${stationId}`,tokens.admin);
      assertGetContract('/api/v1/admin/stations/{id}',adminStationDetail);
      assert.equal(adminStationDetail.statusCode,200,adminStationDetail.body);
      const adminHour=adminStationDetail.json().data.hours[0];
      const adminDetailClosure=adminStationDetail.json().data.closures[0];
      for(const key of ['day_of_week','opens_at','closes_at','is_closed',
        'valid_from','valid_until'])assert.equal(key in adminHour,false,key);
      for(const key of ['starts_at','ends_at','created_at','updated_at'])
        assert.equal(key in adminDetailClosure,false,key);
      for(const key of ['dayOfWeek','opensAt','closesAt','isClosed',
        'validFrom','validUntil'])assert.deepEqual(adminHour[key],orgHour[key]);
      for(const key of ['startsAt','endsAt','createdAt','updatedAt'])
        assert.deepEqual(adminDetailClosure[key],orgClosure[key]);
      for(const key of ['startsAt','endsAt','createdAt','updatedAt'])
        assert.match(String(orgClosure[key]),/Z$/,
          `${key} must serialize as a UTC absolute instant`);
      await owner.query(`INSERT INTO station_closures(id,station_id,starts_at,ends_at)
        SELECT gen_random_uuid(),$1,$2::timestamptz+(g/2)*interval '1 hour',
          $2::timestamptz+interval '1 hour'+(g/2)*interval '1 hour'
        FROM generate_series(0,104) g`,[stationId,paginationStart]);
      const ordered=(await owner.query(`SELECT id FROM station_closures
        WHERE station_id=$1 ORDER BY starts_at DESC,id ASC`,[stationId]))
        .rows.map((r:{id:string})=>r.id);
      assert.equal(ordered.length,106);
      for(const request of [
        (path:string)=>call('GET',path,tokens.manager),
        (path:string)=>adminCall('GET',path,tokens.admin),
      ]){
        const path=`/stations/${stationId}/closures`;
        const first=await request(path),second=await request(path+'?page=2');
        assert.deepEqual(first.json().data.map((r:{id:string})=>r.id),ordered.slice(0,20));
        assert.deepEqual(first.json().meta,{page:1,limit:20,total:106,totalPages:6});
        assert.deepEqual(second.json().data.map((r:{id:string})=>r.id),ordered.slice(20,40));
        assert.deepEqual(second.json().meta,{page:2,limit:20,total:106,totalPages:6});
        const max=await request(path+'?limit=100');
        assert.deepEqual(max.json().data.map((r:{id:string})=>r.id),ordered.slice(0,100));
        assert.deepEqual(max.json().meta,{page:1,limit:100,total:106,totalPages:2});
        const last=await request(path+'?page=2&limit=100');
        assert.deepEqual(last.json().data.map((r:{id:string})=>r.id),ordered.slice(100));
        for(const query of ['limit=101','limit=0','page=0','page=1.5',
          'limit=abc','sortOrder=asc'])
          assert.equal((await request(path+'?'+query)).statusCode,400,query);
      }
      await owner.query(`DELETE FROM station_closures WHERE station_id=$1
        AND starts_at>=$2::timestamptz`,[stationId,paginationStart]);
      const closureId=firstClosure.json().data.id as string;
      assert.equal((await call('PATCH',`/stations/${stationId}/closures/${closureId}`,
        tokens.operator,{reason:'Denied'})).statusCode,403);
      assert.equal((await call('DELETE',`/stations/${stationId}/closures/${closureId}`,
        tokens.operator)).statusCode,403);
      assert.equal((await call('PATCH',`/stations/${stationId}/closures/${closureId}`,
        tokens.customer,{reason:'Denied'})).statusCode,403);
      assert.equal((await call('PATCH',`/stations/${foreignStation}/closures/${closureId}`,
        tokens.manager,{reason:'Denied'})).statusCode,404);
      assert.equal((await call('PATCH',`/stations/${stationId}/closures/${closureId}`,
        tokens.manager,{endsAt:'2026-01-01T00:00:00Z'})).statusCode,400);
      assert.equal((await call('PATCH',`/stations/${stationId}/closures/${closureId}`,
        tokens.manager,{startsAt:closureBody.startsAt.slice(0,10)})).statusCode,400);
      const closureChanged=await call('PATCH',
        `/stations/${stationId}/closures/${closureId}`,tokens.manager,
        {reason:'Maintenance'});
      assert.equal(closureChanged.statusCode,200,closureChanged.body);
      assert.equal(closureChanged.json().data.reason,'Maintenance');
      const deniedRls=await prisma.withRlsContext({userId:customer,
        organizationId:foreignOrg},tx=>tx.stationClosure.updateMany({
        where:{id:closureId},data:{reason:'RLS bypass'}}));
      assert.equal(deniedRls.count,0);
      assert.equal((await owner.query('SELECT reason FROM station_closures WHERE id=$1',
        [closureId])).rows[0].reason,'Maintenance');
      const removable=await call('POST',`/stations/${stationId}/closures`,
        tokens.manager,{startsAt:removableStart.toISOString(),
          endsAt:removableEnd.toISOString()});
      assert.equal(removable.statusCode,201,removable.body);
      const removeId=removable.json().data.id as string;
      assert.equal((await call('DELETE',`/stations/${stationId}/closures/${removeId}`,
        tokens.manager)).statusCode,200);
      assert.equal((await call('GET',`/stations/${stationId}/closures`,tokens.manager))
        .json().data.some((c:{id:string})=>c.id===removeId),false);
      const adminClosure=await adminCall('POST',`/stations/${stationId}/closures`,
        tokens.admin,{startsAt:adminStart.toISOString(),
          endsAt:adminEnd.toISOString()});
      assert.equal(adminClosure.statusCode,201,adminClosure.body);
      const adminClosureId=adminClosure.json().data.id as string;
      const adminChanged=await adminCall('PATCH',
        `/stations/${stationId}/closures/${adminClosureId}`,tokens.admin,
        {reason:'Platform maintenance'});
      assert.equal(adminChanged.statusCode,200,adminChanged.body);
      assert.equal(adminChanged.json().data.reason,'Platform maintenance');
      assert.equal((await adminCall('DELETE',
        `/stations/${stationId}/closures/${adminClosureId}`,tokens.admin)).statusCode,200);
      const pastCreated=await adminCall('POST',`/stations/${stationId}/closures`,
        tokens.admin,{startsAt:'2025-01-01T00:00:00Z',
          endsAt:'2025-01-02T00:00:00Z'});
      assert.equal(pastCreated.statusCode,201,
        'Existing closure creation permits historical ranges');
      const historicalClosure=id();
      await owner.query(`INSERT INTO station_closures(id,station_id,starts_at,ends_at)
        VALUES($1,$2,now()-interval '2 days',now()-interval '1 day')`,
      [historicalClosure,stationId]);
      assert.equal((await call('PATCH',
        `/stations/${stationId}/closures/${historicalClosure}`,tokens.manager,
        {reason:'Rewrite history'})).statusCode,409);
      assert.equal((await adminCall('DELETE',
        `/stations/${stationId}/closures/${historicalClosure}`,tokens.admin)).statusCode,409);
      const charger=await adminCall('POST','/chargers',tokens.admin,{
        stationId,identity:`manage-${tag}`,protocolVersion:'1.6J'});
      assert.equal(charger.statusCode,201,charger.body);
      const chargerId=charger.json().data.id as string;
      assert.equal((await adminCall('PATCH',`/chargers/${chargerId}`,tokens.manager,
        {model:'Denied'})).statusCode,403);
      assert.equal((await adminCall('PATCH',`/chargers/${chargerId}`,tokens.admin,
        {protocolVersion:'2.0.1'})).statusCode,400);
      const metadata=await adminCall('PATCH',`/chargers/${chargerId}`,tokens.admin,
        {manufacturer:'ABB',model:'Terra 54'});
      assert.equal(metadata.statusCode,200,metadata.body);
      assert.equal(metadata.json().data.model,'Terra 54');
      const capability=await adminCall('POST',`/chargers/${chargerId}/capabilities`,
        tokens.admin,{capabilityKey:'remoteStart',isSupported:false});
      assert.equal(capability.statusCode,201,capability.body);
      const capabilities=await adminCall('GET',`/chargers/${chargerId}/capabilities`,
        tokens.admin);
      assert.equal(capabilities.statusCode,200,capabilities.body);
      assert.equal((await adminCall('GET',`/chargers/${id()}/capabilities`,
        tokens.admin)).statusCode,404);
      assert.deepEqual(capabilities.json().data.capabilities.map((c:{isSupported:boolean})=>
        c.isSupported),[false]);
      await owner.query(`INSERT INTO charger_capabilities(id,charging_device_id,
        capability_key,is_supported) VALUES($1,$2,'reserveNow',false)`,
      [id(),chargerId]);
      const capabilityRows=(await adminCall('GET',
        `/chargers/${chargerId}/capabilities`,tokens.admin)).json().data.capabilities as
        Array<{capabilityKey:string;verifiedAt:string|null}>;
      assert.equal(capabilityRows.find(c=>c.capabilityKey==='reserveNow')?.verifiedAt,null);
      assert.equal(capabilityRows.some(c=>c.capabilityKey==='remoteStop'),false);
      const evse=await adminCall('POST',`/chargers/${chargerId}/evses`,tokens.admin,
        {evseUid:`evse-${tag}`,numericId:1});
      assert.equal(evse.statusCode,201,evse.body);
      const evseId=evse.json().data.id as string;
      const connector=await adminCall('POST',`/chargers/${chargerId}/connectors`,
        tokens.admin,{evseId,connectorNumber:1,standard:'CCS2',powerType:'DC',
          maxPowerKw:120});
      assert.equal(connector.statusCode,201,connector.body);
      const connectorId=connector.json().data.id as string;
      assert.equal(connector.json().data.maxPowerKw,'120.0000');
      const changed=await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {maxPowerKw:'125.5000'});
      assert.equal(changed.statusCode,200,changed.body);
      assert.equal(changed.json().data.maxPowerKw,'125.5000');
      const pendingCommand=id();
      await owner.query(`INSERT INTO charger_commands(id,organization_id,
        charging_device_id,command_type,protocol_version,command_payload,
        status,idempotency_key,requested_at)
        VALUES($1,$2,$3,'RemoteStartTransaction','1.6J','{}','PENDING',
          $4,now())`,[pendingCommand,org,chargerId,`manage-${tag}`]);
      const blockedSpec=await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {standard:'NACS'});
      assert.equal(blockedSpec.statusCode,409,blockedSpec.body);
      // Another spelling of the stored standard is not a compatibility change.
      await owner.query("UPDATE connectors SET connector_standard='CCS2' WHERE id=$1",[connectorId]);
      const sameSpec=await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,{standard:'ccs2'});
      assert.equal(sameSpec.statusCode,200,sameSpec.body);
      assert.equal(sameSpec.json().data.standard,'IEC_62196_T2_COMBO');
      assert.equal((await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {standard:'CCS'})).statusCode,400);
      assert.equal((await owner.query('SELECT max_power_kw FROM connectors WHERE id=$1',
        [connectorId])).rows[0].max_power_kw,'125.5000');
      assert.equal((await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {maxPowerKw:'130'})).statusCode,200,
      'Power metadata edit must not be blocked by an unrelated pending command');
      await owner.query(`UPDATE charger_commands SET status='SENDING' WHERE id=$1`,
        [pendingCommand]);
      assert.equal((await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {standard:'NACS'})).statusCode,409);
      await owner.query('DELETE FROM charger_commands WHERE id=$1',[pendingCommand]);
      const activeSession=id();
      await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,
        station_id,charging_device_id,evse_id,connector_id,status,start_source)
        VALUES($1,$2,$3,$4,$5,$6,$7,'PENDING','APP')`,
      [activeSession,org,customer,stationId,chargerId,evseId,connectorId]);
      assert.equal((await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {standard:'NACS'})).statusCode,409);
      assert.equal((await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {maxPowerKw:'131'})).statusCode,200,
      'Power metadata edit must remain available during a session');
      const finishedCommand=id();
      await owner.query(`INSERT INTO charger_commands(id,organization_id,
        charging_device_id,charging_session_id,command_type,protocol_version,
        command_payload,status,idempotency_key,requested_at)
        VALUES($1,$2,$3,$4,'REMOTE_START','1.6J','{}','ACKNOWLEDGED',$5,now())`,
      [finishedCommand,org,chargerId,activeSession,`finished-${tag}`]);
      await owner.query(`UPDATE charging_sessions SET status='COMPLETED',
        completed_at=now() WHERE id=$1`,[activeSession]);
      const afterFinish=await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {standard:'NACS'});
      assert.equal(afterFinish.statusCode,200,afterFinish.body);
      const historicalUnlinkedCommand=id();
      await owner.query(`INSERT INTO charger_commands(id,organization_id,
        charging_device_id,command_type,protocol_version,command_payload,
        status,idempotency_key,requested_at)
        VALUES($1,$2,$3,'REMOTE_START','1.6J','{}','ACKNOWLEDGED',$4,now())`,
      [historicalUnlinkedCommand,org,chargerId,`unlinked-finished-${tag}`]);
      assert.equal((await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {standard:'CCS2'})).statusCode,200,
      'Unlinked historical acknowledged command has no physical work to protect');
      await owner.query('DELETE FROM charger_commands WHERE id=$1',
        [historicalUnlinkedCommand]);
      await owner.query(`UPDATE charger_commands SET status='UNKNOWN' WHERE id=$1`,
        [finishedCommand]);
      assert.equal((await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {standard:'CCS2'})).statusCode,200,
      'Completed physical session resolves its linked UNKNOWN command');
      await owner.query('DELETE FROM charger_commands WHERE id=$1',[finishedCommand]);
      await owner.query('DELETE FROM charging_sessions WHERE id=$1',[activeSession]);
      const unknownCommand=id();
      await owner.query(`INSERT INTO charger_commands(id,organization_id,
        charging_device_id,command_type,protocol_version,command_payload,
        status,idempotency_key,requested_at)
        VALUES($1,$2,$3,'REMOTE_START','1.6J','{}','UNKNOWN',$4,now())`,
      [unknownCommand,org,chargerId,`unknown-${tag}`]);
      assert.equal((await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {standard:'NACS'})).statusCode,409);
      assert.equal((await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {maxPowerKw:'131.5000'})).statusCode,200);
      await owner.query(`UPDATE charger_commands SET status='REJECTED' WHERE id=$1`,
        [unknownCommand]);
      assert.equal((await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {standard:'NACS'})).statusCode,200);
      assert.equal((await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {standard:'CCS2'})).statusCode,200);
      const activeReservation=id();
      await owner.query(`INSERT INTO reservations(id,organization_id,user_id,
        station_id,charging_device_id,evse_id,connector_id,reservation_code,
        status,starts_at,ends_at,policy_snapshot,currency)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'PENDING',
          $9,$10,'{}','PKR')`,
      [activeReservation,org,customer,stationId,chargerId,evseId,connectorId,
        `MANAGE-${tag}`,new Date(closureStart.getTime()+3_600_000),
        new Date(closureStart.getTime()+7_200_000)]);
      assert.equal((await call('PATCH',
        `/stations/${stationId}/closures/${closureId}`,tokens.manager,
        {reason:'Updated without changing the interval'})).statusCode,200);
      assert.equal((await call('PATCH',
        `/stations/${stationId}/closures/${closureId}`,tokens.manager,
        {endsAt:new Date(closureEnd.getTime()+86_400_000).toISOString()}))
        .statusCode,409);
      assert.equal((await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {standard:'NACS'})).statusCode,409);
      assert.equal((await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {maxPowerKw:'132'})).statusCode,200,
      'Power metadata edit must remain available during a reservation');
      for(const [prefix,token] of [
        [`/api/v1/organizations/${org}`,tokens.manager],
        ['/api/v1/admin',tokens.admin],
      ] as const){
        const path=`${prefix}/stations/${stationId}/closures`;
        const started=new Date(Date.now()-60_000);
        const active=await app.inject({method:'POST',url:path,
          headers:{authorization:`Bearer ${token}`},payload:{
            startsAt:started.toISOString(),
            endsAt:new Date(Date.now()+60*60_000).toISOString()}});
        assert.equal(active.statusCode,201,active.body);
        const activeId=active.json().data.id as string;
        const edit=(payload:object)=>app.inject({method:'PATCH',url:`${path}/${activeId}`,
          headers:{authorization:`Bearer ${token}`},payload});
        assert.equal((await edit({startsAt:new Date(started.getTime()+1000).toISOString()}))
          .statusCode,400);
        assert.equal((await edit({endsAt:new Date(Date.now()-1000).toISOString()}))
          .statusCode,400);
        const reason=await edit({reason:'Ending maintenance early'});
        assert.equal(reason.statusCode,200,reason.body);
        const blocked=await edit({endsAt:new Date(closureStart.getTime()+5*60*60_000)
          .toISOString()});
        assert.equal(blocked.statusCode,409,blocked.body);
        assert.equal(blocked.json().message,
          'Resolve existing reservations before changing closure');
        const shortened=await edit({endsAt:new Date(Date.now()+30*60_000).toISOString()});
        assert.equal(shortened.statusCode,200,shortened.body);
        const ended=await app.inject({method:'DELETE',url:`${path}/${activeId}`,
          headers:{authorization:`Bearer ${token}`}});
        assert.equal(ended.statusCode,200,ended.body);
        assert.equal(ended.json().data.ended,true);
        assert.equal(ended.json().data.deleted,undefined);
        const retained=(await owner.query(`SELECT ends_at FROM station_closures WHERE id=$1`,
          [activeId])).rows[0];
        assert.ok(retained && retained.ends_at<=new Date());
        assert.equal((await edit({reason:'Too late'})).statusCode,409);
        assert.equal((await app.inject({method:'DELETE',url:`${path}/${activeId}`,
          headers:{authorization:`Bearer ${token}`}})).statusCode,409);
      }
      await owner.query('DELETE FROM reservations WHERE id=$1',[activeReservation]);
      assert.equal((await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {maxPowerKw:'125.5000'})).statusCode,200);
      assert.equal((await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {connectorNumber:2})).statusCode,400);
      assert.equal((await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.admin,
        {maxPowerKw:'0'})).statusCode,400);
      assert.equal((await adminCall('PATCH',
        `/chargers/${id()}/connectors/${connectorId}`,tokens.admin,
        {maxPowerKw:'130'})).statusCode,404);
      const qr=await adminCall('POST','/qr',tokens.admin,{stationId,evseId,connectorId});
      assert.equal(qr.statusCode,201,qr.body);
      const qrId=qr.json().data.id as string;
      const qrList=await adminCall('GET',`/qr?stationId=${stationId}`,tokens.admin);
      assert.equal(qrList.statusCode,200,qrList.body);
      assert.equal(qrList.json().data[0].id,qrId);
      assert.equal((await adminCall('GET',`/qr?connectorId=${connectorId}&status=ACTIVE`,
        tokens.admin)).json().meta.total,1);
      assert.equal((await adminCall('GET','/qr?status=INVALID',tokens.admin)).statusCode,
        400);
      const qrDetail=await adminCall('GET',`/qr/${qrId}`,tokens.admin);
      assert.equal(qrDetail.statusCode,200,qrDetail.body);
      assert.equal((await adminCall('GET','/qr/not-a-uuid',tokens.admin)).statusCode,400);
      assert.equal((await adminCall('GET',`/qr/${id()}`,tokens.admin)).statusCode,404);
      assert.ok(!qrDetail.body.includes(qr.json().data.code));
      assert.ok(!qrDetail.body.includes('public_code_hash'));
      assert.equal((await adminCall('GET','/qr',tokens.manager)).statusCode,403);
      for(const path of [`/qr/${qrId}`,`/chargers/${chargerId}/capabilities`,
        `/stations/${stationId}/closures`])
        assert.equal((await adminCall('GET',path,tokens.manager)).statusCode,403,path);
      assert.equal((await adminCall('PATCH',
        `/chargers/${chargerId}/connectors/${connectorId}`,tokens.manager,
        {maxPowerKw:'130'})).statusCode,403);
      assert.equal((await adminCall('PATCH',
        `/stations/${stationId}/closures/${closureId}`,tokens.manager,
        {reason:'Denied'})).statusCode,403);
      assert.equal((await adminCall('DELETE',
        `/stations/${stationId}/closures/${closureId}`,tokens.manager)).statusCode,403);
      const rotated=await adminCall('POST',`/qr/${qrId}/rotate`,tokens.admin);
      assert.equal(rotated.statusCode,201,rotated.body);
      assert.notEqual(rotated.json().data.code,qr.json().data.code);
      assert.equal((await adminCall('GET',`/qr/${qrId}`,tokens.admin)).json().data.status,
        'REVOKED');
      const revoked=await adminCall('POST',
        `/qr/${rotated.json().data.id}/revoke`,tokens.admin);
      assert.equal(revoked.statusCode,201,revoked.body);
      assert.equal((await adminCall('GET',`/qr/${rotated.json().data.id}`,
        tokens.admin)).json().data.status,'REVOKED');
      const adminChargers=(await adminCall('GET',`/stations/${stationId}`,
        tokens.admin)).json().data.chargers;
      const orgChargers=(await call('GET',`/stations/${stationId}`,
        tokens.manager)).json().data.chargers;
      assert.deepEqual(orgChargers,adminChargers);
      assert.deepEqual(adminChargers,[{id:chargerId,manufacturer:'ABB',
        model:'Terra 54',connectionStatus:'UNKNOWN',evses:[{id:evseId,
          evseNumericId:1,status:'UNKNOWN',connectors:[{id:connectorId,
            connectorNumber:1,standard:'IEC_62196_T2_COMBO',powerType:'DC',
            maxPowerKw:'125.5000',status:'UNKNOWN'}]}]}]);
      assert.equal((await adminCall('PATCH',`/organizations/${org}/settings`,
        tokens.admin,{publicStationListing:true,reservationEnabled:true,
          walletEnabled:false})).statusCode,200);
      assert.equal((await adminCall('PATCH',`/stations/${stationId}/status`,
        tokens.admin,{status:'ACTIVE'})).statusCode,200);
      const search=async (power:number)=>app.inject({method:'GET',
        url:`/api/v1/stations?minPowerKw=${power}`});
      const matching=await search(120);
      assert.equal(matching.statusCode,200,matching.body);
      assert.ok(matching.json().data.some((s:{id:string})=>s.id===stationId));
      const tooHigh=await search(126);
      assert.equal(tooHigh.statusCode,200,tooHigh.body);
      assert.ok(!tooHigh.json().data.some((s:{id:string})=>s.id===stationId));
      const auditActions=(await owner.query(`SELECT DISTINCT action FROM audit_logs
        WHERE resource_id IN ($1,$2,$3,$4)`,
      [chargerId,connectorId,closureId,adminClosureId])).rows.map(
        (r:{action:string})=>r.action);
      for(const action of ['ADMIN_CHARGER_METADATA_UPDATED',
        'ADMIN_CONNECTOR_SPEC_UPDATED','ORG_STATION_CLOSURE_UPDATED',
        'ADMIN_STATION_CLOSURE_UPDATED','ADMIN_STATION_CLOSURE_DELETED'])
        assert.ok(auditActions.includes(action),action);
      const metadataAudit=await owner.query(`SELECT before_data,after_data FROM audit_logs
        WHERE action='ADMIN_CHARGER_METADATA_UPDATED' AND resource_id=$1
        ORDER BY occurred_at DESC LIMIT 1`,[chargerId]);
      assert.equal(metadataAudit.rows[0].before_data.manufacturer,null);
      assert.equal(metadataAudit.rows[0].after_data.manufacturer,'ABB');
      const specAudit=(await owner.query(`SELECT before_data,after_data FROM audit_logs
        WHERE action='ADMIN_CONNECTOR_SPEC_UPDATED' AND resource_id=$1
        AND before_data->>'maxPowerKw'='120.0000'
        ORDER BY occurred_at ASC LIMIT 1`,[connectorId])).rows[0];
      assert.equal(specAudit.before_data.maxPowerKw,'120.0000');
      assert.equal(specAudit.after_data.maxPowerKw,'125.5000');
      const hourAudit=(await owner.query(`SELECT before_data,after_data FROM audit_logs
        WHERE action='ORG_STATION_HOURS' AND resource_id=$1
        AND before_data <> '{}'::jsonb ORDER BY occurred_at DESC LIMIT 1`,
      [stationId])).rows[0];
      assert.ok(hourAudit.before_data.opensAt);
      assert.ok(hourAudit.after_data.opensAt===null ||
        typeof hourAudit.after_data.opensAt==='string');
      const closureAudit=(await owner.query(`SELECT before_data,after_data FROM audit_logs
        WHERE action='ORG_STATION_CLOSURE_UPDATED' AND resource_id=$1
        AND after_data->>'reason'='Maintenance'
        ORDER BY occurred_at ASC LIMIT 1`,[closureId])).rows[0];
      assert.equal(closureAudit.before_data.reason,null);
      assert.equal(closureAudit.after_data.reason,'Maintenance');
      assert.equal((await call('PATCH','/billing-settings',tokens.manager,
        {chargingRatePerKwh:'20'})).statusCode,403);
      const billingBefore=await prisma.withRlsContext({userId:ownerId,organizationId:org},
        tx=>organizationBillingSettings(tx,org));
      assert.equal((await call('PATCH','/billing-settings',tokens.owner,
        {deferredBillingEnabled:false})).statusCode,400);
      const changedBilling=await call('PATCH','/billing-settings',tokens.owner,
        {chargingRatePerKwh:'26.123456'});
      assert.equal(changedBilling.statusCode,200);
      assert.ok(changedBilling.json().data.reservationRequiredSource);
      const adminBilling=await adminCall('GET',`/organizations/${org}/billing-settings`,tokens.admin);
      assert.equal(adminBilling.statusCode,200);
      assert.equal(adminBilling.json().data.reservationRequiredSource,
        changedBilling.json().data.reservationRequiredSource);
      assert.equal((await adminCall('GET','/platform-settings?status=ACTIVE',
        tokens.admin)).statusCode,400);
      assert.equal((await adminCall('GET','/chargers?status=ACTIVE',
        tokens.admin)).statusCode,400);
      assert.equal((await call('PATCH','/billing-settings',tokens.owner,
        {reservationRequired:true,reservationEnabled:false})).statusCode,400);
      const billing=await prisma.withRlsContext({userId:ownerId,organizationId:org},
        tx=>organizationBillingSettings(tx,org));
      assert.equal(billing.chargingRatePerKwh?.toFixed(6),'26.123456');
      assert.equal(billing.chargingRateSource,'ORGANIZATION');
      assert.equal(billing.deferredBillingEnabled,billingBefore.deferredBillingEnabled);
      assert.equal(billing.billingSource,billingBefore.billingSource);
      const billingAudit=await owner.query(`SELECT before_data,after_data FROM audit_logs
        WHERE action='ORG_BILLING_SETTINGS_UPDATED' AND organization_id=$1
        ORDER BY occurred_at DESC LIMIT 1`,[org]);
      assert.equal(billingAudit.rows.length,1);
      assert.ok(billingAudit.rows[0].before_data.billingSource);
      assert.ok(billingAudit.rows[0].after_data.changedFields.length>0);
      assert.equal(billingAudit.rows[0].after_data.chargingRatePerKwh,'26.123456');
      const tariff=await call('POST','/tariffs',tokens.manager,
        {name:'Energy',pricePerKwh:'28.123456'});
      assert.equal(tariff.statusCode,201,tariff.body);
      const tariffId=tariff.json().data.id as string;
      assert.equal((await call('POST','/tariff-assignments',tokens.manager,
        {stationId,tariffId,validFrom:'2028-01-01T10:00:00'})).statusCode,400);
      assert.equal((await call('GET',
        '/reports/charging?from=2028-01-01T10%3A00%3A00',tokens.manager)).statusCode,400);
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
      const successorAudit=(await owner.query(`SELECT before_data,after_data FROM audit_logs
        WHERE action='ORG_TARIFF_UPDATED' AND resource_id=$1`,
      [successor.json().data.id])).rows[0];
      assert.equal(successorAudit.before_data.pricePerKwh,'28.123456');
      assert.equal(successorAudit.after_data.pricePerKwh,'29.123456');
      assert.equal((await call('PATCH',`/tariffs/${tariffId}/status`,tokens.manager,
        {status:'INACTIVE'})).statusCode,200);
      assert.equal((await call('PATCH',`/tariff-assignments/${assignmentId}`,tokens.manager,
        {priority:5})).statusCode,200);
      const policy={enabled:true,feeMode:'FREE',reservationFee:'0',currency:'PKR',
        slotMinutes:30,maxDurationMinutes:60,maxAdvanceDays:30,
        cancellationCutoffMinutes:10,gracePeriodMinutes:5,noShowBehavior:'EXPIRE',
        lateCancellationFee:'0',noShowFee:'0'};
      assert.equal((await call('PATCH','/reservation-policy',tokens.manager,
        {...policy,maxAdvanceDays:0})).statusCode,400);
      assert.equal((await call('PATCH','/reservation-policy',tokens.manager,
        {...policy,maxAdvanceDays:1})).statusCode,200);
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
            ${removableStart.toISOString()}::timestamptz,
            ${removableEnd.toISOString()}::timestamptz)`));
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
      const platformSettingsId:unknown=(await owner.query(`SELECT id FROM platform_settings
        WHERE country_code='PK' AND currency='PKR'`)).rows[0]?.id;
      if(typeof platformSettingsId!=='string')
        throw new Error('Platform settings fixture missing');
      assert.equal((await owner.query(`SELECT max_unpaid_charging_sessions AS limit
        FROM platform_settings WHERE id=$1`,[platformSettingsId])).rows[0]?.limit,2);
      const platformChanged=await adminCall('PATCH',
        `/platform-settings/${platformSettingsId}`,tokens.admin,
        {chargingRatePerKwh:'27.000000',maxUnpaidChargingSessions:3});
      assert.equal(platformChanged.statusCode,200,platformChanged.body);
      assert.equal((await adminCall('GET',`/platform-settings/${platformSettingsId}`,
        tokens.admin)).json().data.maxUnpaidChargingSessions,3);
      const platformAudit=(await owner.query(`SELECT before_data,after_data
        FROM audit_logs WHERE action='ADMIN_PLATFORM_SETTINGS_UPDATED'
        AND resource_id=$1 ORDER BY occurred_at DESC LIMIT 1`,
      [platformSettingsId])).rows[0];
      assert.equal(platformAudit.before_data.chargingRatePerKwh,'25');
      assert.equal(platformAudit.after_data.chargingRatePerKwh,'27');
      assert.equal(platformAudit.before_data.maxUnpaidChargingSessions,2);
      assert.equal(platformAudit.after_data.maxUnpaidChargingSessions,3);
      await owner.query(`DELETE FROM role_permissions rp USING roles r,permissions p
        WHERE rp.role_id=r.id AND rp.permission_id=p.id AND r.organization_id=$1
          AND r.key='MANAGER' AND p.key='org.stations.manage'`,[org]);
      assert.equal((await call('POST','/stations',tokens.manager,
        {...stationBody,slug:`revoked-${tag}`})).statusCode,403);
      await owner.query(`UPDATE users SET status='SUSPENDED' WHERE id=$1`,[manager]);
      assert.equal((await call('GET','/stations',tokens.manager)).statusCode,401);
      await owner.query(`UPDATE organizations SET status='SUSPENDED' WHERE id=$1`,[org]);
      assert.equal((await call('GET','/stations',tokens.owner)).statusCode,403);
      const sole=id(),replacement=id(),raceA=id(),raceB=id(),ordinary=id();
      const soleOrg=id(),raceOrg=id();
      await owner.query(`INSERT INTO users(id,first_name,email,status,email_verified_at)
        VALUES($1,'Sole','sole-'||$6||'@example.test','ACTIVE',now()),
          ($2,'Replacement','replacement-'||$6||'@example.test','SUSPENDED',now()),
          ($3,'Race A','race-a-'||$6||'@example.test','ACTIVE',now()),
          ($4,'Race B','race-b-'||$6||'@example.test','ACTIVE',now()),
          ($5,'Ordinary','ordinary-'||$6||'@example.test','ACTIVE',now())`,
      [sole,replacement,raceA,raceB,ordinary,tag]);
      await owner.query(`INSERT INTO organizations(id,name,slug,country_code,
        default_currency,default_timezone,status) VALUES
        ($1,'Closure sole','closure-sole-'||$3,'PK','PKR','Asia/Karachi','ACTIVE'),
        ($2,'Closure race','closure-race-'||$3,'PK','PKR','Asia/Karachi','ACTIVE')`,
      [soleOrg,raceOrg,tag]);
      await admin.assignFirstOwner(adminId,soleOrg,sole);
      await admin.assignFirstOwner(adminId,raceOrg,raceA);
      const closureService=new UsersService(prisma);
      await assert.rejects(closureService.requestClosure(sole),
        {code:'LAST_ORGANIZATION_OWNER'});
      const soleRole=(await owner.query(`SELECT id FROM roles WHERE organization_id=$1
        AND key='OWNER'`,[soleOrg])).rows[0].id as string;
      await owner.query(`INSERT INTO organization_members(id,organization_id,user_id,
        role_id,status,access_scope) VALUES($1,$2,$3,$4,'ACTIVE','ALL_STATIONS')`,
      [id(),soleOrg,replacement,soleRole]);
      await assert.rejects(closureService.requestClosure(sole),
        {code:'LAST_ORGANIZATION_OWNER'});
      await owner.query("UPDATE users SET status='ACTIVE' WHERE id=$1",[replacement]);
      await closureService.requestClosure(sole);
      await closureService.requestClosure(ordinary);
      const raceRole=(await owner.query(`SELECT id FROM roles WHERE organization_id=$1
        AND key='OWNER'`,[raceOrg])).rows[0].id as string;
      await owner.query(`INSERT INTO organization_members(id,organization_id,user_id,
        role_id,status,access_scope) VALUES($1,$2,$3,$4,'ACTIVE','ALL_STATIONS')`,
      [id(),raceOrg,raceB,raceRole]);
      const closureRace=await Promise.allSettled([
        closureService.requestClosure(raceA),closureService.requestClosure(raceB)]);
      assert.equal(closureRace.filter(result=>result.status==='fulfilled').length,1);
      assert.equal(closureRace.filter(result=>result.status==='rejected' &&
        result.reason instanceof ApiException &&
        result.reason.code==='LAST_ORGANIZATION_OWNER').length,1);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM organization_members m
        JOIN users u ON u.id=m.user_id JOIN roles r ON r.id=m.role_id
        WHERE m.organization_id=$1 AND m.status='ACTIVE' AND u.status='ACTIVE'
          AND r.key='OWNER'`,[raceOrg])).rows[0].n,1);
      const firstOwnerOrg=id(),closingUser=id();
      await owner.query(`INSERT INTO users(id,first_name,email,status,email_verified_at)
        VALUES($1,'Closing','closing-'||$2||'@example.test','ACTIVE',now())`,
      [closingUser,tag]);
      await owner.query(`INSERT INTO organizations(id,name,slug,country_code,
        default_currency,default_timezone,status)
        VALUES($1,'First owner race','first-owner-race-'||$2,
          'PK','PKR','Asia/Karachi','ACTIVE')`,[firstOwnerOrg,tag]);
      const closing=new pg.Client({connectionString:ownerUrl});
      await closing.connect();
      try{
        await closing.query('BEGIN');
        await closing.query(`SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE`,
          [closingUser]);
        await closing.query(`UPDATE users SET status='CLOSED' WHERE id=$1`,
          [closingUser]);
        const assignment=admin.assignFirstOwner(adminId,firstOwnerOrg,closingUser);
        let waiting=false;
        for(let attempt=0;attempt<50&&!waiting;attempt++){
          const pending=await owner.query(`SELECT count(*)::int AS n
            FROM pg_stat_activity a JOIN pg_locks l ON l.pid=a.pid
            WHERE a.datname=current_database() AND a.wait_event_type='Lock'
              AND NOT l.granted AND a.query LIKE '%FOR SHARE%'`);
          waiting=pending.rows[0].n>=1;
          if(!waiting)await new Promise(resolve=>setTimeout(resolve,100));
        }
        assert.ok(waiting,
          'first-owner assignment must wait for the account closure user lock');
        await closing.query('COMMIT');
        await assert.rejects(assignment,{code:'VERIFIED_USER_REQUIRED'});
      }finally{
        await closing.query('ROLLBACK');
        await closing.end();
      }
      assert.equal((await owner.query(`SELECT count(*)::int AS n
        FROM organization_members WHERE organization_id=$1`,[firstOwnerOrg])).rows[0].n,0);
      console.log('PASS account closure protects sole, suspended-replacement and concurrent owners');
    }finally{await app.close();}
  }finally{await prisma.onApplicationShutdown();await owner.end();}
});
