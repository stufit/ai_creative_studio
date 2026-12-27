import { createHash, randomUUID } from 'node:crypto';
import { open, realpath } from 'node:fs/promises';
import { sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Body, Controller, Get, Header, Inject, Param, Post, StreamableFile } from '@nestjs/common';
import { DomainError, EXPLAINER_VOICES, NARRATION_SAMPLE, NARRATION_SAMPLE_LIMIT, hashJson, koreanNarrationVoice } from '@acs/contracts';
import type { Actor } from '@acs/orchestrator';
import { type LocalWorkerClient, type WorkerJobRequest, localArtifactPath, localArtifactUri } from '@acs/providers';
import { CurrentActor } from '../../auth/auth.guard';
import { OPERATORS, PLATFORM_CONTEXT, PlatformContext } from '../context';

const CACHE_MS = 15 * 60_000;
const ATTEMPT_MS = 120_000;
const MAX_WAV_BYTES = 1024 * 1024;
type Preview = {
  id: string;
  owner: string;
  key: string;
  expires: number;
  result: { state: 'PENDING' } | { state: 'READY'; wav: Buffer } | { state: 'FAILED' };
};

const ownerOf = (a: Actor) => JSON.stringify([a.workspaceId, a.userId]);
const unavailable = () => new DomainError('DEPENDENCY', '선택한 음성의 로컬 모델을 사용할 수 없습니다.', [], 'VOICE_UNAVAILABLE');
const busy = () => new DomainError('BUDGET', '미리 듣기 요청이 많습니다. 잠시 후 다시 시도하세요.', [], 'VOICE_PREVIEW_BUSY');

function previewInput(body: unknown) {
  const input = body as Record<string, unknown> | null;
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some((k) => k !== 'voiceProfileId' && k !== 'text')) {
    throw new DomainError('VALIDATION', '음성과 대사만 입력할 수 있습니다.');
  }
  const voice = typeof input.voiceProfileId === 'string' && koreanNarrationVoice(input.voiceProfileId);
  if (!voice) throw new DomainError('VALIDATION', '지원하는 한국어 음성을 선택하세요.');
  const text = input.text === undefined ? NARRATION_SAMPLE : input.text;
  if (typeof text !== 'string' || text.length > NARRATION_SAMPLE_LIMIT * 2 || [...text].length > NARRATION_SAMPLE_LIMIT ||
      !/\p{Script=Hangul}/u.test(text) || /[\p{Cc}\p{Cf}]/u.test(text)) {
    throw new DomainError('VALIDATION', `한국어 대사를 ${NARRATION_SAMPLE_LIMIT}자 이내로 입력하세요.`);
  }
  return { voice, text: text.trim() };
}

/** Preview owns its temporary handles only. No Studio transaction, asset, project or generation-credit record is created. */
@Controller('v1/narration')
export class NarrationController {
  private readonly previews = new Map<string, Preview>();
  private readonly limits = new Map<string, { since: number; count: number }>();

  constructor(@Inject(PLATFORM_CONTEXT) private readonly ctx: PlatformContext) {}

  private async availableModels() {
    const local = this.ctx.localWorker;
    const provider = this.ctx.localProvider;
    if (!local || !provider) return [];
    const [live, frozen] = await Promise.all([local.models(), provider.inventory()]);
    return live.filter((model) => model.enabled && model.capabilities.includes('TTS') && model.voiceProfileIds?.length &&
      this.ctx.inference?.localProfiles.some((p) => p.profileKey === model.profileKey && p.runnable) &&
      frozen.some((p) => p.profileKey === model.profileKey && p.profileRevision === model.profileRevision &&
        p.modelDigest === model.modelDigest && p.voiceSettingsDigest === model.voiceSettingsDigest));
  }

  @Get('voices')
  @Header('Cache-Control', 'private, no-store')
  async list(@CurrentActor() actor: Actor) {
    await this.ctx.requireRole(actor, OPERATORS);
    const models = await this.availableModels().catch(() => []);
    return { voices: EXPLAINER_VOICES.map((id) => {
      const voice = koreanNarrationVoice(id)!;
      return { id, label: voice.label, available: models.some((m) => m.profileKey === voice.modelKey && m.voiceProfileIds!.includes(id)) };
    }) };
  }

  @Post('previews')
  @Header('Cache-Control', 'private, no-store')
  async start(@CurrentActor() actor: Actor, @Body() input: unknown) {
    await this.ctx.requireRole(actor, OPERATORS);
    const { voice, text } = previewInput(input);
    const { localProvider, localWorker, localArtifactDir } = this.ctx;
    if (!localProvider || !localWorker || !localArtifactDir) throw unavailable();
    const models = await this.availableModels().catch(() => { throw unavailable(); });
    const model = models.find((m) => m.profileKey === voice.modelKey && m.voiceProfileIds!.includes(voice.id));
    if (!model) throw unavailable();

    const owner = ownerOf(actor);
    const id = randomUUID();
    const { request } = await localProvider.buildJobRequest({
      jobId: id, attemptId: id, workspaceId: actor.workspaceId, capability: 'TTS', modelKey: model.profileKey, inputAssetIds: [],
      prompt: text, options: { language: 'ko-KR', voiceProfileId: voice.id, seed: voice.firstSeed, profileRevision: model.profileRevision },
    });
    // The manifest binds exact text, speaker, language, seed and the revision that freezes voice settings.
    const key = hashJson([owner, request.manifestSha256, model.modelDigest, model.voiceSettingsDigest ?? null]);
    const now = Date.now();
    this.prune(now);
    const existing = [...this.previews.values()].find((p) => p.key === key);
    if (existing && existing.result.state !== 'FAILED') return { id: existing.id };
    const pending = [...this.previews.values()].filter((p) => p.result.state === 'PENDING');
    const budget = this.limits.get(owner);
    if (pending.length >= 4 || pending.filter((p) => p.owner === owner).length >= 2 ||
        (budget ? budget.count >= 8 : this.limits.size >= 256)) throw busy();
    this.limits.set(owner, { since: budget?.since ?? now, count: (budget?.count ?? 0) + 1 });
    if (existing) this.previews.delete(existing.id);
    if (this.previews.size >= 32) {
      const oldest = [...this.previews.values()].find((p) => p.result.state !== 'PENDING')!;
      this.previews.delete(oldest.id);
    }
    const preview: Preview = { id, key, owner, expires: now + CACHE_MS, result: { state: 'PENDING' } };
    this.previews.set(id, preview);
    void this.synthesize(localWorker, localArtifactDir, request, preview);
    return { id };
  }

  @Get('previews/:id')
  @Header('Cache-Control', 'private, no-store')
  async get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.ctx.requireRole(actor, OPERATORS);
    this.prune(Date.now());
    const preview = this.previews.get(id);
    if (preview?.owner !== ownerOf(actor)) throw new DomainError('NOT_FOUND', '미리 듣기 샘플을 찾을 수 없습니다.');
    if (preview.result.state === 'FAILED') {
      throw new DomainError('DEPENDENCY', '음성 샘플을 만들 수 없습니다. 다시 시도하세요.', [], 'VOICE_PREVIEW_FAILED');
    }
    if (preview.result.state === 'PENDING') return { state: 'PENDING' };
    return new StreamableFile(preview.result.wav, { type: 'audio/wav', length: preview.result.wav.length });
  }

  private prune(now: number) {
    for (const [id, p] of this.previews) if (p.result.state !== 'PENDING' && p.expires <= now) this.previews.delete(id);
    for (const [owner, budget] of this.limits) if (budget.since + 60_000 <= now) this.limits.delete(owner);
  }

  private async synthesize(client: LocalWorkerClient, artifactDir: string, request: WorkerJobRequest, preview: Preview) {
    let job;
    try {
      const deadline = Date.now() + ATTEMPT_MS;
      job = await client.submitJob(request);
      while (job.status === 'QUEUED' || job.status === 'LOADING' || job.status === 'RUNNING') {
        if (Date.now() >= deadline) throw new Error('Preview timeout');
        await delay(700);
        job = await client.getJob(job.workerJobId);
      }
      if (job.status !== 'SUCCEEDED') throw new Error('Preview inference failed');
      const artifact = job.artifacts.find((a) => a.role === 'audio' && a.contentType === 'audio/wav');
      if (!artifact || !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 44 || artifact.bytes > MAX_WAV_BYTES || job.attemptId !== request.attemptId) throw new Error('Invalid preview artifact');
      const path = localArtifactPath(artifactDir, localArtifactUri(artifact.objectKey));
      const [root, file] = await Promise.all([realpath(artifactDir), realpath(path)]);
      if (!file.startsWith(root + sep)) throw new Error('Invalid preview path');
      const handle = await open(file, 'r');
      try {
        const bytes = Buffer.alloc(artifact.bytes);
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
        if (bytesRead !== artifact.bytes || (await handle.stat()).size !== bytesRead ||
            createHash('sha256').update(bytes).digest('hex') !== artifact.sha256 ||
            bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Invalid preview WAV');
        preview.result = { state: 'READY', wav: bytes };
      } finally {
        await handle.close();
      }
    } catch {
      if (job && ['QUEUED', 'LOADING', 'RUNNING'].includes(job.status)) await client.cancelJob(job.workerJobId).catch(() => undefined);
      preview.result = { state: 'FAILED' };
    }
  }
}
