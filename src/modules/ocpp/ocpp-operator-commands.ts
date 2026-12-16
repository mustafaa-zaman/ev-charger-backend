import { X509Certificate } from 'node:crypto';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { ApiException } from '../../common/api-exception.js';
import type { OcppVersion } from './schema-validator.js';

const id=z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const index=z.number().int().min(0).max(65535);
const date=z.iso.datetime({offset:true});
const stationVariable=z.enum(['HeartbeatInterval','ConnectionTimeOut','MeterValueSampleInterval',
  'ClockAlignedDataInterval','MeterValuesSampledData','StopTxnSampledData']);
const offlinePolicyVariable=z.enum(['LocalAuthorizeOffline','LocalPreAuthorize','AllowOfflineTxForUnknownId']);
const readableStationVariable=z.enum([...stationVariable.options,...offlinePolicyVariable.options]);
export const isLegacyOfflinePolicyVariable=(key:string)=>offlinePolicyVariable.safeParse(key).success;
const certType=z.enum(['CentralSystemRootCertificate','CSMSRootCertificate','ManufacturerRootCertificate','V2GRootCertificate']);
const hash=z.strictObject({ hashAlgorithm:z.enum(['SHA256','SHA384','SHA512']),
  issuerNameHash:z.string().regex(/^[0-9a-f]+$/i).max(128),
  issuerKeyHash:z.string().regex(/^[0-9a-f]+$/i).max(128),
  serialNumber:z.string().regex(/^[0-9a-f]+$/i).max(40),
}).refine(h=>h.issuerNameHash.length===Number(h.hashAlgorithm.slice(3))/4 &&
  h.issuerKeyHash.length===h.issuerNameHash.length);
const profileId=z.number().int().min(1).max(2147483647);
const rates=z.enum(['A','W']);
const purpose=z.enum(['ChargePointMaxProfile','TxDefaultProfile','TxProfile']);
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
  CONFIG_WRITE:z.strictObject({key:stationVariable,value:z.number().int().min(1).max(86400)}),
  AVAILABILITY:z.strictObject({port:index,connectorId:index.min(1).optional(),state:z.enum(['Operative','Inoperative'])})
    .refine(b=>b.connectorId===undefined||b.port>0,'Connector scope requires an EVSE'),
  RESET:z.strictObject({mode:z.enum(['Soft','Hard','Immediate','OnIdle']),confirmActiveReset:z.literal(true).optional()})
    .refine(b=>!b.confirmActiveReset||b.mode==='Immediate','Active reset confirmation requires Immediate'),
  UNLOCK:z.strictObject({connectorId:index.min(1),evseId:index.min(1).optional()}),
  TRIGGER:z.strictObject({message:z.enum(['BootNotification','Heartbeat','StatusNotification','MeterValues',
    'FirmwareStatusNotification','LogStatusNotification','SignChargePointCertificate',
    'SignChargingStationCertificate','TransactionEvent']),port:index.optional(),connectorId:index.min(1).optional()})
    .refine(b=>b.connectorId===undefined||!!b.port,'Connector scope requires an EVSE'),
  CLEAR_CACHE:z.strictObject({}),
  LOCAL_LIST_VERSION:z.strictObject({}),
  PROFILE_SET:profile,
  PROFILE_TX:z.strictObject({sessionId:z.uuid(),profile}),
  PROFILE_CLEAR:z.union([z.strictObject({chargingProfileId:profileId}),z.strictObject({all:z.literal(true)})]),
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
export const disruptiveOperatorTypes=operatorTypes.filter(x=>!['OPERATOR_CERT_LIST','OPERATOR_CONFIG_READ',
  'OPERATOR_COMPOSITE','OPERATOR_LOG','OPERATOR_TRIGGER','OPERATOR_LOCAL_LIST_VERSION'].includes(x));

function safeHttps(value:string):boolean {
  try {
    const url=new URL(value);
    return url.protocol==='https:' && !url.username && !url.password && !url.hash;
  } catch {return false;}
}
const artifact=z.strictObject({
  deviceId:z.uuid(),location:z.string().max(512).refine(safeHttps).optional(),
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
const modelVariables:Record<z.infer<typeof readableStationVariable>,[string,string]> = {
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
export function parseOperatorInput<K extends OperatorKind>(kind:K,input:unknown):z.output<(typeof requestSchemas)[K]> {
  const result=requestSchemas[kind].safeParse(input);
  if(!result.success)fail('Invalid parameters for this OCPP operation');
  return result.data as z.output<(typeof requestSchemas)[K]>;
}
export function operatorRequest(kind:OperatorKind, version:OcppVersion, deviceId:string,
  input:unknown, requestId:number):{action:string;wire:Record<string,unknown>} {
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
      if(!legacy||!a.location)fail('An approved OCPP 1.6 diagnostic upload destination is required');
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
    case 'CONFIG_READ':{
      const b=parseOperatorInput(kind,input);
      return legacy?build('GetConfiguration',{key:b.keys}):build('GetVariables',{
        getVariableData:b.keys.map(key=>{const [c,v]=modelVariables[key];return {component:{name:c},variable:{name:v}};})});
    }
    case 'CONFIG_WRITE':{
      const b=parseOperatorInput(kind,input);
      if(['MeterValuesSampledData','StopTxnSampledData'].includes(b.key))fail('Only approved numeric settings are writable');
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
      if(legacy&&(b.connectorId!==undefined||['SignChargingStationCertificate','TransactionEvent'].includes(b.message)))
        fail('The requested trigger or scope requires OCPP 2.0.1');
      const requestedMessage=!legacy&&b.message==='SignChargePointCertificate'?'SignChargingStationCertificate':b.message;
      return build(legacy&&['SignChargePointCertificate','LogStatusNotification'].includes(b.message)?'ExtendedTriggerMessage':'TriggerMessage',
        {requestedMessage,...(b.port?legacy?{connectorId:b.port}:
          {evse:{id:b.port,...(b.connectorId?{connectorId:b.connectorId}:{})}}:{})});
    }
    case 'CLEAR_CACHE':parseOperatorInput(kind,input);return build('ClearCache',{});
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
      return build('ClearChargingProfile','all' in b?{}:{id:b.chargingProfileId});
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
  return {connectorId, profile:{chargingProfileId,stackLevel,chargingProfilePurpose,chargingProfileKind,
    ...(validFrom?{validFrom}:{}),...(validTo?{validTo}:{}),chargingSchedule:{duration,
      ...(startSchedule?{startSchedule}:{}),chargingRateUnit,chargingSchedulePeriod:periods}}};
}
