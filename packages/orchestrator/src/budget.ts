import { DomainError } from '@acs/contracts';
import type { InMemoryStore, LedgerEntry } from './domain';

/**
 * Durable ledger backend (PostgreSQL). Without one the ledger lives only in the working store.
 * reserve() must check the cap and append atomically under a lock on the project row.
 */
export interface LedgerBackend {
  reserve(entry: LedgerEntry, maxCostKrw: number): Promise<void>;
  /** Append one entry. Returns false when the event key already exists (idempotent replay). */
  append(entry: LedgerEntry): Promise<boolean>;
}

/**
 * Append-only cost ledger (architecture §10.4). committed = Σ RESERVE − Σ RELEASE + Σ SETTLE.
 * In memory, reserve() is a synchronous check-and-append. With a backend, the database decides
 * (row lock + unique event key) and the working store only mirrors what was written.
 */
export class Budget {
  constructor(private readonly store: InMemoryStore, private readonly now: () => Date, private readonly fxUsdKrw: number, private readonly backend?: LedgerBackend) {}

  committedKrw(projectId: string): number {
    return this.store.ledger.filter((e) => e.projectId === projectId)
      .reduce((s, e) => s + (e.type === 'RELEASE' ? -e.amountKrw : e.amountKrw), 0);
  }
  settledKrw(projectId: string): number {
    return this.store.ledger.filter((e) => e.projectId === projectId && e.type === 'SETTLE').reduce((s, e) => s + e.amountKrw, 0);
  }

  private entry(e: Omit<LedgerEntry, 'at' | 'fxUsdKrw'>): LedgerEntry { return { ...e, fxUsdKrw: this.fxUsdKrw, at: this.now().toISOString() }; }
  private mirror(e: LedgerEntry): boolean {
    if (this.store.ledger.some((x) => x.eventKey === e.eventKey)) return false;
    this.store.ledger.push(e);
    return true;
  }
  private async append(e: Omit<LedgerEntry, 'at' | 'fxUsdKrw'>): Promise<boolean> {
    const entry = this.entry(e);
    if (this.backend && !(await this.backend.append(entry))) { this.mirror(entry); return false; }
    return this.mirror(entry);
  }

  async reserve(p: { workspaceId: string; projectId: string; attemptId: string; amountKrw: number; maxCostKrw: number }): Promise<void> {
    const entry = this.entry({ eventKey: `reserve:${p.attemptId}`, workspaceId: p.workspaceId, projectId: p.projectId, attemptId: p.attemptId, type: 'RESERVE', amountKrw: p.amountKrw, providerMicrosUsd: null });
    if (this.backend) { await this.backend.reserve(entry, p.maxCostKrw); this.mirror(entry); return; }
    const committed = this.committedKrw(p.projectId); // no await between check and append
    if (committed + p.amountKrw > p.maxCostKrw) {
      throw new DomainError('BUDGET', `Budget cap ${p.maxCostKrw} KRW would be exceeded: committed ${committed} + new ${p.amountKrw}`);
    }
    this.mirror(entry);
  }
  async release(p: { workspaceId: string; projectId: string; attemptId: string; amountKrw: number }): Promise<void> {
    await this.append({ eventKey: `release:${p.attemptId}`, workspaceId: p.workspaceId, projectId: p.projectId, attemptId: p.attemptId, type: 'RELEASE', amountKrw: p.amountKrw, providerMicrosUsd: null });
  }
  /** Record the actual charge and free the reservation. Failed-but-billed attempts are settled too. */
  async settle(p: { workspaceId: string; projectId: string; attemptId: string; reservedKrw: number; actualKrw: number; providerMicrosUsd: number | null }): Promise<void> {
    await this.append({ eventKey: `settle:${p.attemptId}`, workspaceId: p.workspaceId, projectId: p.projectId, attemptId: p.attemptId, type: 'SETTLE', amountKrw: p.actualKrw, providerMicrosUsd: p.providerMicrosUsd });
    // Always, not only when the SETTLE row is new: a process that died between the two rows is finished by the replay
    // (a resumed attempt settles again). Both rows are unique per attempt, so a full replay changes nothing.
    await this.release({ ...p, amountKrw: p.reservedKrw });
  }
}

/** FIFO semaphore. Local GPU work runs with permits=1 regardless of which queue asked (architecture §10.2, T06). */
export class Semaphore {
  private active = 0;
  private readonly waiters: (() => void)[] = [];
  maxObserved = 0;
  constructor(private readonly permits: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.permits) await new Promise<void>((r) => this.waiters.push(r));
    this.active += 1;
    this.maxObserved = Math.max(this.maxObserved, this.active);
    try { return await fn(); } finally {
      this.active -= 1;
      this.waiters.shift()?.();
    }
  }
}
