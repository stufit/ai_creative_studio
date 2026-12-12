import { resolve } from 'node:path';
import { type Capability, type DomainError, type ProviderTask, type TaskState, TransientProviderError } from '@acs/contracts';
import {
  DEMO, InMemoryPersistence, InMemoryQueue, InMemoryStore, type JobQueue, type PollPolicyOptions, type PollTarget, type ProjectRecord, type QueueJob, Studio,
  type UnitOfWork, type UnitScope, createPollPolicyResolver, seedDemo,
} from '@acs/orchestrator';
import { type MockProvider, type ModelRegistry, createMockProviders, loadRegistryFile, mockRegistryEntries } from '@acs/providers';
import { loadTemplateFile } from '@acs/workflows';
import { NOW, ROOT } from './helpers';

/** Injected clock + sleep: sleeping only records the request and moves the clock, so an hour of polling takes no time. */
export interface FakeClock { now: () => Date; sleep: (ms: number) => Promise<void>; sleeps: number[]; advance(ms: number): void; onSleep?: (count: number) => void }
export function fakeClock(start: Date = NOW): FakeClock {
  let t = start.getTime();
  const c: FakeClock = {
    now: () => new Date(t), sleeps: [], advance: (ms) => { t += ms; },
    sleep: async (ms) => { c.sleeps.push(ms); c.onSleep?.(c.sleeps.length); t += ms; },
  };
  return c;
}

/** What a scripted status() call does. HANG never returns: the "process" died while the task was running. */
export type Step = TaskState | 'TRANSIENT' | 'HANG';
export interface Scripted {
  /** External ids of the tasks under script control. */
  tasks: string[];
  /** status() calls made for those tasks. */
  polls: number;
  cancels: string[];
  /** Resolves when a HANG step is reached. */
  reached: Promise<void>;
  /** Replaceable between "processes". Receives the 1-based poll number. */
  next: (poll: number) => Step;
}

/**
 * Put the status() of one capability's tasks on a MockProvider under test control (by default only the first such task;
 * the others keep the mock's two-poll behaviour). Lives here, not in MockProvider: the mock itself is unchanged.
 */
export function script(provider: MockProvider, capability: Capability, next: (poll: number) => Step, o: { all?: boolean } = {}): Scripted {
  let reach!: () => void;
  const ctl: Scripted = { tasks: [], polls: 0, cancels: [], reached: new Promise<void>((r) => { reach = r; }), next };
  const submit = provider.submit.bind(provider), status = provider.status.bind(provider), cancel = provider.cancel.bind(provider);
  provider.submit = async (req) => {
    const task = await submit(req);
    if (req.capability === capability && (o.all || ctl.tasks.length === 0)) ctl.tasks.push(task.externalId);
    return task;
  };
  provider.status = async (task: ProviderTask) => {
    if (!ctl.tasks.includes(task.externalId)) return status(task);
    const step = ctl.next(++ctl.polls);
    if (step === 'TRANSIENT') throw new TransientProviderError('mock status 503');
    if (step === 'HANG') { reach(); return new Promise<TaskState>(() => {}); }
    if (step !== 'SUCCEEDED') return step;
    for (let s = await status(task); ; s = await status(task)) if (s !== 'RUNNING' && s !== 'QUEUED') return s; // let the mock finish for result()
  };
  provider.cancel = async (task: ProviderTask) => { ctl.cancels.push(task.externalId); await cancel(task); };
  return ctl;
}

/** In-memory persistence that hands out a lease like PrismaPersistence does, with the renewal under test control. */
export class LeasedMemory extends InMemoryPersistence {
  commits = 0;
  /** Engine-clock time of every renewLease() call. */
  readonly renewedAt: number[] = [];
  /** What renewLease() answers; receives the 1-based call number. Throwing simulates a database hiccup. */
  renew: (call: number) => boolean = () => true;
  constructor(store: InMemoryStore, private readonly clock: () => Date, readonly leaseMs = 90_000) { super(store); }
  override async open(scope?: UnitScope): Promise<UnitOfWork> {
    const u: UnitOfWork = { store: this.store, commit: async () => { this.commits += 1; }, release: async () => {} };
    if (!scope?.exclusive) return u;
    return { ...u, leaseMs: this.leaseMs, renewLease: async () => { this.renewedAt.push(this.clock().getTime()); return this.renew(this.renewedAt.length); } };
  }
}

export interface PollRig {
  studio: Studio; store: InMemoryStore; providers: Record<string, MockProvider>; registry: ModelRegistry; clock: FakeClock;
  queue: InMemoryQueue; lease?: LeasedMemory;
}
export interface PollRigOptions {
  /** Which calls get the real backoff policy; every other (mock) call keeps polling without delay. */
  real: (t: PollTarget) => boolean;
  policy?: PollPolicyOptions;
  random?: () => number;
  /** Reuse these to model a second worker process over the same state (and, for providers, the same still-running tasks). */
  clock?: FakeClock; store?: InMemoryStore; providers?: Record<string, MockProvider>; queue?: InMemoryQueue;
  /** Run through LeasedMemory (lease + heartbeat) instead of the plain in-memory mode. */
  leased?: boolean | LeasedMemory;
}

/** A Studio "worker process" wired like tests/e2e/helpers rig(), plus an injected clock, sleep and poll policy. */
export function pollRig(o: PollRigOptions): PollRig {
  const clock = o.clock ?? fakeClock();
  const store = o.store ?? new InMemoryStore();
  if (!o.store) seedDemo(store, NOW);
  const providers = o.providers ?? createMockProviders();
  const registry = loadRegistryFile(resolve(ROOT, 'model-registry.example.json'), mockRegistryEntries(NOW));
  const real = createPollPolicyResolver({ ...o.policy, immediateForMocks: false }), immediate = createPollPolicyResolver(o.policy);
  const lease = o.leased instanceof LeasedMemory ? o.leased : o.leased ? new LeasedMemory(store, clock.now) : undefined;
  const queue = o.queue ?? new InMemoryQueue();
  const studio = new Studio({
    registry, providers, template: loadTemplateFile(resolve(ROOT, 'workflow-template.example.json')), queue,
    ...(lease ? { persistence: lease } : { store }),
    now: clock.now, sleep: clock.sleep, random: o.random ?? (() => 0), pollPolicy: (t) => (o.real(t) ? real(t) : immediate(t)),
  });
  return { studio, store, providers, registry, clock, queue, lease };
}

/** Create and start a project; nothing is executed yet (the first job sits in the queue). */
export async function start(r: PollRig, request: unknown, key = 'k1'): Promise<ProjectRecord> {
  const p = await r.studio.createProject(DEMO.operator, request);
  await r.studio.runProject(DEMO.operator, p.id, key);
  return r.store.projects.get(p.id)!;
}

/** Anything with a Studio and the in-memory queue its jobs land in (PollRig here, PgRig in tests/pg). */
export interface Deliverable { studio: Studio; queue: JobQueue }
const nextJob = (r: Deliverable, why: string): QueueJob => {
  if (!(r.queue instanceof InMemoryQueue)) throw new Error('needs an InMemoryQueue');
  const job = r.queue.pending.shift();
  if (!job) throw new Error(why);
  return job;
};

/** Deliver queued jobs one by one until `stop` resolves while a job is in flight; returns that job (its handler never returns). */
export async function runUntilStuck(r: Deliverable, stop: Promise<void>): Promise<QueueJob> {
  for (;;) {
    const job = nextJob(r, 'queue drained before the run got stuck');
    const stuck = await Promise.race([r.studio.handleJob(job).then(() => false), stop.then(() => true)]);
    if (stuck) return job;
  }
}

/** Deliver queued jobs one by one until a handler rejects; returns the job and `code:reason` of the error. */
export async function runUntilError(r: Deliverable): Promise<{ job: QueueJob; error: string }> {
  for (;;) {
    const job = nextJob(r, 'queue drained without an error');
    try { await r.studio.handleJob(job); } catch (e) { return { job, error: `${(e as DomainError).code}:${(e as DomainError).reason ?? ''}` }; }
  }
}

/**
 * Deliver queued jobs one by one until `cond` holds while a job is still running (e.g. "the scripted task is being
 * polled"); returns that job and its still-pending handler. Real-time counterpart of runUntilStuck for PostgreSQL tests.
 */
export async function runUntilInFlight(r: Deliverable, cond: () => boolean): Promise<{ job: QueueJob; done: Promise<void> }> {
  for (;;) {
    const job = nextJob(r, 'queue drained before the condition held');
    let settled = false;
    const done = r.studio.handleJob(job).finally(() => { settled = true; });
    done.catch(() => {}); // the caller awaits `done`; this only keeps a rejection from being reported as unhandled meanwhile
    while (!settled && !cond()) await new Promise((res) => setTimeout(res, 10));
    if (!settled) return { job, done };
    await done;
  }
}

/**
 * A unit of work that never committed leaves nothing behind in PostgreSQL. The shared in-memory store has no such
 * rollback, so the one uncommitted change that matters to the next delivery — the node marked RUNNING — is undone here.
 */
export function dropUncommitted(p: ProjectRecord): void {
  for (const n of p.plan!.nodes) if (n.status === 'RUNNING') n.status = 'PENDING';
}

export const ledgerOf = (store: InMemoryStore, attemptId: string): string[] => store.ledger.filter((e) => e.attemptId === attemptId).map((e) => e.type);
