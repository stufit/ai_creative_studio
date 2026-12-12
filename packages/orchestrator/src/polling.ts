import { DomainError, type ExecutionLocation } from '@acs/contracts';

/**
 * How the engine waits for one accepted provider task (ADR "provider polling", architecture §10.2).
 * Delays follow initial → ×factor → cap, each stretched by up to `jitterRatio`; the wait ends at `deadlineMs`.
 */
export interface PollPolicy {
  /** Wait before the first status call of a fresh task and after every later one (grows by `backoffFactor`). */
  initialDelayMs: number;
  backoffFactor: number;
  maxDelayMs: number;
  /** Each delay is multiplied by 1 + jitterRatio × random(), random() ∈ [0, 1). */
  jitterRatio: number;
  /** Wall-clock budget counted from the moment the provider accepted the task (survives a resume). */
  deadlineMs: number;
  /** Consecutive transient errors of status()/result() tolerated before the attempt is given up. */
  maxStatusErrors: number;
  /** Hard cap on status() calls. Guards zero-delay policies against a task that never finishes. */
  maxPolls: number;
}

/** Deadline classes: the default for anything not listed is the longest one, so a new capability never times out early. */
export type PollClass = 'LIGHT' | 'IMAGE' | 'VIDEO';
const LIGHT: ReadonlySet<string> = new Set(['SCRIPT', 'QUALITY_CHECK', 'TTS', 'STT']);
const IMAGE: ReadonlySet<string> = new Set(['IMAGE_GENERATE', 'IMAGE_EDIT']);
export const pollClassOf = (capability: string): PollClass => (LIGHT.has(capability) ? 'LIGHT' : IMAGE.has(capability) ? 'IMAGE' : 'VIDEO');

const MIN = 60_000;
export const DEFAULT_POLL_DEADLINE_MS: Readonly<Record<PollClass, number>> = { LIGHT: 5 * MIN, IMAGE: 10 * MIN, VIDEO: 60 * MIN };
/** Architecture §10.2: 5 → 10 → 20 → 40 → 60 s, plus jitter. */
export const DEFAULT_POLL_BACKOFF: Readonly<Omit<PollPolicy, 'deadlineMs'>> = {
  initialDelayMs: 5_000, backoffFactor: 2, maxDelayMs: 60_000, jitterRatio: 0.2, maxStatusErrors: 5, maxPolls: Number.POSITIVE_INFINITY,
};
/** Mock models answer in-process: no delay, bounded by a poll count instead of the clock (the previous engine behaviour). */
export const IMMEDIATE_POLL_BACKOFF: Readonly<Omit<PollPolicy, 'deadlineMs'>> = {
  initialDelayMs: 0, backoffFactor: 1, maxDelayMs: 0, jitterRatio: 0, maxStatusErrors: 5, maxPolls: 50,
};

/** What the engine knows about the call it is about to wait for. */
export interface PollTarget { capability: string; location: ExecutionLocation; provider: string; modelKey: string; isMock: boolean }
export type PollPolicyResolver = (target: PollTarget) => PollPolicy;

export interface PollPolicyOptions {
  /** Overrides of the backoff shape for real (non-mock) models. */
  backoff?: Partial<Omit<PollPolicy, 'deadlineMs'>>;
  /** Deadline per class. */
  deadlineMs?: Partial<Record<PollClass, number>>;
  /** Deadline per capability; wins over the class value. */
  capabilityDeadlineMs?: Readonly<Record<string, number | undefined>>;
  /** Registry rows flagged `isMock` poll without delay. Default true; tests of the backoff itself turn it off. */
  immediateForMocks?: boolean;
}

/**
 * Default resolver. The safe side is the default: a real model always gets real backoff, even when nobody configured
 * anything; only registry rows explicitly flagged as mock skip the delay.
 */
export function createPollPolicyResolver(o: PollPolicyOptions = {}): PollPolicyResolver {
  return (t) => {
    const deadlineMs = o.capabilityDeadlineMs?.[t.capability] ?? o.deadlineMs?.[pollClassOf(t.capability)] ?? DEFAULT_POLL_DEADLINE_MS[pollClassOf(t.capability)];
    if (t.isMock && (o.immediateForMocks ?? true)) return { ...IMMEDIATE_POLL_BACKOFF, deadlineMs };
    return { ...DEFAULT_POLL_BACKOFF, ...o.backoff, deadlineMs };
  };
}

/** Delay before poll number `n` (0-based), jitter included. */
export function pollDelayMs(policy: PollPolicy, n: number, random: () => number): number {
  const base = Math.min(policy.maxDelayMs, policy.initialDelayMs * policy.backoffFactor ** n);
  return Math.round(base * (1 + policy.jitterRatio * random()));
}

/** Timer that ends early when the signal aborts (worker shutdown). Never rejects. */
export const abortableSleep = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve) => {
  if (ms <= 0 || signal?.aborted) { resolve(); return; }
  const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
  const timer = setTimeout(done, ms);
  signal?.addEventListener('abort', done, { once: true });
});

/**
 * CONFLICT reasons that mean "abandon this unit of work without committing it and deliver the job again later":
 *  - VERSION_CONFLICT: another request committed first (optimistic lock).
 *  - LEASE_LOST: another worker took the project while this one waited on a provider.
 *  - INTERRUPTED: this worker is shutting down; the provider task keeps running and is resumed by the next delivery.
 * None of them is a failure of the project or of the provider attempt.
 */
export type AbandonReason = 'VERSION_CONFLICT' | 'LEASE_LOST' | 'INTERRUPTED';
const ABANDON: ReadonlySet<string> = new Set<AbandonReason>(['VERSION_CONFLICT', 'LEASE_LOST', 'INTERRUPTED']);
export const abandonsUnit = (e: unknown): e is DomainError => e instanceof DomainError && e.code === 'CONFLICT' && ABANDON.has(e.reason ?? '');
export const abandon = (reason: AbandonReason, message: string): DomainError => new DomainError('CONFLICT', message, [], reason);
