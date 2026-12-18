import { randomInt } from 'node:crypto';
import { withDatabaseWorkload } from '../../database/database-admission.js';
import { canonicalOcppFingerprint } from './ocpp-audit.js';
import { MAX_INVENTORY_PARTS, type InventoryReportPart,
  type OcppDeviceRepository } from './ocpp-device.repository.js';
import type { ChargerIdentity } from './ocpp.types.js';

type InventoryAttempt = { id: string; requestId: number; parts: string[];
  accepted: boolean; complete: boolean; timer?: NodeJS.Timeout };

/** One authenticated socket owns a report attempt. The database retains its
 * outcome and sanitized parts, including across a change of lease owner. */
export class OcppInventoryCollection {
  private attempt?: InventoryAttempt;
  private previousRequestId?: number;
  private attempts = 0;
  private running = false;
  private stopped = false;
  private failing?: InventoryAttempt;

  constructor(private readonly identity: ChargerIdentity,
    private readonly devices: OcppDeviceRepository,
    private readonly idle: () => boolean,
    private readonly request: (id: number) => Promise<Record<string, unknown>>,
    private readonly reportError: (error: unknown) => void) {}

  poll(): void {
    if (this.stopped || this.running || this.attempt || this.attempts >= 2 || !this.idle()) return;
    this.running = true;
    void withDatabaseWorkload('maintenance', async () => {
      const state = await this.devices.inventoryProbeState(this.identity.id);
      if (state === 'DISABLED') this.stopped = true;
      if (this.stopped || state !== 'READY' || !this.idle()) return;
      const candidate = randomInt(2_147_483_648);
      const requestId = candidate === this.previousRequestId ? (candidate + 1) % 2_147_483_648 : candidate;
      const { id, deadline } = await this.devices.beginInventoryReport(this.identity, requestId);
      this.previousRequestId = requestId;
      this.attempts++;
      const attempt: InventoryAttempt = { id, requestId, parts: [], accepted: false, complete: false };
      this.attempt = attempt;
      if (this.stopped || !this.idle()) {
        await this.fail(attempt, 'INVENTORY_INTERRUPTED');
        return;
      }
      try {
        const reply = await this.request(requestId);
        if (this.attempt !== attempt || this.stopped) return;
        if (reply.status !== 'Accepted') {
          this.stopped = true;
          await this.fail(attempt, 'INVENTORY_REJECTED');
          return;
        }
        attempt.accepted = true;
        attempt.timer = setTimeout(() => {
          this.finishFailedAttempt(attempt, 'INVENTORY_TIMEOUT');
        }, Math.max(0, deadline.getTime() - Date.now())).unref();
      } catch (error) {
        this.reportError(error);
        if (this.attempt === attempt) await this.fail(attempt, 'INVENTORY_UNAVAILABLE');
      }
    }).catch(this.reportError).finally(() => { this.running = false; });
  }

  async receive(messageId: string, part: InventoryReportPart): Promise<boolean> {
    const attempt = this.attempt;
    if (!attempt?.accepted || part.requestId !== attempt.requestId || part.seqNo < 0) return false;
    const hash = canonicalOcppFingerprint(part);
    if (part.seqNo < attempt.parts.length) return attempt.parts[part.seqNo] === hash;
    if (part.seqNo !== attempt.parts.length || attempt.complete || part.seqNo >= MAX_INVENTORY_PARTS ||
        (part.seqNo === MAX_INVENTORY_PARTS - 1 && part.tbc === true)) return false;
    if (!await this.devices.recordInventoryPart(this.identity, attempt.id, messageId, part)) {
      this.finishFailedAttempt(attempt, 'INVENTORY_TIMEOUT');
      return false;
    }
    attempt.parts.push(hash);
    attempt.complete = part.tbc !== true;
    if (attempt.complete) clearTimeout(attempt.timer);
    return true;
  }

  close(): void {
    this.stopped = true;
    if (this.attempt && !this.attempt.complete) this.finishFailedAttempt(this.attempt, 'INVENTORY_INTERRUPTED');
  }

  private finishFailedAttempt(attempt: InventoryAttempt,
    reason: 'INVENTORY_TIMEOUT'|'INVENTORY_INTERRUPTED'): void {
    void withDatabaseWorkload('maintenance', () => this.fail(attempt, reason))
      .then(() => this.poll()).catch(this.reportError);
  }

  private async fail(attempt: InventoryAttempt,
    reason: Parameters<OcppDeviceRepository['rejectInventoryReport']>[2]): Promise<void> {
    clearTimeout(attempt.timer);
    if (this.attempt !== attempt || this.failing === attempt) return;
    this.failing = attempt;
    try {
      const rejected = await this.devices.rejectInventoryReport(this.identity, attempt.id, reason);
      if (rejected.count === 1 && this.attempt === attempt) this.attempt = undefined;
    } catch (error) {
      // The next poll can close the abandoned durable attempt after PostgreSQL
      // recovers. No more parts may be accepted on that request in the meantime.
      if (this.attempt === attempt && !attempt.complete) this.attempt = undefined;
      throw error;
    } finally {
      this.failing = undefined;
    }
  }
}
