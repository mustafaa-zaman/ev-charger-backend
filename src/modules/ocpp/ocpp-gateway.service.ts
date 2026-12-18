import { createHash, randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { OcppCommandNotSentError, OcppCommandPreconditionError, OcppCommandRouter,
  type OcppCommandTrace } from './ocpp-command-router.js';
import { diagnosticAction, diagnosticCode, diagnosticId, diagnosticPort,
  diagnosticDatabaseCodes, diagnosticStopBoundary, diagnosticUntrustedIdentity,
  traceOcppSocket } from './ocpp-diagnostics.js';
import type { Server as HttpServer, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { TLSSocket } from 'node:tls';
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import WebSocket, { WebSocketServer, type RawData } from 'ws';
import { env } from '../../config/env.js';
import { UNMANAGED_201_NOTIFICATIONS } from './ocpp-unmanaged-notifications.js';
import { OcppCallIdError, OcppFrameError, OcppPayloadError, OcppSchemaValidator, OcppUnknownMessageTypeError,
  OcppUnsupportedActionError, parseOcppFrame, type OcppVersion } from './schema-validator.js';
import { OcppDeviceRepository, type InventoryReportPart } from './ocpp-device.repository.js';
import { MAX_ACTIVE_CHARGER_CREDENTIALS, verifyChargerPassword } from './charger-password.js';
import { OcppAdmissionState } from './ocpp-admission-state.js';
import type { ChargerIdentity } from './ocpp.types.js';
import { normalizeStatus16 } from './ocpp16.adapter.js';
import { normalizeStatus201 } from './ocpp201.adapter.js';
import { InvalidStatusEvidenceError } from './status-evidence.js';
import { InvalidMeterEvidenceError, normalizeMeterValues16, normalizeTransactionEvent201, normalizeMeterValues201, validateMeterValues16Envelope } from './transaction-evidence.js';
import { OcppTransactionRepository, UnmatchedTransactionEvidenceError } from './ocpp-transaction.repository.js';
import { OcppLifecycleService, OcppLifecycleRejectedError,
  LateStartReconciliationError } from './ocpp-lifecycle.service.js';
import { OcppConnectionLeaseService } from './ocpp-connection-lease.service.js';
import { Ocpp201SequenceService, Ocpp201SequenceRejectedError } from './ocpp201-sequence.service.js';
import { reportedConnectionTimeout } from './pending-start-timeout.js';
import { OcppInventoryCollection } from './ocpp-inventory-collection.js';
import { OcppOperatorService } from './ocpp-operator.service.js';
import { StaleOcppConnectionError } from './device-lifecycle-lock.js';
import { DatabaseCapacityError, withDatabaseWorkload } from '../../database/database-admission.js';
import { UnmatchedChargingEvidenceError } from '../charging/charging-evidence.store.js';
type UpgradeRequest = IncomingMessage & { ocppProtocol?: string };
const MAX_FRAME_BYTES = 64 * 1024;
const MAX_QUEUED_INBOUND_FRAMES = 32;
const HEARTBEAT_INTERVAL_SECONDS = 60;
const BOOT_TIMEOUT_MS = 30_000;
const TRANSPORT_PING_INTERVAL_MS = 45_000;
const TRANSPORT_PONG_TIMEOUT_MS = 30_000;
const PROTOCOL_ACTIVITY_WRITE_INTERVAL_MS = 30_000;
const RECONNECT_ACTIONS = new Set([
  'Heartbeat', 'StatusNotification', 'Authorize', 'StartTransaction',
  'StopTransaction', 'MeterValues', 'TransactionEvent',
]);
const RECONNECT_PROGRESS_ACTIONS = new Set([
  'FirmwareStatusNotification', 'SignedFirmwareStatusNotification',
  'LogStatusNotification', 'DiagnosticsStatusNotification', 'ReservationStatusUpdate',
]);
const RETRYABLE_PROGRESS_ACTIONS = new Set([
  ...RECONNECT_PROGRESS_ACTIONS,'SecurityEventNotification','NotifyEvent',
  'NotifyReport','SignCertificate','MeterValues',
]);
type AuthenticatedCharger = ChargerIdentity & {
  credentialId:string;chargePointIdentity:string;hadPriorConnection:boolean
};

function refusalReason(error:unknown):string|undefined{
  if(error instanceof UnmatchedChargingEvidenceError)return error.reasonCode??'CHARGING_EVIDENCE_UNMATCHED';
  if(error instanceof UnmatchedTransactionEvidenceError)return 'TRANSACTION_EVIDENCE_UNMATCHED';
  if(error instanceof InvalidMeterEvidenceError)return 'INVALID_METER_EVIDENCE';
  return error instanceof OcppLifecycleRejectedError?'LIFECYCLE_REJECTED':undefined;
}

@Injectable()
export class OcppGatewayService implements OnModuleDestroy {
  private readonly logger = new Logger(OcppGatewayService.name);
  private readonly schemas = new OcppSchemaValidator();
  private readonly commands = new OcppCommandRouter(this.schemas);
  private readonly connections = new Map<string, WebSocket>();
  private readonly connectionEpochs = new Map<string, bigint>();
  private readonly connectionCredentials = new Map<string,string>();
  private pendingHandshakes=0;
  private readonly attempts=new Map<string,{count:number;resetAt:number}>();
  private readonly disconnectWrites = new Set<Promise<void>>();
  private readonly connectWrites = new Set<Promise<void>>();
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES,
    perMessageDeflate: false,
    handleProtocols: (_protocols, request) => (request as UpgradeRequest).ocppProtocol ?? false });
  private server?: HttpServer;
  private readonly upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    void withDatabaseWorkload('protocol', () => this.handleUpgrade(request, socket, head))
      .catch((error: unknown) => {
      if (error instanceof DatabaseCapacityError) { this.reject(socket, 503); return; }
      this.logger.error({ message: 'Charger upgrade failed',
        errorType: error instanceof Error ? error.name : 'UnknownError' });
      socket.destroy();
    });
  };

  constructor(private readonly devices: OcppDeviceRepository,
    private readonly transactions: OcppTransactionRepository,
    private readonly lifecycle: OcppLifecycleService,
    private readonly leases: OcppConnectionLeaseService,
    private readonly sequences: Ocpp201SequenceService,
    private readonly admission: OcppAdmissionState,
    private readonly operator: OcppOperatorService) {}

  // Internal boundary only: authorization, capability checks and durable command
  // creation belong to the charging/orchestration layer added in a later stage.
  private readyConnection(deviceId:string,version:OcppVersion):boolean{
    const socket=this.connections.get(deviceId);
    const epoch=this.connectionEpochs.get(deviceId);
    return !!socket && epoch!==undefined && this.leases.localEpoch(deviceId)===epoch &&
      !!this.connectionCredentials.get(deviceId) &&
      this.commands.readyOn(deviceId,version,socket);
  }

  isLocalChargerReady(deviceId: string, version: OcppVersion): boolean {
    return this.readyConnection(deviceId,version);
  }

  localDeviceIds(): string[] { return this.leases.localDeviceIds(); }

  readyLocalDeviceIds(): string[] {
    return this.commands.readyDeviceIds().filter(id=>{
      const socket=this.connections.get(id);
      const epoch=this.connectionEpochs.get(id);
      return !!socket && epoch!==undefined && this.leases.localEpoch(id)===epoch &&
        !!this.connectionCredentials.get(id);
    });
  }

  async isLocalLeaseValid(deviceId: string, version: OcppVersion,
    authorizeCredential = true): Promise<boolean> {
    const epoch = this.leases.localEpoch(deviceId);
    const credentialId=this.connectionCredentials.get(deviceId);
    return epoch !== undefined && this.readyConnection(deviceId,version) &&
      credentialId !== undefined && (!authorizeCredential ||
        await this.devices.connectionAuthorized(deviceId,credentialId,true)) &&
      await this.leases.renew(deviceId, epoch) && this.readyConnection(deviceId,version) &&
      this.connectionCredentials.get(deviceId)===credentialId;
  }

  async sendCommand(deviceId: string, version: OcppVersion, action: string,
    payload: Record<string, unknown>, timeoutMs?: number,
    trace?: OcppCommandTrace): Promise<Record<string, unknown>> {
    const credentialId=this.connectionCredentials.get(deviceId);
    const connection=this.connections.get(deviceId);
    const connectionEpoch=this.connectionEpochs.get(deviceId);
    const stop=action==='RemoteStopTransaction'||action==='RequestStopTransaction';
    const start=version==='1.6J'&&action==='RemoteStartTransaction'||
      version==='2.0.1'&&action==='RequestStartTransaction';
    // Physical commands from the durable outbox authorize in the final
    // transaction. A check here cannot authorize a CALL waiting behind another.
    const fenced=(start||stop) && !!connection && connectionEpoch!==undefined &&
      !!trace?.commandId && !!trace.sessionId;
    if(!connection || connectionEpoch===undefined || !this.readyConnection(deviceId,version))
      throw new OcppCommandNotSentError('Charger connection ownership is not ready');
    const active=fenced || (credentialId&&
      await this.devices.connectionAuthorized(deviceId,credentialId));
    const recoveryAllowed=stop||action==='CancelReservation';
    if(!active&&(!credentialId||!recoveryAllowed||
      !await this.devices.connectionAuthorized(deviceId,credentialId,true))) {
      this.logger.warn({message:'OCPP command rejected before dispatch',
        chargerId:deviceId,action:diagnosticAction(action),commandId:trace?.commandId,
        sessionId:trace?.sessionId,errorCode:'CREDENTIAL_INACTIVE'});
      throw new OcppCommandNotSentError('Charger credential is no longer active');
    }
    const newWork=action==='ReserveNow'||start;
    if(!fenced && newWork && !await this.devices.commandTargetHardwareReady(
      deviceId,version,action,trace?.commandId)){
      this.logger.warn({message:'OCPP command rejected before dispatch',
        chargerId:deviceId,action:diagnosticAction(action),commandId:trace?.commandId,
        sessionId:trace?.sessionId,errorCode:'COMMAND_PRECONDITION_CHANGED'});
      throw new OcppCommandNotSentError('Charger hardware admission changed before send');
    }
    // Recheck at the serialized socket boundary: a prior CALL may hold this
    // command in memory while the organization, credential, target or lease changes.
    const wireToken=typeof payload.idTag==='string'?payload.idTag:
      typeof payload.idToken==='object'&&payload.idToken!==null&&
      typeof (payload.idToken as {idToken?:unknown}).idToken==='string'?
        (payload.idToken as {idToken:string}).idToken:undefined;
    const wireTokenHash=wireToken?createHash('sha256').update(wireToken).digest('hex'):undefined;
    // A prior CALL response can resume the router from an inbound socket
    // callback. Keep the final fence in the original dispatch workload.
    const beforeSend=()=>withDatabaseWorkload(stop?'stop':action==='GetBaseReport'?'maintenance':'dispatch',async()=>{
      if(this.connections.get(deviceId)!==connection ||
          this.connectionEpochs.get(deviceId)!==connectionEpoch ||
          this.connectionCredentials.get(deviceId)!==credentialId || !credentialId)
        return false;
      const epoch=this.leases.localEpoch(deviceId);
      if(epoch!==connectionEpoch || !this.commands.readyOn(deviceId,version,connection))return false;
      if(trace?.operatorFence)return epoch===connectionEpoch&&trace.operatorFence(credentialId,epoch);
      if(!fenced && (!await this.devices.connectionAuthorized(deviceId,credentialId,recoveryAllowed) ||
          !await this.leases.valid(deviceId,epoch)))return false;
      if(action==='GetBaseReport' && await this.devices.inventoryProbeState(deviceId)!=='READY')return false;
      if(stop){
        if(epoch!==connectionEpoch || !trace?.commandId || !trace.sessionId ||
            !await this.devices.markStopDispatch({
              deviceId,version,credentialId,epoch,commandId:trace.commandId,
              sessionId:trace.sessionId,action,transactionId:String(payload.transactionId),
            }))throw new OcppCommandPreconditionError('Remote stop target changed before dispatch');
        return true;
      }
      return !newWork || this.devices.commandTargetHardwareReady(
        deviceId,version,action,trace?.commandId,{markDispatch:true,wireTokenHash,
          ...(fenced ? {fence:{credentialId,epoch,sessionId:trace.sessionId!}} : {})});
    });
    // Router preflight failures and rejected queued checks are proven unsent.
    try { return this.commands.sendCommand(deviceId, version, action, payload,
      timeoutMs, trace, beforeSend,
      ()=>this.connections.get(deviceId)===connection &&
        this.connectionEpochs.get(deviceId)===connectionEpoch &&
        this.connectionCredentials.get(deviceId)===credentialId &&
        this.leases.localEpoch(deviceId)===connectionEpoch &&
        this.commands.readyOn(deviceId,version,connection)); }
    catch(error){
      this.logger.warn({message:'OCPP command rejected before dispatch',
        chargerId:deviceId,action:diagnosticAction(action),commandId:trace?.commandId,
        sessionId:trace?.sessionId,errorCode:'ROUTER_PREFLIGHT_REJECTED',
        errorType:error instanceof Error?error.name:'UnknownError'});
      throw new OcppCommandNotSentError(error instanceof Error?error.message:
        'Charger command rejected before send');
    }
  }

  attach(server: HttpServer): void {
    if (this.server) throw new Error('OCPP gateway already attached');
    this.server = server;
    server.on('upgrade', this.upgrade);
  }

  private async handleUpgrade(request: UpgradeRequest, socket: Duplex, head: Buffer): Promise<void> {
    const path = new URL(request.url ?? '', 'http://localhost').pathname;
    const match = /^\/ocpp\/([^/]+)$/.exec(path);
    if (!match) { this.logger.warn({message:'OCPP upgrade rejected',
      errorCode:'INVALID_PATH',httpStatus:404});this.reject(socket, 404); return; }
    let chargePointIdentity: string;
    try { chargePointIdentity = decodeURIComponent(match[1]!); }
    catch { this.logger.warn({message:'OCPP upgrade rejected',
      errorCode:'INVALID_IDENTITY_ENCODING',httpStatus:400});this.reject(socket, 400); return; }
    if (!chargePointIdentity || chargePointIdentity.length > 255 ||
        !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(chargePointIdentity)) {
      this.logger.warn({message:'OCPP upgrade rejected',
        errorCode:'INVALID_IDENTITY',httpStatus:400});
      this.reject(socket, 400); return;
    }
    if (env.NODE_ENV === 'production' && !(request.socket as TLSSocket).encrypted) {
      this.logger.warn({message:'OCPP upgrade rejected',
        chargePointIdentityHash:diagnosticUntrustedIdentity(chargePointIdentity),
        errorCode:'TLS_REQUIRED',httpStatus:403});
      this.reject(socket, 403); return;
    }
    const remote=request.socket.remoteAddress??'unknown';
    const bucketKey=remote+'|'+chargePointIdentity;
    const now=Date.now();
    if(this.attempts.size>10_000){
      for(const [key,value] of this.attempts)if(value.resetAt<=now)this.attempts.delete(key);
      if(this.attempts.size>10_000)this.attempts.clear();
    }
    const window=this.attempts.get(bucketKey);
    const attempt=window&&window.resetAt>now?window:{count:0,resetAt:now+60_000};
    attempt.count++;
    this.attempts.set(bucketKey,attempt);
    if(attempt.count>30||this.pendingHandshakes>=8){
      this.logger.warn({message:'OCPP upgrade rejected',
        chargePointIdentityHash:diagnosticUntrustedIdentity(chargePointIdentity),
        errorCode:'HANDSHAKE_LIMIT',httpStatus:429});
      this.reject(socket,429);return;
    }
    this.pendingHandshakes++;
    let identity:AuthenticatedCharger|null;
    try{identity=await this.authenticate(chargePointIdentity,request.headers.authorization);}
    finally{this.pendingHandshakes--;}
    if (!identity) {
      this.logger.warn({message:'OCPP authentication failed',
        chargePointIdentityHash:diagnosticUntrustedIdentity(chargePointIdentity),
        errorCode:'AUTHENTICATION_FAILED',httpStatus:401});
      this.reject(socket, 401); return;
    }
    const offered = new Set((request.headers['sec-websocket-protocol'] ?? '')
      .split(',').map((part) => part.trim()).filter(Boolean));
    if (!offered.has(identity.protocol)) {
      this.logger.warn({message:'OCPP subprotocol mismatch',chargePointIdentity,
        chargerId:identity.id,expectedSubprotocol:identity.protocol,
        errorCode:'SUBPROTOCOL_MISMATCH',httpStatus:400});
      this.reject(socket, 400); return;
    }
    request.ocppProtocol = identity.protocol;
    this.wss.handleUpgrade(request, socket, head, (ws) => this.connected(identity, ws));
  }

  private async authenticate(chargePointIdentity: string, authorization?: string): Promise<AuthenticatedCharger | null> {
    const basic = parseBasic(authorization);
    if (!basic || basic.username !== chargePointIdentity) return null;
    const device = await this.devices.findRegistered(chargePointIdentity);
    if (!device || !device.commissioned_at || device.security_profile !== 2 ||
        !['1.6J', '2.0.1'].includes(device.protocol_version)) return null;
    if(device.charger_credentials.length>MAX_ACTIVE_CHARGER_CREDENTIALS){
      this.logger.error({message:'Charger active credential limit exceeded',chargerId:device.id});
      return null;
    }
    const now = new Date();
    let credentialId:string|undefined;
    for(const credential of device.charger_credentials){
      if (credential.credential_type !== 'BASIC_AUTH' || credential.revoked_at ||
          credential.valid_from && credential.valid_from > now ||
          credential.valid_until && credential.valid_until <= now ||
          !credential.secret_reference.startsWith('scrypt:v1:'))continue;
      if(await verifyChargerPassword(basic.password,credential.secret_reference)){
        credentialId=credential.id;break;
      }
    }
    if (!credentialId) return null;
    if(!await this.devices.connectionAuthorized(device.id,credentialId,true))return null;
    const version = device.protocol_version as OcppVersion;
    return { id: device.id, organizationId: device.organization_id, version,
      protocol: version === '1.6J' ? 'ocpp1.6' : 'ocpp2.0.1',credentialId,
      chargePointIdentity,hadPriorConnection:device.last_connected_at!=null };
  }

  private connected(identity: AuthenticatedCharger, ws: WebSocket): void {
    // Before accepting any protocol frame, acquire DB-backed ownership.
    // A charger on another healthy node is not displaced; its successor
    // retries after the lease has actually expired.
    let epoch: bigint | null = null;
    let booted = false;
    let canResume = false;
    let resumed = false;
    const inventory = identity.version === '2.0.1' ? new OcppInventoryCollection(
      identity,this.devices,
      () => booted && this.connections.get(identity.id) === ws && this.commands.idle(identity.id,ws),
      requestId => this.sendCommand(identity.id,identity.version,'GetBaseReport',
        { requestId, reportBase: 'FullInventory' },1_000),
      error => this.logger.warn({ message: 'Charger inventory request unavailable', chargerId: identity.id,
        errorType: error instanceof Error ? error.name : 'UnknownError' }),
    ) : undefined;
    let timeoutProbe:'pending'|'running'|'done'='pending';
    const scheduleTimeoutProbe=(deferForPhysicalWork:boolean)=>{
      if(timeoutProbe!=='pending')return;
      timeoutProbe='running';
      setTimeout(()=>{
        void this.discoverConnectionTimeout(identity,ws,deferForPhysicalWork)
          .then(attempted=>{
            timeoutProbe=attempted?'done':'pending';
            if (attempted) inventory?.poll();
          });
      },0).unref();
    };
    const connectedAt = Date.now();
    let lastTransportActivityAt = connectedAt;
    let outstandingPing:{nonce:Buffer;sentAt:number}|undefined;
    let lastActivityPersistedAt = -Infinity;
    const charger={chargerId:identity.id,chargePointIdentity:identity.chargePointIdentity};
    traceOcppSocket(ws,entry=>this.logger.log({message:'OCPP socket event',...charger,...entry}));
    const noteTransportActivity=()=>{
      lastTransportActivityAt=Date.now();
      outstandingPing=undefined;
    };
    const noteProtocolActivity=async(ownedEpoch:bigint,heartbeatRecorded=false)=>{
      if(this.connections.get(identity.id)!==ws || ws.readyState!==WebSocket.OPEN)return;
      noteTransportActivity();
      const observedAt=lastTransportActivityAt;
      if(heartbeatRecorded || (observedAt-lastActivityPersistedAt>=
        PROTOCOL_ACTIVITY_WRITE_INTERVAL_MS &&
        await this.devices.recordProtocolActivity(identity.id,ownedEpoch))){
        lastActivityPersistedAt=observedAt;
      }
    };
    ws.on('pong',(nonce:Buffer)=>{
      if(this.connections.get(identity.id)===ws && ws.readyState===WebSocket.OPEN &&
          outstandingPing?.nonce.equals(nonce))noteTransportActivity();
    });
    const idleCheck = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (!booted && !canResume && Date.now() - connectedAt > BOOT_TIMEOUT_MS) {
        this.logger.warn({message:'OCPP BootNotification timeout',
          ...charger,errorCode:'BOOT_TIMEOUT'});
        ws.close(1008, 'Boot timeout');
        return;
      }
      if(this.connections.get(identity.id)!==ws)return;
      inventory?.poll();
      const now=Date.now();
      if(outstandingPing && now-outstandingPing.sentAt>=TRANSPORT_PONG_TIMEOUT_MS){
        this.logger.warn({message:'OCPP WebSocket keepalive timed out',...charger,
          errorCode:'WEBSOCKET_PONG_TIMEOUT'});
        ws.terminate();
      }else if(!outstandingPing && now-lastTransportActivityAt>=TRANSPORT_PING_INTERVAL_MS){
        outstandingPing={nonce:randomBytes(8),sentAt:now};
        ws.ping(outstandingPing.nonce);
      }
    }, 15_000);
    idleCheck.unref();
    const seen = new Map<string, { fingerprint: string; response?: string }>();
    let connectionReady = false;
    const connectWrite = withDatabaseWorkload('lease', () => this.leases.acquire(identity.id).then(async (owned) => {
      if (owned === null) {
        this.logger.warn({message:'OCPP charger connection ownership unavailable',
          ...charger,errorCode:'LEASE_HELD_ELSEWHERE'});
        ws.close(1013, 'Charger belongs to another gateway');
        return;
      }
      epoch = owned;
      identity.connectionEpoch=owned;
      if(!await this.devices.connectionAuthorized(identity.id,identity.credentialId,true)){
        this.logger.warn({message:'OCPP charger credential became inactive',
          ...charger,errorCode:'CREDENTIAL_INACTIVE'});
        await this.leases.release(identity.id,owned);
        ws.close(1008,'Credential no longer active');
        return;
      }
      // A transport reconnect does not invalidate a previously accepted boot
      // (OCPP-J 1.6 §5.4 and OCPP 2.0.1 Part 4 §5.3). Wait for a valid
      // inbound CALL before permitting outbound traffic on the new socket.
      canResume = identity.hadPriorConnection && await this.devices.hasAcceptedBoot(identity);
      if (this.leases.localEpoch(identity.id) !== owned || ws.readyState !== WebSocket.OPEN) {
        await this.leases.release(identity.id, owned);
        return;
      }
      await this.operator.confirmRotation(identity,identity.credentialId,owned);
      // Rotation can wait on the device lifecycle lock while another socket
      // acquires a newer lease. Publish all connection consumers only after
      // that wait, and never let the older callback replace its successor.
      if (this.leases.localEpoch(identity.id) !== owned || ws.readyState !== WebSocket.OPEN) {
        await this.leases.release(identity.id, owned);
        if (ws.readyState === WebSocket.OPEN) ws.close(1012, 'Replaced by newer epoch');
        return;
      }
      const previous = this.connections.get(identity.id);
      this.connections.set(identity.id, ws);
      this.connectionEpochs.set(identity.id, owned);
      this.connectionCredentials.set(identity.id,identity.credentialId);
      this.admission.bind(identity.id,identity.credentialId,owned);
      this.commands.connected(identity.id, identity.version, ws);
      this.logger.log({message:previous&&previous!==ws||identity.hadPriorConnection?
        'OCPP charger reconnected':
        'OCPP charger connected',...charger,protocolVersion:identity.version});
      if (previous && previous !== ws) previous.close(1012, 'Replaced by newer epoch');
      connectionReady = true;
    }).catch(async (error: unknown) => {
      this.logger.error({ message: 'Charger lease acquisition failed',
        ...charger,
        errorType: error instanceof Error ? error.name : 'UnknownError' });
      if(epoch!==null){
        try{await this.leases.release(identity.id,epoch);}
        catch(releaseError){this.logger.error({message:'Charger lease cleanup failed',
          ...charger,errorType:releaseError instanceof Error?releaseError.name:'UnknownError'});}
      }
      ws.close(1011, 'Connection ownership unavailable');
    }));
    this.connectWrites.add(connectWrite);
    void connectWrite.finally(() => this.connectWrites.delete(connectWrite));
    const renewAuthorized=(owned:bigint)=>this.leases.renewAuthorized(identity.id,owned,tx=>
      this.devices.connectionAuthorizedIn(tx,identity.id,identity.credentialId,true));
    let leaseChecking = false;
    let frameVerification = false;
    const leaseCheck = setInterval(() => {
      const owned = epoch;
      if (!connectionReady || owned === null || ws.readyState !== WebSocket.OPEN ||
          leaseChecking || frameVerification) return;
      leaseChecking = true;
      const renewalStarted=performance.now();
      void withDatabaseWorkload('lease', () => renewAuthorized(owned)).then(({owned:valid,authorized}) => {
        const renewalDurationMs=Math.round(performance.now()-renewalStarted);
        if(renewalDurationMs>1_000)this.logger.warn({
          message:'OCPP charger lease renewal slow',...charger,renewalDurationMs});
        if(!authorized){
          this.logger.warn({message:'OCPP charger credential became inactive',
            ...charger,errorCode:'CREDENTIAL_INACTIVE'});
          ws.close(1008,'Credential no longer active');
        }else if(!valid){
          this.logger.warn({message:'OCPP charger lease lost',...charger,errorCode:'LEASE_LOST'});
          ws.close(1012,'Charger lease lost');
        }
      }).catch((error: unknown) => {
        this.logger.error({ message: 'Charger lease renewal failed',
          ...charger,
          renewalDurationMs:Math.round(performance.now()-renewalStarted),
          ...(error instanceof DatabaseCapacityError?{capacitySource:error.source}:{}),
          errorType: error instanceof Error ? error.name : 'UnknownError' });
        ws.close(1011, 'Charger lease unavailable');
      }).finally(() => { leaseChecking = false; });
    }, 10_000);
    leaseCheck.unref();
    let chain = connectWrite;
    let queuedFrames = 0;
    ws.on('message', (data: RawData, isBinary: boolean) => {
      const receivedAt=performance.now();
      if (queuedFrames >= MAX_QUEUED_INBOUND_FRAMES) {
        ws.close(1013, 'Protocol queue busy');
        return;
      }
      queuedFrames++;
      chain = chain.then(() => withDatabaseWorkload('protocol', async () => {
        // A displaced socket must never commit evidence after its successor connects.
        if (this.connections.get(identity.id) !== ws || !connectionReady || epoch === null ||
            ws.readyState !== WebSocket.OPEN) return;
        frameVerification=true;
        let verified;
        try{verified=await renewAuthorized(epoch);}
        finally{frameVerification=false;}
        if(!verified.authorized){
          this.logger.warn({message:'OCPP charger credential became inactive',
            ...charger,errorCode:'CREDENTIAL_INACTIVE'});
          ws.close(1008,'Credential no longer active');return;
        }
        if (!verified.owned) {
          this.logger.warn({message:'OCPP charger lease lost',...charger,
            errorCode:'LEASE_LOST'});
          ws.close(1012, 'Charger lease lost');
          return;
        }
        if(this.connections.get(identity.id)!==ws || ws.readyState!==WebSocket.OPEN)return;
        if (isBinary) {
          this.logger.warn({message:'OCPP binary frame rejected',...charger,
            errorCode:'TEXT_FRAME_REQUIRED'});
          ws.close(1003, 'Text frames required'); return;
        }
        const raw = data.toString();
        let frame;
        try { frame = parseOcppFrame(raw); }
        catch (error) {
          if(error instanceof OcppCallIdError){
            this.send(ws,JSON.stringify([4,error.messageId,'ProtocolError',
              'Message ID exceeds 36 characters',{}]));
            return;
          }
          if(error instanceof OcppUnknownMessageTypeError){
            this.logger.warn({message:'Unknown OCPP message type ignored',...charger,
              errorCode:'UNKNOWN_MESSAGE_TYPE'});
            return;
          }
          if (error instanceof OcppFrameError) {
            this.logger.warn({message:'Invalid OCPP frame',...charger,
              errorCode:'INVALID_FRAME'});
            ws.close(1002, 'Invalid OCPP frame'); return;
          }
          throw error;
        }
        if (frame.type !== 'CALL') {
          let validResponse=false;
          if (!this.commands.receiveResponse(identity.id, ws, frame,()=>{validResponse=true;})) {
            this.logger.warn({message:'Unsolicited OCPP command response',
              ...charger,ocppMessageId:diagnosticId(frame.messageId),
              errorCode:'UNSOLICITED_RESPONSE'});
            ws.close(1002, 'Unsolicited command response');
          }
          if(validResponse)await noteProtocolActivity(epoch);
          return;
        }
        const fingerprint = createHash('sha256').update(raw).digest('hex');
        const prior = seen.get(frame.messageId);
        if (prior && prior.fingerprint!==fingerprint) {
          this.logger.warn({message:'OCPP message ID reused with different payload',...charger,
            ocppMessageId:diagnosticId(frame.messageId),errorCode:'MESSAGE_ID_REUSED'});
          this.send(ws,JSON.stringify([4, frame.messageId, 'ProtocolError', 'Message ID reused', {}]));
          return;
        }
        if (prior?.response!==undefined) {
          if(booted && prior.response.startsWith('[3,'))await noteProtocolActivity(epoch);
          this.send(ws,prior.response);
          return;
        }
        let response: string;
        let retryableCall=false;
        let resuming = false;
        // Storage key for transaction evidence; replies always carry the wire message ID.
        let evidenceId = frame.messageId;
        try {
          if (frame.action === 'BootNotification') canResume = false;
          this.schemas.validate(identity.version, frame.action, 'Request', frame.payload);
          if(['StartTransaction','StopTransaction','MeterValues','TransactionEvent'].includes(frame.action))
            evidenceId=await this.devices.evidenceMessageId(identity,frame.action,frame.messageId,frame.payload);
          resuming = !booted && canResume && RECONNECT_ACTIONS.has(frame.action);
          // An authenticated status report for an existing operation must be
          // durable after reconnect, but it cannot establish outbound readiness.
          const progressAllowed = !booted && canResume &&
            RECONNECT_PROGRESS_ACTIONS.has(frame.action);
          const protocolReady = booted || resuming || progressAllowed;
          if (frame.action === 'BootNotification') {
            await this.devices.recordBoot(identity, frame.messageId, frame.payload);
            booted = true;
            this.commands.bootAccepted(identity.id, ws);
            const payload = { currentTime: new Date().toISOString(), interval: HEARTBEAT_INTERVAL_SECONDS,
              status: 'Accepted' };
            this.schemas.validate(identity.version, frame.action, 'Response', payload);
            response = JSON.stringify([3, frame.messageId, payload]);
            this.logger.log({message:'OCPP BootNotification accepted',...charger,
              ocppMessageId:diagnosticId(frame.messageId),protocolVersion:identity.version});
            // Query the charger's own connection timeout after the Boot reply.
            // An unsupported or malformed response leaves the deadline unknown.
            scheduleTimeoutProbe(false);
          } else if (frame.action === 'Heartbeat') {
            if (!protocolReady) {
              this.logger.warn({message:'OCPP action before BootNotification',...charger,
                action:'Heartbeat',ocppMessageId:diagnosticId(frame.messageId),
                errorCode:'BOOT_REQUIRED'});
              response = JSON.stringify([4, frame.messageId, 'ProtocolError', 'BootNotification required', {}]);
            } else {
              if(!await this.devices.recordHeartbeat(identity,frame.messageId,frame.payload,epoch)){
                ws.close(1012,'Charger lease lost');
                return;
              }
              const payload = { currentTime: new Date().toISOString() };
              this.schemas.validate(identity.version, frame.action, 'Response', payload);
              response = JSON.stringify([3, frame.messageId, payload]);
            }
          } else if (frame.action === 'StatusNotification') {
            if (!protocolReady) {
              this.logger.warn({message:'OCPP action before BootNotification',...charger,
                action:'StatusNotification',ocppMessageId:diagnosticId(frame.messageId),
                errorCode:'BOOT_REQUIRED'});
              response = JSON.stringify([4, frame.messageId, 'ProtocolError', 'BootNotification required', {}]);
            } else {
              const evidence = identity.version === '1.6J'
                ? normalizeStatus16(frame.payload) : normalizeStatus201(frame.payload);
              await this.devices.recordStatus(identity, frame.messageId, frame.payload, evidence,receivedAt);
              if(evidence.status==='FAULTED'||evidence.errorCode){
                this.logger.warn({message:'OCPP connector fault reported',...charger,
                  ocppMessageId:diagnosticId(frame.messageId),
                  connectorNumber:evidence.connectorNumber,
                  evseNumericId:evidence.evseNumericId,
                  hardwareErrorCode:evidence.errorCode?
                    diagnosticCode(evidence.errorCode):undefined});
              }
              const payload = {};
              this.schemas.validate(identity.version, frame.action, 'Response', payload);
              response = JSON.stringify([3, frame.messageId, payload]);
            }
          } else if (protocolReady && frame.action === 'NotifyEvent' && identity.version === '2.0.1') {
            await this.devices.recordMonitoringEvents(identity, frame.messageId,
              frame.payload as Parameters<OcppDeviceRepository['recordMonitoringEvents']>[2]);
            this.schemas.validate(identity.version, frame.action, 'Response', {});
            response = JSON.stringify([3, frame.messageId, {}]);
          } else if (frame.action === 'NotifyReport' && identity.version === '2.0.1') {
            response = booted && await inventory?.receive(frame.messageId,frame.payload as InventoryReportPart)
              ? JSON.stringify([3, frame.messageId, {}])
              : JSON.stringify([4, frame.messageId, 'ProtocolError', 'Inventory report does not match a pending request', {}]);
          } else if (protocolReady && frame.action==='SignCertificate') {
            const request=frame.payload as {csr:string;certificateType?:string};
            const accepted=await this.devices.connectionAuthorized(identity.id,identity.credentialId)&&
              await this.operator.recordCertificateRequest(identity,identity.chargePointIdentity,frame.messageId,
                request.csr,request.certificateType??'ChargingStationCertificate');
            response=JSON.stringify([3,frame.messageId,{status:accepted?'Accepted':'Rejected'}]);
          } else if (protocolReady && ['FirmwareStatusNotification','SignedFirmwareStatusNotification',
            'LogStatusNotification','DiagnosticsStatusNotification'].includes(frame.action)) {
            const part=frame.payload as {requestId?:number;status?:string};
            await this.operator.recordProgress(identity,frame.messageId,frame.action,part.requestId,part.status);
            response=JSON.stringify([3,frame.messageId,{}]);
          } else if(protocolReady && identity.version==='2.0.1' &&
              frame.action==='ReservationStatusUpdate'){
            await this.devices.recordReservationStatus(identity,frame.messageId,
              frame.payload as {reservationId:number;reservationUpdateStatus:'Expired'|'Removed'});
            response=JSON.stringify([3,frame.messageId,{}]);
          } else if (protocolReady && identity.version === '2.0.1' &&
              Object.hasOwn(UNMANAGED_201_NOTIFICATIONS, frame.action)) {
            const payload = UNMANAGED_201_NOTIFICATIONS[frame.action]!;
            this.schemas.validate(identity.version, frame.action, 'Response', payload);
            if (frame.action === 'NotifyCustomerInformation')
              await this.devices.recordCustomerInformationReport(identity, frame.messageId,
                frame.payload as { requestId: number; seqNo: number; tbc?: boolean; data: string });
            else await this.devices.recordUnmanagedNotification(identity, frame.messageId,
              frame.action, frame.payload);
            response = JSON.stringify([3, frame.messageId, payload]);
          } else if (frame.action === 'SecurityEventNotification' || frame.action === 'DataTransfer') {
            if (!booted && !canResume) {
              response = JSON.stringify([4, frame.messageId, 'ProtocolError', 'BootNotification required', {}]);
            } else {
              const payload = frame.action === 'DataTransfer' ? { status: 'UnknownVendorId' } : {};
              this.schemas.validate(identity.version, frame.action, 'Response', payload);
              if (frame.action === 'SecurityEventNotification') {
                await this.devices.recordSecurityEvent(identity, frame.messageId,
                  frame.payload as { type: string; timestamp: string; techInfo?: string });
              }
              response = JSON.stringify([3, frame.messageId, payload]);
            }
          } else if (protocolReady && frame.action === 'Authorize') {
            const p = frame.payload as { idTag?: string; idToken?: {idToken:string;type:string} };
            const token = identity.version === '1.6J'
              ? { value: p.idTag ?? '', type: 'APP' }
              : { value: p.idToken?.idToken ?? '', type: p.idToken?.type ?? '' };
            const payload = identity.version === '1.6J'
              ? { idTagInfo: { status: await this.lifecycle.authorizeStatus16(identity, token) } }
              : { idTokenInfo: await this.lifecycle.authorizeInfo201(identity, token) };
            this.schemas.validate(identity.version, frame.action, 'Response', payload);
            response = JSON.stringify([3, frame.messageId, payload]);
          } else if (protocolReady && identity.version === '1.6J' && frame.action === 'StartTransaction') {
            let payload:Awaited<ReturnType<OcppLifecycleService['start16']>>|null=
              await this.devices.refusedStart16(identity,evidenceId,frame.payload);
            if(!payload)try{
              payload = await this.lifecycle.start16(identity, evidenceId,
                frame.payload as Parameters<OcppLifecycleService['start16']>[2]);
            }catch(error){
              payload=await this.devices.refuseStart16(identity,evidenceId,frame.payload,
                this.refusal(error,charger,frame));
            }
            this.schemas.validate(identity.version, frame.action, 'Response', payload);
            response = JSON.stringify([3, frame.messageId, payload]);
          } else if (protocolReady && identity.version === '1.6J' && frame.action === 'StopTransaction') {
            const stop=frame.payload as Parameters<OcppLifecycleService['stop16']>[2];
            let payload:Awaited<ReturnType<OcppLifecycleService['stop16']>>={};
            try{
              if(stop.transactionId===-1)
                await this.transactions.recordUnattributedStop16(identity,evidenceId,frame.payload);
              else payload=await this.lifecycle.stop16(identity, evidenceId,stop);
            }catch(error){
              // OCPP 1.6 §4.10: acknowledge the end, but only once its evidence is durable.
              await this.devices.recordTransaction(identity,'StopTransaction',evidenceId,
                frame.payload,false,{diagnosticReason:this.refusal(error,charger,frame)},'REJECTED');
            }
            this.schemas.validate(identity.version, frame.action, 'Response', payload);
            response = JSON.stringify([3, frame.messageId, payload]);
          } else if (protocolReady && identity.version === '1.6J' && frame.action === 'MeterValues') {
            const rawMeter=frame.payload as Parameters<typeof normalizeMeterValues16>[0];
            validateMeterValues16Envelope(rawMeter);
            // The schema-valid -1 sentinel has no attributable transaction.
            // Preserve the authenticated frame without interpreting mixed
            // meter locations as a customer billing register.
            if (rawMeter.transactionId===-1) {
              await this.transactions.recordUnattributed16(identity,evidenceId,
                frame.payload,'-1');
            } else {
              const evidence = normalizeMeterValues16(rawMeter);
              if (!evidence.transactionId || evidence.connectorNumber === 0) {
                await this.transactions.recordUnattributed16(identity,evidenceId,
                  frame.payload,evidence.transactionId);
              } else if(evidence.samples.length===0&&evidence.telemetry.length===0){
                await this.transactions.recordUnmetered16(identity,evidenceId,frame.payload,
                  evidence.transactionId,evidence.connectorNumber);
              } else if(!await this.transactions.recordFinalizedTelemetry16(identity,
                evidenceId,frame.payload,evidence.transactionId,evidence.connectorNumber,
                evidence.telemetry)) {
                await this.transactions.recordMeterEvidence(identity, evidenceId,
                  frame.action, frame.payload, {
                    protocolTransactionId: evidence.transactionId,
                    connectorNumber: evidence.connectorNumber, samples: evidence.samples,
                    telemetry:evidence.telemetry,
                  });
              }
            }
            const payload = {};
            this.schemas.validate(identity.version, frame.action, 'Response', payload);
            response = JSON.stringify([3, frame.messageId, payload]);
          } else if (protocolReady && identity.version === '2.0.1' && frame.action === 'MeterValues') {
            const meters=normalizeMeterValues201(
              frame.payload as Parameters<typeof normalizeMeterValues201>[0]);
            await this.transactions.recordStandalone201(identity,evidenceId,frame.payload,
              meters.evseNumericId,meters.samples,meters.telemetry);
            const payload={};
            this.schemas.validate(identity.version,frame.action,'Response',payload);
            response=JSON.stringify([3,frame.messageId,payload]);
          } else if (protocolReady && identity.version === '2.0.1' && frame.action === 'TransactionEvent') {
            const evidence = normalizeTransactionEvent201(
              frame.payload as Parameters<typeof normalizeTransactionEvent201>[0]);
            const state=await this.sequences.check(identity.id,evidence.transactionId,
              evidence.sequenceNumber,frame.payload,identity.organizationId);
            let transactionResponse:Record<string,unknown>={};
            let replayError:{code:string;description:string}|undefined;
            if(state==='PENDING'){
              // The original frame has only been durably staged. Its empty
              // acknowledgement is not a completed physical outcome.
              await this.sequences.record(identity.id,evidence.transactionId,
                evidence.sequenceNumber,frame.payload,epoch);
            }else if (state!=='REPLAY') {
              try {
                if (evidence.eventType !== 'Updated') {
                  transactionResponse=await this.lifecycle.event201(identity, evidenceId,
                    frame.payload as Parameters<OcppLifecycleService['event201']>[2]);
                } else {
                  const token=(frame.payload as {idToken?:{idToken:string;type:string}}).idToken;
                  transactionResponse=token ? {idTokenInfo:await this.lifecycle.authorizeTransactionInfo(identity,
                    evidence.transactionId,{value:token.idToken,type:token.type},
                    new Date((frame.payload as {timestamp:string}).timestamp),
                    evidence.evseNumericId,evidence.connectorNumber)}:{};
                  if(evidence.samples.length||evidence.telemetry.length) {
                  await this.transactions.recordMeterEvidence(identity,evidenceId,
                    frame.action,frame.payload,{
                      protocolTransactionId:evidence.transactionId,
                      ...(evidence.connectorNumber!==undefined?
                        {connectorNumber:evidence.connectorNumber}:{}),
                      ...(evidence.evseNumericId!==undefined?
                        {evseNumericId:evidence.evseNumericId}:{}),
                      samples:evidence.samples,telemetry:evidence.telemetry,
                    },false,transactionResponse);
                  }else{
                    await this.transactions.recordUnmetered201(identity,evidenceId,
                      frame.payload,evidence.transactionId,
                      evidence.evseNumericId,evidence.connectorNumber,false,transactionResponse);
                  }
                }
              } catch(error) {
                if(evidence.eventType==='Started'){
                  // E01.FR.12: a presented idToken is answered with its status. A payload
                  // fault, or a start that names no token, remains a CALLERROR.
                  if(!(frame.payload as {idToken?:unknown}).idToken ||
                      error instanceof InvalidMeterEvidenceError)throw error;
                  transactionResponse={idTokenInfo:{status:'Invalid'}};
                  await this.devices.recordTransaction(identity,'TransactionEvent',evidenceId,
                    frame.payload,false,{...transactionResponse,
                      diagnosticReason:this.refusal(error,charger,frame)},'REJECTED');
                } else {
                  if(!(error instanceof UnmatchedTransactionEvidenceError ||
                      error instanceof OcppLifecycleRejectedError))throw error;
                  const unmatched=await this.transactions.stageUnmatched201(identity,evidenceId,
                    frame.payload,evidence.transactionId);
                  if(!unmatched)throw error;
                  transactionResponse=unmatched==='INVALID_TOKEN'?{idTokenInfo:{status:'Invalid'}}:{};
                }
              }
              await this.sequences.record(identity.id,evidence.transactionId,
                evidence.sequenceNumber,frame.payload,epoch);
              if(evidence.eventType==='Started' &&
                  (transactionResponse.idTokenInfo as {status?:string}|undefined)?.status!=='Invalid')
                await this.recoverPending201(identity,evidence.transactionId);
            }else {
              // Lifecycle and sequence writes are separate idempotent operations.
              // A crash between them must heal the durable sequence on replay.
              await this.sequences.record(identity.id,evidence.transactionId,
                evidence.sequenceNumber,frame.payload,epoch);
              const replay=await this.sequences.replayOutcome(identity.id,
                evidence.transactionId,evidence.sequenceNumber);
              transactionResponse=replay.response;
              replayError=replay.callError;
            }
            if(replayError){
              response=JSON.stringify([4,frame.messageId,replayError.code,
                replayError.description,{}]);
            }else{
              const payload=transactionResponse;
              this.schemas.validate(identity.version,frame.action,'Response',payload);
              response=JSON.stringify([3,frame.messageId,payload]);
            }
          } else {
            const registered = booted || canResume;
            const code = registered ? 'NotSupported' : 'ProtocolError';
            this.logger.warn({message:registered?'Unsupported OCPP action':
              'OCPP action before BootNotification',...charger,
              ocppMessageId:diagnosticId(frame.messageId),
              action:diagnosticAction(frame.action),errorCode:registered?'NOT_SUPPORTED':'BOOT_REQUIRED'});
            response = JSON.stringify([4, frame.messageId, code,
              registered ? 'Action is not supported' : 'BootNotification required', {}]);
          }
        } catch (error) {
          const stop16=identity.version==='1.6J'&&frame.action==='StopTransaction';
          if (error instanceof DatabaseCapacityError && !stop16) {
            // A transient admission failure is never a durable replay outcome.
            seen.set(frame.messageId,{fingerprint});
            if(seen.size>1_000)seen.delete(seen.keys().next().value!);
            this.send(ws, JSON.stringify([4, frame.messageId, 'InternalError', 'Database busy', {}]));
            return;
          }
          if(error instanceof StaleOcppConnectionError){
            ws.close(1012,'Charger lease lost');
            return;
          }
          const diagnosticReason=refusalReason(error);
          const code = error instanceof OcppPayloadError ?
            (identity.version === '1.6J' ? 'FormationViolation' : 'FormatViolation') :
            error instanceof OcppUnsupportedActionError ? 'NotImplemented' :
              error instanceof InvalidStatusEvidenceError || error instanceof InvalidMeterEvidenceError ||
                error instanceof UnmatchedTransactionEvidenceError ||
                error instanceof OcppLifecycleRejectedError ||
                error instanceof Ocpp201SequenceRejectedError ?
                  'PropertyConstraintViolation' : 'InternalError';
          if(!(error instanceof LateStartReconciliationError) &&
              (error instanceof InvalidMeterEvidenceError ||
              error instanceof UnmatchedTransactionEvidenceError &&
                frame.action==='MeterValues' ||
              error instanceof OcppLifecycleRejectedError) &&
              ['MeterValues','TransactionEvent','StopTransaction','StartTransaction']
                .includes(frame.action)){
            try{
              await this.devices.recordTransaction(identity,frame.action,evidenceId,
                frame.payload,false,{callError:{code,
                  description:'Request could not be processed'},
                  diagnosticReason},'REJECTED');
            }catch(auditError){
              if(auditError instanceof StaleOcppConnectionError){
                ws.close(1012,'Charger lease lost');
                return;
              }
              this.logger.error({message:'Rejected transaction evidence audit failed',...charger,
                ocppMessageId:diagnosticId(frame.messageId),
                action:diagnosticAction(frame.action)});
            }
          }
          const detail={message:frame.action==='BootNotification'?
            'OCPP BootNotification rejected':'OCPP action rejected',
            ...charger,ocppMessageId:diagnosticId(frame.messageId),
            action:diagnosticAction(frame.action),errorCode:diagnosticCode(code),
            ...(error instanceof InvalidStatusEvidenceError &&
              error.message!=='Invalid status timestamp'?{
                diagnosticReason:'EVSE_CONNECTOR_UNMAPPED',
                ...diagnosticPort(frame.payload)}:{}),
            ...(stop16?{...diagnosticStopBoundary(frame.payload),diagnosticReason}:
              error instanceof UnmatchedTransactionEvidenceError?{diagnosticReason}:{}),
            ...(code==='InternalError'?diagnosticDatabaseCodes(error):{}),
            errorType:error instanceof Error?error.name:'UnknownError'};
          if(code==='InternalError')this.logger.error(detail);
          else this.logger.warn(detail);
          response = JSON.stringify([4, frame.messageId, code,
            error instanceof DatabaseCapacityError?'Database busy':'Request could not be processed', {}]);
          retryableCall=code==='InternalError'&&(stop16||
            identity.version==='1.6J'&&frame.action==='StartTransaction'||
            identity.version==='2.0.1'&&frame.action==='TransactionEvent'&&
            ['Started','Updated','Ended'].includes(String((frame.payload as {eventType?:unknown}).eventType))||
            RETRYABLE_PROGRESS_ACTIONS.has(frame.action));
          if (code === 'InternalError' && ['SecurityEventNotification', 'NotifyEvent', 'NotifyReport'].includes(frame.action)) {
            // The station may replay an unconfirmed event after storage recovers.
            seen.set(frame.messageId,{fingerprint});
            if(seen.size>1_000)seen.delete(seen.keys().next().value!);
            this.send(ws, response);
            return;
          }
        }
        // A transient terminal-evidence failure must allow the exact original
        // CALL to retry. Durable transaction and sequence checks make replay
        // idempotent; a changed body under the same ID remains forbidden.
        seen.set(frame.messageId, retryableCall?{fingerprint}:{fingerprint,response});
        if (seen.size > 1_000) seen.delete(seen.keys().next().value!);
        if((booted || resuming) && response.startsWith('[3,'))
          await noteProtocolActivity(epoch,frame.action==='Heartbeat');
        this.send(ws, response);
        if (resuming && response.startsWith('[3,') &&
            this.connections.get(identity.id) === ws && ws.readyState === WebSocket.OPEN) {
          booted = true;
          resumed = true;
          this.commands.bootAccepted(identity.id, ws);
          this.logger.log({message:'OCPP session resumed after reconnect',...charger,
            protocolVersion:identity.version,ocppMessageId:diagnosticId(frame.messageId)});
        }
        if(resumed && response.startsWith('[3,') &&
          (resuming || frame.action==='Heartbeat' || frame.action==='StatusNotification' ||
            frame.action==='StopTransaction' ||
            (frame.action==='TransactionEvent' &&
              (frame.payload as {eventType?:string}).eventType==='Ended'))){
          scheduleTimeoutProbe(true);
        }
      })).catch((error: unknown) => {
        if (error instanceof DatabaseCapacityError) { ws.close(1013, 'Database busy'); return; }
        this.logger.error({ message: 'OCPP connection failed',
          ...charger,
          errorType: error instanceof Error ? error.name : 'UnknownError' });
        ws.close(1011, 'Internal error');
      }).finally(() => { queuedFrames--; });
    });
    ws.on('close', (closeCode:number) => {
      this.logger.log({message:'OCPP charger disconnected',...charger,closeCode,booted});
      clearInterval(idleCheck);
      clearInterval(leaseCheck);
      inventory?.close();
      this.commands.disconnected(identity.id, ws);
      if (this.connections.get(identity.id) !== ws) return;
      this.connections.delete(identity.id);
      this.connectionEpochs.delete(identity.id);
      this.connectionCredentials.delete(identity.id);
      const owned = epoch;
      if (owned === null) return;
      this.admission.unbind(identity.id,owned);
      const write = withDatabaseWorkload('lease', () => this.leases.release(identity.id, owned))
        .then(() => {}).catch((error: unknown) => {
        this.logger.error({ message: 'Charger lease release failed',
          ...charger,
          errorType: error instanceof Error ? error.name : 'UnknownError' });
      });
      this.disconnectWrites.add(write);
      void write.finally(() => this.disconnectWrites.delete(write));
    });
    ws.on('error', (error) => {
      const detail = { message: 'Charger socket error',...charger,
        errorType: error.name };
      if (error instanceof RangeError) this.logger.warn(detail);
      else this.logger.error(detail);
    });
  }

  async refreshConnectionTimeout(deviceId:string,version:OcppVersion):Promise<boolean>{
    const ws=this.connections.get(deviceId),epoch=this.connectionEpochs.get(deviceId);
    const credentialId=this.connectionCredentials.get(deviceId);
    if(!ws||epoch===undefined||!credentialId||!this.commands.readyOn(deviceId,version,ws))return false;
    return this.discoverConnectionTimeout({id:deviceId,version,credentialId},ws,true);
  }

  private async discoverConnectionTimeout(identity:Pick<AuthenticatedCharger,'id'|'version'|'credentialId'>,
    ws:WebSocket,deferForPhysicalWork:boolean):Promise<boolean>{
    const epoch=this.connectionEpochs.get(identity.id);
    if(epoch===undefined || this.connections.get(identity.id)!==ws ||
        ws.readyState!==WebSocket.OPEN)return true;
    const action=identity.version==='1.6J'?'GetConfiguration':'GetVariables';
    const payload=identity.version==='1.6J'?
      {key:['ConnectionTimeOut']}:
      {getVariableData:[{component:{name:'TxCtrlr'},
        variable:{name:'EVConnectionTimeout'},attributeType:'Actual'}]};
    try{
      // A resumed charger can be in the middle of a physical transaction.
      // Wait for an idle heartbeat or end frame before querying configuration.
      if(deferForPhysicalWork && (!await this.devices.connectionTimeoutProbeAllowed(identity.id) ||
          !await this.devices.connectionAuthorized(identity.id,identity.credentialId) ||
          !this.commands.idle(identity.id,ws)))return false;
      if(this.connections.get(identity.id)!==ws ||
          this.connectionEpochs.get(identity.id)!==epoch ||
          this.leases.localEpoch(identity.id)!==epoch ||
          ws.readyState!==WebSocket.OPEN)return true;
      const probeStartedAt=await this.devices.connectionTimeoutProbeStartedAt(identity.id,epoch);
      // The probe may wait for a slow charger, but gives way as soon as another command is queued.
      const response=await this.commands.sendCommand(identity.id,identity.version,
        action,payload,10_000,undefined,
        async()=>this.connections.get(identity.id)===ws&&
          this.connectionEpochs.get(identity.id)===epoch&&
          this.connectionCredentials.get(identity.id)===identity.credentialId&&
          this.leases.localEpoch(identity.id)===epoch&&
          await this.leases.valid(identity.id,epoch),
        ()=>this.connections.get(identity.id)===ws&&
          this.connectionEpochs.get(identity.id)===epoch&&
          this.connectionCredentials.get(identity.id)===identity.credentialId&&
          this.leases.localEpoch(identity.id)===epoch&&
          ws.readyState===WebSocket.OPEN,
        deferForPhysicalWork?1_000:5_000);
      const seconds=reportedConnectionTimeout(identity.version,response);
      if(seconds===null || this.connections.get(identity.id)!==ws ||
          this.connectionEpochs.get(identity.id)!==epoch ||
          this.leases.localEpoch(identity.id)!==epoch)return true;
      if(await this.devices.recordConnectionTimeout(identity.id,epoch,seconds,probeStartedAt))
        this.logger.log({message:'Charger connection timeout verified',
          chargerId:identity.id,protocolVersion:identity.version,seconds});
    }catch(error){
      this.logger.warn({message:'Charger connection timeout unavailable',
        chargerId:identity.id,protocolVersion:identity.version,
        errorType:error instanceof Error?error.name:'UnknownError'});
    }
    return true;
  }

  /** Returns why a transaction CALL was refused; any other failure stays a CALLERROR. */
  private refusal(error:unknown,charger:object,
    frame:{messageId:string;action:string;payload:unknown}):string{
    const diagnosticReason=refusalReason(error);
    if(!diagnosticReason)throw error;
    this.logger.warn({message:'OCPP transaction refused',...charger,
      ocppMessageId:diagnosticId(frame.messageId),action:diagnosticAction(frame.action),
      ...(frame.action==='StopTransaction'?diagnosticStopBoundary(frame.payload):{}),
      diagnosticReason});
    return diagnosticReason;
  }

  private async recoverPending201(identity:ChargerIdentity,transactionId:string):Promise<void>{
    for(const pending of await this.transactions.pending201(identity,transactionId)){
      try{
        const frame=pending.frame as Parameters<typeof normalizeTransactionEvent201>[0];
        const normalized=normalizeTransactionEvent201(frame);
        if(normalized.eventType==='Updated'){
          const approved=pending.tokenHash && pending.tokenType &&
            await this.lifecycle.authorizeTransactionDigest(identity,normalized.transactionId,
              pending.tokenHash,pending.tokenType,new Date(frame.timestamp),
              normalized.evseNumericId,normalized.connectorNumber);
          const response=pending.tokenHash ?
            {idTokenInfo:{status:approved?'Accepted':'Invalid'}}:{};
          if(normalized.samples.length||normalized.telemetry.length)await this.transactions.recordMeterEvidence(identity,
            pending.messageId,'TransactionEvent',frame,{
              protocolTransactionId:normalized.transactionId,
              ...(normalized.connectorNumber!==undefined?
                {connectorNumber:normalized.connectorNumber}:{}),
              ...(normalized.evseNumericId!==undefined?
                {evseNumericId:normalized.evseNumericId}:{}),
              samples:normalized.samples,telemetry:normalized.telemetry,
            },true,response);
          else await this.transactions.recordUnmetered201(identity,pending.messageId,frame,
            normalized.transactionId,normalized.evseNumericId,normalized.connectorNumber,true,response);
        }else if(normalized.eventType==='Ended'){
          await this.lifecycle.event201(identity,pending.messageId,frame,true,pending);
        }
      }catch(error){
        if(error instanceof StaleOcppConnectionError)throw error;
        await this.transactions.deferPending201(pending.id,identity);
        this.logger.warn({message:'Pending OCPP transaction evidence awaits reconciliation',
          chargerId:identity.id,errorType:error instanceof Error?error.name:'UnknownError'});
      }
    }
  }

  async reconcilePending201(limit=40):Promise<number>{
    const candidates=await this.transactions.recoverablePending201(limit);
    for(const item of candidates){
      await this.recoverPending201({id:item.id,organizationId:item.organizationId,
        version:'2.0.1',protocol:'ocpp2.0.1'},item.transactionId);
    }
    return candidates.length;
  }

  private send(ws: WebSocket, response: string): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(response);
  }

  private reject(socket: Duplex, status: number): void {
    socket.end(`HTTP/1.1 ${status} ${status === 401 ? 'Unauthorized' : 'Rejected'}\r\n`+
      (status===429||status===503?'Retry-After: 1\r\n':'')+'Connection: close\r\nContent-Length: 0\r\n\r\n');
  }

  async onModuleDestroy(): Promise<void> {
    this.server?.off('upgrade', this.upgrade);
    const owned = [...this.connectionEpochs.entries()];
    const sockets = [...this.connections.values()];
    this.connections.clear();
    for(const [id,token] of owned)this.admission.unbind(id,token);
    this.connectionEpochs.clear();
    this.connectionCredentials.clear();
    this.commands.shutdown();
    for (const ws of sockets) ws.terminate();
    // Drain connection acquisitions before releasing only our epochs.
    await Promise.allSettled([...this.connectWrites]);
    await Promise.allSettled(owned.map(([id, token]) => this.leases.release(id, token)));
    await Promise.allSettled([...this.disconnectWrites]);
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }
}
function parseBasic(header?: string): { username: string; password: Buffer } | null {
  if (!header || header.length > 1_024 || !/^Basic /i.test(header)) return null;
  const encoded = header.slice(6);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  const value = Buffer.from(encoded, 'base64');
  const colon = value.indexOf(0x3a);
  if (colon < 1 || colon === value.length - 1) return null;
  // OCPP 1.6 AuthorizationKey carries hex on the OCPP wire. HTTP Basic
  // carries its decoded bytes, which need not be valid UTF-8.
  return { username: value.subarray(0, colon).toString('utf8'), password: value.subarray(colon + 1) };
}
