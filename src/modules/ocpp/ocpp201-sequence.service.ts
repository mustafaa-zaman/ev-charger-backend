import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';

export class Ocpp201SequenceRejectedError extends Error {}
/** 2.0.1 transaction frames are serialized on a physical WebSocket.
 * This durable high-water mark also protects a restarted gateway.
 * Missing earlier frames are flagged as a gap; known older frames cannot
 * rewrite already persisted physical/meter evidence.
 */
@Injectable()
export class Ocpp201SequenceService {
  constructor(private readonly prisma:PrismaService) {}

  async check(deviceId:string, transactionId:string, sequence:number, raw:unknown):
    Promise<'NEW'|'REPLAY'> {
    if (!Number.isSafeInteger(sequence)||sequence<0||!transactionId) {
      throw new Ocpp201SequenceRejectedError('Invalid OCPP 2.0.1 sequence');
    }
    const fingerprint=createHash('sha256').update(JSON.stringify(raw)).digest('hex');
    const row=await this.prisma.withPlatformTransaction(tx =>
      tx.$queryRaw<Array<{last_seq_no:number;last_payload_hash:string}>>`
        SELECT last_seq_no,last_payload_hash FROM ocpp201_transaction_sequences
        WHERE charging_device_id=${deviceId}::uuid AND transaction_id=${transactionId}
      `);
    if (!row.length) return 'NEW';
    if (sequence===row[0]!.last_seq_no) {
      if (row[0]!.last_payload_hash===fingerprint) return 'REPLAY';
      throw new Ocpp201SequenceRejectedError('Sequence reused with changed evidence');
    }
    if (sequence<row[0]!.last_seq_no) {
      // A reconnect may retransmit an already committed earlier frame.
      // The high-water mark alone cannot distinguish this from stale data;
      // require the EXACT authenticated processed audit fingerprint.
      const audited=await this.prisma.withPlatformTransaction(tx=>
        tx.chargerEvent.findFirst({where:{
          charging_device_id:deviceId,action:'TransactionEvent',direction:'IN',
          processing_status:'PROCESSED',
          payload:{path:['fingerprint'],equals:fingerprint},
        },select:{id:true}}));
      if(audited)return 'REPLAY';
      throw new Ocpp201SequenceRejectedError('Out-of-order transaction frame');
    }
    return 'NEW';
  }

  async record(deviceId:string,transactionId:string,sequence:number,raw:unknown):Promise<void>{
    const hash=createHash('sha256').update(JSON.stringify(raw)).digest('hex');
    const rows=await this.prisma.withPlatformTransaction(async tx=>{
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
      if(state!=='REPLAY')throw new Ocpp201SequenceRejectedError('Sequence race lost');
    }
  }
}
