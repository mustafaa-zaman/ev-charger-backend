import { createHash } from 'node:crypto';

export function diagnosticUntrustedIdentity(value:string):string {
  return `sha256:${createHash('sha256').update(value).digest('hex').slice(0,16)}`;
}

/** Charger-supplied protocol fields are never logged verbatim unless bounded and safe. */
export function diagnosticId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))
    return value;
  return `sha256:${createHash('sha256').update(value).digest('hex').slice(0, 16)}`;
}

export function diagnosticAction(value: unknown): string {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9]{0,79}$/.test(value)
    ? value : '[invalid]';
}

export function diagnosticCode(value: unknown): string {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(value)
    ? value : 'INVALID_CODE';
}

/** Record the meter boundary without copying idTag or embedded meter payloads. */
export function diagnosticStopBoundary(payload: unknown) {
  const input=payload as {transactionId?:unknown;meterStop?:unknown;timestamp?:unknown;
    transactionData?:unknown}|null;
  const timestamp=input?.timestamp;
  const time=typeof timestamp==='string'&&timestamp.length<=64?Date.parse(timestamp):NaN;
  return {
    transactionId:Number.isSafeInteger(input?.transactionId)?input?.transactionId:undefined,
    meterStop:typeof input?.meterStop==='number'&&Number.isFinite(input.meterStop)?input.meterStop:undefined,
    stopTimestamp:Number.isFinite(time)?new Date(time).toISOString():undefined,
    embeddedMeterBatches:Array.isArray(input?.transactionData)?input.transactionData.length:undefined,
  };
}

/** Prisma and PostgreSQL error codes are safe to record. Their messages are not. */
export function diagnosticDatabaseCodes(error: unknown) {
  const value=error as {code?:unknown;meta?:{code?:unknown}}|null;
  const code=(input:unknown)=>typeof input==='string'&&/^[0-9A-Z]{5}$/.test(input)?input:undefined;
  return {databaseCode:code(value?.code),databaseCauseCode:code(value?.meta?.code)};
}

export function diagnosticPort(payload: unknown): {
  evseNumericId?:number;connectorNumber?:number
} {
  if (!payload || typeof payload !== 'object') return {};
  const row=payload as {evseId?:unknown;connectorId?:unknown};
  const bounded=(value:unknown):value is number=>Number.isSafeInteger(value) &&
    (value as number)>=0 && (value as number)<=2_147_483_647;
  return {
    ...(bounded(row.evseId)?{evseNumericId:row.evseId}:{}),
    ...(bounded(row.connectorId)?{connectorNumber:row.connectorId}:{}),
  };
}

// Credentials are the only values left out of the traffic log.
const SECRET_FIELD=/^(idTag|parentIdTag|idToken|groupIdToken|customerIdentifier|password|apnPassword|secret|token|pin|simPin|localAuthorizationList)$/i;
const SECRET_NAME=/password|authorizationkey|secret/i;

function withoutSecrets(value:unknown,field=''):unknown {
  if(SECRET_FIELD.test(field))return '[REDACTED]';
  if(Array.isArray(value))return value.map(item=>withoutSecrets(item,field));
  if(!value||typeof value!=='object')return value;
  const row=value as {key?:unknown;variable?:{name?:unknown}};
  // A configuration entry or variable names its secret beside the value.
  const secretValue=SECRET_NAME.test(String(row.key))||SECRET_NAME.test(String(row.variable?.name));
  return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,
    secretValue&&['value','attributeValue','variableAttribute'].includes(key)||
      field==='vpn'&&key==='key'?'[REDACTED]':withoutSecrets(item,key)]));
}

/** One listener for every event of a charger WebSocket: everything it emits (message, ping,
 * pong, close, error) and everything sent to it. Logging never changes what is received or sent. */
export function traceOcppSocket(socket:{emit:(...args:never[])=>boolean;
  send:(...args:never[])=>void},log:(entry:Record<string,unknown>)=>void):void {
  // A reply carries no action name, so remember the action of each recent call.
  const calls=new Map<string,string>();
  const frame=(direction:'IN'|'OUT',raw:unknown):Record<string,unknown>=>{
    try{
      const parsed=JSON.parse(String(raw)) as unknown[];
      const [type,messageId]=parsed as [number,string];
      const caller=type===2?direction:direction==='IN'?'OUT':'IN';
      const key=`${caller}:${messageId}`;
      const action=type===2?diagnosticAction(parsed[2]):calls.get(key)??'[unknown]';
      if(type===2){
        if(calls.size>=64)calls.delete(calls.keys().next().value!);
        calls.set(key,action);
      }
      return {frameType:type===2?'CALL':type===3?'CALLRESULT':type===4?'CALLERROR':'UNKNOWN',
        action,ocppMessageId:diagnosticId(messageId),
        ...(type===4?{errorCode:diagnosticCode(parsed[2])}:
          {payload:withoutSecrets(parsed[type===2?3:2])})};
    }catch{
      // Unparsed bytes could hold a credential, so only their size is kept.
      return {frameType:'INVALID',bytes:String(raw).length};
    }
  };
  const record=(event:string,direction:'IN'|'OUT',value:unknown)=>{
    try{
      log({event,direction,
        ...(event==='message'||event==='send'?frame(direction,value):
          event==='close'?{closeCode:value}:
          value instanceof Error?{errorType:value.name}:{})});
    }catch{ /* a log failure must not reach the socket */ }
  };
  const emit=socket.emit.bind(socket) as (...args:unknown[])=>boolean;
  socket.emit=((name:string,...args:unknown[])=>{
    record(name,'IN',args[0]);return emit(name,...args);
  }) as typeof socket.emit;
  if(typeof socket.send!=='function')return;
  const send=socket.send.bind(socket) as (...args:unknown[])=>void;
  socket.send=((...args:unknown[])=>{record('send','OUT',args[0]);send(...args);}) as typeof socket.send;
}
