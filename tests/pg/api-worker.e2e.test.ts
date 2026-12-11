import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_DB as DEMO, toDemoDbRequest } from '@acs/persistence';
import { BullMqQueue, startWorker } from '../../apps/worker/src/bullmq-queue';
import { example } from '../e2e/helpers';
import { ADMIN_URL, type TestDb, createTestDb, pgRig } from './helpers';

const REDIS = process.env.REDIS_URL;

/**
 * The deployment shape: an API process that only accepts requests and a separate worker process that does the work.
 * They share nothing but PostgreSQL (state) and Redis (delivery). Needs DATABASE_URL and REDIS_URL.
 */
describe.skipIf(!ADMIN_URL || !REDIS)('API process + worker process over BullMQ and PostgreSQL', () => {
  const url = new URL(REDIS ?? 'redis://127.0.0.1:6379');
  const connection = { host: url.hostname, port: Number(url.port || 6379), maxRetriesPerRequest: null };
  const name = `acs-pg-test-${Date.now()}`;
  let t: TestDb;
  const closers: (() => Promise<unknown>)[] = [];
  beforeAll(async () => { t = await createTestDb(); }, 120_000);
  afterAll(async () => { for (const c of closers) await c(); await t?.drop(); });

  it('the API never executes a node; two workers finish both projects without a duplicate provider call', async () => {
    const apiQueue = new BullMqQueue(connection, name);
    const api = pgRig(t, { queue: apiQueue });
    const workers = [1, 2].map(() => {
      const q = new BullMqQueue(connection, name);
      const rig = pgRig(t, { queue: q });
      const w = startWorker(connection, (job) => rig.studio.handleJob(job), name);
      closers.push(() => w.close(), () => q.close());
      return rig;
    });
    closers.push(async () => { await apiQueue.queue.obliterate({ force: true }); await apiQueue.close(); });

    const ad = await api.studio.createProject(DEMO.operator, toDemoDbRequest(example('own_product')));
    const dance = await api.studio.createProject(DEMO.operator, toDemoDbRequest(example('entertainment_dance')));
    await api.studio.runProject(DEMO.operator, ad.id, 'bull-ad');
    await api.studio.runProject(DEMO.operator, dance.id, 'bull-dance');

    const states = async () => (await t.db.project.findMany({ where: { id: { in: [ad.id, dance.id] } }, orderBy: { createdAt: 'asc' } })).map((p) => p.state);
    for (let i = 0; i < 600 && (await states()).some((s) => s !== 'REVIEW_REQUIRED'); i++) await new Promise((r) => setTimeout(r, 50));
    expect(await states()).toEqual(['REVIEW_REQUIRED', 'REVIEW_REQUIRED']);

    expect(api.submits()).toBe(0);
    const jobs = await t.db.generationJob.count({ where: { projectId: { in: [ad.id, dance.id] } } });
    const attempts = await t.db.generationAttempt.count({ where: { job: { projectId: { in: [ad.id, dance.id] } } } });
    // One provider call per logical job, no matter which worker picked it up.
    expect(workers[0]!.submits() + workers[1]!.submits()).toBe(jobs);
    expect(attempts).toBe(jobs);
    expect(await t.db.generationAttempt.count({ where: { state: { not: 'SUCCEEDED' } } })).toBe(0);
    expect(await t.db.project.count({ where: { leaseOwner: { not: null } } })).toBe(0);
    expect((await apiQueue.queue.getJobCounts('failed')).failed).toBe(0);
  }, 60_000);
});
