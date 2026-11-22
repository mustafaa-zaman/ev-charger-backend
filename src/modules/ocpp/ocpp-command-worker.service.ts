import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { OcppCommandOutbox } from './ocpp-command-outbox.service.js';
import { ChargingReconciliationService } from '../charging/charging-reconciliation.service.js';

// Opt-in to avoid multiple instances sending on a shared queue before
// production-grade per-charger ownership and worker coordination is configured.
@Injectable()
export class OcppCommandWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OcppCommandWorker.name);
  private timer?: ReturnType<typeof setInterval>;
  private busy = false;
  private closed = false;

  constructor(private readonly outbox: OcppCommandOutbox,
    private readonly sessions: ChargingReconciliationService) {}

  onModuleInit(): void {
    if (process.env.OCPP_COMMAND_WORKER_ENABLED !== 'true') return;
    const secret = process.env.OCPP_COMMAND_KEY_BASE64;
    if (!secret || Buffer.from(secret, 'base64').length !== 32 ||
        process.env.OCPP_SINGLE_INSTANCE_GATEWAY_ACK !== 'true' ||
        process.env.OCPP_PERSISTENT_RUNTIME_ACK !== 'true') {
      throw new Error('OCPP command worker requires a 32-byte key and explicit persistent, single-instance host acknowledgements');
    }
    if (process.env.NODE_ENV === 'production' &&
        (!process.env.TLS_CERT_PATH || !process.env.TLS_KEY_PATH)) {
      throw new Error('Production OCPP worker requires a directly TLS-enabled WSS gateway');
    }
    this.logger.warn('OCPP command worker enabled: single-instance connection affinity required');
    this.timer = setInterval(() => {
      void this.tick().catch((error: unknown) => {
        this.logger.error({message:'OCPP command worker tick failed',
          errorType:error instanceof Error?error.name:'UnknownError'});
      });
    }, 5_000);
    this.timer.unref();
  }

  async tick(): Promise<void> {
    if (this.closed || this.busy) return;
    this.busy = true;
    try {
      // Mark stale or expired commands UNKNOWN before inspecting pending ones.
      await this.outbox.reconcileExpired();
      await this.outbox.drainLocalPending(16);
      await this.sessions.scan(40);
    } finally {
      this.busy = false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    // Any SENDING command after termination remains fenced; next process
    // marks it UNKNOWN and does not reissue a potentially physical action.
  }
}

