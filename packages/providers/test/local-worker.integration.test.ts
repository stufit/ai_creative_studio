/**
 * Opt-in: talks to a real Local Inference Worker. Skipped unless ACS_LOCAL_INFERENCE_TEST_URL is set.
 *
 *   ACS_LOCAL_INFERENCE_TEST_URL=http://127.0.0.1:8190 ACS_LOCAL_INFERENCE_TEST_TOKEN=... pnpm vitest run packages/providers/test/local-worker.integration.test.ts
 *
 * Read-only by default. Set ACS_LOCAL_INFERENCE_TEST_PROFILE to an installed profile that needs no input asset
 * (SCRIPT, TTS, IMAGE_GENERATE, TEXT_TO_VIDEO) to also run one real job; that loads a model and takes the GPU lock.
 * ACS_LOCAL_INFERENCE_TEST_PROMPT and ACS_LOCAL_INFERENCE_TEST_TIMEOUT_MS (default 15 min) tune that job.
 */
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  LocalWorkerClient, LocalWorkerProvider, fromWireCapability, localArtifactPath, localWorkerDirs, localWorkerRegistryEntries,
} from '../src';
import { validateJobStatus, validateResources, validateWorker } from './local-worker.fake';

const URL_ = process.env.ACS_LOCAL_INFERENCE_TEST_URL;
const PROFILE = process.env.ACS_LOCAL_INFERENCE_TEST_PROFILE;
const TIMEOUT = Number(process.env.ACS_LOCAL_INFERENCE_TEST_TIMEOUT_MS ?? 15 * 60_000);
const NO_INPUT = ['SCRIPT', 'TTS', 'IMAGE_GENERATE', 'TEXT_TO_VIDEO'] as const;

describe.skipIf(!URL_)('real Local Inference Worker (opt-in)', () => {
  const client = () => new LocalWorkerClient({ baseUrl: URL_!, token: process.env.ACS_LOCAL_INFERENCE_TEST_TOKEN ?? process.env.ACS_LOCAL_INFERENCE_TOKEN });

  it('answers health, worker, resources and models as PROTOCOL.md §2 describes', async () => {
    const c = client();
    expect(await c.healthLive()).toEqual({ status: 'ok' });
    const ready = await c.healthReady();
    expect(ready.protocolVersion).toBe('2.1');
    expect(typeof ready.ready).toBe('boolean');
    expect(ready.slots.max).toBe(1);
    expect(validateWorker(await c.worker()), JSON.stringify(validateWorker.errors)).toBe(true);
    expect(validateResources(await c.resources()), JSON.stringify(validateResources.errors)).toBe(true);
    const models = await c.models();
    for (const m of models) {
      expect(m.profileKey).toBeTruthy();
      expect(m.profileRevision).toBeTruthy();
      expect(await c.modelCapabilities(m.profileKey)).toMatchObject({ profileKey: m.profileKey, profileRevision: m.profileRevision });
    }
    expect(localWorkerRegistryEntries(models).every((e) => e.provider === 'local-worker' && e.location === 'LOCAL' && e.billing === 'FREE')).toBe(true);
    await expect(c.modelCapabilities('no.such.profile')).rejects.toMatchObject({ code: 'MODEL_NOT_INSTALLED', status: 404 });
    await expect(c.getJob('no-such-job')).rejects.toMatchObject({ code: 'JOB_NOT_FOUND', status: 404 });
    expect(await c.findJobByIdempotencyKey(`${randomUUID()}:${'0'.repeat(64)}`)).toBeUndefined();
    const p = new LocalWorkerProvider({ client: c, models, ...localWorkerDirs() });
    expect(await p.status({ externalId: 'no-such-job', state: 'QUEUED' })).toBe('UNKNOWN');
  });

  it.skipIf(!PROFILE)('runs one job on ACS_LOCAL_INFERENCE_TEST_PROFILE and returns a resolvable artifact', async () => {
    const c = client();
    const model = await c.modelCapabilities(PROFILE!);
    const wire = model.capabilities.find((k) => (NO_INPUT as readonly string[]).includes(k));
    const capability = wire && fromWireCapability(wire);
    if (!capability) throw new Error(`${PROFILE} offers none of ${NO_INPUT.join(', ')}`);
    const dirs = localWorkerDirs();
    const p = new LocalWorkerProvider({ client: c, models: [model], ...dirs, minPollIntervalMs: 2000 });
    const req = {
      jobId: randomUUID(), attemptId: randomUUID(), workspaceId: 'integration-test', capability, modelKey: PROFILE!, inputAssetIds: [],
      prompt: process.env.ACS_LOCAL_INFERENCE_TEST_PROMPT ?? 'A red paper boat drifting on a calm pond, soft morning light.',
      durationSec: 2, seed: 7, options: { language: 'en' },
    };
    const task = await p.submit(req);
    expect((await p.submit(req)).externalId).toBe(task.externalId); // idempotent replay
    let state = task.state;
    const deadline = Date.now() + TIMEOUT;
    while (state !== 'SUCCEEDED' && state !== 'FAILED' && state !== 'CANCELED' && Date.now() < deadline) state = await p.status(task);
    const status = await p.jobStatus(task);
    expect(validateJobStatus(status), JSON.stringify(validateJobStatus.errors)).toBe(true);
    expect(state, JSON.stringify(status.error)).toBe('SUCCEEDED');
    const { artifacts } = await p.result(task);
    expect(artifacts[0]!.uri).toMatch(/^acs-local:\/\/jobs\//);
    expect(artifacts[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(existsSync(localArtifactPath(dirs.artifactDir, artifacts[0]!.uri))).toBe(true);
    if (artifacts[0]!.mime === 'application/json') expect(artifacts[0]!.json).toBeDefined();
  }, TIMEOUT + 60_000);
});
