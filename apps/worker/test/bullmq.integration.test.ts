import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createStudio } from '../../api/src/studio.factory';
import { BullMqQueue, startWorker } from '../src/bullmq-queue';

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
});
