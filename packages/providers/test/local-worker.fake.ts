/**
 * In-process fake of the Local Inference Worker HTTP API (services/local-inference/PROTOCOL.md §2).
 * Runs on 127.0.0.1 with an ephemeral port. It validates like the real worker (schema, profile, staged inputs,
 * idempotency) and can inject faults: HTTP errors, dropped connections, hangs, redirects.
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import type { WorkerArtifact, WorkerJobRequest, WorkerJobState, WorkerJobStatus, WorkerModel } from '../src';

export const SCHEMA = JSON.parse(readFileSync(resolve(__dirname, '../../../local-worker.schema.json'), 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
ajv.addSchema(SCHEMA, 'local-worker');
const def = (name: string) => ajv.compile({ $ref: `local-worker#/$defs/${name}` });
export const validateJobRequest = def('jobRequest');
export const validateJobStatus = def('jobStatus');
export const validateWorker = def('worker');
export const validateResources = def('resources');

/** Independent canonical JSON (sorted keys, no whitespace) — what `json.dumps(sort_keys=True, separators=(",", ":"), ensure_ascii=False)` yields. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(',')}}`;
  }
  return JSON.stringify(v);
}
export const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');
export function manifestOf(r: WorkerJobRequest): string {
  return sha256(canonical({ profileKey: r.profileKey, profileRevision: r.profileRevision, capability: r.capability, requiredCapabilities: r.requiredCapabilities, inputs: r.inputs, output: r.output, parameters: r.parameters }));
}

export type Fault =
  | { kind: 'http'; status: number; code: string; retryAfter?: number; retryable?: boolean }
  /** Close the socket without handling the request: the worker never saw a job. */
  | { kind: 'drop-before' }
  /** Handle the request (the job is persisted), then close the socket: the 202 is lost. */
  | { kind: 'drop-after' }
  /** Handle the request and never answer. */
  | { kind: 'hang-after' }
  /** Never handle, never answer. */
  | { kind: 'hang-before' }
  | { kind: 'redirect'; location: string }
  /** Handle the request but answer 202 with a body that is not JSON. */
  | { kind: 'garbage-after' };

export interface RecordedRequest { method: string; path: string; headers: IncomingMessage['headers']; body: unknown }
interface Job { status: WorkerJobStatus; request: WorkerJobRequest; canonical: string }

export const MODELS: WorkerModel[] = [
  { profileKey: 'qwen35.9b.mlx', profileRevision: '2026-12-12.1', executionBackend: 'MLX_NATIVE', capabilities: ['SCRIPT', 'QUALITY_CHECK'], inputRoles: { SCRIPT: [], QUALITY_CHECK: [] }, supportedOutputs: [], modelDigest: null, smokeStatus: 'PASS', enabled: true },
  { profileKey: 'ltx25.mlx.q4', profileRevision: '2026-12-12.3', executionBackend: 'MLX_NATIVE', capabilities: ['TEXT_TO_VIDEO', 'IMAGE_TO_VIDEO'], inputRoles: { TEXT_TO_VIDEO: [], IMAGE_TO_VIDEO: ['keyframe'] }, supportedOutputs: [{ width: 848, height: 480, fps: 24, minDurationMs: 1000, maxDurationMs: 5000 }, { width: 480, height: 848, fps: 24, minDurationMs: 1000, maxDurationMs: 5000 }], modelDigest: 'sha256:abc', smokeStatus: 'NOT_RUN', enabled: true },
  { profileKey: 'wan22.animate.mlx.move', profileRevision: 'r7', executionBackend: 'MLX_NATIVE', capabilities: ['MOTION_TRANSFER', 'CHARACTER_ANIMATION'], inputRoles: { MOTION_TRANSFER: ['driving_video', 'character_image'], CHARACTER_ANIMATION: ['driving_video', 'character_image'] }, supportedOutputs: [{ width: 480, height: 832, fps: 16, minDurationMs: 1000, maxDurationMs: 5000 }], modelDigest: null, smokeStatus: 'PASS', enabled: false },
  { profileKey: 'wan22.animate.mlx.mix', profileRevision: 'r7', executionBackend: 'MLX_NATIVE', capabilities: ['CHARACTER_REPLACEMENT'], inputRoles: { CHARACTER_REPLACEMENT: ['source_video', 'character_image', 'mask'] }, supportedOutputs: [], modelDigest: null, smokeStatus: 'FAIL', enabled: true },
  { profileKey: 'flux2.klein4b.mlx', profileRevision: 'f1', executionBackend: 'MLX_NATIVE', capabilities: ['IMAGE_GENERATE', 'IMAGE_EDIT'], inputRoles: { IMAGE_GENERATE: [], IMAGE_EDIT: ['source_image'] }, supportedOutputs: [], modelDigest: null, smokeStatus: 'PASS', enabled: true },
  { profileKey: 'whisper.local', profileRevision: 'w1', executionBackend: 'MLX_NATIVE', capabilities: ['STT'], inputRoles: { STT: ['audio'] }, supportedOutputs: [], modelDigest: null, smokeStatus: 'PASS', enabled: true },
  { profileKey: 'voice.design.only', profileRevision: 'v1', executionBackend: 'MLX_NATIVE', capabilities: ['VOICE_DESIGN', 'VOICE_CLONE'], inputRoles: {}, supportedOutputs: [], modelDigest: null, smokeStatus: 'PASS', enabled: true },
];

export class FakeWorker {
  readonly jobs = new Map<string, Job>();
  readonly requests: RecordedRequest[] = [];
  models: WorkerModel[];
  ready = true;
  private readonly byKey = new Map<string, string>();
  private readonly faults: { method: string; path: RegExp; fault: Fault }[] = [];
  private server?: Server;
  private seq = 0;
  url = '';

  constructor(private readonly o: { token?: string; stagingDir: string; artifactDir: string; models?: WorkerModel[] }) {
    this.models = o.models ?? MODELS;
  }

  async start(): Promise<string> {
    this.server = createServer((req, res) => { void this.handle(req, res); });
    await new Promise<void>((r) => this.server!.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this.url;
  }
  async stop(): Promise<void> {
    if (!this.server) return;
    this.server.closeAllConnections();
    await new Promise<void>((r) => this.server!.close(() => r()));
    this.server = undefined;
  }

  /** The next request matching method + path gets this fault (FIFO per match). */
  failNext(method: 'GET' | 'POST', path: RegExp, fault: Fault, times = 1): void {
    for (let i = 0; i < times; i++) this.faults.push({ method, path, fault });
  }
  posts(path = '/v1/jobs'): RecordedRequest[] { return this.requests.filter((r) => r.method === 'POST' && r.path === path); }
  jobRequests(): WorkerJobRequest[] { return this.posts().map((r) => r.body as WorkerJobRequest); }

  setStatus(workerJobId: string, status: WorkerJobState, patch: Partial<WorkerJobStatus> = {}): void {
    const job = this.jobs.get(workerJobId);
    if (!job) throw new Error(`no job ${workerJobId}`);
    job.status = { ...job.status, status, ...patch };
  }
  /** Finish a job: write the files under `artifacts/jobs/<workerJobId>/` like the real worker and mark it SUCCEEDED. */
  succeed(workerJobId: string, files: { role: string; ext: string; contentType: string; data: string | Uint8Array }[]): WorkerArtifact[] {
    const artifacts = files.map((f) => {
      const objectKey = `jobs/${workerJobId}/${f.role}.${f.ext}`;
      const path = resolve(this.o.artifactDir, objectKey);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, f.data);
      const bytes = typeof f.data === 'string' ? Buffer.byteLength(f.data) : f.data.length;
      return { role: f.role, objectKey, sha256: sha256(f.data), contentType: f.contentType, bytes };
    });
    this.setStatus(workerJobId, 'SUCCEEDED', { progress: 1, artifacts, error: null });
    return artifacts;
  }

  // ------------------------------------------------------------------ HTTP
  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://fake');
    const method = req.method ?? 'GET';
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body: unknown;
    try { body = raw ? JSON.parse(raw) : undefined; } catch { body = raw; }
    this.requests.push({ method, path: url.pathname, headers: req.headers, body });
    const correlationId = (req.headers['x-correlation-id'] as string | undefined) ?? `fake-${this.requests.length}`;
    const send = (status: number, payload: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', 'x-correlation-id': correlationId, ...headers });
      res.end(JSON.stringify(payload));
    };
    const fail = (status: number, code: string, message = code, headers: Record<string, string> = {}, retryable = status === 429 || status === 503) =>
      send(status, { error: { code, retryable, message, correlationId } }, headers);

    const i = this.faults.findIndex((f) => f.method === method && f.path.test(url.pathname + url.search));
    const fault = i >= 0 ? this.faults.splice(i, 1)[0]!.fault : undefined;
    if (fault?.kind === 'http') return fail(fault.status, fault.code, fault.code, fault.retryAfter !== undefined ? { 'retry-after': String(fault.retryAfter) } : {}, fault.retryable);
    if (fault?.kind === 'drop-before') { req.socket.destroy(); return; }
    if (fault?.kind === 'hang-before') return;
    if (fault?.kind === 'redirect') { res.writeHead(307, { location: fault.location }); res.end(); return; }
    const answer = (status: number, payload: unknown) => {
      if (fault?.kind === 'drop-after') { req.socket.destroy(); return; }
      if (fault?.kind === 'hang-after') return;
      if (fault?.kind === 'garbage-after') { res.writeHead(status, { 'content-type': 'text/plain' }); res.end('accepted'); return; }
      send(status, payload);
    };

    if (method === 'GET' && url.pathname === '/v1/health/live') return send(200, { status: 'ok' });
    if (this.o.token && req.headers.authorization !== `Bearer ${this.o.token}`) return fail(401, 'UNAUTHORIZED', 'missing or wrong service token');

    if (method === 'GET' && url.pathname === '/v1/health/ready') {
      return send(this.ready ? 200 : 503, {
        ready: this.ready, protocolVersion: '2.1', status: this.ready ? 'READY' : 'DRAINING', draining: !this.ready,
        slots: { max: 1, busy: 0, queued: 0 }, checks: { assetPaths: true, disk: true, memory: true, metal: true }, reasons: this.ready ? [] : ['DRAINING'],
      });
    }
    const resources = { unifiedMemoryBytes: 68719476736, processResidentBytes: 1024, mlxPeakBytes: null, swapBytes: 0, memoryPressure: 'NORMAL', availableDiskBytes: 5e11 };
    if (method === 'GET' && url.pathname === '/v1/resources') return send(200, resources);
    if (method === 'GET' && url.pathname === '/v1/worker') {
      return send(200, {
        workerId: 'fake-1', workerVersion: '0.0.1', protocolVersion: '2.1', platform: 'macOS', architecture: 'arm64', hardwareProfileId: 'm1max-64',
        device: 'Metal', executionBackends: ['MLX_NATIVE'], maxConcurrency: 1, status: 'READY', heartbeatAt: '2026-12-12T00:00:00Z',
        installedProfileKeys: this.models.map((m) => m.profileKey), resources,
      });
    }
    if (method === 'GET' && url.pathname === '/v1/models') return send(200, { models: this.models });
    const cap = /^\/v1\/models\/([^/]+)\/capabilities$/.exec(url.pathname);
    if (method === 'GET' && cap) {
      const model = this.models.find((m) => m.profileKey === decodeURIComponent(cap[1]!));
      return model ? send(200, model) : fail(404, 'MODEL_NOT_INSTALLED');
    }

    if (method === 'POST' && url.pathname === '/v1/jobs') return this.submit(body, answer, fail);
    if (method === 'GET' && url.pathname === '/v1/jobs') {
      const id = this.byKey.get(url.searchParams.get('idempotencyKey') ?? '');
      return id ? send(200, this.jobs.get(id)!.status) : fail(404, 'JOB_NOT_FOUND');
    }
    const jobPath = /^\/v1\/jobs\/([^/]+)(\/metrics|\/cancel)?$/.exec(url.pathname);
    const job = jobPath ? this.jobs.get(jobPath[1]!) : undefined;
    if (jobPath && !job) return fail(404, 'JOB_NOT_FOUND');
    if (job && method === 'GET' && !jobPath![2]) return send(200, job.status);
    if (job && method === 'GET' && jobPath![2] === '/metrics') {
      return send(200, { queuedAt: '2026-12-12T00:00:00Z', startedAt: null, finishedAt: null, loadSec: null, inferenceSec: null, maxRssBytes: null, mlxPeakBytes: null, swapStartBytes: null, swapMaxBytes: null, memoryPressureMax: null, runner: {} });
    }
    if (job && method === 'POST' && jobPath![2] === '/cancel') {
      if (['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(job.status.status)) return answer(200, job.status);
      job.status = { ...job.status, status: 'CANCEL_REQUESTED' };
      return answer(202, job.status);
    }
    return fail(404, 'NOT_FOUND');
  }

  private submit(body: unknown, answer: (status: number, payload: unknown) => void, fail: (status: number, code: string, message?: string) => void): void {
    if (!validateJobRequest(body)) return fail(422, 'INVALID_REQUEST', ajv.errorsText(validateJobRequest.errors));
    const r = body as WorkerJobRequest;
    const canon = canonical(r);
    const existing = this.byKey.get(r.idempotencyKey);
    if (existing) {
      const job = this.jobs.get(existing)!;
      return job.canonical === canon ? answer(200, job.status) : fail(409, 'IDEMPOTENCY_CONFLICT');
    }
    const model = this.models.find((m) => m.profileKey === r.profileKey);
    if (!model) return fail(422, 'MODEL_NOT_INSTALLED');
    if (!model.capabilities.includes(r.capability) || r.requiredCapabilities.some((c) => !model.capabilities.includes(c))) return fail(422, 'CAPABILITY_UNSUPPORTED');
    if (model.profileRevision !== r.profileRevision) return fail(422, 'PROFILE_REVISION_MISMATCH');
    if (r.manifestSha256 !== manifestOf(r) || r.idempotencyKey !== `${r.attemptId}:${r.manifestSha256}`) return fail(422, 'INVALID_REQUEST', 'manifest hash or idempotency key does not match the request');
    for (const role of model.inputRoles[r.capability] ?? []) if (!r.inputs.some((x) => x.role === role)) return fail(422, 'INVALID_ASSET', `missing required role ${role}`);
    for (const input of r.inputs) {
      const staged = existsSync(this.o.stagingDir) ? readdirSync(this.o.stagingDir).filter((f) => new RegExp(`^${input.assetId}\\.[A-Za-z0-9]+$`).test(f)) : [];
      if (staged.length !== 1) return fail(422, 'INVALID_ASSET', `expected exactly one staged file for ${input.assetId}, found ${staged.length}`);
      if (lstatSync(resolve(this.o.stagingDir, staged[0]!)).isSymbolicLink()) return fail(422, 'INVALID_ASSET', `staged file for ${input.assetId} is a symlink`);
      if (sha256(readFileSync(resolve(this.o.stagingDir, staged[0]!))) !== input.sha256) return fail(422, 'INVALID_ASSET', `sha256 mismatch for ${input.assetId}`);
    }
    // Same rule as acs_worker/validation.py output_matches(): one frozen tuple as a whole, null in the tuple = absent in the request.
    const matches = (t: WorkerModel['supportedOutputs'][number]): boolean => {
      for (const name of ['width', 'height', 'fps'] as const) {
        const expected = t[name] ?? null;
        const requested = r.output[name] ?? null;
        if (expected === null ? requested !== null : requested === null || Math.abs(expected - requested) >= 1e-6) return false;
      }
      const low = t.minDurationMs ?? null;
      const high = t.maxDurationMs ?? null;
      const duration = r.output.durationMs ?? null;
      if (low === null && high === null) return duration === null;
      return duration !== null && (low === null || duration >= low) && (high === null || duration <= high);
    };
    if (model.supportedOutputs.length && !model.supportedOutputs.some(matches)) return fail(422, 'OUTPUT_UNSUPPORTED');
    const workerJobId = `job_${++this.seq}`;
    const status: WorkerJobStatus = { workerJobId, attemptId: r.attemptId, status: 'QUEUED', progress: 0, artifacts: [], error: null };
    this.jobs.set(workerJobId, { status, request: r, canonical: canon });
    this.byKey.set(r.idempotencyKey, workerJobId);
    answer(202, status);
  }
}
