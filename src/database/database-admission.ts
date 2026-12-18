import { AsyncLocalStorage } from 'node:async_hooks';
import { ApiException } from '../common/api-exception.js';

type Workload = (typeof workloads)[number];
const workloadContext = new AsyncLocalStorage<Workload>();

export function withDatabaseWorkload<T>(workload: Workload, work: () => T): T {
  return workloadContext.run(workload, work);
}

export class DatabaseCapacityError extends ApiException {
  constructor(readonly source: 'admission' | 'checkout' = 'admission') {
    super('SERVICE_UNAVAILABLE', 'Database busy. Retry the request shortly.', 503);
  }
}

const workloads = [
  'customer',
  'protocol',
  'stop',
  'dispatch',
  'maintenance',
  'lease',
  'sse',
] as const;
// These paths must be able to advance even when every ordinary checkout is
// occupied. Other workloads share FIFO capacity, including maintenance/SSE.
const protectedWorkloads = new Set<Workload>(['protocol', 'stop', 'lease']);
type Release = () => void;
type Waiting = { order: number; admit: (release: Release) => void };
type Lane = { reservedInUse: boolean; waiting: Waiting[]; rejected: number; peakWaiting: number };

/** Admit transactions before Prisma asks pg for a connection. Reserved
 * capacity prevents a burst in one workload from filling every checkout. */
export class DatabaseAdmission {
  private readonly lanes = new Map<Workload, Lane>(
    workloads.map((workload) => [
      workload,
      { reservedInUse: false, waiting: [], rejected: 0, peakWaiting: 0 },
    ]),
  );
  private sharedAvailable: number;
  private order = 0;

  constructor(
    poolSize: number,
    private readonly maxWaiting = 256,
    private readonly maxWaitMs = 2_000,
  ) {
    if (!Number.isInteger(poolSize) || poolSize <= protectedWorkloads.size)
      throw new RangeError('Database pool capacity is too small');
    this.sharedAvailable = poolSize - protectedWorkloads.size;
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    const workload = workloadContext.getStore() ?? 'customer';
    const lane = this.lanes.get(workload)!;
    let release: Release;
    if (protectedWorkloads.has(workload) && !lane.reservedInUse) release = this.takeReserved(lane);
    else if (this.sharedAvailable > 0) release = this.takeShared();
    else {
      if (lane.waiting.length >= this.maxWaiting) {
        lane.rejected++;
        throw new DatabaseCapacityError();
      }
      release = await new Promise<Release>((resolve, reject) => {
        const entry: Waiting = {
          order: this.order++,
          admit: (permit) => {
            clearTimeout(timer);
            resolve(permit);
          },
        };
        const timer = setTimeout(() => {
          lane.waiting.splice(lane.waiting.indexOf(entry), 1);
          lane.rejected++;
          reject(new DatabaseCapacityError());
        }, this.maxWaitMs);
        lane.waiting.push(entry);
        lane.peakWaiting = Math.max(lane.peakWaiting, lane.waiting.length);
      });
    }
    try {
      return await work();
    } finally {
      release();
    }
  }

  snapshot() {
    return Object.fromEntries(
      [...this.lanes].map(([workload, lane]) => [
        workload,
        {
          queued: lane.waiting.length,
          peakQueued: lane.peakWaiting,
          rejected: lane.rejected,
        },
      ]),
    );
  }

  private takeReserved(lane: Lane): Release {
    lane.reservedInUse = true;
    return () => {
      const next = lane.waiting.shift();
      if (next) next.admit(this.takeReserved(lane));
      else lane.reservedInUse = false;
    };
  }

  private takeShared(): Release {
    this.sharedAvailable--;
    return () => {
      this.sharedAvailable++;
      let oldest: Lane | undefined;
      for (const lane of this.lanes.values()) {
        if (lane.waiting[0] && (!oldest || lane.waiting[0].order < oldest.waiting[0]!.order))
          oldest = lane;
      }
      oldest?.waiting.shift()?.admit(this.takeShared());
    };
  }
}
