import { resolve } from 'node:path';
import { createPrismaClient } from '@acs/db';
import { InMemoryStore, Studio, type JobQueue, type Persistence, seedDemo } from '@acs/orchestrator';
import { LocalAssetStore, PrismaPersistence, seedDemoDatabase } from '@acs/persistence';
import { createMockProviders, loadRegistryFile, mockRegistryEntries } from '@acs/providers';
import { loadTemplateFile } from '@acs/workflows';

export const STUDIO = Symbol('STUDIO');
const ROOT = resolve(__dirname, '../../..');

/**
 * Wiring: registry snapshot + mock providers only, no publisher.
 * ACS_ALLOW_PAID_PROVIDERS is read but no paid adapter is registered, so it cannot enable a paid call yet.
 * Without `persistence` the store is in-memory (single process); with it, state lives in PostgreSQL.
 */
export function createStudio(env: NodeJS.ProcessEnv = process.env, queue?: JobQueue, persistence?: Persistence): Studio {
  const now = () => new Date();
  const allowMock = env.ACS_ALLOW_MOCK_PROVIDERS === 'true';
  const registry = loadRegistryFile(env.ACS_MODEL_REGISTRY ?? resolve(ROOT, 'model-registry.example.json'), allowMock ? mockRegistryEntries(now()) : []);
  let store: InMemoryStore | undefined;
  if (!persistence) {
    store = new InMemoryStore();
    if (env.ACS_SEED_DEMO === 'true') seedDemo(store, now());
  }
  return new Studio({
    registry, providers: allowMock ? createMockProviders() : {}, store, persistence, queue, now,
    template: loadTemplateFile(env.ACS_WORKFLOW_TEMPLATE ?? resolve(ROOT, 'workflow-template.example.json')),
    paidProvidersEnabled: env.ACS_ALLOW_PAID_PROVIDERS === 'true',
  });
}

/**
 * ACS_STORE=prisma → PostgreSQL (DATABASE_URL) + local asset directory (ACS_ASSET_DIR); anything else → in-memory.
 * ACS_QUEUE=bullmq (with ACS_STORE=prisma) makes the API enqueue to Redis instead of running nodes inline.
 * ACS_SEED_DEMO=true inserts the fictional demo fixtures once (never in production data).
 */
export async function createStudioFromEnv(env: NodeJS.ProcessEnv = process.env, queue?: JobQueue): Promise<{ studio: Studio; close: () => Promise<void> }> {
  if (env.ACS_STORE !== 'prisma') return { studio: createStudio(env, queue), close: async () => {} };
  if (!queue && env.ACS_QUEUE === 'bullmq') {
    // API as a pure producer: jobs go to Redis and a separate worker process executes them.
    const { BullMqQueue, redisConnection } = await import('../../worker/src/bullmq-queue');
    queue = new BullMqQueue(redisConnection(env), env.ACS_QUEUE_NAME);
  }
  const db = createPrismaClient(env.DATABASE_URL);
  const blobs = new LocalAssetStore(env.ACS_ASSET_DIR ?? resolve(ROOT, '.data/assets'));
  if (env.ACS_SEED_DEMO === 'true') await seedDemoDatabase(db, blobs);
  return { studio: createStudio(env, queue, new PrismaPersistence(db, { blobs })), close: () => db.$disconnect() };
}
