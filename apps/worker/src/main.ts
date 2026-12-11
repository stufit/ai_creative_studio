import { createStudio } from '../../api/src/studio.factory';
import { BullMqQueue, startWorker } from './bullmq-queue';

/**
 * Phase-1 worker. NOTE: the store is still in-memory, so API and worker only share state when they run in one process
 * (this file does that for local dev). Separate processes need the Prisma repositories (task P1-DB-REPO).
 */
const url = new URL(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379');
const connection = { host: url.hostname, port: Number(url.port || 6379), maxRetriesPerRequest: null };
const queue = new BullMqQueue(connection);
const studio = createStudio(process.env, queue);
const worker = startWorker(connection, (job) => studio.handleJob(job));
worker.on('failed', (job, err) => console.error('[worker] job failed', job?.id, err.message));
console.log('[worker] listening on', url.host);
export { studio };
