import { createStudioFromEnv } from '../../api/src/studio.factory';
import { BullMqQueue, redisConnection, startWorker } from './bullmq-queue';

/**
 * Worker process. With ACS_STORE=prisma the API and any number of workers share state through PostgreSQL.
 * Without it the store is in-memory and only this process can see the projects it created (local experiments).
 */
async function main(): Promise<void> {
  const connection = redisConnection(), name = process.env.ACS_QUEUE_NAME;
  const queue = new BullMqQueue(connection, name);
  const { studio, close } = await createStudioFromEnv(process.env, queue);
  const worker = startWorker(connection, (job) => studio.handleJob(job), name);
  worker.on('failed', (job, err) => console.error('[worker] job failed', job?.id, err.message));
  // Outbox rows written by a process that died before relaying them are picked up here.
  const relay = setInterval(() => { studio.relayOutbox().catch((e) => console.error('[worker] outbox relay failed', (e as Error).message)); }, 2000);
  const stop = async () => { clearInterval(relay); await worker.close(); await queue.close(); await close(); process.exit(0); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  console.log('[worker] listening | store:', studio.durable ? 'postgresql' : 'in-memory');
}
void main();
