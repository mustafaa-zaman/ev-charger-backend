import 'dotenv/config';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import pg from 'pg';
import {Test} from '@nestjs/testing';
import {ValidationPipe,VersioningType} from '@nestjs/common';
import {FastifyAdapter,type NestFastifyApplication} from '@nestjs/platform-fastify';
import {Prisma} from '../src/generated/prisma/client.js';

if(!/^ev_charger_reservations_verify(?:_[a-z0-9]+)?$/.test(process.env.DB_VERIFY_DATABASE??''))
  throw new Error('Use disposable reservation verification database');
const ownerUrl=new URL(process.env.MIGRATION_DATABASE_URL!);
const appUrl=new URL(process.env.DATABASE_URL!);
ownerUrl.pathname=appUrl.pathname=`/${process.env.DB_VERIFY_DATABASE}`;
const owner=new pg.Client({connectionString:ownerUrl.toString()});
await owner.connect();
try{
  await owner.query('GRANT USAGE ON SCHEMA public TO ev_charger_app');
  await owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ev_charger_app');
  await owner.query('GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO ev_charger_app');
  process.env.DATABASE_URL=appUrl.toString();
  process.env.AUTH_SIGNING_KEY_BASE64=randomBytes(32).toString('base64');
  process.env.OTP_HASH_KEY_BASE64=randomBytes(32).toString('base64');
  process.env.OCPP_COMMAND_WORKER_ENABLED='true';
  process.env.OCPP_COMMAND_KEY_BASE64=randomBytes(32).toString('base64');
  const [{PrismaService},{ReservationsService},{OcppCommandOutbox},
    {WalletService},{ChargingService},{OcppAdmissionState},
    {AdminConfigurationService},{StationClosureService},{ChargerHardwareService},
    {hashChargerPassword}]=await Promise.all([
      import('../dist/database/prisma.service.js'),
      import('../dist/modules/reservations/reservations.service.js'),
      import('../dist/modules/ocpp/ocpp-command-outbox.service.js'),
      import('../dist/modules/wallet/wallet.service.js'),
      import('../dist/modules/charging/charging.service.js'),
      import('../dist/modules/ocpp/ocpp-admission-state.js'),
      import('../dist/modules/admin/admin-configuration.service.js'),
      import('../dist/modules/admin/station-closure.service.js'),
      import('../dist/modules/admin/charger-hardware.service.js'),
      import('../dist/modules/ocpp/charger-password.js'),
    ]);
  const prisma=new PrismaService();
  const admission=new OcppAdmissionState();
  try{
    const org=randomUUID(),user=randomUUID(),other=randomUUID(),
      manager=randomUUID(),admin=randomUUID();
    const stations=[randomUUID(),randomUUID()],devices=[randomUUID(),randomUUID()];
    const evses=[randomUUID(),randomUUID()],connectors=[randomUUID(),randomUUID()];
    const credentialIds:string[]=[];
    await owner.query(`INSERT INTO users(id,first_name,email,status) VALUES
      ($1,'Reservation Customer','reservation-one@example.test','ACTIVE'),
      ($2,'Second Customer','reservation-two@example.test','ACTIVE'),
      ($3,'Manager','reservation-manager@example.test','ACTIVE'),
      ($4,'Admin','reservation-admin@example.test','ACTIVE')`,
      [user,other,manager,admin]);
    await owner.query(`INSERT INTO organizations(
      id,name,slug,country_code,default_currency,default_timezone,status)
      VALUES($1,'Reservations Fixture','reservations-fixture','IN','INR','Asia/Kolkata','ACTIVE')`,[org]);
    const cpoRole=randomUUID();
    await owner.query(`INSERT INTO roles(id,organization_id,key,name,scope,is_system)
      VALUES($1,$2,'OWNER','Owner','ORGANIZATION',true)`,[cpoRole,org]);
    await owner.query(`INSERT INTO role_permissions(role_id,permission_id)
      SELECT $1,id FROM permissions WHERE key='org.stations.manage'`,[cpoRole]);
    await owner.query(`INSERT INTO organization_members(id,organization_id,user_id,
      role_id,status,access_scope) VALUES($1,$2,$3,$4,'ACTIVE','ALL_STATIONS')`,
      [randomUUID(),org,user,cpoRole]);
    let operatorMembership:string|undefined;
    for(const [key,member,scope] of [
      ['MANAGER',manager,'ALL_STATIONS'],['OPERATOR',other,'ASSIGNED_STATIONS']
    ] as const){
      const role=randomUUID(),membership=randomUUID();
      await owner.query(`INSERT INTO roles(id,organization_id,key,name,scope,is_system)
        VALUES($1,$2,$3,$3,'ORGANIZATION',true)`,[role,org,key]);
      if(key==='MANAGER')await owner.query(`INSERT INTO role_permissions(role_id,permission_id)
        SELECT $1,id FROM permissions WHERE key='org.stations.manage'`,[role]);
      await owner.query(`INSERT INTO organization_members(id,organization_id,user_id,
        role_id,status,access_scope) VALUES($1,$2,$3,$4,'ACTIVE',$5)`,
        [membership,org,member,role,scope]);
      if(key==='OPERATOR')operatorMembership=membership;
    }
    const platformRole=randomUUID();
    await owner.query(`INSERT INTO roles(id,key,name,scope,is_system)
      VALUES($1,'SUPER_ADMIN','Super Admin','PLATFORM',true)`,[platformRole]);
    await owner.query(`INSERT INTO user_platform_roles(user_id,role_id)
      VALUES($1,$2)`,[admin,platformRole]);
    const alongsideCpoWrite=async <T>(label:string,operation:()=>Promise<T>):Promise<T>=>{
      let entered!:()=>void;
      const ready=new Promise<void>(resolve=>{entered=resolve;});
      const writer=prisma.withOrganizationTransaction(user,org,'org.stations.manage',
        async tx=>{entered();await tx.$queryRaw`SELECT pg_sleep(1.5)::text`;},{write:true});
      await ready;
      const start=performance.now();
      try{
        const result=await operation();
        const elapsed=performance.now()-start;
        assert.ok(elapsed<1200,`${label} blocked by concurrent CPO write (${elapsed} ms)`);
        console.log(`PASS ${label} during CPO write: ${elapsed.toFixed(1)} ms`);
        return result;
      }finally{await writer;}
    };
    await owner.query(`INSERT INTO organization_settings(
      id,organization_id,public_station_listing,reservation_enabled)
      VALUES($1,$2,true,true)`,[randomUUID(),org]);
    for(let i=0;i<2;i++){
      await owner.query(`INSERT INTO stations(id,organization_id,name,slug,
        address_line_1,city,country_code,latitude,longitude,timezone,status,
        opening_type,is_public) VALUES(
        $1,$2,$3,$4,'Test Road','Delhi','IN',28.6,77.2,'Asia/Kolkata',
        'ACTIVE','24_HOURS',true)`,
        [stations[i],org,i?'Paid Station':'Free Station',i?'paid-fixture':'free-fixture']);
      await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,
        protocol_version,charge_point_identity,connection_status,
        commissioned_at,security_profile,last_heartbeat_at,last_connected_at)
        VALUES($1,$2,$3,$4,$5,'CONNECTED',now(),2,now(),now()-interval '10 seconds')`,
        [devices[i],org,stations[i],i?'2.0.1':'1.6J','reservation-charger-'+i]);
      const credentialId=randomUUID();
      credentialIds.push(credentialId);
      await owner.query(`INSERT INTO charger_credentials(id,charging_device_id,
        credential_type,secret_reference,valid_from)
        VALUES($1,$2,'BASIC_AUTH',$3,now()-interval '1 minute')`,
        [credentialId,devices[i],await hashChargerPassword(`reservation-fixture-${i}`)]);
      admission.bind(devices[i]!,credentialId,1n);
      await owner.query(`INSERT INTO evses(id,organization_id,station_id,
        charging_device_id,evse_uid,evse_numeric_id,status)
        VALUES($1,$2,$3,$4,$5,1,'AVAILABLE')`,
        [evses[i],org,stations[i],devices[i],'reservation-evse-'+i]);
      await owner.query(`INSERT INTO connectors(id,organization_id,station_id,
        charging_device_id,evse_id,connector_number,connector_standard,
        power_type,current_status,last_status_at) VALUES(
        $1,$2,$3,$4,$5,1,'IEC_62196_T2','AC_3_PHASE','AVAILABLE',now()-interval '5 seconds')`,
        [connectors[i],org,stations[i],devices[i],evses[i]]);
      for(const key of ['reserveNow','cancelReservation','remoteStart','remoteStop']){
        await owner.query(`INSERT INTO charger_capabilities(
          id,charging_device_id,capability_key,is_supported,verified_at)
          VALUES($1,$2,$3,true,now())`,[randomUUID(),devices[i],key]);
      }
      await owner.query(`INSERT INTO reservation_policies(
        id,organization_id,station_id,enabled,max_duration_minutes,
        max_advance_days,grace_period_minutes,cancellation_cutoff_minutes,
        no_show_behavior,reservation_fee,currency,status,slot_minutes,
        late_cancellation_fee,no_show_fee)
        VALUES($1,$2,$3,true,30,30,10,$5,'CREDIT',$4,'INR','ACTIVE',5,$6,0)`,
        [randomUUID(),org,stations[i],i?'42.000000':'0.000000',
          i?10:0,i?10:0]);
    }
    await owner.query(`INSERT INTO station_staff_assignments(
      id,organization_id,organization_member_id,station_id)
      VALUES($1,$2,$3,$4)`,[randomUUID(),org,operatorMembership,stations[1]]);
    const reservations=new ReservationsService(prisma,admission);
    const fullDayStation=randomUUID(),fullDayDevice=randomUUID();
    const fullDayPorts=[randomUUID(),randomUUID()];
    await owner.query(`INSERT INTO stations(id,organization_id,name,slug,
      address_line_1,city,country_code,latitude,longitude,timezone,status,
      opening_type,is_public) VALUES
      ($1,$2,'Full-day slots','full-day-slots','Test Road','Delhi','IN',
        28.6,77.2,'Asia/Kolkata','ACTIVE','24_HOURS',true)`,[fullDayStation,org]);
    await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,
      protocol_version,charge_point_identity,connection_status,
      commissioned_at,security_profile,last_heartbeat_at,last_connected_at)
      VALUES($1,$2,$3,'1.6J','full-day-slots-charger','CONNECTED',
        now(),2,now(),now()-interval '10 seconds')`,[fullDayDevice,org,fullDayStation]);
    for(const key of ['reserveNow','cancelReservation','remoteStart','remoteStop']){
      await owner.query(`INSERT INTO charger_capabilities(id,charging_device_id,
        capability_key,is_supported,verified_at) VALUES($1,$2,$3,true,now())`,
      [randomUUID(),fullDayDevice,key]);
    }
    for(const [index,evseId] of fullDayPorts.entries()){
      await owner.query(`INSERT INTO evses(id,organization_id,station_id,
        charging_device_id,evse_uid,evse_numeric_id,status)
        VALUES($1,$2,$3,$4,$5,$6,'AVAILABLE')`,
      [evseId,org,fullDayStation,fullDayDevice,`full-day-port-${index+1}`,index+1]);
      await owner.query(`INSERT INTO connectors(id,organization_id,station_id,
        charging_device_id,evse_id,connector_number,connector_standard,
        power_type,current_status,last_status_at) VALUES
        ($1,$2,$3,$4,$5,$6,'IEC_62196_T2','AC_3_PHASE','AVAILABLE',now())`,
      [randomUUID(),org,fullDayStation,fullDayDevice,evseId,index+1]);
    }
    await owner.query(`INSERT INTO reservation_policies(id,organization_id,
      station_id,enabled,max_duration_minutes,max_advance_days,
      grace_period_minutes,cancellation_cutoff_minutes,no_show_behavior,
      reservation_fee,currency,status,slot_minutes,late_cancellation_fee,no_show_fee)
      VALUES($1,$2,$3,true,30,30,10,0,'CREDIT',0,'INR','ACTIVE',5,0,0)`,
    [randomUUID(),org,fullDayStation]);
    const futureDay=new Date(Date.now()+7*86_400_000);
    const dayParts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{
      timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit',
    }).formatToParts(futureDay).map(part=>[part.type,part.value]));
    const fullDayDate=`${dayParts.year}-${dayParts.month}-${dayParts.day}`;
    const fullDaySlots=await reservations.slots(fullDayStation,fullDayDate);
    assert.equal(fullDaySlots.slots.length,576);
    const lastStart=`${fullDayDate}T18:25:00.000Z`;
    for(const evseId of fullDayPorts){
      const portSlots=fullDaySlots.slots.filter(slot=>slot.evseId===evseId);
      assert.equal(portSlots.length,288);
      assert.equal(portSlots.at(-1)?.startsAt,lastStart);
    }
    console.log('PASS full local day returns all 576 five-minute slots on two ports');
    const [{StaffControlsService},{OcppCustomerStopService}]=await Promise.all([
      import('../dist/modules/admin/staff-controls.service.js'),
      import('../dist/modules/ocpp/ocpp-customer-stop.service.js'),
    ]);
    const staffControls=new StaffControlsService(prisma,
      new OcppCustomerStopService(prisma),reservations);
    const sent:Array<{device:string;version:string;action:string;payload:Record<string,unknown>}>=[];
    let rejectNextReserve=false,rejectNextCancel=false,
      timeoutNextReserve=false,timeoutNextCancel=false,
      lateAcceptedReservationId:string|null=null,
      cancelDuringReserveId:string|null=null,
      unsentNext:string|null=null,chargersOnline=true;
    const {OcppCommandNotSentError}=await import('../dist/modules/ocpp/ocpp-command-router.js');
    const gateway={localDeviceIds:()=>devices,
      readyLocalDeviceIds:()=>chargersOnline?devices:[],
      isLocalChargerReady:()=>chargersOnline,isLocalLeaseValid:async()=>true,
      sendCommand:async(device:string,version:string,action:string,
        payload:Record<string,unknown>)=>{
        if(unsentNext){
          const reason=unsentNext;
          unsentNext=null;throw new OcppCommandNotSentError(reason);
        }
        sent.push({device,version,action,payload});
        if(action==='ReserveNow'&&lateAcceptedReservationId){
          await owner.query(`UPDATE reservations SET starts_at=now()-interval '20 minutes'
            WHERE id=$1`,[lateAcceptedReservationId]);
          lateAcceptedReservationId=null;
        }
        if(action==='ReserveNow'&&cancelDuringReserveId){
          const id=cancelDuringReserveId;
          cancelDuringReserveId=null;
          await staffControls.cancelReservation(manager,id,
            'Operator cancels while charger responds',org);
        }
        if(action==='ReserveNow'&&rejectNextReserve){
          rejectNextReserve=false;return {status:'Rejected'};
        }
        if(action==='CancelReservation'&&rejectNextCancel){
          rejectNextCancel=false;return {status:'Rejected'};
        }
        if(action==='ReserveNow'&&timeoutNextReserve){
          timeoutNextReserve=false;throw new Error('Synthetic OCPP reservation timeout');
        }
        if(action==='CancelReservation'&&timeoutNextCancel){
          timeoutNextCancel=false;throw new Error('Synthetic OCPP cancellation timeout');
        }
        return {status:'Accepted'};
      },
    };
    const commands=new OcppCommandOutbox(prisma,gateway as never);
    const wallet=new WalletService(prisma);
    const {OcppDeviceRepository}=await import('../dist/modules/ocpp/ocpp-device.repository.js');
    const statusRepository=new OcppDeviceRepository(prisma);
    const reportAvailable=(messageId:string)=>statusRepository.recordStatus({
      id:devices[0]!,organizationId:org,version:'1.6J',protocol:'ocpp1.6'},
    messageId,{connectorId:1,status:'Available',errorCode:'NoError'},
    {connectorNumber:1,status:'AVAILABLE',errorCode:null,info:null,reportedAt:new Date()});
    const reportAvailableAfter=async(messageId:string,endedAt:Date)=>{
      await new Promise(resolve=>setTimeout(resolve,
        Math.max(0,endedAt.getTime()-Date.now()+5)));
      await reportAvailable(messageId);
    };
    const qr=new ChargingService(prisma,{} as never,
      new (await import('../dist/modules/charging/charging-tariff-snapshot.service.js')).ChargingTariffSnapshotService());
    const chargingTariff=randomUUID(),chargingElement=randomUUID();
    await owner.query(`INSERT INTO tariffs(id,organization_id,name,currency,tariff_type,is_public,status)
      VALUES($1,$2,'Reservation charging rate','INR','ENERGY',true,'ACTIVE')`,
      [chargingTariff,org]);
    await owner.query(`INSERT INTO tariff_elements(id,tariff_id,sequence,restrictions)
      VALUES($1,$2,1,'{}')`,[chargingElement,chargingTariff]);
    await owner.query(`INSERT INTO tariff_price_components(id,tariff_element_id,component_type,
      price_per_unit,step_size,tax_rate,unit) VALUES($1,$2,'ENERGY',10,1,0,'KWH')`,
      [randomUUID(),chargingElement]);
    await owner.query(`UPDATE organization_settings SET default_tariff_id=$2 WHERE organization_id=$1`,
      [org,chargingTariff]);
    const [freeQr,paidQr]=['qr-free-reservation-fixture-123',
      'qr-paid-reservation-fixture-123'];
    for(const [station,code] of [[stations[0],freeQr],[stations[1],paidQr]]){
      await owner.query(`INSERT INTO qr_codes(
        id,organization_id,station_id,public_code_hash,status,issued_at)
        VALUES ($1,$2,$3,$4,'ACTIVE',now())`,
        [randomUUID(),org,station,createHash('sha256').update(code).digest('hex')]);
    }
    const bookedPortQr='qr-booked-port-fixture-123';
    await owner.query(`INSERT INTO qr_codes(id,organization_id,station_id,evse_id,
      connector_id,public_code_hash,status,issued_at)
      VALUES($1,$2,$3,$4,$5,$6,'ACTIVE',now())`,
    [randomUUID(),org,stations[0],evses[0],connectors[0],
      createHash('sha256').update(bookedPortQr).digest('hex')]);
    // Test optional vs mandatory reservation policies BEFORE creating bookings,
    // so upcoming reservations cannot mask a policy-only decision.
    const initiallyDirect=await qr.resolveQr(other,freeQr);
    assert.equal(initiallyDirect.canStart,true);
    assert.equal(initiallyDirect.reservationId,null);
    await owner.query(`UPDATE reservation_policies SET reservation_required=true
      WHERE station_id=$1`,[stations[1]]);
    const initiallyMandatory=await qr.resolveQr(other,paidQr);
    assert.equal(initiallyMandatory.canStart,false);
    assert.equal(initiallyMandatory.reasonCode,'RESERVATION_REQUIRED');
    const {OcppCustomerStartService:StartForPolicyTest}=await import('../dist/modules/ocpp/ocpp-customer-start.service.js');
    const {ChargingTariffSnapshotService:TariffForPolicyTest}=await import('../dist/modules/charging/charging-tariff-snapshot.service.js');
    const mandatoryStart=new StartForPolicyTest(prisma,new TariffForPolicyTest(),admission);
    await assert.rejects(mandatoryStart.requestStart(other,{
      connectorId:connectors[1]!,idempotencyKey:'mandatory-without-booking-01',
    }),{code:'RESERVATION_REQUIRED'});
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charging_sessions
      WHERE user_id=$1`,[other])).rows[0].n,0);
    await owner.query(`CREATE TEMP TABLE saved_mandatory_policy AS
      SELECT * FROM reservation_policies WHERE station_id=$1`,[stations[1]]);
    await owner.query(`DELETE FROM reservation_policies WHERE station_id=$1`,[stations[1]]);
    const platformPolicyId=randomUUID();
    await owner.query(`INSERT INTO platform_settings(id,country_code,currency,
      reservation_enabled,reservation_required,reservation_fee,cancellation_fee)
      VALUES($1,'IN','INR',true,true,3,2)
      ON CONFLICT (country_code,currency) DO UPDATE SET id=EXCLUDED.id,
        reservation_enabled=EXCLUDED.reservation_enabled,
        reservation_required=EXCLUDED.reservation_required,
        reservation_fee=EXCLUDED.reservation_fee,
        cancellation_fee=EXCLUDED.cancellation_fee`,[platformPolicyId]);
    await assert.rejects(qr.resolveQr(other,paidQr),{code:'RESERVATION_POLICY_INCOMPLETE'});
    await assert.rejects(mandatoryStart.requestStart(other,{
      connectorId:connectors[1]!,idempotencyKey:'incomplete-policy-start-01',
    }),{code:'RESERVATION_POLICY_INCOMPLETE'});
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charging_sessions
      WHERE user_id=$1`,[other])).rows[0].n,0);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_commands
      WHERE requested_by_user_id=$1`,[other])).rows[0].n,0);
    await owner.query(`UPDATE platform_settings SET slot_minutes=30,
      max_duration_minutes=120,max_advance_days=30,no_show_behavior='CREDIT'
      WHERE id=$1`,[platformPolicyId]);
    await owner.query(`INSERT INTO reservation_policies SELECT * FROM saved_mandatory_policy`);
    const {effectiveReservationPolicy}=await import('../dist/modules/reservations/reservations.service.js');
    const inherited=await prisma.withPlatformTransaction(tx=>effectiveReservationPolicy(tx,org,randomUUID()));
    assert.equal(inherited?.reservation_fee.toFixed(6),'3.000000');
    assert.equal(inherited?.late_cancellation_fee.toFixed(6),'2.000000');
    await owner.query(`UPDATE organization_settings SET reservation_fee_override=0,
      cancellation_fee_override=1 WHERE organization_id=$1`,[org]);
    const overridden=await prisma.withPlatformTransaction(tx=>effectiveReservationPolicy(tx,org,randomUUID()));
    assert.equal(overridden?.reservation_fee.toFixed(6),'0.000000');
    assert.equal(overridden?.late_cancellation_fee.toFixed(6),'1.000000');
    await owner.query(`UPDATE organization_settings SET reservation_fee_override=NULL,
      cancellation_fee_override=NULL WHERE organization_id=$1`,[org]);
    console.log('PASS reservation-optional direct charging and reservation-mandatory policy');
    await owner.query(`UPDATE platform_settings SET tax_rate=0.1800,
      tax_inclusive=true WHERE id=$1`,[platformPolicyId]);
    const start=new Date(Math.ceil((Date.now()+20000)/300000)*300000);
    const end=new Date(start.getTime()+300000);
    const create=(idx:number,who:string,key:string)=>reservations.create(who,{
      evseId:evses[idx]!,startsAt:start.toISOString(),
      endsAt:end.toISOString(),idempotencyKey:key,
    });
    const bookingDate=Object.fromEntries(new Intl.DateTimeFormat('en-US',{
      timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit',
    }).formatToParts(start).map(part=>[part.type,part.value]));
    const dateKey=bookingDate.year+'-'+bookingDate.month+'-'+bookingDate.day;
    // A heartbeat and stored AVAILABLE state cannot revive connector evidence
    // from the preceding WebSocket connection, for either OCPP version.
    for(let i=0;i<2;i++){
      await owner.query('UPDATE charging_devices SET last_connected_at=$2 WHERE id=$1',
        [devices[i],new Date(Date.now()-1000)]);
      const stale=await reservations.slots(stations[i]!,dateKey);
      assert.equal(stale.reservable,false);
      assert.equal(stale.reasonCode,'HARDWARE_RESERVATION_UNAVAILABLE');
      await assert.rejects(create(i,user,`stale-reconnect-${i}-123`),
        {code:'RESERVATION_SLOT_UNAVAILABLE'});
      const identity={id:devices[i]!,organizationId:org,
        version:i?'2.0.1' as const:'1.6J' as const,
        protocol:i?'ocpp2.0.1' as const:'ocpp1.6' as const};
      await statusRepository.recordStatus(identity,`fresh-reservation-${i}`,i?{
        evseId:1,connectorId:1,connectorStatus:'Available',
      }:{connectorId:1,status:'Available',errorCode:'NoError'},
      {connectorNumber:1,...(i?{evseNumericId:1}:{}),
        status:'AVAILABLE',errorCode:null,info:null,reportedAt:new Date()});
    }
    const controllerIdentity={id:devices[0]!,organizationId:org,
      version:'1.6J' as const,protocol:'ocpp1.6' as const};
    await statusRepository.recordStatus(controllerIdentity,'reservation-controller-fault',
      {connectorId:0,status:'Faulted',errorCode:'GroundFailure'},
      {connectorNumber:0,status:'FAULTED',errorCode:'GroundFailure',info:null,
        reportedAt:new Date()});
    assert.equal((await reservations.slots(stations[0]!,dateKey)).reservable,false);
    await assert.rejects(create(0,user,'controller-fault-booking-123'),
      {code:'RESERVATION_SLOT_UNAVAILABLE'});
    await new Promise(resolve=>setTimeout(resolve,5));
    await statusRepository.recordStatus(controllerIdentity,'reservation-controller-recovered',
      {connectorId:0,status:'Available',errorCode:'NoError'},
      {connectorNumber:0,status:'AVAILABLE',errorCode:null,info:null,
        reportedAt:new Date()});
    assert.equal((await reservations.slots(stations[0]!,dateKey)).reservable,true);
    assert.equal((await reservations.slots(stations[1]!,dateKey)).reservable,true);
    console.log('PASS reservation availability requires current-connection status and safe controller');
    for(let version=0;version<2;version++){
      for(const capability of ['reserveNow','cancelReservation','remoteStart','remoteStop']){
        await owner.query(`UPDATE charger_capabilities SET is_supported=false
          WHERE charging_device_id=$1 AND capability_key=$2`,[devices[version],capability]);
        assert.equal((await reservations.slots(stations[version]!,dateKey)).reservable,false);
        await assert.rejects(create(version,user,`missing-${version}-${capability}-123`),
          {code:'RESERVATION_SLOT_UNAVAILABLE'});
        await owner.query(`UPDATE charger_capabilities SET is_supported=true,verified_at=NULL
          WHERE charging_device_id=$1 AND capability_key=$2`,[devices[version],capability]);
        assert.equal((await reservations.slots(stations[version]!,dateKey)).reservable,false);
        await assert.rejects(create(version,user,`unverified-${version}-${capability}-123`),
          {code:'RESERVATION_SLOT_UNAVAILABLE'});
        await owner.query(`UPDATE charger_capabilities SET verified_at=now()
          WHERE charging_device_id=$1 AND capability_key=$2`,[devices[version],capability]);
      }
      assert.equal((await reservations.slots(stations[version]!,dateKey)).reservable,true);
    }
    console.log('PASS both OCPP versions require four supported, verified reservation capabilities');
    // Keep an older physical session on another EVSE while the authenticated
    // socket's credential expires. Its recovery connection must admit no new
    // start or booking on this device, even though it remains CONNECTED.
    const recoveryEvse=randomUUID(),recoveryConnector=randomUUID(),recoverySession=randomUUID();
    await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,
      evse_uid,evse_numeric_id,status) VALUES($1,$2,$3,$4,'recovery-evse',2,'CHARGING')`,
      [recoveryEvse,org,stations[0],devices[0]]);
    await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,
      evse_id,connector_number,connector_standard,power_type,current_status)
      VALUES($1,$2,$3,$4,$5,2,'IEC_62196_T2','AC_3_PHASE','CHARGING')`,
      [recoveryConnector,org,stations[0],devices[0],recoveryEvse]);
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,status,start_source,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,'CHARGING','APP',now()-interval '2 minutes')`,
      [recoverySession,org,user,stations[0],devices[0],recoveryEvse,recoveryConnector]);
    await owner.query(`UPDATE charger_credentials SET valid_until=now()-interval '1 minute'
      WHERE charging_device_id=$1`,[devices[0]]);
    await assert.rejects(create(0,user,'recovery-booking-denied-123'),
      {code:'CHARGER_CREDENTIAL_NOT_READY'});
    await assert.rejects(mandatoryStart.requestStart(user,{
      connectorId:connectors[0]!,idempotencyKey:'recovery-start-denied-123',
    }),{code:'CHARGER_CREDENTIAL_NOT_READY'});
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM reservations
      WHERE station_id=$1`,[stations[0]])).rows[0].n,0);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charging_sessions
      WHERE evse_id=$1`,[evses[0]])).rows[0].n,0);
    console.log('PASS expired recovery credential cannot admit new charging or reservations');
    await owner.query(`UPDATE charger_credentials SET valid_until=NULL
      WHERE charging_device_id=$1`,[devices[0]]);
    await owner.query(`UPDATE charging_sessions SET status='COMPLETED' WHERE id=$1`,
      [recoverySession]);
    await prisma.withPlatformTransaction(tx=>admission.assertActiveForNewWork(tx,devices[0]!));
    await prisma.withPlatformTransaction(tx=>admission.assertActiveForNewWork(tx,devices[1]!));
    const secondDevice=randomUUID(),secondEvse=randomUUID(),secondConnector=randomUUID();
    devices.push(secondDevice);
    evses.push(secondEvse);
    connectors.push(secondConnector);
    stations.push(stations[0]!);
    await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,
      protocol_version,charge_point_identity,connection_status,commissioned_at,
      security_profile,last_heartbeat_at,last_connected_at)
      VALUES($1,$2,$3,'1.6J',$4,'CONNECTED',now(),2,now(),now()-interval '1 second')`,
    [secondDevice,org,stations[0],`reservation-charger-${secondDevice}`]);
    const secondCredential=randomUUID();
    credentialIds.push(secondCredential);
    await owner.query(`INSERT INTO charger_credentials(id,charging_device_id,
      credential_type,secret_reference,valid_from)
      VALUES($1,$2,'BASIC_AUTH',$3,now()-interval '1 minute')`,
    [secondCredential,secondDevice,await hashChargerPassword('reservation-second-charger')]);
    admission.bind(secondDevice,secondCredential,1n);
    await owner.query(`INSERT INTO evses(id,organization_id,station_id,
      charging_device_id,evse_uid,evse_numeric_id,status)
      VALUES($1,$2,$3,$4,'second-station-evse',1,'AVAILABLE')`,
    [secondEvse,org,stations[0],secondDevice]);
    await owner.query(`INSERT INTO connectors(id,organization_id,station_id,
      charging_device_id,evse_id,connector_number,connector_standard,power_type,
      current_status,last_status_at)
      VALUES($1,$2,$3,$4,$5,1,'IEC_62196_T2','AC_3_PHASE','AVAILABLE',
        now()-interval '5 seconds')`,
    [secondConnector,org,stations[0],secondDevice,secondEvse]);
    for(const key of ['reserveNow','cancelReservation','remoteStart','remoteStop']){
      await owner.query(`INSERT INTO charger_capabilities(id,charging_device_id,
        capability_key,is_supported,verified_at) VALUES($1,$2,$3,true,now())`,
      [randomUUID(),secondDevice,key]);
    }
    const secondIdentity={id:secondDevice,organizationId:org,
      version:'1.6J' as const,protocol:'ocpp1.6' as const};
    await statusRepository.recordStatus(secondIdentity,'second-controller-ready',
      {connectorId:0,status:'Available',errorCode:'NoError'},
      {connectorNumber:0,status:'AVAILABLE',errorCode:null,info:null,
        reportedAt:new Date()});
    await statusRepository.recordStatus(secondIdentity,'second-connector-ready',
      {connectorId:1,status:'Available',errorCode:'NoError'},
      {connectorNumber:1,status:'AVAILABLE',errorCode:null,info:null,
        reportedAt:new Date()});
    const closureId=randomUUID();
    await owner.query(`INSERT INTO station_closures(id,station_id,starts_at,ends_at)
      VALUES($1,$2,$3,$4)`,[closureId,stations[0],
      new Date(start.getTime()+600000),new Date(end.getTime()+600000)]);
    const config=new AdminConfigurationService(prisma,
      new StationClosureService(prisma),new ChargerHardwareService(prisma));
    const cleanupBooking=async(bookingId:string)=>{
      const token=(await owner.query(`SELECT policy_snapshot->>'chargingTokenId' AS id
        FROM reservations WHERE id=$1`,[bookingId])).rows[0]?.id as string|undefined;
      await owner.query(`UPDATE charger_commands SET status='REJECTED',
        error_code='TEST_FIXTURE_CLEARED' WHERE command_payload->>'reservationId'=$1
        AND status='PENDING'`,[bookingId]);
      await owner.query(`UPDATE reservations SET status='EXPIRED' WHERE id=$1
        AND status='PENDING'`,[bookingId]);
      if(token)await owner.query(`UPDATE charging_tokens SET status='REVOKED'
        WHERE id=$1 AND status='ACTIVE'`,[token]);
    };
    await owner.query('BEGIN');
    let sharedLockHeld=true;
    try{
      await owner.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))',
        [`station-closure:${stations[0]}`]);
      const simultaneous=Promise.all([
        create(0,user,'same-station-first-charger-123'),
        create(2,other,'same-station-second-charger-123'),
      ]);
      const booked=await Promise.race([simultaneous,new Promise<never>((_,reject)=>
        setTimeout(()=>reject(new Error('Different chargers waited on the shared station lock')),
          6000))]);
      assert.equal(booked.length,2);
      await owner.query('COMMIT');
      sharedLockHeld=false;
      for(const row of booked)await cleanupBooking(row.id);
    }finally{if(sharedLockHeld)await owner.query('ROLLBACK');}
    console.log('PASS bookings on different chargers at one station share the closure lock');
    await owner.query('BEGIN');
    let otherStationLockHeld=true;
    try{
      await owner.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
        [`station-closure:${stations[0]}`]);
      const differentStation=await Promise.race([
        create(1,other,'different-station-lock-123'),
        new Promise<never>((_,reject)=>setTimeout(()=>
          reject(new Error('Other station waited on unrelated closure lock')),6000)),
      ]);
      await owner.query('COMMIT');
      otherStationLockHeld=false;
      await cleanupBooking(differentStation.id);
    }finally{if(otherStationLockHeld)await owner.query('ROLLBACK');}
    console.log('PASS booking at another station ignores the closure lock');
    const waiting=async(expected:number)=>{
      const deadline=Date.now()+3000;
      while(Date.now()<deadline){
        const result=await owner.query(`SELECT count(*)::int AS n FROM pg_locks
          WHERE locktype='advisory' AND NOT granted AND
          database=(SELECT oid FROM pg_database WHERE datname=current_database())`);
        if(result.rows[0].n>=expected)return;
        await new Promise(resolve=>setTimeout(resolve,20));
      }
      throw new Error(`Expected ${expected} station-lock waiters`);
    };
    const originalBookingTransaction=prisma.withPlatformTransaction.bind(prisma);
    let bookingWritten!:()=>void,commitBooking!:()=>void;
    const written=new Promise<void>(resolve=>{bookingWritten=resolve;});
    const commit=new Promise<void>(resolve=>{commitBooking=resolve;});
    let holdBooking=true;
    prisma.withPlatformTransaction=async <T>(work:(tx:Prisma.TransactionClient)=>Promise<T>)=>
      originalBookingTransaction(async tx=>{
        const result=await work(tx);
        if(holdBooking){bookingWritten();await commit;}
        return result;
      });
    let bookingFirst:Awaited<ReturnType<typeof create>>|undefined;
    try{
      const booking=create(0,user,'booking-first-closure-race-123');
      await written;
      holdBooking=false;
      const closing=config.addClosure(user,stations[0]!,{
        startsAt:start.toISOString(),endsAt:end.toISOString()},org);
      await waiting(1);
      commitBooking();
      bookingFirst=await booking;
      await assert.rejects(closing,{code:'CLOSURE_BOOKING_CONFLICT'});
    }finally{
      commitBooking();
      prisma.withPlatformTransaction=originalBookingTransaction;
    }
    assert.ok(bookingFirst);
    await cleanupBooking(bookingFirst.id);
    console.log('PASS closure waits for open booking commit, then rejects overlap');
    await owner.query('BEGIN');
    let stationLockHeld=true;
    try{
      await owner.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
        [`station-closure:${stations[0]}`]);
      const edit=config.updateClosure(user,stations[0]!,closureId,{
        startsAt:start.toISOString(),endsAt:end.toISOString()},org)
        .then(value=>({value,error:null}),error=>({value:null,error}));
      await waiting(1);
      const booking=create(0,user,'closure-race-booking-123')
        .then(value=>({value,error:null}),error=>({value:null,error}));
      await waiting(2);
      await owner.query('COMMIT');
      stationLockHeld=false;
      const [edited,booked]=await Promise.all([edit,booking]);
      assert.equal(edited.error,null);
      assert.equal(booked.value,null);
      assert.equal(booked.error?.code,'RESERVATION_SLOT_UNAVAILABLE');
    }finally{if(stationLockHeld)await owner.query('ROLLBACK');}
    await owner.query('DELETE FROM station_closures WHERE id=$1',[closureId]);
    console.log('PASS actual booking waits for closure edit and rejects the closed slot');
    await owner.query('BEGIN');
    stationLockHeld=true;
    try{
      await owner.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
        [`station-closure:${stations[0]}`]);
      const closing=config.addClosure(user,stations[0]!,{
        startsAt:start.toISOString(),endsAt:end.toISOString()},org)
        .then(value=>({value,error:null}),error=>({value:null,error}));
      await waiting(1);
      const booking=create(0,user,'closure-create-race-booking-123')
        .then(value=>({value,error:null}),error=>({value:null,error}));
      await waiting(2);
      await owner.query('COMMIT');
      stationLockHeld=false;
      const [closed,booked]=await Promise.all([closing,booking]);
      assert.equal(closed.error,null);
      assert.ok(closed.value?.id);
      assert.equal(booked.value,null);
      assert.equal(booked.error?.code,'RESERVATION_SLOT_UNAVAILABLE');
      await owner.query('DELETE FROM station_closures WHERE id=$1',[closed.value!.id]);
    }finally{if(stationLockHeld)await owner.query('ROLLBACK');}
    console.log('PASS concurrent closure creation and booking cannot both succeed');
    const activeClosure=randomUUID();
    await owner.query(`INSERT INTO station_closures(id,station_id,starts_at,ends_at)
      VALUES($1,$2,$3,$4)`,[activeClosure,stations[0],
      new Date(Date.now()-60_000),end]);
    await assert.rejects(create(0,user,'active-closure-booking-123'),
      (error:{code?:string})=>error.code==='RESERVATION_SLOT_UNAVAILABLE');
    const endedClosure=await config.deleteClosure(user,stations[0]!,activeClosure,org);
    assert.equal(endedClosure.ended,true);
    const retained=(await owner.query(`SELECT ends_at FROM station_closures WHERE id=$1`,
      [activeClosure])).rows[0];
    assert.ok(retained && retained.ends_at<=new Date());
    for(const offsetMs of [1,1000]){
      await assert.rejects(reservations.create(user,{
        evseId:evses[0]!,startsAt:new Date(start.getTime()+offsetMs).toISOString(),
        endsAt:new Date(end.getTime()+offsetMs).toISOString(),
        idempotencyKey:`unaligned-slot-${offsetMs}-123`,
      }),{code:'POLICY_SLOT_CONFLICT'});
    }
    const withIndiaOffset=(instant:Date)=>new Date(instant.getTime()+330*60_000)
      .toISOString().replace('Z','+05:30');
    const free=await reservations.create(user,{
      evseId:evses[0]!,startsAt:withIndiaOffset(start),endsAt:withIndiaOffset(end),
      idempotencyKey:'free-booking-fixture-123',
    });
    assert.equal((await create(0,user,'free-booking-fixture-123')).id,free.id);
    console.log('PASS reservation booking rejects sub-minute timestamps and accepts equivalent offsets');
    const paid=await create(1,user,'paid-booking-fixture-123');
    const seedCollectedReservationFee=async(reservationId:string)=>{
      const invoice=(await owner.query<{id:string;grand_total:string;currency:string;
        user_id:string;organization_id:string}>(`SELECT id,grand_total::text,currency,user_id,
        organization_id FROM invoices WHERE reservation_id=$1`,[reservationId])).rows[0];
      assert.ok(invoice);
      const intentId=randomUUID(),paymentId=randomUUID();
      await owner.query(`INSERT INTO payment_intents(id,user_id,organization_id,purpose,
        reservation_id,amount,currency,status,idempotency_key)
        VALUES($1,$2,$3,'RESERVATION',$4,10,$5,'CAPTURED',$6)`,
        [intentId,invoice.user_id,invoice.organization_id,reservationId,invoice.currency,randomUUID()]);
      await owner.query(`INSERT INTO payments(id,payment_intent_id,user_id,provider,
        provider_payment_id,amount_captured,currency,status,captured_at)
        VALUES($1,$2,$3,'TEST',$4,10,$5,'CAPTURED',now())`,
        [paymentId,intentId,invoice.user_id,
          'pay_'+randomUUID().replaceAll('-',''),invoice.currency]);
      await owner.query(`INSERT INTO invoice_settlements(id,invoice_id,user_id,payment_id,
        amount_applied,currency,applied_at,idempotency_key)
        VALUES($1,$2,$3,$4,10,$5,now(),$6)`,
        [randomUUID(),invoice.id,invoice.user_id,paymentId,invoice.currency,randomUUID()]);
      const ledgerGroup=randomUUID();
      await owner.query(`INSERT INTO financial_ledger_entries(id,transaction_group_id,
        account_code,user_id,organization_id,payment_id,debit_amount,credit_amount,
        currency,posted_at) VALUES
        ($1,$3,'PAYMENT_CLEARING',$4,$5,$6,10,0,$7,now()),
        ($2,$3,'INVOICE_RECEIVABLE',$4,$5,$6,0,10,$7,now())`,
        [randomUUID(),randomUUID(),ledgerGroup,invoice.user_id,
          invoice.organization_id,paymentId,invoice.currency]);
      await owner.query(`UPDATE invoices SET status='PARTIALLY_PAID' WHERE id=$1`,[invoice.id]);
      return invoice;
    };
    assert.equal(free.status,'PENDING');
    assert.equal(paid.status,'PENDING');
    assert.equal(paid.taxRate,'0.1800');
    assert.equal(paid.taxInclusive,true);
    assert.equal(paid.totalPayable,'42.000000');
    assert.equal((await wallet.balances(user,{currency:'INR'})).outstandingBills.length,0);
    const localDate=Object.fromEntries(
      new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Kolkata',
        year:'numeric',month:'2-digit',day:'2-digit'})
        .formatToParts(start).map(x=>[x.type,x.value]));
    const slots=await reservations.slots(stations[1]!,
      localDate.year+'-'+localDate.month+'-'+localDate.day);
    assert.equal(slots.reservable,true);
    const nextDate=Object.fromEntries(new Intl.DateTimeFormat('en-US',{
      timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit',
    }).formatToParts(new Date(start.getTime()+86_400_000))
      .map(part=>[part.type,part.value]));
    const pricedSlots=slots.slots.length?slots:await reservations.slots(stations[1]!,
      nextDate.year+'-'+nextDate.month+'-'+nextDate.day);
    assert.ok(pricedSlots.slots.some(slot=>slot.reservationFee==='42.000000'&&
      slot.taxRate==='0.1800'&&slot.taxInclusive===true&&
      slot.totalPayable==='42.000000'));
    assert.equal(slots.slots.some(x=>x.evseId===evses[1]&&x.startsAt===start.toISOString()),false);
    // The same final target check used by the real gateway must accept a
    // valid claimed ReserveNow, then veto a controller fault before socket send.
    for(const [index,booking] of [[0,free],[1,paid]] as const){
      const commandId=(await owner.query(`SELECT id FROM charger_commands
        WHERE command_type='RESERVE' AND command_payload->>'reservationId'=$1`,
      [booking.id])).rows[0]?.id as string;
      assert.ok(commandId);
      await owner.query("UPDATE charger_commands SET status='SENDING',sent_at=now() WHERE id=$1",
        [commandId]);
      assert.equal(await statusRepository.commandTargetHardwareReady(devices[index]!,
        index?'2.0.1':'1.6J','ReserveNow',commandId),true);
      const commandExpiry=(await owner.query(`SELECT expires_at FROM charger_commands
        WHERE id=$1`,[commandId])).rows[0].expires_at as Date;
      await owner.query(`UPDATE charger_commands SET expires_at=now()-interval '5 minutes'
        WHERE id=$1`,[commandId]);
      assert.equal(await statusRepository.commandTargetHardwareReady(devices[index]!,
        index?'2.0.1':'1.6J','ReserveNow',commandId),false);
      await owner.query(`UPDATE charger_commands SET expires_at=$2
        WHERE id=$1`,[commandId,commandExpiry]);
      const reservationToken=(await owner.query(`SELECT policy_snapshot->>'chargingTokenId' AS id
        FROM reservations WHERE id=$1`,[booking.id])).rows[0].id as string;
      await owner.query(`UPDATE charging_tokens SET status='REVOKED' WHERE id=$1`,
        [reservationToken]);
      assert.equal(await statusRepository.commandTargetHardwareReady(devices[index]!,
        index?'2.0.1':'1.6J','ReserveNow',commandId),false);
      await owner.query(`UPDATE charging_tokens SET status='ACTIVE' WHERE id=$1`,
        [reservationToken]);
      if(index===0){
        await statusRepository.recordStatus(controllerIdentity,'dispatch-reservation-fault',
          {connectorId:0,status:'Faulted',errorCode:'GroundFailure'},
          {connectorNumber:0,status:'FAULTED',errorCode:'GroundFailure',info:null,
            reportedAt:new Date()});
        assert.equal(await statusRepository.commandTargetHardwareReady(devices[0]!,
          '1.6J','ReserveNow',commandId),false);
        await new Promise(resolve=>setTimeout(resolve,5));
        await statusRepository.recordStatus(controllerIdentity,'dispatch-reservation-recovered',
          {connectorId:0,status:'Available',errorCode:'NoError'},
          {connectorNumber:0,status:'AVAILABLE',errorCode:null,info:null,
            reportedAt:new Date()});
      }
      await owner.query("UPDATE charger_commands SET status='PENDING',sent_at=NULL WHERE id=$1",
        [commandId]);
    }
    await owner.query(`UPDATE platform_settings SET tax_rate=0,tax_inclusive=false
      WHERE id=$1`,[platformPolicyId]);
    assert.equal((await commands.drainLocalPending(16)),2);
    await owner.query(`UPDATE platform_settings SET tax_rate=0.1800,tax_inclusive=true
      WHERE id=$1`,[platformPolicyId]);
    assert.equal(sent.length,2);
    assert.equal(sent.find(x=>x.version==='1.6J')?.action,'ReserveNow');
    assert.equal(sent.find(x=>x.version==='2.0.1')?.action,'ReserveNow');
    assert.equal((await reservations.get(user,free.id)).status,'CONFIRMED');
    assert.equal((await reservations.get(user,paid.id)).status,'CONFIRMED');
    // These two confirmed bookings start within the short protection window.
    // Other customers must not start unbounded charging immediately on either EVSE.
    const directQr=await qr.resolveQr(other,bookedPortQr);
    assert.equal(directQr.canStart,false);
    assert.equal(directQr.reasonCode,'UPCOMING_RESERVATION');
    const mandatoryQr=await qr.resolveQr(other,paidQr);
    assert.equal(mandatoryQr.canStart,false);
    assert.equal(mandatoryQr.reasonCode,'UPCOMING_RESERVATION');
    console.log('PASS near-future reservations block direct charging on selected EVSE');
    assert.equal(await reservations.remind(40),2);
    assert.equal(await reservations.remind(40),0);
    const myNotices=await reservations.notifications(user);
    assert.equal(myNotices.filter(x=>x.event_type==='RESERVATION_REMINDER').length,2);
    assert.equal((await reservations.notifications(other)).length,0);
    const history=await reservations.history(user,free.id);
    assert.equal(history.reservationId,free.id);
    assert.ok(history.events.some(x=>x.type==='CHARGER_ACCEPTED'));
    assert.ok(history.events.some(x=>x.type==='RESERVATION_REMINDER'));
    await assert.rejects(reservations.history(other,free.id),
      /Reservation not found/);
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM outbox_events
      WHERE event_type='RESERVATION_REMINDER_DUE'`)).rows[0].count,2);
    console.log('PASS owner-scoped reminder feed, durable outbox and idempotent reminders');
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM invoices WHERE
      reservation_id=$1`,[free.id])).rows[0].count,0);
    const bill=(await owner.query(`SELECT id,status,grand_total,tax_total,billing_snapshot FROM invoices
      WHERE reservation_id=$1`,[paid.id])).rows;
    assert.equal(bill.length,1);
    assert.equal(bill[0].status,'ISSUED');
    assert.equal(Number(bill[0].grand_total),42);
    assert.equal(Number(bill[0].grand_total).toFixed(6),paid.totalPayable);
    assert.equal(Number(bill[0].tax_total),6.40678);
    assert.equal(bill[0].billing_snapshot.legal.supplierName,'Reservations Fixture');
    const {InvoicesService}=await import('../dist/modules/invoices/invoices.service.js');
    const invoices=new InvoicesService(prisma);
    const paidList=await invoices.list(user,{page:1,limit:20,sortOrder:'desc'});
    const reservationInvoice=paidList.data.find(x=>x.id===bill[0].id);
    assert.equal(reservationInvoice?.reservationId,paid.id);
    assert.equal(reservationInvoice?.chargingSessionId,null);
    assert.equal(reservationInvoice?.invoiceType,'RESERVATION');
    const paidDetail=await invoices.get(user,bill[0].id);
    assert.equal(paidDetail.reservationId,paid.id);
    assert.equal(paidDetail.invoiceType,'RESERVATION');
    assert.equal(paidDetail.taxTotal,'6.40678');
    await owner.query('UPDATE organizations SET legal_name=$2 WHERE id=$1',
      [org,'Renamed Supplier Must Not Change Issued Invoice']);
    assert.equal((await owner.query('SELECT billing_snapshot FROM invoices WHERE id=$1',
      [bill[0].id])).rows[0].billing_snapshot.legal.supplierName,
      'Reservations Fixture');
    assert.equal((await invoices.download(user,bill[0].id)).getHeaders().type,
      'application/pdf');
    assert.equal((await wallet.balances(user,{currency:'INR'})).outstandingBills[0]!.amountDue,
      '42.000000');
    assert.equal((await reservations.cancel(user,paid.id)).status,'CANCEL_REQUESTED');
    // Simulate an earlier durable customer cancellation event followed by
    // a retry; process the charger response after the snapped cutoff.
    // Reservation events are append-only and must never be mutated.
    const originalRequestAt=new Date(start.getTime()-11*60000);
    await owner.query(`INSERT INTO reservation_events (
      id,reservation_id,event_type,previous_status,new_status,event_data,occurred_at)
      VALUES ($1,$2,'CANCELLATION_REQUESTED','CONFIRMED','CONFIRMED','{}',$3)`,
      [randomUUID(),paid.id,originalRequestAt]);
    assert.ok(Date.now()>start.getTime()-10*60000,
      'Fixture requires current response to be after the cutoff');
    assert.equal((await commands.drainLocalPending(16)),1);
    assert.equal((await reservations.get(user,paid.id)).status,'CANCELLED');
    const credits=(await owner.query(`SELECT amount FROM credit_notes WHERE invoice_id=$1`,
      [bill[0].id])).rows;
    assert.equal(credits.length,1);
    assert.equal(Number(credits[0].amount),42);
    await assert.rejects(owner.query(`INSERT INTO credit_notes(
      id,invoice_id,credit_note_number,amount,currency,reason,issued_at)
      VALUES ($1,$2,$3,1,'INR','Excess fixture credit',now())`,
      [randomUUID(),bill[0].id,'RES-EXCESS-'+randomUUID()]),
    /Cumulative credit notes exceed invoice total/);
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM credit_notes WHERE invoice_id=$1',
      [bill[0].id])).rows[0].n,1);
    await assert.rejects(owner.query(`UPDATE credit_notes SET amount=1 WHERE invoice_id=$1`,
      [bill[0].id]), /credit_notes records are immutable/);
    assert.equal((await wallet.balances(user,{currency:'INR'})).outstandingBills.length,0);
    const partialCancellation=await create(1,user,'partial-cancellation-fixture-123');
    assert.equal(partialCancellation.status,'PENDING');
    assert.equal(await commands.drainLocalPending(16),1);
    const partialInvoice=await seedCollectedReservationFee(partialCancellation.id);
    await owner.query(`INSERT INTO credit_notes(id,invoice_id,credit_note_number,
      amount,currency,reason,issued_at) VALUES($1,$2,$3,5,$4,'Earlier adjustment',now())`,
      [randomUUID(),partialInvoice.id,`RES-PRIOR-${partialCancellation.id}`,
        partialInvoice.currency]);
    assert.equal((await reservations.cancel(user,partialCancellation.id)).status,
      'CANCEL_REQUESTED');
    await owner.query(`INSERT INTO reservation_events(id,reservation_id,event_type,
      previous_status,new_status,event_data,occurred_at)
      VALUES($1,$2,'CANCELLATION_REQUESTED','CONFIRMED','CONFIRMED','{}',$3)`,
      [randomUUID(),partialCancellation.id,originalRequestAt]);
    assert.equal(await commands.drainLocalPending(16),1);
    assert.equal((await reservations.get(user,partialCancellation.id)).status,'CANCELLED');
    const cancellationBalance=(await owner.query(`SELECT i.status,i.grand_total::text AS total,
      i.tax_total::text AS tax_total,
      (SELECT coalesce(sum(amount),0)::text FROM credit_notes WHERE invoice_id=i.id) AS credited,
      (SELECT coalesce(sum(amount_applied),0)::text FROM invoice_settlements
        WHERE invoice_id=i.id) AS collected,
      (SELECT count(*)::int FROM credit_notes WHERE invoice_id=i.id) AS notes
      FROM invoices i WHERE i.id=$1`,[partialInvoice.id])).rows[0];
    assert.equal(cancellationBalance.status,'CREDITED');
    assert.equal(cancellationBalance.total,partialInvoice.grand_total);
    assert.equal(cancellationBalance.tax_total,bill[0].tax_total);
    assert.equal(cancellationBalance.credited,'32.000000');
    assert.equal(cancellationBalance.collected,'10.000000');
    assert.equal(cancellationBalance.notes,2);
    assert.equal(new Prisma.Decimal(cancellationBalance.total)
      .minus(cancellationBalance.credited).minus(cancellationBalance.collected).toFixed(6),
      '0.000000');
    assert.equal(await commands.drainLocalPending(16),0);
    assert.equal((await owner.query(`SELECT count(*)::int AS notes FROM credit_notes
      WHERE invoice_id=$1`,[partialInvoice.id])).rows[0].notes,2);
    const cancellationRefund=(await owner.query(`SELECT amount::text,direction,status
      FROM wallet_transactions WHERE reservation_id=$1`,[partialCancellation.id])).rows;
    assert.deepEqual(cancellationRefund,[{amount:'10.000000',direction:'CREDIT',status:'POSTED'}]);
    console.log('PASS cancellation credits outstanding receivable and refunds collected funds once');
    const race=await Promise.allSettled([
      create(1,user,'race-reservation-A-123'),
      create(1,other,'race-reservation-B-123'),
    ]);
    assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(race.filter(x=>x.status==='rejected').length,1);
    const winner=race.find(x=>x.status==='fulfilled');
    assert.ok(winner&&winner.status==='fulfilled');
    assert.equal(winner.value.status,'PENDING');
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM invoices
      WHERE reservation_id=$1`,[winner.value.id])).rows[0].count,0);
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM reservations
      WHERE evse_id=$1 AND status IN ('PENDING','CONFIRMED','ACTIVE')`,
      [evses[1]])).rows[0].count,1);
    assert.equal(await commands.drainLocalPending(16),1);
    assert.equal((await reservations.get(
      (await owner.query('SELECT user_id FROM reservations WHERE id=$1',
        [winner.value.id])).rows[0].user_id,
      winner.value.id)).status,'CONFIRMED');
    await owner.query(`UPDATE reservations
      SET starts_at=now()-interval '30 minutes',
          ends_at=now()+interval '10 minutes'
      WHERE id=$1`,[winner.value.id]);
    await owner.query(`UPDATE stations SET updated_at=now()-interval '40 minutes'
      WHERE id=$1`,[stations[1]]);
    await owner.query(`UPDATE evses SET updated_at=now()-interval '40 minutes'
      WHERE id=$1`,[evses[1]]);
    await owner.query(`UPDATE charging_devices SET last_connected_at=now()-interval '40 minutes'
      WHERE id=$1`,[devices[1]]);
    await owner.query(`INSERT INTO connector_status_history(id,organization_id,connector_id,
      status,source,recorded_at,created_at)
      VALUES($1,$2,$3,'AVAILABLE','OCPP',now()-interval '31 minutes',
        now()-interval '31 minutes')`,[randomUUID(),org,connectors[1]]);
    for(let minute=31;minute>=19;minute-=2){
      await owner.query(`INSERT INTO charger_events(id,organization_id,charging_device_id,
        protocol_version,action,direction,payload,received_at,processing_status)
        VALUES($1,$2,$3,'2.0.1','Heartbeat','IN','{}',
          now()-($4::int * interval '1 minute'),'PROCESSED')`,
      [randomUUID(),org,devices[1],minute]);
    }
    const noShowInvoice=await seedCollectedReservationFee(winner.value.id);
    assert.equal(await reservations.reconcile(),1);
    assert.equal(await reservations.reconcile(),0);
    assert.equal((await owner.query('SELECT status FROM reservations WHERE id=$1',
      [winner.value.id])).rows[0].status,'NO_SHOW');
    const noShowBalance=(await owner.query(`SELECT i.status,i.grand_total::text AS total,
      (SELECT coalesce(sum(amount),0)::text FROM credit_notes WHERE invoice_id=i.id) AS credited,
      (SELECT coalesce(sum(amount_applied),0)::text FROM invoice_settlements
        WHERE invoice_id=i.id) AS collected
      FROM invoices i WHERE i.id=$1`,[noShowInvoice.id])).rows[0];
    assert.equal(noShowBalance.status,'CREDITED');
    assert.equal(new Prisma.Decimal(noShowBalance.credited).toFixed(6),
      new Prisma.Decimal(noShowBalance.total).minus(10).toFixed(6));
    assert.equal(new Prisma.Decimal(noShowBalance.total).minus(noShowBalance.credited)
      .minus(noShowBalance.collected).toFixed(6),'0.000000');
    assert.equal(await reservations.reconcile(),0);
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM credit_notes
      WHERE invoice_id=$1`,[noShowInvoice.id])).rows[0].count,1);
    console.log('PASS partially collected no-show credits only outstanding receivable once');
    const currentBookingStatus=async(id:string)=>(await owner.query(
      'SELECT status FROM reservations WHERE id=$1',[id])).rows[0].status as string;
    const expiredBeforeSend=await create(1,user,'grace-expired-before-send-123');
    await owner.query(`UPDATE reservations SET starts_at=now()-interval '20 minutes'
      WHERE id=$1`,[expiredBeforeSend.id]);
    await owner.query(`UPDATE charger_commands SET command_payload=jsonb_set(command_payload,
      '{sendNotBefore}',to_jsonb((now()-interval '20 minutes')::text))
      WHERE idempotency_key=$1`,['RESERVE:'+expiredBeforeSend.id]);
    const sentBeforeExpiry=sent.filter(command=>command.action==='ReserveNow').length;
    await commands.drainLocalPending(16);
    assert.equal(sent.filter(command=>command.action==='ReserveNow').length,
      sentBeforeExpiry);
    assert.equal(await currentBookingStatus(expiredBeforeSend.id),'EXPIRED');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoices
      WHERE reservation_id=$1`,[expiredBeforeSend.id])).rows[0].n,0);
    const acceptedTooLate=await create(1,user,'grace-accepted-too-late-123');
    lateAcceptedReservationId=acceptedTooLate.id;
    assert.equal(await commands.drainLocalPending(16),1);
    assert.equal(await currentBookingStatus(acceptedTooLate.id),'EXPIRED');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoices
      WHERE reservation_id=$1`,[acceptedTooLate.id])).rows[0].n,0);
    assert.equal(await commands.drainLocalPending(16),1);
    assert.equal(await currentBookingStatus(acceptedTooLate.id),'EXPIRED');
    assert.equal(sent.at(-1)?.action,'CancelReservation');
    console.log('PASS overdue ReserveNow never sends and late acceptance releases without invoice');
    const offlineNoShow=await create(1,user,'offline-no-show-waiver-123');
    assert.equal(await commands.drainLocalPending(16),1);
    const offlineInvoice=await seedCollectedReservationFee(offlineNoShow.id);
    await owner.query(`UPDATE reservations SET starts_at=now()-interval '30 minutes',
      ends_at=now()+interval '10 minutes' WHERE id=$1`,[offlineNoShow.id]);
    await owner.query(`UPDATE charging_devices SET connection_status='DISCONNECTED'
      WHERE id=$1`,[devices[1]]);
    assert.equal(await reservations.reconcile(),1);
    const waived=(await owner.query(`SELECT e.event_data,
      (SELECT coalesce(sum(amount),0)::text FROM credit_notes
        WHERE invoice_id=$2) AS credited,
      (SELECT coalesce(sum(amount),0)::text FROM wallet_transactions
        WHERE reservation_id=$1 AND direction='CREDIT') AS refunded
      FROM reservation_events e WHERE e.reservation_id=$1 AND e.event_type='NO_SHOW'`,
      [offlineNoShow.id,offlineInvoice.id])).rows[0];
    assert.equal(waived.event_data.reason,'CHARGER_AVAILABILITY_UNPROVEN');
    assert.equal(new Prisma.Decimal(waived.credited).plus(waived.refunded).toFixed(6),
      new Prisma.Decimal(offlineInvoice.grand_total).toFixed(6));
    await owner.query(`UPDATE charging_devices SET connection_status='CONNECTED',
      last_heartbeat_at=now() WHERE id=$1`,[devices[1]]);
    console.log('PASS offline charger waives no-show fee and refunds collected portion');
    const evidenceUser=randomUUID();
    await owner.query(`INSERT INTO users(id,first_name,email,status)
      VALUES($1,'No-show Evidence',$2,'ACTIVE')`,
      [evidenceUser,`no-show-${evidenceUser}@example.test`]);
    const checkNoShowEvidence=async(label:string,index:number,
      change:(fixture:{startAt:Date;graceEnd:Date;eventIds:string[];
        historyIds:string[];closureIds:string[]})=>Promise<void>,waive:boolean,
      graceLagMs=3_000)=>{
      const stationId=stations[index]!,deviceId=devices[index]!,evseId=evses[index]!,
        connectorId=connectors[index]!;
      const startAt=new Date(Date.now()-15*60_000-graceLagMs);
      const graceEnd=new Date(startAt.getTime()+15*60_000);
      const [savedStation,savedDevice,savedEvse,savedConnector]=await Promise.all([
        owner.query('SELECT status,updated_at FROM stations WHERE id=$1',[stationId]),
        owner.query(`SELECT connection_status,last_connected_at,last_heartbeat_at
          FROM charging_devices WHERE id=$1`,[deviceId]),
        owner.query('SELECT status,updated_at FROM evses WHERE id=$1',[evseId]),
        owner.query('SELECT current_status,last_status_at FROM connectors WHERE id=$1',
          [connectorId]),
      ]);
      const eventIds:string[]=[],historyIds:string[]=[],closureIds:string[]=[];
      const reservationId=randomUUID(),invoiceId=randomUUID();
      try{
        await owner.query(`UPDATE stations SET status='ACTIVE',updated_at=$2 WHERE id=$1`,
          [stationId,new Date(startAt.getTime()-60_000)]);
        await owner.query(`UPDATE charging_devices SET connection_status='CONNECTED',
          last_connected_at=$2,last_heartbeat_at=$3 WHERE id=$1`,
          [deviceId,new Date(startAt.getTime()-60_000),
            new Date(graceEnd.getTime()-30_000)]);
        await owner.query(`UPDATE evses SET status='AVAILABLE',updated_at=$2 WHERE id=$1`,
          [evseId,new Date(startAt.getTime()-60_000)]);
        await owner.query(`UPDATE connectors SET current_status='AVAILABLE',
          last_status_at=$2 WHERE id=$1`,[connectorId,
            new Date(graceEnd.getTime()-30_000)]);
        const historyId=randomUUID();historyIds.push(historyId);
        await owner.query(`INSERT INTO connector_status_history(id,organization_id,
          connector_id,status,source,recorded_at,created_at)
          VALUES($1,$2,$3,'AVAILABLE','OCPP',$4,$4)`,
          [historyId,org,connectorId,new Date(startAt.getTime()-30_000)]);
        for(let minute=0;minute<16;minute++){
          const eventId=randomUUID();eventIds.push(eventId);
          await owner.query(`INSERT INTO charger_events(id,organization_id,
            charging_device_id,protocol_version,action,direction,payload,
            received_at,processing_status) VALUES($1,$2,$3,$4,'Heartbeat',
              'IN','{}',$5,'PROCESSED')`,[eventId,org,deviceId,
              index?'2.0.1':'1.6J',new Date(startAt.getTime()-30_000+minute*60_000)]);
        }
        await change({startAt,graceEnd,eventIds,historyIds,closureIds});
        await owner.query(`INSERT INTO reservations(id,organization_id,user_id,
          station_id,charging_device_id,evse_id,connector_id,reservation_code,
          status,starts_at,ends_at,policy_snapshot,reservation_fee,currency)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,'CONFIRMED',$9,$10,$11::jsonb,10,'INR')`,
          [reservationId,org,evidenceUser,stationId,deviceId,evseId,connectorId,
            'no-show-'+reservationId.slice(0,24),startAt,
            graceEnd,JSON.stringify({gracePeriodMinutes:15,
              noShowBehavior:'RETAIN_FEE',noShowFee:'10'})]);
        await owner.query(`INSERT INTO invoices(id,organization_id,user_id,
          reservation_id,invoice_number,currency,subtotal,tax_total,grand_total,
          status,billing_snapshot,issued_at)
          VALUES($1,$2,$3,$4,$5,'INR',10,0,10,'ISSUED','{}',now())`,
          [invoiceId,org,evidenceUser,reservationId,'NOSHOW-'+reservationId.slice(0,24)]);
        await reservations.reconcile();
        const result=(await owner.query(`SELECT r.status,e.event_data,
          COALESCE((SELECT sum(c.amount) FROM credit_notes c
            WHERE c.invoice_id=$2),0)::text AS credited
          FROM reservations r JOIN reservation_events e ON e.reservation_id=r.id
          WHERE r.id=$1 AND e.event_type='NO_SHOW'`,
          [reservationId,invoiceId])).rows[0];
        assert.equal(result?.status,'NO_SHOW',label);
        assert.equal(new Prisma.Decimal(result.credited).toFixed(6),
          waive?'10.000000':'0.000000',label);
        assert.equal(result.event_data.reason==='NO_CHARGING_DURING_GRACE',
          !waive,label);
      }finally{
        await owner.query('DELETE FROM station_closures WHERE id=ANY($1::uuid[])',
          [closureIds]);
        await owner.query('DELETE FROM connector_status_history WHERE id=ANY($1::uuid[])',
          [historyIds]);
        await owner.query('DELETE FROM charger_events WHERE id=ANY($1::uuid[])',
          [eventIds]);
        await owner.query('UPDATE stations SET status=$2,updated_at=$3 WHERE id=$1',
          [stationId,savedStation.rows[0].status,savedStation.rows[0].updated_at]);
        await owner.query(`UPDATE charging_devices SET connection_status=$2,
          last_connected_at=$3,last_heartbeat_at=$4 WHERE id=$1`,
          [deviceId,savedDevice.rows[0].connection_status,
            savedDevice.rows[0].last_connected_at,savedDevice.rows[0].last_heartbeat_at]);
        await owner.query('UPDATE evses SET status=$2,updated_at=$3 WHERE id=$1',
          [evseId,savedEvse.rows[0].status,savedEvse.rows[0].updated_at]);
        await owner.query(`UPDATE connectors SET current_status=$2,last_status_at=$3
          WHERE id=$1`,[connectorId,savedConnector.rows[0].current_status,
            savedConnector.rows[0].last_status_at]);
      }
    };
    await checkNoShowEvidence('heartbeat 30 seconds before grace end',1,
      async()=>{},false);
    await checkNoShowEvidence('repeated Available remains chargeable',1,
      async({startAt,graceEnd,historyIds})=>{
        const historyId=randomUUID();historyIds.push(historyId);
        await owner.query(`INSERT INTO connector_status_history(id,organization_id,
          connector_id,status,source,recorded_at,created_at)
          VALUES($1,$2,$3,'AVAILABLE','OCPP',$4,$4)`,
          [historyId,org,connectors[1],new Date(startAt.getTime()+60_000)]);
        await owner.query('UPDATE evses SET updated_at=$2 WHERE id=$1',
          [evses[1],new Date(graceEnd.getTime()-60_000)]);
      },false);
    await checkNoShowEvidence('1.6J without ControllerStatus remains chargeable',0,
      async()=>{},false,20*60_000);
    await checkNoShowEvidence('disconnected charger waives fee',1,async()=>{
      await owner.query(`UPDATE charging_devices SET connection_status='DISCONNECTED'
        WHERE id=$1`,[devices[1]]);
    },true);
    await checkNoShowEvidence('reconnected charger waives fee',1,
      async({startAt})=>{
        await owner.query('UPDATE charging_devices SET last_connected_at=$2 WHERE id=$1',
          [devices[1],new Date(startAt.getTime()+60_000)]);
      },true);
    await checkNoShowEvidence('heartbeat gap waives fee',1,async({eventIds})=>{
      await owner.query('DELETE FROM charger_events WHERE id=ANY($1::uuid[])',
        [eventIds.slice(-4)]);
    },true);
    await checkNoShowEvidence('connector fault waives fee',1,
      async({startAt,historyIds})=>{
        const historyId=randomUUID();historyIds.push(historyId);
        await owner.query(`INSERT INTO connector_status_history(id,organization_id,
          connector_id,status,source,recorded_at,created_at)
          VALUES($1,$2,$3,'FAULTED','OCPP',$4,$4)`,
          [historyId,org,connectors[1],new Date(startAt.getTime()+60_000)]);
      },true);
    await checkNoShowEvidence('station closure waives fee',1,
      async({startAt,closureIds})=>{
        const closureId=randomUUID();closureIds.push(closureId);
        await owner.query(`INSERT INTO station_closures(id,station_id,starts_at,ends_at)
          VALUES($1,$2,$3,$4)`,[closureId,stations[1],
            new Date(startAt.getTime()+60_000),new Date(startAt.getTime()+120_000)]);
      },true);
    await checkNoShowEvidence('inactive station waives fee',1,async()=>{
      await owner.query("UPDATE stations SET status='INACTIVE' WHERE id=$1",[stations[1]]);
    },true);
    await checkNoShowEvidence('1.6J controller fault waives fee',0,
      async({startAt,eventIds})=>{
        const eventId=randomUUID();eventIds.push(eventId);
        await owner.query(`INSERT INTO charger_events(id,organization_id,
          charging_device_id,protocol_version,action,direction,payload,
          received_at,processing_status) VALUES($1,$2,$3,'1.6J',
            'ControllerStatus','IN',$4::jsonb,$5,'PROCESSED')`,
          [eventId,org,devices[0],JSON.stringify({status:'FAULTED'}),
            new Date(startAt.getTime()+60_000)]);
      },true,20*60_000);
    console.log('PASS no-show fee follows grace heartbeat and physical availability evidence');
    const pendingStaff=await create(1,user,'staff-pending-cancel-123');
    await assert.rejects(staffControls.cancelReservation(other,pendingStaff.id,
      'Read only operator cannot cancel',org),/access denied/i);
    await assert.rejects(staffControls.cancelReservation(manager,pendingStaff.id,
      'Wrong organization cannot cancel',randomUUID()),/access denied/i);
    assert.equal((await staffControls.cancelReservation(admin,pendingStaff.id,
      'Admin waives pending booking')).status,'CANCELLED');
    assert.equal(await currentBookingStatus(pendingStaff.id),'CANCELLED');
    const offlineStaff=await create(1,user,'staff-offline-cancel-123');
    assert.ok(await commands.drainLocalPending(16)>=1);
    assert.equal(await currentBookingStatus(offlineStaff.id),'CONFIRMED');
    const staffInvoice=await seedCollectedReservationFee(offlineStaff.id);
    await owner.query(`UPDATE charging_devices SET connection_status='DISCONNECTED'
      WHERE id=$1`,[devices[1]]);
    const cancelled=await staffControls.cancelReservation(manager,offlineStaff.id,
      'Charger is offline; waive booking fee',org);
    assert.equal(cancelled.status,'CANCELLED');
    assert.equal(await currentBookingStatus(offlineStaff.id),'CANCELLED');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM credit_notes
      WHERE invoice_id=$1`,[staffInvoice.id])).rows[0].n,1);
    assert.equal((await owner.query(`SELECT amount::text FROM wallet_transactions
      WHERE reservation_id=$1`,[offlineStaff.id])).rows[0].amount,'10.000000');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM charger_commands
      WHERE command_type='CANCEL_RESERVATION'
        AND command_payload->>'reservationId'=$1`,[offlineStaff.id])).rows[0].n,0);
    await owner.query(`UPDATE charging_devices SET connection_status='CONNECTED',
      last_heartbeat_at=now() WHERE id=$1`,[devices[1]]);
    const cancelledInFlight=await create(1,user,'staff-inflight-cancel-123');
    cancelDuringReserveId=cancelledInFlight.id;
    assert.equal(await commands.drainLocalPending(16),1);
    assert.equal(await currentBookingStatus(cancelledInFlight.id),'CANCELLED');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoices
      WHERE reservation_id=$1`,[cancelledInFlight.id])).rows[0].n,0);
    assert.equal(await commands.drainLocalPending(16),1);
    assert.equal(await currentBookingStatus(cancelledInFlight.id),'CANCELLED');
    console.log('PASS admin and CPO staff cancellation, read-only/cross-org denial, offline refund and late acceptance');
    // Confirm reservation/charging share the existing reservation_id and
    // the exact preauthorized OCPP idTag rather than creating a disconnected
    // direct-charging session. Charging generates its OWN separate invoice.
    await owner.query(`UPDATE reservations SET starts_at=now()-interval '10 seconds',
      ends_at=now()+interval '5 minutes' WHERE id=$1`,[free.id]);
    // The matching confirmed reservation must be eligible, including when
    // the charger reports the reserved port as RESERVED rather than AVAILABLE.
    await statusRepository.recordStatus(controllerIdentity,'reservation-port-reserved',
      {connectorId:1,status:'Reserved',errorCode:'NoError'},
      {connectorNumber:1,status:'RESERVED',errorCode:null,info:null,
        reportedAt:new Date()});
    const ownerQr=await qr.resolveQr(user,bookedPortQr);
    assert.equal(ownerQr.canStart,true);
    assert.equal(ownerQr.reservationId,free.id);
    const foreignQr=await qr.resolveQr(other,bookedPortQr);
    assert.equal(foreignQr.canStart,false);
    assert.equal(foreignQr.reasonCode,'RESERVED_FOR_ANOTHER_USER');
    console.log('PASS QR confirmed booking owner, RESERVED port and foreign-user denial');
    const [{OcppCustomerStartService},{ChargingTariffSnapshotService},
      {ChargingEvidenceStore},{ChargingDraftInvoiceService},
      {ChargingInvoiceAccrualService}]=await Promise.all([
        import('../dist/modules/ocpp/ocpp-customer-start.service.js'),
        import('../dist/modules/charging/charging-tariff-snapshot.service.js'),
        import('../dist/modules/charging/charging-evidence.store.js'),
        import('../dist/modules/charging/charging-draft-invoice.service.js'),
        import('../dist/modules/charging/charging-invoice-accrual.service.js'),
      ]);
    const starts=new OcppCustomerStartService(prisma,new ChargingTariffSnapshotService(),admission);
    const connectorQr='reservation-cancellation-pending-qr';
    await owner.query(`INSERT INTO qr_codes(id,organization_id,station_id,evse_id,
      connector_id,public_code_hash,status,issued_at)
      VALUES($1,$2,$3,$4,$5,$6,'ACTIVE',now())`,
      [randomUUID(),org,stations[0],evses[0],connectors[0],
        createHash('sha256').update(connectorQr).digest('hex')]);
    const cancellationGateId=randomUUID();
    await owner.query(`INSERT INTO charger_commands(id,organization_id,
      charging_device_id,command_type,protocol_version,command_payload,
      status,idempotency_key,requested_at,expires_at)
      VALUES($1,$2,$3,'CANCEL_RESERVATION','1.6J',$4::jsonb,
        'PENDING',$5,now(),now()+interval '5 minutes')`,
      [cancellationGateId,org,devices[0],JSON.stringify({action:'CancelReservation',
        reservationId:free.id}),`CANCEL_RES:${free.id}`]);
    for(const status of ['PENDING','SENDING','ACKNOWLEDGED','UNKNOWN']){
      await owner.query('UPDATE charger_commands SET status=$2 WHERE id=$1',
        [cancellationGateId,status]);
      const blocked=await qr.resolveQr(user,connectorQr);
      assert.equal(blocked.canStart,false,status);
      assert.equal(blocked.reasonCode,'RESERVATION_CANCELLATION_PENDING',status);
      await assert.rejects(starts.requestStart(user,{
        connectorId:connectors[0]!,idempotencyKey:`pending-cancel-start-${status}`,
      }),{code:'RESERVATION_CANCELLATION_PENDING'});
    }
    await owner.query("UPDATE charger_commands SET status='REJECTED' WHERE id=$1",
      [cancellationGateId]);
    assert.equal((await qr.resolveQr(user,connectorQr)).canStart,true);
    console.log('PASS QR and Start share cancellation command status gate');
    const started=await starts.requestStart(user,{
      connectorId:connectors[0]!,idempotencyKey:'linked-reservation-session-123',
    });
    const link=(await owner.query(`SELECT reservation_id,charging_token_id,
      authorization_id,status FROM charging_sessions WHERE id=$1`,
      [started.sessionId])).rows[0];
    assert.equal(link.reservation_id,free.id);
    const bookingToken=(await owner.query(`SELECT policy_snapshot->>'chargingTokenId' AS token_id
      FROM reservations WHERE id=$1`,[free.id])).rows[0].token_id;
    assert.equal(link.charging_token_id,bookingToken);
    assert.equal((await owner.query('SELECT status FROM reservations WHERE id=$1',
      [free.id])).rows[0].status,'CONFIRMED');
    const store=new ChargingEvidenceStore(prisma);
    const port={organizationId:org,stationId:stations[0]!,deviceId:devices[0]!,
      evseId:evses[0]!,connectorId:connectors[0]!};
    const initial=new Date(),last=new Date(initial.getTime()+50);
    await store.ingest({sessionId:started.sessionId,port,source:'OCPP_1_6J',
      eventKey:'reservation-physical-start',type:'TRANSACTION_STARTED',
      occurredAt:initial,protocolTransactionId:'9001',meterWh:'100'});
    assert.equal((await owner.query('SELECT status FROM reservations WHERE id=$1',
      [free.id])).rows[0].status,'ACTIVE');
    await store.ingest({sessionId:started.sessionId,port,source:'OCPP_1_6J',
      eventKey:'reservation-physical-end',type:'TRANSACTION_ENDED',
      occurredAt:last,protocolTransactionId:'9001',meterWh:'1500'});
    assert.equal((await owner.query('SELECT status FROM reservations WHERE id=$1',
      [free.id])).rows[0].status,'COMPLETED');
    const chargingInvoice=new ChargingInvoiceAccrualService(prisma,
      new ChargingDraftInvoiceService(prisma));
    const accrued=await chargingInvoice.accrue(started.sessionId);
    assert.equal(Number(accrued.amount),14);
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM invoices
      WHERE reservation_id=$1`,[free.id])).rows[0].count,0);
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM invoices
      WHERE charging_session_id=$1`,[started.sessionId])).rows[0].count,1);
    const chargedInvoices=await invoices.list(user,{page:1,limit:20,sortOrder:'desc'});
    const energyInvoice=chargedInvoices.data.find(x=>x.chargingSessionId===started.sessionId);
    assert.equal(energyInvoice?.invoiceType,'CHARGING');
    assert.equal(energyInvoice?.reservationId,null);
    assert.equal((await invoices.get(user,energyInvoice!.id)).invoiceType,'CHARGING');
    const chargedTax=await owner.query(`SELECT tax_total::text AS tax,
      grand_total::text AS total FROM invoices WHERE id=$1`,[energyInvoice!.id]);
    assert.equal(chargedTax.rows[0].tax,'2.135593');
    assert.equal(chargedTax.rows[0].total,'14.000000');
    assert.equal((await wallet.balances(user,{currency:'INR'})).outstandingBills[0]!.amountDue,
      '14.000000');
    await owner.query(`UPDATE platform_settings SET tax_rate=0,
      tax_inclusive=false WHERE id=$1`,[platformPolicyId]);
    assert.equal((await invoices.get(user,bill[0].id)).taxTotal,'6.40678');
    assert.equal((await invoices.get(user,energyInvoice!.id)).taxTotal,'2.135593');
    console.log('PASS linked reservation idTag, physical completion, separate charging invoice and wallet debt');
    // A physical end remains FINISHING until the charger reports Available.
    await reportAvailableAfter('reservation-physical-disconnect',last);
    const rejectedBooking=await create(0,user,'reserve-rejected-1234');
    rejectNextReserve=true;
    assert.ok(await commands.drainLocalPending(16)>=1);
    assert.equal((await reservations.get(user,rejectedBooking.id)).status,'EXPIRED');
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM invoices
      WHERE reservation_id=$1`,[rejectedBooking.id])).rows[0].count,0);
    const cancelledAfterRejection=await create(0,user,'cancel-after-rejection-1234');
    assert.ok(await commands.drainLocalPending(16)>=1);
    assert.equal((await reservations.get(user,cancelledAfterRejection.id)).status,'CONFIRMED');
    rejectNextCancel=true;
    const oldCancel=await reservations.cancel(user,cancelledAfterRejection.id);
    assert.equal(oldCancel.status,'CANCEL_REQUESTED');
    assert.ok(await commands.drainLocalPending(16)>=1);
    assert.equal((await reservations.get(user,cancelledAfterRejection.id)).status,'CONFIRMED');
    const retry=await reservations.cancel(user,cancelledAfterRejection.id);
    assert.notEqual(retry.commandId,oldCancel.commandId);
    assert.ok(await commands.drainLocalPending(16)>=1);
    assert.equal((await reservations.get(user,cancelledAfterRejection.id)).status,'CANCELLED');
    const commandState=async(id:string)=>(await owner.query(
      'SELECT status,error_code,sent_at FROM charger_commands WHERE id=$1',[id])).rows[0];
    const retryNow=(id:string)=>owner.query(`UPDATE charger_commands SET command_payload=
      jsonb_set(command_payload,'{sendNotBefore}',to_jsonb($2::text)) WHERE id=$1`,
      [id,new Date(Date.now()-1000).toISOString()]);
    for(const [idx,version] of (['1.6J','2.0.1'] as const).entries()){
      const cancelled=(from:number)=>sent.slice(from).filter(call=>
        call.device===devices[idx]&&call.action==='CancelReservation').length;
      const confirmed=async(key:string)=>{
        const id=(await create(idx,user,`${key}-${idx}-fixture-123`)).id;
        assert.ok(await commands.drainLocalPending(16)>=1);
        assert.equal(await currentBookingStatus(id),'CONFIRMED');
        // First request, before the cutoff: it must still decide the late fee.
        await owner.query(`INSERT INTO reservation_events(
          id,reservation_id,event_type,previous_status,new_status,event_data,occurred_at)
          VALUES($1,$2,'CANCELLATION_REQUESTED','CONFIRMED','CONFIRMED','{}',$3)`,
        [randomUUID(),id,originalRequestAt]);
        return id;
      };
      const assertCancelled=async(id:string,commandId:string,from:number)=>{
        assert.equal(cancelled(from),1);
        assert.equal((await commandState(commandId)).status,'ACKNOWLEDGED');
        assert.equal(await currentBookingStatus(id),'CANCELLED');
        await commands.drainLocalPending(16);
        assert.equal(cancelled(from),1);
        if(idx)assert.equal((await owner.query(`SELECT i.grand_total=sum(n.amount) AS credited
          FROM invoices i JOIN credit_notes n ON n.invoice_id=i.id
          WHERE i.reservation_id=$1 GROUP BY i.id`,[id])).rows[0].credited,true);
      };
      for(const reason of ['socket dropped','queue busy']){
        const id=await confirmed(`unsent-${reason.replace(' ','-')}`),from=sent.length;
        const {commandId}=await reservations.cancel(user,id);
        assert.ok(commandId);
        unsentNext=reason;
        const before=Date.now();
        assert.ok(await commands.drainLocalPending(16)>=1);
        assert.deepEqual(await commandState(commandId),{status:'PENDING',error_code:null,sent_at:null});
        const retryAt=(await owner.query(`SELECT command_payload->>'sendNotBefore' AS at
          FROM charger_commands WHERE id=$1`,[commandId])).rows[0].at;
        assert.ok(new Date(retryAt).getTime()>=before+5_000);
        assert.equal((await reservations.cancel(user,id)).commandId,commandId);
        await commands.drainLocalPending(16);
        assert.equal(await commands.dispatch(commandId),false);
        assert.equal(cancelled(from),0,'No resend before the retry delay');
        await retryNow(commandId);
        // Two workers holding the same retry still write one frame.
        await Promise.all([commands.dispatch(commandId),commands.dispatch(commandId)]);
        await assertCancelled(id,commandId,from);
      }
      const offlineId=await confirmed('cancel-while-offline'),from=sent.length;
      chargersOnline=false;
      const offlineCancel=await reservations.cancel(user,offlineId);
      assert.ok(offlineCancel.commandId);
      assert.equal(await commands.drainLocalPending(16),0);
      assert.equal(await commands.dispatch(offlineCancel.commandId),false);
      assert.equal((await commandState(offlineCancel.commandId)).status,'PENDING');
      chargersOnline=true;
      assert.ok(await commands.drainLocalPending(16)>=1);
      await assertCancelled(offlineId,offlineCancel.commandId,from);

      const unsentReserve=await create(idx,user,`unsent-reserve-${idx}-fixture-123`);
      const reserveId=(await owner.query('SELECT id FROM charger_commands WHERE idempotency_key=$1',
        ['RESERVE:'+unsentReserve.id])).rows[0].id;
      unsentNext='socket dropped';
      assert.ok(await commands.drainLocalPending(16)>=1);
      assert.deepEqual(await commandState(reserveId),
        {status:'UNKNOWN',error_code:'EXPIRED_BEFORE_SEND',sent_at:null});
      assert.equal(await currentBookingStatus(unsentReserve.id),'PENDING');
      await owner.query("UPDATE reservations SET status='EXPIRED' WHERE id=$1",[unsentReserve.id]);
      console.log(`PASS ${version} unsent CancelReservation is delivered once later; unsent ReserveNow is not resent`);
    }
    const expiringId=(await create(0,user,'unsent-cancel-expires-1234')).id;
    assert.ok(await commands.drainLocalPending(16)>=1);
    const expiring=await reservations.cancel(user,expiringId);
    assert.ok(expiring.commandId);
    unsentNext='queue busy';
    assert.ok(await commands.drainLocalPending(16)>=1);
    await retryNow(expiring.commandId);
    await owner.query("UPDATE charger_commands SET expires_at=now()-interval '1 second' WHERE id=$1",
      [expiring.commandId]);
    const beforeExpiry=sent.length;
    await commands.drainLocalPending(16);
    await commands.reconcileExpired();
    assert.equal(sent.length,beforeExpiry);
    assert.deepEqual(await commandState(expiring.commandId),
      {status:'UNKNOWN',error_code:'EXPIRED_BEFORE_SEND',sent_at:null});
    await owner.query("UPDATE reservations SET status='EXPIRED' WHERE id=$1",[expiringId]);
    console.log('PASS requeued cancellation that expires while waiting is never sent');
    const unconfirmedCancel=await create(0,user,'cancel-timeout-reservation-1234');
    assert.ok(await commands.drainLocalPending(16)>=1);
    timeoutNextCancel=true;
    const cancelRequest=await reservations.cancel(user,unconfirmedCancel.id);
    assert.ok(await commands.drainLocalPending(16)>=1);
    assert.equal((await reservations.get(user,unconfirmedCancel.id)).status,'CONFIRMED');
    assert.equal((await owner.query(`SELECT status FROM charger_commands WHERE id=$1`,
      [cancelRequest.commandId])).rows[0].status,'UNKNOWN');
    const duplicateCancel=await reservations.cancel(user,unconfirmedCancel.id);
    assert.equal(duplicateCancel.commandId,cancelRequest.commandId);
    const uncertain=await create(1,user,'reserve-timeout-unknown-1234');
    timeoutNextReserve=true;
    assert.ok(await commands.drainLocalPending(16)>=1);
    const unknown=(await owner.query(`SELECT status FROM charger_commands
      WHERE idempotency_key=$1`,['RESERVE:'+uncertain.id])).rows[0].status;
    assert.equal(unknown,'UNKNOWN');
    assert.equal((await reservations.get(user,uncertain.id)).status,'PENDING');
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM invoices
      WHERE reservation_id=$1`,[uncertain.id])).rows[0].count,0);
    console.log('PASS ReserveNow rejection/timeout, CancelReservation acceptance/rejection/timeout and safe retry');

    const activeId=randomUUID();
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,
      station_id,charging_device_id,evse_id,connector_id,status,start_source,started_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,'CHARGING','APP',now())`,
      [activeId,org,other,stations[0],devices[0],evses[0],connectors[0]]);
    await owner.query(`UPDATE evses SET status='CHARGING' WHERE id=$1`,[evses[0]]);
    await owner.query(`UPDATE connectors SET current_status='CHARGING' WHERE id=$1`,[connectors[0]]);
    const tomorrow=new Date(Math.ceil((Date.now()+90000000)/300000)*300000);
    const localDay=Object.fromEntries(new Intl.DateTimeFormat('en-US',{
      timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit',
    }).formatToParts(tomorrow).map(p=>[p.type,p.value]));
    const futureSlots=await reservations.slots(stations[0]!,
      localDay.year+'-'+localDay.month+'-'+localDay.day);
    const choice=futureSlots.slots.find(x=>x.evseId===evses[0]&&
      x.startsAt===tomorrow.toISOString());
    assert.ok(choice);
    assert.equal(choice.provisional,true);
    assert.equal(choice.physicalEndUnverified,true);
    const deferred=await reservations.create(user,{
      evseId:evses[0]!,startsAt:tomorrow.toISOString(),
      endsAt:new Date(tomorrow.getTime()+300000).toISOString(),
      idempotencyKey:'future-while-charging-123',
    });
    assert.equal(deferred.status,'PENDING');
    assert.equal((await owner.query('SELECT status FROM reservations WHERE id=$1',
      [deferred.id])).rows[0].status,'PENDING');
    await assert.rejects(reservations.create(other,{
      evseId:evses[0]!,startsAt:tomorrow.toISOString(),
      endsAt:new Date(tomorrow.getTime()+300000).toISOString(),
      idempotencyKey:'future-overlap-conflict-123',
    }));
    console.log('PASS active charger permits provisional future booking, forbids overlapping booking');
    // End the earlier synthetic UNKNOWN-cancel fixture after testing it.
    // It otherwise remains CONFIRMED and would legitimately appear in the
    // next bounded EVSE lookup, masking this standalone index/window test.
    await owner.query(`UPDATE reservations SET status='EXPIRED' WHERE id=$1`,
      [unconfirmedCancel.id]);
    // After the synthetic physical session ends, test only selected EVSE +
    // active/near-future reservations, never the entire future calendar.
    await owner.query(`UPDATE charging_sessions SET status='COMPLETED' WHERE id=$1`,
      [activeId]);
    await reportAvailable('post-physical-reservation-available');
    const closeId=randomUUID(),closeFrom=new Date(Date.now()+5*60000),
      closeUntil=new Date(closeFrom.getTime()+5*60000);
    await owner.query(`INSERT INTO reservations(
      id,organization_id,user_id,station_id,charging_device_id,evse_id,
      connector_id,reservation_code,status,starts_at,ends_at,
      policy_snapshot,reservation_fee,currency)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'PENDING',$9,$10,'{}',0,'INR')`,
      [closeId,org,user,stations[0],devices[0],evses[0],connectors[0],
        'soon-lookup-'+closeId.slice(0,12),closeFrom,closeUntil]);
    const { findRelevantChargingReservations,CHARGING_RESERVATION_LOOKAHEAD_MS } =
      await import('../dist/modules/reservations/charging-reservation-lookup.js');
    assert.equal(CHARGING_RESERVATION_LOOKAHEAD_MS,15*60000);
    const relevant=await prisma.withPlatformTransaction(tx=>
      findRelevantChargingReservations(tx,evses[0]!,new Date()));
    assert.deepEqual(relevant.map(x=>x.id),[closeId]);
    const otherEvseBookings=await prisma.withPlatformTransaction(tx=>
      findRelevantChargingReservations(tx,evses[1]!,new Date()));
    assert.ok(!otherEvseBookings.some(x=>x.id===closeId));
    const soonQr=await qr.resolveQr(other,bookedPortQr);
    assert.equal(soonQr.canStart,false);
    assert.equal(soonQr.reasonCode,'UPCOMING_RESERVATION');
    await assert.rejects(starts.requestStart(other,{
      connectorId:connectors[0]!,idempotencyKey:'start-near-future-booking-123',
    }),/reservation starting soon/);
    // Mark the near-term booking inactive: distant (>15min) reservations
    // must remain invisible to the charging-start lookup.
    await owner.query(`UPDATE reservations SET status='EXPIRED' WHERE id=$1`,[closeId]);
    const after=await prisma.withPlatformTransaction(tx=>
      findRelevantChargingReservations(tx,evses[0]!,new Date()));
    assert.equal(after.length,0);
    const distantQr=await qr.resolveQr(other,freeQr);
    assert.equal(distantQr.canStart,true);
    assert.equal(distantQr.reservationId,null);
    const relevantIndex=await owner.query(`SELECT indexname FROM pg_indexes
      WHERE tablename='reservations' AND
        indexname='ix_reservations_evse_relevant_time'`);
    assert.equal(relevantIndex.rows.length,1);
    console.log('PASS selected-EVSE DB filtering, bounded upcoming blocker, distant booking excluded, partial index');
    const totals=await owner.query(`SELECT
      (SELECT count(*)::int FROM payments) AS payments,
      (SELECT count(*)::int FROM wallet_transactions) AS wallets,
      (SELECT count(*)::int FROM invoice_settlements) AS settlements`);
    assert.deepEqual(totals.rows[0],{payments:4,wallets:4,settlements:4},
      'Only the four seeded reservation payments and policy refunds may exist');
    const [{AppModule},{OcppCommandWorker},{SessionTokenService},
      {HttpExceptionFilter},{RejectNulPipe},{OTP_DELIVERY}]=await Promise.all([
      import('../dist/app.module.js'),
      import('../dist/modules/ocpp/ocpp-command-worker.service.js'),
      import('../dist/modules/auth/session-tokens.js'),
      import('../dist/common/http-exception.filter.js'),
      import('../dist/common/reject-nul.pipe.js'),
      import('../dist/modules/auth/auth.service.js'),
    ]);
    const module=await Test.createTestingModule({imports:[AppModule]})
      .overrideProvider(OcppCommandWorker).useValue({notifyCommitted() {}})
      .overrideProvider(OTP_DELIVERY).useValue({send:async()=>{throw new Error('OTP not used')}})
      .compile();
    const app=module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    app.enableVersioning({type:VersioningType.URI,defaultVersion:'1'});
    app.useGlobalPipes(new RejectNulPipe(),new ValidationPipe({whitelist:true,
      forbidNonWhitelisted:true,transform:true}));
    app.useGlobalFilters(new HttpExceptionFilter());
    try{
      await app.init();await app.getHttpAdapter().getInstance().ready();
      for(let i=0;i<devices.length;i++)
        app.get(OcppAdmissionState).bind(devices[i]!,credentialIds[i]!,1n);
      const tokens=new SessionTokenService(prisma,
        Buffer.from(process.env.AUTH_SIGNING_KEY_BASE64,'base64'));
      const ownerToken=(await tokens.issue(user)).accessToken;
      const otherToken=(await tokens.issue(other)).accessToken;
      const managerToken=(await tokens.issue(manager)).accessToken;
      const adminToken=(await tokens.issue(admin)).accessToken;
      const request=(method:'GET'|'POST',path:string,token:string,payload?:object)=>
        app.inject({method,url:`/api/v1${path}`,payload,
          headers:{authorization:`Bearer ${token}`}});
      const startMs=Math.ceil((Date.now()+5*60000)/300000)*300000;
      const stationDate=new Date(startMs+330*60000).toISOString().slice(0,10);
      const slots=await app.inject({method:'GET',url:
        `/api/v1/stations/${stations[0]}/reservation-slots?date=${stationDate}`});
      assert.equal(slots.statusCode,200,slots.body);
      assert.equal(slots.json().data.stationId,stations[0]);
      assert.ok(Array.isArray(slots.json().data.slots));
      const compatibleVehicle=randomUUID(),incompatibleVehicle=randomUUID(),
        dcVehicle=randomUUID(),dcConnector=randomUUID();
      await owner.query(`INSERT INTO vehicles(id,user_id,brand,model) VALUES
        ($1,$4,'Test','Compatible'),($2,$4,'Test','Incompatible'),
        ($3,$4,'Test','DC Compatible')`,
        [compatibleVehicle,incompatibleVehicle,dcVehicle,user]);
      await owner.query(`INSERT INTO vehicle_connectors(
        vehicle_id,connector_standard,charging_type) VALUES
        ($1,'Type 2','AC'),($2,'CHADEMO','DC'),($3,'IEC_62196_T2_COMBO','DC')`,
        [compatibleVehicle,incompatibleVehicle,dcVehicle]);
      await owner.query(`INSERT INTO connectors(id,organization_id,station_id,
        charging_device_id,evse_id,connector_number,connector_standard,power_type,current_status,last_status_at)
        VALUES($1,$2,$3,$4,$5,2,'CCS2','DC','AVAILABLE',$6)`,
        [dcConnector,org,stations[0],devices[0],evses[0],new Date()]);
      const bookingBody={evseId:evses[0]!,startsAt:new Date(startMs).toISOString(),
        endsAt:new Date(startMs+300000).toISOString(),
        vehicleId:compatibleVehicle,idempotencyKey:'http-reservation-owner-123'};
      const beforeIncompatible=(await owner.query(`SELECT
        (SELECT count(*)::int FROM reservations) AS reservations,
        (SELECT count(*)::int FROM charger_commands) AS commands,
        (SELECT count(*)::int FROM outbox_events) AS outbox`)).rows[0];
      const incompatible=await request('POST','/reservations',ownerToken,
        {...bookingBody,vehicleId:incompatibleVehicle});
      assert.equal(incompatible.statusCode,409,incompatible.body);
      assert.equal(incompatible.json().error.code,'VEHICLE_CONNECTOR_INCOMPATIBLE');
      assert.deepEqual((await owner.query(`SELECT
        (SELECT count(*)::int FROM reservations) AS reservations,
        (SELECT count(*)::int FROM charger_commands) AS commands,
        (SELECT count(*)::int FROM outbox_events) AS outbox`)).rows[0],beforeIncompatible);
      const booked=await alongsideCpoWrite('reservation booking',()=>
        request('POST','/reservations',ownerToken,bookingBody));
      assert.equal(booked.statusCode,201,booked.body);
      const bookedId=booked.json().data.id as string;
      assert.equal(booked.json().data.status,'PENDING');
      const replay=await request('POST','/reservations',ownerToken,bookingBody);
      assert.equal(replay.statusCode,201,replay.body);
      assert.equal(replay.json().data.id,bookedId);
      const withOffset=(millis:number,offsetMinutes:number)=>
        new Date(millis+offsetMinutes*60_000).toISOString().replace('Z',
          `${offsetMinutes<0?'-':'+'}${String(Math.floor(Math.abs(offsetMinutes)/60)).padStart(2,'0')}:${String(Math.abs(offsetMinutes)%60).padStart(2,'0')}`);
      for(const offsetMinutes of [330,-300]){
        const sameInstant=await request('POST','/reservations',ownerToken,{
          ...bookingBody,startsAt:withOffset(startMs,offsetMinutes),
          endsAt:withOffset(startMs+300000,offsetMinutes)});
        assert.equal(sameInstant.statusCode,201,sameInstant.body);
        assert.equal(sameInstant.json().data.id,bookedId);
        assert.equal(sameInstant.json().data.startsAt,bookingBody.startsAt);
      }
      const storedInstant=await owner.query('SELECT starts_at,ends_at FROM reservations WHERE id=$1',
        [bookedId]);
      assert.equal(storedInstant.rows[0].starts_at.toISOString(),bookingBody.startsAt);
      assert.equal(storedInstant.rows[0].ends_at.toISOString(),bookingBody.endsAt);
      for(const invalidStart of [bookingBody.startsAt.slice(0,-1),
        '2028-02-30T10:00:00Z','2028-01-01T10:00:00+24:00']){
        const invalid=await request('POST','/reservations',ownerToken,{
          ...bookingBody,startsAt:invalidStart});
        assert.equal(invalid.statusCode,400,invalid.body);
      }
      const changedVehicle=await request('POST','/reservations',ownerToken,
        {...bookingBody,vehicleId:dcVehicle});
      assert.equal(changedVehicle.statusCode,409,changedVehicle.body);
      assert.equal(changedVehicle.json().error.code,'IDEMPOTENCY_CONFLICT');
      assert.equal((await owner.query('SELECT vehicle_id FROM reservations WHERE id=$1',
        [bookedId])).rows[0].vehicle_id,compatibleVehicle);
      const dcBooking=await request('POST','/reservations',ownerToken,{
        ...bookingBody,startsAt:new Date(startMs+600000).toISOString(),
        endsAt:new Date(startMs+900000).toISOString(),vehicleId:dcVehicle,
        idempotencyKey:'http-reservation-dc-port-123'});
      assert.equal(dcBooking.statusCode,201,dcBooking.body);
      assert.equal((await owner.query('SELECT connector_id FROM reservations WHERE id=$1',
        [dcBooking.json().data.id])).rows[0].connector_id,dcConnector);
      const commandId=(await owner.query(`SELECT id FROM charger_commands
        WHERE command_type='RESERVE' AND command_payload->>'reservationId'=$1`,
        [bookedId])).rows[0].id as string;
      const beforeDenied=(await owner.query(`SELECT
        (SELECT count(*)::int FROM reservations) AS reservations,
        (SELECT count(*)::int FROM charger_commands) AS commands,
        (SELECT count(*)::int FROM outbox_events) AS outbox,
        (SELECT count(*)::int FROM invoice_settlements) AS settlements`)).rows[0];
      const overlap=await request('POST','/reservations',otherToken,
        {...bookingBody,idempotencyKey:'http-reservation-overlap-123'});
      assert.equal(overlap.statusCode,409,overlap.body);
      assert.equal((await request('GET',`/reservations/${bookedId}`,otherToken)).statusCode,404);
      assert.equal((await request('POST',`/reservations/${bookedId}/cancel`,otherToken)).statusCode,404);
      assert.deepEqual((await owner.query(`SELECT
        (SELECT count(*)::int FROM reservations) AS reservations,
        (SELECT count(*)::int FROM charger_commands) AS commands,
        (SELECT count(*)::int FROM outbox_events) AS outbox,
        (SELECT count(*)::int FROM invoice_settlements) AS settlements`)).rows[0],beforeDenied);
      assert.equal((await request('GET',`/reservations/${bookedId}`,ownerToken))
        .json().data.status,'PENDING');
      await commands.dispatch(commandId);
      assert.equal((await request('GET',`/reservations/${bookedId}`,ownerToken))
        .json().data.status,'CONFIRMED');
      const cancelled=await request('POST',`/reservations/${bookedId}/cancel`,ownerToken);
      assert.equal(cancelled.statusCode,200,cancelled.body);
      assert.equal(cancelled.json().data.status,'CANCEL_REQUESTED');
      const cancelId=(await owner.query(`SELECT id FROM charger_commands WHERE
        command_type='CANCEL_RESERVATION' AND command_payload->>'reservationId'=$1`,
        [bookedId])).rows[0].id as string;
      await commands.dispatch(cancelId);
      assert.equal((await request('GET',`/reservations/${bookedId}`,ownerToken))
        .json().data.status,'CANCELLED');
      assert.equal((await owner.query('SELECT count(*)::int AS n FROM invoices WHERE reservation_id=$1',
        [bookedId])).rows[0].n,0);
      console.log('PASS authenticated HTTP reservation booking, overlap, ownership and cancellation');
      await owner.query("UPDATE reservations SET status='EXPIRED' WHERE id=$1",
        [dcBooking.json().data.id]);
      const adminBooking=await create(0,user,'http-admin-staff-cancel-123');
      const adminPath=`/admin/reservations/${adminBooking.id}/cancel`;
      const deniedAdmin=await request('POST',adminPath,ownerToken,
        {reason:'Customer cannot use staff cancellation'});
      assert.equal(deniedAdmin.statusCode,403,deniedAdmin.body);
      const invalidAdmin=await request('POST',adminPath,adminToken,{reason:'   '});
      assert.equal(invalidAdmin.statusCode,400,invalidAdmin.body);
      assert.equal(await currentBookingStatus(adminBooking.id),'PENDING');
      const adminCancelled=await request('POST',adminPath,adminToken,
        {reason:'Super Admin waives booking'});
      assert.equal(adminCancelled.statusCode,201,adminCancelled.body);
      assert.equal(adminCancelled.json().data.status,'CANCELLED');
      const cpoBooking=await create(0,user,'http-cpo-staff-cancel-123');
      const cpoPath=`/organizations/${org}/reservations/${cpoBooking.id}/cancel`;
      const deniedCpo=await request('POST',cpoPath,otherToken,
        {reason:'Read only operator cannot cancel'});
      assert.equal(deniedCpo.statusCode,403,deniedCpo.body);
      const crossCpo=await request('POST',
        `/organizations/${randomUUID()}/reservations/${cpoBooking.id}/cancel`,
        managerToken,{reason:'Wrong organization'});
      assert.equal(crossCpo.statusCode,403,crossCpo.body);
      const invalidCpo=await request('POST',cpoPath,managerToken,{reason:'   '});
      assert.equal(invalidCpo.statusCode,400,invalidCpo.body);
      assert.equal(await currentBookingStatus(cpoBooking.id),'PENDING');
      const cpoCancelled=await request('POST',cpoPath,managerToken,
        {reason:'CPO manager waives booking'});
      assert.equal(cpoCancelled.statusCode,201,cpoCancelled.body);
      assert.equal(cpoCancelled.json().data.status,'CANCELLED');
      console.log('PASS admin/CPO cancellation HTTP permissions, input validation and response');
    }finally{await app.close();}
    // The earlier independent scenarios may leave an actionable booking
    // inside the 15-minute lookup window. Retire only those completed test
    // fixtures before exercising a fresh reservation start lifecycle.
    await owner.query(`UPDATE reservations SET status='EXPIRED'
      WHERE evse_id=$1 AND status IN ('PENDING','CONFIRMED')`,[evses[0]]);
    const {ChargingReconciliationService}=await import(
      '../dist/modules/charging/charging-reconciliation.service.js');
    const recovery=new ChargingReconciliationService(prisma);
    const confirmedBooking=async(key:string)=>{
      const booking=await create(0,user,key);
      const command=(await owner.query(`SELECT id FROM charger_commands
        WHERE idempotency_key=$1`,['RESERVE:'+booking.id])).rows[0].id as string;
      await commands.dispatch(command);
      assert.equal((await reservations.get(user,booking.id)).status,'CONFIRMED');
      await owner.query(`UPDATE reservations SET starts_at=now()-interval '1 minute'
        WHERE id=$1`,[booking.id]);
      return booking;
    };
    const bookingState=async(id:string)=>(await owner.query(`SELECT r.status,
      t.status AS token_status FROM reservations r JOIN charging_tokens t
      ON t.id=(r.policy_snapshot->>'chargingTokenId')::uuid WHERE r.id=$1`,[id])).rows[0];
    const rejectedStartBooking=await confirmedBooking('start-reject-booking-123');
    const currentBooking=await prisma.withPlatformTransaction(tx=>
      findRelevantChargingReservations(tx,evses[0]!,new Date()));
    assert.deepEqual(currentBooking.map(row=>row.id),[rejectedStartBooking.id]);
    const firstStart=await starts.requestStart(user,{
      connectorId:connectors[0]!,idempotencyKey:'first-reserved-start-123'});
    assert.equal((await bookingState(rejectedStartBooking.id)).status,'CONFIRMED');
    await assert.rejects(reservations.cancel(user,rejectedStartBooking.id),
      /Charging request or physical transaction/);
    await assert.rejects(starts.requestStart(user,{
      connectorId:connectors[0]!,idempotencyKey:'duplicate-reserved-start-123'}),
    /active charging|EVSE/i);
    await owner.query(`UPDATE charger_commands SET status='REJECTED',
      error_code='CHARGER_REJECTED' WHERE id=$1`,[firstStart.commandId]);
    assert.equal(await recovery.reconcileRejected(),1);
    assert.equal((await bookingState(rejectedStartBooking.id)).token_status,'ACTIVE');
    assert.equal((await owner.query('SELECT status FROM charging_sessions WHERE id=$1',
      [firstStart.sessionId])).rows[0].status,'FAILED');
    const retriedStart=await starts.requestStart(user,{
      connectorId:connectors[0]!,idempotencyKey:'retry-reserved-start-123'});
    assert.notEqual(retriedStart.sessionId,firstStart.sessionId);
    const credentials=(await owner.query(`SELECT id,charging_token_id,authorization_id
      FROM charging_sessions WHERE id IN ($1,$2) ORDER BY id`,
      [firstStart.sessionId,retriedStart.sessionId])).rows;
    assert.equal(credentials.length,2);
    assert.equal(credentials[0].charging_token_id,credentials[1].charging_token_id);
    assert.notEqual(credentials[0].authorization_id,credentials[1].authorization_id);
    assert.equal((await owner.query(`SELECT status FROM charging_authorizations
      WHERE id=(SELECT authorization_id FROM charging_sessions WHERE id=$1)`,
      [firstStart.sessionId])).rows[0].status,'EXPIRED');
    assert.equal((await owner.query(`SELECT status FROM charging_authorizations
      WHERE id=(SELECT authorization_id FROM charging_sessions WHERE id=$1)`,
      [retriedStart.sessionId])).rows[0].status,'AUTHORIZED');
    assert.equal((await bookingState(rejectedStartBooking.id)).status,'CONFIRMED');
    const retryStartAt=new Date();
    const reservationToken=credentials[0].charging_token_id as string;
    const originalExpiry=(await owner.query(`SELECT valid_until FROM charging_tokens
      WHERE id=$1`,[reservationToken])).rows[0].valid_until as Date;
    await owner.query(`UPDATE charging_tokens SET valid_until=$2 WHERE id=$1`,
      [reservationToken,new Date(retryStartAt.getTime()-1000)]);
    await assert.rejects(store.ingest({sessionId:retriedStart.sessionId,port,
      source:'OCPP_1_6J',eventKey:'retry-booking-physical-start',
      type:'TRANSACTION_STARTED',occurredAt:retryStartAt,
      protocolTransactionId:'9101',meterWh:'0'}),/credential is revoked or expired/);
    assert.equal((await bookingState(rejectedStartBooking.id)).status,'CONFIRMED');
    await owner.query('UPDATE charging_tokens SET valid_until=$2 WHERE id=$1',
      [reservationToken,originalExpiry]);
    await store.ingest({sessionId:retriedStart.sessionId,port,source:'OCPP_1_6J',
      eventKey:'retry-booking-physical-start',type:'TRANSACTION_STARTED',
      occurredAt:retryStartAt,protocolTransactionId:'9101',meterWh:'0'});
    assert.equal((await bookingState(rejectedStartBooking.id)).status,'ACTIVE');
    const retryEndAt=new Date(retryStartAt.getTime()+50);
    await store.ingest({sessionId:retriedStart.sessionId,port,source:'OCPP_1_6J',
      eventKey:'retry-booking-physical-end',type:'TRANSACTION_ENDED',
      occurredAt:retryEndAt,
      protocolTransactionId:'9101',meterWh:'100'});
    await reportAvailableAfter('reservation-retry-physical-disconnect',retryEndAt);
    assert.equal((await bookingState(rejectedStartBooking.id)).status,'COMPLETED');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoices
      WHERE reservation_id=$1`,[rejectedStartBooking.id])).rows[0].n,0);
    console.log('PASS confirmed booking remains confirmed until physical start; rejection permits credential-safe retry');

    const neverSentBooking=await confirmedBooking('never-sent-booking-123');
    const neverSent=await starts.requestStart(user,{
      connectorId:connectors[0]!,idempotencyKey:'never-sent-reserved-start-123'});
    await owner.query(`UPDATE charger_commands SET status='UNKNOWN',
      error_code='EXPIRED_BEFORE_SEND' WHERE id=$1`,[neverSent.commandId]);
    await owner.query(`UPDATE charging_sessions SET updated_at=now()-interval '3 minutes'
      WHERE id=$1`,[neverSent.sessionId]);
    assert.equal(await recovery.recoverNeverSent(),1);
    assert.equal(await recovery.recoverNeverSent(),0);
    assert.deepEqual(await bookingState(neverSentBooking.id),
      {status:'CONFIRMED',token_status:'ACTIVE'});
    const retryAfterUnsent=await starts.requestStart(user,{
      connectorId:connectors[0]!,idempotencyKey:'retry-after-unsent-123'});
    await owner.query(`UPDATE charger_commands SET status='UNKNOWN',
      error_code='COMMAND_OUTCOME_UNKNOWN' WHERE id=$1`,[retryAfterUnsent.commandId]);
    await owner.query(`UPDATE charging_sessions SET updated_at=now()-interval '3 minutes'
      WHERE id=$1`,[retryAfterUnsent.sessionId]);
    assert.equal(await recovery.recoverNeverSent(),0);
    await assert.rejects(reservations.cancel(user,neverSentBooking.id),
      /Charging request or physical transaction/);
    assert.equal((await bookingState(neverSentBooking.id)).status,'CONFIRMED');
    const delayedAt=new Date();
    await store.ingest({sessionId:retryAfterUnsent.sessionId,port,source:'OCPP_1_6J',
      eventKey:'unknown-delayed-physical-start',type:'TRANSACTION_STARTED',
      occurredAt:delayedAt,protocolTransactionId:'9102',meterWh:'0'});
    assert.equal((await bookingState(neverSentBooking.id)).status,'ACTIVE');
    const delayedEndAt=new Date(delayedAt.getTime()+50);
    await store.ingest({sessionId:retryAfterUnsent.sessionId,port,source:'OCPP_1_6J',
      eventKey:'unknown-delayed-physical-end',type:'TRANSACTION_ENDED',
      occurredAt:delayedEndAt,
      protocolTransactionId:'9102',meterWh:'0'});
    await reportAvailableAfter('reservation-delayed-physical-disconnect',delayedEndAt);
    assert.equal((await bookingState(neverSentBooking.id)).status,'COMPLETED');
    console.log('PASS never-sent recovery and UNKNOWN delayed physical confirmation');

    const expiringBooking=await confirmedBooking('expiring-start-booking-123');
    const expiringStart=await starts.requestStart(user,{
      connectorId:connectors[0]!,idempotencyKey:'expiring-unknown-start-123'});
    await owner.query(`UPDATE charger_commands SET status='UNKNOWN',
      error_code='COMMAND_OUTCOME_UNKNOWN' WHERE id=$1`,[expiringStart.commandId]);
    await owner.query(`UPDATE reservations SET starts_at=now()-interval '20 minutes',
      ends_at=now()-interval '10 minutes' WHERE id=$1`,[expiringBooking.id]);
    await reservations.reconcile();
    assert.equal((await bookingState(expiringBooking.id)).status,'CONFIRMED');
    await owner.query(`UPDATE charger_commands SET error_code='EXPIRED_BEFORE_SEND'
      WHERE id=$1`,[expiringStart.commandId]);
    await owner.query(`UPDATE charging_sessions SET updated_at=now()-interval '3 minutes'
      WHERE id=$1`,[expiringStart.sessionId]);
    assert.equal(await recovery.recoverNeverSent(),1);
    assert.ok(await reservations.reconcile()>=1);
    assert.equal((await bookingState(expiringBooking.id)).status,'NO_SHOW');
    assert.equal((await bookingState(expiringBooking.id)).token_status,'REVOKED');
    const afterExpiry=await starts.requestStart(user,{
      connectorId:connectors[0]!,idempotencyKey:'expired-booking-direct-123'});
    const expiredAttempt=(await owner.query(`SELECT reservation_id,charging_token_id
      FROM charging_sessions WHERE id=$1`,[afterExpiry.sessionId])).rows[0];
    assert.equal(expiredAttempt.reservation_id,null);
    assert.notEqual(expiredAttempt.charging_token_id,
      (await owner.query(`SELECT policy_snapshot->>'chargingTokenId' AS token_id
        FROM reservations WHERE id=$1`,[expiringBooking.id])).rows[0].token_id);
    await owner.query(`UPDATE charger_commands SET status='UNKNOWN',
      error_code='EXPIRED_BEFORE_SEND' WHERE id=$1`,[afterExpiry.commandId]);
    await owner.query(`UPDATE charging_sessions SET updated_at=now()-interval '3 minutes'
      WHERE id=$1`,[afterExpiry.sessionId]);
    assert.equal(await recovery.recoverNeverSent(),1);
    console.log('PASS expired unresolved booking follows no-show policy after definitive unsent recovery');

    const racingBooking=await confirmedBooking('racing-start-cancel-booking-123');
    const concurrentStartCancel=await Promise.allSettled([
      starts.requestStart(user,{connectorId:connectors[0]!,
        idempotencyKey:'racing-reserved-start-123'}),
      reservations.cancel(user,racingBooking.id),
    ]);
    assert.equal(concurrentStartCancel.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(concurrentStartCancel.filter(x=>x.status==='rejected').length,1);
    assert.equal((await bookingState(racingBooking.id)).status,'CONFIRMED');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM invoices
      WHERE reservation_id=$1`,[paid.id])).rows[0].n,1);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM credit_notes
      WHERE invoice_id=$1`,[bill[0].id])).rows[0].n,1);
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM wallet_transactions
      WHERE reservation_id IN ($1,$2,$3)`,[
      rejectedStartBooking.id,neverSentBooking.id,expiringBooking.id])).rows[0].n,0);
    for(const commandStatus of ['PENDING','SENDING','ACKNOWLEDGED','REJECTED',
      'EXPIRED','UNKNOWN']){
      const bookingId=randomUUID(),commandId=randomUUID(),
        startsAt=new Date(Date.now()-16*60_000),
        endsAt=new Date(Date.now()+10*60_000);
      await owner.query(`INSERT INTO reservations(id,organization_id,user_id,
        station_id,charging_device_id,evse_id,connector_id,reservation_code,
        status,starts_at,ends_at,policy_snapshot,reservation_fee,currency)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'CONFIRMED',$9,$10,$11::jsonb,10,'INR')`,
      [bookingId,org,evidenceUser,stations[1],devices[1],evses[1],connectors[1],
        'cancel-sweep-'+bookingId.slice(0,24),startsAt,endsAt,
        JSON.stringify({startsAt:startsAt.toISOString(),gracePeriodMinutes:15,
          cancellationCutoffMinutes:5,lateCancellationFee:'2',
          noShowBehavior:'RETAIN_FEE',noShowFee:'10'})]);
      await owner.query(`INSERT INTO invoices(id,organization_id,user_id,
        reservation_id,invoice_number,currency,subtotal,tax_total,grand_total,
        status,billing_snapshot,issued_at)
        VALUES($1,$2,$3,$4,$5,'INR',10,0,10,'ISSUED','{}',now())`,
      [randomUUID(),org,evidenceUser,bookingId,'CANCEL-SWEEP-'+bookingId.slice(0,24)]);
      const invoice=await seedCollectedReservationFee(bookingId);
      const requestedAt=new Date(startsAt.getTime()+60_000);
      await owner.query(`INSERT INTO charger_commands(id,organization_id,
        charging_device_id,command_type,protocol_version,command_payload,status,
        idempotency_key,requested_at,expires_at)
        VALUES($1,$2,$3,'CANCEL_RESERVATION','2.0.1',$4::jsonb,$5,$6,$7,$8)`,
      [commandId,org,devices[1],JSON.stringify({action:'CancelReservation',
        reservationId:bookingId}),commandStatus,`CANCEL_RES:${bookingId}`,
        requestedAt,new Date(Date.now()+60_000)]);
      await owner.query(`INSERT INTO reservation_events(id,reservation_id,event_type,
        previous_status,new_status,event_data,occurred_at)
        VALUES($1,$2,'CANCELLATION_REQUESTED','CONFIRMED','CONFIRMED','{}',$3)`,
      [randomUUID(),bookingId,new Date(startsAt.getTime()-10*60_000)]);
      if(['PENDING','SENDING','UNKNOWN'].includes(commandStatus)){
        await reservations.reconcile();
        assert.equal(await currentBookingStatus(bookingId),'CONFIRMED',commandStatus);
        await owner.query(`UPDATE charger_commands SET expires_at=now()-interval '1 second'
          WHERE id=$1`,[commandId]);
      }
      await Promise.all([reservations.reconcile(),reservations.reconcile()]);
      const finalStatus=commandStatus==='ACKNOWLEDGED'?'CANCELLED':'NO_SHOW';
      assert.equal(await currentBookingStatus(bookingId),finalStatus,commandStatus);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM reservation_events
        WHERE reservation_id=$1 AND event_type=$2`,[bookingId,
        commandStatus==='ACKNOWLEDGED'?'CANCELLATION_ACCEPTED':'NO_SHOW'])).rows[0].n,1);
      const effects=(await owner.query(`SELECT
        (SELECT count(*)::int FROM credit_notes WHERE invoice_id=$2) AS notes,
        (SELECT count(*)::int FROM wallet_transactions WHERE reservation_id=$1
          AND direction='CREDIT') AS refunds,
        (SELECT sum(amount)::text FROM wallet_transactions WHERE reservation_id=$1
          AND direction='CREDIT') AS refunded,
        (SELECT status FROM charger_commands WHERE id=$3) AS command_status`,
      [bookingId,invoice.id,commandId])).rows[0];
      assert.ok(effects.notes<=1 && effects.refunds<=1,commandStatus);
      if(['ACKNOWLEDGED','PENDING','SENDING','EXPIRED','UNKNOWN'].includes(commandStatus))
        assert.equal(effects.refunds,1,commandStatus);
      if(commandStatus==='ACKNOWLEDGED')
        assert.equal(new Prisma.Decimal(effects.refunded).toFixed(6),'10.000000');
      assert.equal(effects.command_status,commandStatus==='PENDING'?'REJECTED':commandStatus);
      await reservations.reconcile();
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM wallet_transactions
        WHERE reservation_id=$1 AND direction='CREDIT'`,[bookingId])).rows[0].n,
      effects.refunds);
    }
    for(const scenario of [
      {name:'timely-retain',behavior:'RETAIN_FEE',minutesBefore:6,
        errorCode:'CHARGER_REJECTED',waive:true},
      {name:'cutoff-expire',behavior:'EXPIRE',minutesBefore:5,
        errorCode:'CHARGER_REJECTED',waive:true},
      {name:'late-rejected',behavior:'RETAIN_FEE',minutesBefore:4,
        errorCode:'CHARGER_REJECTED',waive:false},
      {name:'local-rejected',behavior:'RETAIN_FEE',minutesBefore:6,
        errorCode:'CANCELLED_BEFORE_SEND',waive:false},
      {name:'missing-request',behavior:'RETAIN_FEE',minutesBefore:0,
        errorCode:'CHARGER_REJECTED',waive:false},
    ] as const){
      const bookingId=randomUUID(),invoiceId=randomUUID(),commandId=randomUUID(),
        startAt=new Date(Date.now()-16*60_000),
        graceEnd=new Date(startAt.getTime()+15*60_000),
        beforeStart=new Date(startAt.getTime()-60_000);
      await owner.query(`UPDATE stations SET status='ACTIVE',updated_at=$2 WHERE id=$1`,
        [stations[1],beforeStart]);
      await owner.query(`UPDATE charging_devices SET connection_status='CONNECTED',
        last_connected_at=$2,last_heartbeat_at=$3 WHERE id=$1`,
        [devices[1],beforeStart,new Date(graceEnd.getTime()-30_000)]);
      await owner.query(`UPDATE evses SET status='AVAILABLE',updated_at=$2 WHERE id=$1`,
        [evses[1],beforeStart]);
      await owner.query(`UPDATE connectors SET current_status='AVAILABLE',
        last_status_at=$2 WHERE id=$1`,[connectors[1],
        new Date(graceEnd.getTime()-30_000)]);
      await owner.query(`INSERT INTO connector_status_history(id,organization_id,
        connector_id,status,source,recorded_at,created_at)
        VALUES($1,$2,$3,'AVAILABLE','OCPP',$4,$4)`,
        [randomUUID(),org,connectors[1],new Date(startAt.getTime()-30_000)]);
      for(let minute=0;minute<16;minute++)
        await owner.query(`INSERT INTO charger_events(id,organization_id,
          charging_device_id,protocol_version,action,direction,payload,
          received_at,processing_status) VALUES($1,$2,$3,'2.0.1','Heartbeat',
            'IN','{}',$4,'PROCESSED')`,[randomUUID(),org,devices[1],
          new Date(startAt.getTime()-30_000+minute*60_000)]);
      await owner.query(`INSERT INTO reservations(id,organization_id,user_id,
        station_id,charging_device_id,evse_id,connector_id,reservation_code,
        status,starts_at,ends_at,policy_snapshot,reservation_fee,currency)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'CONFIRMED',$9,$10,$11::jsonb,20,'INR')`,
        [bookingId,org,evidenceUser,stations[1],devices[1],evses[1],connectors[1],
          'rejected-sweep-'+bookingId.slice(0,24),startAt,
          new Date(Date.now()+10*60_000),JSON.stringify({startsAt:startAt.toISOString(),
            gracePeriodMinutes:15,cancellationCutoffMinutes:5,
            noShowBehavior:scenario.behavior,noShowFee:'20'})]);
      await owner.query(`INSERT INTO invoices(id,organization_id,user_id,
        reservation_id,invoice_number,currency,subtotal,tax_total,grand_total,
        status,billing_snapshot,issued_at)
        VALUES($1,$2,$3,$4,$5,'INR',20,0,20,'ISSUED','{}',now())`,
        [invoiceId,org,evidenceUser,bookingId,
          'REJECTED-SWEEP-'+bookingId.slice(0,24)]);
      await seedCollectedReservationFee(bookingId);
      await owner.query(`INSERT INTO charger_commands(id,organization_id,
        charging_device_id,command_type,protocol_version,command_payload,status,
        idempotency_key,error_code,requested_at,expires_at)
        VALUES($1,$2,$3,'CANCEL_RESERVATION','2.0.1','{}','REJECTED',
          $4,$5,$6,$7)`,[commandId,org,devices[1],`CANCEL_RES:${bookingId}`,
          scenario.errorCode,new Date(startAt.getTime()-4*60_000),
          new Date(Date.now()+60_000)]);
      if(scenario.minutesBefore){
        await owner.query(`INSERT INTO reservation_events(id,reservation_id,event_type,
          previous_status,new_status,event_data,occurred_at)
          VALUES($1,$2,'CANCELLATION_REQUESTED','CONFIRMED','CONFIRMED','{}',$3)`,
          [randomUUID(),bookingId,new Date(startAt.getTime()-
            scenario.minutesBefore*60_000)]);
        if(scenario.waive)await owner.query(`INSERT INTO reservation_events(id,
          reservation_id,event_type,previous_status,new_status,event_data,occurred_at)
          VALUES($1,$2,'CANCELLATION_REQUESTED','CONFIRMED','CONFIRMED','{}',$3)`,
          [randomUUID(),bookingId,new Date(startAt.getTime()-4*60_000)]);
      }
      const walletBefore=(await owner.query(`SELECT balance_cached::text AS balance
        FROM wallets WHERE user_id=$1 AND currency='INR'`,[evidenceUser])).rows[0]?.balance??'0';
      await reservations.reconcile();
      const effects=(await owner.query(`SELECT r.status,i.grand_total::text AS total,
        e.event_data->>'reason' AS reason,
        (SELECT COALESCE(sum(amount),0)::text FROM credit_notes
          WHERE invoice_id=$2) AS credited,
        (SELECT count(*)::int FROM credit_notes
          WHERE invoice_id=$2) AS notes,
        (SELECT COALESCE(sum(amount),0)::text FROM wallet_transactions
          WHERE reservation_id=$1 AND direction='CREDIT') AS refunded,
        (SELECT count(*)::int FROM wallet_transactions
          WHERE reservation_id=$1 AND direction='CREDIT') AS refunds
        FROM reservations r JOIN invoices i ON i.reservation_id=r.id
        JOIN reservation_events e ON e.reservation_id=r.id AND e.event_type='NO_SHOW'
        WHERE r.id=$1`,[bookingId,invoiceId])).rows[0];
      assert.equal(effects.status,'NO_SHOW',scenario.name);
      assert.equal(effects.total,'20.000000',scenario.name);
      assert.equal(new Prisma.Decimal(effects.credited).toFixed(6),
        scenario.waive?'10.000000':'0.000000',scenario.name);
      assert.equal(new Prisma.Decimal(effects.refunded).toFixed(6),
        scenario.waive?'10.000000':'0.000000',scenario.name);
      assert.equal(effects.notes,scenario.waive?1:0,scenario.name);
      assert.equal(effects.refunds,scenario.waive?1:0,scenario.name);
      const walletAfter=(await owner.query(`SELECT balance_cached::text AS balance
        FROM wallets WHERE user_id=$1 AND currency='INR'`,[evidenceUser])).rows[0]?.balance??'0';
      assert.equal(new Prisma.Decimal(walletAfter).minus(walletBefore).toFixed(6),
        scenario.waive?'10.000000':'0.000000',scenario.name);
      if(scenario.waive)assert.equal(effects.reason,'TIMELY_CANCELLATION_REJECTED',
        scenario.name);
      else assert.equal(effects.reason,'NO_CHARGING_DURING_GRACE',scenario.name);
      await reservations.reconcile();
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM credit_notes
        WHERE invoice_id=$1`,[invoiceId])).rows[0].n,effects.notes,scenario.name);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM
        wallet_transactions WHERE reservation_id=$1 AND direction='CREDIT'`,
        [bookingId])).rows[0].n,effects.refunds,scenario.name);
      assert.equal((await owner.query(`SELECT balance_cached::text AS balance
        FROM wallets WHERE user_id=$1 AND currency='INR'`,[evidenceUser])).rows[0]?.balance??'0',
      walletAfter,scenario.name);
    }
    console.log('PASS timely charger-rejected cancellation waives fee without duplicating wallet credit');
    const blockedStarts=new Date(Date.now()-100*24*60*60_000);
    for(let index=0;index<50;index++){
      const bookingId=randomUUID(),commandId=randomUUID(),
        startsAt=new Date(blockedStarts.getTime()+index*60*60_000),
        endsAt=new Date(startsAt.getTime()+30*60_000);
      await owner.query(`INSERT INTO reservations(id,organization_id,user_id,
        station_id,charging_device_id,evse_id,connector_id,reservation_code,
        status,starts_at,ends_at,policy_snapshot,reservation_fee,currency)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'CONFIRMED',$9,$10,$11::jsonb,0,'INR')`,
      [bookingId,org,evidenceUser,stations[1],devices[1],evses[1],connectors[1],
        'blocked-sweep-'+bookingId.slice(0,24),startsAt,endsAt,
        JSON.stringify({gracePeriodMinutes:15,noShowBehavior:'RETAIN_FEE'})]);
      await owner.query(`INSERT INTO charger_commands(id,organization_id,
        charging_device_id,command_type,protocol_version,command_payload,status,
        idempotency_key,requested_at,expires_at)
        VALUES($1,$2,$3,'CANCEL_RESERVATION','2.0.1','{}','UNKNOWN',$4,$5,$6)`,
      [commandId,org,devices[1],`CANCEL_RES:${bookingId}`,startsAt,
        new Date(Date.now()+60*60_000)]);
    }
    const eligibleId=randomUUID(),eligibleStart=new Date(blockedStarts.getTime()+
      51*60*60_000);
    await owner.query(`INSERT INTO reservations(id,organization_id,user_id,
      station_id,charging_device_id,evse_id,connector_id,reservation_code,
      status,starts_at,ends_at,policy_snapshot,reservation_fee,currency)
      VALUES($1,$2,$3,$4,$5,$6,$7,'eligible-sweep-'||$8,'PENDING',$9,$10,
        '{"gracePeriodMinutes":15}',0,'INR')`,
    [eligibleId,org,evidenceUser,stations[1],devices[1],evses[1],connectors[1],
      eligibleId.slice(0,24),eligibleStart,new Date(eligibleStart.getTime()+30*60_000)]);
    await reservations.reconcile(50);
    await reservations.reconcile(50);
    assert.equal(await currentBookingStatus(eligibleId),'EXPIRED',
      '50 unresolved cancellations must not starve later eligible bookings');
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM reservations
      WHERE reservation_code LIKE 'blocked-sweep-%' AND status='CONFIRMED'`)).rows[0].n,50);
    console.log('PASS unresolved cancellation batch does not starve eligible reservations');
    console.log('PASS cancellation sweep waits for pending outcomes, applies accepted request time and deduplicates refunds');
    console.log('PASS concurrent reservation start/cancel has one serialized winner');
    console.log('PASS FREE/PAID station reservations, 1.6/2.0.1 ReserveNow, fees, cancellation credit and concurrency');
  }finally{await prisma.onApplicationShutdown();}
}finally{await owner.end();}
