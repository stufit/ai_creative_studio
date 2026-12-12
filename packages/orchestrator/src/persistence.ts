import type { LedgerBackend } from './budget';
import type { GenerationAttempt, GenerationJob, InMemoryStore, OutboxEvent } from './domain';

/**
 * One Studio operation = one unit of work. The engine always runs against a synchronous working store;
 * the persistence adapter decides where that store comes from and where its changes go.
 *  - InMemoryPersistence: one shared store, commit is a no-op (tests, single-process dev).
 *  - PrismaPersistence (packages/persistence): hydrate from PostgreSQL, commit in one transaction.
 */
export interface UnitOfWork {
  store: InMemoryStore;
  /** Durable ledger; reservations are written (and capped) by the database before a provider is called. */
  ledger?: LedgerBackend;
  /** Durably record a job/attempt outside the commit transaction (before submit, after accept, at the end). */
  recordAttempt?: (job: GenerationJob, attempt: GenerationAttempt) => Promise<void>;
  /** Atomically persist every change made to the store. Throws CONFLICT when the project changed underneath. */
  commit(): Promise<void>;
  /** Give up the execution lease if it is still held. Safe to call more than once. */
  release(): Promise<void>;
  /**
   * Heartbeat: push the execution lease's expiry out by another `leaseMs`. Resolves false when the lease is no longer
   * ours (expired and taken over, or released). Present only on units that hold a lease (`exclusive`); in memory there is none.
   */
  renewLease?: () => Promise<boolean>;
  /** Lease duration. The engine renews every leaseMs / 3 while it waits on a provider. */
  leaseMs?: number;
}

export interface UnitScope {
  workspaceId: string;
  projectId?: string;
  /** Take the project's execution lease (workers advancing the DAG). Fails with CONFLICT/PROJECT_BUSY when held. */
  exclusive?: boolean;
}

export interface Persistence {
  open(scope: UnitScope): Promise<UnitOfWork>;
  pendingOutbox(): Promise<OutboxEvent[]>;
  markOutboxPublished(id: string, at: string): Promise<void>;
  /** Project rows of one workspace for listings (durable mode). In-memory mode reads its shared store instead. */
  listProjects?(workspaceId: string): Promise<import('./domain').ProjectRecord[]>;
  /** Customer review link by token hash, across workspaces (durable mode). In-memory mode searches its shared store. */
  findClientReviewLink?(tokenHash: string): Promise<import('./domain').ClientReviewLink | undefined>;
  /** Every render of one workspace (library listing, durable mode). */
  listRenders?(workspaceId: string): Promise<import('./domain').RenderRecord[]>;
}

export class InMemoryPersistence implements Persistence {
  constructor(readonly store: InMemoryStore) {}
  async open(): Promise<UnitOfWork> { return { store: this.store, commit: async () => {}, release: async () => {} }; }
  async pendingOutbox(): Promise<OutboxEvent[]> { return this.store.outbox.filter((e) => !e.publishedAt); }
  async markOutboxPublished(id: string, at: string): Promise<void> {
    const e = this.store.outbox.find((x) => x.id === id);
    if (e) e.publishedAt = at;
  }
}
