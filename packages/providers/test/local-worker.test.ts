import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type GenerateRequest, SubmitUnknownError, TransientProviderError } from '@acs/contracts';
import {
  LocalWorkerClient, LocalWorkerError, LocalWorkerProvider, type ResolveInput, type ResolvedInput, type WorkerJobRequest,
  fromWireCapability, isLoopbackUrl, loadRegistryFile, localArtifactPath, localArtifactUri, localWorkerDirs, localWorkerManifestSha256,
  localWorkerRegistryEntries, mapWorkerState, mockRegistryEntries, route, toWireCapability, withLocalWorkerEntries,
} from '../src';
import { FakeWorker, MODELS, manifestOf, sha256, validateJobRequest, validateJobStatus, validateResources, validateWorker } from './local-worker.fake';

const TOKEN = 'test-service-token';
const WS = 'ws-1';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 9, 9]);

let root: string;
let stagingDir: string;
let artifactDir: string;
let worker: FakeWorker;
let client: LocalWorkerClient;
let assets: Map<string, ResolvedInput>;
let resolved: string[];
const resolveInput: ResolveInput = async (assetId, workspaceId) => {
  resolved.push(`${workspaceId}/${assetId}`);
  return workspaceId === WS ? assets.get(assetId) : undefined;
};
const provider = (extra: Partial<ConstructorParameters<typeof LocalWorkerProvider>[0]> = {}) =>
  new LocalWorkerProvider({ client, stagingDir, artifactDir, resolveInput, ...extra });

let n = 0;
const request = (over: Partial<GenerateRequest> = {}): GenerateRequest => ({
  jobId: 'job-1', attemptId: `attempt-${++n}`, workspaceId: WS, capability: 'SCRIPT', modelKey: 'qwen35.9b.mlx',
  inputAssetIds: [], prompt: '여름 신상품 15초 광고', width: 1080, height: 1920, options: {}, ...over,
});
const i2v = (over: Partial<GenerateRequest> = {}) =>
  request({ capability: 'IMAGE_TO_VIDEO', modelKey: 'ltx25.mlx.q4', inputAssetIds: ['keyframe-1'], prompt: 'slow push-in', durationSec: 3, ...over });
const errorOf = async (p: Promise<unknown>): Promise<any> => p.then(() => { throw new Error('expected a rejection'); }, (e) => e);
/** A port on 127.0.0.1 that nothing listens on. */
const closedPort = () => new Promise<number>((done) => {
  const s = createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); });
});

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'acs-local-worker-'));
  stagingDir = join(root, 'staging/inputs');
  artifactDir = join(root, 'artifacts');
  mkdirSync(artifactDir, { recursive: true });
  worker = new FakeWorker({ token: TOKEN, stagingDir, artifactDir });
  client = new LocalWorkerClient({ baseUrl: await worker.start(), token: TOKEN, timeoutMs: 2000, submitTimeoutMs: 2000, reconcileDelayMs: 10 });
  assets = new Map<string, ResolvedInput>([
    ['keyframe-1', { bytes: PNG, sha256: sha256(PNG), ext: 'png' }],
    ['motion-1', { bytes: MP4, sha256: sha256(MP4), ext: 'mp4' }],
  ]);
  resolved = [];
});
afterEach(async () => {
  await worker.stop();
  rmSync(root, { recursive: true, force: true });
});

it('refuses a selected voice when an older worker profile does not declare it', async () => {
  const profile = { ...MODELS[0]!, capabilities: ['TTS'], inputRoles: { TTS: [] } };
  const input = request({ capability: 'TTS', options: { voiceProfileId: 'sohee', requireDeclaredVoice: true } });
  await expect(provider({ models: [profile] }).submit(input)).rejects.toMatchObject({ code: 'VOICE_UNAVAILABLE' });
  expect(worker.jobRequests()).toHaveLength(0);
});

describe('LocalWorkerClient: where it may connect', () => {
  it('refuses a base URL whose host is not loopback (T01: LOCAL_ONLY never leaves the machine)', () => {
    for (const url of ['http://192.168.0.10:8190', 'https://inference.example.com', 'http://127.0.0.1.example.com:8190', 'http://0.0.0.0:8190', 'http://localhost.evil.test']) {
      expect(() => new LocalWorkerClient({ baseUrl: url }), url).toThrowError(LocalWorkerError);
      expect(isLoopbackUrl(url)).toBe(false);
    }
    try { new LocalWorkerClient({ baseUrl: 'http://10.0.0.5:8190' }); } catch (e) { expect((e as LocalWorkerError).code).toBe('NON_LOOPBACK_URL'); }
  });
  it('accepts 127.0.0.1, ::1 and localhost, and any host only with allowNonLoopback', () => {
    for (const url of ['http://127.0.0.1:8190', 'http://[::1]:8190/', 'http://localhost:8190', 'http://LOCALHOST:8190']) {
      expect(new LocalWorkerClient({ baseUrl: url }).baseUrl).toBe(url.replace(/\/$/, '').replace('LOCALHOST', 'localhost'));
    }
    expect(new LocalWorkerClient({ baseUrl: 'http://10.0.0.5:8190', allowNonLoopback: true }).baseUrl).toBe('http://10.0.0.5:8190');
  });
  it('refuses malformed URLs, other schemes and embedded credentials', () => {
    for (const url of ['not a url', 'file:///tmp/x', 'ftp://127.0.0.1', 'http://user:pw@127.0.0.1:8190']) {
      expect(() => new LocalWorkerClient({ baseUrl: url, allowNonLoopback: true }), url).toThrowError(/Local inference URL/);
    }
  });
  it('does not follow a redirect', async () => {
    worker.failNext('GET', /^\/v1\/models$/, { kind: 'redirect', location: 'http://127.0.0.1:1/v1/models' });
    const e = await errorOf(client.models());
    expect(e).toBeInstanceOf(LocalWorkerError);
    expect(e.code).toBe('REDIRECT_REFUSED');
    expect(worker.requests).toHaveLength(1);
  });
});

describe('LocalWorkerClient: routes', () => {
  it('sends the bearer token and a correlation ID; liveness needs no token', async () => {
    await client.models({ correlationId: 'corr-42' });
    const sent = worker.requests.at(-1)!;
    expect(sent.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(sent.headers['x-correlation-id']).toBe('corr-42');
    await client.resources();
    expect(worker.requests.at(-1)!.headers['x-correlation-id']).toMatch(/^[0-9a-f-]{36}$/);

    const anonymous = new LocalWorkerClient({ baseUrl: worker.url });
    expect(await anonymous.healthLive()).toEqual({ status: 'ok' });
    const e = await errorOf(anonymous.models());
    expect(e).toBeInstanceOf(LocalWorkerError);
    expect(e).toMatchObject({ code: 'UNAUTHORIZED', status: 401 });
    expect(e.message).not.toContain(TOKEN);
    expect((await client.healthLive()).status).toBe('ok');
    expect(worker.requests.at(-1)!.headers.authorization).toBeUndefined();
  });
  it('reads readiness for 200 and 503, worker, resources, models, one profile and job metrics', async () => {
    expect(await client.healthReady()).toMatchObject({ ready: true, protocolVersion: '2.1', status: 'READY', slots: { max: 1 } });
    worker.ready = false;
    expect(await client.healthReady()).toMatchObject({ ready: false, draining: true, reasons: ['DRAINING'] });
    const info = await client.worker();
    expect(validateWorker(info), JSON.stringify(validateWorker.errors)).toBe(true);
    expect(validateResources(await client.resources())).toBe(true);
    expect((await client.models()).map((m) => m.profileKey)).toEqual(MODELS.map((m) => m.profileKey));
    expect(await client.modelCapabilities('ltx25.mlx.q4')).toMatchObject({ profileRevision: '2026-12-12.3', inputRoles: { IMAGE_TO_VIDEO: ['keyframe'] } });
    expect(await errorOf(client.modelCapabilities('nope/../x'))).toMatchObject({ code: 'MODEL_NOT_INSTALLED', status: 404 });
    const task = await provider().submit(request());
    expect(await client.jobMetrics(task.externalId)).toMatchObject({ queuedAt: '2026-12-12T00:00:00Z', loadSec: null });
    expect(await errorOf(client.getJob('missing'))).toMatchObject({ code: 'JOB_NOT_FOUND', status: 404 });
    expect(await errorOf(client.getJob('../etc'))).toMatchObject({ code: 'INVALID_JOB_ID' });
    expect(await client.findJobByIdempotencyKey('unknown:key')).toBeUndefined();
  });
});

describe('LocalWorkerClient: error mapping', () => {
  const job = async (): Promise<WorkerJobRequest> => (await provider().buildJobRequest(request())).request;

  it('429 and 503 are TransientProviderError with the worker code and Retry-After', async () => {
    worker.failNext('POST', /^\/v1\/jobs$/, { kind: 'http', status: 429, code: 'QUEUE_FULL', retryAfter: 7 });
    const full = await errorOf(client.submitJob(await job()));
    expect(full).toBeInstanceOf(TransientProviderError);
    expect(full).toMatchObject({ code: 'QUEUE_FULL', status: 429, retryAfterSec: 7, retryable: true });
    for (const code of ['DISK_LOW', 'MEMORY_PRESSURE', 'DRAINING']) {
      worker.failNext('POST', /^\/v1\/jobs$/, { kind: 'http', status: 503, code, retryAfter: 30 });
      const e = await errorOf(client.submitJob(await job()));
      expect(e).toBeInstanceOf(TransientProviderError);
      expect(e).toMatchObject({ code, status: 503, retryAfterSec: 30 });
    }
    worker.failNext('GET', /^\/v1\/models$/, { kind: 'http', status: 503, code: 'DRAINING' });
    expect(await errorOf(client.models())).toBeInstanceOf(TransientProviderError);
    expect(worker.jobs.size).toBe(0);
  });
  it('a worker that is not listening is transient, never SUBMIT_UNKNOWN: nothing was sent', async () => {
    const down = new LocalWorkerClient({ baseUrl: `http://127.0.0.1:${await closedPort()}`, token: TOKEN, reconcileDelayMs: 1 });
    const e = await errorOf(down.submitJob(await job()));
    expect(e).toBeInstanceOf(TransientProviderError);
    expect(e).not.toBeInstanceOf(SubmitUnknownError);
    expect(e.code).toBe('WORKER_UNREACHABLE');
    expect(await errorOf(down.models())).toBeInstanceOf(TransientProviderError);
  });
  it('422 contract errors and 409 are non-retryable and carry the worker code', async () => {
    for (const code of ['INVALID_REQUEST', 'MODEL_NOT_INSTALLED', 'CAPABILITY_UNSUPPORTED', 'PROFILE_REVISION_MISMATCH', 'INVALID_ASSET', 'OUTPUT_UNSUPPORTED']) {
      worker.failNext('POST', /^\/v1\/jobs$/, { kind: 'http', status: 422, code });
      const e = await errorOf(client.submitJob(await job()));
      expect(e).toBeInstanceOf(LocalWorkerError);
      expect(e).not.toBeInstanceOf(TransientProviderError);
      expect(e).toMatchObject({ code, status: 422, retryable: false });
      expect(e.correlationId).toBeTruthy();
    }
    // Same idempotency key, different content: the real 409 path of the worker.
    const first = await job();
    await client.submitJob(first);
    const conflict = await errorOf(client.submitJob({ ...first, executionMode: 'HYBRID' }));
    expect(conflict).toBeInstanceOf(LocalWorkerError);
    expect(conflict).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', status: 409 });
    expect(worker.jobs.size).toBe(1);
  });
  it('lost response after acceptance: reconciles by idempotency key and continues with that job', async () => {
    const r = await job();
    worker.failNext('POST', /^\/v1\/jobs$/, { kind: 'drop-after' });
    const status = await client.submitJob(r, { correlationId: 'attempt-x' });
    expect(status).toMatchObject({ workerJobId: 'job_1', status: 'QUEUED' });
    expect(worker.jobs.size).toBe(1);
    const lookup = worker.requests.at(-1)!;
    expect(lookup.method).toBe('GET');
    expect(lookup.headers['x-correlation-id']).toBe('attempt-x');
    expect(worker.posts()).toHaveLength(1); // looked up, not re-posted
  });
  it('timeout after the worker accepted, and an accepted answer with an unreadable body, are reconciled too', async () => {
    const slow = new LocalWorkerClient({ baseUrl: worker.url, token: TOKEN, submitTimeoutMs: 150, reconcileDelayMs: 10 });
    worker.failNext('POST', /^\/v1\/jobs$/, { kind: 'hang-after' });
    expect((await slow.submitJob(await job())).workerJobId).toBe('job_1');
    worker.failNext('POST', /^\/v1\/jobs$/, { kind: 'garbage-after' });
    expect((await client.submitJob(await job())).workerJobId).toBe('job_2');
    expect(worker.jobs.size).toBe(2);
  });
  it('lost request (404 on reconcile) is SubmitUnknownError, not a retry', async () => {
    worker.failNext('POST', /^\/v1\/jobs$/, { kind: 'drop-before' });
    const e = await errorOf(client.submitJob(await job()));
    expect(e).toBeInstanceOf(SubmitUnknownError);
    expect(e).not.toBeInstanceOf(TransientProviderError);
    expect(worker.jobs.size).toBe(0);
    expect(worker.posts()).toHaveLength(1);
    expect(worker.requests.filter((r) => r.method === 'GET' && r.path === '/v1/jobs')).toHaveLength(3); // reconcileAttempts
  });
  it('timeout with nothing accepted, and a worker that stays unreachable, are SubmitUnknownError', async () => {
    const slow = new LocalWorkerClient({ baseUrl: worker.url, token: TOKEN, submitTimeoutMs: 150, timeoutMs: 150, reconcileAttempts: 2, reconcileDelayMs: 10 });
    worker.failNext('POST', /^\/v1\/jobs$/, { kind: 'hang-before' });
    expect(await errorOf(slow.submitJob(await job()))).toBeInstanceOf(SubmitUnknownError);

    const r = await job();
    let calls = 0;
    const reset = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });
    const dead = new LocalWorkerClient({ baseUrl: worker.url, token: TOKEN, reconcileAttempts: 2, reconcileDelayMs: 1, fetch: async () => { calls += 1; throw reset; } });
    const e = await errorOf(dead.submitJob(r));
    expect(e).toBeInstanceOf(SubmitUnknownError);
    expect(e.message).toContain('unreachable');
    expect(calls).toBe(3); // 1 POST + 2 lookups
  });
  it('a 500 on submit is retryable only once the key lookup proves nothing was stored', async () => {
    worker.failNext('POST', /^\/v1\/jobs$/, { kind: 'http', status: 500, code: 'INTERNAL' });
    const e = await errorOf(client.submitJob(await job()));
    expect(e).toBeInstanceOf(TransientProviderError);
    expect(e).toMatchObject({ code: 'INTERNAL', status: 500 });
    worker.failNext('POST', /^\/v1\/jobs$/, { kind: 'http', status: 500, code: 'INTERNAL' });
    worker.failNext('GET', /^\/v1\/jobs\?/, { kind: 'http', status: 503, code: 'DRAINING' }, 3);
    expect(await errorOf(client.submitJob(await job()))).toBeInstanceOf(SubmitUnknownError);
  });
});

describe('LocalWorkerProvider: identity, capabilities, cost', () => {
  it('is a LOCAL / FREE provider keyed local-worker with a zero estimate', async () => {
    const p = provider();
    expect(p).toMatchObject({ key: 'local-worker', location: 'LOCAL', billing: 'FREE' });
    expect(await p.estimateCost(request({ durationSec: 60 }))).toEqual({ currency: 'USD', upperBoundMicros: 0, priceVersion: 'local-free' });
  });
  it('lists capabilities of enabled profiles, normalised, ignoring wire names the internal union lacks', async () => {
    const caps = await provider().capabilities();
    expect([...caps].sort()).toEqual(['CHARACTER_REPLACE', 'IMAGE_EDIT', 'IMAGE_GENERATE', 'IMAGE_TO_VIDEO', 'QUALITY_CHECK', 'SCRIPT', 'STT', 'TEXT_TO_VIDEO']);
    expect(caps).not.toContain('MOTION_TRANSFER'); // wan22.animate.mlx.move is disabled on the worker
    expect(toWireCapability('CHARACTER_REPLACE')).toBe('CHARACTER_REPLACEMENT');
    expect(fromWireCapability('CHARACTER_REPLACEMENT')).toBe('CHARACTER_REPLACE');
    expect(fromWireCapability('AUDIO_TO_VIDEO')).toBe('AUDIO_TO_VIDEO');
    expect(fromWireCapability('VOICE_CLONE')).toBeUndefined();
    expect(toWireCapability('NOT_A_CAPABILITY')).toBeUndefined();
  });
});

describe('LocalWorkerProvider.submit: jobRequest', () => {
  it('sends a schema-valid request for a text-only capability and drops options the schema does not allow', async () => {
    const req = request({ seed: 42, options: { language: 'ko', negativePrompt: 'blurry', format: 'SHORTS', claims: [{ id: 'c1' }], commercial: true, command: 'rm -rf /' } });
    const task = await provider().submit(req);
    expect(task).toEqual({ externalId: 'job_1', state: 'QUEUED' });
    const sent = worker.jobRequests()[0]!;
    expect(validateJobRequest(sent), JSON.stringify(validateJobRequest.errors)).toBe(true);
    expect(sent).toMatchObject({
      attemptId: req.attemptId, profileKey: 'qwen35.9b.mlx', profileRevision: '2026-12-12.1', capability: 'SCRIPT',
      requiredCapabilities: ['SCRIPT'], executionMode: 'LOCAL_ONLY', inputs: [], output: {},
    });
    expect(sent.parameters).toEqual({ prompt: '여름 신상품 15초 광고', negativePrompt: 'blurry', language: 'ko', seed: 42 });
    expect(sent.manifestSha256).toBe(manifestOf(sent));
    // requiredMarks (keyframe product check) passes through as a schema-valid list.
    await provider().submit(request({ capability: 'QUALITY_CHECK', options: { requiredMarks: ['POCKET 4'] } }));
    const check = worker.jobRequests()[1]!;
    expect(validateJobRequest(check), JSON.stringify(validateJobRequest.errors)).toBe(true);
    expect(check.parameters.requiredMarks).toEqual(['POCKET 4']);
    // forbiddenText (explainer scene check) passes through; an empty list is left out.
    await provider().submit(request({ capability: 'QUALITY_CHECK', options: { forbiddenText: ['ACME', 'Brand X'] } }));
    await provider().submit(request({ capability: 'QUALITY_CHECK', options: { forbiddenText: [] } }));
    const [withTerms, withoutTerms] = worker.jobRequests().slice(2);
    expect(validateJobRequest(withTerms), JSON.stringify(validateJobRequest.errors)).toBe(true);
    expect(withTerms!.parameters.forbiddenText).toEqual(['ACME', 'Brand X']);
    expect(withoutTerms!.parameters).not.toHaveProperty('forbiddenText');
    expect(sent.manifestSha256).toBe(localWorkerManifestSha256(sent));
    expect(sent.idempotencyKey).toBe(`${req.attemptId}:${sent.manifestSha256}`);
    expect(worker.posts()[0]!.headers['x-correlation-id']).toBe(req.attemptId);
  });
  it('image-to-video: role by position, output snapped to a supported tuple, fps from the profile', async () => {
    await provider().submit(i2v());
    const sent = worker.jobRequests()[0]!;
    expect(validateJobRequest(sent), JSON.stringify(validateJobRequest.errors)).toBe(true);
    expect(sent.inputs).toEqual([{ role: 'keyframe', assetId: 'keyframe-1', sha256: sha256(PNG) }]);
    expect(sent.output).toEqual({ width: 480, height: 848, fps: 24, durationMs: 3000 }); // 1080x1920 asked, portrait tuple chosen
    expect(sent).toMatchObject({ capability: 'IMAGE_TO_VIDEO', profileRevision: '2026-12-12.3' });
  });
  it('sends a whole supported tuple: the tuple fps, and only the keys the tuple defines', async () => {
    // The worker matches width, height and fps exactly, so an fps wish cannot override the tuple.
    const built = await provider().buildJobRequest(i2v({ width: 848, height: 480, options: { fps: 30 } }));
    expect(built.request.output).toEqual({ width: 848, height: 480, fps: 24, durationMs: 3000 });
    // Image tuples leave fps and duration null: neither may appear in the request.
    const image = { ...MODELS.find((m) => m.profileKey === 'flux2.klein4b.mlx')!, profileKey: 'mock.image', supportedOutputs: [
      { width: 1024, height: 1024, fps: null, minDurationMs: null, maxDurationMs: null },
      { width: 768, height: 1344, fps: null, minDurationMs: null, maxDurationMs: null },
      { width: 1344, height: 768, fps: null, minDurationMs: null, maxDurationMs: null },
    ] };
    worker.models = [...MODELS, image];
    const p = provider();
    expect((await p.submit(request({ capability: 'IMAGE_GENERATE', modelKey: 'mock.image', durationSec: 3, options: { fps: 24 } }))).state).toBe('QUEUED');
    expect(worker.jobRequests().at(-1)!.output).toEqual({ width: 768, height: 1344 }); // 1080x1920 asked
    expect((await p.buildJobRequest(request({ capability: 'IMAGE_GENERATE', modelKey: 'mock.image', width: 1000, height: 1000 }))).request.output).toEqual({ width: 1024, height: 1024 });
    // Duration is never clamped: outside the tuple's range the worker says so.
    expect(await errorOf(p.submit(i2v({ durationSec: 8 })))).toMatchObject({ code: 'OUTPUT_UNSUPPORTED', status: 422 });
    expect(worker.jobRequests().at(-1)!.output).toEqual({ width: 480, height: 848, fps: 24, durationMs: 8000 });
  });
  it('exact mode sends the requested size and fps and surfaces OUTPUT_UNSUPPORTED; no tuples = pass-through', async () => {
    const e = await errorOf(provider({ outputFit: 'exact' }).submit(i2v({ options: { fps: 30 } })));
    expect(e).toBeInstanceOf(LocalWorkerError);
    expect(e).toMatchObject({ code: 'OUTPUT_UNSUPPORTED', status: 422 });
    expect(worker.jobRequests()[0]!.output).toEqual({ width: 1080, height: 1920, fps: 30, durationMs: 3000 });
    expect((await provider().buildJobRequest(request({ capability: 'IMAGE_GENERATE', modelKey: 'flux2.klein4b.mlx' }))).request.output).toEqual({ width: 1080, height: 1920 });
  });
  it('explicit options.inputRoles, CHARACTER_REPLACE → CHARACTER_REPLACEMENT, executionMode and requiredCapabilities', async () => {
    assets.set('char-1', { bytes: PNG, sha256: sha256(PNG), ext: 'png' });
    assets.set('mask-1', { bytes: new Uint8Array([7]), sha256: sha256(new Uint8Array([7])), ext: 'png' });
    const req = request({
      capability: 'CHARACTER_REPLACE', modelKey: 'wan22.animate.mlx.mix', inputAssetIds: ['char-1', 'motion-1', 'mask-1'], durationSec: 2,
      options: { inputRoles: { 'char-1': 'character_image', 'motion-1': 'source_video', 'mask-1': 'mask' }, executionMode: 'HYBRID', requiredCapabilities: ['CHARACTER_REPLACE'], motionCaption: 'a person dancing' },
    });
    await provider().submit(req);
    const sent = worker.jobRequests()[0]!;
    expect(validateJobRequest(sent), JSON.stringify(validateJobRequest.errors)).toBe(true);
    expect(sent).toMatchObject({ capability: 'CHARACTER_REPLACEMENT', requiredCapabilities: ['CHARACTER_REPLACEMENT'], executionMode: 'HYBRID' });
    expect(sent.inputs.map((i) => `${i.role}=${i.assetId}`)).toEqual(['character_image=char-1', 'source_video=motion-1', 'mask=mask-1']);
    expect(sent.parameters.motionCaption).toBe('a person dancing');
    expect(sent.output).toEqual({ width: 1080, height: 1920, durationMs: 2000 });
  });
  it('refuses, before anything is sent, values the schema would reject', async () => {
    const p = provider();
    for (const req of [
      request({ prompt: 'x'.repeat(16001) }),
      request({ options: { language: 'k' } }),
      request({ seed: -1 }),
      request({ seed: 1.5 }),
      request({ options: { requiredMarks: ['x'.repeat(33)] } }),
      request({ options: { requiredMarks: 'POCKET 4' } }),
      request({ options: { forbiddenText: ['x'.repeat(33)] } }),
      request({ options: { forbiddenText: Array(9).fill('ACME') } }),
      request({ options: { requiredCapabilities: ['IMAGE_TO_VIDEO'] } }), // not offered by this profile
      request({ capability: 'TTS' }), // profile is SCRIPT / QUALITY_CHECK only
      request({ attemptId: '' }),
    ]) {
      const e = await errorOf(p.submit(req));
      expect(e).toBeInstanceOf(LocalWorkerError);
      expect(e).not.toBeInstanceOf(TransientProviderError);
      expect(['INVALID_REQUEST', 'CAPABILITY_UNSUPPORTED']).toContain(e.code);
    }
    expect(await errorOf(p.submit(request({ modelKey: 'not.installed' })))).toMatchObject({ code: 'MODEL_NOT_INSTALLED' });
    expect(worker.posts()).toHaveLength(0);
  });
  it('freezes the profile revision from the inventory snapshot; a worker upgrade is a visible mismatch', async () => {
    const p = provider({ models: await client.models() });
    worker.models = MODELS.map((m) => (m.profileKey === 'qwen35.9b.mlx' ? { ...m, profileRevision: '2027-01-01.1' } : m));
    expect(await errorOf(p.submit(request()))).toMatchObject({ code: 'PROFILE_REVISION_MISMATCH', status: 422 });
    await p.refreshInventory();
    expect((await p.submit(request())).state).toBe('QUEUED');
    expect(worker.jobRequests().at(-1)!.profileRevision).toBe('2027-01-01.1');
  });
});

describe('LocalWorkerProvider.submit: inputs and staging', () => {
  it('stages each input as <stagingDir>/<assetId>.<ext> with the exact bytes before submitting', async () => {
    mkdirSync(stagingDir, { recursive: true });
    writeFileSync(join(stagingDir, 'keyframe-1.jpg'), 'stale copy under another extension');
    await provider().submit(i2v());
    expect(readdirSync(stagingDir)).toEqual(['keyframe-1.png']); // one file per asset, no temp file left
    expect(sha256(readFileSync(join(stagingDir, 'keyframe-1.png')))).toBe(sha256(PNG));
    expect(worker.jobs.get('job_1')!.request.inputs[0]!.sha256).toBe(sha256(PNG)); // the fake re-hashed the staged file
    expect(resolved).toEqual([`${WS}/keyframe-1`]);
  });
  it('does not rewrite a file that is already staged with the same content, and replaces a symlink or stale content', async () => {
    const p = provider();
    await p.submit(i2v());
    const file = join(stagingDir, 'keyframe-1.png');
    const inode = statSync(file).ino;
    await p.submit(i2v()); // a second job on the same asset while the first is still QUEUED
    expect(statSync(file).ino).toBe(inode);
    writeFileSync(file, 'tampered');
    await p.submit(i2v());
    expect(sha256(readFileSync(file))).toBe(sha256(PNG));
    rmSync(file);
    writeFileSync(join(root, 'elsewhere.png'), PNG);
    symlinkSync(join(root, 'elsewhere.png'), file);
    await p.submit(i2v());
    expect(lstatSync(file).isSymbolicLink()).toBe(false);
    expect(worker.jobs.size).toBe(4);
  });
  it('stages from a file path as well as from bytes', async () => {
    const source = join(root, 'source.mp4');
    writeFileSync(source, MP4);
    assets.set('audio-1', { path: source, sha256: sha256(MP4), ext: '.MP4' });
    await provider().submit(request({ capability: 'STT', modelKey: 'whisper.local', inputAssetIds: ['audio-1'], prompt: undefined }));
    expect(readFileSync(join(stagingDir, 'audio-1.mp4')).equals(Buffer.from(MP4))).toBe(true);
    expect(worker.jobRequests()[0]).toMatchObject({ inputs: [{ role: 'audio', assetId: 'audio-1', sha256: sha256(MP4) }], parameters: {}, output: {} });
  });
  it('content that does not match the recorded sha256 is refused and nothing is staged or sent', async () => {
    assets.set('keyframe-1', { bytes: PNG, sha256: sha256('something else'), ext: 'png' });
    const e = await errorOf(provider().submit(i2v()));
    expect(e).toBeInstanceOf(LocalWorkerError);
    expect(e.code).toBe('INVALID_ASSET');
    expect(existsSync(stagingDir) ? readdirSync(stagingDir) : []).toEqual([]);
    expect(worker.posts()).toHaveLength(0);
  });
  it('rejects a request whose assets cannot fill the required roles before resolving, staging or sending', async () => {
    const p = provider();
    const cases: GenerateRequest[] = [
      i2v({ inputAssetIds: [] }), // keyframe missing
      i2v({ inputAssetIds: ['keyframe-1', 'motion-1'] }), // one role, two assets, no explicit mapping
      i2v({ options: { inputRoles: { 'other-asset': 'keyframe' } } }), // listed asset has no role
      i2v({ options: { inputRoles: { 'keyframe-1': 'reference' } } }), // required role keyframe unfilled
      i2v({ inputAssetIds: ['../../etc/passwd'] }),
      i2v({ inputAssetIds: ['keyframe-1', 'keyframe-1'], options: { inputRoles: { 'keyframe-1': 'keyframe' } } }),
      request({ capability: 'MOTION_TRANSFER', modelKey: 'wan22.animate.mlx.move', inputAssetIds: ['motion-1'] }),
    ];
    for (const req of cases) {
      const e = await errorOf(p.submit(req));
      expect(e).toBeInstanceOf(LocalWorkerError);
      expect(e.code).toBe('INVALID_ASSET');
    }
    expect(resolved).toEqual([]);
    expect(existsSync(stagingDir)).toBe(false);
    expect(worker.posts()).toHaveLength(0);
  });
  it('an asset that is unknown, or belongs to another workspace, is refused', async () => {
    expect(await errorOf(provider().submit(i2v({ inputAssetIds: ['ghost'] })))).toMatchObject({ code: 'INVALID_ASSET' });
    expect(await errorOf(provider().submit(i2v({ workspaceId: 'ws-2' })))).toMatchObject({ code: 'INVALID_ASSET' });
    expect(await errorOf(provider({ resolveInput: undefined }).submit(i2v()))).toMatchObject({ code: 'INVALID_ASSET' });
    expect(worker.posts()).toHaveLength(0);
  });
  it('refuses a registered keyframe whose resolved hash changed before staging', async () => {
    const wrongHash = 'a'.repeat(64);
    const err = await errorOf(provider().submit(i2v({ options: { expectedInputSha256: { 'keyframe-1': wrongHash } } })));
    expect(err).toMatchObject({ code: 'INVALID_ASSET' });
    expect(existsSync(stagingDir)).toBe(false);
    expect(worker.posts()).toHaveLength(0);
  });
  it('an artifact this provider produced can be the next input by its sha256 (keyframe → video)', async () => {
    const p = provider();
    const image = await p.submit(request({ capability: 'IMAGE_GENERATE', modelKey: 'flux2.klein4b.mlx' }));
    worker.succeed(image.externalId, [{ role: 'image', ext: 'png', contentType: 'image/png', data: PNG }]);
    const key = (await p.result(image)).artifacts[0]!;
    await p.submit(i2v({ inputAssetIds: [key.sha256!] }));
    expect(readdirSync(stagingDir)).toEqual([`${key.sha256}.png`]);
    expect(worker.jobRequests()[1]!.inputs).toEqual([{ role: 'keyframe', assetId: key.sha256, sha256: sha256(PNG) }]);
    expect(resolved).toEqual([]); // never asked the asset store
    expect(await errorOf(p.submit(i2v({ inputAssetIds: [key.sha256!], workspaceId: 'ws-2' })))).toMatchObject({ code: 'INVALID_ASSET' });
  });
});

describe('LocalWorkerProvider: idempotency', () => {
  it('resubmitting the same attempt returns the same worker job', async () => {
    const p = provider();
    const req = i2v();
    const first = await p.submit(req);
    const again = await p.submit(structuredClone(req));
    expect(again.externalId).toBe(first.externalId);
    expect(worker.jobs.size).toBe(1);
    const [a, b] = worker.jobRequests();
    expect(b).toEqual(a);
    // A new attempt of the same content is a new key and a new job.
    const other = await p.submit({ ...req, attemptId: 'attempt-other' });
    expect(other.externalId).not.toBe(first.externalId);
    expect(worker.jobRequests()[2]!.manifestSha256).toBe(a!.manifestSha256);
  });
  it('submit() continues with the reconciled job after a lost response and raises SubmitUnknownError otherwise', async () => {
    const p = provider();
    worker.failNext('POST', /^\/v1\/jobs$/, { kind: 'drop-after' });
    expect(await p.submit(request())).toEqual({ externalId: 'job_1', state: 'QUEUED' });
    worker.failNext('POST', /^\/v1\/jobs$/, { kind: 'drop-before' });
    expect(await errorOf(p.submit(request()))).toBeInstanceOf(SubmitUnknownError);
    worker.failNext('POST', /^\/v1\/jobs$/, { kind: 'http', status: 429, code: 'QUEUE_FULL', retryAfter: 1 });
    expect(await errorOf(p.submit(request()))).toBeInstanceOf(TransientProviderError);
    expect(worker.jobs.size).toBe(1);
  });
});

describe('LocalWorkerProvider: status, result, cancel', () => {
  it('maps worker states to task states; only 404 and the wire state SUBMIT_UNKNOWN are UNKNOWN', async () => {
    const p = provider();
    const task = await p.submit(request());
    const seen: Record<string, string> = {};
    for (const s of ['QUEUED', 'LOADING', 'RUNNING', 'CANCEL_REQUESTED', 'CANCELLED', 'FAILED', 'SUBMIT_UNKNOWN'] as const) {
      worker.setStatus(task.externalId, s, s === 'FAILED' || s === 'SUBMIT_UNKNOWN' ? { error: { code: 'GPU_OOM', retryable: false, message: 'out of memory' } } : {});
      expect(validateJobStatus(worker.jobs.get(task.externalId)!.status)).toBe(true);
      seen[s] = await p.status(task);
    }
    worker.succeed(task.externalId, [{ role: 'json', ext: 'json', contentType: 'application/json', data: '{}' }]);
    seen.SUCCEEDED = await p.status(task);
    expect(seen).toEqual({
      QUEUED: 'QUEUED', LOADING: 'RUNNING', RUNNING: 'RUNNING', CANCEL_REQUESTED: 'RUNNING', CANCELLED: 'CANCELED',
      FAILED: 'FAILED', SUBMIT_UNKNOWN: 'UNKNOWN', SUCCEEDED: 'SUCCEEDED',
    });
    expect(mapWorkerState('SOMETHING_NEW')).toBe('UNKNOWN');
    expect(await p.status({ externalId: 'job_999', state: 'QUEUED' })).toBe('UNKNOWN');
  });
  it('status() throws a transient error while the worker is busy or unreachable, so the poll loop retries instead of halting', async () => {
    const p = provider();
    const task = await p.submit(request());
    for (const [status, code] of [[503, 'DRAINING'], [429, 'QUEUE_FULL'], [500, 'INTERNAL']] as const) {
      worker.failNext('GET', /^\/v1\/jobs\/job_1$/, { kind: 'http', status, code });
      const e = await errorOf(p.status(task));
      expect(e).toBeInstanceOf(TransientProviderError);
      expect(e).toMatchObject({ code, status });
    }
    expect(await p.status(task)).toBe('QUEUED'); // the job is still there once the worker answers again
    worker.failNext('GET', /^\/v1\/jobs\/job_1$/, { kind: 'http', status: 401, code: 'UNAUTHORIZED' });
    const denied = await errorOf(p.status(task));
    expect(denied).toBeInstanceOf(LocalWorkerError);
    expect(denied).not.toBeInstanceOf(TransientProviderError);
    await worker.stop();
    expect(await errorOf(p.status(task))).toBeInstanceOf(TransientProviderError);
    expect(await errorOf(p.result(task))).toBeInstanceOf(TransientProviderError);
  });
  it('status / result / cancel work on a fresh provider that never saw the submit (resume after restart)', async () => {
    const task = await provider().submit(i2v());
    const resumed = provider();
    expect(await resumed.status({ externalId: task.externalId, state: 'RUNNING' })).toBe('QUEUED');
    await resumed.cancel({ externalId: task.externalId, state: 'RUNNING' });
    expect(await resumed.status({ externalId: task.externalId, state: 'RUNNING' })).toBe('RUNNING');
    worker.succeed(task.externalId, [{ role: 'video', ext: 'mp4', contentType: 'video/mp4', data: MP4 }]);
    expect((await resumed.result({ externalId: task.externalId, state: 'RUNNING' })).artifacts).toEqual([
      { uri: 'acs-local://jobs/job_1/video.mp4', mime: 'video/mp4', sha256: sha256(MP4), bytes: MP4.length },
    ]);
  });
  it('spaces polls of one job by minPollIntervalMs', async () => {
    const p = provider({ minPollIntervalMs: 120 });
    const task = await p.submit(request());
    const t0 = Date.now();
    await p.status(task);
    await p.status(task);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(110);
  });
  it('maps media artifacts to acs-local:// URIs with mime, sha256 and bytes', async () => {
    const p = provider();
    const task = await p.submit(i2v());
    const made = worker.succeed(task.externalId, [
      { role: 'preview', ext: 'png', contentType: 'image/png', data: PNG },
      { role: 'video', ext: 'mp4', contentType: 'video/mp4', data: MP4 },
    ]);
    expect(validateJobStatus(worker.jobs.get(task.externalId)!.status)).toBe(true);
    const { artifacts, actualCost } = await p.result(task);
    expect(artifacts).toEqual([
      { uri: 'acs-local://jobs/job_1/video.mp4', mime: 'video/mp4', sha256: sha256(MP4), bytes: MP4.length }, // primary first
      { uri: 'acs-local://jobs/job_1/preview.png', mime: 'image/png', sha256: sha256(PNG), bytes: PNG.length },
    ]);
    expect(actualCost).toEqual({ currency: 'USD', micros: 0 });
    expect(readFileSync(localArtifactPath(artifactDir, artifacts[0]!.uri)).equals(Buffer.from(MP4))).toBe(true);
    expect(localArtifactUri(made[1]!.objectKey)).toBe(artifacts[0]!.uri);
  });
  it('reads application/json artifacts: the runner envelope is unwrapped for SCRIPT / QUALITY_CHECK, kept whole for STT', async () => {
    const p = provider();
    const storyboard = { title: '여름', scenes: [{ sceneId: 's1', durationMs: 3000 }] };
    const script = await p.submit(request());
    worker.succeed(script.externalId, [{ role: 'json', ext: 'json', contentType: 'application/json', data: JSON.stringify({ text: '```json…```', json: storyboard }) }]);
    const a = (await p.result(script)).artifacts[0]!;
    expect(a).toMatchObject({ uri: 'acs-local://jobs/job_1/json.json', mime: 'application/json' });
    expect(a.json).toEqual(storyboard);

    const qa = await p.submit(request({ capability: 'QUALITY_CHECK' }));
    worker.succeed(qa.externalId, [{ role: 'json', ext: 'json', contentType: 'application/json', data: JSON.stringify({ text: 'not parseable', json: null }) }]);
    expect((await p.result(qa)).artifacts[0]!.json).toEqual({ text: 'not parseable', json: null }); // no structured part to use

    writeFileSync(join(root, 'a.wav'), MP4);
    assets.set('audio-1', { path: join(root, 'a.wav'), sha256: sha256(MP4), ext: 'wav' });
    const stt = await p.submit(request({ capability: 'STT', modelKey: 'whisper.local', inputAssetIds: ['audio-1'] }));
    const transcript = { text: '안녕하세요', json: { segments: [] }, language: 'ko' };
    worker.succeed(stt.externalId, [{ role: 'json', ext: 'json', contentType: 'application/json', data: JSON.stringify(transcript) }]);
    expect((await p.result(stt)).artifacts[0]!.json).toEqual(transcript);

    // A provider that did not submit the job (process restart) still unwraps the exact {"text","json"} envelope.
    expect((await provider().result(script)).artifacts[0]!.json).toEqual(storyboard);
    expect((await provider().result(stt)).artifacts[0]!.json).toEqual(transcript);
  });
  it('refuses a JSON artifact that is missing, altered, or reached through a symlink out of the artifact dir', async () => {
    const p = provider();
    const task = await p.submit(request());
    worker.succeed(task.externalId, [{ role: 'json', ext: 'json', contentType: 'application/json', data: '{"json":{"ok":true}}' }]);
    const file = join(artifactDir, 'jobs', task.externalId, 'json.json');
    writeFileSync(file, '{"json":{"ok":false}}');
    expect(await errorOf(p.result(task))).toMatchObject({ code: 'OUTPUT_INVALID' });
    rmSync(file);
    expect(await errorOf(p.result(task))).toMatchObject({ code: 'ARTIFACT_UNAVAILABLE' });
    writeFileSync(join(root, 'outside.json'), '{"json":{"ok":true}}');
    symlinkSync(join(root, 'outside.json'), file);
    expect(await errorOf(p.result(task))).toMatchObject({ code: 'INVALID_ARTIFACT_URI' });
  });
  it('result() of a job that did not succeed fails with the worker error code', async () => {
    const p = provider();
    const task = await p.submit(request());
    worker.setStatus(task.externalId, 'FAILED', { error: { code: 'GPU_OOM', retryable: false, message: 'out of memory' } });
    const e = await errorOf(p.result(task));
    expect(e).toBeInstanceOf(LocalWorkerError);
    expect(e).toMatchObject({ code: 'GPU_OOM', retryable: false });
    expect(await p.jobStatus(task)).toMatchObject({ status: 'FAILED', error: { code: 'GPU_OOM' } });
  });
  it('cancel is idempotent: 202 while running, 200 once terminal, silent for an unknown job', async () => {
    const p = provider();
    const task = await p.submit(request());
    await p.cancel(task);
    expect(worker.jobs.get(task.externalId)!.status.status).toBe('CANCEL_REQUESTED');
    expect(await p.status(task)).toBe('RUNNING');
    await p.cancel(task);
    worker.setStatus(task.externalId, 'CANCELLED');
    await p.cancel(task);
    expect(await p.status(task)).toBe('CANCELED');

    const done = await p.submit(request());
    worker.succeed(done.externalId, [{ role: 'json', ext: 'json', contentType: 'application/json', data: '{"json":1}' }]);
    await p.cancel(done); // late cancel leaves a succeeded job unchanged
    expect(await p.status(done)).toBe('SUCCEEDED');
    await expect(p.cancel({ externalId: 'job_999', state: 'RUNNING' })).resolves.toBeUndefined();
    expect(worker.posts(`/v1/jobs/${task.externalId}/cancel`)).toHaveLength(3);
  });
});

describe('localArtifactPath', () => {
  it('resolves an acs-local:// URI under the artifact directory', () => {
    expect(localArtifactPath('/srv/artifacts', 'acs-local://jobs/job_1/video.mp4')).toBe(resolve('/srv/artifacts/jobs/job_1/video.mp4'));
    expect(localArtifactPath('/srv/artifacts/', 'acs-local://jobs/a-b_c/out.v2.json')).toBe(resolve('/srv/artifacts/jobs/a-b_c/out.v2.json'));
  });
  it('refuses anything that could leave the root', () => {
    for (const uri of [
      'acs-local://../secret', 'acs-local://jobs/../../etc/passwd', 'acs-local://jobs/..', 'acs-local://jobs/./x', 'acs-local:///etc/passwd',
      'acs-local://jobs//x', 'acs-local://jobs/a\\..\\b', 'acs-local://jobs/%2e%2e/x', 'acs-local://jobs/a/x?y=1', 'acs-local://jobs', 'acs-local://',
      'file:///etc/passwd', '/etc/passwd', 'jobs/job_1/video.mp4', 'ACS-LOCAL://jobs/a/b', 'acs-local://jobs/a/b\n',
    ]) {
      expect(() => localArtifactPath('/srv/artifacts', uri), uri).toThrowError(LocalWorkerError);
    }
    expect(() => localArtifactUri('../x')).toThrowError(LocalWorkerError);
    expect(() => localArtifactUri('jobs/../x')).toThrowError(LocalWorkerError);
  });
  it('directory defaults follow PROTOCOL.md §6', () => {
    expect(localWorkerDirs({ ACS_LOCAL_HOME: '/data/AIStudio' })).toEqual({ home: '/data/AIStudio', artifactDir: '/data/AIStudio/artifacts', stagingDir: '/data/AIStudio/staging/inputs' });
    expect(localWorkerDirs({ ACS_LOCAL_HOME: '/data/AIStudio', ACS_LOCAL_ARTIFACT_DIR: '/a', ACS_LOCAL_STAGING_DIR: '/s' })).toMatchObject({ artifactDir: '/a', stagingDir: '/s' });
    expect(localWorkerDirs({}).artifactDir).toMatch(/AIStudio\/artifacts$/);
  });
});

describe('localWorkerRegistryEntries / withLocalWorkerEntries', () => {
  const now = new Date('2026-12-12T09:00:00Z');
  const REGISTRY = resolve(__dirname, '../../../model-registry.example.json');
  const by = (entries: ReturnType<typeof localWorkerRegistryEntries>, key: string) => entries.find((e) => e.key === key)!;

  it('builds LOCAL / FREE rows, enabled only for worker-enabled profiles that passed smoke or are allow-listed', () => {
    const entries = localWorkerRegistryEntries(MODELS, { now });
    expect(entries.every((e) => e.provider === 'local-worker' && e.location === 'LOCAL' && e.billing === 'FREE' && !e.isMock && e.prices.length === 0)).toBe(true);
    expect(by(entries, 'qwen35.9b.mlx')).toMatchObject({ enabled: true, benchmarkPassed: true, capabilities: ['SCRIPT', 'QUALITY_CHECK'] }); // enabled + PASS
    expect(by(entries, 'ltx25.mlx.q4')).toMatchObject({ enabled: false, requiresSmokeTest: true, capabilities: ['TEXT_TO_VIDEO', 'IMAGE_TO_VIDEO'] }); // NOT_RUN
    expect(by(entries, 'wan22.animate.mlx.move').enabled).toBe(false); // PASS but disabled on the worker
    expect(by(entries, 'wan22.animate.mlx.mix')).toMatchObject({ enabled: false, capabilities: ['CHARACTER_REPLACE'] }); // FAIL
    expect(by(entries, 'wan22.animate.mlx.move').capabilities).toEqual(['MOTION_TRANSFER']); // CHARACTER_ANIMATION is not an internal capability
    expect(by(entries, 'voice.design.only')).toBeUndefined(); // nothing the internal union knows

    const allowed = localWorkerRegistryEntries(MODELS, { now, allowList: ['ltx25.mlx.q4', 'wan22.animate.mlx.move'] });
    expect(by(allowed, 'ltx25.mlx.q4')).toMatchObject({ enabled: true, benchmarkPassed: false });
    expect(by(allowed, 'wan22.animate.mlx.move').enabled).toBe(false); // the allow-list cannot override the worker's own switch
  });
  it('routes local profiles ahead of mock entries, and falls back to mock when none is runnable', () => {
    const base = loadRegistryFile(REGISTRY, mockRegistryEntries(now));
    const reg = withLocalWorkerEntries(base, localWorkerRegistryEntries(MODELS, { now }));
    expect(reg.models).toHaveLength(base.models.length + 5); // 6 rows, one of which replaces the snapshot's whisper.local
    expect(base.models.find((m) => m.key === 'whisper.local')).toMatchObject({ provider: 'mlx-whisper', enabled: false }); // input untouched
    expect(reg.models.filter((m) => m.key === 'whisper.local')).toMatchObject([{ provider: 'local-worker', enabled: true }]);
    expect(reg.routing.STT!.filter((k) => k === 'whisper.local')).toHaveLength(1);
    const pick = (capability: Parameters<typeof route>[1]['capability'], executionMode: 'LOCAL_ONLY' | 'HYBRID' = 'LOCAL_ONLY') =>
      route(reg, { capability, executionMode, allowCloudFallback: false, now }).selected?.key;
    expect(pick('SCRIPT')).toBe('qwen35.9b.mlx');
    expect(pick('SCRIPT', 'HYBRID')).toBe('qwen35.9b.mlx');
    expect(pick('IMAGE_GENERATE')).toBe('flux2.klein4b.mlx');
    expect(pick('IMAGE_TO_VIDEO')).toBe('mock.local'); // ltx is NOT_RUN and not allow-listed
    expect(reg.routing.IMAGE_TO_VIDEO!.indexOf('ltx25.mlx.q4')).toBeLessThan(reg.routing.IMAGE_TO_VIDEO!.indexOf('mock.local'));
    expect(reg.routing.TEXT_TO_VIDEO).toEqual(['ltx25.mlx.q4']);

    const allowed = withLocalWorkerEntries(base, localWorkerRegistryEntries(MODELS, { now, allowList: ['ltx25.mlx.q4'] }));
    expect(route(allowed, { capability: 'IMAGE_TO_VIDEO', executionMode: 'LOCAL_ONLY', allowCloudFallback: false, now }).selected).toMatchObject({ key: 'ltx25.mlx.q4', provider: 'local-worker' });
    // Without mock entries the rows are simply appended after the real candidates.
    const real = withLocalWorkerEntries(loadRegistryFile(REGISTRY), localWorkerRegistryEntries(MODELS, { now }));
    expect(real.routing.SCRIPT!.at(-1)).toBe('qwen35.9b.mlx');
    expect(route(real, { capability: 'SCRIPT', executionMode: 'LOCAL_ONLY', allowCloudFallback: false, now }).selected?.key).toBe('qwen35.9b.mlx');
  });
  it('never shadows a cloud or mock row, or takes the same key twice', () => {
    const base = loadRegistryFile(REGISTRY, mockRegistryEntries(now));
    const cloud = base.models.find((m) => m.location === 'CLOUD' && !m.isMock)!;
    for (const key of [cloud.key, 'mock.local']) {
      expect(() => withLocalWorkerEntries(base, localWorkerRegistryEntries([{ ...MODELS[0]!, profileKey: key }], { now }))).toThrowError(/Duplicate model key/);
    }
    expect(() => withLocalWorkerEntries(base, localWorkerRegistryEntries([MODELS[0]!, MODELS[0]!], { now }))).toThrowError(/Duplicate model key/);
  });
});
