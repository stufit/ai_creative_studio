import { createStudioFromEnv } from '../../api/src/studio.factory';
import { BullMqQueue, redisConnection, startWorker } from './bullmq-queue';
import { startTrendJob } from './trend-job';

/**
 * Worker process. With ACS_STORE=prisma the API and any number of workers share state through PostgreSQL.
 * Without it the store is in-memory and only this process can see the projects it created (local experiments).
 */
async function main(): Promise<void> {
  const connection = redisConnection(), name = process.env.ACS_QUEUE_NAME;
  const queue = new BullMqQueue(connection, name);
  const { studio, db, close } = await createStudioFromEnv(process.env, queue);
  const worker = startWorker(connection, (job) => studio.handleJob(job), name);
  // Most "failures" here are deliveries refused because another worker holds the project; they are retried (see QueueTuning).
  worker.on('failed', (job, err) => console.error('[worker] job failed', job?.id, `attempt ${job?.attemptsMade ?? '?'}/${job?.opts.attempts ?? '?'}`, err.message));
  // Daily trend collection (ADR-0014): its own queue and repeatable job; off unless ACS_TREND_COLLECT=on.
  const stopTrend = await startTrendJob(connection, db);
  // Outbox rows written by a process that died before relaying them are picked up here.
  const relay = setInterval(() => { studio.relayOutbox().catch((e) => console.error('[worker] outbox relay failed', (e as Error).message)); }, 2000);
  // A node may be minutes into waiting on a provider. interrupt() makes it stop polling now (attempt stays RUNNING, lease is
  // released), so close() returns promptly and the retried job resumes the same provider task on whichever worker is up.
  const stop = async () => { clearInterval(relay); studio.interrupt(); await stopTrend?.(); await worker.close(); await queue.close(); await close(); process.exit(0); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  console.log('[worker] listening | store:', studio.durable ? 'postgresql' : 'in-memory');
}
void main();
