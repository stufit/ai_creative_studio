import { randomUUID } from 'node:crypto';
import { SubmitUnknownError } from '@acs/contracts';
import { LocalWorkerError, type LocalWorkerErrorInfo, LocalWorkerTransientError } from './errors';
import {
  SAFE_ID, type WorkerInfo, type WorkerJobMetrics, type WorkerJobRequest, type WorkerJobStatus, type WorkerModel,
  type WorkerReadiness, type WorkerResources,
} from './wire';

export interface LocalWorkerClientOptions {
  /** e.g. `http://127.0.0.1:8190`. Routes are appended as `/v1/...`. */
  baseUrl: string;
  /** Service token (`ACS_LOCAL_INFERENCE_TOKEN`). Sent as `Authorization: Bearer …`; never logged or put in an error. */
  token?: string;
  /**
   * The worker receives prompts and private assets of LOCAL_ONLY projects, so by default only a loopback host
   * (127.0.0.1, ::1, localhost) is accepted (design T01). Set true only for a managed on-prem address.
   */
  allowNonLoopback?: boolean;
  /** Timeout of every request except POST /v1/jobs. Default 10 s. */
  timeoutMs?: number;
  /** Timeout of POST /v1/jobs (the worker validates staged files before answering). Default 30 s. */
  submitTimeoutMs?: number;
  /** Lookups by idempotency key after a lost submit response. Default 3, `reconcileDelayMs` (default 500) apart. */
  reconcileAttempts?: number;
  reconcileDelayMs?: number;
  /** Injectable for tests. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
}

export interface LocalWorkerCallOptions {
  /** Sent as `X-Correlation-Id`. A random UUID when omitted. */
  correlationId?: string;
  timeoutMs?: number;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', '::1', 'localhost']);

export function isLoopbackUrl(url: string | URL): boolean {
  try { return LOOPBACK_HOSTS.has(new URL(url).hostname.toLowerCase()); } catch { return false; }
}

/** Socket-level failures that happen while connecting, i.e. before a single request byte was written. */
const NOT_SENT_CODES = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'EHOSTDOWN', 'ENETUNREACH', 'ENETDOWN', 'EADDRNOTAVAIL',
  'UND_ERR_CONNECT_TIMEOUT',
]);

function errorCodes(err: unknown, depth = 0): string[] {
  if (!err || typeof err !== 'object' || depth > 5) return [];
  const e = err as { code?: unknown; cause?: unknown; errors?: unknown };
  const own = typeof e.code === 'string' ? [e.code] : [];
  const nested = Array.isArray(e.errors) ? e.errors.flatMap((x) => errorCodes(x, depth + 1)) : [];
  // An AggregateError (localhost → ::1 and 127.0.0.1) is described by its members, not by its own code.
  return [...(nested.length ? [] : own), ...nested, ...errorCodes(e.cause, depth + 1)];
}
function errorText(err: unknown): string {
  const parts: string[] = [];
  for (let e: unknown = err, i = 0; e && i < 5; e = (e as { cause?: unknown }).cause, i++) {
    parts.push(e instanceof Error ? e.message : String(e));
  }
  return parts.filter(Boolean).join(': ');
}

/** No usable response. `maybeSent` tells whether the worker may have received (and acted on) the request. */
class NetworkFailure extends Error {
  constructor(message: string, readonly maybeSent: boolean, readonly timedOut: boolean) { super(message); this.name = 'NetworkFailure'; }
}

interface RawResponse { status: number; json: unknown; retryAfterSec?: number; correlationId: string }

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function asJobStatus(json: unknown): WorkerJobStatus | undefined {
  if (!isObject(json) || typeof json.workerJobId !== 'string' || !SAFE_ID.test(json.workerJobId) || typeof json.status !== 'string') return undefined;
  return {
    workerJobId: json.workerJobId,
    attemptId: typeof json.attemptId === 'string' ? json.attemptId : '',
    status: json.status as WorkerJobStatus['status'],
    progress: typeof json.progress === 'number' ? json.progress : 0,
    artifacts: Array.isArray(json.artifacts) ? (json.artifacts as WorkerJobStatus['artifacts']) : [],
    error: isObject(json.error) ? (json.error as unknown as WorkerJobStatus['error']) : null,
  };
}

function asModel(json: unknown): WorkerModel | undefined {
  if (!isObject(json) || typeof json.profileKey !== 'string' || !json.profileKey || typeof json.profileRevision !== 'string') return undefined;
  const roles: Record<string, string[]> = {};
  if (isObject(json.inputRoles)) {
    for (const [cap, list] of Object.entries(json.inputRoles)) if (Array.isArray(list)) roles[cap] = list.filter((r): r is string => typeof r === 'string');
  }
  return {
    profileKey: json.profileKey,
    profileRevision: json.profileRevision,
    executionBackend: typeof json.executionBackend === 'string' ? json.executionBackend : 'UNKNOWN',
    capabilities: Array.isArray(json.capabilities) ? json.capabilities.filter((c): c is string => typeof c === 'string') : [],
    inputRoles: roles,
    supportedOutputs: Array.isArray(json.supportedOutputs) ? (json.supportedOutputs.filter(isObject) as WorkerModel['supportedOutputs']) : [],
    modelDigest: typeof json.modelDigest === 'string' ? json.modelDigest : null,
    smokeStatus: json.smokeStatus === 'PASS' || json.smokeStatus === 'FAIL' ? json.smokeStatus : 'NOT_RUN',
    enabled: json.enabled === true,
    ...(typeof json.voiceSettingsDigest === 'string' && { voiceSettingsDigest: json.voiceSettingsDigest }),
    ...(Array.isArray(json.voiceProfileIds) && { voiceProfileIds: json.voiceProfileIds.filter((id): id is string => typeof id === 'string') }),
  };
}

/**
 * Thin typed client for the worker's `/v1` API (PROTOCOL.md §2). One instance per worker.
 *
 * Error mapping:
 * - 429 / 5xx, and a worker that could not be reached at all → `LocalWorkerTransientError` (a `TransientProviderError`).
 * - other 4xx (422 codes, 409 IDEMPOTENCY_CONFLICT, 401/403/404) → `LocalWorkerError` carrying the worker's `code`.
 * - `submitJob` only: when the request may have reached the worker but no usable answer came back, the job is looked
 *   up by idempotency key; found → that job is returned, otherwise `SubmitUnknownError` (never resubmit blindly).
 */
export class LocalWorkerClient {
  readonly baseUrl: string;
  private readonly token?: string;
  private readonly timeoutMs: number;
  private readonly submitTimeoutMs: number;
  private readonly reconcileAttempts: number;
  private readonly reconcileDelayMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(o: LocalWorkerClientOptions) {
    let url: URL;
    try { url = new URL(o.baseUrl); } catch { throw new LocalWorkerError('Local inference URL is not a valid URL', { code: 'INVALID_BASE_URL', status: 0 }); }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new LocalWorkerError(`Local inference URL must be http(s), got ${url.protocol}`, { code: 'INVALID_BASE_URL', status: 0 });
    if (url.username || url.password) throw new LocalWorkerError('Local inference URL must not embed credentials', { code: 'INVALID_BASE_URL', status: 0 });
    if (!o.allowNonLoopback && !isLoopbackUrl(url)) {
      throw new LocalWorkerError(`Local inference host ${url.hostname} is not loopback; LOCAL_ONLY data must not leave this machine`, { code: 'NON_LOOPBACK_URL', status: 0 });
    }
    this.baseUrl = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
    this.token = o.token || undefined;
    this.timeoutMs = o.timeoutMs ?? 10_000;
    this.submitTimeoutMs = o.submitTimeoutMs ?? 30_000;
    this.reconcileAttempts = Math.max(1, o.reconcileAttempts ?? 3);
    this.reconcileDelayMs = o.reconcileDelayMs ?? 500;
    this.fetchImpl = o.fetch ?? ((input, init) => fetch(input, init));
  }

  // ------------------------------------------------------------------ health / inventory
  /** `GET /v1/health/live` — process only, no auth. */
  async healthLive(o?: LocalWorkerCallOptions): Promise<{ status: string }> {
    return this.ok(await this.get('/v1/health/live', o, false)) as { status: string };
  }
  /** `GET /v1/health/ready` — returns the readiness body for both 200 and 503. */
  async healthReady(o?: LocalWorkerCallOptions): Promise<WorkerReadiness> {
    const res = await this.get('/v1/health/ready', o);
    if ((res.status === 200 || res.status === 503) && isObject(res.json) && typeof res.json.ready === 'boolean') return res.json as unknown as WorkerReadiness;
    return this.ok(res) as WorkerReadiness;
  }
  /** `GET /v1/worker`. */
  async worker(o?: LocalWorkerCallOptions): Promise<WorkerInfo> { return this.ok(await this.get('/v1/worker', o)) as WorkerInfo; }
  /** `GET /v1/resources`. */
  async resources(o?: LocalWorkerCallOptions): Promise<WorkerResources> { return this.ok(await this.get('/v1/resources', o)) as WorkerResources; }
  /** `GET /v1/models` — installed profiles only. */
  async models(o?: LocalWorkerCallOptions): Promise<WorkerModel[]> {
    const res = await this.get('/v1/models', o);
    const body = this.ok(res);
    if (!isObject(body) || !Array.isArray(body.models)) throw this.protocolViolation('GET /v1/models did not return {"models": [...]}', res);
    return body.models.map(asModel).filter((m): m is WorkerModel => !!m);
  }
  /** `GET /v1/models/{profileKey}/capabilities` — `LocalWorkerError(MODEL_NOT_INSTALLED)` on 404. */
  async modelCapabilities(profileKey: string, o?: LocalWorkerCallOptions): Promise<WorkerModel> {
    const res = await this.get(`/v1/models/${encodeURIComponent(profileKey)}/capabilities`, o);
    const model = asModel(this.ok(res));
    if (!model) throw this.protocolViolation('Model capabilities response is not a Model object', res);
    return model;
  }

  // ------------------------------------------------------------------ jobs
  /**
   * `POST /v1/jobs`. 202 (accepted) and 200 (idempotent replay) both return the job.
   * See the class comment for the lost-response rule.
   */
  async submitJob(request: WorkerJobRequest, o?: LocalWorkerCallOptions): Promise<WorkerJobStatus> {
    const correlationId = o?.correlationId ?? randomUUID();
    let res: RawResponse;
    try {
      res = await this.send('POST', '/v1/jobs', { body: request, timeoutMs: o?.timeoutMs ?? this.submitTimeoutMs, correlationId });
    } catch (e) {
      if (!(e instanceof NetworkFailure)) throw e;
      if (!e.maybeSent) throw new LocalWorkerTransientError(`Local worker unreachable: ${e.message}`, { code: 'WORKER_UNREACHABLE', status: 0, correlationId });
      return this.reconcile(request.idempotencyKey, e.message, correlationId);
    }
    if (res.status >= 200 && res.status < 300) {
      // Accepted, but the body is unusable: the job exists, so find it instead of failing.
      return asJobStatus(res.json) ?? this.reconcile(request.idempotencyKey, `HTTP ${res.status} without a jobStatus body`, correlationId);
    }
    if (res.status >= 500 && res.status !== 503) {
      // The worker answered, so a definite 404 on the key means nothing was persisted and a retry is safe.
      return this.reconcile(request.idempotencyKey, `HTTP ${res.status}`, correlationId, this.errorFor(res));
    }
    throw this.errorFor(res);
  }

  /** `GET /v1/jobs/{workerJobId}` — `LocalWorkerError(JOB_NOT_FOUND)` on 404. */
  async getJob(workerJobId: string, o?: LocalWorkerCallOptions): Promise<WorkerJobStatus> {
    const res = await this.get(`/v1/jobs/${this.jobId(workerJobId)}`, o);
    const job = asJobStatus(this.ok(res));
    if (!job) throw this.protocolViolation('Job response is not a jobStatus object', res);
    return job;
  }
  /** `GET /v1/jobs?idempotencyKey=…` — undefined when the worker has no job for the key (404). */
  async findJobByIdempotencyKey(idempotencyKey: string, o?: LocalWorkerCallOptions): Promise<WorkerJobStatus | undefined> {
    const res = await this.get(`/v1/jobs?idempotencyKey=${encodeURIComponent(idempotencyKey)}`, o);
    if (res.status === 404) return undefined;
    const job = asJobStatus(this.ok(res));
    if (!job) throw this.protocolViolation('Job response is not a jobStatus object', res);
    return job;
  }
  /** `GET /v1/jobs/{workerJobId}/metrics`. */
  async jobMetrics(workerJobId: string, o?: LocalWorkerCallOptions): Promise<WorkerJobMetrics> {
    return this.ok(await this.get(`/v1/jobs/${this.jobId(workerJobId)}/metrics`, o)) as WorkerJobMetrics;
  }
  /** `POST /v1/jobs/{workerJobId}/cancel` — 202 (cancel requested) or 200 (already terminal). Idempotent. */
  async cancelJob(workerJobId: string, o?: LocalWorkerCallOptions): Promise<WorkerJobStatus> {
    const res = await this.transient(() => this.send('POST', `/v1/jobs/${this.jobId(workerJobId)}/cancel`, { timeoutMs: o?.timeoutMs ?? this.timeoutMs, correlationId: o?.correlationId ?? randomUUID() }));
    const job = asJobStatus(this.ok(res));
    if (!job) throw this.protocolViolation('Cancel response is not a jobStatus object', res);
    return job;
  }

  // ------------------------------------------------------------------ internals
  private jobId(id: string): string {
    if (!SAFE_ID.test(id)) throw new LocalWorkerError('Worker job ID contains characters outside [A-Za-z0-9_-]', { code: 'INVALID_JOB_ID', status: 0 });
    return id;
  }

  private get(path: string, o?: LocalWorkerCallOptions, auth = true): Promise<RawResponse> {
    return this.transient(() => this.send('GET', path, { timeoutMs: o?.timeoutMs ?? this.timeoutMs, correlationId: o?.correlationId ?? randomUUID(), auth }));
  }

  /** For idempotent calls every network failure is simply transient. */
  private async transient(call: () => Promise<RawResponse>): Promise<RawResponse> {
    try { return await call(); } catch (e) {
      if (e instanceof NetworkFailure) throw new LocalWorkerTransientError(`Local worker unreachable: ${e.message}`, { code: e.timedOut ? 'WORKER_TIMEOUT' : 'WORKER_UNREACHABLE', status: 0 });
      throw e;
    }
  }

  private ok(res: RawResponse): unknown {
    if (res.status < 200 || res.status >= 300) throw this.errorFor(res);
    if (res.json === undefined) throw this.protocolViolation(`HTTP ${res.status} without a JSON body`, res);
    return res.json;
  }

  private protocolViolation(message: string, res: RawResponse): LocalWorkerError {
    return new LocalWorkerError(message, { code: 'PROTOCOL_VIOLATION', status: res.status, correlationId: res.correlationId });
  }

  private errorFor(res: RawResponse): LocalWorkerError | LocalWorkerTransientError {
    const body = isObject(res.json) && isObject(res.json.error) ? res.json.error : {};
    const code = typeof body.code === 'string' && body.code ? body.code : `HTTP_${res.status}`;
    const message = typeof body.message === 'string' && body.message ? body.message : `Local worker answered HTTP ${res.status}`;
    const info: LocalWorkerErrorInfo = {
      code, status: res.status, retryable: body.retryable === true, retryAfterSec: res.retryAfterSec,
      correlationId: typeof body.correlationId === 'string' ? body.correlationId : res.correlationId,
    };
    const text = `${code}: ${message}`;
    return res.status === 429 || res.status >= 500 ? new LocalWorkerTransientError(text, info) : new LocalWorkerError(text, info);
  }

  /**
   * After a submit whose outcome is unknown. `rejected` is passed when the worker did answer (5xx): then a definite
   * 404 proves nothing was persisted and that error is thrown; without it a 404 may just be a request still in flight.
   */
  private async reconcile(idempotencyKey: string, why: string, correlationId: string, rejected?: Error): Promise<WorkerJobStatus> {
    let last = 'not attempted';
    for (let i = 0; i < this.reconcileAttempts; i++) {
      if (i > 0) await sleep(this.reconcileDelayMs);
      let res: RawResponse;
      try {
        res = await this.send('GET', `/v1/jobs?idempotencyKey=${encodeURIComponent(idempotencyKey)}`, { timeoutMs: this.timeoutMs, correlationId });
      } catch (e) {
        if (!(e instanceof NetworkFailure)) throw e;
        last = `unreachable (${e.message})`;
        continue;
      }
      if (res.status === 200) {
        const job = asJobStatus(res.json);
        if (job) return job;
        last = 'lookup returned no jobStatus';
      } else if (res.status === 404) {
        if (rejected) throw rejected;
        last = 'no job for the idempotency key';
      } else {
        last = `lookup answered HTTP ${res.status}`;
      }
    }
    throw new SubmitUnknownError(`Local worker submit outcome unknown (${why}); reconcile by idempotency key failed: ${last}`);
  }

  private async send(method: 'GET' | 'POST', path: string, o: { body?: unknown; timeoutMs: number; correlationId: string; auth?: boolean }): Promise<RawResponse> {
    const headers: Record<string, string> = { accept: 'application/json', 'x-correlation-id': o.correlationId };
    if (this.token && o.auth !== false) headers.authorization = `Bearer ${this.token}`;
    if (o.body !== undefined) headers['content-type'] = 'application/json';
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, o.timeoutMs);
    try {
      // redirect: 'error' — a redirect could carry the request (and the token) to another host.
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body), redirect: 'error', signal: controller.signal,
      });
      const text = await res.text();
      let json: unknown;
      try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
      const retryAfter = Number(res.headers.get('retry-after'));
      return {
        status: res.status, json, correlationId: res.headers.get('x-correlation-id') ?? o.correlationId,
        retryAfterSec: res.headers.has('retry-after') && Number.isFinite(retryAfter) && retryAfter >= 0 ? retryAfter : undefined,
      };
    } catch (e) {
      if (timedOut) throw new NetworkFailure(`no response within ${o.timeoutMs} ms`, true, true);
      const text = errorText(e);
      if (/redirect/i.test(text)) throw new LocalWorkerError('Local worker answered with a redirect, which is refused', { code: 'REDIRECT_REFUSED', status: 0, correlationId: o.correlationId });
      const codes = errorCodes(e);
      const notSent = codes.length > 0 && codes.every((c) => NOT_SENT_CODES.has(c));
      throw new NetworkFailure(text || 'network error', !notSent, false);
    } finally {
      clearTimeout(timer);
    }
  }
}
