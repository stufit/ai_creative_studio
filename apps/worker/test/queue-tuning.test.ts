import { describe, expect, it } from 'vitest';
import { DomainError } from '@acs/contracts';
import { DEFAULT_QUEUE_TUNING, attemptsForWindow, isRetryable, retryDelayMs } from '../src/bullmq-queue';

/** No Redis needed: the numbers BullMQ is configured with (ADR "provider polling"). */
describe('queue tuning for long-running nodes', () => {
  it('retries back off 0.5 s → ×2 → 30 s cap', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 40].map((n) => retryDelayMs(n))).toEqual([500, 1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  });

  it('a busy project is retried for longer than a project lease lives (15 min), by default 30 min', () => {
    const attempts = attemptsForWindow();
    let total = 0;
    for (let n = 1; n < attempts; n++) total += retryDelayMs(n);
    expect(total).toBeGreaterThanOrEqual(DEFAULT_QUEUE_TUNING.retryWindowMs);
    expect(total - retryDelayMs(attempts - 1)).toBeLessThan(DEFAULT_QUEUE_TUNING.retryWindowMs); // and not one attempt more than needed
    expect(DEFAULT_QUEUE_TUNING.retryWindowMs).toBeGreaterThan(15 * 60_000);
    expect(attempts).toBe(66);
    expect(attemptsForWindow({ retryWindowMs: 2000, retryBaseMs: 20, retryCapMs: 60 })).toBe(36);
  });

  it('the job lock outlives a minute-long event-loop block and is renewed four times per lifetime', () => {
    expect(DEFAULT_QUEUE_TUNING).toMatchObject({ lockDurationMs: 120_000, stalledIntervalMs: 60_000, maxStalledCount: 10 });
  });

  it('only "deliver again later" conflicts and unexpected errors are retried; a refusal is final', () => {
    for (const reason of ['PROJECT_BUSY', 'LEASE_LOST', 'INTERRUPTED', 'VERSION_CONFLICT']) expect(isRetryable(new DomainError('CONFLICT', 'x', [], reason))).toBe(true);
    expect(isRetryable(new Error('connection refused'))).toBe(true);
    expect(isRetryable(new DomainError('NOT_FOUND', 'Project not found'))).toBe(false);
    expect(isRetryable(new DomainError('VALIDATION', 'x'))).toBe(false);
  });
});
