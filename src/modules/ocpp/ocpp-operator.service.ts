import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ApiException } from '../../common/api-exception.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { OcppAdmissionState } from './ocpp-admission-state.js';
import { canonicalOcppFingerprint } from './ocpp-audit.js';
import { hashChargerPassword, MAX_ACTIVE_CHARGER_CREDENTIALS } from './charger-password.js';
import { encryptCommandValue, decryptToken, type EncryptionEnvelope } from './ocpp-command-encryption.js';
import { fenceOcppEvidence, lockDeviceLifecycle } from './device-lifecycle-lock.js';
import { approvedOperatorArtifact, operatorRequest, parseOperatorInput,
  nextStartProfile, type OperatorKind } from './ocpp-operator-commands.js';
import { validOcpp16TransactionId } from './ocpp16-transaction-id.js';
import { stationCertificateMatches, verifyStationCsr } from './ocpp-station-certificate.js';
import { OcppCommandNotSentError } from './ocpp-command-router.js';
import type { OcppGatewayService } from './ocpp-gateway.service.js';
import { OcppPayloadError, OcppSchemaValidator, type OcppVersion } from './schema-validator.js';
import type { ChargerIdentity } from './ocpp.types.js';

const schema=new OcppSchemaValidator();
const activeSessions=['PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED'];
const activeBookings=['PENDING','CONFIRMED','ACTIVE'];
const longRunning=new Set(['OPERATOR_FIRMWARE','OPERATOR_LOG','OPERATOR_DIAGNOSTICS']);
const operationExpiryMs=60_000;
const terminalReports=new Set(['Installed','DownloadedAndInstalled','InstallationFailed','DownloadFailed',
  'InvalidSignature','InstallVerificationFailed','InstallationVerificationFailed','InstallRebootFailed',
  'Uploaded','UploadFailure','BadMessage','PermissionDenied','NotSupportedOperation']);
const acceptedStates=new Set(['Accepted','RebootRequired','Scheduled','Unlocked','AcceptedCanceled','AcceptedWithWarning']);
type Tx=Prisma.TransactionClient;
type Prepared={ action:string; encryptedWire:EncryptionEnvelope; fingerprint:string;
  requestId:number; credentialId?:string; oldCredentialId?:string };
type Result={status:string;result?:Prisma.InputJsonValue};
type OperatorRow=Prisma.ChargerCommandGetPayload<object>;

const safeStatus=(value:unknown)=>typeof value==='string'&&/^[A-Za-z]{1,40}$/.test(value)?value:undefined;
const safeValue=(input:unknown)=>typeof input==='string'&&/^(?:\d{1,6}|(?:Energy\.Active\.Import\.Register|Power\.Active\.Import|Voltage|Current\.Import|SoC)(?:,(?:Energy\.Active\.Import\.Register|Power\.Active\.Import|Voltage|Current\.Import|SoC))*)$/.test(input)
  ?input:undefined;

function publicCertificateHash(value:unknown){
  const h=value as {hashAlgorithm?:string;issuerNameHash?:string;issuerKeyHash?:string;serialNumber?:string};
  if(!h||!h.hashAlgorithm||!h.issuerNameHash||!h.issuerKeyHash||!h.serialNumber)return null;
  const hex=(s:string)=>/^[a-f0-9]{1,128}$/i.test(s);
  return ['SHA256','SHA384','SHA512'].includes(h.hashAlgorithm)&&hex(h.issuerNameHash)&&hex(h.issuerKeyHash)&&hex(h.serialNumber)
    ?{hashAlgorithm:h.hashAlgorithm,issuerNameHash:h.issuerNameHash,issuerKeyHash:h.issuerKeyHash,serialNumber:h.serialNumber}:null;
}

@Injectable()
export class OcppOperatorService {
  constructor(private readonly prisma:PrismaService,private readonly admission:OcppAdmissionState){}

  private async assertIdle(tx:Tx,deviceId:string) {
    const [blocked]=await tx.$queryRaw<Array<{busy:boolean}>>`
      SELECT EXISTS (SELECT 1 FROM charging_sessions WHERE charging_device_id=${deviceId}::uuid
          AND status IN (${Prisma.join(activeSessions)}))
        OR EXISTS (SELECT 1 FROM reservations WHERE charging_device_id=${deviceId}::uuid
          AND status IN (${Prisma.join(activeBookings)}))
        OR EXISTS (SELECT 1 FROM charger_events WHERE charging_device_id=${deviceId}::uuid
          AND action='LateStartIncident' AND processing_status='PENDING') AS busy`;
    if(blocked?.busy!==false)throw new ApiException('OCPP_CHARGER_BUSY',
      'Resolve charging and hardware-backed reservations before this operation',409);
  }

  async enqueue(actor:string,deviceId:string,kind:OperatorKind,key:string|undefined,input:unknown) {
    if(process.env.OCPP_COMMAND_WORKER_ENABLED!=='true')throw new ApiException(
      'OCPP_OPERATOR_DISABLED','The OCPP command worker must be enabled',503);
    if(!key||!/^[A-Za-z0-9_-]{8,80}$/.test(key))
      throw new ApiException('INVALID_IDEMPOTENCY_KEY','Provide an Idempotency-Key of 8–80 characters',400);
    const idempotencyKey='OPERATOR:'+key;
    const fingerprint=canonicalOcppFingerprint({kind,input});
    const secret=kind==='ROTATE'?randomBytes(20).toString('hex'):undefined;
    const hash=secret?await hashChargerPassword(secret):undefined;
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
      if(kind!=='PROFILE_TX')await this.assertIdle(tx,deviceId);
      const busy=await tx.chargerCommand.findFirst({where:{
        charging_device_id:deviceId,command_type:{startsWith:'OPERATOR_'},
        OR:[{status:{in:['PENDING','SENDING']}},{command_type:'OPERATOR_ROTATE',status:'UNKNOWN',sent_at:{not:null}},
          {command_type:{in:[...longRunning]},status:{in:['ACKNOWLEDGED','UNKNOWN']},
            completed_at:null,sent_at:{not:null},requested_at:{gt:new Date(Date.now()-86_400_000)}}],
      },select:{id:true}});
      if(busy)throw new ApiException('OCPP_OPERATOR_PENDING','An earlier operator command needs resolution',409);
      const version=d.protocol_version as OcppVersion;
      const requestId=randomInt(1,2_147_483_648);
      if(longRunning.has('OPERATOR_'+kind)&&await tx.chargerCommand.findFirst({where:{
        charging_device_id:deviceId,command_type:'OPERATOR_'+kind,
        command_payload:{path:['requestId'],equals:requestId}},select:{id:true}}))
        throw new ApiException('OCPP_OPERATION_ID_CONFLICT','Retry the operator request',503);
      const operationId=randomUUID(), now=new Date();
      const prepared=operatorRequest(kind,version,deviceId,input,requestId);
      const transactionSession=kind==='PROFILE_TX'?parseOperatorInput(kind,input).sessionId:undefined;
      if(transactionSession){
        const profile=prepared.wire.csChargingProfiles as Record<string,unknown>;
        profile.transactionId=await this.profileTransaction(tx,deviceId,transactionSession,
          Number(prepared.wire.connectorId));
      }
      const envelope:Omit<Prepared,'encryptedWire'>={action:prepared.action,requestId,fingerprint};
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
      if(secret&&hash){
        const owner=this.admission.connection(deviceId);
        await this.admission.assertActiveForNewWork(tx,deviceId);
        if(!owner)throw new ApiException('OCPP_CHARGER_NOT_READY','Active charger connection required',409);
        const credentialCount=await tx.chargerCredential.count({where:{charging_device_id:deviceId,
          credential_type:'BASIC_AUTH',revoked_at:null,OR:[{valid_until:null},{valid_until:{gt:now}}]}});
        if(credentialCount>=MAX_ACTIVE_CHARGER_CREDENTIALS)
          throw new ApiException('CHARGER_CREDENTIAL_LIMIT','Revoke an unused credential before rotating',409);
        const staged=await tx.chargerCredential.create({data:{charging_device_id:deviceId,
          credential_type:'BASIC_AUTH',secret_reference:hash,valid_from:new Date('9999-01-01T00:00:00Z')}});
        envelope.credentialId=staged.id;
        envelope.oldCredentialId=owner.credentialId;
        prepared.wire=version==='1.6J'?{key:'AuthorizationKey',value:secret}:{setVariableData:[{
          attributeType:'Actual',attributeValue:secret,component:{name:'SecurityCtrlr'},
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
        after_data:{operationId},occurred_at:now}});
      return {operationId,status:'PENDING'};
    });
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
      await this.assertIdle(tx,deviceId);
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
    const connector=wire.connectorId, evseId=wire.evseId??(wire.evse as {id?:number})?.id;
    if(typeof connector==='number' && connector>0 && (version==='1.6J'||kind==='UNLOCK')){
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
        requested_at:true,sent_at:true,completed_at:true}});
      if(!row)throw new ApiException('OCPP_OPERATION_NOT_FOUND','Charger operation not found',404);
      const events=await tx.chargerEvent.findMany({where:{charging_device_id:deviceId,
        action:{in:['OperatorCommandResult','OperatorCommandProgress']},
        payload:{path:['operationId'],equals:operationId}},orderBy:{received_at:'desc'},take:25,
        select:{received_at:true,payload:true}});
      return {operationId:row.id,operation:row.command_type,status:row.status,errorCode:row.error_code,
        requestedAt:row.requested_at,sentAt:row.sent_at,completedAt:row.completed_at,
        events:events.map(x=>({receivedAt:x.received_at,data:x.payload}))};
    });
  }

  async dispatch(row:OperatorRow,gateway:OcppGatewayService,onResponse?:()=>void):Promise<boolean>{
    const data=row.command_payload as Prepared,deviceId=row.charging_device_id;
    let result:Result;
    let errorCode:string|undefined;
    try {
      const wire=JSON.parse(decryptToken(data.encryptedWire,row.id+':'+deviceId)) as Record<string,unknown>;
      const reply=await gateway.sendCommand(deviceId,row.protocol_version as OcppVersion,data.action,wire,
        row.command_type==='OPERATOR_PROFILE_TX'?1_000:8_000,{
        commandId:row.id,dispatchDeadlineMs:row.expires_at?.getTime(),
        operatorFence:(credential,epoch)=>this.markSent(row,credential,epoch,wire),
      });
      onResponse?.();
      result=this.sanitizedResult(row,wire,reply);
    } catch(error){
      onResponse?.();
      errorCode=error instanceof OcppCommandNotSentError?'OPERATOR_NOT_SENT':'OPERATOR_OUTCOME_UNKNOWN';
      result={status:errorCode};
    }
    await this.prisma.withPlatformTransaction(async tx=>{
      await lockDeviceLifecycle(tx,deviceId);
      const current=await tx.chargerCommand.findUnique({where:{id:row.id},select:{status:true,sent_at:true}});
      if(current?.status!=='SENDING')return;
      const accepted=acceptedStates.has(result.status);
      const unsent=!current.sent_at||errorCode==='OPERATOR_NOT_SENT';
      const status=errorCode?(unsent?'REJECTED':'UNKNOWN'):accepted?'ACKNOWLEDGED':'REJECTED';
      const now=new Date();
      if(data.credentialId){
        if(accepted){
          await tx.chargerCredential.updateMany({where:{id:data.oldCredentialId!,
            charging_device_id:deviceId,revoked_at:null},data:{revoked_at:now}});
        }else if(unsent||!errorCode){
          await tx.chargerCredential.updateMany({where:{id:data.credentialId,
            charging_device_id:deviceId,revoked_at:null},data:{revoked_at:now}});
        }
      }
      const preserveReport=await tx.chargerCommand.findUnique({where:{id:row.id},
        select:{completed_at:true}});
      await tx.chargerCommand.update({where:{id:row.id},data:{status,
        error_code:errorCode?(unsent?'OPERATOR_NOT_SENT':'OPERATOR_OUTCOME_UNKNOWN'):accepted?null:'OPERATOR_REJECTED',
        acknowledged_at:!errorCode?now:undefined,
        command_payload:{action:data.action,fingerprint:data.fingerprint,requestId:data.requestId,
          ...(data.credentialId?{credentialId:data.credentialId,oldCredentialId:data.oldCredentialId!}:{})},
        completed_at:preserveReport?.completed_at??(!errorCode&&(!accepted||!longRunning.has(row.command_type))?now:undefined)}});
      await this.event(tx,row,'OperatorCommandResult',{status:result.status,
        ...(result.result!==undefined?{result:result.result}:{})});
    });
    return true;
  }

  private async markSent(row:OperatorRow,credentialId:string,epoch:bigint,wire:Record<string,unknown>):Promise<boolean>{
    if(!row.requested_by_user_id)return false;
    return this.prisma.withVerifiedPlatformTransaction(row.requested_by_user_id,async tx=>{
      const d=row.charging_device_id;
      await lockDeviceLifecycle(tx,d);
      await fenceOcppEvidence(tx,d,epoch);
      if(row.command_type==='OPERATOR_PROFILE_TX'){
        const target=await this.profileTransaction(tx,d,row.charging_session_id!,Number(wire.connectorId));
        if(target!==(wire.csChargingProfiles as {transactionId?:number}).transactionId)return false;
      }else await this.assertIdle(tx,d);
      const data=row.command_payload as Prepared;
      if(data.oldCredentialId&&data.oldCredentialId!==credentialId)return false;
      const changed=await tx.$executeRaw`
        UPDATE charger_commands c SET sent_at=clock_timestamp(),updated_at=clock_timestamp()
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
      if(data.credentialId){
        const staged=await tx.chargerCredential.updateMany({where:{id:data.credentialId,
          charging_device_id:d,revoked_at:null,valid_from:{gt:new Date()}},data:{valid_from:new Date()}});
        if(staged.count!==1)throw new Error('Staged credential is no longer valid');
      }
      return true;
    });
  }

  async confirmRotation(identity:ChargerIdentity,credentialId:string,epoch:bigint){
    return this.prisma.withPlatformTransaction(async tx=>{
      const row=await tx.chargerCommand.findFirst({where:{charging_device_id:identity.id,
        command_type:'OPERATOR_ROTATE',status:{in:['SENDING','UNKNOWN','ACKNOWLEDGED']},sent_at:{not:null},
        command_payload:{path:['credentialId'],equals:credentialId},
      },orderBy:{requested_at:'desc'}});
      if(!row)return;
      await lockDeviceLifecycle(tx,identity.id);
      await fenceOcppEvidence(tx,identity.id,epoch);
      const data=row.command_payload as Prepared;
      const proof=await tx.chargerEvent.findFirst({where:{action:'OperatorCommandProgress',
        charging_device_id:identity.id,AND:[{payload:{path:['operationId'],equals:row.id}},
          {payload:{path:['status'],equals:'CredentialReconnectVerified'}}]},select:{id:true}});
      if(proof)return;
      const accepted=await tx.chargerCommand.updateMany({where:{id:row.id,
        status:{in:['SENDING','UNKNOWN','ACKNOWLEDGED']}},
        data:{status:'ACKNOWLEDGED',completed_at:new Date(),error_code:null}});
      if(!accepted.count)return;
      await tx.chargerCredential.updateMany({where:{id:data.oldCredentialId!,charging_device_id:identity.id,
        revoked_at:null},data:{revoked_at:new Date()}});
      await this.event(tx,row,'OperatorCommandProgress',{status:'CredentialReconnectVerified'});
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
      await this.event(tx,row,'OperatorCommandProgress',{status:clean},messageId);
      if(terminalReports.has(clean))
        await tx.chargerCommand.update({where:{id:row.id},data:{completed_at:new Date(),
          ...(!['Installed','DownloadedAndInstalled','Uploaded'].includes(clean)?{error_code:'OPERATOR_DEVICE_REPORTED_FAILURE'}:{})}});
    });
  }

  private event(tx:Tx,row:OperatorRow,action:string,payload:Prisma.InputJsonObject,messageId?:string){
    return tx.chargerEvent.create({data:{charging_device_id:row.charging_device_id,
      organization_id:row.organization_id,protocol_version:row.protocol_version,action,
      direction:'IN',message_id:messageId,payload:{operationId:row.id,...payload},
      received_at:new Date(),processed_at:new Date(),processing_status:'PROCESSED'}});
  }

  private sanitizedResult(row:OperatorRow,wire:Record<string,unknown>,reply:Record<string,unknown>):Result {
    if(row.command_type==='OPERATOR_DIAGNOSTICS')return {status:typeof reply.fileName==='string'?'Accepted':'Rejected'};
    if(row.command_type==='OPERATOR_CONFIG_READ'){
      const oldKeys=wire.key as string[]|undefined;
      if(oldKeys){
        const entries=reply.configurationKey as Array<{key:string;value?:string;readonly:boolean}>|undefined;
        return {status:'Accepted',result:(entries??[]).filter(x=>oldKeys.includes(x.key)).map(x=>({
          key:x.key,readOnly:x.readonly,...(safeValue(x.value)!==undefined?{value:safeValue(x.value)!}:{}),
        }))};
      }
      const wanted=wire.getVariableData as Array<{component:{name:string};variable:{name:string}}>;
      const values=reply.getVariableResult as Array<{component:{name:string};variable:{name:string};
        attributeStatus:string;attributeValue?:string}>;
      return {status:'Accepted',result:values.filter(x=>wanted.some(w=>w.component.name===x.component.name&&
        w.variable.name===x.variable.name)).map(x=>({component:x.component.name,variable:x.variable.name,
          status:x.attributeStatus,...(safeValue(x.attributeValue)!==undefined?{value:safeValue(x.attributeValue)!}:{})}))};
    }
    if(row.command_type==='OPERATOR_ROTATE'||row.command_type==='OPERATOR_CONFIG_WRITE'){
      if(row.protocol_version==='2.0.1'){
        const values=reply.setVariableResult as Array<{attributeStatus:string;component:{name:string};variable:{name:string}}>;
        const expected=(wire.setVariableData as Array<{component:{name:string};variable:{name:string}}>)[0]!;
        const value=values.length===1&&values[0]?.component.name===expected.component.name&&
          values[0]?.variable.name===expected.variable.name?values[0]:undefined;
        const status=safeStatus(value?.attributeStatus)??'ResponseMismatch';
        if(status==='ResponseMismatch'||row.command_type==='OPERATOR_ROTATE'&&status==='RebootRequired')
          throw new Error('Uncertain configuration outcome');
        return {status};
      }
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
        chargingSchedulePeriod?:Array<{startPeriod:number;limit:number;numberPhases?:number}>}|undefined;
      return {status,...(shape?{result:{
        ...(shape.duration!==undefined?{duration:shape.duration}:{}),
        ...(shape.chargingRateUnit!==undefined?{chargingRateUnit:shape.chargingRateUnit}:{}),
        ...(typeof reply.scheduleStart==='string'?{scheduleStart:reply.scheduleStart}:{}),
        periods:(shape.chargingSchedulePeriod??[]).map(p=>({startPeriod:p.startPeriod,limit:p.limit,
          ...(p.numberPhases!==undefined?{numberPhases:p.numberPhases}:{})})),
      }}:{})};
    }
    return {status};
  }
}
