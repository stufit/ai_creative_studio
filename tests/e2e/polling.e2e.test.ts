import { describe, expect, it } from 'vitest';
import { type DomainError, TransientProviderError } from '@acs/contracts';
import { Budget, DEFAULT_POLL_DEADLINE_MS, DEMO, InMemoryStore, type PollTarget, createPollPolicyResolver, pollClassOf } from '@acs/orchestrator';
import { createMockProviders } from '@acs/providers';
import { NOW, example, nodeStatus } from './helpers';
import { LeasedMemory, dropUncommitted, fakeClock, ledgerOf, pollRig, runUntilError, runUntilStuck, script, start } from './poll-helpers';

const dance = () => example('entertainment_dance'); // LOCAL_ONLY, three MOTION_TRANSFER scenes inside one DAG node
const motion = (t: PollTarget) => t.capability === 'MOTION_TRANSFER';
const fail = async (fn: () => Promise<unknown>): Promise<string> => { try { await fn(); } catch (e) { return `${(e as DomainError).code}:${(e as DomainError).reason ?? ''}`; } return 'NO_ERROR'; };
const S = 1000, MIN = 60 * S;

describe('poll policy', () => {
  it('real models get 5 s → ×2 → 60 s backoff by default; only registry rows flagged isMock poll without delay', () => {
    const resolve = createPollPolicyResolver();
    const t = { capability: 'IMAGE_TO_VIDEO', location: 'LOCAL', provider: 'local-worker', modelKey: 'ltx', isMock: false } as const;
    expect(resolve(t)).toMatchObject({ initialDelayMs: 5 * S, backoffFactor: 2, maxDelayMs: 60 * S, jitterRatio: 0.2, deadlineMs: 60 * MIN, maxStatusErrors: 5 });
    expect(resolve({ ...t, isMock: true })).toMatchObject({ initialDelayMs: 0, maxDelayMs: 0, maxPolls: 50 });
    expect(['SCRIPT', 'TTS', 'QUALITY_CHECK', 'IMAGE_GENERATE', 'MOTION_TRANSFER', 'SOMETHING_NEW'].map(pollClassOf)).toEqual(['LIGHT', 'LIGHT', 'LIGHT', 'IMAGE', 'VIDEO', 'VIDEO']);
    expect(DEFAULT_POLL_DEADLINE_MS).toEqual({ LIGHT: 5 * MIN, IMAGE: 10 * MIN, VIDEO: 60 * MIN });
    const tuned = createPollPolicyResolver({ deadlineMs: { VIDEO: 30 * MIN }, capabilityDeadlineMs: { MOTION_TRANSFER: 45 * MIN }, backoff: { initialDelayMs: 2 * S } });
    expect([tuned(t).deadlineMs, tuned({ ...t, capability: 'MOTION_TRANSFER' }).deadlineMs, tuned(t).initialDelayMs]).toEqual([30 * MIN, 45 * MIN, 2 * S]);
  });
});

describe('waiting on a provider task: backoff, deadline, transient errors', () => {
  it('sleeps 5 → 10 → 20 → 40 → 60 → 60 … s between status calls and never polls before the first delay', async () => {
    const r = pollRig({ real: motion });
    const ctl = script(r.providers['mock-local']!, 'MOTION_TRANSFER', (n) => (n < 8 ? 'RUNNING' : 'SUCCEEDED'));
    const p = await start(r, dance());
    await r.studio.drain();
    expect(p.state).toBe('REVIEW_REQUIRED');
    expect(r.clock.sleeps.slice(0, 8)).toEqual([5 * S, 10 * S, 20 * S, 40 * S, 60 * S, 60 * S, 60 * S, 60 * S]);
    expect(ctl.polls).toBe(8); // one status call per sleep
    // The other two scenes are separate tasks: each starts its own backoff again (the mock needs two polls).
    expect(r.clock.sleeps.slice(8)).toEqual([5 * S, 10 * S, 5 * S, 10 * S]);
    expect(r.providers['mock-local']!.submitCount('MOTION_TRANSFER')).toBe(3);
  });

  it('jitter stretches every delay by up to jitterRatio, including the cap', async () => {
    const r = pollRig({ real: motion, random: () => 0.5 });
    script(r.providers['mock-local']!, 'MOTION_TRANSFER', (n) => (n < 6 ? 'RUNNING' : 'SUCCEEDED'));
    await start(r, dance());
    await r.studio.drain();
    expect(r.clock.sleeps.slice(0, 6)).toEqual([5.5 * S, 11 * S, 22 * S, 44 * S, 66 * S, 66 * S]);
  });

  it('mock models keep polling without any sleep (existing suites stay instant)', async () => {
    const r = pollRig({ real: () => false });
    const p = await start(r, dance());
    await r.studio.drain();
    expect([p.state, r.clock.sleeps]).toEqual(['REVIEW_REQUIRED', []]);
  });

  it('deadline → cancel, POLL_TIMEOUT, exactly one release, then the normal fallback route (HYBRID → authorized cloud)', async () => {
    const r = pollRig({ real: (t) => t.provider === 'mock-local' && t.capability === 'IMAGE_TO_VIDEO', policy: { capabilityDeadlineMs: { IMAGE_TO_VIDEO: 10 * MIN } } });
    const ctl = script(r.providers['mock-local']!, 'IMAGE_TO_VIDEO', () => 'RUNNING'); // never finishes
    const p = await r.studio.createProject(DEMO.operator, example('own_product', (x) => (x.allowCloudFallback = true)));
    await r.studio.grantAuthorization(DEMO.owner, { projectId: p.id, kind: 'EXTERNAL_FALLBACK' });
    await r.studio.runProject(DEMO.operator, p.id, 'k');
    await r.studio.drain();

    const attempt = r.store.attempts.find((a) => a.externalId === ctl.tasks[0])!;
    expect([attempt.state, attempt.error]).toEqual(['FAILED', 'POLL_TIMEOUT']);
    expect(ctl.cancels).toEqual([ctl.tasks[0]]);
    expect(ledgerOf(r.store, attempt.id)).toEqual(['RESERVE', 'RELEASE']);
    // 5+10+20+40 + 8×60 = 555 s, then the last wait is cut to the 45 s that are left: the final poll lands on the deadline.
    const waits = r.clock.sleeps.slice(0, 13);
    expect(waits).toEqual([5 * S, 10 * S, 20 * S, 40 * S, ...Array(8).fill(60 * S), 45 * S]);
    expect(waits.reduce((a, b) => a + b, 0)).toBe(10 * MIN);
    expect(ctl.polls).toBe(13);
    // Routing, not the poll loop, decides what happens next: only the timed-out job moved to the cloud model.
    expect(p.state).toBe('REVIEW_REQUIRED');
    expect(r.providers['mock-cloud']!.submits.map((s) => s.capability)).toEqual(['IMAGE_TO_VIDEO']);
    const generative = p.storyboard!.scenes.filter((s) => s.renderStrategy === 'GENERATIVE').length;
    expect(r.providers['mock-local']!.submitCount('IMAGE_TO_VIDEO')).toBe(generative); // never resubmitted to the model that timed out
    expect(r.store.ledger.filter((e) => e.type === 'RELEASE')).toHaveLength(r.store.ledger.filter((e) => e.type === 'RESERVE').length);
  });

  it('deadline with no permitted fallback (LOCAL_ONLY) → the project blocks; nothing is submitted again', async () => {
    const r = pollRig({ real: motion });
    const ctl = script(r.providers['mock-local']!, 'MOTION_TRANSFER', () => 'RUNNING');
    const p = await start(r, dance());
    await r.studio.drain();
    expect([p.state, p.stateReasons[0]]).toEqual(['BLOCKED_UNSUPPORTED', 'NO_RUNNABLE_MODEL:MOTION_TRANSFER']);
    expect(p.routeAudit.at(-1)!.considered).toContainEqual({ key: 'mock.local', accepted: false, reason: 'ALREADY_FAILED' });
    expect(r.clock.sleeps.reduce((a, b) => a + b, 0)).toBe(DEFAULT_POLL_DEADLINE_MS.VIDEO);
    expect([ctl.cancels.length, r.providers['mock-local']!.submitCount('MOTION_TRANSFER'), r.providers['mock-cloud']!.submitCount()]).toEqual([1, 1, 0]);
    expect(ledgerOf(r.store, r.store.attempts.find((a) => a.externalId === ctl.tasks[0])!.id)).toEqual(['RESERVE', 'RELEASE']);
  });

  it('transient status() errors are retried inside the same wait: no failed attempt, no second submit', async () => {
    const r = pollRig({ real: motion });
    const ctl = script(r.providers['mock-local']!, 'MOTION_TRANSFER', (n) => (n <= 2 ? 'TRANSIENT' : n === 3 ? 'RUNNING' : 'SUCCEEDED'));
    const p = await start(r, dance());
    await r.studio.drain();
    const attempt = r.store.attempts.find((a) => a.externalId === ctl.tasks[0])!;
    expect([p.state, attempt.state, r.store.attempts.filter((a) => a.jobId === attempt.jobId).length]).toEqual(['REVIEW_REQUIRED', 'SUCCEEDED', 1]);
    expect(r.clock.sleeps.slice(0, 4)).toEqual([5 * S, 10 * S, 20 * S, 40 * S]); // the backoff simply continues through the errors
    expect([ctl.polls, ctl.cancels.length, r.providers['mock-local']!.submitCount('MOTION_TRANSFER')]).toEqual([4, 0, 3]);
    expect(ledgerOf(r.store, attempt.id)).toEqual(['RESERVE', 'SETTLE', 'RELEASE']);
  });

  it('…but only maxStatusErrors in a row: then cancel + one release, and it is not retried as a "transient submit"', async () => {
    const r = pollRig({ real: motion });
    const ctl = script(r.providers['mock-local']!, 'MOTION_TRANSFER', () => 'TRANSIENT');
    const p = await start(r, dance());
    await r.studio.drain();
    const attempt = r.store.attempts.find((a) => a.externalId === ctl.tasks[0])!;
    expect([attempt.state, attempt.error]).toEqual(['FAILED', 'POLL_STATUS_UNAVAILABLE:mock status 503']);
    expect([ctl.polls, ctl.cancels.length, r.providers['mock-local']!.submitCount('MOTION_TRANSFER')]).toEqual([6, 1, 1]);
    expect(ledgerOf(r.store, attempt.id)).toEqual(['RESERVE', 'RELEASE']);
    expect(p.state).toBe('BLOCKED_UNSUPPORTED');
  });

  it('a non-transient status() error ends the attempt (cancel, one release) instead of crashing the node', async () => {
    const r = pollRig({ real: motion });
    const ctl = script(r.providers['mock-local']!, 'MOTION_TRANSFER', () => 'RUNNING');
    const status = r.providers['mock-local']!.status;
    r.providers['mock-local']!.status = async (task) => { if (ctl.tasks.includes(task.externalId)) throw new Error('HTTP 400 bad job id'); return status(task); };
    const p = await start(r, dance());
    await r.studio.drain();
    const attempt = r.store.attempts.find((a) => a.externalId === ctl.tasks[0])!;
    expect([p.state, attempt.state, attempt.error, ctl.cancels.length]).toEqual(['BLOCKED_UNSUPPORTED', 'FAILED', 'POLL_ERROR:HTTP 400 bad job id', 1]);
    expect(ledgerOf(r.store, attempt.id)).toEqual(['RESERVE', 'RELEASE']);
  });

  it('a transient result() error after success is retried; the finished work is not generated again', async () => {
    const r = pollRig({ real: motion });
    const local = r.providers['mock-local']!;
    const ctl = script(local, 'MOTION_TRANSFER', () => 'SUCCEEDED');
    const result = local.result.bind(local); let flaky = 2;
    local.result = async (task) => { if (ctl.tasks.includes(task.externalId) && flaky-- > 0) throw new TransientProviderError('download reset'); return result(task); };
    const p = await start(r, dance());
    await r.studio.drain();
    const attempt = r.store.attempts.find((a) => a.externalId === ctl.tasks[0])!;
    expect([p.state, attempt.state, local.submitCount('MOTION_TRANSFER')]).toEqual(['REVIEW_REQUIRED', 'SUCCEEDED', 3]);
    expect(r.clock.sleeps.slice(0, 3)).toEqual([5 * S, 5 * S, 10 * S]); // one poll, then two result retries
  });

  it('a task the provider no longer knows (status UNKNOWN) → SUBMIT_UNKNOWN: reservation kept, no fallback, no resubmit', async () => {
    const r = pollRig({ real: motion });
    const ctl = script(r.providers['mock-local']!, 'MOTION_TRANSFER', (n) => (n === 1 ? 'RUNNING' : 'UNKNOWN'));
    const p = await start(r, dance());
    await r.studio.drain();
    const attempt = r.store.attempts.find((a) => a.externalId === ctl.tasks[0])!;
    expect([p.state, p.stateReasons, attempt.state, attempt.error]).toEqual(['SUBMIT_UNKNOWN', [`attempt:${attempt.id}`], 'SUBMIT_UNKNOWN', 'PROVIDER_LOST_TASK']);
    expect([ledgerOf(r.store, attempt.id), ctl.cancels.length, r.providers['mock-local']!.submitCount('MOTION_TRANSFER')]).toEqual([['RESERVE'], 0, 1]);
  });
});

describe('lease heartbeat while a node waits', () => {
  it('renews the lease at least every third of its lifetime for as long as the provider takes', async () => {
    const r = pollRig({ real: motion, leased: true }); // lease 90 s, so the gap between renewals must stay well below it
    script(r.providers['mock-local']!, 'MOTION_TRANSFER', (n) => (n < 12 ? 'RUNNING' : 'SUCCEEDED')); // 555 s of waiting
    const p = await start(r, dance());
    await r.studio.drain();
    expect(p.state).toBe('REVIEW_REQUIRED');
    const at = r.lease!.renewedAt;
    expect(at.length).toBeGreaterThanOrEqual(Math.floor(555 / 60));
    const gaps = at.map((t, i) => t - (at[i - 1] ?? NOW.getTime()));
    expect(Math.max(...gaps)).toBeLessThanOrEqual(60 * S);
    expect(Math.max(...r.clock.sleeps)).toBeLessThanOrEqual(30 * S); // long delays are slept in slices so a heartbeat fits in between
  });

  it('lease lost mid-poll → stops at once with CONFLICT/LEASE_LOST; attempt stays RUNNING, budget untouched, nothing committed; the next delivery resumes', async () => {
    const r = pollRig({ real: motion, leased: true });
    const ctl = script(r.providers['mock-local']!, 'MOTION_TRANSFER', () => 'RUNNING');
    r.lease!.renew = (call) => call < 2; // the second heartbeat finds the project taken over
    const p = await start(r, dance());
    const { job, error } = await runUntilError(r);

    expect(error).toBe('CONFLICT:LEASE_LOST');
    // 5, 10, 20 (first renewal at 35 s), then the 40 s delay is cut short by the heartbeat after its first 30 s slice.
    expect(r.clock.sleeps).toEqual([5 * S, 10 * S, 20 * S, 30 * S]);
    const attempt = r.store.attempts.find((a) => a.externalId === ctl.tasks[0])!;
    expect([attempt.state, attempt.error, ledgerOf(r.store, attempt.id), ctl.cancels]).toEqual(['RUNNING', undefined, ['RESERVE'], []]);
    expect([p.state, nodeStatus(p).motion]).toEqual(['GENERATING', 'PENDING']);
    const commits = r.lease!.commits, ledger = r.store.ledger.length;

    // Whoever holds the project next continues the same provider task.
    r.lease!.renew = () => true; ctl.next = () => 'SUCCEEDED';
    await r.studio.handleJob(job);
    await r.studio.drain();
    expect(r.lease!.commits).toBeGreaterThan(commits);
    expect([p.state, attempt.state, ledgerOf(r.store, attempt.id)]).toEqual(['REVIEW_REQUIRED', 'SUCCEEDED', ['RESERVE', 'SETTLE', 'RELEASE']]);
    expect(r.providers['mock-local']!.submitCount('MOTION_TRANSFER')).toBe(3);
    expect(r.store.ledger.length).toBeGreaterThan(ledger);
  });

  it('the failed unit of a lost lease commits nothing', async () => {
    const r = pollRig({ real: motion, leased: true });
    script(r.providers['mock-local']!, 'MOTION_TRANSFER', () => 'RUNNING');
    r.lease!.renew = () => false;
    await start(r, dance());
    let commits = 0;
    for (;;) {
      const job = r.queue.pending.shift()!;
      commits = r.lease!.commits;
      if ((await fail(() => r.studio.handleJob(job))) === 'CONFLICT:LEASE_LOST') break;
    }
    expect(r.lease!.commits).toBe(commits);
  });

  it('a failing renewal call (database hiccup) is retried at the next slice and is not mistaken for a lost lease', async () => {
    const r = pollRig({ real: motion, leased: true });
    script(r.providers['mock-local']!, 'MOTION_TRANSFER', (n) => (n < 8 ? 'RUNNING' : 'SUCCEEDED'));
    r.lease!.renew = (call) => { if (call === 1) throw new Error('connection reset'); return true; };
    const p = await start(r, dance());
    await r.studio.drain();
    expect(p.state).toBe('REVIEW_REQUIRED');
    expect(r.lease!.renewedAt.length).toBeGreaterThan(2);
    expect(r.lease!.renewedAt[1]! - r.lease!.renewedAt[0]!).toBeLessThanOrEqual(30 * S);
  });

  it('worker shutdown (Studio.interrupt) stops the wait the same way: CONFLICT/INTERRUPTED, attempt left RUNNING for the next worker', async () => {
    const a = pollRig({ real: motion });
    const ctl = script(a.providers['mock-local']!, 'MOTION_TRANSFER', () => 'RUNNING');
    a.clock.onSleep = (n) => { if (n === 2) a.studio.interrupt(); };
    const p = await start(a, dance());
    const { job, error } = await runUntilError(a);
    expect([error, a.clock.sleeps]).toEqual(['CONFLICT:INTERRUPTED', [5 * S, 10 * S]]);
    const attempt = a.store.attempts.find((x) => x.externalId === ctl.tasks[0])!;
    expect([attempt.state, ledgerOf(a.store, attempt.id), ctl.cancels, nodeStatus(p).motion]).toEqual(['RUNNING', ['RESERVE'], [], 'PENDING']);

    const b = pollRig({ real: motion, store: a.store, providers: a.providers, clock: a.clock, queue: a.queue });
    ctl.next = () => 'SUCCEEDED';
    await b.studio.handleJob(job);
    await b.studio.drain();
    expect([p.state, attempt.state, a.providers['mock-local']!.submitCount('MOTION_TRANSFER')]).toEqual(['REVIEW_REQUIRED', 'SUCCEEDED', 3]);
  });
});

describe('resume after the worker process died mid-node', () => {
  /** Process A is killed while its first MOTION_TRANSFER task is running at the provider. */
  const crashed = async () => {
    const a = pollRig({ real: motion });
    const ctl = script(a.providers['mock-local']!, 'MOTION_TRANSFER', () => 'HANG');
    const p = await start(a, dance());
    const job = await runUntilStuck(a, ctl.reached);
    dropUncommitted(p);
    const attempt = a.store.attempts.find((x) => x.externalId === ctl.tasks[0])!;
    return { a, ctl, p, job, attempt };
  };

  it('RUNNING attempt with an external id → the same task is polled again: no second submit, one settlement', async () => {
    const { a, ctl, p, job, attempt } = await crashed();
    expect([attempt.state, attempt.submittedAt, ledgerOf(a.store, attempt.id)]).toEqual(['RUNNING', NOW.toISOString(), ['RESERVE']]);
    const sleptBefore = a.clock.sleeps.length;

    // Process B: same database, and the provider (a separate process) still has the task.
    const b = pollRig({ real: motion, store: a.store, providers: a.providers, clock: a.clock, queue: a.queue });
    ctl.next = (n) => (n === 2 ? 'RUNNING' : 'SUCCEEDED');
    await b.studio.handleJob(job);
    await b.studio.drain();

    expect(p.state).toBe('REVIEW_REQUIRED');
    const local = a.providers['mock-local']!;
    expect(local.submits.filter((s) => s.attemptId === attempt.id)).toHaveLength(1);
    expect(local.submitCount('MOTION_TRANSFER')).toBe(3);
    expect(a.store.attempts.filter((x) => x.jobId === attempt.jobId).map((x) => [x.id, x.state])).toEqual([[attempt.id, 'SUCCEEDED']]);
    expect(ledgerOf(a.store, attempt.id)).toEqual(['RESERVE', 'SETTLE', 'RELEASE']);
    expect(a.store.jobs.get(attempt.jobId)).toMatchObject({ state: 'SUCCEEDED', artifact: { modelKey: 'mock.local' } });
    // Resumed tasks are asked immediately (poll 2), then the backoff starts from 5 s (poll 3).
    expect([ctl.polls, a.clock.sleeps[sleptBefore]]).toEqual([3, 5 * S]);
    expect(a.store.ledger.filter((e) => e.type === 'SETTLE')).toHaveLength(a.store.ledger.filter((e) => e.type === 'RESERVE').length);
  });

  it('the provider no longer knows the task (UNKNOWN) → SUBMIT_UNKNOWN; nothing is submitted until an operator reconciles', async () => {
    const { a, p, job, attempt } = await crashed();
    const b = pollRig({ real: motion, store: a.store, providers: createMockProviders(), clock: a.clock, queue: a.queue }); // a provider that lost its jobs
    await b.studio.handleJob(job);
    expect([p.state, p.stateReasons, attempt.state, attempt.error]).toEqual(['SUBMIT_UNKNOWN', [`attempt:${attempt.id}`], 'SUBMIT_UNKNOWN', 'PROVIDER_LOST_TASK']);
    expect([b.providers['mock-local']!.submitCount(), ledgerOf(a.store, attempt.id)]).toEqual([0, ['RESERVE']]);
    await b.studio.reconcileSubmit(DEMO.operator, p.id, { attemptId: attempt.id, outcome: 'NOT_ACCEPTED' });
    await b.studio.drain();
    expect([p.state, ledgerOf(a.store, attempt.id), b.providers['mock-local']!.submitCount('MOTION_TRANSFER')]).toEqual(['REVIEW_REQUIRED', ['RESERVE', 'RELEASE'], 3]);
  });

  it('a provider that is no longer registered cannot be asked → SUBMIT_UNKNOWN as well', async () => {
    const { a, p, job, attempt } = await crashed();
    const b = pollRig({ real: motion, store: a.store, providers: { 'mock-cloud': createMockProviders()['mock-cloud']! }, clock: a.clock, queue: a.queue });
    await b.studio.handleJob(job);
    expect([p.state, attempt.state, attempt.error, ledgerOf(a.store, attempt.id)]).toEqual(['SUBMIT_UNKNOWN', 'SUBMIT_UNKNOWN', 'PROVIDER_NOT_REGISTERED:mock-local', ['RESERVE']]);
  });

  it('the task failed while nobody was polling → attempt FAILED with one release, then normal routing', async () => {
    const { a, ctl, p, job, attempt } = await crashed();
    const b = pollRig({ real: motion, store: a.store, providers: a.providers, clock: a.clock, queue: a.queue });
    ctl.next = () => 'FAILED';
    await b.studio.handleJob(job);
    expect([p.state, attempt.state, attempt.error, ledgerOf(a.store, attempt.id)]).toEqual(['BLOCKED_UNSUPPORTED', 'FAILED', 'PROVIDER_FAILED', ['RESERVE', 'RELEASE']]);
    expect(a.providers['mock-local']!.submitCount('MOTION_TRANSFER')).toBe(1);
  });

  it('the deadline counts from the original acceptance: resumed too late → one last status call, then cancel + POLL_TIMEOUT', async () => {
    const { a, ctl, job, attempt } = await crashed();
    a.clock.advance(61 * MIN);
    const sleptBefore = a.clock.sleeps.length;
    const b = pollRig({ real: motion, store: a.store, providers: a.providers, clock: a.clock, queue: a.queue });
    ctl.next = () => 'RUNNING';
    await b.studio.handleJob(job);
    expect([attempt.state, attempt.error, ctl.polls, ctl.cancels, a.clock.sleeps.length - sleptBefore]).toEqual(['FAILED', 'POLL_TIMEOUT', 2, [ctl.tasks[0]], 0]);
    expect(ledgerOf(a.store, attempt.id)).toEqual(['RESERVE', 'RELEASE']);
  });

  it('…but a task that did finish in the meantime is still collected', async () => {
    const { a, ctl, job, attempt } = await crashed();
    a.clock.advance(61 * MIN);
    const b = pollRig({ real: motion, store: a.store, providers: a.providers, clock: a.clock, queue: a.queue });
    ctl.next = () => 'SUCCEEDED';
    await b.studio.handleJob(job);
    expect([attempt.state, ctl.cancels, ledgerOf(a.store, attempt.id)]).toEqual(['SUCCEEDED', [], ['RESERVE', 'SETTLE', 'RELEASE']]);
  });

  it('T04: an attempt that died in SUBMITTING (no external id) is still SUBMIT_UNKNOWN and is never resubmitted', async () => {
    const a = pollRig({ real: motion });
    let reach!: () => void; const reached = new Promise<void>((r) => { reach = r; });
    const local = a.providers['mock-local']!, submit = local.submit.bind(local);
    local.submit = (req) => (req.capability === 'MOTION_TRANSFER' ? (reach(), new Promise(() => {})) : submit(req)); // request sent, answer never seen
    const p = await start(a, dance());
    const job = await runUntilStuck(a, reached);
    dropUncommitted(p);
    const attempt = a.store.attempts.find((x) => x.state === 'SUBMITTING')!;
    expect([attempt.externalId, ledgerOf(a.store, attempt.id)]).toEqual([undefined, ['RESERVE']]);

    const b = pollRig({ real: motion, store: a.store, providers: createMockProviders(), clock: a.clock, queue: a.queue });
    await b.studio.handleJob(job);
    await b.studio.drain();
    expect([p.state, p.stateReasons, attempt.state, attempt.error]).toEqual(['SUBMIT_UNKNOWN', [`attempt:${attempt.id}`], 'SUBMIT_UNKNOWN', 'INTERRUPTED_IN_FLIGHT']);
    expect([b.providers['mock-local']!.submitCount(), ledgerOf(a.store, attempt.id)]).toEqual([0, ['RESERVE']]);
  });
});

describe('budget replay after a crash between SETTLE and RELEASE', () => {
  it('settling again releases the reservation that was left open, and a full replay changes nothing', async () => {
    const store = new InMemoryStore();
    const budget = new Budget(store, () => NOW, 1450);
    const ids = { workspaceId: 'w', projectId: 'p', attemptId: 'a1' };
    await budget.reserve({ ...ids, amountKrw: 3000, maxCostKrw: 15000 });
    // What a process that died right after writing SETTLE left behind.
    store.ledger.push({ eventKey: 'settle:a1', ...ids, type: 'SETTLE', amountKrw: 2500, providerMicrosUsd: 1_700_000, fxUsdKrw: 1450, at: NOW.toISOString() });
    expect(budget.committedKrw('p')).toBe(5500);
    const settle = () => budget.settle({ ...ids, reservedKrw: 3000, actualKrw: 2500, providerMicrosUsd: 1_700_000 });
    await settle();
    expect([budget.committedKrw('p'), store.ledger.map((e) => e.type)]).toEqual([2500, ['RESERVE', 'SETTLE', 'RELEASE']]);
    await settle();
    expect([budget.committedKrw('p'), store.ledger.length]).toEqual([2500, 3]);
  });
});
