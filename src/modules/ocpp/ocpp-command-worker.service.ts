import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { OcppCommandOutbox } from './ocpp-command-outbox.service.js';
import { ChargingReconciliationService } from '../charging/charging-reconciliation.service.js';
import { ChargingInvoiceAccrualService } from '../charging/charging-invoice-accrual.service.js';
import { ReservationsService } from '../reservations/reservations.service.js';
import { OcppOperationsService } from './ocpp-operations.service.js';
import { OcppConnectionLeaseService } from './ocpp-connection-lease.service.js';
import { OcppGatewayService } from './ocpp-gateway.service.js';
import { OcppPendingStartService } from './ocpp-pending-start.service.js';

// Opt-in to avoid multiple instances sending on a shared queue before
// production-grade per-charger ownership and worker coordination is configured.
@Injectable()
export class OcppCommandWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OcppCommandWorker.name);
  private timer?: ReturnType<typeof setInterval>;
  private dispatchBusy = false;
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
    private readonly pendingStarts: OcppPendingStartService) {}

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
    await Promise.all([this.dispatchPending(),this.maintain()]);
  }

  private async dispatchPending():Promise<void>{
    if(this.dispatchBusy)return;
    this.dispatchBusy=true;
    const started=performance.now();
    try {
      await this.outbox.drainLocalPending(16,false);
    } finally {
      this.lastDispatchScanDurationMs=Math.round(performance.now()-started);
      this.dispatchBusy=false;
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
      await this.invoices.recoverMissing(30);
      await this.reservations.reconcile(40);
      await this.reservations.remind(40);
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

