import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { fenceOcppEvidence } from './device-lifecycle-lock.js';
import { canonicalOcppFingerprint } from './ocpp-audit.js';

export class Ocpp201SequenceRejectedError extends Error {}
/** 2.0.1 transaction frames are serialized on a physical WebSocket.
 * This durable high-water mark also protects a restarted gateway.
 * Missing earlier frames are flagged as a gap; known older frames cannot
 * rewrite already persisted physical/meter evidence.
 */
@Injectable()
export class Ocpp201SequenceService {
  constructor(private readonly prisma:PrismaService) {}

  async check(deviceId:string, transactionId:string, sequence:number, raw:unknown,
    organizationId?:string):Promise<'NEW'|'HISTORICAL'|'REPLAY'|'PENDING'> {
    if (!Number.isSafeInteger(sequence)||sequence<0||!transactionId) {
      throw new Ocpp201SequenceRejectedError('Invalid OCPP 2.0.1 sequence');
    }
    const fingerprint=canonicalOcppFingerprint(raw);
    const legacyHash=createHash('sha256').update(JSON.stringify(raw)).digest('hex');
    const audited=await this.prisma.withPlatformTransaction(tx=>tx.chargerEvent.findMany({
      where:{charging_device_id:deviceId,
        ...(organizationId?{organization_id:organizationId}:{}),
        action:'TransactionEvent',direction:'IN',
        processing_status:{in:['PENDING','PROCESSED','REJECTED']},
        AND:[{payload:{path:['frame','transactionInfo','transactionId'],equals:transactionId}},
          {payload:{path:['frame','seqNo'],equals:sequence}}]},
      select:{payload:true,processing_status:true},take:2,
    }));
    if(audited.length){
      if(audited.length!==1)throw new Ocpp201SequenceRejectedError('Ambiguous sequence evidence');
      const stored=audited[0]!.payload as {fingerprint?:string;canonicalFingerprint?:string};
      if(stored.canonicalFingerprint===fingerprint || stored.fingerprint===legacyHash)
        return audited[0]!.processing_status==='PENDING'?'PENDING':'REPLAY';
      throw new Ocpp201SequenceRejectedError('Sequence reused with changed evidence');
    }
    const row=await this.prisma.withPlatformTransaction(tx =>
      tx.$queryRaw<Array<{last_seq_no:number;last_payload_hash:string}>>`
        SELECT last_seq_no,last_payload_hash FROM ocpp201_transaction_sequences
        WHERE charging_device_id=${deviceId}::uuid AND transaction_id=${transactionId}
      `);
    if (!row.length) return 'NEW';
    if (sequence===row[0]!.last_seq_no) {
      if (row[0]!.last_payload_hash===fingerprint || row[0]!.last_payload_hash===legacyHash) return 'REPLAY';
      throw new Ocpp201SequenceRejectedError('Sequence reused with changed evidence');
    }
    if (sequence<row[0]!.last_seq_no) return 'HISTORICAL';
    return 'NEW';
  }

  async record(deviceId:string,transactionId:string,sequence:number,raw:unknown,
    connectionEpoch?:bigint):Promise<void>{
    const hash=canonicalOcppFingerprint(raw);
    const rows=await this.prisma.withPlatformTransaction(async tx=>{
      await fenceOcppEvidence(tx,deviceId,connectionEpoch);
      const previous=await tx.$queryRaw<Array<{last_seq_no:number}>>`
        SELECT last_seq_no FROM ocpp201_transaction_sequences
        WHERE charging_device_id=${deviceId}::uuid AND transaction_id=${transactionId}
        FOR UPDATE
      `;
      const inserted=await tx.$queryRaw<Array<{last_seq_no:number;last_payload_hash:string}>>`
        INSERT INTO ocpp201_transaction_sequences
          (charging_device_id,transaction_id,last_seq_no,last_payload_hash)
        VALUES(${deviceId}::uuid,${transactionId},${sequence},${hash})
        ON CONFLICT(charging_device_id,transaction_id) DO UPDATE
        SET last_seq_no=EXCLUDED.last_seq_no,last_payload_hash=EXCLUDED.last_payload_hash,
            updated_at=now()
        WHERE ocpp201_transaction_sequences.last_seq_no < EXCLUDED.last_seq_no
        RETURNING last_seq_no,last_payload_hash
      `;
      if (inserted.length && sequence>(previous[0]?.last_seq_no ?? -1)+1) {
        await tx.outboxEvent.create({data:{
          aggregate_type:'CHARGING_DEVICE',aggregate_id:deviceId,
          event_type:'OCPP_SEQUENCE_GAP_DETECTED',
          occurred_at:new Date(),payload:{
            deviceId,protocolTransactionId:transactionId,
            expectedSeq:(previous[0]?.last_seq_no ?? -1)+1,receivedSeq:sequence,
          },
        }});
      }
      return inserted;
    });
    if (!rows.length) {
      const state=await this.check(deviceId,transactionId,sequence,raw);
      if(state!=='REPLAY' && state!=='HISTORICAL' && state!=='PENDING')
        throw new Ocpp201SequenceRejectedError('Sequence race lost');
    }
  }

  async replayOutcome(deviceId:string,transactionId:string,sequence:number):
    Promise<{response:Record<string,unknown>;callError?:{code:string;description:string}}>{
    const event=await this.prisma.withPlatformTransaction(tx=>tx.chargerEvent.findFirst({
      where:{charging_device_id:deviceId,action:'TransactionEvent',direction:'IN',
        processing_status:{in:['PROCESSED','REJECTED']},
        AND:[{payload:{path:['frame','transactionInfo','transactionId'],equals:transactionId}},
          {payload:{path:['frame','seqNo'],equals:sequence}}]},
      select:{payload:true,processing_status:true},
    }));
    const payload=event?.payload as {response?:Record<string,unknown>}|undefined;
    const callError=payload?.response?.callError as
      {code:string;description:string}|undefined;
    if(event?.processing_status==='REJECTED'){
      if(callError?.code && callError.description)return {response:{},callError};
      // The audit row also keeps an internal diagnosticReason, which is never sent.
      const idTokenInfo=payload?.response?.idTokenInfo as {status?:string}|undefined;
      if(idTokenInfo?.status==='Invalid')return {response:{idTokenInfo}};
      throw new Ocpp201SequenceRejectedError('Rejected replay outcome unavailable');
    }
    const response=payload?.response;
    return {response:response && typeof response==='object' && !Array.isArray(response) ? response : {}};
  }
}
