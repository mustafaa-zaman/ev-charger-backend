import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { Test } from '@nestjs/testing';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { SessionTokenService } from '../src/modules/auth/session-tokens.js';
import { RejectNulPipe } from '../src/common/reject-nul.pipe.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { AdminConfigurationService } from '../src/modules/admin/admin-configuration.service.js';
import { StationClosureService } from '../src/modules/admin/station-closure.service.js';
import { ChargerHardwareService } from '../src/modules/admin/charger-hardware.service.js';
import { OrganizationsReadService } from '../src/modules/organizations/organizations-read.service.js';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
if (!ownerUrl || !appUrl || new URL(ownerUrl).hostname !== '127.0.0.1' ||
  new URL(ownerUrl).pathname !== '/ev_organization_test' ||
  new URL(appUrl).pathname !== '/ev_organization_test')
  throw new Error('Organization tests require only the disposable ev_organization_test database');
const id = () => randomUUID();
const list = { page: 1, limit: 20 };

test('organization roles, RLS, station scope, finance and concurrent revocation', async () => {
  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  const prisma = new PrismaService();
  const adminService = new AdminConfigurationService(prisma,
    new StationClosureService(prisma),new ChargerHardwareService(prisma));
  const reads = new OrganizationsReadService(prisma);
  const admin = id(), userA = id(), userB = id(), manager = id(), operator = id(), customer = id();
  const platformRole = id(), orgA = id(), orgB = id(), orgC = id(), stationA = id(), stationA2 = id();
  const stationB = id(), deviceA = id(), deviceA2 = id(), deviceB = id();
  const evseA = id(), connectorA = id(), sessionA = id();
  const invoiceA = id(), tariffA = id(), elementA = id(), reservationA = id();
  try {
    await owner.query(`INSERT INTO users(id,first_name,email,status,email_verified_at) VALUES
      ($1,'Admin','org-admin@example.test','ACTIVE',now()),
      ($2,'Owner A','org-owner-a@example.test','ACTIVE',now()),
      ($3,'Owner B','org-owner-b@example.test','ACTIVE',now()),
      ($4,'Manager','org-manager@example.test','ACTIVE',now()),
      ($5,'Operator','org-operator@example.test','ACTIVE',now()),
      ($6,'Customer','org-customer@example.test','ACTIVE',now())`,
    [admin, userA, userB, manager, operator, customer]);
    await owner.query(`INSERT INTO roles(id,key,name,scope,is_system) VALUES
      ($1,'SUPER_ADMIN','Super Admin','PLATFORM',true)`, [platformRole]);
    await owner.query(`INSERT INTO user_platform_roles(user_id,role_id) VALUES($1,$2)`,
      [admin, platformRole]);
    await owner.query(`INSERT INTO organizations(id,name,slug,country_code,default_currency,
      default_timezone,status) VALUES
      ($1,'Org A','org-phase1-a','PK','PKR','Asia/Karachi','ACTIVE'),
      ($2,'Org B','org-phase1-b','PK','PKR','Asia/Karachi','ACTIVE'),
      ($3,'Org C','org-phase1-c','PK','PKR','Asia/Karachi','ACTIVE')`, [orgA, orgB, orgC]);
    await owner.query(`INSERT INTO organization_settings(id,organization_id,
      public_station_listing) VALUES($1,$2,false)`, [id(), orgA]);
    await owner.query(`INSERT INTO platform_settings(id,country_code,currency,
      charging_rate_per_kwh,tax_rate) VALUES($1,'PK','PKR',25.000000,0.1500)
      ON CONFLICT (country_code,currency) DO UPDATE SET
        charging_rate_per_kwh=EXCLUDED.charging_rate_per_kwh,
        tax_rate=EXCLUDED.tax_rate`, [id()]);
    const firstA = await adminService.assignFirstOwner(admin, orgA, userA);
    await adminService.assignFirstOwner(admin, orgB, userB);
    assert.equal(firstA.role, 'OWNER');
    await assert.rejects(adminService.assignFirstOwner(admin, orgA, operator),
      /First owner already assigned/);
    const roles = await owner.query(`SELECT id,key FROM roles WHERE organization_id=$1`, [orgA]);
    const managerRole = roles.rows.find(r => r.key === 'MANAGER')?.id;
    const operatorRole = roles.rows.find(r => r.key === 'OPERATOR')?.id;
    assert.ok(managerRole && operatorRole);
    await owner.query(`INSERT INTO organization_members(id,organization_id,user_id,role_id,
      status,access_scope) VALUES($1,$2,$3,$4,'ACTIVE','ALL_STATIONS')`,
    [id(), orgA, manager, managerRole]);
    const member = id();
    await owner.query(`INSERT INTO organization_members(id,organization_id,user_id,role_id,
      status,access_scope) VALUES($1,$2,$3,$4,'ACTIVE','ASSIGNED_STATIONS')`,
    [member, orgA, operator, operatorRole]);
    for (const [sid, org, slug] of [
      [stationA, orgA, 'phase1-a'], [stationA2, orgA, 'phase1-a2'],
      [stationB, orgB, 'phase1-b'],
    ]) await owner.query(`INSERT INTO stations(id,organization_id,name,slug,
      address_line_1,city,country_code,latitude,longitude,timezone,status,opening_type)
      VALUES($1,$2,$3,$3,'Road','Lahore','PK',31.5,74.3,'Asia/Karachi','ACTIVE','24_HOURS')`,
    [sid, org, slug]);
    await owner.query(`INSERT INTO station_staff_assignments(id,organization_id,station_id,
      organization_member_id) VALUES($1,$2,$3,$4)`, [id(), orgA, stationA, member]);
    await owner.query(`INSERT INTO station_operating_hours(id,station_id,day_of_week,
      opens_at,closes_at,is_closed) VALUES($1,$2,1,'09:00','18:00',false)`,
      [id(),stationA]);
    await owner.query(`INSERT INTO tariffs(id,organization_id,name,currency,tariff_type,
      status) VALUES($1,$2,'Test tariff','PKR','STANDARD','ACTIVE')`, [tariffA,orgA]);
    await owner.query(`INSERT INTO tariff_elements(id,tariff_id,sequence,restrictions)
      VALUES($1,$2,1,'{}')`, [elementA,tariffA]);
    await owner.query(`INSERT INTO tariff_price_components(id,tariff_element_id,
      component_type,price_per_unit,step_size,unit)
      VALUES($1,$2,'ENERGY',25,1,'KWH')`, [id(),elementA]);
    await owner.query(`INSERT INTO tariff_assignments(id,organization_id,tariff_id,
      station_id,priority) VALUES($1,$2,$3,$4,1)`, [id(),orgA,tariffA,stationA]);
    await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,
      protocol_version,charge_point_identity,connection_status) VALUES
      ($1,$2,$3,'1.6J','phase1-test-device','DISCONNECTED')`, [deviceA,orgA,stationA]);
    await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,
      protocol_version,charge_point_identity,connection_status) VALUES
      ($1,$2,$3,'1.6J','phase1-test-device-2','DISCONNECTED'),
      ($4,$5,$6,'1.6J','phase1-test-device-b','DISCONNECTED')`,
    [deviceA2,orgA,stationA2,deviceB,orgB,stationB]);
    await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,
      evse_uid,status) VALUES($1,$2,$3,$4,'1','AVAILABLE')`, [evseA,orgA,stationA,deviceA]);
    await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,
      evse_id,connector_number,connector_standard,power_type,current_status)
      VALUES($1,$2,$3,$4,$5,1,'TYPE2','AC_1_PHASE','AVAILABLE')`,
    [connectorA,orgA,stationA,deviceA,evseA]);
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,status,start_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP')`,
    [sessionA,orgA,customer,stationA,deviceA,evseA,connectorA]);
    await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,reservation_code,status,starts_at,ends_at,
      policy_snapshot,currency)
      VALUES($1,$2,$3,$4,$5,$6,'ORG-PHASE1-RES','CONFIRMED',
      now()+interval '1 day',now()+interval '1 day 1 hour','{}','PKR')`,
      [reservationA,orgA,customer,stationA,deviceA,evseA]);
    await owner.query(`INSERT INTO invoices(id,organization_id,user_id,charging_session_id,
      invoice_number,currency,subtotal,tax_total,grand_total,status,issued_at,billing_snapshot)
      VALUES($1,$2,$3,$4,'ORG-PHASE1-INV','PKR',100,15,115,'ISSUED',now(),'{}')`,
    [invoiceA,orgA,customer,sessionA]);
    await owner.query(`INSERT INTO invoice_items(id,invoice_id,description,item_type,
      quantity,unit_price,tax_rate,tax_amount,line_total)
      VALUES($1,$2,'Energy','ENERGY',1,100,0.1500,15,115)`,[id(),invoiceA]);
    const intent = id(), payment = id();
    await owner.query(`INSERT INTO payment_intents(id,user_id,organization_id,purpose,
      charging_session_id,amount,currency,status,idempotency_key)
      VALUES($1,$2,$3,'CHARGING',$4,20,'PKR','CAPTURED','org-phase1-settlement')`,
      [intent,customer,orgA,sessionA]);
    await owner.query(`INSERT INTO payments(id,payment_intent_id,user_id,provider,
      amount_captured,currency,status) VALUES($1,$2,$3,'test',20,'PKR','CAPTURED')`,
      [payment,intent,customer]);
    await owner.query(`INSERT INTO invoice_settlements(id,invoice_id,user_id,payment_id,
      amount_applied,currency,applied_at,idempotency_key)
      VALUES($1,$2,$3,$4,20,'PKR',now(),'org-phase1-settle')`,
      [id(),invoiceA,customer,payment]);
    await owner.query(`INSERT INTO credit_notes(id,invoice_id,credit_note_number,amount,
      currency,reason,issued_at) VALUES($1,$2,'ORG-PHASE1-CREDIT',10,'PKR',
      'Test credit',now())`, [id(),invoiceA]);

    assert.equal((await reads.profile(userA, orgA)).role, 'OWNER');
    assert.equal((await reads.billing(userA, orgA)).chargingRateSource, 'PLATFORM');
    assert.equal((await reads.billing(userA, orgA)).chargingRatePerKwh, '25.000000');
    assert.equal((await reads.stations(operator, orgA, list)).meta.total, 1);
    assert.equal((await reads.stations(userA, orgA, list)).meta.total, 2);
    assert.equal((await reads.stations(manager, orgA, list)).meta.total, 2);
    assert.equal((await reads.chargers(operator, orgA, list)).meta.total, 1);
    assert.equal((await reads.chargers(manager, orgA, list)).meta.total, 2);
    assert.equal((await reads.tariffs(operator, orgA, list)).meta.total, 1);
    assert.equal((await reads.tariff(operator, orgA, tariffA)).elements.length, 1);
    assert.equal((await reads.station(operator, orgA, stationA)).hours.length, 1);
    assert.equal((await reads.reportRevenue(userA, orgA, {}))[0]?.outstanding, '85.000000');
    assert.equal((await reads.dashboard(userA, orgA)).finance?.[0]?.outstanding, '85.000000');
    assert.equal((await reads.dashboard(manager, orgA)).finance, null);
    assert.equal((await reads.dashboard(operator, orgA)).finance, null);
    assert.equal((await reads.billing(manager, orgA)).chargingRateSource, 'PLATFORM');
    const managerPermissions = (await reads.roles(userA, orgA))
      .find(role => role.key === 'MANAGER')?.permissions;
    assert.ok(managerPermissions?.includes('org.billing.read'));
    assert.equal(managerPermissions?.includes('org.invoices.read'), false);
    assert.equal(managerPermissions?.includes('org.reports.finance.read'), false);
    assert.equal((await reads.invoice(userA, orgA, invoiceA)).grandTotal, '115.000000');
    assert.equal((await reads.invoice(userA, orgA, invoiceA)).collected, '20.000000');
    await assert.rejects(reads.billing(operator, orgA), /Organization access denied/);
    await assert.rejects(reads.invoice(manager, orgA, invoiceA), /Organization access denied/);
    await assert.rejects(reads.reportRevenue(manager, orgA, {}), /Organization access denied/);
    await assert.rejects(reads.stations(manager, orgB, list), /Organization access denied/);
    await assert.rejects(reads.stations(userA, orgB, list), /Organization access denied/);
    await assert.rejects(reads.station(operator, orgA, stationA2), /Record not found/);
    await assert.rejects(reads.station(userA, orgA, stationB), /Record not found/);
    await assert.rejects(reads.chargerStatus(operator, orgA, deviceA2), /Record not found/);
    await assert.rejects(reads.chargerStatus(userA, orgA, deviceB), /Record not found/);
    await assert.rejects(reads.invoice(userB, orgB, invoiceA), /Record not found/);
    await assert.rejects(reads.reportRevenue(operator, orgA, {}), /Organization access denied/);
    const now = new Date();
    await owner.query(`UPDATE charging_devices SET connection_status='CONNECTED',
      last_heartbeat_at=$2 WHERE id=$1`, [deviceA, new Date(now.getTime() - 6 * 60_000)]);
    await owner.query(`UPDATE connectors SET last_status_at=$2 WHERE id=$1`, [connectorA, now]);
    assert.equal((await reads.chargers(userA, orgA, list)).data.find(r => r.id === deviceA)?.connectionStatus,
      'UNKNOWN');
    let status = await reads.chargerStatus(userA, orgA, deviceA);
    assert.equal(status.connectionStatus, 'UNKNOWN');
    assert.equal(status.evses[0]?.status, 'UNKNOWN');
    assert.equal(status.evses[0]?.connectors[0]?.status, 'UNKNOWN');
    await owner.query(`UPDATE charging_devices SET last_heartbeat_at=now() WHERE id=$1`, [deviceA]);
    await owner.query(`UPDATE connectors SET last_status_at=now()-interval '6 minutes' WHERE id=$1`,
      [connectorA]);
    status = await reads.chargerStatus(userA, orgA, deviceA);
    assert.equal(status.connectionStatus, 'CONNECTED');
    assert.equal(status.evses[0]?.status, 'AVAILABLE');
    assert.equal(status.evses[0]?.connectors[0]?.status, 'UNKNOWN');
    await owner.query(`UPDATE connectors SET last_status_at=now() WHERE id=$1`, [connectorA]);
    status = await reads.chargerStatus(userA, orgA, deviceA);
    assert.equal(status.evses[0]?.status, 'AVAILABLE');
    assert.equal(status.evses[0]?.connectors[0]?.status, 'AVAILABLE');
    await owner.query(`UPDATE charging_devices SET connection_status='DISCONNECTED' WHERE id=$1`, [deviceA]);
    status = await reads.chargerStatus(userA, orgA, deviceA);
    assert.equal(status.evses[0]?.status, 'UNKNOWN');
    assert.equal(status.evses[0]?.connectors[0]?.status, 'UNKNOWN');
    await assert.rejects(reads.reportRevenue(userA, orgA, { from: now.toISOString() }),
      /Invalid report time range/);
    await assert.rejects(reads.reportCharging(userA, orgA, { to: now.toISOString() }),
      /Invalid report time range/);
    await assert.rejects(reads.reportRevenue(userA, orgA, { from: '2025-01-01T00:00:00Z',
      to: '2026-02-01T00:00:00Z' }), /Invalid report time range/);
    assert.equal((await reads.reportRevenue(userA, orgA, {}))[0]?.outstanding, '85.000000');

    // Exercise the actual HTTP authentication guard, DTO validation and route scope.
    const { AppModule } = await import('../dist/app.module.js');
    const { HttpExceptionFilter } = await import('../dist/common/http-exception.filter.js');
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useGlobalPipes(new RejectNulPipe(), new ValidationPipe({ whitelist: true,
      forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    try {
      const signingKey = Buffer.from(process.env.AUTH_SIGNING_KEY_BASE64!, 'base64');
      const sessions = new SessionTokenService(prisma, signingKey);
      const ownerToken = (await sessions.issue(userA)).accessToken;
      const managerToken = (await sessions.issue(manager)).accessToken;
      const operatorToken = (await sessions.issue(operator)).accessToken;
      const call = (path: string, token?: string) => app.inject({ method: 'GET',
        url: `/api/v1/organizations/${path}`,
        headers: token ? { authorization: `Bearer ${token}` } : undefined });
      assert.equal((await call(`${orgA}/stations`)).statusCode, 401);
      const owned = await call(`${orgA}/stations`, ownerToken);
      assert.equal(owned.statusCode, 200, owned.body);
      assert.equal(owned.json().meta.total, 2);
      const assigned = await call(`${orgA}/stations`, operatorToken);
      assert.equal(assigned.statusCode, 200, assigned.body);
      assert.equal(assigned.json().meta.total, 1);
      assert.equal((await call(`${orgB}/stations`, ownerToken)).statusCode, 403);
      assert.equal((await call(`${orgA}/stations/${stationA2}`, operatorToken)).statusCode, 404);
      assert.equal((await call(`${orgA}/stations/${stationA}`, operatorToken)).statusCode, 200);
      assert.equal((await call(`${orgA}/stations/${stationA2}`, managerToken)).statusCode, 200);
      assert.equal((await call(`${orgB}/stations`, managerToken)).statusCode, 403);
      assert.equal((await call(`${orgA}/chargers/${deviceA2}/status`, operatorToken)).statusCode, 404);
      assert.equal((await call(`${orgA}/chargers/${deviceB}/status`, ownerToken)).statusCode, 404);
      const disconnected = await call(`${orgA}/chargers/${deviceA}/status`, ownerToken);
      assert.equal(disconnected.statusCode, 200, disconnected.body);
      assert.equal(disconnected.json().data.connectionStatus, 'UNKNOWN');
      assert.equal(disconnected.json().data.evses[0].status, 'UNKNOWN');
      assert.equal(disconnected.json().data.evses[0].connectors[0].status, 'UNKNOWN');
      assert.equal((await call(`${orgA}/billing-settings`, managerToken)).statusCode, 200);
      assert.equal((await call(`${orgA}/members`, managerToken)).statusCode, 200);
      assert.equal((await call(`${orgA}/reports/charging`, managerToken)).statusCode, 200);
      assert.equal((await call(`${orgA}/invoices`, managerToken)).statusCode, 403);
      assert.equal((await call(`${orgA}/reports/revenue`, managerToken)).statusCode, 403);
      assert.equal((await call(`${orgA}/tariffs/${tariffA}`, operatorToken)).statusCode, 200);
      assert.equal((await call(`${orgA}/reports/revenue`, operatorToken)).statusCode, 403);
      assert.equal((await call(`${orgA}/reports/revenue?from=${encodeURIComponent(new Date().toISOString())}`,
        ownerToken)).statusCode, 400);
      assert.equal((await call(`${orgA}/stations?limit=101`, ownerToken)).statusCode, 400);
      assert.equal((await call(`${orgA}/invoices/${invoiceA}`, ownerToken)).statusCode, 200);
      const sharedRoutes = [
        '', 'dashboard', 'stations', `stations/${stationA}`, 'chargers',
        `chargers/${deviceA}/status`, 'tariffs', `tariffs/${tariffA}`,
        'tariff-assignments', 'reservations', `reservations/${reservationA}`,
        'charging/sessions', `charging/sessions/${sessionA}`,
        'reports/charging', 'reports/stations',
      ];
      for (const route of sharedRoutes) {
        const path = `${orgA}${route ? `/${route}` : ''}`;
        assert.equal((await call(path, ownerToken)).statusCode, 200, `Owner ${route}`);
        assert.equal((await call(path, operatorToken)).statusCode, 200, `Operator ${route}`);
        assert.equal((await call(path.replace(orgA, orgB), ownerToken)).statusCode,
          403, `Cross-organization ${route}`);
      }
      for (const route of ['billing-settings', 'members', 'roles', 'invoices',
        `invoices/${invoiceA}`, 'reports/revenue']) {
        assert.equal((await call(`${orgA}/${route}`, ownerToken)).statusCode, 200,
          `Owner ${route}`);
        assert.equal((await call(`${orgA}/${route}`, operatorToken)).statusCode, 403,
          `Operator ${route}`);
        assert.equal((await call(`${orgB}/${route}`, ownerToken)).statusCode, 403,
          `Cross-organization ${route}`);
      }
      const adminToken = (await sessions.issue(admin)).accessToken;
      const reservationWindow=(await owner.query(`SELECT starts_at,ends_at
        FROM reservations WHERE id=$1`,[reservationA])).rows[0] as
        {starts_at:Date;ends_at:Date};
      // Use millisecond precision so HTTP ISO timestamps touch the stored boundary exactly.
      await owner.query('UPDATE reservations SET starts_at=$2,ends_at=$3 WHERE id=$1',
        [reservationA,reservationWindow.starts_at,reservationWindow.ends_at]);
      const closureRoutes=[
        {url:`/api/v1/organizations/${orgA}/stations/${stationA}/closures`,
          token:managerToken},
        {url:`/api/v1/admin/stations/${stationA}/closures`,token:adminToken},
      ];
      const postClosure=(url:string,token:string,startsAt:Date,endsAt:Date)=>
        app.inject({method:'POST',url,headers:{authorization:`Bearer ${token}`},
          payload:{startsAt:startsAt.toISOString(),endsAt:endsAt.toISOString()}});
      const closureCount=async()=>(await owner.query(`SELECT count(*)::int AS n
        FROM station_closures WHERE station_id=$1`,[stationA])).rows[0].n as number;
      for(const {url,token} of closureRoutes){
        for(const status of ['PENDING','CONFIRMED','ACTIVE']){
          await owner.query('UPDATE reservations SET status=$2 WHERE id=$1',
            [reservationA,status]);
          const before=await closureCount();
          const conflict=await postClosure(url,token,reservationWindow.starts_at,
            reservationWindow.ends_at);
          assert.equal(conflict.statusCode,409,`${status}: ${conflict.body}`);
          assert.equal(conflict.json().error.code,'CLOSURE_BOOKING_CONFLICT');
          assert.equal(conflict.json().message,
            'Resolve existing reservations before closing');
          assert.equal(await closureCount(),before,`${status} created a closure`);
        }
        for(const status of ['CANCELLED','EXPIRED','NO_SHOW']){
          await owner.query('UPDATE reservations SET status=$2 WHERE id=$1',
            [reservationA,status]);
          const allowed=await postClosure(url,token,reservationWindow.starts_at,
            reservationWindow.ends_at);
          assert.equal(allowed.statusCode,201,`${status}: ${allowed.body}`);
          if(status==='CANCELLED'){
            await owner.query('UPDATE reservations SET status=$2 WHERE id=$1',
              [reservationA,'PENDING']);
            const replay=await postClosure(url,token,reservationWindow.starts_at,
              reservationWindow.ends_at);
            assert.equal(replay.statusCode,409,replay.body);
            assert.equal(replay.json().error.code,'CLOSURE_BOOKING_CONFLICT');
            await owner.query('UPDATE reservations SET status=$2 WHERE id=$1',
              [reservationA,status]);
          }
          await owner.query('DELETE FROM station_closures WHERE id=$1',
            [allowed.json().data.id]);
        }
        await owner.query('UPDATE reservations SET status=$2 WHERE id=$1',
          [reservationA,'PENDING']);
        for(const [start,end] of [
          [new Date(reservationWindow.starts_at.getTime()-3600000),
            reservationWindow.starts_at],
          [reservationWindow.ends_at,
            new Date(reservationWindow.ends_at.getTime()+3600000)],
        ]){
          const boundary=await postClosure(url,token,start,end);
          assert.equal(boundary.statusCode,201,boundary.body);
          await owner.query('DELETE FROM station_closures WHERE id=$1',
            [boundary.json().data.id]);
        }
        const now=new Date();
        const immediate=await postClosure(url,token,now,
          new Date(now.getTime()+1800000));
        assert.equal(immediate.statusCode,201,immediate.body);
        await owner.query('DELETE FROM station_closures WHERE id=$1',
          [immediate.json().data.id]);
      }
      await owner.query('UPDATE reservations SET status=$2 WHERE id=$1',
        [reservationA,'CONFIRMED']);
      const financeBefore=(await owner.query(`SELECT
        (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=$1) AS settlements,
        (SELECT count(*)::int FROM wallet_transactions WHERE user_id=$2) AS wallet_tx,
        (SELECT count(*)::int FROM refunds WHERE payment_id=$3) AS refunds`,
      [invoiceA,customer,payment])).rows[0];
      const adminGet=(path:string,token:string)=>app.inject({method:'GET',
        url:`/api/v1/admin${path}`,headers:{authorization:`Bearer ${token}`}});
      const invoiceDetail=await adminGet(`/invoices/${invoiceA}`,adminToken);
      assert.equal(invoiceDetail.statusCode,200,invoiceDetail.body);
      assert.equal(invoiceDetail.json().data.organizationId,orgA);
      assert.equal(invoiceDetail.json().data.subtotal,'100.000000');
      assert.equal(invoiceDetail.json().data.taxTotal,'15.000000');
      assert.equal(invoiceDetail.json().data.outstandingAmount,'85.000000');
      assert.equal(invoiceDetail.json().data.items.length,1);
      assert.equal(invoiceDetail.json().data.settlements[0].paymentId,payment);
      assert.equal(invoiceDetail.json().data.creditNotes.length,1);
      const paymentDetail=await adminGet(`/payments/${payment}`,adminToken);
      assert.equal(paymentDetail.statusCode,200,paymentDetail.body);
      assert.equal(paymentDetail.json().data.paymentIntentId,intent);
      assert.equal(paymentDetail.json().data.amountCaptured,'20.000000');
      assert.deepEqual(paymentDetail.json().data.invoiceIds,[invoiceA]);
      assert.ok(!paymentDetail.body.includes('signature'));
      assert.equal((await adminGet(`/invoices/${invoiceA}`,managerToken)).statusCode,403);
      assert.equal((await adminGet(`/payments/${payment}`,operatorToken)).statusCode,403);
      assert.equal((await adminGet(`/invoices/${id()}`,adminToken)).statusCode,404);
      const financeAfter=(await owner.query(`SELECT
        (SELECT count(*)::int FROM invoice_settlements WHERE invoice_id=$1) AS settlements,
        (SELECT count(*)::int FROM wallet_transactions WHERE user_id=$2) AS wallet_tx,
        (SELECT count(*)::int FROM refunds WHERE payment_id=$3) AS refunds`,
      [invoiceA,customer,payment])).rows[0];
      assert.deepEqual(financeAfter,financeBefore);
      const firstOwner = await app.inject({ method: 'POST',
        url: `/api/v1/admin/organizations/${orgC}/owner`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { userId: customer } });
      assert.equal(firstOwner.statusCode, 201, firstOwner.body);
      assert.equal((await app.inject({ method: 'POST',
        url: `/api/v1/admin/organizations/${orgC}/owner`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { userId: operator } })).statusCode, 409);
      const firstOwnerAudit = await owner.query(`SELECT count(*)::int AS n FROM audit_logs
        WHERE action='ADMIN_ORGANIZATION_FIRST_OWNER_ASSIGNED' AND organization_id=$1`, [orgC]);
      assert.equal(firstOwnerAudit.rows[0]?.n, 1);
    } finally { await app.close(); }

    // The access transaction holds membership/role rows through the read. A
    // concurrent revocation must wait, then the next request must fail closed.
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const observed = new Promise<void>(resolve => { entered = resolve; });
    const inFlight = prisma.withOrganizationTransaction(operator, orgA,
      'org.stations.read', async () => { entered(); await gate; return true; });
    await observed;
    const revoker = new pg.Client({ connectionString: ownerUrl });
    await revoker.connect();
    try {
      let finished = false;
      const revocation = revoker.query(`UPDATE organization_members SET status='REVOKED'
        WHERE id=$1`, [member]).then(() => { finished = true; });
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(finished, false);
      release();
      assert.equal(await inFlight, true);
      await revocation;
      assert.equal(finished, true);
      await assert.rejects(reads.stations(operator, orgA, list),
        /Organization access denied/);
      let releaseGrant!: () => void;
      let grantEntered!: () => void;
      const grantGate = new Promise<void>(resolve => { releaseGrant = resolve; });
      const grantObserved = new Promise<void>(resolve => { grantEntered = resolve; });
      const grantedRead = prisma.withOrganizationTransaction(userA, orgA,
        'org.billing.read', async () => { grantEntered(); await grantGate; return true; });
      await grantObserved;
      let permissionRevoked = false;
      const revokePermission = revoker.query(`DELETE FROM role_permissions rp
        USING roles r, permissions p WHERE rp.role_id=r.id AND rp.permission_id=p.id
          AND r.organization_id=$1 AND r.key='OWNER' AND p.key='org.billing.read'`,
      [orgA]).then(() => { permissionRevoked = true; });
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(permissionRevoked, false);
      releaseGrant();
      assert.equal(await grantedRead, true);
      await revokePermission;
      await assert.rejects(reads.billing(userA, orgA), /Organization access denied/);
      await revoker.query(`DELETE FROM role_permissions rp
        USING roles r, permissions p WHERE rp.role_id=r.id AND rp.permission_id=p.id
          AND r.organization_id=$1 AND r.key='OWNER' AND p.key='org.reports.finance.read'`, [orgA]);
      assert.equal((await reads.dashboard(userA, orgA)).finance, null);
      assert.equal((await reads.dashboard(manager, orgA)).finance, null);
      await assert.rejects(reads.reportRevenue(userA, orgA, {}), /Organization access denied/);
      await owner.query(`UPDATE organizations SET status='SUSPENDED' WHERE id=$1`, [orgB]);
      await assert.rejects(reads.profile(userB, orgB), /Organization access denied/);
    } finally { await revoker.end(); }
  } finally { await prisma.onApplicationShutdown(); await owner.end(); }
});
