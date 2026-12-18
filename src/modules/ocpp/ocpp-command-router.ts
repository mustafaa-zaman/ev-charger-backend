import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { Logger } from '@nestjs/common';
import { OcppSchemaValidator, type OcppFrame, type OcppVersion } from './schema-validator.js';
import { diagnosticCode, diagnosticId } from './ocpp-diagnostics.js';

// Internal transport only: callers must persist/authorize commands and verify
// charger capabilities before using this router. No public command API exists.
const MAX_PENDING_PER_CHARGER = 32;
const MAX_LATE_RESPONSE_IDS = 128;
const DEFAULT_TIMEOUT_MS = 30_000;

const centralActions: Record<OcppVersion, ReadonlySet<string>> = {
  '1.6J': new Set([
    'CancelReservation', 'ChangeAvailability', 'ChangeConfiguration', 'ClearCache',
    'ClearChargingProfile', 'DataTransfer', 'GetCompositeSchedule', 'GetConfiguration',
    'GetDiagnostics', 'GetLocalListVersion', 'RemoteStartTransaction',
    'RemoteStopTransaction', 'ReserveNow', 'Reset', 'SendLocalList',
    'SetChargingProfile', 'TriggerMessage', 'UnlockConnector', 'UpdateFirmware',
    'SignedUpdateFirmware','GetLog','InstallCertificate','DeleteCertificate',
    'GetInstalledCertificateIds','CertificateSigned','ExtendedTriggerMessage',
  ]),
  '2.0.1': new Set([
    'CancelReservation', 'ChangeAvailability', 'ClearCache', 'ClearChargingProfile',
    'CustomerInformation','DataTransfer', 'GetBaseReport', 'GetChargingProfiles', 'GetCompositeSchedule',
    'GetLocalListVersion', 'GetVariables', 'RequestStartTransaction', 'RequestStopTransaction',
    'ReserveNow', 'Reset', 'SetChargingProfile', 'SetVariables', 'TriggerMessage',
    'UnlockConnector', 'UpdateFirmware',
    'GetLog','InstallCertificate','DeleteCertificate','GetInstalledCertificateIds','CertificateSigned',
    'SetNetworkProfile',
  ]),
};

export class OcppCommandUnavailableError extends Error {}
export class OcppCommandNotSentError extends OcppCommandUnavailableError {}
export class OcppCommandPreconditionError extends OcppCommandNotSentError {}
export class OcppCommandTimeoutError extends Error {}
export class OcppCommandProtocolError extends Error {}
export class OcppRemoteCommandError extends Error {
  constructor(readonly ocppCode: string) { super('Charger returned an OCPP CALLERROR'); }
}
export interface OcppCommandTrace {
  commandId?:string;sessionId?:string;requestedAtMs?:number;dispatchDeadlineMs?:number;
  claimCommittedAtMs?:number;
  operatorFence?:(credentialId:string,epoch:bigint)=>Promise<boolean>;
}

interface PendingCommand {
  action: string;
  trace?: OcppCommandTrace;
  timeout: ReturnType<typeof setTimeout>;
  resolve(value: Record<string, unknown>): void;
  reject(reason: Error): void;
  /** Shortens the response wait to `yieldAfterMs` once another command is queued behind. */
  yield?(): void;
}

interface QueuedCommand {
  id: string;
  action: string;
  trace?: OcppCommandTrace;
  frame: string;
  timeoutMs: number;
  timeout: ReturnType<typeof setTimeout>;
  resolve(value: Record<string, unknown>): void;
  reject(reason: Error): void;
  beforeSend?: () => Promise<boolean>;
  canWrite?: () => boolean;
  yieldAfterMs?: number;
}

interface ConnectionState {
  deviceId:string;
  socket: WebSocket;
  version: OcppVersion;
  booted: boolean;
  pending: Map<string, PendingCommand>;
  queue: QueuedCommand[];
  expired: Set<string>;
  pumping: boolean;
}

type ResponseFrame = Extract<OcppFrame, { type: 'CALLRESULT' | 'CALLERROR' }>;

export class OcppCommandRouter {
  private readonly logger=new Logger(OcppCommandRouter.name);
  private readonly states = new Map<string, ConnectionState>();
  constructor(private readonly schemas: OcppSchemaValidator) {}

  connected(deviceId: string, version: OcppVersion, socket: WebSocket): void {
    const previous = this.states.get(deviceId);
    if (previous) this.rejectAll(previous, new OcppCommandUnavailableError('Charger connection replaced'));
    this.states.set(deviceId, { deviceId,socket, version, booted: false,
      pending: new Map(), queue: [], expired: new Set(), pumping:false });
  }

  ready(deviceId: string, version: OcppVersion): boolean {
    const state = this.states.get(deviceId);
    return !!state && state.booted && state.version === version &&
      state.socket.readyState === WebSocket.OPEN;
  }

  readyOn(deviceId:string,version:OcppVersion,socket:WebSocket):boolean{
    return this.states.get(deviceId)?.socket===socket && this.ready(deviceId,version);
  }

  readyDeviceIds(): string[] {
    return [...this.states].filter(([id,state])=>this.ready(id,state.version))
      .map(([id])=>id);
  }

  idle(deviceId:string,socket:WebSocket):boolean{
    const state=this.states.get(deviceId);
    return state?.socket===socket&&!state.pumping&&!state.pending.size&&!state.queue.length;
  }

  bootAccepted(deviceId: string, socket: WebSocket): void {
    const state = this.states.get(deviceId);
    if (state?.socket === socket) state.booted = true;
  }

  disconnected(deviceId: string, socket: WebSocket): void {
    const state = this.states.get(deviceId);
    if (!state || state.socket !== socket) return;
    this.rejectAll(state, new OcppCommandUnavailableError('Charger disconnected'));
    this.states.delete(deviceId);
  }

  shutdown(): void {
    for (const state of this.states.values()) {
      this.rejectAll(state, new OcppCommandUnavailableError('OCPP gateway shutting down'));
    }
    this.states.clear();
  }

  sendCommand(deviceId: string, version: OcppVersion, action: string,
    payload: Record<string, unknown>, timeoutMs = DEFAULT_TIMEOUT_MS,
    trace?:OcppCommandTrace,beforeSend?:()=>Promise<boolean>,
    canWrite?:()=>boolean,yieldAfterMs?:number): Promise<Record<string, unknown>> {
    const state = this.states.get(deviceId);
    if (!state || !state.booted || state.version !== version || state.socket.readyState !== WebSocket.OPEN) {
      throw new OcppCommandUnavailableError('Charger is not ready for commands');
    }
    if (!centralActions[version].has(action)) {
      throw new OcppCommandProtocolError('Action is not permitted as a central-system command');
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 50 || timeoutMs > 60_000) {
      throw new RangeError('Command timeout must be 50-60000 milliseconds');
    }
    if (state.pending.size + state.queue.length >= MAX_PENDING_PER_CHARGER) {
      throw new OcppCommandUnavailableError('Too many outstanding charger commands');
    }
    // Strict version-specific validation before anything is sent to the charger.
    this.schemas.validate(version, action, 'Request', payload);
    const messageId = randomUUID();
    const frame = JSON.stringify([2, messageId, action, payload]);
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(() => {
        const index=state.queue.findIndex(job=>job.id===messageId);
        if(index<0)return;
        state.queue.splice(index,1);
        this.logger.warn({message:'OCPP command expired before dispatch',chargerId:deviceId,
          commandId:trace?.commandId,sessionId:trace?.sessionId,
          ocppMessageId:diagnosticId(messageId),action,errorCode:'QUEUE_TIMEOUT'});
        reject(new OcppCommandNotSentError('Charger command expired in queue before sending'));
      },timeoutMs);
      timeout.unref();
      state.queue.push({id:messageId,action,frame,timeoutMs,timeout,resolve,reject,trace,beforeSend,canWrite,
        yieldAfterMs});
      for(const pending of state.pending.values())pending.yield?.();
      void this.pump(state);
    });
  }

  private async pump(state: ConnectionState): Promise<void> {
    if(state.pumping || state.pending.size || !state.queue.length)return;
    state.pumping=true;
    const job=state.queue[0]!;
    let admissible=true;
    let admissionError:OcppCommandNotSentError|undefined;
    try { if(job.beforeSend) admissible=await job.beforeSend(); }
    catch(error) {
      admissible=false;
      if(error instanceof OcppCommandNotSentError)admissionError=error;
    }
    // Queue timeout or socket replacement can occur while the final database
    // check is in flight. Neither case may write the old frame to the socket.
    if(state.queue[0]!==job){
      state.pumping=false;
      void this.pump(state);
      return;
    }
    state.queue.shift();
    clearTimeout(job.timeout);
    state.pumping=false;
    if(job.trace?.dispatchDeadlineMs!==undefined && Date.now()>=job.trace.dispatchDeadlineMs){
      job.reject(new OcppCommandNotSentError('Charger command expired before socket dispatch'));
      void this.pump(state);
      return;
    }
    if(!admissible){
      this.logger.warn({message:'OCPP command not dispatched',chargerId:state.deviceId,
        commandId:job.trace?.commandId,sessionId:job.trace?.sessionId,
        ocppMessageId:diagnosticId(job.id),action:job.action,errorCode:'PRE_SEND_CHECK_FAILED'});
      job.reject(admissionError??new OcppCommandNotSentError('Charger command admission changed before send'));
      void this.pump(state);
      return;
    }
    if(this.states.get(state.deviceId)!==state || !state.booted ||
        (job.canWrite && !job.canWrite()) ||
        state.socket.readyState!==WebSocket.OPEN){
      this.logger.warn({message:'OCPP command not dispatched',chargerId:state.deviceId,
        commandId:job.trace?.commandId,sessionId:job.trace?.sessionId,
        ocppMessageId:diagnosticId(job.id),action:job.action,errorCode:'SOCKET_UNAVAILABLE'});
      job.reject(new OcppCommandNotSentError('Charger disconnected before command was sent'));
      void this.pump(state);
      return;
    }
    const expire=()=>{
      if(!state.pending.delete(job.id))return;
      this.rememberExpired(state,job.id);
      this.logger.warn({message:'OCPP command response timed out',chargerId:state.deviceId,
        commandId:job.trace?.commandId,sessionId:job.trace?.sessionId,
        ocppMessageId:diagnosticId(job.id),action:job.action,errorCode:'RESPONSE_TIMEOUT'});
      job.reject(new OcppCommandTimeoutError('Charger command timed out; physical outcome is unknown'));
      void this.pump(state);
    };
    const dispatchAt=Date.now();
    const timeout=setTimeout(expire,job.timeoutMs);
    timeout.unref();
    const pending:PendingCommand={action:job.action,timeout,resolve:job.resolve,reject:job.reject,
      trace:job.trace};
    if(job.yieldAfterMs!==undefined){
      const yieldAfterMs=job.yieldAfterMs;
      pending.yield=()=>{
        pending.yield=undefined;
        clearTimeout(pending.timeout);
        pending.timeout=setTimeout(expire,
          Math.max(0,Math.min(yieldAfterMs,job.timeoutMs)-(Date.now()-dispatchAt)));
        pending.timeout.unref();
      };
    }
    state.pending.set(job.id,pending);
    if(state.queue.length)pending.yield?.();
    this.logger.log({message:'OCPP command dispatching',chargerId:state.deviceId,
      commandId:job.trace?.commandId,sessionId:job.trace?.sessionId,
      ocppMessageId:diagnosticId(job.id),action:job.action,
      dispatchLatencyMs:job.trace?.requestedAtMs===undefined?undefined:
        Math.max(0,dispatchAt-job.trace.requestedAtMs),
      claimToSocketMs:job.trace?.claimCommittedAtMs===undefined?undefined:
        Math.max(0,dispatchAt-job.trace.claimCommittedAtMs)});
    try{
      state.socket.send(job.frame,(error?:Error)=>{
        if(error)this.failOne(state,job.id,
          new OcppCommandUnavailableError('Charger command write outcome is unknown'));
      });
    }catch{
      this.failOne(state,job.id,
        new OcppCommandUnavailableError('Charger command write outcome is unknown'));
    }
  }

  receiveResponse(deviceId: string, socket: WebSocket, frame: ResponseFrame,
    onValidResponse?:()=>void): boolean {
    const state = this.states.get(deviceId);
    if (!state || state.socket !== socket) return false;
    const pending = state.pending.get(frame.messageId);
    if (!pending) return state.expired.has(frame.messageId);
    state.pending.delete(frame.messageId);
    clearTimeout(pending.timeout);
    if (frame.type === 'CALLERROR') {
      onValidResponse?.();
      this.logger.warn({message:'OCPP charger rejected command',chargerId:deviceId,
        commandId:pending.trace?.commandId,sessionId:pending.trace?.sessionId,
        ocppMessageId:diagnosticId(frame.messageId),action:pending.action,
        errorCode:diagnosticCode(frame.code)});
      pending.reject(new OcppRemoteCommandError(frame.code));
      void this.pump(state);
      return true;
    }
    try {
      this.schemas.validate(state.version, pending.action, 'Response', frame.payload);
    } catch {
      this.logger.warn({message:'Invalid OCPP command response',chargerId:deviceId,
        commandId:pending.trace?.commandId,sessionId:pending.trace?.sessionId,
        ocppMessageId:diagnosticId(frame.messageId),action:pending.action,
        errorCode:'INVALID_RESPONSE'});
      pending.reject(new OcppCommandProtocolError('Charger returned an invalid command response'));
      socket.close(1002, 'Invalid command response');
      return true;
    }
    onValidResponse?.();
    pending.resolve(frame.payload as Record<string, unknown>);
    const status=(frame.payload as {status?:unknown}).status;
    this.logger.log({message:'OCPP command response received',chargerId:deviceId,
      commandId:pending.trace?.commandId,sessionId:pending.trace?.sessionId,
      ocppMessageId:diagnosticId(frame.messageId),action:pending.action,
      responseStatus:status==='Accepted'||status==='Rejected'||status==='Scheduled'?status:'OTHER'});
    void this.pump(state);
    return true;
  }

  private failOne(state: ConnectionState, id: string, reason: Error): void {
    const pending = state.pending.get(id);
    if (!pending) return;
    state.pending.delete(id);
    clearTimeout(pending.timeout);
    this.logger.warn({message:'OCPP command socket outcome unavailable',
      chargerId:state.deviceId,commandId:pending.trace?.commandId,
      sessionId:pending.trace?.sessionId,ocppMessageId:diagnosticId(id),
      action:pending.action,errorType:reason.constructor.name});
    pending.reject(reason);
    void this.pump(state);
  }

  private rejectAll(state: ConnectionState, reason: Error): void {
    for(const job of state.queue.splice(0)){
      clearTimeout(job.timeout);
      job.reject(new OcppCommandNotSentError(reason.message));
    }
    for (const id of [...state.pending.keys()]) this.failOne(state, id, reason);
    state.expired.clear();
    state.booted = false;
  }

  private rememberExpired(state: ConnectionState, id: string): void {
    state.expired.add(id);
    if (state.expired.size > MAX_LATE_RESPONSE_IDS) state.expired.delete(state.expired.values().next().value!);
  }
}
