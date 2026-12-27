import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { LocalWorkerClient, LocalWorkerProvider, type WorkerModel } from '@acs/providers';
import { FakeWorker } from '../../../../packages/providers/test/local-worker.fake';
import { example } from '../../../../tests/e2e/helpers';
import { groundedClaim } from '../../src/platform/topics/auto-script';
import { articlePassages, fetchTopicArticle } from '../../src/platform/topics/script-sources';
import { platformApp } from './helpers';
import { articleFetch, claimOutput, readyTopic } from './topics-automation-fixtures';

describe('Korean narration previews', () => {
  let app: Awaited<ReturnType<typeof platformApp>>, worker: FakeWorker, directory: string;
  let operator: string, owner: string, viewer: string, outsider: string;
  const models: WorkerModel[] = [
    ['supertonic3.ko', ['F4', 'M1']], ['qwen.tts.1.7b.customvoice', ['sohee']],
  ].map(([profileKey, voiceProfileIds]) => ({
    profileKey: profileKey as string, voiceProfileIds: voiceProfileIds as string[], profileRevision: 'r1',
    executionBackend: 'MLX_NATIVE', capabilities: ['TTS'], inputRoles: { TTS: [] }, supportedOutputs: [],
    modelDigest: null, voiceSettingsDigest: 'a'.repeat(64), smokeStatus: 'PASS', enabled: true,
  }));

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'acs-voice-preview-'));
    const paths = { artifactDir: directory, stagingDir: directory };
    worker = new FakeWorker({ ...paths, models });
    const client = new LocalWorkerClient({ baseUrl: await worker.start() });
    app = await platformApp();
    app.ctx.localWorker = client;
    app.ctx.localProvider = new LocalWorkerProvider({ client, models, ...paths });
    app.ctx.localArtifactDir = directory;
    app.ctx.inference = {
      mode: 'local', worker: { url: worker.url, status: 'connected' }, mockProviders: false, renderer: 'ffmpeg',
      localProfiles: models.map(({ profileKey, capabilities }) => ({ profileKey, capabilities, runnable: true })),
    };
    [operator, owner, viewer, outsider] = await Promise.all(
      ['operator', 'owner', 'viewer', 'other'].map((name) => app.login(`${name}@demo.local`)),
    ) as [string, string, string, string];
  });
  afterAll(async () => {
    await app?.app.close();
    await worker?.stop();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  const endpoint = '/v1/narration/previews';
  const start = (data: Record<string, unknown>, cookie = operator) => app.http().post(endpoint).set('Cookie', cookie).send(data);
  const read = (id: string, cookie = operator) => app.http().get(`${endpoint}/${id}`).set('Cookie', cookie);
  const wav = (byte: number) => {
    const data = Buffer.alloc(44, byte);
    data.write('RIFF', 0);
    data.write('WAVE', 8);
    return data;
  };
  const finish = async (id: string, byte: number) => {
    await expect.poll(() => [...worker.jobs.values()].some((j) => j.request.attemptId === id)).toBe(true);
    const [jobId] = [...worker.jobs].find(([, j]) => j.request.attemptId === id)!;
    worker.succeed(jobId, [{ role: 'audio', ext: 'wav', contentType: 'audio/wav', data: wav(byte) }]);
  };
  const readWav = (id: string) => read(id).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
  });

  it('limits inputs and permissions and reports unavailable voices', async () => {
    const catalog = await app.http().get('/v1/narration/voices').set('Cookie', operator).expect(200);
    expect(catalog.body.voices.filter((v: { available: boolean }) => v.available).map((v: { id: string }) => v.id)).toEqual(['F4', 'sohee', 'M1']);
    await app.http().get('/v1/narration/voices').set('Cookie', viewer).expect(403);
    await start({ voiceProfileId: 'F4' }, viewer).expect(403);
    await start({ voiceProfileId: 'F4', text: '가'.repeat(81) }).expect(422);
    await start({ voiceProfileId: 'F4', text: '한국어\u202e' }).expect(422);
    await start({ voiceProfileId: 'F4', speed: 2 }).expect(422);
    await start({ voiceProfileId: 'clone' }).expect(422);
    const unavailable = await start({ voiceProfileId: 'F2' }).expect(503);
    expect(unavailable.body.reason).toBe('VOICE_UNAVAILABLE');
    expect(worker.jobs.size).toBe(0);
  });

  it('coalesces requests and returns private WAVs only for matching actors, speakers, text and revision', async () => {
    const actor = { userId: 'user_operator', workspaceId: 'ws_demo' };
    const before = await app.studio.listProjects(actor);
    const text = '다른 회원과 공유하지 않는 문장입니다.';
    const a = { voiceProfileId: 'F4', text };
    const [first, duplicate] = await Promise.all([start(a).expect(201), start(a).expect(201)]);
    const id = first.body.id;
    expect(duplicate.body.id).toBe(id);
    await read(id, owner).expect(404);
    await read(id, outsider).expect(404);
    await read(id, viewer).expect(403);
    await read(id).expect(200, { state: 'PENDING' });
    await finish(id, 1);
    await expect.poll(async () => (await read(id)).headers['content-type']).toBe('audio/wav');
    const result = await readWav(id);
    expect(result.headers['cache-control']).toBe('private, no-store');
    expect(result.body).toEqual(wav(1));
    expect((await start(a)).body.id).toBe(id);
    expect(worker.jobRequests()).toHaveLength(1);

    const otherVoice = (await start({ ...a, voiceProfileId: 'sohee' }).expect(201)).body.id;
    const otherText = (await start({ ...a, text: '다른 한국어 대사입니다.' }).expect(201)).body.id;
    expect(new Set([id, otherVoice, otherText]).size).toBe(3);
    await finish(otherVoice, 2);
    await expect.poll(async () => (await read(otherVoice)).headers['content-type']).toBe('audio/wav');
    await finish(otherText, 3);
    await expect.poll(async () => (await read(otherText)).headers['content-type']).toBe('audio/wav');
    expect(worker.jobRequests().find((j) => j.attemptId === otherVoice)).toMatchObject({
      profileKey: 'qwen.tts.1.7b.customvoice', parameters: { voiceProfileId: 'sohee', prompt: text, language: 'ko-KR', seed: 42 },
    });
    const refreshed = models.map((m) => ({ ...m, profileRevision: 'r2' }));
    worker.models = refreshed;
    // A live revision that has not been loaded into production cannot replay an old preview.
    await start(a).expect(503);
    await app.ctx.localProvider!.refreshInventory();
    const afterUpgrade = (await start(a).expect(201)).body.id;
    expect(afterUpgrade).not.toBe(id);
    await finish(afterUpgrade, 4);
    await expect.poll(async () => (await read(afterUpgrade)).headers['content-type']).toBe('audio/wav');
    worker.models = refreshed.map((m) => ({ ...m, voiceSettingsDigest: 'b'.repeat(64) }));
    await start(a).expect(503);
    await app.ctx.localProvider!.refreshInventory();
    const afterSettingsChange = (await start(a).expect(201)).body.id;
    expect(afterSettingsChange).not.toBe(afterUpgrade);
    await finish(afterSettingsChange, 5);
    await expect.poll(async () => (await read(afterSettingsChange)).headers['content-type']).toBe('audio/wav');
    expect(await app.studio.listProjects(actor)).toEqual(before);
  });

  it('serves an audio preview at the daily production cap without changing projects, jobs or topic briefs', async () => {
    vi.stubEnv('ACS_TOPIC_DAILY_GENERATIONS', '1');
    try {
      const actor = { userId: 'user_operator', workspaceId: 'ws_demo' };
      const { workspaceId } = actor;
      // An accepted production still occupies a slot while waiting to run.
      const project = await app.studio.createProject(actor, example('entertainment_explainer'));
      const consumed = await readyTopic(app.ctx, actor);
      await app.ctx.store.topicBriefs.update(workspaceId, consumed.id, {
        handoffState: 'CONSUMED', projectId: project.id, consumedAt: app.ctx.now(),
      });
      const waiting = await readyTopic(app.ctx, actor, '빛의 굴절');
      const article = await fetchTopicArticle('무지개', app.ctx.now, articleFetch);
      const body = groundedClaim(waiting.brief, article, articlePassages(article), claimOutput);
      body.sources = body.sources.map(({ url, title, excerpt }) => ({ url, title, excerpt }));
      const claim = () => app.http().post(`/v1/topic-briefs/${waiting.id}/claim`).set('Cookie', operator).send(body);
      expect((await claim().expect(429)).body.reason).toBe('DAILY_GENERATION_CAP');
      const snapshot = async () => structuredClone({
        projects: await app.studio.listProjects(actor),
        jobs: [...app.studio.store.jobs.values()],
        briefs: await app.ctx.store.topicBriefs.find(workspaceId, {}),
        drafts: await app.ctx.store.conceptDrafts.find(workspaceId, {}),
      });
      const before = await snapshot();
      const { body: { id } } = await start({ voiceProfileId: 'M1' }).expect(201);
      await finish(id, 6);
      await expect.poll(async () => (await read(id)).headers['content-type']).toBe('audio/wav');
      expect((await readWav(id)).body).toEqual(wav(6));
      expect(await snapshot()).toEqual(before);
      expect((await claim().expect(429)).body.reason).toBe('DAILY_GENERATION_CAP');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
