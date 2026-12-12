import { resolve } from 'node:path';
import type { GenerationProvider } from '@acs/contracts';
import { type PrismaClient, createPrismaClient } from '@acs/db';
import { InMemoryStore, Studio, type JobQueue, type Persistence, seedDemo } from '@acs/orchestrator';
import { type AssetBlobStore, LocalAssetStore, PrismaPersistence, seedDemoDatabase } from '@acs/persistence';
import {
  LocalWorkerClient, LocalWorkerProvider, type ModelEntry, type ResolveInput, createMockProviders, extForInput, loadRegistryFile,
  localWorkerDirs, localWorkerRegistryEntries, mockRegistryEntries, withLocalWorkerEntries,
} from '@acs/providers';
import { loadTemplateFile } from '@acs/workflows';

export const STUDIO = Symbol('STUDIO');
const ROOT = resolve(__dirname, '../../..');

/** Local Inference Worker wiring (services/local-inference/PROTOCOL.md §6). Present only when the worker answered at startup. */
export interface LocalInference {
  provider: LocalWorkerProvider;
  /** Registry rows built from the worker inventory; routed ahead of mock entries. */
  entries: ModelEntry[];
  /** Late binding: the asset source (in-memory store or PostgreSQL + blob store) is created after the provider. */
  setResolveInput(resolve: ResolveInput): void;
}

/**
 * Opt-in: nothing happens unless ACS_LOCAL_INFERENCE_URL is set (loopback only).
 * ACS_LOCAL_INFERENCE_TOKEN is the service token; ACS_LOCAL_ARTIFACT_DIR / ACS_LOCAL_STAGING_DIR default to
 * $ACS_LOCAL_HOME/artifacts and $ACS_LOCAL_HOME/staging/inputs (ACS_LOCAL_HOME defaults to ~/AIStudio);
 * ACS_LOCAL_PROFILE_ALLOWLIST is a comma-separated list of profile keys allowed to run before their smoke test passed.
 * An unreachable or misconfigured worker never stops the API: it is logged and no local profile is registered.
 */
export async function loadLocalInference(env: NodeJS.ProcessEnv = process.env): Promise<LocalInference | undefined> {
  const url = env.ACS_LOCAL_INFERENCE_URL;
  if (!url) return undefined;
  try {
    const client = new LocalWorkerClient({ baseUrl: url, token: env.ACS_LOCAL_INFERENCE_TOKEN });
    const models = await client.models();
    const { artifactDir, stagingDir } = localWorkerDirs(env);
    let resolveInput: ResolveInput | undefined;
    const provider = new LocalWorkerProvider({
      client, models, artifactDir, stagingDir,
      resolveInput: async (assetId, workspaceId) => resolveInput?.(assetId, workspaceId),
    });
    const allowList = (env.ACS_LOCAL_PROFILE_ALLOWLIST ?? '').split(',').map((k) => k.trim()).filter(Boolean);
    const entries = localWorkerRegistryEntries(models, { allowList });
    console.info(`[local-inference] ${client.baseUrl}: ${models.length} installed profile(s), ${entries.filter((e) => e.enabled).length} runnable`);
    return { provider, entries, setResolveInput: (r) => { resolveInput = r; } };
  } catch (e) {
    console.warn(`[local-inference] worker unavailable, continuing without local profiles: ${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;

/** Inputs from the in-memory store: assets are looked up by ID (or content hash) inside the caller's workspace only. */
function memoryInputResolver(store: InMemoryStore): ResolveInput {
  return async (assetId, workspaceId) => {
    const a = store.assets.get(assetId) ?? (SHA256.test(assetId) ? [...store.assets.values()].find((x) => x.workspaceId === workspaceId && x.sha256 === assetId) : undefined);
    const ext = a && extForInput(a.mime);
    if (!a || a.workspaceId !== workspaceId || !ext || a.bytes.length === 0) return undefined;
    return { bytes: a.bytes, sha256: a.sha256, ext };
  };
}

/** Inputs from PostgreSQL (`assets` row scoped by workspace) + the blob store that holds the bytes. */
function prismaInputResolver(db: PrismaClient, blobs: AssetBlobStore): ResolveInput {
  return async (assetId, workspaceId) => {
    if (!UUID.test(workspaceId)) return undefined;
    const row = UUID.test(assetId) ? await db.asset.findFirst({ where: { id: assetId, workspaceId } })
      : SHA256.test(assetId) ? await db.asset.findFirst({ where: { workspaceId, sha256: assetId } }) : null;
    const ext = row && extForInput(row.mime, row.key);
    const bytes = row && ext ? await blobs.read(row.key) : undefined;
    return row && ext && bytes ? { bytes, sha256: row.sha256, ext } : undefined;
  };
}

/**
 * Wiring: registry snapshot + mock providers, plus the Local Inference Worker when `local` is given. No publisher.
 * ACS_ALLOW_PAID_PROVIDERS is read but no paid adapter is registered, so it cannot enable a paid call yet.
 * Without `persistence` the store is in-memory (single process); with it, state lives in PostgreSQL.
 */
export function createStudio(env: NodeJS.ProcessEnv = process.env, queue?: JobQueue, persistence?: Persistence, local?: LocalInference): Studio {
  const now = () => new Date();
  const allowMock = env.ACS_ALLOW_MOCK_PROVIDERS === 'true';
  let registry = loadRegistryFile(env.ACS_MODEL_REGISTRY ?? resolve(ROOT, 'model-registry.example.json'), allowMock ? mockRegistryEntries(now()) : []);
  const providers: Record<string, GenerationProvider> = allowMock ? createMockProviders() : {};
  let store: InMemoryStore | undefined;
  if (!persistence) {
    store = new InMemoryStore();
    if (env.ACS_SEED_DEMO === 'true') seedDemo(store, now());
  }
  if (local) {
    try {
      registry = withLocalWorkerEntries(registry, local.entries);
      providers[local.provider.key] = local.provider;
      if (store) local.setResolveInput(memoryInputResolver(store));
    } catch (e) {
      console.warn(`[local-inference] profiles not registered: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return new Studio({
    registry, providers, store, persistence, queue, now,
    template: loadTemplateFile(env.ACS_WORKFLOW_TEMPLATE ?? resolve(ROOT, 'workflow-template.example.json')),
    paidProvidersEnabled: env.ACS_ALLOW_PAID_PROVIDERS === 'true',
  });
}

/**
 * ACS_STORE=prisma → PostgreSQL (DATABASE_URL) + local asset directory (ACS_ASSET_DIR); anything else → in-memory.
 * ACS_QUEUE=bullmq (with ACS_STORE=prisma) makes the API enqueue to Redis instead of running nodes inline.
 * ACS_SEED_DEMO=true inserts the fictional demo fixtures once (never in production data).
 * ACS_LOCAL_INFERENCE_URL adds the Local Inference Worker's profiles (see loadLocalInference); unset = unchanged.
 */
export async function createStudioFromEnv(env: NodeJS.ProcessEnv = process.env, queue?: JobQueue): Promise<{ studio: Studio; close: () => Promise<void> }> {
  const local = await loadLocalInference(env);
  if (env.ACS_STORE !== 'prisma') return { studio: createStudio(env, queue, undefined, local), close: async () => {} };
  if (!queue && env.ACS_QUEUE === 'bullmq') {
    // API as a pure producer: jobs go to Redis and a separate worker process executes them.
    const { BullMqQueue, redisConnection } = await import('../../worker/src/bullmq-queue');
    queue = new BullMqQueue(redisConnection(env), env.ACS_QUEUE_NAME);
  }
  const db = createPrismaClient(env.DATABASE_URL);
  const blobs = new LocalAssetStore(env.ACS_ASSET_DIR ?? resolve(ROOT, '.data/assets'));
  if (env.ACS_SEED_DEMO === 'true') await seedDemoDatabase(db, blobs);
  local?.setResolveInput(prismaInputResolver(db, blobs));
  return { studio: createStudio(env, queue, new PrismaPersistence(db, { blobs }), local), close: () => db.$disconnect() };
}
