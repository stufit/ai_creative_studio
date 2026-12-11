import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import type { JobQueue, QueueJob } from '@acs/orchestrator';

export const QUEUE_NAME = 'acs-orchestrate';

/** BullMQ delivery adapter. Redis only transports jobs; state lives in the store (architecture §9.2). */
export class BullMqQueue implements JobQueue {
  readonly queue: Queue;
  constructor(connection: ConnectionOptions, name = QUEUE_NAME) { this.queue = new Queue(name, { connection }); }
  async enqueue(job: QueueJob): Promise<void> {
    // jobId = outbox event id → a re-relayed outbox row cannot create a second job (BullMQ ids must not contain ':').
    await this.queue.add(job.name, job, { jobId: job.dedupeId.replace(/:/g, '_'), removeOnComplete: 1000, removeOnFail: 5000, attempts: 1 });
  }
  close(): Promise<void> { return this.queue.close(); }
}

export function startWorker(connection: ConnectionOptions, handle: (job: QueueJob) => Promise<void>, name = QUEUE_NAME): Worker {
  // One node at a time per worker process; the GPU semaphore additionally serializes local inference.
  return new Worker(name, async (job) => handle(job.data as QueueJob), { connection, concurrency: 1 });
}
