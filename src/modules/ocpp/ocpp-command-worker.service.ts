import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { OcppCommandOutbox } from './ocpp-command-outbox.service.js';
import { ChargingReconciliationService } from '../charging/charging-reconciliation.service.js';
import { ChargingInvoiceAccrualService } from '../charging/charging-invoice-accrual.service.js';
import { ReservationsService } from '../reservations/reservations.service.js';
import { OcppOperationsService } from './ocpp-operations.service.js';
import { OcppConnectionLeaseService } from './ocpp-connection-lease.service.js';
import { OcppGatewayService } from './ocpp-gateway.service.js';
import { OcppPendingStartService } from './ocpp-pending-start.service.js';
import { withDatabaseWorkload } from '../../database/database-admission.js';
import { env } from '../../config/env.js';
import { OcppEventRetentionService } from './ocpp-event-retention.service.js';

// Opt-in to avoid multiple instances sending on a shared queue before
// production-grade per-charger ownership and worker coordination is configured.
@Injectable()
export class OcppCommandWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OcppCommandWorker.name);
  private timer?: ReturnType<typeof setInterval>;
  private dispatchBusy = false;
  private dispatchRequested = false;
  private wakeScheduled = false;
  private maintenanceBusy = false;
  private closed = false;
  private lastMaintenanceAt = -Infinity;
  private lastMetricsAt = 0;
  private lastDispatchScanDurationMs = 0;

  constructor(private readonly outbox: OcppCommandOutbox,
    private readonly sessions: ChargingReconciliationService,
    private readonly invoices: ChargingInvoiceAccrualService,
    private readonly operations: OcppOperationsService,
    private readonly leases: OcppConnectionLeaseService,
    private readonly gateway: OcppGatewayService,
    private readonly reservations: ReservationsService,
    private readonly pendingStarts: OcppPendingStartService,
    @Optional() private readonly eventRetention?: OcppEventRetentionService) {}

  async onModuleInit(): Promise<void> {
    if (process.env.OCPP_COMMAND_WORKER_ENABLED !== 'true') return;
    const secret = process.env.OCPP_COMMAND_KEY_BASE64;
    if (!secret || Buffer.from(secret, 'base64').length !== 32) {
      throw new Error('OCPP command worker requires a 32-byte encryption key');
    }
    if (process.env.NODE_ENV === 'production' &&
        (!process.env.TLS_CERT_PATH || !process.env.TLS_KEY_PATH)) {
      throw new Error('Production OCPP worker requires a directly TLS-enabled WSS gateway');
    }
    await this.leases.assertReady();
    this.logger.log('OCPP command worker enabled with Postgres-fenced local connection affinity');
    this.timer = setInterval(() => {
      void this.tick().catch((error: unknown) => {
        this.logger.error({message:'OCPP command worker tick failed',
          errorType:error instanceof Error?error.name:'UnknownError'});
      });
    }, 1_000);
    this.timer.unref();
  }

  async tick(): Promise<void> {
    if (this.closed) return;
    // Independent guards let the next dispatch scan run even while the
    // previous maintenance pass is still waiting on PostgreSQL.
    await Promise.all([this.dispatchPending(),withDatabaseWorkload('maintenance', () => this.maintain())]);
  }

  // Only called after a request transaction has committed. Polling remains
  // authoritative across a lost hint, process restart, or another socket owner.
  notifyCommitted(): void {
    if (!this.timer || this.closed) return;
    this.dispatchRequested=true;
    this.scheduleDispatchWake();
  }

  private scheduleDispatchWake(): void {
    if (this.closed || this.dispatchBusy || this.wakeScheduled || !this.dispatchRequested) return;
    this.wakeScheduled=true;
    setImmediate(() => {
      this.wakeScheduled=false;
      if (this.closed || !this.dispatchRequested) return;
      void this.dispatchPending().catch((error:unknown)=>{
        this.logger.error({message:'OCPP command worker wake failed',
          errorType:error instanceof Error?error.name:'UnknownError'});
      });
    }).unref();
  }

  private async dispatchPending():Promise<void>{
    if(this.dispatchBusy||this.closed)return;
    this.dispatchBusy=true;
    this.dispatchRequested=false;
    const started=performance.now();
    try {
      // The combined scan must be able to find a Stop even while customer
      // checkouts fill shared capacity. Individual claims select their own lane.
      await withDatabaseWorkload('stop', () =>
        this.outbox.drainLocalPending(env.OCPP_MAX_CONCURRENT_CHARGERS,false,() => this.notifyCommitted()));
    } finally {
      this.lastDispatchScanDurationMs=Math.round(performance.now()-started);
      this.dispatchBusy=false;
      this.scheduleDispatchWake();
    }
  }

  private async maintain():Promise<void>{
    if(this.maintenanceBusy || Date.now()-this.lastMaintenanceAt<5_000)return;
    this.maintenanceBusy=true;
    this.lastMaintenanceAt=Date.now();
    const started=performance.now();
    try {
      await this.leases.reapExpired(100);
      await this.outbox.reconcileExpired();
      await this.sessions.reconcileRejected(40);
      await this.sessions.recoverNeverSent(40);
      try {
        await this.pendingStarts.recoverTimedOut(40);
      } catch (error) {
        this.logger.error({message:'Pending start recovery failed',
          errorType:error instanceof Error?error.name:'UnknownError'});
      }
      await this.sessions.scan(40);
      await this.sessions.recoverMissingMeters(40);
      await this.gateway.reconcilePending201(40);
      // These phases do not share a transaction. An invoice/booking failure
      // must not suppress the remaining work or the worker heartbeat.
      for (const [phase,run] of [
        ['invoice recovery',()=>this.invoices.recoverMissing(30)],
        ['reservation maintenance',async()=>{
          await this.reservations.reconcile(40);
          await this.reservations.remind(40);
        }],
      ] as const) {
        try { await run(); }
        catch(error) {
          this.logger.error({message:'OCPP maintenance phase failed',phase,
            errorType:error instanceof Error?error.name:'UnknownError'});
        }
      }
      await this.sessions.resolveCompletedStopAlerts(40);
      if (Date.now() - this.lastMetricsAt >= 60_000) {
        const stats = await this.operations.snapshot();
        this.lastMetricsAt = Date.now();
        const timings={maintenanceDurationMs:Math.round(performance.now()-started),
          dispatchScanDurationMs:this.lastDispatchScanDurationMs};
        if (stats.unknownCommands > 0 || stats.expiredGatewayLeases > 0 ||
            stats.reconciliationBacklog > 0 || stats.stalledChargingSessions > 0 ||
            stats.completedUnbilledMeterSessions > 0 ||
            stats.completedUninvoicedSessions > 0) {
          this.logger.warn({ message: 'OCPP operational reconciliation required', ...stats,...timings });
        } else {
          this.logger.log({ message: 'OCPP operational heartbeat', ...stats,...timings });
        }
      }
      await this.eventRetention?.cleanup(200);
    } finally {
      this.maintenanceBusy = false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    // Any SENDING command after termination remains fenced; next process
    // marks it UNKNOWN and does not reissue a potentially physical action.
  }
}

