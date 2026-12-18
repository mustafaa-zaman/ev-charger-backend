import { CUSTOMER_INFO_MAX_REPORT_EVENTS, summarizeCustomerReport } from './ocpp-customer-information.js';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ApiException } from '../../common/api-exception.js';
import { Prisma } from '../../generated/prisma/client.js';
import { z } from 'zod';
import { PrismaService } from '../../database/prisma.service.js';
import { OcppAdmissionState, operatorRecoveryHold } from './ocpp-admission-state.js';
import { canonicalOcppFingerprint } from './ocpp-audit.js';
import { hashChargerPassword, MAX_ACTIVE_CHARGER_CREDENTIALS } from './charger-password.js';
import { encryptCommandValue, decryptToken, type EncryptionEnvelope } from './ocpp-command-encryption.js';
import { fenceOcppEvidence, lockDeviceLifecycle, StaleOcppConnectionError } from './device-lifecycle-lock.js';
import { approvedOperatorArtifact, canObserveStop16, isLegacyOfflinePolicyVariable, operatorRequest,
  parseOperatorInput, nextStartProfile, stopObservationPort, type OperatorKind } from './ocpp-operator-commands.js';
import { validOcpp16TransactionId } from './ocpp16-transaction-id.js';
import { stationCertificateMatches, verifyStationCsr } from './ocpp-station-certificate.js';
import { OcppCommandNotSentError, OcppRemoteCommandError } from './ocpp-command-router.js';
import type { OcppGatewayService } from './ocpp-gateway.service.js';
import { OcppPayloadError, OcppSchemaValidator, type OcppVersion } from './schema-validator.js';
import type { ChargerIdentity } from './ocpp.types.js';
import { controllerHardwareReady, currentAvailableConnectorReceipt } from './connector-start-eligibility.js';
import { completeScheduledControls, unsafeScheduledControlSessions } from './ocpp-scheduled-control.js';
import { sameVariableTarget201, type VariableTarget201 } from './ocpp-variable-target.js';

const schema=new OcppSchemaValidator();
const activeSessions=['PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED'];
const activeBookings=['PENDING','CONFIRMED','ACTIVE'];
const longRunning=new Set(['OPERATOR_FIRMWARE','OPERATOR_LOG','OPERATOR_DIAGNOSTICS']);
const operationExpiryMs=60_000;
const terminalReports=new Set(['Installed','DownloadedAndInstalled','InstallationFailed','DownloadFailed',
  'InvalidSignature','InstallVerificationFailed','InstallationVerificationFailed','InstallRebootFailed',
  'Uploaded','UploadFailed','UploadFailure','BadMessage','PermissionDenied','NotSupportedOperation']);
const acceptedStates=new Set(['Accepted','RebootRequired','Scheduled','Unlocked','AcceptedCanceled','AcceptedWithWarning']);
type Tx=Prisma.TransactionClient;
type Prepared={ action:string; encryptedWire:EncryptionEnvelope; fingerprint:string;
  requestId:number; credentialId?:string; oldCredentialId?:string; operatorReconciled?:boolean;
  resetMode?:string;
  canSchedule?:boolean; controlPort?:number; controlConnector?:number; scheduledControl?:boolean;
  activeImmediateReset?:boolean; observeTransaction?:boolean; firmwareScheduledAt?:string;
  stopRecoverySessionId?:string; stopRecoveryPort?:number|null;
  diagnosticProbe?:{operationId:string;expiresAt:string};
  diagnosticProbeEpoch?:string;
  diagnosticDestination?:{digest:string;expiresAt:string|null} };
type Result={status:string;result?:Prisma.InputJsonValue};
type OperatorRow=Prisma.ChargerCommandGetPayload<object>;
const observation=z.strictObject({observedAt:z.iso.datetime({offset:true}),
  evidenceReference:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/-]{5,99}$/)});
export const reconcileFirmwareInput=observation.extend({
  firmwareVersion:z.string().trim().min(1).max(50),verifiedNoPendingUpdate:z.literal(true)});
export const reconcileCredentialInput=observation.extend({verifiedCredentialRollback:z.literal(true)});

const safeStatus=(value:unknown)=>typeof value==='string'&&/^[A-Za-z]{1,40}$/.test(value)?value:undefined;
const safeValue=(input:unknown)=>typeof input==='string'&&/^(?:\d{1,6}|(?:Energy\.Active\.Import\.Register|Power\.Active\.Import|Voltage|Current\.Import|SoC)(?:,(?:Energy\.Active\.Import\.Register|Power\.Active\.Import|Voltage|Current\.Import|SoC))*)$/.test(input)
  ?input:undefined;
const safeBoolean=(input:unknown)=>input==='true'||input==='false'?input:undefined;
const writesConnectionTimeout=(version:string,wire:Record<string,unknown>)=>
  version==='1.6J'&&wire.key==='ConnectionTimeOut'||
  version==='2.0.1'&&Array.isArray(wire.setVariableData)&&
    (wire.setVariableData as Array<VariableTarget201>)[0]?.component.name==='TxCtrlr'&&
    (wire.setVariableData as Array<VariableTarget201>)[0]?.variable.name==='EVConnectionTimeout';
const fileTransferProtocols=(input:unknown)=>typeof input==='string'&&
  /^(?:FTP|FTPS|HTTP|HTTPS)(?:\s*,\s*(?:FTP|FTPS|HTTP|HTTPS))*$/.test(input)
  ?input.split(',').map(x=>x.trim()).join(','):undefined;

function signedNeonExpiry(location:string):string|null {
  const url=new URL(location);
  const query=url.searchParams, signed=query.get('X-Amz-Date')??'';
  const match=/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(signed);
  const ttl=query.get('X-Amz-Expires')??'';
  if(!/\.storage\.[a-z0-9.-]+\.neon\.tech$/.test(url.hostname)||
    query.get('X-Amz-Algorithm')!=='AWS4-HMAC-SHA256'||!match||!/^\d{1,6}$/.test(ttl)||
    +ttl<1||+ttl>604800||!/^[a-f0-9]{64}$/.test(query.get('X-Amz-Signature')??''))return null;
  const at=Date.parse(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`);
  return Number.isFinite(at)?new Date(at+1000*+ttl).toISOString():null;
}

function publicCertificateHash(value:unknown){
  const h=value as {hashAlgorithm?:string;issuerNameHash?:string;issuerKeyHash?:string;serialNumber?:string};
  if(!h||!h.hashAlgorithm||!h.issuerNameHash||!h.issuerKeyHash||!h.serialNumber)return null;
  const hex=(s:string)=>/^[a-f0-9]{1,128}$/i.test(s);
  return ['SHA256','SHA384','SHA512'].includes(h.hashAlgorithm)&&hex(h.issuerNameHash)&&hex(h.issuerKeyHash)&&hex(h.serialNumber)
    ?{hashAlgorithm:h.hashAlgorithm,issuerNameHash:h.issuerNameHash,issuerKeyHash:h.issuerKeyHash,serialNumber:h.serialNumber}:null;
}

/** Retrieve-all values: AuthorizationKey is never kept, other values only if they cannot hold secrets. */
const legacyReportedValue=(key:string,value:unknown)=>key.toLowerCase()==='authorizationkey'?undefined:
  key==='SupportedFileTransferProtocols'?fileTransferProtocols(value):safeBoolean(value)??safeValue(value);
@Injectable()
export class OcppOperatorService {
  constructor(private readonly prisma:PrismaService,private readonly admission:OcppAdmissionState){}

  private async assertIdle(tx:Tx,deviceId:string,canSchedule=false,
    allowConfirmedBookings=false) {
    const [blocked]=await tx.$queryRaw<Array<{busy:boolean}>>`
      SELECT (${canSchedule
        ?unsafeScheduledControlSessions(Prisma.sql`${deviceId}::uuid`)
        :Prisma.sql`EXISTS (SELECT 1 FROM charging_sessions WHERE charging_device_id=${deviceId}::uuid
          AND status IN (${Prisma.join(activeSessions)}))`})
        OR EXISTS (SELECT 1 FROM reservations WHERE charging_device_id=${deviceId}::uuid
          AND status IN (${Prisma.join(allowConfirmedBookings?['PENDING','ACTIVE']:activeBookings)}))
        OR EXISTS (SELECT 1 FROM charger_events WHERE charging_device_id=${deviceId}::uuid
          AND action='LateStartIncident' AND processing_status='PENDING') AS busy`;
    if(blocked?.busy!==false)throw new ApiException('OCPP_CHARGER_BUSY',
      'Resolve charging and hardware-backed reservations before this operation',409);
  }

  private async rotationHash(actor:string,deviceId:string,secret:Buffer){
    const device=await this.prisma.withVerifiedPlatformTransaction(actor,tx=>
      tx.chargingDevice.findUnique({where:{id:deviceId},select:{protocol_version:true}}));
    return hashChargerPassword(device?.protocol_version==='1.6J'?secret:secret.toString('hex'));
  }

  async enqueue(actor:string,deviceId:string,kind:OperatorKind,key:string|undefined,input:unknown) {
    if(process.env.OCPP_COMMAND_WORKER_ENABLED!=='true')throw new ApiException(
      'OCPP_OPERATOR_DISABLED','The OCPP command worker must be enabled',503);
    if(!key||!/^[A-Za-z0-9_-]{8,80}$/.test(key))
      throw new ApiException('INVALID_IDEMPOTENCY_KEY','Provide an Idempotency-Key of 8–80 characters',400);
    const idempotencyKey='OPERATOR:'+key;
    const fingerprint=canonicalOcppFingerprint({kind,input});
    const secret=kind==='ROTATE'?randomBytes(20):undefined;
    // scrypt is slow on purpose, so a rotation key is hashed before the device lock is taken.
    const secretHash=secret?await this.rotationHash(actor,deviceId,secret):undefined;
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      await lockDeviceLifecycle(tx,deviceId);
      const previous=await tx.chargerCommand.findUnique({where:{
        charging_device_id_idempotency_key:{charging_device_id:deviceId,idempotency_key:idempotencyKey}}});
      if(previous){
        const prepared=previous.command_payload as Prepared;
        if(previous.requested_by_user_id!==actor||prepared.fingerprint!==fingerprint)
          throw new ApiException('IDEMPOTENCY_CONFLICT','The operation key is already in use',409);
        return {operationId:previous.id,status:previous.status};
      }
      const d=await tx.chargingDevice.findUnique({where:{id:deviceId},select:{
        organization_id:true,commissioned_at:true,security_profile:true,protocol_version:true,charge_point_identity:true,
        station:{select:{status:true,organization:{select:{status:true}}}},
      }});
      if(!d?.commissioned_at||d.security_profile!==2||d.station.status!=='ACTIVE'||
          d.station.organization.status!=='ACTIVE'||!['1.6J','2.0.1'].includes(d.protocol_version))
        throw new ApiException('OCPP_CHARGER_NOT_READY','Commissioned profile-2 charger required',409);
      const version=d.protocol_version as OcppVersion;
      const reset=kind==='RESET'?parseOperatorInput(kind,input):undefined;
      const activeImmediateReset=reset?.confirmActiveReset===true;
      if(activeImmediateReset&&(version!=='2.0.1'||!await this.immediateResetSupported(tx,deviceId)))
        throw new ApiException('OCPP_RESET_CAPABILITY_REQUIRED','Active Immediate Reset requires a verified charger capability',409);
      const canSchedule=reset&&version==='2.0.1'&&(reset.mode==='OnIdle'||activeImmediateReset)
        ||kind==='AVAILABILITY'&&parseOperatorInput(kind,input).state==='Inoperative';
      const trigger=kind==='TRIGGER'?parseOperatorInput(kind,input):undefined;
      const observeTransaction=version==='2.0.1'&&trigger?.message==='TransactionEvent';
      const requestId=randomInt(1,2_147_483_648);
      const prepared=operatorRequest(kind,version,deviceId,input,requestId,d.charge_point_identity??undefined);
      if(kind==='SEND_LOCAL_LIST')await this.assertAuthorizedLocalTokens(tx,d.organization_id,input);
      let diagnosticProbe:Prepared['diagnosticProbe'];
      if(trigger?.diagnosticOperationId&&trigger.destinationId){
        const previous=await this.openDiagnostic(tx,deviceId,trigger.diagnosticOperationId);
        const artifact=approvedOperatorArtifact(deviceId,trigger.destinationId);
        if(!previous||!artifact.location)throw this.diagnosticObservationUnavailable();
        const data=previous.command_payload as Prepared;
        const digest=this.destinationDigest(artifact.location);
        const legacy=artifact.legacyDiagnostic;
        const matchesOriginal=data.diagnosticDestination?data.diagnosticDestination.digest===digest:
          legacy?.operationId===previous.id&&legacy.sha256===digest;
        if(data.fingerprint!==canonicalOcppFingerprint({kind:'DIAGNOSTICS',input:{destinationId:trigger.destinationId}})||
          !matchesOriginal)
          throw this.diagnosticObservationUnavailable();
        const expiresAt=data.diagnosticDestination
          ?data.diagnosticDestination.expiresAt:signedNeonExpiry(artifact.location);
        if(!expiresAt)throw this.diagnosticObservationUnavailable();
        diagnosticProbe={operationId:previous.id,expiresAt};
      }
      const recoveryPort=version==='1.6J'?stopObservationPort('OPERATOR_'+kind,prepared.action,prepared.wire):undefined;
      const [recovery]=recoveryPort!==undefined?await tx.$queryRaw<Array<{id:string;started_at:Date}>>`
        SELECT s.id,s.started_at FROM charging_sessions s WHERE s.charging_device_id=${deviceId}::uuid
          AND ${canObserveStop16(Prisma.sql`s.charging_device_id`,Prisma.sql`s.id::text`,Prisma.sql`${recoveryPort}`)}`:[];
      if(kind!=='PROFILE_TX'&&!recovery)await this.assertIdle(tx,deviceId,canSchedule||observeTransaction);
      const statusProbe=kind==='TRIGGER'&&
        (trigger?.message==='StatusNotification'||trigger?.message==='MeterValues');
      const [earlier]=await tx.$queryRaw<Array<{busy:boolean}>>`
        SELECT EXISTS (SELECT 1 FROM charger_commands c
          WHERE c.charging_device_id=${deviceId}::uuid AND left(c.command_type,9)='OPERATOR_'
            AND c.id IS DISTINCT FROM ${diagnosticProbe?.operationId??null}::uuid
            AND NOT (${statusProbe} AND c.command_type='OPERATOR_DIAGNOSTICS'
              AND c.status='ACKNOWLEDGED' AND c.sent_at IS NOT NULL AND c.completed_at IS NULL)
            AND (c.status IN ('PENDING','SENDING') OR (${operatorRecoveryHold})
              OR (c.command_type IN ('OPERATOR_LOG','OPERATOR_DIAGNOSTICS')
                AND c.status IN ('ACKNOWLEDGED','UNKNOWN') AND c.sent_at IS NOT NULL AND c.completed_at IS NULL
                AND c.requested_at>statement_timestamp()-interval '24 hours'))) AS busy`;
      if(earlier?.busy)throw new ApiException('OCPP_OPERATOR_PENDING','An earlier operator command needs resolution',409);
      if(longRunning.has('OPERATOR_'+kind)&&await tx.chargerCommand.findFirst({where:{
        charging_device_id:deviceId,command_type:'OPERATOR_'+kind,
        command_payload:{path:['requestId'],equals:requestId}},select:{id:true}}))
        throw new ApiException('OCPP_OPERATION_ID_CONFLICT','Retry the operator request',503);
      const operationId=randomUUID(), now=new Date();
      if(recovery&&kind==='DIAGNOSTICS'){
        prepared.wire.startTime=recovery.started_at.toISOString();
        prepared.wire.stopTime=now.toISOString();
      }
      const transactionSession=kind==='PROFILE_TX'?parseOperatorInput(kind,input).sessionId:undefined;
      if(transactionSession){
        const profile=prepared.wire.csChargingProfiles as Record<string,unknown>;
        profile.transactionId=await this.profileTransaction(tx,deviceId,transactionSession,
          Number(prepared.wire.connectorId));
      }
      const envelope:Omit<Prepared,'encryptedWire'>={action:prepared.action,requestId,fingerprint,
        ...(canSchedule?{canSchedule}:{}),
        ...(reset?{resetMode:reset.mode}:{}),
        ...(kind==='AVAILABILITY'||kind==='RESET'?{
          controlPort:kind==='AVAILABILITY'?parseOperatorInput('AVAILABILITY',input).port:0}:{}),
      };
      if(activeImmediateReset)envelope.activeImmediateReset=true;
      if(observeTransaction)envelope.observeTransaction=true;
      if(diagnosticProbe)envelope.diagnosticProbe=diagnosticProbe;
      if(kind==='DIAGNOSTICS'){
        const artifact=approvedOperatorArtifact(deviceId,parseOperatorInput(kind,input).destinationId);
        const location=artifact.location!;
        const expiresAt=signedNeonExpiry(location)??artifact.expiresAt??null;
        if(expiresAt&&Date.parse(expiresAt)<=+now)
          throw new ApiException('INVALID_OCPP_OPERATOR_REQUEST','The approved diagnostic directory has expired',400);
        envelope.diagnosticDestination={digest:this.destinationDigest(location),expiresAt};
      }
      if(recovery){
        envelope.stopRecoverySessionId=recovery.id;
        envelope.stopRecoveryPort=recoveryPort;
      }
      if(kind==='AVAILABILITY'){
        const port=parseOperatorInput(kind,input);
        if(port.connectorId!==undefined)envelope.controlConnector=port.connectorId;
      }
      if(kind==='FIRMWARE'){
        const schedule=parseOperatorInput(kind,input);
        envelope.firmwareScheduledAt=schedule.installAt??schedule.retrieveAt;
      }
      if(kind==='CERT_SIGNED'){
        const b=parseOperatorInput(kind,input);
        const req=await tx.chargerEvent.findFirst({where:{id:b.requestId,charging_device_id:deviceId,
          action:'OperatorCertificateRequest',received_at:{gt:new Date(Date.now()-86_400_000)}},select:{payload:true}});
        const data=req?.payload as {publicKeyDigest?:string;certificateType?:string}|undefined;
        const artifact=approvedOperatorArtifact(deviceId,b.artifactId);
        if(!data?.publicKeyDigest||!artifact.certificateChain||!d.charge_point_identity||
            !stationCertificateMatches(artifact.certificateChain,data.publicKeyDigest,d.charge_point_identity))
          throw new ApiException('OCPP_CERTIFICATE_REQUEST_MISMATCH',
            'An approved certificate chain matching the pending device request is required',409);
        prepared.wire={certificateChain:artifact.certificateChain,
          ...(version==='2.0.1'?{certificateType:data.certificateType??'ChargingStationCertificate'}:{})};
      }
      await this.validatePort(tx,deviceId,version,kind,prepared.wire);
      if(secret){
        const owner=this.admission.connection(deviceId);
        await this.admission.assertActiveForNewWork(tx,deviceId);
        if(!owner)throw new ApiException('OCPP_CHARGER_NOT_READY','Active charger connection required',409);
        const credentialCount=await tx.chargerCredential.count({where:{charging_device_id:deviceId,
          credential_type:'BASIC_AUTH',revoked_at:null,OR:[{valid_until:null},{valid_until:{gt:now}}]}});
        if(credentialCount>=MAX_ACTIVE_CHARGER_CREDENTIALS)
          throw new ApiException('CHARGER_CREDENTIAL_LIMIT','Revoke an unused credential before rotating',409);
        const hex=secret.toString('hex');
        const staged=await tx.chargerCredential.create({data:{charging_device_id:deviceId,
          credential_type:'BASIC_AUTH',secret_reference:secretHash!,valid_from:new Date('9999-01-01T00:00:00Z')}});
        envelope.credentialId=staged.id;
        envelope.oldCredentialId=owner.credentialId;
        prepared.wire=version==='1.6J'?{key:'AuthorizationKey',value:hex}:{setVariableData:[{
          attributeType:'Actual',attributeValue:hex,component:{name:'SecurityCtrlr'},
          variable:{name:'BasicAuthPassword'},
        }]};
      }
      try{schema.validate(version,prepared.action,'Request',JSON.parse(JSON.stringify(prepared.wire)));}
      catch(error){if(error instanceof OcppPayloadError)
        throw new ApiException('INVALID_OCPP_OPERATOR_REQUEST','Unsupported parameters for the charger protocol',400);
        throw error;}
      const encryptedWire=encryptCommandValue(JSON.stringify(prepared.wire),operationId+':'+deviceId);
      const expiresAt=new Date(now.getTime()+operationExpiryMs);
      await tx.chargerCommand.create({data:{id:operationId,organization_id:d.organization_id,
        charging_device_id:deviceId,charging_session_id:transactionSession,
        command_type:'OPERATOR_'+kind,protocol_version:version,
        command_payload:{...envelope,encryptedWire},status:'PENDING',idempotency_key:idempotencyKey,
        requested_by_user_id:actor,requested_at:now,expires_at:expiresAt}});
      await tx.outboxEvent.create({data:{aggregate_type:'CHARGER_COMMAND',aggregate_id:operationId,
        event_type:'CHARGER_COMMAND_QUEUED',payload:{commandId:operationId},occurred_at:now}});
      await tx.auditLog.create({data:{actor_user_id:actor,organization_id:d.organization_id,
        resource_type:'CHARGING_DEVICE',resource_id:deviceId,action:'ADMIN_OCPP_'+kind,
        after_data:{operationId,...(recovery?{stopRecoverySessionId:recovery.id}:{})},occurred_at:now}});
      return {operationId,status:'PENDING'};
    });
  }

  /** Only tokens an operator names, that this organization issued and that are still
   * active, may be copied to a charger for offline use. Removals need no proof. */
  private async assertAuthorizedLocalTokens(tx:Tx,organizationId:string,input:unknown){
    const body=parseOperatorInput('SEND_LOCAL_LIST',input),now=new Date();
    for(const entry of body.entries){
      if('remove' in entry)continue;
      const token=await tx.chargingToken.findUnique({where:{
        token_uid_hash:createHash('sha256').update(entry.idTag).digest('hex')},
        select:{status:true,token_type:true,issuer_organization_id:true,valid_from:true,valid_until:true}});
      const expiry=Date.parse(entry.expiryDate);
      if(!token||token.status!=='ACTIVE'||token.token_type!=='RFID'||token.issuer_organization_id!==organizationId||
          (token.valid_from&&token.valid_from>now)||!(expiry>now.getTime())||
          expiry>now.getTime()+365*86_400_000||(token.valid_until&&(token.valid_until<=now||expiry>+token.valid_until)))
        throw new ApiException('OCPP_LOCAL_LIST_TOKEN_NOT_AUTHORIZED',
          'Every distributed token must be an active, organization-issued RFID token with a bounded expiry',409);
    }
  }

  async stageStartProfile(actor:string,deviceId:string,key:string|undefined,input:unknown){
    if(!key||!/^[A-Za-z0-9_-]{8,80}$/.test(key))
      throw new ApiException('INVALID_IDEMPOTENCY_KEY','Provide an Idempotency-Key of 8–80 characters',400);
    const config=nextStartProfile(input);
    const fingerprint=canonicalOcppFingerprint(config);
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      await lockDeviceLifecycle(tx,deviceId);
      const prior=await tx.auditLog.findFirst({where:{actor_user_id:actor,resource_id:deviceId,
        action:'ADMIN_OCPP_PROFILE_FOR_START',after_data:{path:['key'],equals:key}},select:{after_data:true}});
      const result={deviceId,connectorId:config.connectorId,profileId:config.profile.chargingProfileId};
      if(prior){
        if((prior.after_data as {fingerprint?:string}).fingerprint!==fingerprint)
          throw new ApiException('IDEMPOTENCY_CONFLICT','The profile key is already in use',409);
        return result;
      }
      const device=await tx.chargingDevice.findUnique({where:{id:deviceId},select:{organization_id:true,
        protocol_version:true,commissioned_at:true,security_profile:true}});
      if(device?.protocol_version!=='1.6J'||!device.commissioned_at||device.security_profile!==2)
        throw new ApiException('OCPP_CHARGER_NOT_READY','Commissioned OCPP 1.6J charger required',409);
      await this.assertIdle(tx,deviceId,false,true);
      await this.validatePort(tx,deviceId,'1.6J','PROFILE_SET',config);
      const connector=String(config.connectorId);
      await tx.$executeRaw`UPDATE charging_devices SET vendor_configuration=jsonb_set(vendor_configuration,
        '{ocppNextStartProfiles}',COALESCE(vendor_configuration->'ocppNextStartProfiles','{}'::jsonb)
          || jsonb_build_object(${connector}::text,${JSON.stringify(config.profile)}::jsonb),true)
        WHERE id=${deviceId}::uuid`;
      await tx.auditLog.create({data:{actor_user_id:actor,organization_id:device.organization_id,
        resource_type:'CHARGING_DEVICE',resource_id:deviceId,action:'ADMIN_OCPP_PROFILE_FOR_START',
        after_data:{key,fingerprint,connectorId:config.connectorId,profileId:config.profile.chargingProfileId},occurred_at:new Date()}});
      return result;
    });
  }

  private async profileTransaction(tx:Tx,deviceId:string,sessionId:string,connectorNumber:number){
    const row=await tx.chargingSession.findFirst({where:{id:sessionId,charging_device_id:deviceId,
      status:'CHARGING',started_at:{not:null},stopped_at:null,connector:{connector_number:connectorNumber},
      charger_commands:{none:{command_type:'REMOTE_STOP',status:{in:['PENDING','SENDING','UNKNOWN']}}}},
      select:{protocol_transaction_id:true}});
    if(!row?.protocol_transaction_id||!validOcpp16TransactionId(row.protocol_transaction_id))
      throw new ApiException('OCPP_TRANSACTION_NOT_PROFILEABLE','An active matching physical transaction is required',409);
    return Number(row.protocol_transaction_id);
  }

  async certificateRequest(actor:string,deviceId:string){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const event=await tx.chargerEvent.findFirst({where:{charging_device_id:deviceId,
        action:'OperatorCertificateRequest'},orderBy:{received_at:'desc'},select:{id:true,received_at:true,payload:true}});
      if(!event)throw new ApiException('OCPP_CERTIFICATE_REQUEST_NOT_FOUND','Certificate request not found',404);
      return {requestId:event.id,receivedAt:event.received_at,...event.payload as Prisma.InputJsonObject};
    });
  }

  async recordCertificateRequest(identity:ChargerIdentity,name:string,
    messageId:string,csr:string,certificateType:string){
    if(certificateType!=='ChargingStationCertificate')return false;
    const proof=await this.prisma.withPlatformTransaction(async tx=>{
      const allowed=await tx.chargerCapability.findFirst({where:{charging_device_id:identity.id,
        capability_key:'certificateSigning',is_supported:true,verified_at:{not:null}},select:{id:true}});
      if(!allowed)return false;
      const prior=await tx.chargerEvent.findFirst({where:{charging_device_id:identity.id,
        action:'OperatorCertificateRequest',received_at:{gt:new Date(Date.now()-60_000)}},select:{payload:true}});
      return prior?(prior.payload as {digest?:string}).digest===
        createHash('sha256').update(csr).digest('hex')?'replay':false:true;
    });
    if(proof==='replay')return true;
    if(!proof)return false;
    const publicKeyDigest=await verifyStationCsr(csr,name);
    if(!publicKeyDigest)return false;
    await this.prisma.withPlatformTransaction(async tx=>{
      await lockDeviceLifecycle(tx,identity.id);
      await fenceOcppEvidence(tx,identity.id,identity.connectionEpoch);
      const digest=createHash('sha256').update(csr).digest('hex');
      const existing=await tx.chargerEvent.findFirst({where:{charging_device_id:identity.id,
        action:'OperatorCertificateRequest',payload:{path:['digest'],equals:digest},
        received_at:{gt:new Date(Date.now()-86_400_000)}},select:{id:true}});
      if(existing)return;
      await tx.chargerEvent.create({data:{organization_id:identity.organizationId,
        charging_device_id:identity.id,protocol_version:identity.version,action:'OperatorCertificateRequest',
        direction:'IN',message_id:messageId,payload:{certificateType,csr,publicKeyDigest,digest},
        received_at:new Date(),processed_at:new Date(),processing_status:'PROCESSED'}});
    });
    return true;
  }

  private async validatePort(tx:Tx,deviceId:string,version:OcppVersion,kind:OperatorKind,
    wire:Record<string,unknown>) {
    const evse=wire.evse as {id?:number;connectorId?:number}|undefined;
    const connector=wire.connectorId??evse?.connectorId, evseId=wire.evseId??evse?.id;
    if(typeof connector==='number' && connector>0 &&
      (version==='1.6J'||kind==='UNLOCK'||kind==='AVAILABILITY'||kind==='TRIGGER')){
      if(!await tx.connector.findFirst({where:{charging_device_id:deviceId,connector_number:connector,
        ...(version==='2.0.1'?{evse:{evse_numeric_id:Number(evseId)}}:{})},select:{id:true}}))
        throw new ApiException('OCPP_PORT_NOT_FOUND','Configured connector required',404);
    } else if(typeof evseId==='number' && evseId>0 &&
      !await tx.evse.findFirst({where:{charging_device_id:deviceId,evse_numeric_id:evseId},select:{id:true}}))
      throw new ApiException('OCPP_PORT_NOT_FOUND','Configured EVSE required',404);
  }

  async status(actor:string,deviceId:string,operationId:string){
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      const row=await tx.chargerCommand.findFirst({where:{id:operationId,charging_device_id:deviceId,
        command_type:{startsWith:'OPERATOR_'}},select:{id:true,command_type:true,status:true,error_code:true,
        requested_at:true,sent_at:true,completed_at:true,organization_id:true}});
      if(!row)throw new ApiException('OCPP_OPERATION_NOT_FOUND','Charger operation not found',404);
      const events=await tx.chargerEvent.findMany({where:{charging_device_id:deviceId,
        action:{in:['OperatorCommandResult','OperatorCommandProgress','OperatorCommandReconciled']},
        payload:{path:['operationId'],equals:operationId}},orderBy:{received_at:'desc'},take:25,
        select:{received_at:true,payload:true}});
      const customerReport=row.command_type==='OPERATOR_CUSTOMER_INFO'?await tx.chargerEvent.findMany({where:{
        organization_id:row.organization_id,charging_device_id:deviceId,action:'NotifyCustomerInformation',
        payload:{path:['operationId'],equals:operationId}},orderBy:[{received_at:'asc'},{id:'asc'}],take:CUSTOMER_INFO_MAX_REPORT_EVENTS,
        select:{received_at:true,payload:true}}):[];
      const parts=customerReport.map(x=>x.payload as {requestId:number;seqNo?:number;tbc:boolean;
        empty:boolean;conflict?:boolean;outOfRange?:boolean});
      return {operationId:row.id,operation:row.command_type,status:row.status,errorCode:row.error_code,
        requestedAt:row.requested_at,sentAt:row.sent_at,completedAt:row.completed_at,
        events:[...events.map(x=>({receivedAt:x.received_at,data:x.payload})),
          ...customerReport.map((x,i)=>({receivedAt:x.received_at,data:{requestId:parts[i]!.requestId,
            ...(parts[i]!.seqNo===undefined?{}:{seqNo:parts[i]!.seqNo}),tbc:parts[i]!.tbc,empty:parts[i]!.empty,
            ...(parts[i]!.conflict?{conflict:true}:{}),...(parts[i]!.outOfRange?{outOfRange:true}:{})}}))],
        // Command acknowledgement and report completion are separate facts.
        ...(row.command_type==='OPERATOR_CUSTOMER_INFO'?{report:summarizeCustomerReport({
          accepted:row.status==='ACKNOWLEDGED',since:row.completed_at??row.sent_at,parts,now:new Date()})}:{})};
    });
  }

  async reconcile(actor:string,deviceId:string,operationId:string,kind:'FIRMWARE'|'ROTATE',input:unknown){
    const parsed=(kind==='FIRMWARE'?reconcileFirmwareInput:reconcileCredentialInput).safeParse(input);
    if(!parsed.success)throw new ApiException('INVALID_OCPP_OPERATOR_REQUEST','Verified observation and reference required',400);
    const observedAt=new Date(parsed.data.observedAt);
    const version='firmwareVersion' in parsed.data?String(parsed.data.firmwareVersion):null;
    const evidence={observedAt:parsed.data.observedAt,
      referenceFingerprint:createHash('sha256').update(parsed.data.evidenceReference).digest('hex'),
      ...(version!==null?{firmwareVersion:version}:{})};
    const evidenceFingerprint=canonicalOcppFingerprint(evidence);
    return this.prisma.withVerifiedPlatformTransaction(actor,async tx=>{
      await lockDeviceLifecycle(tx,deviceId);
      await tx.$queryRaw`SELECT id FROM charger_commands WHERE id=${operationId}::uuid
        AND charging_device_id=${deviceId}::uuid FOR UPDATE`;
      const row=await tx.chargerCommand.findFirst({where:{id:operationId,charging_device_id:deviceId,
        command_type:'OPERATOR_'+kind}});
      if(!row)throw new ApiException('OCPP_OPERATION_NOT_FOUND','Charger operation not found',404);
      const data=row.command_payload as Prepared;
      if(data.operatorReconciled){
        const prior=await tx.chargerEvent.findFirst({where:{charging_device_id:deviceId,
          action:'OperatorCommandReconciled',payload:{path:['operationId'],equals:operationId}},select:{payload:true}});
        if((prior?.payload as {evidenceFingerprint?:string}|undefined)?.evidenceFingerprint!==evidenceFingerprint)
          throw new ApiException('OCPP_OPERATION_ALREADY_RECONCILED','The operation already has a recovery record',409);
        return {operationId,reconciled:true};
      }
      const eligible=row.sent_at&&(kind==='ROTATE'?row.status==='UNKNOWN'&&row.completed_at===null:
        ['ACKNOWLEDGED','UNKNOWN'].includes(row.status)&&
        (row.completed_at===null||row.error_code==='OPERATOR_DEVICE_REPORTED_FAILURE'));
      if(!eligible)throw new ApiException('OCPP_OPERATION_NOT_UNRESOLVED','Only unresolved sent operations can be reconciled',409);
      if(kind==='FIRMWARE'&&!row.completed_at&&data.firmwareScheduledAt&&observedAt.getTime()<Date.parse(data.firmwareScheduledAt))
        throw this.recoveryEvidenceRequired();
      const newer=await tx.chargerCommand.findFirst({where:{charging_device_id:deviceId,command_type:row.command_type,sent_at:{not:null},
        OR:[{requested_at:{gt:row.requested_at}},{requested_at:row.requested_at,id:{gt:row.id}}]},select:{id:true}});
      if(newer)throw new ApiException('OCPP_OPERATION_SUPERSEDED','Reconcile the current operation',409);
      await this.assertIdle(tx,deviceId);
      const connection=this.admission.connection(deviceId);
      if(!connection)throw this.recoveryEvidenceRequired();
      try { await fenceOcppEvidence(tx,deviceId,connection.epoch); }
      catch(error){
        if(error instanceof StaleOcppConnectionError)throw this.recoveryEvidenceRequired();
        throw error;
      }
      const [proof]=await tx.$queryRaw<Array<{ready:boolean}>>`
        SELECT EXISTS (SELECT 1 FROM charging_devices d JOIN charger_credentials k
          ON k.charging_device_id=d.id AND k.id=${connection.credentialId}::uuid
          JOIN charger_commands job ON job.charging_device_id=d.id AND job.id=${row.id}::uuid
          WHERE d.id=${deviceId}::uuid AND d.commissioned_at IS NOT NULL AND d.security_profile=2
            AND k.credential_type='BASIC_AUTH' AND k.revoked_at IS NULL
            AND (k.valid_from IS NULL OR k.valid_from<=clock_timestamp())
            AND (k.valid_until IS NULL OR k.valid_until>clock_timestamp())
            AND d.connection_status='CONNECTED' AND d.last_connected_at>job.sent_at
            AND ${observedAt}::timestamptz BETWEEN job.sent_at AND clock_timestamp()
            AND EXISTS (SELECT 1 FROM connectors c WHERE c.charging_device_id=d.id)
            AND NOT EXISTS (SELECT 1 FROM connectors c JOIN evses e ON e.id=c.evse_id
              WHERE c.charging_device_id=d.id AND (c.current_status<>'AVAILABLE' OR e.status<>'AVAILABLE'
                OR (${currentAvailableConnectorReceipt}>=${observedAt}::timestamptz) IS NOT TRUE))
            AND (${kind}<>'FIRMWARE' OR (SELECT
                  COALESCE(b.payload #>> '{chargingStation,firmwareVersion}',b.payload->>'firmwareVersion')=${version}
                FROM charger_events b
              WHERE b.charging_device_id=d.id AND b.action='BootNotification' AND b.direction='IN'
                AND b.processing_status='PROCESSED' AND b.received_at>=d.last_connected_at
                AND b.payload->>'connectionEpoch'=${connection.epoch.toString()}
              ORDER BY b.received_at DESC,b.id DESC LIMIT 1) IS TRUE)
            AND (d.protocol_version<>'1.6J' OR ${controllerHardwareReady})
        ) AS ready`;
      if(!proof?.ready||this.admission.connection(deviceId)!==connection)throw this.recoveryEvidenceRequired();
      if(kind==='ROTATE'){
        // A reconnect using the staged credential is handled independently.
        // Keeping the old key requires a verified rollback on the device.
        if(connection.credentialId!==data.oldCredentialId||!data.credentialId)
          throw this.recoveryEvidenceRequired();
        await tx.chargerCredential.updateMany({where:{id:data.credentialId,charging_device_id:deviceId,
          revoked_at:null},data:{revoked_at:new Date()}});
      }
      await tx.chargerCommand.update({where:{id:row.id},data:{completed_at:row.completed_at??new Date(),
        command_payload:{action:data.action,fingerprint:data.fingerprint,requestId:data.requestId,operatorReconciled:true,
          ...(data.credentialId?{credentialId:data.credentialId,oldCredentialId:data.oldCredentialId!}:{})}}});
      const verification=kind==='FIRMWARE'?{verifiedNoPendingUpdate:true}:{verifiedCredentialRollback:true};
      await this.event(tx,row,'OperatorCommandReconciled',{...evidence,...verification,evidenceFingerprint});
      await this.resolveAlerts(tx,row.id,'OPERATOR_VERIFIED_RECOVERY');
      await tx.auditLog.create({data:{actor_user_id:actor,organization_id:row.organization_id,
        resource_type:'CHARGING_DEVICE',resource_id:deviceId,action:'ADMIN_OCPP_'+kind+'_RECONCILED',
        after_data:{...evidence,...verification,operationId},occurred_at:new Date()}});
      return {operationId,reconciled:true};
    });
  }

  private recoveryEvidenceRequired(){return new ApiException('OCPP_OPERATOR_RECOVERY_UNVERIFIED',
    'A verified reconnect and fresh available status are required for recovery',409);}

  private diagnosticObservationUnavailable(){
    return new ApiException('OCPP_DIAGNOSTIC_RECOVERY_UNVERIFIED',
      'A matching unresolved diagnostic and verified destination expiry are required',409);
  }

  private destinationDigest(location:string){
    return createHash('sha256').update(location).digest('hex');
  }

  private openDiagnostic(tx:Tx,deviceId:string,operationId:string){
    return tx.chargerCommand.findFirst({where:{id:operationId,charging_device_id:deviceId,
      protocol_version:'1.6J',command_type:'OPERATOR_DIAGNOSTICS',status:'ACKNOWLEDGED',
      sent_at:{not:null},completed_at:null,requested_at:{gt:new Date(Date.now()-86_400_000)}}});
  }

  private async reconcileDiagnosticIdle(tx:Tx,probe:OperatorRow){
    const {diagnosticProbe,diagnosticProbeEpoch}=probe.command_payload as Prepared;
    if(!diagnosticProbe||!diagnosticProbeEpoch||!probe.requested_by_user_id||
      !probe.sent_at||!probe.expires_at||probe.status!=='ACKNOWLEDGED')return;
    const connection=this.admission.connection(probe.charging_device_id);
    if(connection?.epoch.toString()!==diagnosticProbeEpoch)return;
    try{await fenceOcppEvidence(tx,probe.charging_device_id,connection.epoch);}
    catch(error){if(error instanceof StaleOcppConnectionError)return;throw error;}
    const [credential]=await tx.$queryRaw<Array<{valid:boolean}>>`
      SELECT EXISTS (SELECT 1 FROM charger_credentials k
        WHERE k.id=${connection.credentialId}::uuid AND k.charging_device_id=${probe.charging_device_id}::uuid
          AND k.credential_type='BASIC_AUTH' AND k.revoked_at IS NULL
          AND (k.valid_from IS NULL OR k.valid_from<=clock_timestamp())
          AND (k.valid_until IS NULL OR k.valid_until>clock_timestamp())) AS valid`;
    if(!credential?.valid)return;
    const target=await this.openDiagnostic(tx,probe.charging_device_id,diagnosticProbe.operationId);
    if(!target||target.organization_id!==probe.organization_id)return;
    const idle=await tx.chargerEvent.findFirst({where:{charging_device_id:probe.charging_device_id,
      organization_id:probe.organization_id,action:'OperatorCommandProgress',
      received_at:{gte:new Date(Math.max(+probe.sent_at,Date.parse(diagnosticProbe.expiresAt))),lte:probe.expires_at},
      AND:[{payload:{path:['operationId'],equals:target.id}},
        {payload:{path:['diagnosticProbeId'],equals:probe.id}},
        {payload:{path:['status'],equals:'Idle'}}]},orderBy:{received_at:'desc'}});
    if(!idle)return;
    const later=await tx.chargerEvent.findFirst({where:{charging_device_id:probe.charging_device_id,
      action:'OperatorCommandProgress',received_at:{gt:idle.received_at},
      payload:{path:['operationId'],equals:target.id}},select:{id:true}});
    if(later)return;
    const at=new Date();
    const proof={status:'Inconclusive',reason:'EXPIRED_DIAGNOSTIC_DESTINATION_AND_AUTHENTICATED_IDLE',
      diagnosticProbeId:probe.id,diagnosticStatusEventId:idle.id,destinationExpiredAt:diagnosticProbe.expiresAt};
    await tx.chargerCommand.update({where:{id:target.id},data:{status:'UNKNOWN',completed_at:at,
      error_code:'OPERATOR_DIAGNOSTICS_INCONCLUSIVE'}});
    await this.event(tx,target,'OperatorCommandReconciled',proof);
    await tx.auditLog.create({data:{actor_user_id:probe.requested_by_user_id,organization_id:target.organization_id,
      resource_type:'CHARGING_DEVICE',resource_id:target.charging_device_id,
      action:'ADMIN_OCPP_DIAGNOSTICS_RECONCILED',after_data:{operationId:target.id,...proof},occurred_at:at}});
  }

  private async resolveAlerts(tx:Tx,operationId:string,reason:string){
    const alerts=await tx.$queryRaw<Array<{id:string}>>`
      SELECT a.id FROM outbox_events a WHERE a.aggregate_type='CHARGER_COMMAND'
        AND a.aggregate_id=${operationId}::uuid AND a.event_type='OCPP_COMMAND_RECONCILIATION_REQUIRED'
        AND NOT EXISTS (SELECT 1 FROM outbox_events r
          WHERE r.aggregate_type=a.aggregate_type AND r.aggregate_id=a.aggregate_id
            AND r.event_type='CHARGING_RECONCILIATION_RESOLVED' AND r.payload->>'alertId'=a.id::text)`;
    for(const alert of alerts)await tx.outboxEvent.create({data:{aggregate_type:'CHARGER_COMMAND',
      aggregate_id:operationId,event_type:'CHARGING_RECONCILIATION_RESOLVED',
      payload:{alertId:alert.id,reason},occurred_at:new Date()}});
  }

  async dispatch(row:OperatorRow,gateway:OcppGatewayService,onResponse?:()=>void):Promise<boolean>{
    const data=row.command_payload as Prepared,deviceId=row.charging_device_id;
    let result:Result;
    let errorCode:string|undefined;
    let conclusiveCallError=false;
    let timeoutWrite=false;
    try {
      const wire=JSON.parse(decryptToken(data.encryptedWire,row.id+':'+deviceId)) as Record<string,unknown>;
      timeoutWrite=row.command_type==='OPERATOR_CONFIG_WRITE'&&
        writesConnectionTimeout(row.protocol_version,wire);
      const reply=await gateway.sendCommand(deviceId,row.protocol_version as OcppVersion,data.action,wire,
        row.command_type==='OPERATOR_PROFILE_TX'||data.canSchedule?1_000:8_000,{
        commandId:row.id,dispatchDeadlineMs:row.expires_at?.getTime(),
        operatorFence:(credential,epoch)=>this.markSent(row,credential,epoch,wire),
      });
      onResponse?.();
      result=this.sanitizedResult(row,wire,reply);
    } catch(error){
      onResponse?.();
      conclusiveCallError=error instanceof OcppRemoteCommandError &&
        ['NotImplemented','NotSupported'].includes(error.ocppCode);
      errorCode=error instanceof OcppCommandNotSentError?'OPERATOR_NOT_SENT':
        conclusiveCallError?'OPERATOR_UNSUPPORTED':'OPERATOR_OUTCOME_UNKNOWN';
      result={status:errorCode};
    }
    await this.prisma.withPlatformTransaction(async tx=>{
      await lockDeviceLifecycle(tx,deviceId);
      const current=await tx.chargerCommand.findUnique({where:{id:row.id},select:{status:true,sent_at:true,
        completed_at:true,error_code:true,acknowledged_at:true,command_payload:true}});
      const terminalReport=longRunning.has(row.command_type)&&current?.status==='ACKNOWLEDGED'&&
        current.completed_at!==null&&current.acknowledged_at===null;
      if(!current||(current.status!=='SENDING'&&!terminalReport))return;
      const accepted=acceptedStates.has(result.status)||
        (row.command_type==='OPERATOR_CERT_LIST'&&result.status==='NotFound');
      const rebootRequired=row.command_type==='OPERATOR_ROTATE'&&result.status==='RebootRequired';
      const unsent=!current.sent_at||errorCode==='OPERATOR_NOT_SENT';
      const status=terminalReport?'ACKNOWLEDGED':rebootRequired?'UNKNOWN':
        errorCode?(unsent||conclusiveCallError?'REJECTED':'UNKNOWN'):
        accepted?'ACKNOWLEDGED':'REJECTED';
      const now=new Date();
      const currentData=current.command_payload as Prepared;
      const scheduled=currentData.scheduledControl===true;
      if(data.credentialId){
        if(accepted&&!rebootRequired){
          await tx.chargerCredential.updateMany({where:{id:data.oldCredentialId!,
            charging_device_id:deviceId,revoked_at:null},data:{revoked_at:now}});
        }else if(!rebootRequired&&(unsent||conclusiveCallError||!errorCode)){
          await tx.chargerCredential.updateMany({where:{id:data.credentialId,
            charging_device_id:deviceId,revoked_at:null},data:{revoked_at:now}});
        }
      }
      await tx.chargerCommand.update({where:{id:row.id},data:{status,
        error_code:terminalReport?current.error_code:rebootRequired?'CREDENTIAL_REBOOT_REQUIRED':errorCode?
          (unsent?'OPERATOR_NOT_SENT':conclusiveCallError?'OPERATOR_UNSUPPORTED':
            'OPERATOR_OUTCOME_UNKNOWN'):accepted?null:'OPERATOR_REJECTED',
        acknowledged_at:!errorCode||conclusiveCallError?now:undefined,
        command_payload:{action:data.action,fingerprint:data.fingerprint,requestId:data.requestId,
          ...(currentData.operatorReconciled?{operatorReconciled:true}:{}),
          ...(data.resetMode?{resetMode:data.resetMode}:{}),
          ...(data.diagnosticDestination?{diagnosticDestination:data.diagnosticDestination}:{}),
          ...(data.diagnosticProbe&&currentData.diagnosticProbeEpoch
            ?{diagnosticProbe:data.diagnosticProbe,diagnosticProbeEpoch:currentData.diagnosticProbeEpoch}:{}),
          ...(data.firmwareScheduledAt?{firmwareScheduledAt:data.firmwareScheduledAt}:{}),
          ...(scheduled?{scheduledControl:true,controlPort:currentData.controlPort!,
            ...(currentData.activeImmediateReset?{activeImmediateReset:true}:{}),
            ...(currentData.controlConnector!==undefined?{controlConnector:currentData.controlConnector}:{})}:{}),
          ...(data.credentialId?{credentialId:data.credentialId,oldCredentialId:data.oldCredentialId!}:{})},
        completed_at:current.completed_at??((!errorCode||conclusiveCallError)&&!rebootRequired&&
          (!accepted||(!longRunning.has(row.command_type)&&!scheduled))?now:undefined)}});
      await this.event(tx,row,'OperatorCommandResult',{status:result.status,
        ...(result.result!==undefined?{result:result.result}:{})});
      if(status==='ACKNOWLEDGED'&&data.diagnosticProbe){
        const probe=await tx.chargerCommand.findUnique({where:{id:row.id}});
        if(probe)await this.reconcileDiagnosticIdle(tx,probe);
      }
      if(status==='UNKNOWN'&&(scheduled||['OPERATOR_ROTATE','OPERATOR_FIRMWARE'].includes(row.command_type)))
        await tx.outboxEvent.create({data:{aggregate_type:'CHARGER_COMMAND',aggregate_id:row.id,
          event_type:'OCPP_COMMAND_RECONCILIATION_REQUIRED',payload:{commandId:row.id,reason:result.status},
          occurred_at:now}});
      if(scheduled)await completeScheduledControls(tx,deviceId);
    });
    // A RebootRequired or uncertain write may not be active on this socket.
    // Reconnect discovery will establish the new effective value.
    if(timeoutWrite&&result.status==='Accepted')
      void gateway.refreshConnectionTimeout(deviceId,row.protocol_version as OcppVersion);
    return true;
  }

  private async markSent(row:OperatorRow,credentialId:string,epoch:bigint,wire:Record<string,unknown>):Promise<boolean>{
    if(!row.requested_by_user_id)return false;
    return this.prisma.withVerifiedPlatformTransaction(row.requested_by_user_id,async tx=>{
      const d=row.charging_device_id;
      await lockDeviceLifecycle(tx,d);
      await fenceOcppEvidence(tx,d,epoch);
      const data=row.command_payload as Prepared;
      if(row.protocol_version==='1.6J' && data.action==='TriggerMessage' &&
          wire.requestedMessage==='BootNotification')return false;
      if(data.diagnosticDestination?.expiresAt&&Date.parse(data.diagnosticDestination.expiresAt)<=Date.now())return false;
      if(data.diagnosticProbe&&(!await this.openDiagnostic(tx,d,data.diagnosticProbe.operationId)||
        row.protocol_version!=='1.6J'||row.command_type!=='OPERATOR_TRIGGER'||data.action!=='TriggerMessage'||
        wire.requestedMessage!=='DiagnosticsStatusNotification'||wire.connectorId!==undefined))return false;
      if(data.activeImmediateReset&&(wire.type!=='Immediate'||row.protocol_version!=='2.0.1'||
        !await this.immediateResetSupported(tx,d)))
        return false;
      if(row.command_type==='OPERATOR_PROFILE_TX'){
        const target=await this.profileTransaction(tx,d,row.charging_session_id!,Number(wire.connectorId));
        if(target!==(wire.csChargingProfiles as {transactionId?:number}).transactionId)return false;
      }else if(data.stopRecoverySessionId){
        const port=row.protocol_version==='1.6J'?stopObservationPort(row.command_type,data.action,wire):undefined;
        if(port===undefined||port!==data.stopRecoveryPort)return false;
        const [scope]=await tx.$queryRaw<Array<{eligible:boolean}>>`SELECT ${canObserveStop16(
          Prisma.sql`${d}::uuid`,Prisma.sql`${data.stopRecoverySessionId}`,Prisma.sql`${port}`)} eligible`;
        if(!scope?.eligible)return false;
      }else await this.assertIdle(tx,d,data.canSchedule||data.observeTransaction);
      if(row.command_type==='OPERATOR_AVAILABILITY')
        await this.validatePort(tx,d,row.protocol_version as OcppVersion,'AVAILABILITY',wire);
      if(row.command_type==='OPERATOR_TRIGGER')
        await this.validatePort(tx,d,row.protocol_version as OcppVersion,'TRIGGER',wire);
      if(data.oldCredentialId&&data.oldCredentialId!==credentialId)return false;
      if(data.credentialId){
        const reserved=await tx.chargerCredential.count({where:{charging_device_id:d,
          credential_type:'BASIC_AUTH',revoked_at:null,
          OR:[{valid_until:null},{valid_until:{gt:new Date()}}]}});
        if(reserved>MAX_ACTIVE_CHARGER_CREDENTIALS)return false;
      }
      const schedule=row.command_type==='OPERATOR_RESET'||
        row.command_type==='OPERATOR_AVAILABILITY'&&
          (wire.type==='Inoperative'||wire.operationalStatus==='Inoperative');
      const markers={...(schedule?{scheduledControl:true}:{}),
        ...(data.diagnosticProbe?{diagnosticProbeEpoch:epoch.toString()}:{})};
      const changed=await tx.$executeRaw`
        UPDATE charger_commands c SET sent_at=clock_timestamp(),updated_at=clock_timestamp(),
          command_payload=c.command_payload || ${JSON.stringify(markers)}::jsonb
        FROM charging_devices d, stations s, organizations o, charger_credentials k
        WHERE c.id=${row.id}::uuid AND c.status='SENDING' AND c.sent_at IS NULL
          AND c.expires_at>clock_timestamp() AND c.charging_device_id=d.id
          AND c.organization_id=d.organization_id AND c.protocol_version=d.protocol_version
          AND d.commissioned_at IS NOT NULL AND d.security_profile=2 AND d.connection_status='CONNECTED'
          AND d.station_id=s.id AND s.organization_id=d.organization_id AND o.id=d.organization_id
          AND s.status='ACTIVE' AND o.status='ACTIVE'
          AND k.id=${credentialId}::uuid AND k.charging_device_id=d.id AND k.credential_type='BASIC_AUTH'
          AND k.revoked_at IS NULL AND (k.valid_from IS NULL OR k.valid_from<=clock_timestamp())
          AND (k.valid_until IS NULL OR k.valid_until>clock_timestamp())`;
      if(!changed)return false;
      if(row.command_type==='OPERATOR_CONFIG_WRITE'&&
          writesConnectionTimeout(row.protocol_version,wire)){
        // The write may reach the station after this marker commits. Remove
        // old timeout proof before the socket write, including uncertain ACKs.
        await tx.$executeRaw`UPDATE charging_devices SET vendor_configuration=jsonb_set(
          vendor_configuration - 'ocppConnectionTimeout',
          '{ocppConnectionTimeoutInvalidatedAt}',to_jsonb(clock_timestamp()),true)
          WHERE id=${d}::uuid`;
      }
      if(data.credentialId){
        const staged=await tx.chargerCredential.updateMany({where:{id:data.credentialId,
          charging_device_id:d,revoked_at:null,valid_from:{gt:new Date()}},data:{valid_from:new Date()}});
        if(staged.count!==1)throw new Error('Staged credential is no longer valid');
      }
      return true;
    });
  }

  private async immediateResetSupported(tx:Tx,deviceId:string){
    return !!await tx.chargerCapability.findFirst({where:{charging_device_id:deviceId,
      capability_key:'immediateReset',is_supported:true,verified_at:{not:null}},select:{id:true}});
  }

  async confirmRotation(identity:ChargerIdentity,credentialId:string,epoch:bigint){
    return this.prisma.withPlatformTransaction(async tx=>{
      const row=await tx.chargerCommand.findFirst({where:{charging_device_id:identity.id,
        command_type:'OPERATOR_ROTATE',sent_at:{not:null},
        OR:[{status:{in:['SENDING','ACKNOWLEDGED']}},{status:'UNKNOWN',completed_at:null}],
        command_payload:{path:['credentialId'],equals:credentialId},
      },orderBy:{requested_at:'desc'}});
      if(!row)return;
      await lockDeviceLifecycle(tx,identity.id);
      await fenceOcppEvidence(tx,identity.id,epoch);
      const [credential]=await tx.$queryRaw<Array<{valid:boolean}>>`
        SELECT EXISTS (SELECT 1 FROM charger_credentials WHERE id=${credentialId}::uuid
          AND charging_device_id=${identity.id}::uuid AND credential_type='BASIC_AUTH' AND revoked_at IS NULL
          AND (valid_from IS NULL OR valid_from<=clock_timestamp())
          AND (valid_until IS NULL OR valid_until>clock_timestamp())) AS valid`;
      if(!credential?.valid)return;
      const data=row.command_payload as Prepared;
      const proof=await tx.chargerEvent.findFirst({where:{action:'OperatorCommandProgress',
        charging_device_id:identity.id,AND:[{payload:{path:['operationId'],equals:row.id}},
          {payload:{path:['status'],equals:'CredentialReconnectVerified'}}]},select:{id:true}});
      if(proof)return;
      const accepted=await tx.chargerCommand.updateMany({where:{id:row.id,
        OR:[{status:{in:['SENDING','ACKNOWLEDGED']}},{status:'UNKNOWN',completed_at:null}]},
        data:{status:'ACKNOWLEDGED',completed_at:new Date(),error_code:null}});
      if(!accepted.count)return;
      await tx.chargerCredential.updateMany({where:{id:data.oldCredentialId!,charging_device_id:identity.id,
        revoked_at:null},data:{revoked_at:new Date()}});
      await this.event(tx,row,'OperatorCommandProgress',{status:'CredentialReconnectVerified'});
      await this.resolveAlerts(tx,row.id,'CREDENTIAL_RECONNECT_VERIFIED');
    });
  }

  async recordProgress(identity:ChargerIdentity,messageId:string,action:string,
    requestId:unknown,status:unknown){
    const clean=safeStatus(status);
    if(!clean)return;
    const type=action==='DiagnosticsStatusNotification'?'OPERATOR_DIAGNOSTICS':
      action==='LogStatusNotification'?'OPERATOR_LOG':'OPERATOR_FIRMWARE';
    await this.prisma.withPlatformTransaction(async tx=>{
      await lockDeviceLifecycle(tx,identity.id);
      await fenceOcppEvidence(tx,identity.id,identity.connectionEpoch);
      const row=Number.isSafeInteger(requestId)||type==='OPERATOR_DIAGNOSTICS'?await tx.chargerCommand.findFirst({where:{
        charging_device_id:identity.id,organization_id:identity.organizationId,command_type:type,
        protocol_version:identity.version,status:{in:['SENDING','ACKNOWLEDGED','UNKNOWN']},
        sent_at:{not:null},completed_at:null,...(type==='OPERATOR_DIAGNOSTICS'?{requested_at:{gt:new Date(Date.now()-86_400_000)}}:
          {command_payload:{path:['requestId'],equals:requestId as number}}),
      }}):null;
      if(!row)return;
      if(await tx.chargerEvent.findFirst({where:{charging_device_id:identity.id,
        action:'OperatorCommandProgress',message_id:messageId,payload:{path:['operationId'],equals:row.id}},
        select:{id:true}}))return;
      // Compare diagnostic progress to the database-stamped socket send on the same clock.
      const receipt=type==='OPERATOR_DIAGNOSTICS'
        ?(await tx.$queryRaw<Array<{at:Date}>>`SELECT clock_timestamp() AS at`)[0]!.at:undefined;
      const probe=type==='OPERATOR_DIAGNOSTICS'&&clean==='Idle'&&identity.connectionEpoch!==undefined
        ?await tx.chargerCommand.findFirst({where:{charging_device_id:identity.id,
          organization_id:identity.organizationId,protocol_version:'1.6J',command_type:'OPERATOR_TRIGGER',
          status:{in:['SENDING','ACKNOWLEDGED']},sent_at:{gte:row.sent_at!},expires_at:{gte:receipt},
          AND:[{command_payload:{path:['diagnosticProbe','operationId'],equals:row.id}},
            {command_payload:{path:['diagnosticProbeEpoch'],equals:identity.connectionEpoch.toString()}}]},
        orderBy:{sent_at:'desc'}}):null;
      await this.event(tx,row,'OperatorCommandProgress',{status:clean,...(probe?{diagnosticProbeId:probe.id}:{})},messageId,
        receipt);
      if(probe)await this.reconcileDiagnosticIdle(tx,probe);
      if(terminalReports.has(clean)){
        const success=['Installed','DownloadedAndInstalled','Uploaded'].includes(clean);
        await tx.chargerCommand.updateMany({where:{id:row.id,completed_at:null,
          status:{in:['SENDING','ACKNOWLEDGED','UNKNOWN']}},data:{
          status:'ACKNOWLEDGED',completed_at:new Date(),error_code:success?null:'OPERATOR_DEVICE_REPORTED_FAILURE',
        }});
        if(success)await this.resolveAlerts(tx,row.id,'OPERATOR_DEVICE_REPORTED_SUCCESS');
        else if(type==='OPERATOR_FIRMWARE'&&row.status!=='UNKNOWN')
          await tx.outboxEvent.create({data:{aggregate_type:'CHARGER_COMMAND',aggregate_id:row.id,
            event_type:'OCPP_COMMAND_RECONCILIATION_REQUIRED',
            payload:{commandId:row.id,reason:'OPERATOR_DEVICE_REPORTED_FAILURE'},occurred_at:new Date()}});
      }
    });
  }

  private event(tx:Tx,row:OperatorRow,action:string,payload:Prisma.InputJsonObject,
    messageId?:string,receivedAt=new Date()){
    return tx.chargerEvent.create({data:{charging_device_id:row.charging_device_id,
      organization_id:row.organization_id,protocol_version:row.protocol_version,action,
      direction:'IN',message_id:messageId,payload:{operationId:row.id,...payload},
      received_at:receivedAt,processed_at:new Date(),processing_status:'PROCESSED'}});
  }

  private sanitizedResult(row:OperatorRow,wire:Record<string,unknown>,reply:Record<string,unknown>):Result {
    if(row.command_type==='OPERATOR_DIAGNOSTICS'){
      if(typeof reply.fileName!=='string'||!reply.fileName.length)return {status:'Rejected'};
      // A filename acknowledges collection. Only a basename can be mapped
      // to the private receiver, and only device progress resolves the operation.
      const safeName=/^[A-Za-z0-9][A-Za-z0-9._-]{0,190}$/.test(reply.fileName);
      return {status:'Accepted',result:safeName?{fileName:reply.fileName}:{filenameUsable:false}};
    }
    if(row.command_type==='OPERATOR_CONFIG_READ_ALL'){
      // Every reported key name is evidence; values are kept only for known harmless variables,
      // so vendor secrets and AuthorizationKey are never stored.
      const entries=reply.configurationKey as Array<{key:string;value?:string;readonly:boolean}>|undefined;
      return {status:'Accepted',result:(entries??[]).slice(0,500).map(x=>{
        const value=legacyReportedValue(x.key,x.value);
        return {key:x.key,readOnly:x.readonly,...(value===undefined?{}:{value})};
      })};
    }
    if(row.command_type==='OPERATOR_CONFIG_READ'){
      const oldKeys=wire.key as string[]|undefined;
      if(oldKeys){
        const entries=reply.configurationKey as Array<{key:string;value?:string;readonly:boolean}>|undefined;
        return {status:'Accepted',result:(entries??[]).filter(x=>oldKeys.includes(x.key)).map(x=>{
          const value=x.key==='SupportedFileTransferProtocols'?fileTransferProtocols(x.value):
            isLegacyOfflinePolicyVariable(x.key)?safeBoolean(x.value):safeValue(x.value);
          return {key:x.key,readOnly:x.readonly,...(value===undefined?{}:{value})};
        })};
      }
      const wanted=wire.getVariableData as VariableTarget201[];
      const values=reply.getVariableResult as Array<VariableTarget201&{
        attributeStatus:string;attributeValue?:string}>;
      if(!Array.isArray(wanted)||!Array.isArray(values)||wanted.length!==values.length||
          wanted.some(w=>values.filter(v=>sameVariableTarget201(w,v)).length!==1)||
          values.some(v=>wanted.filter(w=>sameVariableTarget201(w,v)).length!==1))
        return {status:'ResponseMismatch'};
      return {status:'Accepted',result:values.map(x=>{
          const value=x.component.name.toLowerCase()==='authctrlr'
            ?x.attributeStatus==='Accepted'?safeBoolean(x.attributeValue):undefined
            :safeValue(x.attributeValue);
          return {component:x.component.name,variable:x.variable.name,status:x.attributeStatus,
            ...(value===undefined?{}:{value})};
        })};
    }
    if(row.command_type==='OPERATOR_ROTATE'||row.command_type==='OPERATOR_CONFIG_WRITE'){
      if(row.protocol_version==='2.0.1'){
        const values=reply.setVariableResult as Array<VariableTarget201&{attributeStatus:string}>;
        const expected=(wire.setVariableData as VariableTarget201[])[0]!;
        const value=values.length===1&&values[0]&&sameVariableTarget201(expected,values[0])
          ?values[0]:undefined;
        const status=safeStatus(value?.attributeStatus)??'ResponseMismatch';
        if(status==='ResponseMismatch')
          throw new Error('Uncertain configuration outcome');
        return {status};
      }
    }
    if(row.command_type==='OPERATOR_LOCAL_LIST_VERSION'){
      const version=reply[row.protocol_version==='1.6J'?'listVersion':'versionNumber'];
      if(typeof version!=='number'||!Number.isSafeInteger(version)||version < -1)
        throw new Error('Invalid local authorization list version');
      return {status:'Accepted',result:{version}};
    }
    const status=safeStatus(reply.status)??'Rejected';
    if(row.command_type==='OPERATOR_CERT_LIST'){
      const chain=(reply.certificateHashDataChain??[]) as Array<{certificateType:string;
        certificateHashData:unknown;childCertificateHashData?:unknown[]}>;
      const hashes=(reply.certificateHashData??[]) as unknown[];
      return {status,result:row.protocol_version==='1.6J'?hashes.map(publicCertificateHash).filter(x=>x!==null):
        chain.map(x=>({certificateType:x.certificateType,certificateHashData:publicCertificateHash(x.certificateHashData),
          children:(x.childCertificateHashData??[]).map(publicCertificateHash).filter(h=>h!==null)}))};
    }
    if(row.command_type==='OPERATOR_COMPOSITE'){
      const shape=(reply.chargingSchedule??reply.schedule) as {duration?:number;chargingRateUnit?:string;
        evseId?:number;scheduleStart?:string;
        chargingSchedulePeriod?:Array<{startPeriod:number;limit:number;numberPhases?:number;
          phaseToUse?:number}>}|undefined;
      if(status==='Accepted'&&row.protocol_version==='2.0.1'&&
          (!shape||shape.evseId!==wire.evseId||!shape.scheduleStart))
        return {status:'ResponseMismatch'};
      if(status==='Accepted'&&row.protocol_version==='1.6J'&&
          (!shape||!shape.chargingSchedulePeriod?.length||
            reply.connectorId!==undefined&&reply.connectorId!==wire.connectorId))
        return {status:'ResponseMismatch',result:{reportedStatus:'Accepted'}};
      const scheduleStart=shape?.scheduleStart??
        (typeof reply.scheduleStart==='string'?reply.scheduleStart:undefined);
      return {status,...(shape?{result:{
        ...(shape.evseId!==undefined?{evseId:shape.evseId}:{}),
        ...(shape.duration!==undefined?{duration:shape.duration}:{}),
        ...(shape.chargingRateUnit!==undefined?{chargingRateUnit:shape.chargingRateUnit}:{}),
        ...(scheduleStart?{scheduleStart}:{}),
        periods:(shape.chargingSchedulePeriod??[]).map(p=>({startPeriod:p.startPeriod,limit:p.limit,
          ...(p.numberPhases!==undefined?{numberPhases:p.numberPhases}:{}),
          ...(p.phaseToUse!==undefined?{phaseToUse:p.phaseToUse}:{})})),
      }}:{})};
    }
    return {status};
  }
}
