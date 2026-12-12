import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DomainError } from '@acs/contracts';
import { InMemoryQueue, type PollTarget, createPollPolicyResolver } from '@acs/orchestrator';
import { DEMO_DB as DEMO, toDemoDbRequest } from '@acs/persistence';
import { NOW, example } from '../e2e/helpers';
import { runUntilInFlight, runUntilStuck, script } from '../e2e/poll-helpers';
import { ADMIN_URL, type PgRigOptions, type TestDb, createTestDb, pgRig } from './helpers';

const dance = () => toDemoDbRequest(example('entertainment_dance')); // LOCAL_ONLY, three MOTION_TRANSFER tasks in one DAG node
const fail = async (fn: () => Promise<unknown>): Promise<string> => { try { await fn(); } catch (e) { return `${(e as DomainError).code}:${(e as DomainError).reason ?? ''}`; } return 'NO_ERROR'; };
const pause = (ms: number) => new Promise((res) => setTimeout(res, ms));

/**
 * A worker whose MOTION_TRANSFER calls use the real poll loop, scaled down: 100 ms between status calls on a clock that
 * moves in real time (the lease itself is timed by PostgreSQL, so these tests cannot run on a fake clock).
 */
const pollingWorker = (leaseMs: number): PgRigOptions => {
  const started = Date.now();
  const real = createPollPolicyResolver({ immediateForMocks: false, backoff: { initialDelayMs: 100, maxDelayMs: 100, jitterRatio: 0 } }), immediate = createPollPolicyResolver();
  return { leaseMs, now: () => new Date(NOW.getTime() + Date.now() - started), pollPolicy: (t: PollTarget) => (t.capability === 'MOTION_TRANSFER' ? real(t) : immediate(t)) };
};

/** Runs only when DATABASE_URL points at the compose PostgreSQL (pnpm test:integration). */
describe.skipIf(!ADMIN_URL)('provider polling on PostgreSQL: lease heartbeat and resume', () => {
  let t: TestDb;
  beforeAll(async () => { t = await createTestDb(); }, 120_000);
  afterAll(async () => { await t?.drop(); });

  const lease = async (projectId: string) => (await t.db.$queryRaw<{ owner: string | null; expires: Date | null; live: boolean | null; version: number; state: string }[]>`
    SELECT lease_owner AS owner, lease_expires_at AS expires, lease_expires_at > now() AS live, version, state::text AS state FROM projects WHERE id = ${projectId}::uuid`)[0]!;
  const ledger = async (attemptId: string) => (await t.db.costLedger.findMany({ where: { attemptId }, orderBy: { createdAt: 'asc' } })).map((l) => l.type).sort();

  it('a second worker resumes a visual repair with the saved keyframe and only regenerates the failed ad shot', async () => {
    const queue = new InMemoryQueue();
    const before = pgRig(t, { queue });
    before.providers['mock-local']!.qualityOverride = (req) => req.options.sceneId === 's2'
      ? { hardFails: ['REFLECTION_MISMATCH'], rubric: {} } : undefined;
    const project = await before.studio.createProject(DEMO.operator, toDemoDbRequest(example('own_product')));
    await before.studio.runProject(DEMO.operator, project.id, 'repair');
    let checkpoint = await before.studio.getProject(DEMO.operator, project.id);
    for (let i = 0; i < 30 && checkpoint.qaRetries === 0 && queue.pending.length; i++) {
      await before.studio.handleJob(queue.pending.shift()!);
      checkpoint = await before.studio.getProject(DEMO.operator, project.id);
    }
    expect(checkpoint.scenes.s2).toMatchObject({ qaRetryIssues: ['REFLECTION_MISMATCH'], generationNo: 1, keyframe: { sha256: expect.any(String) } });
    expect(checkpoint.scenes.s2?.media).toBeUndefined();
    const after = pgRig(t, { queue });
    await after.studio.drain();
    const result = await after.studio.getProject(DEMO.operator, project.id);
    expect(result.state).toBe('REVIEW_REQUIRED');
    const submitted = after.providers['mock-local']!.submits;
    expect(submitted.map((req) => req.capability)).toEqual(['IMAGE_TO_VIDEO', 'QUALITY_CHECK']);
    expect(submitted[0]?.inputAssetIds).toEqual([checkpoint.scenes.s2!.keyframe!.sha256]);
    expect(submitted[1]?.options.sceneId).toBe('s2');
    expect(result.scenes.s1?.media).toEqual(checkpoint.scenes.s1?.media);
    expect(result.scenes.s4?.composite).toEqual(checkpoint.scenes.s4?.composite);
  });

  it('renewLease extends the expiry under the owner token only; a unit without a lease has no heartbeat', async () => {
    const r = pgRig(t, { leaseMs: 60_000 });
    const p = await r.studio.createProject(DEMO.operator, dance());
    const scope = { workspaceId: DEMO.workspaceId, projectId: p.id };
    expect((await r.persistence.open(scope)).renewLease).toBeUndefined();

    const u = await r.persistence.open({ ...scope, exclusive: true });
    expect(u.leaseMs).toBe(60_000);
    const before = await lease(p.id);
    await pause(50);
    expect(await u.renewLease!()).toBe(true);
    const after = await lease(p.id);
    expect([after.owner, after.expires!.getTime() > before.expires!.getTime()]).toEqual([before.owner, true]);

    // Expired and taken over by another worker: the old owner's heartbeat reports the loss and changes nothing.
    await t.db.$executeRaw`UPDATE projects SET lease_expires_at = now() - interval '1 second' WHERE id = ${p.id}::uuid`;
    const u2 = await pgRig(t, { leaseMs: 60_000 }).persistence.open({ ...scope, exclusive: true });
    const taken = await lease(p.id);
    expect(await u.renewLease!()).toBe(false);
    expect(await lease(p.id)).toEqual(taken);
    await u.release(); // the old owner's release must not free the new owner's lease either
    expect((await lease(p.id)).owner).toBe(taken.owner);
    expect(await u2.renewLease!()).toBe(true);
    await u2.release();
    expect(await u2.renewLease!()).toBe(false); // released: nothing left to renew
    expect((await lease(p.id)).owner).toBeNull();
  });

  it('a poll that outlives the lease keeps it alive: renewed past the original expiry, and a second worker stays locked out', async () => {
    const queue = new InMemoryQueue();
    const a = pgRig(t, { queue, ...pollingWorker(1200) });
    let finished = false;
    const ctl = script(a.providers['mock-local']!, 'MOTION_TRANSFER', () => (finished ? 'SUCCEEDED' : 'RUNNING'));
    const p = await a.studio.createProject(DEMO.operator, dance());
    await a.studio.runProject(DEMO.operator, p.id, 'k');
    const { job, done } = await runUntilInFlight(a, () => ctl.polls > 0);

    const first = await lease(p.id);
    expect([first.owner !== null, first.live]).toEqual([true, true]);
    const b = pgRig(t, { queue, leaseMs: 1200 });
    expect(await fail(() => b.studio.handleJob(job))).toBe('CONFLICT:PROJECT_BUSY');

    // Wait until the lease A took at the start of the node would have run out.
    while (Date.now() < first.expires!.getTime() + 400) await pause(100);
    const later = await lease(p.id);
    expect([later.owner, later.live, later.expires!.getTime() > first.expires!.getTime(), later.version]).toEqual([first.owner, true, true, first.version]);
    expect(await fail(() => b.studio.handleJob(job))).toBe('CONFLICT:PROJECT_BUSY'); // still A's project
    expect(ctl.polls).toBeGreaterThan(8);
    expect((await t.db.generationAttempt.findMany({ where: { job: { projectId: p.id }, state: 'RUNNING' } })).map((x) => x.externalId)).toEqual([ctl.tasks[0]]);

    finished = true;
    await done; // A's node completes and commits under the lease it kept
    expect((await lease(p.id)).owner).toBeNull();
    await b.studio.drain();
    expect((await b.studio.getProject(DEMO.operator, p.id)).state).toBe('REVIEW_REQUIRED');
    const jobs = await t.db.generationJob.count({ where: { projectId: p.id } });
    expect(a.submits() + b.submits()).toBe(jobs);
    expect(await t.db.generationAttempt.count({ where: { job: { projectId: p.id } } })).toBe(jobs);
    expect(await t.db.generationAttempt.count({ where: { job: { projectId: p.id }, state: { not: 'SUCCEEDED' } } })).toBe(0);
  }, 30_000);

  it('lease taken over mid-poll: the old worker stops with LEASE_LOST, writes nothing, and the new owner resumes the same task', async () => {
    const queue = new InMemoryQueue();
    const a = pgRig(t, { queue, ...pollingWorker(900) });
    const ctl = script(a.providers['mock-local']!, 'MOTION_TRANSFER', () => 'RUNNING');
    const p = await a.studio.createProject(DEMO.operator, dance());
    await a.studio.runProject(DEMO.operator, p.id, 'k');
    const { job, done } = await runUntilInFlight(a, () => ctl.polls > 0);
    const before = await lease(p.id);
    const [attempt] = await t.db.generationAttempt.findMany({ where: { job: { projectId: p.id }, state: 'RUNNING' } });
    expect(attempt!.externalId).toBe(ctl.tasks[0]);

    // What A would find after stalling past its lease: someone else owns the project now.
    await t.db.$executeRaw`UPDATE projects SET lease_owner = 'another-worker', lease_expires_at = now() + interval '5 minutes' WHERE id = ${p.id}::uuid`;
    expect(await fail(() => done)).toBe('CONFLICT:LEASE_LOST');

    const after = await lease(p.id);
    expect([after.owner, after.version, after.state]).toEqual(['another-worker', before.version, before.state]); // no commit, lease not released by A
    const row = await t.db.generationAttempt.findUniqueOrThrow({ where: { id: attempt!.id } });
    expect([row.state, row.errorCode, row.completedAt]).toEqual(['RUNNING', null, null]);
    expect(await ledger(attempt!.id)).toEqual(['RESERVE']);
    expect(ctl.cancels).toEqual([]);

    // The new owner (same inference worker behind it) finishes the node from the recorded external id.
    await t.db.$executeRaw`UPDATE projects SET lease_owner = NULL, lease_expires_at = NULL WHERE id = ${p.id}::uuid`;
    ctl.next = () => 'SUCCEEDED';
    const b = pgRig(t, { queue, providers: a.providers });
    await b.studio.handleJob(job);
    await b.studio.drain();
    expect((await b.studio.getProject(DEMO.operator, p.id)).state).toBe('REVIEW_REQUIRED');
    expect(a.providers['mock-local']!.submits.filter((s) => s.attemptId === attempt!.id)).toHaveLength(1);
    expect(a.providers['mock-local']!.submitCount('MOTION_TRANSFER')).toBe(3);
    expect(await ledger(attempt!.id)).toEqual(['RELEASE', 'RESERVE', 'SETTLE']);
  }, 30_000);

  it('kill and resume: a new unit of work finds the RUNNING attempt in the database and polls it — no second submit, one settlement', async () => {
    const queue = new InMemoryQueue();
    // Process A dies (here: hangs forever) while its first motion task is running at the provider.
    const a = pgRig(t, { queue });
    const ctl = script(a.providers['mock-local']!, 'MOTION_TRANSFER', () => 'HANG');
    const p = await a.studio.createProject(DEMO.operator, dance());
    await a.studio.runProject(DEMO.operator, p.id, 'k');
    const job = await runUntilStuck(a, ctl.reached);

    const inFlight = await t.db.generationAttempt.findMany({ where: { job: { projectId: p.id }, state: { in: ['SUBMITTING', 'RUNNING'] } } });
    expect(inFlight.map((x) => [x.state, x.externalId, x.submittedAt?.toISOString()])).toEqual([['RUNNING', ctl.tasks[0], NOW.toISOString()]]);
    const attemptId = inFlight[0]!.id;
    expect(await ledger(attemptId)).toEqual(['RESERVE']);
    const submitsBefore = a.providers['mock-local']!.submits.length;

    // Process B: its own database client and engine; the inference worker (the provider objects) outlived the crash.
    const b = pgRig(t, { queue, providers: a.providers });
    expect(await fail(() => b.studio.handleJob(job))).toBe('CONFLICT:PROJECT_BUSY'); // the dead worker's lease has not run out yet
    await t.db.$executeRaw`UPDATE projects SET lease_expires_at = now() - interval '1 second' WHERE id = ${p.id}::uuid`; // …now it has
    const u = await b.persistence.open({ workspaceId: DEMO.workspaceId, projectId: p.id });
    expect(u.store.attempts.find((x) => x.id === attemptId)).toMatchObject({ state: 'RUNNING', externalId: ctl.tasks[0], submittedAt: NOW.toISOString() });

    ctl.next = () => 'SUCCEEDED';
    await b.studio.handleJob(job); // one delivery = the whole motion node: resume task 1, then submit scenes 2 and 3

    const rows = await t.db.generationAttempt.findMany({ where: { jobId: inFlight[0]!.jobId } });
    expect(rows.map((x) => [x.id, x.state, x.externalId, x.completedAt !== null])).toEqual([[attemptId, 'SUCCEEDED', ctl.tasks[0], true]]);
    expect(await ledger(attemptId)).toEqual(['RELEASE', 'RESERVE', 'SETTLE']);
    const jobRow = await t.db.generationJob.findUniqueOrThrow({ where: { id: inFlight[0]!.jobId } });
    expect([jobRow.state, jobRow.artifactJson !== null]).toEqual(['SUCCEEDED', true]);
    const local = a.providers['mock-local']!;
    expect(local.submits.filter((s) => s.attemptId === attemptId)).toHaveLength(1); // never sent a second time
    expect(local.submits.length - submitsBefore).toBe(2); // only the two scenes that had not been submitted yet
    expect(ctl.polls).toBe(2); // the hung poll of A, then B's

    await b.studio.drain();
    expect((await b.studio.getProject(DEMO.operator, p.id)).state).toBe('REVIEW_REQUIRED');
    const jobs = await t.db.generationJob.count({ where: { projectId: p.id } });
    expect(local.submitCount('MOTION_TRANSFER')).toBe(3);
    expect(await t.db.generationAttempt.count({ where: { job: { projectId: p.id } } })).toBe(jobs);
    const sums = await t.db.costLedger.groupBy({ by: ['type'], where: { projectId: p.id }, _count: true });
    expect(Object.fromEntries(sums.map((x) => [x.type, x._count]))).toEqual({ RESERVE: jobs, SETTLE: jobs, RELEASE: jobs });
    expect((await lease(p.id)).owner).toBeNull();
  }, 30_000);
});
