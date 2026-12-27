import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import {
  type Billing, type Capability, type CostEstimate, type ExecutionLocation, type GenerateRequest, type GenerationProvider,
  type MoneyMicros, type ProviderArtifact, type ProviderTask, type TaskState, hashJson,
} from '@acs/contracts';
import type { LocalWorkerClient } from './client';
import { LocalWorkerError } from './errors';
import { type StageSource, localArtifactPath, localArtifactUri, stageInputFile } from './paths';
import {
  SAFE_ID, SHA256_HEX, type WireCapability, type WorkerExecutionMode, type WorkerJobInput, type WorkerJobOutput,
  type WorkerJobParameters, type WorkerJobRequest, type WorkerJobState, type WorkerJobStatus, type WorkerModel,
  fromWireCapability, toWireCapability,
} from './wire';

export const LOCAL_WORKER_PROVIDER_KEY = 'local-worker';
export const LOCAL_WORKER_PRICE_VERSION = 'local-free';

/** Bytes (or a readable file) of one input asset, its content hash and the extension to stage it under. */
export type ResolvedInput = StageSource & { sha256: string; ext: string };
/**
 * Looks up an input asset inside one workspace. Must return undefined (or throw) for an asset of another workspace.
 * `GenerateRequest.inputAssetIds` carries only IDs, so the bytes have to come from the asset store.
 */
export type ResolveInput = (assetId: string, workspaceId: string) => Promise<ResolvedInput | undefined>;

export interface LocalWorkerProviderOptions {
  client: LocalWorkerClient;
  /** `ACS_LOCAL_STAGING_DIR`: where inputs are pre-staged as `<assetId>.<ext>`. Shared with the worker. */
  stagingDir: string;
  /** `ACS_LOCAL_ARTIFACT_DIR`: root that `acs-local://<objectKey>` resolves against. Shared with the worker. */
  artifactDir: string;
  resolveInput?: ResolveInput;
  /** Inventory snapshot (`GET /v1/models`). Loaded lazily on first use when omitted. Profile revisions are frozen from it. */
  models?: WorkerModel[];
  /** Used when `req.options.executionMode` is absent. Default `LOCAL_ONLY` (the stricter of the two wire values). */
  defaultExecutionMode?: WorkerExecutionMode;
  /**
   * `nearest` (default): when the profile declares supported outputs, send one of them as a whole — the tuple
   * closest to the requested width/height in aspect ratio and area, with the tuple's own fps, and durationMs only
   * when the tuple bounds it (the worker matches whole tuples exactly; duration is never clamped).
   * `exact`: send the request as is and let the worker answer OUTPUT_UNSUPPORTED.
   */
  outputFit?: 'nearest' | 'exact';
  /** Minimum spacing between two status polls of the same job; the second call waits. Default 0: the engine paces polls. */
  minPollIntervalMs?: number;
  /** Overrides `req.prompt` as `parameters.prompt` (e.g. to render SCRIPT options into an LLM prompt). */
  buildPrompt?: (req: GenerateRequest) => string | undefined;
  /** Upper bound for an `application/json` artifact read into memory. Default 16 MiB. */
  maxJsonArtifactBytes?: number;
}

export interface PlannedInput extends WorkerJobInput { ext: string; source: StageSource }

type MediaKind = 'video' | 'image' | 'audio' | 'json';
const IMAGE_CAPS = new Set<WireCapability>(['IMAGE_GENERATE', 'IMAGE_EDIT']);
const AUDIO_CAPS = new Set<WireCapability>(['TTS', 'EMOTIONAL_TTS', 'MULTILINGUAL_TTS', 'FIXED_VOICE', 'VOICE_CLONE', 'VOICE_DESIGN']);
const JSON_CAPS = new Set<WireCapability>(['SCRIPT', 'STT', 'QUALITY_CHECK']);
const mediaKind = (c: WireCapability): MediaKind => (IMAGE_CAPS.has(c) ? 'image' : AUDIO_CAPS.has(c) ? 'audio' : JSON_CAPS.has(c) ? 'json' : 'video');

const CONTENT_TYPE_EXT: Record<string, string> = { 'video/mp4': 'mp4', 'audio/wav': 'wav', 'image/png': 'png', 'application/json': 'json' };

/** Worker job state → provider TaskState. LOADING and CANCEL_REQUESTED are still running; SUBMIT_UNKNOWN is unknown. */
export function mapWorkerState(status: WorkerJobState | string): TaskState {
  switch (status) {
    case 'QUEUED': return 'QUEUED';
    case 'LOADING': case 'RUNNING': case 'CANCEL_REQUESTED': return 'RUNNING';
    case 'SUCCEEDED': return 'SUCCEEDED';
    case 'FAILED': return 'FAILED';
    case 'CANCELLED': return 'CANCELED';
    default: return 'UNKNOWN';
  }
}

/** PROTOCOL.md §6: sha256 of the canonical JSON (sorted keys, no whitespace, UTF-8) of the frozen request content. */
export function localWorkerManifestSha256(m: Pick<WorkerJobRequest, 'profileKey' | 'profileRevision' | 'capability' | 'requiredCapabilities' | 'inputs' | 'output' | 'parameters'>): string {
  return hashJson({
    profileKey: m.profileKey, profileRevision: m.profileRevision, capability: m.capability,
    requiredCapabilities: m.requiredCapabilities, inputs: m.inputs, output: m.output, parameters: m.parameters,
  });
}

const reject = (code: string, message: string) => new LocalWorkerError(message, { code, status: 0 });
const posInt = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : undefined);
const posNum = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Insertion-ordered map with a size cap; the oldest entry is dropped first. */
class Bounded<V> {
  private readonly map = new Map<string, V>();
  constructor(private readonly max: number) {}
  get(k: string): V | undefined { return this.map.get(k); }
  delete(k: string): void { this.map.delete(k); }
  set(k: string, v: V): void {
    this.map.delete(k); this.map.set(k, v);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }
}

/**
 * GenerationProvider backed by the Python Local Inference Worker (PROTOCOL.md).
 * `modelKey` of a request is the worker's `profileKey`. Inference runs on this machine and costs nothing.
 */
export class LocalWorkerProvider implements GenerationProvider {
  readonly key = LOCAL_WORKER_PROVIDER_KEY;
  readonly location: ExecutionLocation = 'LOCAL';
  readonly billing: Billing = 'FREE';
  private readonly client: LocalWorkerClient;
  private readonly stagingDir: string;
  private readonly artifactDir: string;
  private inventoryLoaded: boolean;
  private readonly profiles = new Map<string, WorkerModel>();
  /** What this process submitted: lets result() order artifacts and resolve chained inputs. Lost on restart by design. */
  private readonly submitted = new Bounded<{ workspaceId: string; capability: WireCapability }>(5000);
  /** Artifacts this process returned, by content hash: a later request may name one as an input asset ID. */
  private readonly produced = new Bounded<{ objectKey: string; ext: string; workspaceId: string }>(5000);
  private readonly lastPollAt = new Bounded<number>(5000);

  constructor(private readonly o: LocalWorkerProviderOptions) {
    this.client = o.client;
    this.stagingDir = resolve(o.stagingDir);
    this.artifactDir = resolve(o.artifactDir);
    this.inventoryLoaded = !!o.models;
    for (const m of o.models ?? []) this.profiles.set(m.profileKey, m);
  }

  // ------------------------------------------------------------------ inventory
  /** Installed profiles as last loaded. Loads `GET /v1/models` on first use. */
  async inventory(): Promise<WorkerModel[]> {
    if (!this.inventoryLoaded) await this.refreshInventory();
    return [...this.profiles.values()];
  }
  /** Re-read `GET /v1/models`. Picks up new profile revisions, so call it only when the registry is rebuilt too. */
  async refreshInventory(): Promise<WorkerModel[]> {
    const models = await this.client.models();
    this.profiles.clear();
    for (const m of models) this.profiles.set(m.profileKey, m);
    this.inventoryLoaded = true;
    return models;
  }
  private async profile(profileKey: string): Promise<WorkerModel> {
    if (!this.inventoryLoaded) await this.refreshInventory();
    const known = this.profiles.get(profileKey);
    if (known) return known;
    const fetched = await this.client.modelCapabilities(profileKey); // 404 → LocalWorkerError(MODEL_NOT_INSTALLED)
    this.profiles.set(fetched.profileKey, fetched);
    return fetched;
  }

  async capabilities(): Promise<Capability[]> {
    const out = new Set<Capability>();
    for (const m of await this.inventory()) {
      if (!m.enabled) continue;
      for (const c of m.capabilities) { const internal = fromWireCapability(c); if (internal) out.add(internal); }
    }
    return [...out];
  }

  async estimateCost(_req: GenerateRequest): Promise<CostEstimate> {
    return { currency: 'USD', upperBoundMicros: 0, priceVersion: LOCAL_WORKER_PRICE_VERSION };
  }

  // ------------------------------------------------------------------ submit
  /**
   * Build the schema-valid `jobRequest` for a GenerateRequest without sending or staging anything.
   * Throws LocalWorkerError (CAPABILITY_UNSUPPORTED, INVALID_ASSET, INVALID_REQUEST, MODEL_NOT_INSTALLED) when the
   * request cannot be expressed for the chosen profile.
   */
  async buildJobRequest(req: GenerateRequest): Promise<{ request: WorkerJobRequest; inputs: PlannedInput[] }> {
    if (!req.attemptId) throw reject('INVALID_REQUEST', 'attemptId is required');
    if (!req.modelKey) throw reject('INVALID_REQUEST', 'modelKey (execution profile key) is required');
    const capability = toWireCapability(req.capability);
    if (!capability) throw reject('CAPABILITY_UNSUPPORTED', `Capability ${req.capability} has no wire name`);
    const profile = await this.profile(req.modelKey);
    if (!profile.capabilities.includes(capability)) throw reject('CAPABILITY_UNSUPPORTED', `Profile ${profile.profileKey} does not offer ${capability}`);

    const voice = req.options.voiceProfileId;
    if (req.options.requireDeclaredVoice === true && (typeof voice !== 'string' || !profile.voiceProfileIds?.includes(voice))) {
      throw reject('VOICE_UNAVAILABLE', 'The selected voice is missing from this local profile revision');
    }

    const requiredCapabilities: WireCapability[] = [capability];
    const extra = req.options.requiredCapabilities;
    if (extra !== undefined) {
      if (!Array.isArray(extra)) throw reject('INVALID_REQUEST', 'options.requiredCapabilities must be an array');
      for (const raw of extra) {
        const wire = typeof raw === 'string' ? toWireCapability(raw) : undefined;
        if (!wire) throw reject('CAPABILITY_UNSUPPORTED', `Required capability ${String(raw)} has no wire name`);
        if (!profile.capabilities.includes(wire)) throw reject('CAPABILITY_UNSUPPORTED', `Profile ${profile.profileKey} does not offer ${wire}`);
        if (!requiredCapabilities.includes(wire)) requiredCapabilities.push(wire);
      }
    }

    // Roles first: nothing is resolved, staged or sent for a request that cannot fill them.
    const roles = this.assignRoles(req, profile.inputRoles[capability] ?? []);
    const inputs: PlannedInput[] = [];
    const expectedInputSha256 = req.options.expectedInputSha256;
    for (const { assetId, role } of roles) {
      const input = await this.resolve(assetId, req.workspaceId);
      if (isObject(expectedInputSha256) && assetId in expectedInputSha256 && input.sha256 !== expectedInputSha256[assetId]) {
        throw reject('INVALID_ASSET', `Input asset ${assetId} does not match the expected sha256`);
      }
      inputs.push({ role, assetId, ...input });
    }

    const mode = req.options.executionMode;
    const prompt = this.o.buildPrompt?.(req) ?? req.prompt;
    const profileRevision = typeof req.options.profileRevision === 'string' && req.options.profileRevision ? req.options.profileRevision : profile.profileRevision;
    const content = {
      profileKey: profile.profileKey,
      profileRevision,
      capability,
      requiredCapabilities,
      inputs: inputs.map(({ role, assetId, sha256 }) => ({ role, assetId, sha256 })),
      output: chooseOutput(mediaKind(capability), req, profile, this.o.outputFit ?? 'nearest'),
      parameters: buildParameters(req, prompt),
    };
    const manifestSha256 = localWorkerManifestSha256(content);
    const request: WorkerJobRequest = {
      attemptId: req.attemptId,
      idempotencyKey: `${req.attemptId}:${manifestSha256}`,
      ...content,
      executionMode: mode === 'LOCAL_ONLY' || mode === 'HYBRID' ? mode : this.o.defaultExecutionMode ?? 'LOCAL_ONLY',
      manifestSha256,
    };
    return { request, inputs };
  }

  async submit(req: GenerateRequest): Promise<ProviderTask> {
    const { request, inputs } = await this.buildJobRequest(req);
    for (const i of inputs) await stageInputFile(this.stagingDir, i.assetId, i.ext, i.source, i.sha256);
    const job = await this.client.submitJob(request, { correlationId: req.attemptId });
    this.submitted.set(job.workerJobId, { workspaceId: req.workspaceId, capability: request.capability });
    return { externalId: job.workerJobId, state: mapWorkerState(job.status) };
  }

  /** assetId → role from `options.inputRoles` when given, otherwise by position against the profile's role list. */
  private assignRoles(req: GenerateRequest, required: string[]): { assetId: string; role: string }[] {
    const ids = req.inputAssetIds;
    for (const id of ids) if (!SAFE_ID.test(id)) throw reject('INVALID_ASSET', 'Input asset ID contains characters outside [A-Za-z0-9_-]');
    if (new Set(ids).size !== ids.length) throw reject('INVALID_ASSET', 'The same input asset is listed twice');
    const explicit = req.options.inputRoles;
    let assigned: { assetId: string; role: string }[];
    if (explicit !== undefined) {
      if (!isObject(explicit)) throw reject('INVALID_REQUEST', 'options.inputRoles must map assetId → role');
      assigned = ids.map((assetId) => {
        const role = explicit[assetId];
        if (typeof role !== 'string' || !role) throw reject('INVALID_ASSET', `Input asset ${assetId} has no role in options.inputRoles`);
        return { assetId, role };
      });
    } else {
      if (ids.length > required.length) throw reject('INVALID_ASSET', `${ids.length} input assets but the profile defines ${required.length} input role(s) [${required.join(', ')}]; pass options.inputRoles`);
      assigned = ids.map((assetId, i) => ({ assetId, role: required[i]! }));
    }
    const have = new Set(assigned.map((a) => a.role));
    const missing = required.filter((r) => !have.has(r));
    if (missing.length) throw reject('INVALID_ASSET', `Missing input for required role(s): ${missing.join(', ')}`);
    return assigned;
  }

  private async resolve(assetId: string, workspaceId: string): Promise<{ sha256: string; ext: string; source: StageSource }> {
    // An upstream artifact of this provider, referenced by its content hash (how the engine chains keyframe → video).
    const made = SHA256_HEX.test(assetId) ? this.produced.get(assetId) : undefined;
    if (made?.workspaceId === workspaceId) {
      return { sha256: assetId, ext: made.ext, source: { path: localArtifactPath(this.artifactDir, localArtifactUri(made.objectKey)) } };
    }
    if (!this.o.resolveInput) throw reject('INVALID_ASSET', `Input asset ${assetId} cannot be read: no input resolver is configured`);
    const r = await this.o.resolveInput(assetId, workspaceId);
    if (!r) throw reject('INVALID_ASSET', `Input asset ${assetId} was not found in the workspace`);
    if (!SHA256_HEX.test(r.sha256)) throw reject('INVALID_ASSET', `Input asset ${assetId} has no valid sha256`);
    return { sha256: r.sha256, ext: r.ext, source: 'bytes' in r ? { bytes: r.bytes } : { path: r.path } };
  }

  // ------------------------------------------------------------------ status / result / cancel
  /** The worker's own view of a job (progress, error code). Diagnostics; the engine uses status(). */
  jobStatus(task: ProviderTask): Promise<WorkerJobStatus> { return this.client.getJob(task.externalId); }

  /**
   * 404 JOB_NOT_FOUND → UNKNOWN (the worker no longer knows the task), as is the wire state SUBMIT_UNKNOWN.
   * A worker that cannot be reached or answers 429/5xx throws its TransientProviderError: the engine's poll loop
   * retries that with backoff and never resubmits because of it, whereas UNKNOWN halts the attempt for an operator.
   */
  async status(task: ProviderTask): Promise<TaskState> {
    const interval = this.o.minPollIntervalMs ?? 0;
    if (interval > 0) {
      const wait = (this.lastPollAt.get(task.externalId) ?? -Infinity) + interval - Date.now();
      if (wait > 0) await sleep(wait);
      this.lastPollAt.set(task.externalId, Date.now());
    }
    let job: WorkerJobStatus;
    try { job = await this.client.getJob(task.externalId); } catch (e) {
      if (e instanceof LocalWorkerError && e.status === 404) return 'UNKNOWN';
      throw e;
    }
    const state = mapWorkerState(job.status);
    if (state === 'SUCCEEDED' || state === 'FAILED' || state === 'CANCELED') this.lastPollAt.delete(task.externalId);
    return state;
  }

  async result(task: ProviderTask): Promise<{ artifacts: ProviderArtifact[]; actualCost?: MoneyMicros }> {
    const job = await this.client.getJob(task.externalId);
    if (job.status !== 'SUCCEEDED') {
      throw new LocalWorkerError(`Local worker job ${job.workerJobId} is ${job.status}${job.error ? `: ${job.error.code}: ${job.error.message}` : ''}`,
        { code: job.error?.code ?? 'JOB_NOT_SUCCEEDED', status: 0, retryable: job.error?.retryable });
    }
    const known = this.submitted.get(job.workerJobId);
    const primaryRole = known ? mediaKind(known.capability) : undefined;
    const ordered = [...job.artifacts].sort((a, b) => Number(b.role === primaryRole) - Number(a.role === primaryRole));
    const artifacts: ProviderArtifact[] = [];
    for (const a of ordered) {
      const uri = localArtifactUri(a.objectKey);
      const artifact: ProviderArtifact = { uri, mime: a.contentType, sha256: a.sha256, bytes: a.bytes };
      if (a.contentType === 'application/json') artifact.json = unwrapPayload(await this.readJsonArtifact(uri, a.sha256), known?.capability);
      artifacts.push(artifact);
      if (known && SHA256_HEX.test(a.sha256)) {
        const ext = CONTENT_TYPE_EXT[a.contentType] ?? /\.([A-Za-z0-9]{1,8})$/.exec(a.objectKey)?.[1]?.toLowerCase() ?? 'bin';
        this.produced.set(a.sha256, { objectKey: a.objectKey, ext, workspaceId: known.workspaceId });
      }
    }
    return { artifacts, actualCost: { currency: 'USD', micros: 0 } };
  }

  private async readJsonArtifact(uri: string, sha256: string): Promise<unknown> {
    const path = localArtifactPath(this.artifactDir, uri);
    const unavailable = (why: string, code = 'ARTIFACT_UNAVAILABLE') => new LocalWorkerError(`JSON artifact ${uri} ${why}`, { code, status: 0 });
    let bytes: Buffer;
    try {
      // A symlink inside the artifact directory must not lead outside it.
      const [root, real] = await Promise.all([realpath(this.artifactDir), realpath(path)]);
      if (!real.startsWith(root + sep)) throw unavailable('resolves outside the artifact directory', 'INVALID_ARTIFACT_URI');
      const size = (await stat(real)).size;
      if (size > (this.o.maxJsonArtifactBytes ?? 16 * 1024 * 1024)) throw unavailable(`is too large to read (${size} bytes)`, 'OUTPUT_INVALID');
      bytes = await readFile(real);
    } catch (e) {
      if (e instanceof LocalWorkerError) throw e;
      throw unavailable(`cannot be read from the artifact directory (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
    }
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw unavailable('does not match the sha256 reported by the worker', 'OUTPUT_INVALID');
    try { return JSON.parse(bytes.toString('utf8')); } catch { throw unavailable('is not valid JSON', 'OUTPUT_INVALID'); }
  }

  /** Idempotent. A job the worker no longer knows is treated as already gone. */
  async cancel(task: ProviderTask): Promise<void> {
    try { await this.client.cancelJob(task.externalId); } catch (e) {
      if (e instanceof LocalWorkerError && e.status === 404) return;
      throw e;
    }
  }
}

/**
 * SCRIPT / QUALITY_CHECK runners write `{"text": "...", "json": {...}}`; the structured part is what the engine wants.
 * When the capability is not known (job submitted by an earlier process) only that exact envelope is unwrapped.
 */
function unwrapPayload(payload: unknown, capability?: WireCapability): unknown {
  if (!isObject(payload) || payload.json === undefined || payload.json === null) return payload;
  if (capability) return capability === 'SCRIPT' || capability === 'QUALITY_CHECK' ? payload.json : payload;
  return Object.keys(payload).every((k) => k === 'text' || k === 'json') ? payload.json : payload;
}

function chooseOutput(kind: MediaKind, req: GenerateRequest, profile: WorkerModel, fit: 'nearest' | 'exact'): WorkerJobOutput {
  if (kind === 'json' || kind === 'audio') return {};
  const out: WorkerJobOutput = {};
  const durationMs = kind === 'video' && posNum(req.durationSec) ? Math.max(1, Math.round(req.durationSec! * 1000)) : undefined;
  const wantFps = posNum(req.options.fps);
  let width = posInt(req.width);
  let height = posInt(req.height);
  const tuples = profile.supportedOutputs.filter((t) => posInt(t.width) && posInt(t.height));
  const exact = tuples.filter((t) => t.width === width && t.height === height);
  const pool = exact.length ? exact : fit === 'nearest' || !width || !height ? tuples : [];
  const score = (t: (typeof tuples)[number]): number[] => {
    const aspect = width && height ? Math.abs(Math.log((width / height) / (t.width! / t.height!))) : 0;
    const area = width && height ? Math.abs(Math.log((width * height) / (t.width! * t.height!))) : 0;
    const outside = durationMs !== undefined && ((posNum(t.minDurationMs) ?? 0) > durationMs || (posNum(t.maxDurationMs) ?? Infinity) < durationMs) ? 1 : 0;
    const fps = wantFps && posNum(t.fps) ? Math.abs(wantFps - t.fps!) : 0;
    return [Math.round(aspect * 1000), outside, Math.round(area * 1000), fps];
  };
  const cmp = (a: number[], b: number[]): number => { for (let i = 0; i < a.length; i++) { const d = a[i]! - b[i]!; if (d) return d; } return 0; };
  const best = pool.map((t) => ({ t, s: score(t) })).sort((a, b) => cmp(a.s, b.s))[0]?.t;
  const requestedMs = posNum(req.durationSec) ? Math.max(1, Math.round(req.durationSec! * 1000)) : undefined;
  if (best && fit === 'nearest') {
    // The worker matches a frozen tuple as a whole: what the tuple defines is sent with its value, what it leaves
    // null is not sent at all. options.fps only helped to pick the tuple above.
    out.width = best.width!; out.height = best.height!;
    const fps = posNum(best.fps);
    if (fps) out.fps = fps;
    const bounded = (best.minDurationMs ?? null) !== null || (best.maxDurationMs ?? null) !== null;
    if (bounded && requestedMs) out.durationMs = requestedMs;
    return out;
  }
  if (width && height) { out.width = width; out.height = height; }
  if (kind === 'video') {
    const fps = wantFps ?? posNum(best?.fps);
    if (fps) out.fps = fps;
    if (durationMs) out.durationMs = durationMs;
  }
  return out;
}

/** Only the keys `jobRequest.parameters` allows, each within the schema's bounds. Everything else in options is dropped. */
function buildParameters(req: GenerateRequest, prompt: string | undefined): WorkerJobParameters {
  const p: WorkerJobParameters = {};
  const text = (name: string, v: unknown, min: number, max: number): string | undefined => {
    if (v === undefined || v === null || v === '') return undefined;
    const n = typeof v === 'string' ? [...v].length : -1;
    if (n < min || n > max) throw reject('INVALID_REQUEST', `parameters.${name} must be a string of ${min}–${max} characters`);
    return v as string;
  };
  if (prompt !== undefined && prompt !== null) {
    if (typeof prompt !== 'string' || [...prompt].length > 16000) throw reject('INVALID_REQUEST', 'parameters.prompt must be a string of at most 16000 characters');
    p.prompt = prompt;
  }
  const negativePrompt = text('negativePrompt', req.options.negativePrompt, 0, 4000);
  const language = text('language', req.options.language, 2, 32);
  const voiceProfileId = text('voiceProfileId', req.options.voiceProfileId, 1, Number.MAX_SAFE_INTEGER);
  const motionCaption = text('motionCaption', req.options.motionCaption, 1, 4000);
  const sampleEndMs = req.options.sampleEndMs;
  if (sampleEndMs !== undefined && sampleEndMs !== null) {
    if (typeof sampleEndMs !== 'number' || !Number.isSafeInteger(sampleEndMs) || sampleEndMs < 1) throw reject('INVALID_REQUEST', 'parameters.sampleEndMs must be a positive integer');
    p.sampleEndMs = sampleEndMs;
  }
  const marks = req.options.requiredMarks;
  if (marks !== undefined && marks !== null) {
    if (!Array.isArray(marks) || marks.length > 8 || !marks.every((m) => typeof m === 'string' && [...m].length >= 1 && [...m].length <= 32)) {
      throw reject('INVALID_REQUEST', 'parameters.requiredMarks must be at most 8 strings of 1–32 characters');
    }
    p.requiredMarks = [...marks];
  }
  const forbidden = req.options.forbiddenText;
  if (forbidden !== undefined && forbidden !== null) {
    if (!Array.isArray(forbidden) || forbidden.length > 8 || !forbidden.every((m) => typeof m === 'string' && [...m].length >= 1 && [...m].length <= 32)) {
      throw reject('INVALID_REQUEST', 'parameters.forbiddenText must be at most 8 strings of 1–32 characters');
    }
    if (forbidden.length) p.forbiddenText = [...forbidden];
  }
  if (negativePrompt !== undefined) p.negativePrompt = negativePrompt;
  if (language !== undefined) p.language = language;
  if (voiceProfileId !== undefined) p.voiceProfileId = voiceProfileId;
  if (motionCaption !== undefined) p.motionCaption = motionCaption;
  const seed = req.seed ?? req.options.seed;
  if (seed !== undefined && seed !== null) {
    if (typeof seed !== 'number' || !Number.isSafeInteger(seed) || seed < 0) throw reject('INVALID_REQUEST', 'parameters.seed must be an integer between 0 and 2^53-1');
    p.seed = seed;
  }
  return p;
}
