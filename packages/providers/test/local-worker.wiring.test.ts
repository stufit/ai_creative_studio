import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStudio, createStudioFromEnv, loadLocalInference } from '../../../apps/api/src/studio.factory';
import { FakeWorker } from './local-worker.fake';

/** Opt-in wiring in apps/api/src/studio.factory.ts: ACS_LOCAL_INFERENCE_URL and friends. */
describe('studio factory: local inference wiring', () => {
  let root: string;
  let worker: FakeWorker;
  const closedPort = () => new Promise<number>((done) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); });
  });
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'acs-local-wiring-'));
    worker = new FakeWorker({ token: 'tok', stagingDir: join(root, 'staging/inputs'), artifactDir: join(root, 'artifacts') });
    await worker.start();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await worker.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it('is off unless ACS_LOCAL_INFERENCE_URL is set', async () => {
    expect(await loadLocalInference({ ACS_LOCAL_INFERENCE_TOKEN: 'tok', ACS_LOCAL_HOME: root })).toBeUndefined();
    expect(worker.requests).toHaveLength(0);
    expect(console.warn).not.toHaveBeenCalled();
  });
  it('loads the inventory and builds registry rows, honouring the allow-list and directory defaults', async () => {
    const env = { ACS_LOCAL_INFERENCE_URL: worker.url, ACS_LOCAL_INFERENCE_TOKEN: 'tok', ACS_LOCAL_HOME: root, ACS_LOCAL_PROFILE_ALLOWLIST: ' ltx25.mlx.q4 , ,unknown.key' };
    const local = (await loadLocalInference(env))!;
    expect(local.provider).toMatchObject({ key: 'local-worker', location: 'LOCAL', billing: 'FREE' });
    const enabled = local.entries.filter((e) => e.enabled).map((e) => e.key).sort();
    expect(enabled).toEqual(['flux2.klein4b.mlx', 'ltx25.mlx.q4', 'qwen35.9b.mlx', 'whisper.local']);
    expect(worker.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /v1/models']);
    expect(worker.requests[0]!.headers.authorization).toBe('Bearer tok');
    expect(() => createStudio({ ...env, ACS_ALLOW_MOCK_PROVIDERS: 'true', ACS_SEED_DEMO: 'true' }, undefined, undefined, local)).not.toThrow();
    expect(() => createStudio(env, undefined, undefined, local)).not.toThrow(); // also without mock providers
    const { studio, close } = await createStudioFromEnv({ ...env, ACS_ALLOW_MOCK_PROVIDERS: 'true' });
    expect(studio).toBeDefined();
    await close();
  });
  it('an unreachable, unauthorised or non-loopback worker is logged and the API starts without local profiles', async () => {
    const down = { ACS_LOCAL_INFERENCE_URL: `http://127.0.0.1:${await closedPort()}`, ACS_LOCAL_INFERENCE_TOKEN: 'tok', ACS_LOCAL_HOME: root };
    expect(await loadLocalInference(down)).toBeUndefined();
    expect(await loadLocalInference({ ...down, ACS_LOCAL_INFERENCE_URL: worker.url, ACS_LOCAL_INFERENCE_TOKEN: 'bad-secret-9f3' })).toBeUndefined();
    expect(await loadLocalInference({ ...down, ACS_LOCAL_INFERENCE_URL: 'http://192.168.0.20:8190' })).toBeUndefined();
    expect(console.warn).toHaveBeenCalledTimes(3);
    expect(vi.mocked(console.warn).mock.calls.flat().join(' ')).not.toContain('bad-secret-9f3'); // the token is never logged
    const { studio, close } = await createStudioFromEnv({ ...down, ACS_ALLOW_MOCK_PROVIDERS: 'true', ACS_SEED_DEMO: 'true' });
    expect(studio).toBeDefined();
    await close();
  });
});
