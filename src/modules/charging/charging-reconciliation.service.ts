import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';

/**
 * Produces a durable operator reconciliation signal for stalled sessions.
 * Never marks a physical session COMPLETED/FAILED on absence of heartbeat,
 * command timeout, or an HTTP acknowledgement.
 */
@Injectable()
export class ChargingReconciliationService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Safely release an abandoned pilot start ONLY when DB evidence proves that
   * its remote command was never sent. Unknown post-send outcomes are excluded
   * and continue through manual/charger-side reconciliation.
   */
  async recoverNeverSent(limit = 40): Promise<number> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError('Recovery batch size must be 1-100');
    }
    const candidates = await this.prisma.withPlatformTransaction(tx =>
      tx.chargingSession.findMany({
        where:{status:'START_REQUESTED',protocol_transaction_id:null,
          updated_at:{lt:new Date(Date.now()-120_000)}},
        select:{id:true},orderBy:[{updated_at:'asc'},{id:'asc'}],take:limit,
      }));
    let recovered=0;
    for (const {id} of candidates) {
      const changed = await this.prisma.withPlatformTransaction(async tx => {
        await tx.$queryRaw`SELECT id FROM charging_sessions WHERE id = ${id}::uuid FOR UPDATE`;
        const session=await tx.chargingSession.findUnique({where:{id},
          select:{id:true,organization_id:true,status:true,updated_at:true,
            protocol_transaction_id:true,charging_token_id:true,authorization_id:true,
            charger_commands:{select:{status:true,error_code:true,command_type:true}},
          }});
        if (!session || session.status !== 'START_REQUESTED' ||
            session.protocol_transaction_id !== null ||
            session.updated_at.getTime() >= Date.now()-120_000) return false;
        const commands=session.charger_commands.filter(c=>c.command_type==='REMOTE_START');
        if (commands.length===0 || commands.some(c=>
          !((c.status==='UNKNOWN' && c.error_code==='EXPIRED_BEFORE_SEND') ||
            (c.status==='REJECTED' && [
              'COMMAND_PRECONDITION_CHANGED','AUTHORIZATION_NO_LONGER_VALID',
              'FUNDING_HOLD_NO_LONGER_VALID',
              'DEFERRED_BILLING_SNAPSHOT_MISSING',
            ].includes(c.error_code ?? ''))))) {
          return false;
        }
        // A physical Started event is an absolute veto even if the session
        // projection is delayed or inconsistent.
        const physical=await tx.chargingSessionEvent.findFirst({where:{
          charging_session_id:id,event_type:'TRANSACTION_STARTED'},select:{id:true},
        });
        if (physical) return false;
        await tx.chargingSession.update({where:{id},data:{
          status:'FAILED',failure_code:'REMOTE_START_NEVER_SENT',
          failure_reason:'No remote command reached a charger',
        }});
        if (session.charging_token_id) await tx.chargingToken.update({
          where:{id:session.charging_token_id},data:{status:'REVOKED'},
        });
        if (session.authorization_id) await tx.chargingAuthorization.update({
          where:{id:session.authorization_id},data:{status:'EXPIRED'},
        });
        const now=new Date();
        await tx.chargingSessionEvent.create({data:{
          organization_id:session.organization_id,charging_session_id:id,
          event_type:'START_REJECTED',previous_status:'START_REQUESTED',new_status:'FAILED',
          event_data:{reason:'REMOTE_START_NEVER_SENT'},occurred_at:now,source:'SYSTEM',
        }});
        await tx.outboxEvent.create({data:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:id,
          event_type:'CHARGING_UNSENT_START_RECOVERED',
          payload:{sessionId:id,reason:'REMOTE_START_NEVER_SENT'},occurred_at:now,
        }});
        return true;
      });
      if (changed) recovered++;
    }
    return recovered;
  }

  /**
   * Explicit charger rejection is definitive for REMOTE_START, but a
   * remote-stop rejection is NOT a physical stop. Revert STOP_REQUESTED
   * to CHARGING only while the same physical transaction remains active.
   * Unknown network outcomes are excluded entirely from this transition.
   */
  async reconcileRejected(limit = 40): Promise<number> {
    const candidates = await this.prisma.withPlatformTransaction(tx =>
      tx.chargerCommand.findMany({where:{status:'REJECTED',
        error_code:'CHARGER_REJECTED',command_type:{in:['REMOTE_START','REMOTE_STOP']},
        charging_session_id:{not:null}},
        select:{id:true,charging_session_id:true,command_type:true,requested_at:true},
        orderBy:[{updated_at:'asc'},{id:'asc'}],take:limit,
      }));
    let changed=0;
    for (const command of candidates) {
      if (!command.charging_session_id) continue;
      const didChange=await this.prisma.withPlatformTransaction(async tx=>{
        const id=command.charging_session_id!;
        await tx.$queryRaw`SELECT id FROM charging_sessions WHERE id=${id}::uuid FOR UPDATE`;
        const session=await tx.chargingSession.findUnique({where:{id},
          select:{id:true,status:true,organization_id:true,protocol_transaction_id:true,
            charging_token_id:true,authorization_id:true}});
        if (!session) return false;
        // A rejected earlier attempt must never revert a newer stop/start
        // command while the customer is already retrying.
        const newer=await tx.chargerCommand.findFirst({where:{
          charging_session_id:id,command_type:command.command_type,
          requested_at:{gt:command.requested_at},
          status:{in:['PENDING','SENDING','ACKNOWLEDGED','UNKNOWN']},
        },select:{id:true}});
        if (newer) return false;
        const isStart=command.command_type==='REMOTE_START';
        if (isStart ? session.status!=='START_REQUESTED' ||
            session.protocol_transaction_id!==null :
            session.status!=='STOP_REQUESTED' || !session.protocol_transaction_id) return false;
        const physical=await tx.chargingSessionEvent.findFirst({where:{
          charging_session_id:id,event_type:'TRANSACTION_STARTED'},select:{id:true}});
        if (isStart && physical) return false;
        const target=isStart?'FAILED':'CHARGING',now=new Date();
        await tx.chargingSession.update({where:{id},data:{
          status:target,...(isStart?{
            failure_code:'CHARGER_REJECTED_START',
            failure_reason:'Charger explicitly rejected remote start',
          }:{})}});
        if (isStart && session.charging_token_id) await tx.chargingToken.update({
          where:{id:session.charging_token_id},data:{status:'REVOKED'}});
        if (isStart && session.authorization_id) await tx.chargingAuthorization.update({
          where:{id:session.authorization_id},data:{status:'EXPIRED'}});
        await tx.chargingSessionEvent.create({data:{
          organization_id:session.organization_id,charging_session_id:id,
          event_type:isStart?'START_REJECTED':'STOP_REJECTED',
          previous_status:isStart?'START_REQUESTED':'STOP_REQUESTED',
          new_status:target,
          event_data:{eventKey:`rejected-command:${command.id}`,commandId:command.id},
          source:'SYSTEM',occurred_at:now,
        }});
        await tx.outboxEvent.create({data:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:id,
          event_type:'CHARGING_COMMAND_REJECTED',
          payload:{sessionId:id,commandId:command.id,action:command.command_type,
            newStatus:target},
          occurred_at:now,
        }});
        return true;
      });
      if (didChange) changed++;
    }
    return changed;
  }

  async scan(limit = 40): Promise<number> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError('Reconciliation batch size must be 1-100');
    }
    const now = Date.now();
    const candidates = await this.prisma.withPlatformTransaction((tx) =>
      tx.chargingSession.findMany({
        where: { OR: [
          { status: { in: ['START_REQUESTED','STOP_REQUESTED'] },
            updated_at: { lt: new Date(now - 120_000) } },
          { status: 'CHARGING', updated_at: { lt: new Date(now - 180_000) },
            connector: { evse: { charging_device: { OR: [
              { connection_status: { not: 'CONNECTED' } },
              { last_heartbeat_at: { lt: new Date(now - 180_000) } },
              { last_heartbeat_at: null },
            ] } } } },
        ] },
        select: { id:true },
        orderBy: [{updated_at:'asc'},{id:'asc'}],take:limit,
      }));
    let inserted = 0;
    for (const row of candidates) {
      const didInsert = await this.prisma.withPlatformTransaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM charging_sessions WHERE id = ${row.id}::uuid FOR UPDATE`;
        const session = await tx.chargingSession.findUnique({
          where: { id:row.id },
          select: { id:true,status:true,updated_at:true,charging_device_id:true },
        });
        if (!session) return false;
        const time = Date.now();
        const requestStalled = ['START_REQUESTED','STOP_REQUESTED'].includes(session.status) &&
          session.updated_at.getTime() < time - 120_000;
        const device = await tx.chargingDevice.findUnique({
          where:{id:session.charging_device_id},
          select:{connection_status:true,last_heartbeat_at:true},
        });
        if (!device) return false;
        const offline = device.connection_status !== 'CONNECTED' ||
          !device.last_heartbeat_at ||
          device.last_heartbeat_at.getTime() < time - 180_000;
        const chargingStalled = session.status === 'CHARGING' &&
          session.updated_at.getTime() < time - 180_000 && offline;
        if (!requestStalled && !chargingStalled) return false;
        const existing = await tx.outboxEvent.findFirst({
          where: { aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
            event_type:'CHARGING_RECONCILIATION_REQUIRED' },
          select:{id:true},
        });
        if (existing) return false;
        await tx.outboxEvent.create({ data:{
          aggregate_type:'CHARGING_SESSION',aggregate_id:session.id,
          event_type:'CHARGING_RECONCILIATION_REQUIRED',
          occurred_at:new Date(),payload:{ status:session.status,
            reason:requestStalled?'COMMAND_OUTCOME_UNCONFIRMED':'CHARGER_HEARTBEAT_MISSING' },
        } });
        return true;
      });
      if (didInsert) inserted++;
    }
    return inserted;
  }
}
