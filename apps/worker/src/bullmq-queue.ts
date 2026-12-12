import { Queue, UnrecoverableError, Worker, type ConnectionOptions } from 'bullmq';
import { DomainError } from '@acs/contracts';
import type { JobQueue, QueueJob } from '@acs/orchestrator';

export const QUEUE_NAME = 'acs-orchestrate';

/**
 * Delivery settings for nodes that may wait on a provider for an hour (ADR "provider polling").
 * Redis only transports jobs; the project lease in PostgreSQL is what keeps two workers off one project.
 */
export interface QueueTuning {
  /**
   * How long a job keeps being retried while the project is held by someone else (CONFLICT/PROJECT_BUSY, LEASE_LOST,
   * INTERRUPTED, VERSION_CONFLICT). It must outlast the project lease (PrismaPersistence.leaseMs, 15 min by default):
   * after a worker crash the redelivered job is refused until the dead worker's lease expires. Default 30 min.
   */
  retryWindowMs: number;
  /** First retry delay; doubles up to retryCapMs. */
  retryBaseMs: number;
  retryCapMs: number;
  /**
   * BullMQ job lock. The worker renews it every lockDurationMs / 4 from a timer, which keeps running while a node
   * awaits its poll delay. It only lapses when the process dies or the event loop is blocked for this long.
   */
  lockDurationMs: number;
  /** How often lapsed locks are looked for (crash detection). */
  stalledIntervalMs: number;
  /**
   * How many times one job may be recovered after its worker died mid-node before BullMQ fails it for good.
   * A long node can see several worker restarts; each recovery resumes the recorded provider task instead of resubmitting.
   */
  maxStalledCount: number;
}

export const DEFAULT_QUEUE_TUNING: Readonly<QueueTuning> = {
  retryWindowMs: 30 * 60_000, retryBaseMs: 500, retryCapMs: 30_000,
  lockDurationMs: 120_000, stalledIntervalMs: 60_000, maxStalledCount: 10,
};

/** Name of the custom BullMQ backoff: the strategy itself lives in the worker (startWorker). */
export const RETRY_BACKOFF = 'acs-capped-exponential';

/** Delay before retry number `attemptsMade` (1-based): base × 2^(n−1), capped. */
export function retryDelayMs(attemptsMade: number, t: Pick<QueueTuning, 'retryBaseMs' | 'retryCapMs'> = DEFAULT_QUEUE_TUNING): number {
  return Math.min(t.retryCapMs, t.retryBaseMs * 2 ** Math.max(0, attemptsMade - 1));
}

/** Smallest `attempts` whose retry delays add up to at least the retry window. */
export function attemptsForWindow(t: Pick<QueueTuning, 'retryWindowMs' | 'retryBaseMs' | 'retryCapMs'> = DEFAULT_QUEUE_TUNING): number {
  let total = 0, retries = 0;
  while (total < t.retryWindowMs) total += retryDelayMs(++retries, t);
  return retries + 1;
}

/** BullMQ delivery adapter. Redis only transports jobs; state lives in the store (architecture §9.2). */
export class BullMqQueue implements JobQueue {
  readonly queue: Queue;
  private readonly attempts: number;
  constructor(connection: ConnectionOptions, name = QUEUE_NAME, tuning: Partial<QueueTuning> = {}) {
    this.queue = new Queue(name, { connection });
    this.attempts = attemptsForWindow({ ...DEFAULT_QUEUE_TUNING, ...tuning });
  }
  async enqueue(job: QueueJob): Promise<void> {
    // Retries cover PROJECT_BUSY / lost lease / shutdown / version conflicts; advancing a node is idempotent (logical job key,
    // and an accepted provider task is resumed, not resubmitted). They keep going for longer than a project lease lives.
    // jobId = outbox event id → a re-relayed outbox row cannot create a second job (BullMQ ids must not contain ':').
    await this.queue.add(job.name, job, { jobId: job.dedupeId.replace(/:/g, '_'), removeOnComplete: 1000, removeOnFail: 5000, attempts: this.attempts, backoff: { type: RETRY_BACKOFF } });
  }
  close(): Promise<void> { return this.queue.close(); }
}

/**
 * Only "someone else is on it / deliver again" conflicts and unexpected errors (database down, bug) are worth a retry.
 * Any other DomainError is a decision (e.g. NOT_FOUND for a deleted project) that the next delivery would repeat.
 */
export const isRetryable = (e: unknown): boolean => !(e instanceof DomainError) || e.code === 'CONFLICT';

export function startWorker(connection: ConnectionOptions, handle: (job: QueueJob) => Promise<void>, name = QUEUE_NAME, tuning: Partial<QueueTuning> = {}): Worker {
  const t = { ...DEFAULT_QUEUE_TUNING, ...tuning };
  // One node at a time per worker process; the GPU semaphore additionally serializes local inference.
  return new Worker(name, async (job) => {
    try { await handle(job.data as QueueJob); } catch (e) {
      if (isRetryable(e)) throw e;
      throw new UnrecoverableError(e instanceof Error ? e.message : String(e));
    }
  }, {
    connection, concurrency: 1,
    // A node that polls for many minutes is not stalled: its lock is renewed from a timer while it awaits. The margins
    // are wide so that a blocked event loop or a Redis hiccup of a minute or more does not hand the job to a second
    // worker; if that happens anyway, the second delivery is refused by the project lease and retried (see QueueTuning).
    lockDuration: t.lockDurationMs, lockRenewTime: Math.floor(t.lockDurationMs / 4),
    stalledInterval: t.stalledIntervalMs, maxStalledCount: t.maxStalledCount,
    settings: { backoffStrategy: (attemptsMade) => retryDelayMs(attemptsMade, t) },
  });
}

export function redisConnection(env: NodeJS.ProcessEnv = process.env): ConnectionOptions {
  const url = new URL(env.REDIS_URL ?? 'redis://127.0.0.1:6379');
  return { host: url.hostname, port: Number(url.port || 6379), maxRetriesPerRequest: null };
}
