import { DomainError } from '@acs/contracts';
import type { InMemoryStore, LedgerEntry } from './domain';

/**
 * Append-only cost ledger (architecture §10.4). committed = Σ RESERVE − Σ RELEASE + Σ SETTLE.
 * reserve() is a synchronous check-and-append, so concurrent callers cannot jointly exceed the cap in-process;
 * the PostgreSQL implementation must do the same under a row lock (docs/DB_MIGRATION_PLAN.md).
 */
export class Budget {
  constructor(private readonly store: InMemoryStore, private readonly now: () => Date, private readonly fxUsdKrw: number) {}

  committedKrw(projectId: string): number {
    return this.store.ledger.filter((e) => e.projectId === projectId)
      .reduce((s, e) => s + (e.type === 'RELEASE' ? -e.amountKrw : e.amountKrw), 0);
  }
  settledKrw(projectId: string): number {
    return this.store.ledger.filter((e) => e.projectId === projectId && e.type === 'SETTLE').reduce((s, e) => s + e.amountKrw, 0);
  }

  private append(e: Omit<LedgerEntry, 'at' | 'fxUsdKrw'>): boolean {
    if (this.store.ledger.some((x) => x.eventKey === e.eventKey)) return false; // idempotent replay
    this.store.ledger.push({ ...e, fxUsdKrw: this.fxUsdKrw, at: this.now().toISOString() });
    return true;
  }

  reserve(p: { workspaceId: string; projectId: string; attemptId: string; amountKrw: number; maxCostKrw: number }): void {
    const committed = this.committedKrw(p.projectId);
    if (committed + p.amountKrw > p.maxCostKrw) {
      throw new DomainError('BUDGET', `Budget cap ${p.maxCostKrw} KRW would be exceeded: committed ${committed} + new ${p.amountKrw}`);
    }
    this.append({ eventKey: `reserve:${p.attemptId}`, workspaceId: p.workspaceId, projectId: p.projectId, attemptId: p.attemptId, type: 'RESERVE', amountKrw: p.amountKrw, providerMicrosUsd: null });
  }
  release(p: { workspaceId: string; projectId: string; attemptId: string; amountKrw: number }): void {
    this.append({ eventKey: `release:${p.attemptId}`, workspaceId: p.workspaceId, projectId: p.projectId, attemptId: p.attemptId, type: 'RELEASE', amountKrw: p.amountKrw, providerMicrosUsd: null });
  }
  /** Record the actual charge and free the reservation. Failed-but-billed attempts are settled too. */
  settle(p: { workspaceId: string; projectId: string; attemptId: string; reservedKrw: number; actualKrw: number; providerMicrosUsd: number | null }): void {
    if (this.append({ eventKey: `settle:${p.attemptId}`, workspaceId: p.workspaceId, projectId: p.projectId, attemptId: p.attemptId, type: 'SETTLE', amountKrw: p.actualKrw, providerMicrosUsd: p.providerMicrosUsd })) {
      this.release({ ...p, amountKrw: p.reservedKrw });
    }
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
