import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DomainError } from '@acs/contracts';
import type { QueueJob } from '@acs/orchestrator';
import { createStudio } from '../../api/src/studio.factory';
import { BullMqQueue, type QueueTuning, startWorker } from '../src/bullmq-queue';

const REDIS = process.env.REDIS_URL;
const examples = JSON.parse(readFileSync(resolve(__dirname, '../../../project.examples.json'), 'utf8'));
const op = { userId: 'user_operator', workspaceId: 'ws_demo' };

/** Runs only when REDIS_URL is set (compose.dev.yaml redis). Proves the same engine works over real BullMQ delivery. */
describe.skipIf(!REDIS)('BullMQ delivery (real Redis)', () => {
  const url = new URL(REDIS ?? 'redis://127.0.0.1:6379');
  const connection = { host: url.hostname, port: Number(url.port || 6379), maxRetriesPerRequest: null };
  const name = `acs-test-${Date.now()}`;
  const queue = new BullMqQueue(connection, name);
  const studio = createStudio({ ACS_ALLOW_MOCK_PROVIDERS: 'true', ACS_SEED_DEMO: 'true' }, queue);
  const worker = startWorker(connection, (job) => studio.handleJob(job), name);
  afterAll(async () => { await worker.close(); await queue.queue.obliterate({ force: true }); await queue.close(); });

  const until = async (cond: () => boolean) => { for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 25)); };

  it('ad and dance projects reach REVIEW_REQUIRED through queued jobs, one DAG node per job', async () => {
    const ad = await studio.createProject(op, examples.own_product);
    const dance = await studio.createProject(op, examples.entertainment_dance);
    await studio.runProject(op, ad.id, 'bull-ad');
    await studio.runProject(op, dance.id, 'bull-dance');
    await until(() => ad.state === 'REVIEW_REQUIRED' && dance.state === 'REVIEW_REQUIRED');
    expect([ad.state, dance.state]).toEqual(['REVIEW_REQUIRED', 'REVIEW_REQUIRED']);
    const counts = await queue.queue.getJobCounts('completed', 'failed');
    expect(counts.failed).toBe(0);
    expect(counts.completed).toBeGreaterThanOrEqual(26);
    expect(studio.localGpu.maxObserved).toBe(1);
  });

  /** A throwaway queue + worker with the given handler; cleaned up with the suite. */
  const closers: (() => Promise<unknown>)[] = [];
  afterAll(async () => { for (const c of closers) await c(); });
  const lane = (label: string, tuning: Partial<QueueTuning>, handle: (job: QueueJob) => Promise<void>) => {
    const laneName = `${name}-${label}`;
    const q = new BullMqQueue(connection, laneName, tuning);
    const w = startWorker(connection, handle, laneName, tuning);
    closers.push(async () => { await w.close(); await q.queue.obliterate({ force: true }); await q.close(); });
    return q;
  };
  const advance = (projectId: string): QueueJob => ({ name: 'project.advance', workspaceId: 'ws', projectId, dedupeId: `evt-${projectId}` });
  const state = async (q: BullMqQueue, projectId: string) => { const j = await q.queue.getJob(`evt-${projectId}`); return j ? await j.getState() : 'missing'; };
  const settle = async (q: BullMqQueue, projectId: string) => { for (let i = 0; i < 400 && !['completed', 'failed'].includes(await state(q, projectId)); i++) await new Promise((r) => setTimeout(r, 25)); };

  it('a node that waits on a provider far longer than the job lock is not stalled and is delivered exactly once', async () => {
    let deliveries = 0;
    // Lock 400 ms, stalled check every 200 ms; the "node" awaits (as the poll loop does) for 1.5 s = several lock lifetimes.
    const q = lane('long', { lockDurationMs: 400, stalledIntervalMs: 200 }, async () => { deliveries += 1; await new Promise((r) => setTimeout(r, 1500)); });
    await q.enqueue(advance('long-node'));
    await settle(q, 'long-node');
    await new Promise((r) => setTimeout(r, 500)); // room for a (wrong) second delivery to show up
    const job = (await q.queue.getJob('evt-long-node'))!;
    expect([await job.getState(), deliveries, job.stalledCounter, job.attemptsMade]).toEqual(['completed', 1, 0, 1]);
  });

  it('PROJECT_BUSY / LEASE_LOST are retried with the capped backoff until the project is free; a refusal is not retried', async () => {
    const seen: Record<string, number> = {};
    const q = lane('retry', { retryBaseMs: 20, retryCapMs: 60, retryWindowMs: 2000 }, async (job) => {
      const n = (seen[job.projectId] = (seen[job.projectId] ?? 0) + 1);
      if (job.projectId === 'gone') throw new DomainError('NOT_FOUND', 'Project not found');
      // More deliveries than the old fixed "attempts: 5" allowed.
      if (n <= 7) throw new DomainError('CONFLICT', 'held by another worker', [], n % 2 ? 'PROJECT_BUSY' : 'LEASE_LOST');
    });
    await q.enqueue(advance('busy'));
    await q.enqueue(advance('gone'));
    await settle(q, 'busy'); await settle(q, 'gone');
    expect([await state(q, 'busy'), seen.busy]).toEqual(['completed', 8]);
    const gone = (await q.queue.getJob('evt-gone'))!;
    expect([await gone.getState(), seen.gone, gone.failedReason]).toEqual(['failed', 1, 'Project not found']);
    expect((await q.queue.getJob('evt-busy'))!.opts).toMatchObject({ attempts: 36, backoff: { type: 'acs-capped-exponential' } });
  });
});
