import { X509Certificate } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { env } from '../../config/env.js';
import { chargerWssUrl } from '../../config/ocpp-endpoint.js';
import { ApiException } from '../../common/api-exception.js';
import { OcppPayloadError, OcppSchemaValidator, type OcppVersion } from './schema-validator.js';

const id=z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const index=z.number().int().min(0).max(65535);
const date=z.iso.datetime({offset:true});
const stationVariable=z.enum(['HeartbeatInterval','ConnectionTimeOut','MeterValueSampleInterval',
  'ClockAlignedDataInterval','MeterValuesSampledData','StopTxnSampledData']);
const offlinePolicyVariable=z.enum(['LocalAuthorizeOffline','LocalPreAuthorize','AllowOfflineTxForUnknownId']);
const commonReadVariable=z.enum([...stationVariable.options,...offlinePolicyVariable.options]);
const legacyRecoveryVariable=z.enum(['TransactionMessageAttempts','TransactionMessageRetryInterval',
  'SupportedFileTransferProtocols']);
// OCPP 2.0.1 device-model variables that the standard Get/SetVariables tests address.
// ItemsPerMessage and BytesPerMessage are instance-qualified in the device model.
const model201ReadVariable=z.enum(['OfflineThreshold','AuthorizeRemoteStart','ItemsPerMessageGetReport',
  'ItemsPerMessageGetVariables','BytesPerMessageGetReport','BytesPerMessageGetVariables']);
const readableStationVariable=z.enum([...commonReadVariable.options,...legacyRecoveryVariable.options,
  ...model201ReadVariable.options]);
export const isLegacyOfflinePolicyVariable=(key:string)=>offlinePolicyVariable.safeParse(key).success;
const certType=z.enum(['CentralSystemRootCertificate','CSMSRootCertificate','ManufacturerRootCertificate','V2GRootCertificate']);
const hash=z.strictObject({ hashAlgorithm:z.enum(['SHA256','SHA384','SHA512']),
  issuerNameHash:z.string().regex(/^[0-9a-f]+$/i).max(128),
  issuerKeyHash:z.string().regex(/^[0-9a-f]+$/i).max(128),
  serialNumber:z.string().regex(/^[0-9a-f]+$/i).max(40),
}).refine(h=>h.issuerNameHash.length===Number(h.hashAlgorithm.slice(3))/4 &&
  h.issuerKeyHash.length===h.issuerNameHash.length);
const customerIdentifier=z.string().regex(/^[A-Za-z0-9*\-_=:+|@.]+$/).min(1).max(64);
const profileId=z.number().int().min(1).max(2147483647);
const rates=z.enum(['A','W']);
const purpose=z.enum(['ChargePointMaxProfile','TxDefaultProfile','TxProfile']);
const localIdTag=z.string().regex(/^[A-Za-z0-9*\-_=:+|@.]{1,20}$/);
const localListEntry=z.union([
  z.strictObject({idTag:localIdTag,expiryDate:date}),
  z.strictObject({idTag:localIdTag,remove:z.literal(true)})]);
const period=z.strictObject({startPeriod:z.number().int().min(0).max(604800),
  limit:z.number().finite().min(0).max(1_000_000),numberPhases:z.number().int().min(1).max(3).optional()});
const profile=z.strictObject({connectorId:index,chargingProfileId:profileId,
  stackLevel:z.number().int().min(0).max(99),chargingProfilePurpose:purpose,
  chargingProfileKind:z.enum(['Absolute','Relative','Recurring']),
  recurrencyKind:z.enum(['Daily','Weekly']).optional(),validFrom:date.optional(),validTo:date.optional(),
  startSchedule:date.optional(),chargingRateUnit:rates,duration:z.number().int().min(1).max(604800),
  periods:z.array(period).min(1).max(48),
}).refine(p=>p.periods[0]?.startPeriod===0 &&
  p.periods.every((v,i)=>v.startPeriod<p.duration && (!i || v.startPeriod>p.periods[i-1]!.startPeriod)) &&
  (p.chargingProfileKind==='Relative' ? !p.startSchedule : !!p.startSchedule) &&
  (p.chargingProfileKind==='Recurring')===!!p.recurrencyKind &&
  (!p.validFrom || !p.validTo || Date.parse(p.validFrom)<Date.parse(p.validTo)) &&
  (p.chargingProfilePurpose!=='ChargePointMaxProfile' || p.connectorId===0));
const requestSchemas={
  ROTATE:z.strictObject({}),
  FIRMWARE:z.strictObject({artifactId:id,retrieveAt:date,installAt:date.optional()}).refine(x=>
    !x.installAt||Date.parse(x.installAt)>Date.parse(x.retrieveAt)),
  CERT_INSTALL:z.strictObject({artifactId:id,certificateType:certType}),
  CERT_LIST:z.union([z.strictObject({certificateType:z.union([certType,
    z.enum(['MORootCertificate','V2GCertificateChain'])])}),z.strictObject({all:z.literal(true)})]),
  CERT_DELETE:hash,
  CERT_SIGNED:z.strictObject({requestId:z.uuid(),artifactId:id}),
  LOG:z.strictObject({destinationId:id,logType:z.enum(['DiagnosticsLog','SecurityLog']),
    oldestTimestamp:date.optional(),latestTimestamp:date.optional()}).refine(x=>
    !x.oldestTimestamp||!x.latestTimestamp||Date.parse(x.oldestTimestamp)<=Date.parse(x.latestTimestamp)),
  DIAGNOSTICS:z.strictObject({destinationId:id}),
  CONFIG_READ:z.strictObject({keys:z.array(readableStationVariable).min(1).max(6)}),
  // OCPP 1.6J TC_019_1: GetConfiguration without keys. Service-level only, no REST route.
  CONFIG_READ_ALL:z.strictObject({}),
  CONFIG_WRITE:z.strictObject({key:z.enum([...stationVariable.options,'OfflineThreshold']),
    value:z.number().int().min(1).max(86400)}),
  AVAILABILITY:z.strictObject({port:index,connectorId:index.min(1).optional(),state:z.enum(['Operative','Inoperative'])})
    .refine(b=>b.connectorId===undefined||b.port>0,'Connector scope requires an EVSE'),
  RESET:z.strictObject({mode:z.enum(['Soft','Hard','Immediate','OnIdle']),confirmActiveReset:z.literal(true).optional()})
    .refine(b=>!b.confirmActiveReset||b.mode==='Immediate','Active reset confirmation requires Immediate'),
  UNLOCK:z.strictObject({connectorId:index.min(1),evseId:index.min(1).optional()}),
  TRIGGER:z.strictObject({message:z.enum(['BootNotification','Heartbeat','StatusNotification','MeterValues',
    'FirmwareStatusNotification','DiagnosticsStatusNotification','LogStatusNotification','SignChargePointCertificate',
    'SignChargingStationCertificate','TransactionEvent']),port:index.optional(),connectorId:index.min(1).optional(),
    diagnosticOperationId:z.uuid().optional(),destinationId:id.optional()})
    .refine(b=>b.connectorId===undefined||!!b.port,'Connector scope requires an EVSE')
    .refine(b=>b.message==='DiagnosticsStatusNotification'
      ?!!b.diagnosticOperationId&&!!b.destinationId&&b.port===undefined&&b.connectorId===undefined
      :b.diagnosticOperationId===undefined&&b.destinationId===undefined,
    'A diagnostic status observation requires the prior operation and its approved destination'),
  CLEAR_CACHE:z.strictObject({}),
  CUSTOMER_INFO:z.strictObject({report:z.boolean(),clear:z.boolean(),
    idToken:z.strictObject({idToken:customerIdentifier.max(36),type:z.enum(['Central','eMAID','ISO14443',
      'ISO15693','KeyCode','Local','MacAddress','NoAuthorization'])}).optional(),
    customerCertificate:hash.optional(),customerIdentifier:customerIdentifier.optional()})
    .refine(b=>b.report||b.clear,'Request a report, a clear, or both')
    .refine(b=>[b.idToken,b.customerCertificate,b.customerIdentifier].filter(x=>x!==undefined).length===1,
      'Provide exactly one customer reference'),
  LOCAL_LIST_VERSION:z.strictObject({}),
  PROFILE_SET:profile,
  PROFILE_TX:z.strictObject({sessionId:z.uuid(),profile}),
  // By id, by criteria (TC_067 step 5) or every profile (step 7). All three stay valid.
  PROFILE_CLEAR:z.union([z.strictObject({chargingProfileId:profileId}),z.strictObject({all:z.literal(true)}),
    z.strictObject({connectorId:index.optional(),chargingProfilePurpose:purpose.optional(),
      stackLevel:z.number().int().min(0).max(99).optional()})
      .refine(b=>b.connectorId!==undefined||b.chargingProfilePurpose!==undefined||b.stackLevel!==undefined,
        'Provide at least one clear criterion')]),
  // The target URL, transport, version and Security Profile are fixed by the server.
  SET_NETWORK_PROFILE:z.strictObject({configurationSlot:z.number().int().min(1).max(65535),
    ocppInterface:z.enum(['Wired0','Wired1','Wired2','Wired3','Wireless0','Wireless1','Wireless2','Wireless3'])
      .default('Wired0'),messageTimeout:z.number().int().min(5).max(3600).default(30)}),
  SEND_LOCAL_LIST:z.strictObject({listVersion:z.number().int().min(1).max(2147483647),
    updateType:z.enum(['Full','Differential']),entries:z.array(localListEntry).max(100)})
    .refine(b=>new Set(b.entries.map(e=>e.idTag)).size===b.entries.length,'Duplicate idTag')
    .refine(b=>b.updateType==='Differential'?b.entries.length>0:b.entries.every(e=>!('remove' in e)),
      'Differential needs entries; removals are only valid in a Differential update'),
  COMPOSITE:z.strictObject({connectorId:index,duration:z.number().int().min(1).max(604800),
    chargingRateUnit:rates}),
} as const;
export type OperatorKind=keyof typeof requestSchemas;
export function operatorBodySchema(kind:OperatorKind|'PROFILE_NEXT_START'){
  const definition=z.toJSONSchema(kind==='PROFILE_NEXT_START'?profile:requestSchemas[kind]);
  delete definition.$schema;
  return definition;
}
export const operatorTypes=Object.keys(requestSchemas).map(kind=>'OPERATOR_'+kind);
export const isOperatorType=(type:string)=>operatorTypes.includes(type);
export const disruptiveOperatorTypes=operatorTypes.filter(x=>!['OPERATOR_CERT_LIST','OPERATOR_CONFIG_READ','OPERATOR_CONFIG_READ_ALL',
  'OPERATOR_COMPOSITE','OPERATOR_LOG','OPERATOR_TRIGGER','OPERATOR_LOCAL_LIST_VERSION','OPERATOR_CUSTOMER_INFO'].includes(x));
export const stopObservationTypes=['OPERATOR_CONFIG_READ','OPERATOR_TRIGGER','OPERATOR_DIAGNOSTICS'] as const;

/** Return the connector scope of a standard read-only 1.6J recovery request. */
export function stopObservationPort(type:string,action:string,wire:Record<string,unknown>):number|null|undefined {
  if(type==='OPERATOR_CONFIG_READ'&&action==='GetConfiguration'&&Array.isArray(wire.key)&&
      wire.key.length>0&&wire.key.every(key=>legacyRecoveryVariable.safeParse(key).success))return null;
  if(type==='OPERATOR_TRIGGER'&&action==='TriggerMessage'&&
    wire.requestedMessage==='DiagnosticsStatusNotification'&&wire.connectorId===undefined)return null;
  if(type==='OPERATOR_TRIGGER'&&action==='TriggerMessage'&&
      (wire.requestedMessage==='MeterValues'||wire.requestedMessage==='StatusNotification')&&
      typeof wire.connectorId==='number'&&Number.isSafeInteger(wire.connectorId)&&wire.connectorId>0)
    return wire.connectorId;
  if(type==='OPERATOR_DIAGNOSTICS'&&action==='GetDiagnostics'&&typeof wire.location==='string'&&
      safeHttps(wire.location))return null;
  return undefined;
}

/** Observe only one unresolved, acknowledged physical stop. The outbox scan
 * and the send-time fence both recheck the recorded target. */
export function canObserveStop16(device:Prisma.Sql,session:Prisma.Sql,port:Prisma.Sql){
  return Prisma.sql`EXISTS (
    SELECT 1 FROM charging_sessions recovered JOIN connectors p ON p.id=recovered.connector_id
    WHERE recovered.charging_device_id=${device} AND recovered.id::text=${session}
      AND recovered.status='STOP_REQUESTED' AND recovered.started_at IS NOT NULL
      AND recovered.stopped_at IS NULL AND NULLIF(recovered.protocol_transaction_id,'') IS NOT NULL
      AND ((${port})::text IS NULL OR p.connector_number::text=(${port})::text)
      AND EXISTS (SELECT 1 FROM charger_commands stop WHERE stop.charging_device_id=recovered.charging_device_id
        AND stop.organization_id=recovered.organization_id AND stop.charging_session_id=recovered.id
        AND stop.command_type='REMOTE_STOP' AND stop.protocol_version='1.6J' AND stop.status='ACKNOWLEDGED'
        AND stop.sent_at IS NOT NULL AND stop.acknowledged_at IS NOT NULL
        AND stop.command_payload->>'protocolTransactionId'=recovered.protocol_transaction_id)
      AND NOT EXISTS (SELECT 1 FROM charging_sessions other WHERE other.charging_device_id=recovered.charging_device_id
        AND other.id<>recovered.id AND other.status IN ('PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED'))
      AND NOT EXISTS (SELECT 1 FROM charger_commands pending WHERE pending.charging_device_id=recovered.charging_device_id
        AND pending.command_type IN ('REMOTE_START','REMOTE_STOP') AND pending.status IN ('PENDING','SENDING'))
      AND NOT EXISTS (SELECT 1 FROM reservations booking WHERE booking.charging_device_id=recovered.charging_device_id
        AND booking.status IN ('PENDING','CONFIRMED','ACTIVE'))
      AND NOT EXISTS (SELECT 1 FROM charger_events e WHERE e.charging_device_id=recovered.charging_device_id
        AND e.action='LateStartIncident' AND e.processing_status='PENDING'))`;
}

function safeHttps(value:string):boolean {
  try {
    const url=new URL(value);
    return url.protocol==='https:' && !url.username && !url.password && !url.hash;
  } catch {return false;}
}
const artifact=z.strictObject({
  deviceId:z.uuid(),location:z.string().max(512).refine(safeHttps).optional(),
  expiresAt:date.optional(),
  legacyDiagnostic:z.strictObject({operationId:z.uuid(),sha256:z.string().regex(/^[a-f0-9]{64}$/)}).optional(),
  signingCertificate:z.string().max(5500).optional(),
  signature:z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).max(800).optional(),
  certificate:z.string().max(5500).optional(),
  certificateChain:z.string().max(10_000).optional(),
});
const manifest=z.record(id,artifact);
function loadManifest():z.infer<typeof manifest>{
  if(!env.OCPP_OPERATOR_ARTIFACTS)return {};
  try{return manifest.parse(JSON.parse(env.OCPP_OPERATOR_ARTIFACTS));}
  catch{throw new Error('Invalid OCPP_OPERATOR_ARTIFACTS configuration');}
}
const artifacts=loadManifest();
function fail(message:string):never{throw new ApiException('INVALID_OCPP_OPERATOR_REQUEST',message,400);}
export function approvedOperatorArtifact(deviceId:string,key:string) {
  const entry=Object.hasOwn(artifacts,key)?artifacts[key]:undefined;
  if(!entry||entry.deviceId!==deviceId)fail('No approved artifact or destination for this charger');
  return entry;
}
function checkedCertificate(pem:string,ca:boolean):string {
  if(!/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$/.test(pem) ||
      pem.match(/-----BEGIN CERTIFICATE-----/g)?.length!==1)fail('Expected one approved PEM certificate');
  try {
    const x509=new X509Certificate(pem);
    if(x509.ca!==ca||Date.parse(x509.validFrom)>Date.now()||Date.parse(x509.validTo)<=Date.now())
      fail('Approved certificate is not valid for this operation');
  } catch {fail('Approved certificate is not valid for this operation');}
  return pem;
}
const modelVariables:Record<z.infer<typeof commonReadVariable>,[string,string]> = {
  HeartbeatInterval:['OCPPCommCtrlr','HeartbeatInterval'],
  ConnectionTimeOut:['TxCtrlr','EVConnectionTimeout'],
  MeterValueSampleInterval:['SampledDataCtrlr','TxUpdatedInterval'],
  ClockAlignedDataInterval:['AlignedDataCtrlr','Interval'],
  MeterValuesSampledData:['SampledDataCtrlr','TxUpdatedMeasurands'],
  StopTxnSampledData:['SampledDataCtrlr','TxEndedMeasurands'],
  LocalAuthorizeOffline:['AuthCtrlr','LocalAuthorizeOffline'],
  LocalPreAuthorize:['AuthCtrlr','LocalPreAuthorize'],
  AllowOfflineTxForUnknownId:['AuthCtrlr','OfflineTxForUnknownIdEnabled'],
};
const model201Variables:Record<z.infer<typeof model201ReadVariable>,{c:string;v:string;i?:string}> = {
  OfflineThreshold:{c:'OCPPCommCtrlr',v:'OfflineThreshold'},
  AuthorizeRemoteStart:{c:'AuthCtrlr',v:'AuthorizeRemoteStart'},
  ItemsPerMessageGetReport:{c:'DeviceDataCtrlr',v:'ItemsPerMessage',i:'GetReport'},
  ItemsPerMessageGetVariables:{c:'DeviceDataCtrlr',v:'ItemsPerMessage',i:'GetVariables'},
  BytesPerMessageGetReport:{c:'DeviceDataCtrlr',v:'BytesPerMessage',i:'GetReport'},
  BytesPerMessageGetVariables:{c:'DeviceDataCtrlr',v:'BytesPerMessage',i:'GetVariables'},
};
export function parseOperatorInput<K extends OperatorKind>(kind:K,input:unknown):z.output<(typeof requestSchemas)[K]> {
  const result=requestSchemas[kind].safeParse(input);
  if(!result.success)fail('Invalid parameters for this OCPP operation');
  return result.data as z.output<(typeof requestSchemas)[K]>;
}
export function operatorRequest(kind:OperatorKind, version:OcppVersion, deviceId:string,
  input:unknown, requestId:number, chargePointIdentity?:string):{action:string;wire:Record<string,unknown>} {
  const legacy=version==='1.6J';
  const build=(action:string,wire:Record<string,unknown>)=>({action,wire});
  switch(kind){
    case 'ROTATE':parseOperatorInput(kind,input);return build(legacy?'ChangeConfiguration':'SetVariables',{});
    case 'FIRMWARE':{
      const b=parseOperatorInput(kind,input),a=approvedOperatorArtifact(deviceId,b.artifactId);
      if(!a.location||!a.signature||!a.signingCertificate)fail('Approved signed firmware metadata is incomplete');
      if(Date.parse(b.retrieveAt)<Date.now()-60_000||Date.parse(b.retrieveAt)>Date.now()+86_400_000)
        fail('Firmware retrieval must be within the next 24 hours');
      return build(legacy?'SignedUpdateFirmware':'UpdateFirmware',{requestId,firmware:{
        location:a.location,retrieveDateTime:b.retrieveAt,signature:a.signature,
        signingCertificate:checkedCertificate(a.signingCertificate,false),
        ...(b.installAt?{installDateTime:b.installAt}:{}),
      }});
    }
    case 'LOG':{
      const b=parseOperatorInput(kind,input),a=approvedOperatorArtifact(deviceId,b.destinationId);
      if(!a.location)fail('No approved private upload destination');
      return build('GetLog',{requestId,logType:b.logType,log:{remoteLocation:a.location,
        ...(b.oldestTimestamp?{oldestTimestamp:b.oldestTimestamp}:{}),
        ...(b.latestTimestamp?{latestTimestamp:b.latestTimestamp}:{})}});
    }
    case 'DIAGNOSTICS':{
      const b=parseOperatorInput(kind,input),a=approvedOperatorArtifact(deviceId,b.destinationId);
      if(!legacy||!a.location||!new URL(a.location).pathname.endsWith('/'))
        fail('An approved OCPP 1.6 diagnostic upload directory is required');
      return build('GetDiagnostics',{location:a.location});
    }
    case 'CERT_INSTALL':
    case 'CERT_LIST':{
      const b=parseOperatorInput(kind,input);
      if(!('certificateType' in b)){
        if(legacy)fail('OCPP 1.6J certificate inventory requires a certificate type');
        return build('GetInstalledCertificateIds',{});
      }
      const t=b.certificateType;
      const certificateType=legacy?(t==='CSMSRootCertificate'?'CentralSystemRootCertificate':t)
        :(t==='CentralSystemRootCertificate'?'CSMSRootCertificate':t);
      if(kind==='CERT_LIST')return build('GetInstalledCertificateIds',
        {certificateType:legacy?certificateType:[certificateType]});
      const a=approvedOperatorArtifact(deviceId,(b as z.infer<typeof requestSchemas.CERT_INSTALL>).artifactId);
      if(!a.certificate)fail('No approved root certificate');
      return build('InstallCertificate',{certificateType,certificate:checkedCertificate(a.certificate,true)});
    }
    case 'CERT_DELETE':return build('DeleteCertificate',{certificateHashData:parseOperatorInput(kind,input)});
    case 'CERT_SIGNED':parseOperatorInput(kind,input);return build('CertificateSigned',{});
    case 'CONFIG_READ_ALL':{
      parseOperatorInput(kind,input);
      if(!legacy)fail('Retrieve-all configuration requires OCPP 1.6J; 2.0.1 uses GetBaseReport');
      return build('GetConfiguration',{});
    }
    case 'CONFIG_READ':{
      const b=parseOperatorInput(kind,input);
      if(legacy&&b.keys.some(key=>model201ReadVariable.safeParse(key).success))
        fail('This device-model variable requires OCPP 2.0.1');
      return legacy?build('GetConfiguration',{key:b.keys}):build('GetVariables',{
        getVariableData:b.keys.map(key=>{
          const model=model201ReadVariable.safeParse(key);
          if(model.success){
            const m=model201Variables[model.data];
            return {component:{name:m.c},variable:{name:m.v,...(m.i?{instance:m.i}:{})}};
          }
          const common=commonReadVariable.safeParse(key);
          if(!common.success)fail('OCPP 1.6 recovery settings are not OCPP 2.0.1 variables');
          const [c,v]=modelVariables[common.data];return {component:{name:c},variable:{name:v}};
        })});
    }
    case 'CONFIG_WRITE':{
      const b=parseOperatorInput(kind,input);
      if(['MeterValuesSampledData','StopTxnSampledData'].includes(b.key))fail('Only approved numeric settings are writable');
      if(b.key==='OfflineThreshold'){
        if(legacy)fail('This device-model variable requires OCPP 2.0.1');
        return build('SetVariables',{setVariableData:[{component:{name:'OCPPCommCtrlr'},
          variable:{name:'OfflineThreshold'},attributeValue:String(b.value)}]});
      }
      const [c,v]=modelVariables[b.key];
      return legacy?build('ChangeConfiguration',{key:b.key,value:String(b.value)}):build('SetVariables',{
        setVariableData:[{component:{name:c},variable:{name:v},attributeValue:String(b.value)}]});
    }
    case 'AVAILABILITY':{
      const b=parseOperatorInput(kind,input);
      if(legacy&&b.connectorId!==undefined)fail('Use port for the OCPP 1.6J connector number');
      return legacy?build('ChangeAvailability',{connectorId:b.port,type:b.state}):
        build('ChangeAvailability',{operationalStatus:b.state,
          ...(b.port?{evse:{id:b.port,...(b.connectorId?{connectorId:b.connectorId}:{})}}:{})});
    }
    case 'RESET':{
      const {mode}=parseOperatorInput(kind,input);
      return build('Reset',{type:mode});
    }
    case 'UNLOCK':{
      const b=parseOperatorInput(kind,input);
      return build('UnlockConnector',legacy?{connectorId:b.connectorId}:{connectorId:b.connectorId,evseId:b.evseId});
    }
    case 'TRIGGER':{
      const b=parseOperatorInput(kind,input);
      if(legacy&&b.message==='BootNotification')
        fail('An accepted OCPP 1.6J charger cannot be asked to trigger BootNotification');
      if(!legacy&&b.message==='DiagnosticsStatusNotification')fail('This diagnostic status observation requires OCPP 1.6J');
      if(legacy&&(b.connectorId!==undefined||['SignChargingStationCertificate','TransactionEvent'].includes(b.message)))
        fail('The requested trigger or scope requires OCPP 2.0.1');
      // OCPP 1.6 allows connectorId 0 (the charge point itself) for StatusNotification.
      if(!legacy&&b.port===0)fail('Station-level trigger scope is unsupported');
      const requestedMessage=!legacy&&b.message==='SignChargePointCertificate'?'SignChargingStationCertificate':b.message;
      return build(legacy&&['SignChargePointCertificate','LogStatusNotification'].includes(b.message)?'ExtendedTriggerMessage':'TriggerMessage',
        {requestedMessage,...(b.port!==undefined?legacy?{connectorId:b.port}:
          {evse:{id:b.port,...(b.connectorId?{connectorId:b.connectorId}:{})}}:{})});
    }
    case 'CLEAR_CACHE':parseOperatorInput(kind,input);return build('ClearCache',{});
    case 'CUSTOMER_INFO':{
      if(legacy)fail('Customer information requires OCPP 2.0.1');
      return build('CustomerInformation',{requestId,...parseOperatorInput(kind,input)});
    }
    case 'LOCAL_LIST_VERSION':parseOperatorInput(kind,input);return build('GetLocalListVersion',{});
    case 'PROFILE_SET':
    case 'PROFILE_TX':{
      if(!legacy)fail('This profile operation requires OCPP 1.6J');
      const b=kind==='PROFILE_TX'?parseOperatorInput(kind,input).profile:parseOperatorInput(kind,input);
      if(kind==='PROFILE_TX'?(b.chargingProfilePurpose!=='TxProfile'||!b.connectorId||
          b.chargingProfileKind==='Recurring'):b.chargingProfilePurpose==='TxProfile')
        fail('Transaction profiles require a specific connector and an authorized transaction');
      return build('SetChargingProfile',{connectorId:b.connectorId,csChargingProfiles:{
        chargingProfileId:b.chargingProfileId,stackLevel:b.stackLevel,
        chargingProfilePurpose:b.chargingProfilePurpose,chargingProfileKind:b.chargingProfileKind,
        recurrencyKind:b.recurrencyKind,validFrom:b.validFrom,validTo:b.validTo,
        chargingSchedule:{duration:b.duration,startSchedule:b.startSchedule,
          chargingRateUnit:b.chargingRateUnit,chargingSchedulePeriod:b.periods},
      }});
    }
    case 'PROFILE_CLEAR':{
      if(!legacy)fail('This profile operation requires OCPP 1.6J');
      const b=parseOperatorInput(kind,input);
      if('all' in b)return build('ClearChargingProfile',{});
      if('chargingProfileId' in b)return build('ClearChargingProfile',{id:b.chargingProfileId});
      return build('ClearChargingProfile',{...(b.connectorId!==undefined?{connectorId:b.connectorId}:{}),
        ...(b.chargingProfilePurpose?{chargingProfilePurpose:b.chargingProfilePurpose}:{}),
        ...(b.stackLevel!==undefined?{stackLevel:b.stackLevel}:{})});
    }
    case 'SET_NETWORK_PROFILE':{
      const b=parseOperatorInput(kind,input);
      if(legacy)fail('Network profile changes require OCPP 2.0.1');
      if(!chargePointIdentity)fail('A registered charger identity is required');
      const url=chargerWssUrl(chargePointIdentity);
      // Never write an unencrypted or foreign endpoint. The station keeps Security Profile 2.
      if(!url.startsWith('wss://')||url.length>512)fail('A secure CSMS WebSocket endpoint is required');
      return build('SetNetworkProfile',{configurationSlot:b.configurationSlot,connectionData:{
        ocppVersion:'OCPP20',ocppTransport:'JSON',ocppCsmsUrl:url,messageTimeout:b.messageTimeout,
        securityProfile:2,ocppInterface:b.ocppInterface}});
    }
    case 'SEND_LOCAL_LIST':{
      const b=parseOperatorInput(kind,input);
      if(!legacy)fail('Local authorization list distribution requires OCPP 1.6J');
      return build('SendLocalList',{listVersion:b.listVersion,updateType:b.updateType,
        ...(b.entries.length?{localAuthorizationList:b.entries.map(e=>'remove' in e?{idTag:e.idTag}:
          {idTag:e.idTag,idTagInfo:{status:'Accepted',expiryDate:e.expiryDate}})}:{})});
    }
    case 'COMPOSITE':{
      const b=parseOperatorInput(kind,input);
      return build('GetCompositeSchedule',legacy?b:{evseId:b.connectorId,duration:b.duration,
        chargingRateUnit:b.chargingRateUnit});
    }
  }
}

export function nextStartProfile(input:unknown){
  const b=profile.safeParse(input);
  if(!b.success||b.data.chargingProfilePurpose!=='TxProfile'||b.data.chargingProfileKind==='Recurring'||
      b.data.connectorId===0)fail('A connector-scoped TxProfile is required for the next authorized start');
  const {connectorId,chargingProfileId,stackLevel,chargingProfilePurpose,chargingProfileKind,validFrom,validTo,
    startSchedule,chargingRateUnit,duration,periods}=b.data;
  const result={connectorId, profile:{chargingProfileId,stackLevel,chargingProfilePurpose,chargingProfileKind,
    ...(validFrom?{validFrom}:{}),...(validTo?{validTo}:{}),chargingSchedule:{duration,
      ...(startSchedule?{startSchedule}:{}),chargingRateUnit,chargingSchedulePeriod:periods}}};
  assertRemoteStartProfile16(connectorId,result.profile);
  return result;
}

const startProfileSchema=new OcppSchemaValidator();
export function assertRemoteStartProfile16(connectorId:number,chargingProfile:unknown):void{
  try{
    startProfileSchema.validate('1.6J','RemoteStartTransaction','Request',{
      idTag:'validated-profile',connectorId,chargingProfile});
  }catch(error){
    if(error instanceof OcppPayloadError)fail('Profile is not valid for an OCPP 1.6 remote start');
    throw error;
  }
  const validTo=(chargingProfile as {validTo?:unknown}).validTo;
  if(typeof validTo==='string'&&Date.parse(validTo)<=Date.now())
    fail('The staged charging profile validity window has expired');
}
