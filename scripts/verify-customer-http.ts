// Disposable, freshly migrated database only. All fixtures are explicitly synthetic.
import 'dotenv/config';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { Test } from '@nestjs/testing';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
if (process.env.DB_VERIFY_DATABASE !== 'ev_charger_customer_verify') throw new Error('Use disposable customer verification database');
const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl = new URL(process.env.DATABASE_URL!);
ownerUrl.pathname = appUrl.pathname = '/ev_charger_customer_verify';
const owner = new pg.Client({ connectionString: ownerUrl.toString() });
await owner.connect();
await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
await owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ev_charger_app');
const id = () => randomUUID();
const u1=id(),u2=id(),org=id(),blockedOrg=id(),hiddenOrg=id();
const near=id(),far=id(),privateStation=id(),blockedStation=id(),hiddenStation=id();
const d1=id(),d2=id(),e1=id(),e2=id(),c1=id(),c2=id(),tariff=id(),element=id(),assignment=id();
const expiredTariff=id(),expiredElement=id(),expiredAssignment=id();
await owner.query(`INSERT INTO users(id,first_name,email,status) VALUES ($1,'Customer One','customer-one@example.test','ACTIVE'),($2,'Customer Two','customer-two@example.test','ACTIVE')`,[u1,u2]);
for (const [oid,slug,status] of [[org,'customer-active','ACTIVE'],[blockedOrg,'customer-suspended','SUSPENDED'],[hiddenOrg,'customer-unlisted','ACTIVE']]) {
  await owner.query(`INSERT INTO organizations(id,name,slug,country_code,default_currency,default_timezone,status)
    VALUES ($1,$2,$2,'IN','INR','Asia/Kolkata',$3)`,[oid,slug,status]);
}
await owner.query('INSERT INTO organization_settings(id,organization_id,public_station_listing) VALUES ($1,$2,false)',[id(),hiddenOrg]);
for (const [sid,oid,name,city,lat,lon,isPublic] of [
  [near,org,'Delhi Public','Delhi',28.6,77.2,true],[far,org,'Mumbai Public','Mumbai',19.1,72.9,true],
  [privateStation,org,'Delhi Private','Delhi',28.61,77.21,false],
  [blockedStation,blockedOrg,'Suspended Public','Delhi',28.62,77.22,true],
  [hiddenStation,hiddenOrg,'Unlisted Public','Delhi',28.63,77.23,true],
] as const) {
  await owner.query(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,country_code,latitude,longitude,timezone,status,opening_type,is_public)
    VALUES ($1,$2,$3,$4,'Test Street',$5,'IN',$6,$7,'Asia/Kolkata','ACTIVE','24_HOURS',$8)`,
    [sid,oid,name,name.toLowerCase().replaceAll(' ','-'),city,lat,lon,isPublic]);
}
await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,protocol_version,charge_point_identity,connection_status,last_heartbeat_at)
  VALUES ($1,$2,$3,'1.6J','fixture-fresh','CONNECTED',now()),($4,$2,$3,'1.6J','fixture-stale','CONNECTED',now()-interval '1 hour')`,[d1,org,near,d2]);
for (const [eid,did] of [[e1,d1],[e2,d2]]) await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,evse_uid,status)
  VALUES ($1,$2,$3,$4,$5,'AVAILABLE')`,[eid,org,near,did,eid]);
for (const [cid,did,eid] of [[c1,d1,e1],[c2,d2,e2]]) await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,evse_id,connector_number,connector_standard,power_type,max_power_kw,current_status,last_status_at)
  VALUES ($1,$2,$3,$4,$5,1,'CCS2','DC',50,'AVAILABLE',now())`,[cid,org,near,did,eid]);
await owner.query(`INSERT INTO tariffs(id,organization_id,name,currency,tariff_type,is_public,status)
  VALUES ($1,$2,'Fixture energy tariff','INR','STANDARD',true,'ACTIVE')`,[tariff,org]);
await owner.query(`INSERT INTO tariff_elements(id,tariff_id,sequence,restrictions) VALUES ($1,$2,1,'{}')`,[element,tariff]);
await owner.query(`INSERT INTO tariff_price_components(id,tariff_element_id,component_type,price_per_unit,step_size,unit)
  VALUES ($1,$2,'ENERGY',7.123456,1,'KWH')`,[id(),element]);
await owner.query(`INSERT INTO tariff_assignments(id,organization_id,tariff_id,station_id,priority)
  VALUES ($1,$2,$3,$4,1)`,[assignment,org,tariff,near]);
await owner.query(`INSERT INTO tariffs(id,organization_id,name,currency,tariff_type,is_public,status,valid_to)
  VALUES ($1,$2,'Expired fixture tariff','INR','STANDARD',true,'ACTIVE',now()-interval '1 day')`,[expiredTariff,org]);
await owner.query(`INSERT INTO tariff_elements(id,tariff_id,sequence,restrictions) VALUES ($1,$2,1,'{}')`,[expiredElement,expiredTariff]);
await owner.query(`INSERT INTO tariff_assignments(id,organization_id,tariff_id,station_id,priority)
  VALUES ($1,$2,$3,$4,2)`,[expiredAssignment,org,expiredTariff,near]);
process.env.DATABASE_URL = appUrl.toString();
process.env.AUTH_SIGNING_KEY_BASE64 = randomBytes(32).toString('base64');
const { AppModule } = await import('../dist/app.module.js');
const { PrismaService } = await import('../dist/database/prisma.service.js');
const { SessionTokenService } = await import('../dist/modules/auth/session-tokens.js');
const { HttpExceptionFilter } = await import('../dist/common/http-exception.filter.js');
const prisma = new PrismaService();
const sessions = new SessionTokenService(prisma, Buffer.from(process.env.AUTH_SIGNING_KEY_BASE64, 'base64'));
const t1 = (await sessions.issue(u1)).accessToken, t2 = (await sessions.issue(u2)).accessToken;
const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
app.setGlobalPrefix('api');
app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
app.useGlobalFilters(new HttpExceptionFilter());
await app.init(); await app.getHttpAdapter().getInstance().ready();
const call = (method: 'GET'|'POST'|'PATCH'|'DELETE', path: string, payload?: object, token?: string) =>
  app.inject({ method, url: `/api/v1${path}`, payload, headers: token ? { authorization: `Bearer ${token}` } : undefined });
try {
  const list = await call('GET','/stations');
  assert.equal(list.statusCode,200,list.body);
  assert.deepEqual(list.json().data.map((s: {id:string})=>s.id).sort(),[near,far].sort());
  assert.equal(list.json().meta.total,2);
  assert.equal((await call('GET',`/stations/${privateStation}`)).statusCode,404);
  assert.equal((await call('GET',`/stations/${blockedStation}`)).statusCode,404);
  assert.equal((await call('GET',`/stations/${hiddenStation}`)).statusCode,404);
  const nearby = await call('GET','/stations/nearby?latitude=28.6&longitude=77.2&radiusMeters=10000');
  assert.equal(nearby.statusCode,200,nearby.body);
  assert.deepEqual(nearby.json().data.map((s:{id:string})=>s.id),[near]);
  assert.ok(nearby.json().data[0].distanceMeters < 1);
  assert.equal((await call('GET','/stations/nearby?latitude=91&longitude=77.2')).statusCode,400);
  assert.equal((await call('GET','/stations?q=Delhi&connectorStandard=CCS2&minPowerKw=40')).json().meta.total,1);
  assert.equal((await call('GET','/stations?countryCode=US')).json().meta.total,0);
  assert.equal((await call('GET','/stations?page=2&limit=1&sortBy=name&sortOrder=desc')).json().meta.totalPages,2);
  assert.equal((await call('GET','/stations?limit=999')).statusCode,400);
  const detail = await call('GET',`/stations/${near}`);
  assert.equal(detail.statusCode,200,detail.body);
  assert.equal(detail.json().data.isFavorite,null);
  assert.equal(detail.json().data.organizationId,undefined);
  const chargers = await call('GET',`/stations/${near}/chargers`);
  assert.equal(chargers.statusCode,200,chargers.body);
  assert.equal(chargers.json().data.length,2);
  assert.equal(chargers.json().data.some((d:{connectionStatus:string})=>d.connectionStatus==='UNKNOWN'),true);
  assert.equal(chargers.json().data.flatMap((d:{evses:{connectors:{status:string}[]}[]})=>d.evses.flatMap(e=>e.connectors.map(c=>c.status))).includes('UNKNOWN'),true);
  assert.equal(chargers.body.includes('charge_point_identity'),false);
  const availability = await call('GET',`/stations/${near}/availability`);
  assert.equal(availability.json().data.available,1);
  assert.equal(availability.json().data.unknown,1);
  const tariffRead = await call('GET',`/stations/${near}/tariffs`);
  assert.equal(tariffRead.statusCode,200,tariffRead.body);
  assert.equal(tariffRead.json().data.length,1);
  assert.equal(tariffRead.json().data[0].tariff.currency,'INR');
  assert.equal(tariffRead.json().data[0].tariff.elements[0].components[0].pricePerUnit,'7.123456');
  assert.equal((await call('GET',`/stations/${privateStation}/tariffs`)).statusCode,404);
  assert.equal((await call('GET','/vehicles')).statusCode,401);
  assert.equal((await call('GET','/stations/favorites')).statusCode,401);
  assert.equal((await call('POST',`/stations/${near}/favorite`)).statusCode,401);
  const badVehicle = await call('POST','/vehicles',{ brand:'',model:'X' },t1);
  assert.equal(badVehicle.statusCode,400);
  const created = await call('POST','/vehicles',{ brand:'Fixture',model:'Car',batteryCapacityKwh:'50.125',
    connectors:[{connectorStandard:'CCS2',chargingType:'DC'}] },t1);
  assert.equal(created.statusCode,201,created.body);
  const vehicleId = created.json().data.id;
  assert.equal(created.json().data.batteryCapacityKwh,'50.125');
  assert.equal(created.json().data.connectors[0].connectorStandard,'CCS2');
  assert.equal((await call('GET',`/vehicles/${vehicleId}`,undefined,t2)).statusCode,404);
  assert.equal((await call('PATCH',`/vehicles/${vehicleId}`,{nickname:'Other'},t2)).statusCode,404);
  assert.equal((await call('DELETE',`/vehicles/${vehicleId}`,undefined,t2)).statusCode,404);
  const update = await call('PATCH',`/vehicles/${vehicleId}`,{nickname:'My EV'},t1);
  assert.equal(update.json().data.nickname,'My EV');
  assert.equal((await call('PATCH',`/vehicles/${vehicleId}/default`,{isDefault:true},t1)).json().data.isDefault,true);
  assert.equal((await call('GET','/vehicles?page=1&limit=10',undefined,t1)).json().meta.total,1);
  assert.equal((await call('POST',`/stations/${privateStation}/favorite`,undefined,t1)).statusCode,404);
  assert.equal((await call('POST',`/stations/${near}/favorite`,undefined,t1)).statusCode,201);
  assert.equal((await call('POST',`/stations/${near}/favorite`,undefined,t1)).statusCode,201);
  assert.equal((await call('GET','/stations/favorites',undefined,t1)).json().meta.total,1);
  assert.equal((await call('GET',`/stations/${near}`,undefined,t1)).json().data.isFavorite,true);
  assert.equal((await call('GET','/stations/favorites',undefined,t2)).json().meta.total,0);
  assert.equal((await call('DELETE',`/stations/${near}/favorite`,undefined,t1)).json().data.isFavorite,false);
  assert.equal((await call('DELETE',`/vehicles/${vehicleId}`,undefined,t1)).statusCode,200);
  assert.equal((await call('GET',`/vehicles/${vehicleId}`,undefined,t1)).statusCode,404);
  const openApi=SwaggerModule.createDocument(app,new DocumentBuilder().setTitle('Test').setVersion('1').addBearerAuth().build());
  assert.ok(openApi.paths['/api/v1/stations/nearby']?.get);
  assert.ok(openApi.paths['/api/v1/vehicles']?.post);
  const appRole = new pg.Client({ connectionString: appUrl.toString() });
  await appRole.connect();
  try {
    assert.equal(Number((await appRole.query('SELECT count(*) AS n FROM vehicles')).rows[0].n),0);
    assert.equal(Number((await appRole.query('SELECT count(*) AS n FROM user_favorite_stations')).rows[0].n),0);
    assert.equal(Number((await appRole.query('SELECT count(*) AS n FROM stations')).rows[0].n),2);
    assert.equal(Number((await appRole.query('SELECT count(*) AS n FROM organizations')).rows[0].n),0);
    assert.equal(Number((await appRole.query('SELECT count(*) AS n FROM tariff_assignments')).rows[0].n),1);
  } finally { await appRole.end(); }
  console.log('PASS: customer vehicles, public/private spatial discovery, freshness, tariffs, favorites, pagination and RLS');
} finally { await app.close(); await prisma.onModuleDestroy(); await owner.end(); }
