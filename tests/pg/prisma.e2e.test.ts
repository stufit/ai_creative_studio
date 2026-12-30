import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DomainError, sha256Hex } from '@acs/contracts';
import { LocalWorkerClient, LocalWorkerProvider } from '@acs/providers';
import { FakeWorker, MODELS } from '../../packages/providers/test/local-worker.fake';
import { prismaInputResolver } from '../../apps/api/src/studio.factory';
import { InMemoryQueue } from '@acs/orchestrator';
import { DEMO_DB as DEMO, DEMO_DB_IDS as ID, toDemoDbRequest } from '@acs/persistence';
import { completeReview, example, nodeStatus, ROOT } from '../e2e/helpers';
import { ADMIN_URL, type PgRig, type TestDb, createTestDb, pgRig } from './helpers';

const req = (name: string, patch: (x: any) => void = () => {}) => toDemoDbRequest(example(name, patch));
const fail = async (fn: () => Promise<unknown>): Promise<string> => { try { await fn(); } catch (e) { return `${(e as DomainError).code}:${(e as DomainError).reason ?? ''}`; } return 'NO_ERROR'; };
const createAndRun = async (r: PgRig, request: unknown, key = 'k1') => {
  const p = await r.studio.createProject(DEMO.operator, request);
  await r.studio.runProject(DEMO.operator, p.id, key);
  await r.studio.drain();
  return r.studio.getProject(DEMO.operator, p.id);
};

/** Runs only when DATABASE_URL points at the compose PostgreSQL 17 (pnpm test:db). */
describe.skipIf(!ADMIN_URL)('Prisma persistence on PostgreSQL', () => {
  let t: TestDb;
  beforeAll(async () => { t = await createTestDb(); }, 120_000);
  afterAll(async () => { await t?.drop(); });

  it('runs on the expected server version with every migration applied', async () => {
    const [v] = await t.db.$queryRaw<{ v: string }[]>`SELECT current_setting('server_version') AS v`;
    expect(v!.v.startsWith('17.')).toBe(true);
    const files = await readdir(join(ROOT, 'packages/db/prisma/migrations'), { withFileTypes: true });
    const expected = files.filter((file) => file.isDirectory()).map((file) => file.name).sort();
    const applied = await t.db.$queryRaw<{ migration_name: string }[]>`
      SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
      ORDER BY migration_name`;
    expect(applied.map((migration) => migration.migration_name)).toEqual(expected);
  });

  it('every table, column and enum carries a COMMENT (what DataGrip shows)', async () => {
    const missing = await t.db.$queryRaw<{ what: string }[]>`
      SELECT 'table ' || c.relname AS what FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations' AND obj_description(c.oid, 'pg_class') IS NULL
      UNION ALL
      SELECT 'column ' || c.relname || '.' || a.attname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations' AND col_description(c.oid, a.attnum) IS NULL
      UNION ALL
      SELECT DISTINCT 'enum ' || t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace JOIN pg_enum e ON e.enumtypid = t.oid
        WHERE n.nspname = 'public' AND obj_description(t.oid, 'pg_type') IS NULL`;
    // A new column added without a description fails here: update prisma/schema-comments.txt and generate a comment migration.
    expect(missing.map((x) => x.what)).toEqual([]);
  });

  it('persists one review under concurrent writes without creating approval or publish rows', async () => {
    const a = pgRig(t), b = pgRig(t);
    const p = await createAndRun(a, req('entertainment_dance'));
    const { reviewVersion } = await a.studio.inspect(DEMO.operator, p.id);
    const before = { renderId: p.renderId!, reviewVersion: reviewVersion!, watchedToEnd: true };
    const results = await Promise.allSettled([a.studio.completeReview(DEMO.operator, p.id, before), b.studio.completeReview(DEMO.operator, p.id, before)]);
    expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toMatchObject({ reason: 'VERSION_CONFLICT' });
    const { completedReview } = await b.studio.inspect(DEMO.owner, p.id);
    expect(completedReview).toMatchObject({ renderId: p.renderId, reviewerId: DEMO.operator.userId });
    expect(await t.db.auditEvent.count({ where: { entityId: p.id, action: 'render.review.complete' } })).toBe(1);
    expect(await t.db.approval.count({ where: { renderId: p.renderId } })).toBe(0);
    expect(await t.db.adminAuthorization.count({ where: { projectId: p.id, kind: 'PUBLIC_PUBLISH' } })).toBe(0);
    expect(await t.db.post.count({ where: { projectId: p.id } })).toBe(0);
    expect(await t.db.publishJob.count({ where: { renderId: p.renderId } })).toBe(0);

    const input = { renderId: p.renderId!, reviewId: completedReview!.id, channelIds: [ID.ch_youtube] };
    const approvals = await Promise.allSettled([a.studio.approveRender(DEMO.owner, p.id, input), b.studio.approveRender(DEMO.owner, p.id, input)]);
    expect(approvals.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await t.db.approval.count({ where: { renderId: p.renderId } })).toBe(1);
    expect((await b.studio.inspect(DEMO.operator, p.id)).completedReview?.id).toBe(completedReview!.id);
  });

  it('product ad: every DAG node runs and the whole aggregate is stored in PostgreSQL', async () => {
    const r = pgRig(t);
    const p = await createAndRun(r, req('own_product'));
    expect(p.state).toBe('REVIEW_REQUIRED');
    expect(nodeStatus(p)).toMatchObject({ validate: 'DONE', claims: 'DONE', generate: 'DONE', motion: 'SKIPPED', composite: 'DONE', render: 'DONE', ad_qa: 'DONE', approval: 'WAITING_HUMAN', publish: 'DEFERRED' });
    expect(p.finalQa).toMatchObject({ technical: [], passed: true, score: 100 });
    expect(p.compliance).toMatchObject({ passed: true, hardFailCodes: [] });

    // The locked composite used the bytes read from asset storage and they match the registered hash.
    const asset = await t.db.asset.findUniqueOrThrow({ where: { id: ID.asset_product_demo } });
    expect(p.scenes.s4!.composite!.sourceSha256).toBe(asset.sha256);

    // Rows, read back with plain SQL-level queries (not through the working store).
    const row = await t.db.project.findUniqueOrThrow({ where: { id: p.id } });
    expect([row.state, row.purpose, row.format, row.executionMode, row.campaignId, row.createdById, row.leaseOwner]).toEqual(['REVIEW_REQUIRED', 'OWN_PRODUCT', 'MINIATURE', 'HYBRID', ID.camp_demo, DEMO.operator.userId, null]);
    expect(row.version).toBeGreaterThan(1);
    expect(row.snapshotHash).toMatch(/^[0-9a-f]{64}$/);
    const jobs = await t.db.generationJob.findMany({ where: { projectId: p.id }, include: { generationAttempts: true } });
    expect(jobs).toHaveLength(11);
    expect(jobs.every((j) => j.state === 'SUCCEEDED' && j.artifactJson !== null && j.generationAttempts.length === 1 && j.generationAttempts[0]!.state === 'SUCCEEDED' && j.generationAttempts[0]!.executionLocation === 'LOCAL')).toBe(true);
    const ledger = await t.db.costLedger.groupBy({ by: ['type'], where: { projectId: p.id }, _count: true, _sum: { amountKrw: true } });
    expect(Object.fromEntries(ledger.map((l) => [l.type, [l._count, l._sum.amountKrw]]))).toEqual({ RESERVE: [11, 0], SETTLE: [11, 0], RELEASE: [11, 0] });
    const renders = await t.db.render.findMany({ where: { projectId: p.id } });
    expect(renders.map((x) => [x.id, x.version, x.outputSha256 !== null])).toEqual([[p.renderId, 1, true]]);
    const actions = (await t.db.auditEvent.findMany({ where: { entityId: p.id } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['project.create', 'project.run', 'project.state.VALIDATING', 'project.state.REVIEW_REQUIRED']));
    expect(await t.db.outboxEvent.count({ where: { publishedAt: null } })).toBe(0);
    expect(await t.db.publishJob.count()).toBe(0); // a run never publishes
    expect(await r.studio.costs(DEMO.operator, p.id)).toMatchObject({ maxCostKrw: 15000, committedKrw: 0, settledKrw: 0, entries: 33 });
    expect(r.providers['mock-cloud']!.submitCount()).toBe(0);
  });

  it('dance clip: runs end to end on PostgreSQL', async () => {
    const r = pgRig(t);
    const p = await createAndRun(r, req('entertainment_dance'));
    expect(p.state).toBe('REVIEW_REQUIRED');
    expect(nodeStatus(p)).toMatchObject({ motion: 'DONE', composite: 'SKIPPED', approval: 'WAITING_HUMAN' });
    expect(r.providers['mock-local']!.submitCount('MOTION_TRANSFER')).toBeGreaterThan(0);
    const p2 = await createAndRun(r, req('entertainment_dance_audio'), 'k-audio');
    expect(p2.state).toBe('REVIEW_REQUIRED');
    expect(p2.request.schemaVersion).toBe('2.1');
  });

  it('stages an earlier keyframe by hash through a fresh adapter and database client', async () => {
    const p = await pgRig(t).studio.createProject(DEMO.operator, req('own_product'));
    const root = await mkdtemp(join(tmpdir(), 'acs-restart-artifact-'));
    const artifacts = join(root, 'artifacts'), staging = join(root, 'staging');
    const worker = new FakeWorker({ token: 'test-service-token', models: MODELS, artifactDir: artifacts, stagingDir: staging });
    try {
      const url = await worker.start();
      const bytes = Buffer.from('persisted PNG fixture');
      const sha256 = sha256Hex(bytes);
      const uri = 'acs-local://jobs/worker-keyframe/image.png';
      await mkdir(join(artifacts, 'jobs', 'worker-keyframe'), { recursive: true });
      await writeFile(join(artifacts, 'jobs', 'worker-keyframe', 'image.png'), bytes);
      await t.db.generationJob.create({
        data: { workspaceId: DEMO.operator.workspaceId, projectId: p.id, nodeKey: 'generate',
          capability: 'IMAGE_GENERATE', state: 'SUCCEEDED', logicalKey: randomUUID(), inputHash: sha256,
          artifactJson: { uri, sha256, modelKey: 'local-image' } },
      });
      const resolveInput = prismaInputResolver(t.client(), t.blobs, artifacts);
      expect(await resolveInput(sha256, randomUUID())).toBeUndefined();
      const fresh = new LocalWorkerProvider({
        client: new LocalWorkerClient({ baseUrl: url, token: 'test-service-token' }),
        stagingDir: staging, artifactDir: artifacts, resolveInput,
      });
      await fresh.submit({
        jobId: randomUUID(), attemptId: randomUUID(), workspaceId: DEMO.operator.workspaceId,
        capability: 'IMAGE_TO_VIDEO', modelKey: 'ltx25.mlx.q4', inputAssetIds: [sha256],
        durationSec: 3, width: 480, height: 848, options: {},
      });
      expect(worker.jobRequests()[0]?.inputs).toEqual([{ assetId: sha256, role: 'keyframe', sha256 }]);
    } finally {
      await worker.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('restart: a second process continues from the database (approve → admin authorization → mock publish)', async () => {
    const a = pgRig(t);
    const p = await createAndRun(a, req('own_product'));

    const b = pgRig(t, { withPublisher: true }); // different client, providers and queue: nothing shared but PostgreSQL
    expect((await b.studio.getProject(DEMO.operator, p.id)).state).toBe('REVIEW_REQUIRED');
    const approval = await b.studio.approveRender(DEMO.owner, p.id, { reviewId: (await completeReview(b.studio, DEMO.owner, p.id)).id, renderId: p.renderId!, channelIds: [ID.ch_youtube, ID.ch_instagram] });
    // Approval alone never publishes: the OWNER's PUBLIC_PUBLISH authorization is still required.
    expect(await fail(() => b.studio.requestPublish(DEMO.operator, p.id))).toBe('APPROVAL_REQUIRED:PUBLIC_PUBLISH');
    expect(await fail(() => b.studio.grantAuthorization(DEMO.operator, { projectId: p.id, kind: 'PUBLIC_PUBLISH' }))).toBe('FORBIDDEN:');
    expect(b.publisher.calls).toHaveLength(0);

    const c = pgRig(t, { withPublisher: true });
    await c.studio.grantAuthorization(DEMO.owner, { projectId: p.id, kind: 'PUBLIC_PUBLISH' });
    c.publisher.failChannels.add(ID.ch_instagram);
    expect((await c.studio.requestPublish(DEMO.operator, p.id)).state).toBe('PARTIALLY_PUBLISHED');

    // Yet another process retries: the channel that already succeeded is not posted to again (A27).
    const d = pgRig(t, { withPublisher: true });
    expect((await d.studio.requestPublish(DEMO.operator, p.id)).state).toBe('PUBLISHED');
    expect(d.publisher.calls.map((x) => x.channelId)).toEqual([ID.ch_instagram]);

    const jobs = await t.db.publishJob.findMany({ where: { render: { projectId: p.id } }, orderBy: { createdAt: 'asc' } });
    expect(jobs.map((j) => [j.state, j.approvalId, j.bindingHash, j.externalPostId !== null])).toEqual([['PUBLISHED', approval.id, approval.bindingHash, true], ['PUBLISHED', approval.id, approval.bindingHash, true]]);
    expect((await t.db.project.findUniqueOrThrow({ where: { id: p.id } })).approvedRenderId).toBe(p.renderId);
  });

  it('two projects with byte-identical renders each publish to the same channel (idempotency key is per render)', async () => {
    const a = pgRig(t, { withPublisher: true });
    const ps = [await createAndRun(a, req('own_product')), await createAndRun(a, req('own_product'))];
    // Mock renders with the same edit spec share one file (ACS_MOCK_RENDER_VIDEO); the rig's placeholders differ, so
    // give the second render the first one's bytes.
    await t.db.$executeRaw`UPDATE renders SET manifest_json = jsonb_set(manifest_json, '{output}', (SELECT manifest_json->'output' FROM renders WHERE id = ${ps[0]!.renderId!}::uuid)), output_sha256 = (SELECT output_sha256 FROM renders WHERE id = ${ps[0]!.renderId!}::uuid) WHERE id = ${ps[1]!.renderId!}::uuid`;
    const shas = await t.db.render.findMany({ where: { id: { in: ps.map((p) => p.renderId!) } }, select: { outputSha256: true } });
    expect(new Set(shas.map((x) => x.outputSha256)).size).toBe(1);
    for (const p of ps) {
      await a.studio.approveRender(DEMO.owner, p.id, { reviewId: (await completeReview(a.studio, DEMO.owner, p.id)).id, renderId: p.renderId!, channelIds: [ID.ch_youtube] });
      await a.studio.grantAuthorization(DEMO.owner, { projectId: p.id, kind: 'PUBLIC_PUBLISH' });
      expect((await a.studio.requestPublish(DEMO.operator, p.id)).state).toBe('PUBLISHED');
    }
    expect(a.publisher.calls.filter((x) => x.channelId === ID.ch_youtube)).toHaveLength(2);
  });

  it('a process that stops between nodes loses nothing: another process finishes without repeating a provider call', async () => {
    const queue = new InMemoryQueue();
    const a = pgRig(t, { queue });
    const p = await a.studio.createProject(DEMO.operator, req('own_product'));
    await a.studio.runProject(DEMO.operator, p.id, 'k');
    for (let i = 0; i < 9; i++) await a.studio.handleJob(queue.pending.shift()!); // ...then process A is gone
    const mid = await t.db.project.findUniqueOrThrow({ where: { id: p.id } });
    expect(mid.state).toBe('GENERATING');

    const b = pgRig(t, { queue });
    await b.studio.drain();
    expect((await b.studio.getProject(DEMO.operator, p.id)).state).toBe('REVIEW_REQUIRED');
    expect(a.submits() + b.submits()).toBe(11);
    expect(await t.db.generationJob.count({ where: { projectId: p.id } })).toBe(11);
  });

  it('crash while a provider call is in flight: lease blocks a second worker, then SUBMIT_UNKNOWN — never an automatic resubmit', async () => {
    const queue = new InMemoryQueue();
    // Process A hangs inside the first image generation and never comes back.
    let markBlocked!: () => void;
    const blocked = new Promise<'blocked'>((resolve) => { markBlocked = () => resolve('blocked'); });
    const a = pgRig(t, { queue, leaseMs: 1500, wrap: (ps) => {
      const real = ps['mock-local']!;
      const orig = real.result.bind(real);
      real.result = (task) => {
        if (real.submitCount('IMAGE_GENERATE') === 0) return orig(task);
        markBlocked();
        return new Promise(() => {});
      };
    } });
    const p = await a.studio.createProject(DEMO.operator, req('own_product'));
    await a.studio.runProject(DEMO.operator, p.id, 'k');
    let stuck: ReturnType<InMemoryQueue['pending']['shift']>;
    for (;;) {
      const job = queue.pending.shift()!;
      const result = await Promise.race([a.studio.handleJob(job).then(() => 'done' as const), blocked]);
      if (result === 'blocked') { stuck = job; break; }
    }
    const inFlight = await t.db.generationAttempt.findMany({ where: { job: { projectId: p.id }, state: 'RUNNING' } });
    expect(inFlight).toHaveLength(1); // recorded durably BEFORE the result came back
    const reserved = await t.db.costLedger.count({ where: { attemptId: inFlight[0]!.id, type: 'RESERVE' } });
    expect(reserved).toBe(1);

    const b = pgRig(t, { queue, leaseMs: 1500 });
    expect(await fail(() => b.studio.handleJob(stuck!))).toBe('CONFLICT:PROJECT_BUSY'); // A still holds the lease
    await new Promise((res) => setTimeout(res, 1600));
    // Lease expired → B takes over. The attempt is RUNNING with an external id, so B asks its provider about that task
    // (P1-POLL resume); B's provider has never heard of it → outcome unknown, nothing is submitted.
    await b.studio.handleJob(stuck!);
    const after = await b.studio.getProject(DEMO.operator, p.id);
    expect([after.state, after.stateReasons]).toEqual(['SUBMIT_UNKNOWN', [`attempt:${inFlight[0]!.id}`]]);
    expect(b.submits()).toBe(0);

    // Operator confirms on the provider side that nothing was accepted → reservation released, run continues.
    await b.studio.reconcileSubmit(DEMO.operator, p.id, { attemptId: inFlight[0]!.id, outcome: 'NOT_ACCEPTED' });
    await b.studio.drain();
    expect((await b.studio.getProject(DEMO.operator, p.id)).state).toBe('REVIEW_REQUIRED');
    expect((await t.db.generationAttempt.findUniqueOrThrow({ where: { id: inFlight[0]!.id } })).state).toBe('NOT_ACCEPTED');
    expect(await t.db.costLedger.count({ where: { attemptId: inFlight[0]!.id, type: 'RELEASE' } })).toBe(1);
  }, 30_000);

  it('T03/A18: truly parallel reservations from separate connections cannot jointly exceed the cap', async () => {
    const r = pgRig(t);
    const p = await r.studio.createProject(DEMO.operator, req('own_product'));
    const at = new Date().toISOString();
    const reserve = async (i: number) => {
      const u = await pgRig(t).persistence.open({ workspaceId: DEMO.workspaceId, projectId: p.id });
      await u.ledger!.reserve({ eventKey: `reserve:parallel-${p.id}-${i}`, workspaceId: DEMO.workspaceId, projectId: p.id, attemptId: null, type: 'RESERVE', amountKrw: 3000, providerMicrosUsd: null, fxUsdKrw: 1450, at }, 15000);
    };
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => reserve(i)));
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(5);
    expect(results.filter((x) => x.status === 'rejected').every((x) => (x as PromiseRejectedResult).reason.code === 'BUDGET')).toBe(true);
    expect((await r.studio.costs(DEMO.operator, p.id)).committedKrw).toBe(15000);
    // Replaying an event key is a no-op, and the ledger is append-only at the database level.
    await reserve(results.findIndex((x) => x.status === 'fulfilled')); // replay one that was recorded
    expect((await r.studio.costs(DEMO.operator, p.id)).committedKrw).toBe(15000);
    await expect(t.db.$executeRaw`UPDATE cost_ledger SET amount_krw = 0 WHERE project_id = ${p.id}::uuid`).rejects.toThrow();
  });

  it('optimistic lock: of two units that loaded the same version only one commits', async () => {
    const r = pgRig(t);
    const p = await r.studio.createProject(DEMO.operator, req('entertainment_dance'));
    const scope = { workspaceId: DEMO.workspaceId, projectId: p.id };
    const [u1, u2] = [await r.persistence.open(scope), await pgRig(t).persistence.open(scope)];
    u1.store.projects.get(p.id)!.caption = 'first';
    u2.store.projects.get(p.id)!.caption = 'second';
    await u1.commit();
    expect(await fail(() => u2.commit())).toBe('CONFLICT:VERSION_CONFLICT');
    const fresh = await r.studio.getProject(DEMO.operator, p.id);
    expect([fresh.caption, fresh.version]).toEqual(['first', 2]);
  });

  it('T02: the same Idempotency-Key sent to another process does not start a second run', async () => {
    const a = pgRig(t), b = pgRig(t);
    const p = await a.studio.createProject(DEMO.operator, req('entertainment_dance'));
    expect(await a.studio.runProject(DEMO.operator, p.id, 'same')).toMatchObject({ duplicate: false });
    expect(await b.studio.runProject(DEMO.operator, p.id, 'same')).toMatchObject({ duplicate: true });
    expect(await fail(() => b.studio.runProject(DEMO.operator, p.id, 'other'))).toBe('CONFLICT:');
    expect(await t.db.outboxEvent.count({ where: { payload: { path: ['projectId'], equals: p.id } } })).toBe(1);
    await a.studio.drain();
  });

  it('A07/T12: tenancy and malformed IDs — nothing leaks, nothing crashes, denials are audited', async () => {
    const r = pgRig(t);
    const p = await r.studio.createProject(DEMO.operator, req('entertainment_dance'));
    expect(await fail(() => r.studio.getProject(DEMO.outsider, p.id))).toBe('NOT_FOUND:');
    expect(await fail(() => r.studio.getProject(DEMO.operator, 'not-a-uuid'))).toBe('NOT_FOUND:');
    expect(await fail(() => r.studio.getProject({ userId: 'x', workspaceId: 'ws_demo' }, p.id))).toBe('NOT_FOUND:');
    expect(await fail(() => r.studio.createProject(DEMO.viewer, req('entertainment_dance')))).toBe('FORBIDDEN:');
    expect(await fail(() => r.studio.createProject(DEMO.operator, req('entertainment_dance', (x) => (x.input.characterAssetId = 'char_other'))))).toBe('NOT_FOUND:');
    expect(await fail(() => r.studio.createProject(DEMO.operator, example('entertainment_dance')))).toBe('NOT_FOUND:'); // readable fixture IDs are not UUIDs
    expect(await fail(() => r.studio.createProject(DEMO.operator, req('own_product', (x) => (x.autoPublish = true))))).toBe('VALIDATION:');
    expect(await t.db.auditEvent.count({ where: { workspaceId: DEMO.outsider.workspaceId, action: 'access.denied', entityId: p.id } })).toBe(1);
    expect(await t.db.project.count({ where: { workspaceId: DEMO.outsider.workspaceId } })).toBe(0);
  });

  it('A09/T08: caption edit and scene regeneration revoke the stored approval', async () => {
    const a = pgRig(t);
    const p = await createAndRun(a, req('own_product'));
    const ap1 = await a.studio.approveRender(DEMO.owner, p.id, { reviewId: (await completeReview(a.studio, DEMO.owner, p.id)).id, renderId: p.renderId!, channelIds: [ID.ch_youtube] });
    const b = pgRig(t);
    await b.studio.updateCaption(DEMO.operator, p.id, 'changed after approval');
    const row1 = await t.db.approval.findUniqueOrThrow({ where: { id: ap1.id } });
    expect([row1.revokeReason, row1.revokedAt !== null]).toEqual(['CAPTION_CHANGED', true]);
    expect((await b.studio.getProject(DEMO.operator, p.id)).state).toBe('REVIEW_REQUIRED');

    const ap2 = await b.studio.approveRender(DEMO.owner, p.id, { reviewId: (await completeReview(b.studio, DEMO.owner, p.id)).id, renderId: p.renderId!, channelIds: [ID.ch_youtube] });
    await b.studio.regenerateScene(DEMO.operator, p.id, 's1');
    await b.studio.drain();
    const after = await b.studio.getProject(DEMO.operator, p.id);
    expect([after.state, after.scenes.s1!.generationNo, after.approvedRenderId]).toEqual(['REVIEW_REQUIRED', p.scenes.s1!.generationNo + 1, undefined]);
    expect(after.renderId).not.toBe(p.renderId);
    expect((await t.db.approval.findUniqueOrThrow({ where: { id: ap2.id } })).revokeReason).toBe('SCENE_REGENERATED');
    expect(await t.db.render.count({ where: { projectId: p.id } })).toBe(2);
  });

  it('ADR-0006: a paid model is not called without a stored OWNER authorization; one granted in another process is honored', async () => {
    const paidOpts = { paidCloud: true, paidEnabled: true, disable: ['mock.cloud'] };
    const a = pgRig(t, paidOpts);
    const p = await createAndRun(a, req('own_product', (x) => (x.executionMode = 'CLOUD_ONLY')));
    expect([p.state, p.stateReasons[0]]).toEqual(['BLOCKED_POLICY', 'APPROVAL_REQUIRED:PAID_API_CALL']);
    expect(a.providers['mock-cloud-paid']!.submitCount()).toBe(0);
    expect(await t.db.costLedger.count({ where: { projectId: p.id } })).toBe(0);

    const admin = pgRig(t, paidOpts);
    await admin.studio.grantAuthorization(DEMO.owner, { projectId: p.id, kind: 'PAID_API_CALL', maxAmountKrw: 15000 });
    const b = pgRig(t, paidOpts);
    await b.studio.runProject(DEMO.operator, p.id, 'k2'); await b.studio.drain();
    const done = await b.studio.getProject(DEMO.operator, p.id);
    expect(done.state).toBe('REVIEW_REQUIRED');
    const c = await b.studio.costs(DEMO.operator, p.id);
    expect(c.settledKrw).toBeGreaterThan(0);
    expect(c.committedKrw).toBe(c.settledKrw);
    expect(c.settledKrw).toBeLessThanOrEqual(15000);
    const auth = await t.db.adminAuthorization.findFirstOrThrow({ where: { projectId: p.id } });
    expect([auth.kind, auth.maxAmountKrw, auth.approvedById]).toEqual(['PAID_API_CALL', 15000, DEMO.owner.userId]);
  });
});
