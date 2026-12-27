import { realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { GenerationProvider } from '@acs/contracts';
import { type PrismaClient, createPrismaClient } from '@acs/db';
import { InMemoryStore, Studio, type JobQueue, type Persistence, seedDemo } from '@acs/orchestrator';
import { type AssetBlobStore, LocalAssetStore, PrismaPersistence, seedDemoDatabase, seedTestWorkspace } from '@acs/persistence';
import {
  LocalWorkerClient, LocalWorkerProvider, type ModelEntry, type ResolveInput, type ResolvedInput, createMockProviders, extForInput, loadRegistryFile,
  LOCAL_ARTIFACT_SCHEME, localArtifactPath,
  localWorkerDirs, localWorkerRegistryEntries, stageInputFile, mockRegistryEntries, withLocalWorkerEntries,
} from '@acs/providers';
import { FfmpegRenderer, MockRenderer, mockVideoWriter } from '@acs/render';
import { loadTemplateFile } from '@acs/workflows';

export const STUDIO = Symbol('STUDIO');
/** Everything the API wires per process: the Studio and, in durable mode, the database and asset store it uses. */
export const RUNTIME = Symbol('RUNTIME');
export interface Runtime {
  studio: Studio; db?: PrismaClient; blobs?: AssetBlobStore;
  /** Where `acs-render://<hash>.mp4` render files live (FFmpeg output, or the mock stand-ins); unset = no playable files. */
  renderDir?: string;
  /** Which execution backend this process wired (shown by GET /v1/health and the web). */
  inference?: InferenceInfo;
  /** Loopback client of the Local Inference Worker (GPU queue relay); present only when it answered at startup. */
  localClient?: LocalWorkerClient;
  localProvider?: LocalWorkerProvider;
  localArtifactDir?: string;
}

/**
 * Execution backend of a process. `ACS_INFERENCE=local` → Local Inference Worker profiles only (mock providers are
 * never registered, so a missing local profile fails the node instead of silently falling back to a mock) and the
 * FFmpeg renderer. `ACS_INFERENCE=mock` → mock providers only (ACS_LOCAL_INFERENCE_URL is ignored). Unset = legacy:
 * the individual variables decide.
 */
export type InferenceMode = 'local' | 'mock' | 'legacy';
export interface InferenceInfo {
  mode: InferenceMode;
  /** Local worker answered at startup with this many installed / routable profiles. */
  worker: { url: string; status: 'connected' | 'unavailable' } | null;
  localProfiles: { profileKey: string; capabilities: string[]; runnable: boolean }[];
  mockProviders: boolean;
  renderer: 'ffmpeg' | 'mock';
}

/** Normalise the environment for ACS_INFERENCE (pure). Throws on a contradictory local configuration. */
export function inferenceEnv(env: NodeJS.ProcessEnv): { env: NodeJS.ProcessEnv; mode: InferenceMode } {
  const raw = (env.ACS_INFERENCE ?? '').trim().toLowerCase();
  if (!raw) return { env, mode: 'legacy' };
  if (raw === 'mock') {
    // Mock artifacts are not media files, so the FFmpeg renderer is not used either (ACS_MOCK_RENDER_VIDEO still applies).
    const { ACS_LOCAL_INFERENCE_URL: _url, ACS_RENDERER: _renderer, ...rest } = env;
    return { env: { ...rest, ACS_ALLOW_MOCK_PROVIDERS: 'true' }, mode: 'mock' };
  }
  if (raw === 'local') {
    if (!env.ACS_LOCAL_INFERENCE_URL) throw new Error('ACS_INFERENCE=local needs ACS_LOCAL_INFERENCE_URL (loopback Local Inference Worker)');
    return { env: { ...env, ACS_ALLOW_MOCK_PROVIDERS: 'false', ACS_RENDERER: 'ffmpeg' }, mode: 'local' };
  }
  throw new Error(`ACS_INFERENCE must be local or mock, got ${JSON.stringify(env.ACS_INFERENCE)}`);
}

function inferenceInfo(env: NodeJS.ProcessEnv, mode: InferenceMode, local: LocalInference | undefined): InferenceInfo {
  return {
    mode,
    worker: env.ACS_LOCAL_INFERENCE_URL ? { url: env.ACS_LOCAL_INFERENCE_URL, status: local ? 'connected' : 'unavailable' } : null,
    localProfiles: (local?.entries ?? []).map((e) => ({ profileKey: e.key, capabilities: [...e.capabilities], runnable: e.enabled })),
    mockProviders: env.ACS_ALLOW_MOCK_PROVIDERS === 'true',
    renderer: env.ACS_RENDERER === 'ffmpeg' ? 'ffmpeg' : 'mock',
  };
}
const ROOT = resolve(__dirname, '../../..');

/** Local Inference Worker wiring (services/local-inference/PROTOCOL.md §6). Present only when the worker answered at startup. */
export interface LocalInference {
  provider: LocalWorkerProvider;
  client: LocalWorkerClient;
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
    return { provider, client, entries, setResolveInput: (r) => { resolveInput = r; } };
  } catch (e) {
    console.warn(`[local-inference] worker unavailable, continuing without local profiles: ${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;

async function localArtifactFile(artifactDir: string, uri: string): Promise<string> {
  const path = localArtifactPath(artifactDir, uri);
  const [root, file] = await Promise.all([realpath(artifactDir), realpath(path)]);
  if (!file.startsWith(root + sep)) throw new Error('Local worker artifact escapes the artifact directory');
  return file;
}

async function generatedInput(artifactDir: string, artifact: unknown, sha256: string): Promise<ResolvedInput | undefined> {
  if (!artifact || typeof artifact !== 'object' || !('uri' in artifact) || typeof artifact.uri !== 'string'
    || !('sha256' in artifact) || artifact.sha256 !== sha256 || !artifact.uri.startsWith(LOCAL_ARTIFACT_SCHEME)) return undefined;
  const ext = extForInput(undefined, artifact.uri);
  if (!ext) return undefined;
  return { path: await localArtifactFile(artifactDir, artifact.uri), sha256, ext };
}

/** Look up uploaded or generated inputs inside the caller's workspace. */
function memoryInputResolver(store: InMemoryStore, artifactDir: string): ResolveInput {
  return async (assetId, workspaceId) => {
    const byHash = SHA256.test(assetId);
    const a = store.assets.get(assetId) ?? (byHash ? [...store.assets.values()].find((x) => x.workspaceId === workspaceId && x.sha256 === assetId) : undefined);
    const ext = a && extForInput(a.mime);
    if (a?.workspaceId === workspaceId && ext && a.bytes.length) return { bytes: a.bytes, sha256: a.sha256, ext };
    if (!byHash) return undefined;
    const job = [...store.jobs.values()].find((j) => j.workspaceId === workspaceId && j.state === 'SUCCEEDED'
      && j.artifact?.sha256 === assetId && j.artifact.uri.startsWith(LOCAL_ARTIFACT_SCHEME));
    return generatedInput(artifactDir, job?.artifact, assetId);
  };
}

/** Successful generation jobs retain the artifact URI and SHA-256 across worker restarts. */
export function prismaInputResolver(db: PrismaClient, blobs: AssetBlobStore, artifactDir: string): ResolveInput {
  return async (assetId, workspaceId) => {
    if (!UUID.test(workspaceId)) return undefined;
    const byHash = SHA256.test(assetId);
    const row = UUID.test(assetId) ? await db.asset.findFirst({ where: { id: assetId, workspaceId } })
      : byHash ? await db.asset.findFirst({ where: { workspaceId, sha256: assetId } }) : null;
    const ext = row && extForInput(row.mime, row.key);
    const bytes = row && ext ? await blobs.read(row.key) : undefined;
    if (row && ext && bytes) return { bytes, sha256: row.sha256, ext };
    if (!byHash) return undefined;
    const job = await db.generationJob.findFirst({
      where: {
        workspaceId, state: 'SUCCEEDED',
        AND: [
          { artifactJson: { path: ['sha256'], equals: assetId } },
          { artifactJson: { path: ['uri'], string_starts_with: LOCAL_ARTIFACT_SCHEME } },
        ],
      },
      select: { artifactJson: true },
    });
    return generatedInput(artifactDir, job?.artifactJson, assetId);
  };
}

/**
 * Directory of playable render files. ACS_RENDERER=ffmpeg: ACS_RENDER_OUTPUT_DIR (default $ACS_LOCAL_HOME/renders).
 * Mock renderer: only with ACS_MOCK_RENDER_VIDEO=true — a small test-pattern MP4 per render (CPU, one thread) in
 * ACS_MOCK_RENDER_DIR (default .data/renders), so the review player plays a real file. Otherwise undefined.
 */
export function renderDirFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.ACS_RENDERER === 'ffmpeg') return env.ACS_RENDER_OUTPUT_DIR || resolve(localWorkerDirs(env).home, 'renders');
  if (env.ACS_MOCK_RENDER_VIDEO === 'true') return resolve(ROOT, env.ACS_MOCK_RENDER_DIR || '.data/renders');
  return undefined;
}

/**
 * Wiring: registry snapshot + mock providers, plus the Local Inference Worker when `local` is given. No publisher.
 * ACS_ALLOW_PAID_PROVIDERS is read but no paid adapter is registered, so it cannot enable a paid call yet.
 * Without `persistence` the store is in-memory (single process); with it, state lives in PostgreSQL.
 */
export function createStudio(env: NodeJS.ProcessEnv = process.env, queue?: JobQueue, persistence?: Persistence, local?: LocalInference, durableInput?: ResolveInput): Studio {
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
      if (store) local.setResolveInput(memoryInputResolver(store, localWorkerDirs(env).artifactDir));
    } catch (e) {
      console.warn(`[local-inference] profiles not registered: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const dirs = localWorkerDirs(env);
  const renderDir = renderDirFromEnv(env);
  const renderer = env.ACS_RENDERER === 'ffmpeg' ? new FfmpegRenderer({
    resolve: async (uri) => {
      if (!uri.startsWith('acs-flow://')) return localArtifactFile(dirs.artifactDir, uri);
      const [workspaceId, assetId, expectedHash, extra] = uri.slice('acs-flow://'.length).split('/');
      if (!workspaceId || !assetId || !expectedHash || extra !== undefined || !UUID.test(assetId) || !SHA256.test(expectedHash)) {
        throw new Error('Invalid registered Flow asset URI');
      }
      const resolver = durableInput ?? (store && memoryInputResolver(store, dirs.artifactDir));
      const original = await resolver?.(assetId, workspaceId);
      if (!original || original.sha256 !== expectedHash || !['png', 'jpg', 'webp'].includes(original.ext)) throw new Error('Flow original is missing or its hash does not match');
      return stageInputFile(dirs.stagingDir, assetId, original.ext, original, expectedHash);
    },
    outDir: renderDir!,
    ffmpegPath: env.FFMPEG_PATH,
    ffprobePath: env.FFPROBE_PATH,
    // Optional caption font (e.g. a Noto Sans KR variable font); the system font list is used when unset.
    ...(env.ACS_RENDER_FONT_FILE ? { fonts: { fontFile: env.ACS_RENDER_FONT_FILE, ...(env.ACS_RENDER_FONT_FAMILY ? { family: env.ACS_RENDER_FONT_FAMILY } : {}) } } : {}),
  }) : renderDir ? new MockRenderer({ video: mockVideoWriter({ dir: renderDir, ffmpegPath: env.FFMPEG_PATH }) }) : undefined;
  return new Studio({
    registry, providers, store, persistence, queue, now, renderer,
    template: loadTemplateFile(env.ACS_WORKFLOW_TEMPLATE ?? resolve(ROOT, 'workflow-template.example.json')),
    paidProvidersEnabled: env.ACS_ALLOW_PAID_PROVIDERS === 'true',
    // LOCKED_COMPOSITE scenes without a registered background get a product-free generated backdrop when real frames are
    // rendered; ACS_COMPOSITE_BACKGROUND=none keeps the transparent canvas.
    compositeBackgrounds: env.ACS_RENDERER === 'ffmpeg' && env.ACS_COMPOSITE_BACKGROUND !== 'none' ? 'GENERATED' : 'NONE',
  });
}

/**
 * ACS_STORE=prisma → PostgreSQL (DATABASE_URL) + local asset directory (ACS_ASSET_DIR); anything else → in-memory.
 * ACS_QUEUE=bullmq (with ACS_STORE=prisma) makes the API enqueue to Redis instead of running nodes inline.
 * ACS_SEED_DEMO=true inserts the fictional demo fixtures once (never in production data).
 * ACS_LOCAL_INFERENCE_URL adds the Local Inference Worker's profiles (see loadLocalInference); unset = unchanged.
 */
export async function createStudioFromEnv(given: NodeJS.ProcessEnv = process.env, queue?: JobQueue): Promise<Runtime & { close: () => Promise<void> }> {
  const { env, mode } = inferenceEnv(given);
  const local = await loadLocalInference(env);
  if (mode === 'local' && !local) console.error('[local-inference] ACS_INFERENCE=local but the worker is unavailable: every model node will fail until it is started and this process restarted');
  const inference = inferenceInfo(env, mode, local);
  console.info(`[inference] mode=${mode} renderer=${inference.renderer} mockProviders=${inference.mockProviders}`);
  const renderDir = renderDirFromEnv(env);
  if (env.ACS_STORE !== 'prisma') return { studio: createStudio(env, queue, undefined, local), renderDir, inference, localClient: local?.client, localProvider: local?.provider, localArtifactDir: localWorkerDirs(env).artifactDir, close: async () => {} };
  if (!queue && env.ACS_QUEUE === 'bullmq') {
    // API as a pure producer: jobs go to Redis and a separate worker process executes them.
    const { BullMqQueue, redisConnection } = await import('../../worker/src/bullmq-queue');
    queue = new BullMqQueue(redisConnection(env), env.ACS_QUEUE_NAME);
  }
  const db = createPrismaClient(env.DATABASE_URL);
  const blobs = new LocalAssetStore(env.ACS_ASSET_DIR ?? resolve(ROOT, '.data/assets'));
  if (env.ACS_SEED_DEMO === 'true') { await seedDemoDatabase(db, blobs); await seedTestWorkspace(db, blobs); }
  const input = prismaInputResolver(db, blobs, localWorkerDirs(env).artifactDir);
  local?.setResolveInput(input);
  return { studio: createStudio(env, queue, new PrismaPersistence(db, { blobs }), local, input), db, blobs, renderDir, inference, localClient: local?.client, localProvider: local?.provider, localArtifactDir: localWorkerDirs(env).artifactDir, close: () => db.$disconnect() };
}
