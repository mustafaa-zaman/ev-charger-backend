import { createHash } from 'node:crypto';
import { findRelevantChargingReservations, findUnresolvedReservationCancellation } from '../reservations/charging-reservation-lookup.js';
import { effectiveReservationPolicy } from '../reservations/reservations.service.js';
import { Inject, Injectable, Logger, type MessageEvent } from '@nestjs/common';
import { Observable } from 'rxjs';
import { ApiException } from '../../common/api-exception.js';
import { paginated } from '../../common/api-response.js';
import { PrismaService } from '../../database/prisma.service.js';
import { withDatabaseWorkload } from '../../database/database-admission.js';
import type { ChargingListQueryDto } from './charging.dto.js';
import { AuthService } from '../auth/auth.service.js';
import { ChargingTariffSnapshotService } from './charging-tariff-snapshot.service.js';
import { connectorStartEligible } from '../ocpp/connector-start-eligibility.js';
import { assertRemoteStartProfile16 } from '../ocpp/ocpp-operator-commands.js';
import { OcppAdmissionState } from '../ocpp/ocpp-admission-state.js';
import { pendingStartDeadline } from '../ocpp/pending-start-timeout.js';
import { Prisma } from '../../generated/prisma/client.js';
import { quoteChargingSession, type BillableComponent } from './charging-billing.js';

const sessionSelect = { id: true, station_id: true, connector_id: true,
  vehicle_id: true, status: true, started_at: true, stopped_at: true,
  energy_kwh: true, duration_seconds: true, created_at: true,
} as const;
type Progress={command?:{sent_at:Date|null;acknowledged_at:Date|null;
  command_payload:unknown};cancellationRequested:boolean};
type LiveMeter = {kind:'energy'|'power'|'voltage'|'current';id:string;measured_at:Date;
  measurand:string;value:Prisma.Decimal;unit:string;source_protocol:string|null};
function session(r: { id: string; station_id: string; connector_id: string;
  vehicle_id: string | null; status: string; started_at: Date | null;
  stopped_at: Date | null; energy_kwh: { toString(): string } | null;
  duration_seconds: bigint | null; created_at: Date },progress?:Progress) {
  const command=progress?.command;
  const seconds=(command?.command_payload as {connectionTimeoutSeconds?:unknown}|undefined)
    ?.connectionTimeoutSeconds;
  return { id: r.id, stationId: r.station_id, connectorId: r.connector_id,
    vehicleId: r.vehicle_id, status: r.status, startedAt: r.started_at,
    stoppedAt: r.stopped_at, energyKwh: r.energy_kwh?.toString() ?? null,
    durationSeconds: r.duration_seconds?.toString() ?? null, createdAt: r.created_at,
    pendingStartDeadline:r.status==='START_REQUESTED'?
      pendingStartDeadline(command?.acknowledged_at??command?.sent_at??null,
        typeof seconds==='number'?seconds:null):null,
    cancellationStatus:r.status==='CANCELLED'?'FINALIZED':
      progress?.cancellationRequested && r.status==='START_REQUESTED'?
        'PENDING':'NONE',
  };
}
@Injectable()
export class ChargingService {
  private readonly logger = new Logger(ChargingService.name);
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(ChargingTariffSnapshotService) private readonly tariffs: ChargingTariffSnapshotService,
    @Inject(OcppAdmissionState) private readonly admission: OcppAdmissionState) {}
  private async progress(userId:string,ids:string[]):Promise<Map<string,Progress>>{
    const result=new Map<string,Progress>();
    if(!ids.length)return result;
    await this.prisma.withPlatformTransaction(async tx=>{
      const commands=await tx.chargerCommand.findMany({where:{
        charging_session_id:{in:ids},requested_by_user_id:userId,
        command_type:'REMOTE_START'},
        select:{charging_session_id:true,sent_at:true,acknowledged_at:true,
          command_payload:true},orderBy:[{requested_at:'desc'},{id:'desc'}]});
      for(const command of commands){
        if(command.charging_session_id && !result.has(command.charging_session_id))
          result.set(command.charging_session_id,{command,
            cancellationRequested:false});
      }
      const cancellations=await tx.chargingSessionEvent.findMany({where:{
        charging_session_id:{in:ids},event_type:'START_CANCELLATION_REQUESTED'},
        select:{charging_session_id:true}});
      for(const event of cancellations){
        const entry=result.get(event.charging_session_id)??{cancellationRequested:false};
        entry.cancellationRequested=true;
        result.set(event.charging_session_id,entry);
      }
    });
    return result;
  }
  /**
   * QR eligibility is customer-specific, not merely generic device readiness.
   * Mirror requestStart's reservation/resource rules without performing a
   * charging action or exposing another customer's reservation identifiers.
   */
  async resolveQr(userId: string, code: string) {
    const hash = createHash('sha256').update(code).digest('hex');
    const now = new Date();
    return this.prisma.withPlatformTransaction(async (tx) => {
      const user=await tx.user.findUnique({ where: { id: userId }, select: { status: true } });
      const qr=await tx.qrCode.findFirst({
          where: { public_code_hash: hash, status: 'ACTIVE', revoked_at: null,
            station: { is_public: true, status: 'ACTIVE' } },
          select: { station_id: true, organization_id: true, evse_id: true,
            connector_id: true },
        });
      if (user?.status !== 'ACTIVE') {
        throw new ApiException('USER_INACTIVE', 'Customer is not active', 403);
      }
      if (!qr) throw new ApiException('QR_CODE_NOT_FOUND',
        'QR code not found or inactive', 404);
      const visibility = await tx.$queryRaw<Array<{allowed:boolean}>>`
        SELECT ev_public_station_visible(${qr.station_id}::uuid) AS allowed`;
      if (visibility[0]?.allowed !== true) {
        throw new ApiException('QR_CODE_NOT_FOUND',
          'QR code not found or inactive', 404);
      }

      const base = { stationId: qr.station_id, evseId: qr.evse_id,
        connectorId: qr.connector_id, reservationId: null as string | null };
      const enabled = process.env.OCPP_COMMAND_WORKER_ENABLED === 'true';
      if (!enabled) return { ...base, canStart: false, reasonCode: 'CHARGING_DISABLED' };

      const policy=await effectiveReservationPolicy(tx,qr.organization_id,qr.station_id);
      const closure=await tx.stationClosure.findFirst({ where: { station_id: qr.station_id,
          starts_at: { lte: now }, ends_at: { gt: now } }, select: { id: true } });
      if (closure) return { ...base, canStart: false, reasonCode: 'STATION_CLOSED' };
      const reservationRequired = !!(policy?.enabled && policy.reservation_required);
      const ports = await tx.connector.findMany({
        where: { station_id: qr.station_id,
          ...(qr.evse_id ? { evse_id: qr.evse_id } : {}),
          ...(qr.connector_id ? { id: qr.connector_id } : {}),
        },
        select: { id: true, evse_id: true, charging_device_id: true,
          current_status: true,last_status_at:true,connector_number:true,
          evse: { select: { status: true,evse_numeric_id:true } } },
        orderBy: [{ evse_id: 'asc' }, { connector_number: 'asc' }],
      });

      let reasonCode = 'CHARGER_OR_SLOT_UNAVAILABLE';
      for (const port of ports) {
        const device=await tx.chargingDevice.findUnique({ where: { id: port.charging_device_id },
            select: { commissioned_at: true, security_profile: true,
              connection_status: true, last_heartbeat_at: true, protocol_version: true,
              last_connected_at:true,vendor_configuration:true,
              charger_capabilities: { where: {
                capability_key: {in:['remoteStart','remoteStop']}, is_supported: true,
                verified_at: { not: null } }, select: { id: true } },
            },
          });
        const active=await tx.chargingSession.findFirst({ where: { evse_id: port.evse_id,
            status: { in: ['PENDING', 'START_REQUESTED', 'CHARGING', 'STOP_REQUESTED'] } },
            select: { id: true },
          });
        const bookings=await findRelevantChargingReservations(tx, port.evse_id, now);
        if (!device?.commissioned_at || device.security_profile !== 2 ||
          device.connection_status !== 'CONNECTED' || !device.last_heartbeat_at ||
          now.getTime() - device.last_heartbeat_at.getTime() >= 180_000 ||
          !['1.6J', '2.0.1'].includes(device.protocol_version) ||
          device.charger_capabilities.length!==2 || active) continue;

        // Never offer immediate start against a near-future reservation,
        // including a reservation owned by this customer before its start.
        if (bookings.some(b => b.starts_at > now)) {
          reasonCode = 'UPCOMING_RESERVATION';
          continue;
        }
        const booked = bookings[0];
        if (bookings.length > 1 || (booked && booked.user_id !== userId)) {
          reasonCode = 'RESERVED_FOR_ANOTHER_USER';
          continue;
        }
        if (booked && booked.status !== 'CONFIRMED') {
          reasonCode = 'RESERVATION_PENDING';
          continue;
        }
        if (booked && booked.connector_id !== port.id) {
          reasonCode = 'RESERVATION_RESOURCE_CONFLICT';
          continue;
        }
        if (!booked && reservationRequired) {
          reasonCode = 'RESERVATION_REQUIRED';
          continue;
        }

        if (booked && await findUnresolvedReservationCancellation(tx,port.charging_device_id,booked.id)) {
          reasonCode = 'RESERVATION_CANCELLATION_PENDING';
          continue;
        }

        if (!await connectorStartEligible(tx,port,device.protocol_version,
          !!booked,device.last_connected_at)) continue;

        if (!await this.admission.activeForNewWork(tx,port.charging_device_id)) continue;

        if(device.protocol_version==='1.6J'){
          const staged=(device.vendor_configuration as {
            ocppNextStartProfiles?:Record<string,unknown>
          }).ocppNextStartProfiles?.[String(port.connector_number)];
          if(staged){
            try{assertRemoteStartProfile16(port.connector_number,staged);}
            catch(error){
              if(error instanceof ApiException){reasonCode='CHARGER_PROFILE_INVALID';continue;}
              throw error;
            }
          }
        }

        if (booked) {
          const snapshot = booked.policy_snapshot as { chargingTokenId?: string };
          const reserveCommand=await tx.chargerCommand.findFirst({ where: {
              charging_device_id: port.charging_device_id,
              idempotency_key: 'RESERVE:' + booked.id, status: 'ACKNOWLEDGED',
            }, select: { id: true } });
          const token=snapshot.chargingTokenId ? await tx.chargingToken.findUnique({
              where: { id: snapshot.chargingTokenId },
              select: { status: true, valid_from: true, valid_until: true },
            }) : null;
          if (!reserveCommand || !token || token.status !== 'ACTIVE' ||
            (token.valid_from !== null && token.valid_from > now) ||
            !token.valid_until || token.valid_until <= now) {
            reasonCode = 'RESERVATION_TOKEN_EXPIRED';
            continue;
          }
        }
        try {
          await this.tariffs.resolve(tx,{organizationId:qr.organization_id,
            stationId:qr.station_id,evseId:port.evse_id,connectorId:port.id,at:now});
        } catch(error) {
          if(error instanceof ApiException && ['TARIFF_NOT_AVAILABLE','TARIFF_UNSUPPORTED',
            'TARIFF_CURRENCY_MISMATCH','DEFERRED_BILLING_DISABLED'].includes(error.code)) {
            reasonCode=error.code;
            continue;
          }
          throw error;
        }
        return { stationId: qr.station_id, evseId: port.evse_id,
          connectorId: port.id, reservationId: booked?.id ?? null,
          canStart: true, reasonCode: null };
      }
      return { ...base, canStart: false, reasonCode };
    });
  }
  start(): never {
    throw new ApiException('CHARGING_INTEGRATION_UNAVAILABLE',
      'Charging start is disabled until a charger target is approved', 503);
  }
  async stop(userId: string, id: string): Promise<never> {
    await this.get(userId, id);
    throw new ApiException('CHARGING_INTEGRATION_UNAVAILABLE',
      'Charging stop is disabled until a charger target is approved', 503);
  }
  async list(userId: string, query: ChargingListQueryDto) {
    const {rows,total}=await this.prisma.withRlsContext({ userId }, async (tx) => {
      const where = { user_id: userId };
      const total = await tx.chargingSession.count({ where });
      const rows = await tx.chargingSession.findMany({ where, select: sessionSelect,
        orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
        skip: (query.page-1)*query.limit, take: query.limit });
      return {rows,total};
    });
    // Command progress has a separate authorization context. Release the
    // customer checkout before acquiring the platform transaction.
    const progress=await this.progress(userId,rows.filter(row=>
      row.status==='START_REQUESTED').map(row=>row.id));
    return paginated(rows.map(row=>session(row,progress.get(row.id))),query.page,query.limit,total);
  }
  async get(userId: string, id: string) {
    const snapshot=await this.liveSnapshot(userId,id);
    return {...snapshot.session,metrics:snapshot.metrics};
  }
  async meterValues(userId: string, id: string, query: ChargingListQueryDto) {
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const own = await tx.chargingSession.findFirst({ where: { id, user_id: userId }, select: { id: true } });
      if (!own) throw new ApiException('CHARGING_SESSION_NOT_FOUND', 'Charging session not found', 404);
      const where = { charging_session_id: id };
      const total = await tx.meterValue.count({ where });
      const rows = await tx.meterValue.findMany({ where, select: { id: true,
        measured_at: true, measurand: true, value: true, unit: true, source_protocol: true },
        orderBy: [{ measured_at: 'asc' }, { id: 'asc' }],
        skip: (query.page-1)*query.limit, take: query.limit });
      return paginated(rows.map((m) => ({ id: m.id, measuredAt: m.measured_at,
        measurand: m.measurand, value: m.value.toString(), unit: m.unit,
        sourceProtocol: m.source_protocol })), query.page, query.limit, total);
    });
  }
  async events(userId: string, id: string, query: ChargingListQueryDto) {
    return this.prisma.withRlsContext({ userId }, async (tx) => {
      const own = await tx.chargingSession.findFirst({ where: { id, user_id: userId }, select: { id: true } });
      if (!own) throw new ApiException('CHARGING_SESSION_NOT_FOUND', 'Charging session not found', 404);
      const where = { charging_session_id: id };
      const total = await tx.chargingSessionEvent.count({ where });
      const rows = await tx.chargingSessionEvent.findMany({ where,
        select: { id: true, event_type: true, previous_status: true, new_status: true,
          occurred_at: true, source: true },
        orderBy: [{ occurred_at: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.limit, take: query.limit });
      return paginated(rows.map((event) => ({ id: event.id, eventType: event.event_type,
        previousStatus: event.previous_status, newStatus: event.new_status,
        occurredAt: event.occurred_at, source: event.source })), query.page, query.limit, total);
    });
  }
  async assertLiveSessionOwner(userId:string,id:string):Promise<void>{
    const found=await withDatabaseWorkload('sse',()=>this.prisma.withRlsContext({userId},tx=>
      tx.chargingSession.findFirst({where:{id,user_id:userId},select:{id:true}})));
    if(!found)throw new ApiException('CHARGING_SESSION_NOT_FOUND','Charging session not found',404);
  }

  private async liveSnapshot(userId: string, id: string) {
    // Connector discovery RLS can hide a private or suspended station.
    // Read configuration through the owner-scoped metadata query and keep
    // the session and meter readings under the customer's normal RLS.
    const metadata=await this.prisma.withPlatformTransaction(tx=>tx.chargingSession.findFirst({
      where:{id,user_id:userId},select:{connector_id:true,connector:{select:{power_type:true}},
        session_tariff_snapshots:{take:1,select:{tariff_id:true,currency:true,snapshot:true}}},
    }));
    if (!metadata) throw new ApiException('CHARGING_SESSION_NOT_FOUND', 'Charging session not found', 404);
    const owned=await this.prisma.withRlsContext({ userId }, async (tx) => {
      const row = await tx.chargingSession.findFirst({ where: { id, user_id: userId },
        select:{...sessionSelect,start_meter_wh:true} });
      if (!row) throw new ApiException('CHARGING_SESSION_NOT_FOUND', 'Charging session not found', 404);
      const singlePhase=metadata.connector_id===row.connector_id&&metadata.connector.power_type==='AC_1_PHASE';
      const from=row.started_at??row.created_at,until=row.stopped_at??new Date();
      // Keep each indexed latest-row lookup independent. The legacy energy
      // register deliberately retains its original unbounded time window.
      const meters=await tx.$queryRaw<LiveMeter[]>`
        (SELECT 'energy' AS kind,id,measured_at,measurand,value,unit,source_protocol
          FROM meter_values WHERE charging_session_id=${id}::uuid
            AND measurand IN ('Energy.Active.Import.Register','ENERGY_ACTIVE_IMPORT_REGISTER')
          ORDER BY measured_at DESC,id DESC LIMIT 1)
        UNION ALL
        (SELECT 'power',id,measured_at,measurand,value,unit,source_protocol
          FROM meter_values WHERE charging_session_id=${id}::uuid
            AND measurand='Power.Active.Import' AND unit='W' AND phase IS NULL AND value>=0
            AND measured_at BETWEEN ${from} AND ${until}
          ORDER BY measured_at DESC,id DESC LIMIT 1)
        UNION ALL
        (SELECT 'voltage',id,measured_at,measurand,value,unit,source_protocol
          FROM meter_values WHERE charging_session_id=${id}::uuid
            AND measurand='Voltage' AND unit='V' AND (phase IS NULL OR
              (${singlePhase} AND phase IN ('L1','L1-N'))) AND value>=0
            AND measured_at BETWEEN ${from} AND ${until}
          ORDER BY measured_at DESC,id DESC LIMIT 1)
        UNION ALL
        (SELECT 'current',id,measured_at,measurand,value,unit,source_protocol
          FROM meter_values WHERE charging_session_id=${id}::uuid
            AND measurand='Current.Import' AND unit='A' AND (phase IS NULL OR
              (${singlePhase} AND phase='L1')) AND value>=0
            AND measured_at BETWEEN ${from} AND ${until}
          ORDER BY measured_at DESC,id DESC LIMIT 1)`;
      return {row,meter:meters.find(m=>m.kind==='energy'),power:meters.find(m=>m.kind==='power'),
        voltage:meters.find(m=>m.kind==='voltage'),current:meters.find(m=>m.kind==='current')};
    });
    const progress=await this.progress(userId,owned.row.status==='START_REQUESTED'?[id]:[]);
    const tariff=metadata.session_tariff_snapshots[0];
    const {row,meter,power,voltage,current}=owned;
    const now=new Date();
    const terminalWithoutEnd=['FAILED','CANCELLED'].includes(row.status) && !row.stopped_at;
    const duration=row.duration_seconds??(row.started_at && !terminalWithoutEnd ?
      BigInt(Math.max(0,Math.floor(((row.stopped_at??now).getTime()-
        row.started_at.getTime())/1000))):null);
    const register=meter?.measurand.toUpperCase().replaceAll('.','_')===
      'ENERGY_ACTIVE_IMPORT_REGISTER'&&
      meter.unit.toLowerCase()==='wh' ? meter.value:null;
    const energyWh=row.energy_kwh!==null ? row.energy_kwh.mul(1000) :
      row.status==='COMPLETED'?null:
      register!==null && register!==undefined && row.start_meter_wh!==null &&
        register.gte(row.start_meter_wh) ? register.minus(row.start_meter_wh):null;
    const raw=tariff?.snapshot as {source?:unknown;components?:unknown}|undefined;
    const components=Array.isArray(raw?.components)?raw.components as BillableComponent[]:null;
    let estimatedCost:string|null=null;
    if(energyWh!==null && duration!==null && components && tariff){
      try{estimatedCost=quoteChargingSession({currency:tariff.currency,
        energyWh:new Prisma.Decimal(energyWh.toString()),durationSeconds:duration,
        components}).grandTotal;}catch{ /* Invalid snapshots never become displayed estimates. */ }
    }
    // Use the oldest included sample so one fresh reading cannot make the
    // other electrical values appear newer than their actual measurements.
    const electricalTimestamp=[power?.measured_at,voltage?.measured_at,current?.measured_at]
      .filter((value):value is Date=>value!==undefined).sort((a,b)=>a.getTime()-b.getTime())[0]??null;
    return { session: session(row,progress.get(row.id)), latestMeter: meter ? { id: meter.id,
        measuredAt: meter.measured_at, measurand: meter.measurand,
        value: meter.value.toString(), unit: meter.unit,
        sourceProtocol: meter.source_protocol } : null,
      metrics:{consumedEnergyKwh:energyWh?.div(1000).toFixed(6)??null,
        elapsedDurationSeconds:duration?.toString()??null,
        estimatedCost,tariff:tariff?{id:tariff.tariff_id,
          source:typeof raw?.source==='string'?raw.source:null,
          components:components??[]}:null,currency:tariff?.currency??null,
        // latestMeter remains the legacy latest-register response; this metric
        // timestamp identifies the energy evidence used for cost.
        meterTimestamp:register!==null ? meter?.measured_at??null : null,
        powerKw:power?power.value.div(1000).toFixed(6):null,
        voltageV:voltage?.value.toFixed(6)??null,
        currentA:current?.value.toFixed(6)??null,
        electricalTelemetryTimestamp:electricalTimestamp,
        supportedTelemetry:[
          register!==null&&register!==undefined?'Energy.Active.Import.Register':null,
          power?'Power.Active.Import':null, voltage?'Voltage':null, current?'Current.Import':null,
        ].filter((value):value is string=>value!==null)}};
  }
  async live(userId: string, id: string, accessToken: string,
    signal: AbortSignal): Promise<Observable<MessageEvent>> {
    // The ownership guard handles the HTTP admission. Re-read current evidence
    // after verifying access for the first emission and every subsequent poll.
    return new Observable<MessageEvent>((subscriber) => {
      if (signal.aborted) { subscriber.complete(); return; }
      let active = true;
      let busy = false;
      let previous = '';
      const poll = async () => {
        if (!active || busy) return;
        busy = true;
        try {
          const snapshot=await withDatabaseWorkload('sse',async()=>{
            const auth=await this.auth.verifyAccess(accessToken);
            if(auth.userId!==userId)return null;
            return this.liveSnapshot(userId,id);
          });
          if(!snapshot){subscriber.complete();return;}
          if (!active) return;
          const encoded = JSON.stringify(snapshot);
          if (encoded !== previous) {
            previous = encoded;
            subscriber.next({ type: 'session', data: snapshot });
          }
          if (['COMPLETED', 'FAILED', 'CANCELLED'].includes(snapshot.session.status)) {
            subscriber.complete();
          }
        } catch (error) {
          if (!(error instanceof ApiException)) {
            this.logger.error({ message: 'Live charging stream poll failed',
              errorType: error instanceof Error ? error.name : 'UnknownError' });
          }
          subscriber.complete();
        } finally {
          busy = false;
        }
      };
      const stop = () => subscriber.complete();
      signal.addEventListener('abort', stop, { once: true });
      const interval = setInterval(() => void poll(), 2_000);
      const expiry = setTimeout(stop, 60_000);
      void poll();
      return () => {
        active = false;
        clearInterval(interval);
        clearTimeout(expiry);
        signal.removeEventListener('abort', stop);
      };
    });
  }
  async summary(userId: string, id: string) {
    const owned = await this.get(userId, id);
    const intent = await this.prisma.withRlsContext({ userId }, (tx) => tx.paymentIntent.findFirst({
      where: { user_id: userId, charging_session_id: id }, select: { status: true },
      orderBy: { created_at: 'desc' } }));
    return { ...owned, paymentStatus: intent?.status ?? null, paymentSettled: null };
  }
}
