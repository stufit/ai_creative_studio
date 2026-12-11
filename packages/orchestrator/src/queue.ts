export interface QueueJob { name: 'project.advance'; workspaceId: string; projectId: string; dedupeId: string }
/** Delivery port. BullMQ implements it in apps/worker; tests use InMemoryQueue. PostgreSQL stays the source of truth. */
export interface JobQueue { enqueue(job: QueueJob): Promise<void> }

export class InMemoryQueue implements JobQueue {
  readonly pending: QueueJob[] = [];
  delivered = 0;
  async enqueue(job: QueueJob): Promise<void> { this.pending.push(job); }
  /** Deliver until empty. Handlers may enqueue follow-up jobs. */
  async drain(handler: (job: QueueJob) => Promise<void>, maxJobs = 10_000): Promise<void> {
    while (this.pending.length) {
      if (++this.delivered > maxJobs) throw new Error('Queue did not settle');
      await handler(this.pending.shift()!);
    }
  }
}
