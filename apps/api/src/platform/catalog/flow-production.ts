import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DomainError, sha256Hex } from '@acs/contracts';
import { InMemoryQueue, flowKeyframeProgress, flowKeyframeScenes, type Actor } from '@acs/orchestrator';
import { OPERATORS, READERS, type PlatformContext } from '../context';
import { blocklistOf } from '../topics/collect';
import { gate2 } from '../topics/gates';
import { briefView } from '../topics/topics.service';
import { catalogRepo } from './catalog.repo';
import { CatalogService, expiryOf } from './catalog.service';
import { FlowBrowser, FlowHold, flowProjectUrl, orcaFlowCommands, type FlowResolution } from './flow-browser';
import { MAX_UPLOAD_BYTES, sniff } from './upload';

type Status = { state: 'RUNNING' | 'HELD' | 'COMPLETE'; sceneId?: string; reason?: string; lookupAfter?: number };
type Submission = { promptHash: string; previous: string[]; resolution?: FlowResolution };
type Binding = { workspaceId: string; projectId: string };
const initialWaitMs = 180_000;
const lateWindowMs = 10 * 60_000;
export const FLOW_LOOKUP_INTERVAL_MS = 15_000;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function awaitingResult(status?: Status): status is Status & { sceneId: string } {
  return !!status?.sceneId && /^s\d{2}$/.test(status.sceneId) &&
    (status.state === 'RUNNING' || (status.state === 'HELD' && status.reason === 'FLOW_RESULT_UNKNOWN'));
}

async function read<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, 'utf8')) as T; }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
}

async function replace(path: string, data: unknown) {
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(data), { mode: 0o600 });
  await rename(temp, path);
}

async function reserve(path: string, data: unknown) {
  try { await writeFile(path, JSON.stringify(data), { mode: 0o600, flag: 'wx', flush: true }); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new FlowHold('FLOW_SUBMISSION_EXISTS');
    throw e;
  }
}

/** Local-only, one configured browser tab. A submission journal survives API restarts. */
export class FlowProduction {
  private readonly catalog: CatalogService;
  private active?: string;
  private readonly pending = new Set<string>();

  constructor(private readonly ctx: PlatformContext, private readonly env = process.env) {
    this.catalog = new CatalogService(ctx);
  }

  private configuration() {
    const { ACS_FLOW_ORCA_PAGE: page, ACS_FLOW_PROJECT_URL: url, ACS_FLOW_JOURNAL_DIR: root } = this.env;
    if (this.env.ACS_FLOW_BROWSER_ENABLED !== 'true' || !page || !uuid.test(page) || !flowProjectUrl(url) || !root) return undefined;
    const reuseProjectId = this.env.ACS_FLOW_REUSE_PROJECT_ID || undefined;
    if (reuseProjectId && !uuid.test(reuseProjectId)) return undefined;
    return { page, url, root: resolve(root), executable: this.env.ACS_FLOW_ORCA_EXECUTABLE || 'orca', reuseProjectId,
      recordedOnly: this.env.ACS_FLOW_RECONCILE_ONLY === 'true' };
  }

  get automatic(): boolean {
    return !!this.ctx.db && !!this.configuration() && uuid.test(this.env.ACS_FLOW_AUTO_RIGHTS_ID ?? '');
  }

  /** Recover once under the original inbox decision, with no replay of a submitted scene. */
  async recoverHeldProduction(): Promise<void> {
    const config = this.configuration();
    const rightsId = this.env.ACS_FLOW_AUTO_RIGHTS_ID;
    if (!this.automatic || !config || !rightsId || config.recordedOnly) return;
    const bound = await read<Binding>(this.bindingPath(config.root, config.url));
    if (!bound) return;
    const dir = this.directory(config.root, bound.workspaceId, bound.projectId);
    const status = await read<Status>(resolve(dir, 'status.json'));
    if (status?.state !== 'HELD' || !status.sceneId || !/^s\d{2}$/.test(status.sceneId)) return;
    const reuse = status.reason === 'FLOW_RESULT_UNKNOWN' && config.reuseProjectId;
    if (status.reason !== 'FLOW_UI_CHANGED' && !reuse) return;
    const result = await read<{ url: string }>(resolve(dir, `${status.sceneId}.result.json`));
    const submission = await read<Submission>(resolve(dir, `${status.sceneId}.submission.json`));
    const browser = new FlowBrowser(orcaFlowCommands(config.executable, config.page), config.url);
    if (result ? !submission || !browser.imageUrl(result.url) : submission !== undefined && !reuse) return;
    const actor = await this.approvingActor(bound);
    if (!actor) return;
    const project = await this.ctx.studio.getProject(actor, bound.projectId);
    if (!flowKeyframeProgress(project)?.waiting) return;
    await this.ctx.requireRole(actor, OPERATORS);
    await this.assertRights(actor, rightsId);
    if (reuse) {
      const scene = flowKeyframeScenes(project).find((s) => s.sceneId === status.sceneId);
      if (!scene || !submission || !await this.reusableOriginal(actor, bound.projectId, reuse, rightsId, scene.sceneId, scene.imagePrompt)) return;
    }
    try {
      await reserve(resolve(dir, `${status.sceneId}.recovery.json`), { source: result?.url ?? null, reuseProjectId: reuse || null });
    } catch (e) {
      if (e instanceof FlowHold && e.message === 'FLOW_SUBMISSION_EXISTS') return;
      throw e;
    }
    await this.start(actor, bound.projectId, { rightsId, confirm: true });
  }

  private async approvingActor(bound: Binding): Promise<Actor | undefined> {
    const [row] = await this.ctx.store.topicBriefs.find(bound.workspaceId, { projectId: bound.projectId, handoffState: 'CONSUMED' }, { limit: 1 });
    if (!row || briefView(row).brief.keyframeSource !== 'FLOW_BROWSER') return;
    const decision = await this.ctx.store.topicDecisions.get(bound.workspaceId, row.decisionId);
    if (decision?.action === 'APPROVE' && decision.candidateId === row.candidateId) {
      return { workspaceId: bound.workspaceId, userId: decision.actorId };
    }
  }

  /** One durable, lookup-only pass over the original approved project's journal. */
  async reconcileDelayedResults(): Promise<void> {
    const config = this.configuration();
    const rightsId = this.env.ACS_FLOW_AUTO_RIGHTS_ID;
    if (!this.automatic || !config || !rightsId || config.recordedOnly || this.active) return;
    const bound = await read<Binding>(this.bindingPath(config.root, config.url));
    if (!bound || this.active) return;
    const dir = this.directory(config.root, bound.workspaceId, bound.projectId);
    const statusPath = resolve(dir, 'status.json');
    if (!awaitingResult(await read<Status>(statusPath)) || this.active) return;
    this.active = dir;
    try {
      await this.exclusive(config.url, async () => {
        const status = await read<Status>(statusPath);
        if (!awaitingResult(status)) return;
        const project = await read<{ url: string }>(resolve(dir, 'project.json'));
        const path = resolve(dir, `${status.sceneId}.submission.json`);
        if (project?.url !== config.url || !await read<Submission>(path)) return;
        const { mtimeMs: submittedAt } = await stat(path);
        const now = Date.now();
        if (now < Math.max(submittedAt + initialWaitMs, status.lookupAfter ?? 0)) return;
        const actor = await this.approvingActor(bound);
        if (!actor) return;
        const p = await this.ctx.studio.getProject(actor, bound.projectId);
        if (!flowKeyframeProgress(p)?.waiting) {
          const progress = flowKeyframeProgress(p);
          if (progress && progress.registered === progress.total) await replace(statusPath, { state: 'COMPLETE' });
          return;
        }
        if (now >= submittedAt + lateWindowMs) {
          await replace(statusPath, { state: 'HELD', sceneId: status.sceneId, reason: 'FLOW_RESULT_WINDOW_EXPIRED' });
          return;
        }
        await this.ctx.requireRole(actor, OPERATORS);
        const lookupAfter = now + FLOW_LOOKUP_INTERVAL_MS;
        await replace(statusPath, { state: 'HELD', sceneId: status.sceneId, reason: 'FLOW_RESULT_UNKNOWN', lookupAfter });
        const browser = new FlowBrowser(orcaFlowCommands(config.executable, config.page), config.url);
        await this.produce(actor, bound.projectId, rightsId, dir, browser, true, undefined, lookupAfter);
      });
    } finally { this.active = undefined; }
  }

  private async exclusive(url: string, run: () => Promise<void>): Promise<boolean> {
    if (!this.ctx.db) { await run(); return true; }
    return this.ctx.db.$transaction(async (tx) => {
      const [lock] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${`acs-flow:${url}`}, 0)) AS ok`;
      if (!lock?.ok) return false;
      await run();
      return true;
    }, { timeout: 30 * 60_000 });
  }

  /** After an explicit inbox opt-in, let the worker finish the existing plan and audio gates before touching Flow. */
  track(a: Actor, id: string): void {
    const config = this.configuration();
    const rightsId = this.env.ACS_FLOW_AUTO_RIGHTS_ID;
    if (!this.automatic || !config || !rightsId || this.pending.has(id)) return;
    const dir = this.directory(config.root, a.workspaceId, id);
    this.pending.add(id);
    void this.waitUntilReady(a, id, rightsId, dir).catch(() => {
      console.warn('[flow] Failed to persist automatic start status');
    }).finally(() => { this.pending.delete(id); });
  }

  private async waitUntilReady(a: Actor, id: string, rightsId: string, dir: string) {
    const until = Date.now() + 30 * 60_000;
    try {
      while (Date.now() < until) {
        const p = await this.ctx.studio.getProject(a, id);
        if (flowKeyframeProgress(p)?.waiting) {
          // Do not start a new browser run over an existing journal.
          if (!await read<Status>(resolve(dir, 'status.json'))) await this.start(a, id, { rightsId, confirm: true });
          return;
        }
        if (!['DRAFT', 'VALIDATING', 'READY', 'GENERATING'].includes(p.state)) return;
        await delay(5000, undefined, { ref: false });
      }
      throw new FlowHold('FLOW_PREPARATION_TIMEOUT');
    } catch (e) {
      await mkdir(dir, { mode: 0o700, recursive: true });
      if (!await read<Status>(resolve(dir, 'status.json'))) {
        const reason = e instanceof FlowHold ? e.message : e instanceof DomainError && e.reason ? e.reason : 'FLOW_AUTO_START_HELD';
        await replace(resolve(dir, 'status.json'), { state: 'HELD', reason });
      }
    }
  }

  private directory(root: string, workspaceId: string, id: string) {
    if (!uuid.test(id) || !/^[a-zA-Z0-9_-]+$/.test(workspaceId)) throw new DomainError('NOT_FOUND', '프로젝트를 찾을 수 없습니다.');
    return resolve(root, workspaceId, id);
  }

  private bindingPath(root: string, url: string) {
    return resolve(root, `flow-${sha256Hex(Buffer.from(url))}.json`);
  }

  async status(a: Actor, id: string) {
    await this.ctx.requireRole(a, READERS);
    await this.ctx.studio.getProject(a, id);
    const config = this.configuration();
    if (!config) return { enabled: false, status: null };
    const dir = this.directory(config.root, a.workspaceId, id);
    let status = await read<Status>(resolve(dir, 'status.json'));
    if (status?.state === 'RUNNING' && this.active !== dir) status = { ...status, state: 'HELD', reason: 'FLOW_INTERRUPTED' };
    return { enabled: true, status: status ?? null };
  }

  private async assertRights(a: Actor, rightsId: string) {
    const rights = await catalogRepo(this.ctx).getRights(a.workspaceId, rightsId);
    if (!rights || rights.status !== 'APPROVED' || !rights.generativeProcessingAllowed ||
      expiryOf(rights.expiresAt, this.ctx.now()) === 'EXPIRED') throw new FlowHold('FLOW_RIGHTS_REQUIRED');
  }

  async start(a: Actor, id: string, body: Record<string, unknown>) {
    await this.ctx.requireRole(a, OPERATORS);
    const config = this.configuration();
    if (!config) throw new DomainError('DEPENDENCY', '이 서버에 Orca Flow 전용 탭이 설정되지 않았습니다.');
    const p = await this.ctx.studio.getProject(a, id);
    if (p.request.executionMode !== 'LOCAL_ONLY' || !flowKeyframeProgress(p)?.waiting ||
      p.request.input.topicBrief?.path !== 'DIRECT' || !p.request.input.topicBrief.inboxBriefId) {
      throw new DomainError('CONFLICT', '출처·대본 검증을 마친 직접 경로의 인박스 장면에서 Flow를 시작할 수 있습니다.');
    }
    const rightsId = body.rightsId;
    if (typeof rightsId !== 'string' || rightsId.length > 128 || body.confirm !== true) {
      throw new DomainError('VALIDATION', '생성 처리 권리와 무료 Flow 전용 프로젝트 확인이 필요합니다.');
    }
    const dir = this.directory(config.root, a.workspaceId, id);
    if (this.active === dir) return { accepted: true, duplicate: true };
    if (this.active) throw new DomainError('CONFLICT', '전용 Flow 탭이 다른 작업을 처리하고 있습니다.');
    this.active = dir;
    return new Promise<{ accepted: boolean; duplicate: boolean }>((accept, reject) => {
      void this.exclusive(config.url, async () => {
        await this.assertRights(a, rightsId);
        await mkdir(dir, { mode: 0o700, recursive: true });
        // An ACS project is bound to one Flow project, and the Flow project cannot be used for another ACS project.
        const binding = this.bindingPath(config.root, config.url);
        const bound = await read<Binding>(binding);
        if (!bound) await reserve(binding, { workspaceId: a.workspaceId, projectId: id });
        else if (bound.workspaceId !== a.workspaceId || bound.projectId !== id) throw new FlowHold('FLOW_PROJECT_ALREADY_USED');
        const source = resolve(dir, 'project.json');
        const sourceRecord = await read<{ url: string }>(source);
        if (!sourceRecord) await reserve(source, { url: config.url });
        else if (sourceRecord.url !== config.url) throw new FlowHold('FLOW_PROJECT_CHANGED');
        await replace(resolve(dir, 'status.json'), { state: 'RUNNING' });
        accept({ accepted: true, duplicate: false });
        const browser = new FlowBrowser(orcaFlowCommands(config.executable, config.page), config.url);
        await this.produce(a, id, rightsId, dir, browser, config.recordedOnly, config.reuseProjectId).catch(() => {
          console.warn('[flow] Failed to persist production status');
        });
      }).then((ran) => {
        if (!ran) accept({ accepted: true, duplicate: true });
      }, (e) => reject(e instanceof FlowHold ? new DomainError('CONFLICT', e.message, [], e.message) : e))
        .finally(() => { this.active = undefined; });
    });
  }

  private async reusableOriginal(a: Actor, id: string, priorId: string, rightsId: string, sceneId: string, prompt: string) {
    if (priorId === id) return undefined;
    const prior = await this.ctx.studio.getProject(a, priorId).catch((e) => {
      if (e instanceof DomainError && e.code === 'NOT_FOUND') return undefined;
      throw e;
    });
    if (!prior || !flowKeyframeScenes(prior).some((s) => s.sceneId === sceneId && s.imagePrompt === prompt)) return undefined;
    const scene = prior.scenes[sceneId];
    const key = scene?.flowKeyframe;
    if (!key || key.rightsId !== rightsId || !scene.keyframeCheck?.passed) return undefined;
    const repo = catalogRepo(this.ctx);
    const asset = await repo.getAsset(a.workspaceId, key.assetId);
    if (!asset || asset.kind !== 'FLOW_KEYFRAME' || asset.rightsId !== rightsId || asset.sha256 !== key.sha256 ||
      asset.provenance.acquisition !== 'ORCA_WEB' || asset.provenance.sourceRef !== key.sourceRef) return undefined;
    const file = await repo.assetBytes(a.workspaceId, key.assetId);
    if (!file || file.bytes.length > MAX_UPLOAD_BYTES || sha256Hex(file.bytes) !== key.sha256) return undefined;
    return { ...key, reusedFromProjectId: priorId };
  }

  private async produce(a: Actor, id: string, rightsId: string, dir: string, browser: FlowBrowser, recordedOnly: boolean, reuseProjectId?: string, lookupAfter?: number) {
    const statusPath = resolve(dir, 'status.json');
    let sceneId: string | undefined;
    try {
      if (lookupAfter) await this.assertRights(a, rightsId);
      const p = await this.ctx.studio.getProject(a, id);
      const scenes = flowKeyframeScenes(p);
      if (scenes.length < 1 || scenes.length > 6) throw new FlowHold('FLOW_SCENE_LIMIT');
      await browser.openGallery();
      let held: Status | undefined;
      for (const scene of scenes) {
        sceneId = scene.sceneId;
        if (!/^s\d{2}$/.test(sceneId)) throw new FlowHold('FLOW_SCENE_MISMATCH');
        const current = await this.ctx.studio.getProject(a, id);
        const registered = current.scenes[sceneId]?.flowKeyframe;
        if (registered) {
          if (current.scenes[sceneId]?.keyframeCheck?.passed === false) throw new FlowHold('FLOW_IMAGE_REJECTED');
          continue;
        }
        if (!flowKeyframeProgress(current)?.waiting || !scene.imagePrompt ||
          !flowKeyframeScenes(current).some((s) => s.sceneId === sceneId && s.imagePrompt === scene.imagePrompt)) throw new FlowHold('FLOW_SCENE_MISMATCH');
        const brief = current.request.input.topicBrief!;
        const blocked = await blocklistOf(this.ctx.store, a.workspaceId);
        if (blocked.categories.includes(brief.category) ||
          gate2({ title: brief.title, hook: brief.hook, hints: [...brief.beats.map((beat) => beat.hint), scene.imagePrompt] },
            brief.forbiddenTerms, blocked).length) throw new FlowHold('FLOW_TOPIC_POLICY');
        await this.assertRights(a, rightsId);
        if (!lookupAfter) await replace(statusPath, { state: 'RUNNING', sceneId });
        const path = resolve(dir, `${sceneId}.submission.json`);
        const promptHash = sha256Hex(Buffer.from(scene.imagePrompt));
        let submission = await read<Submission>(path);
        if (submission && submission.promptHash !== promptHash) throw new FlowHold('FLOW_SCENE_MISMATCH');
        if (lookupAfter && submission && Date.now() >= (await stat(path)).mtimeMs + lateWindowMs) {
          held ??= { state: 'HELD', sceneId, reason: 'FLOW_RESULT_WINDOW_EXPIRED' };
          continue;
        }
        const resultPath = resolve(dir, `${sceneId}.result.json`);
        const recorded = await read<{ url: string; sha256?: string }>(resultPath);
        if (recorded && !submission) throw new FlowHold('FLOW_SCENE_MISMATCH');
        // A workstation may explicitly nominate an earlier project as a source. Preserve the original asset and journal.
        const reuse = reuseProjectId && !recordedOnly && !recorded
          ? await this.reusableOriginal(a, id, reuseProjectId, rightsId, sceneId, scene.imagePrompt) : undefined;
        if (reuse) {
          await this.ctx.studio.registerFlowKeyframe(a, id, sceneId, reuse, null, async () => {});
          continue;
        }
        if (!submission) {
          if (recordedOnly || held) {
            held ??= { state: 'HELD', sceneId, reason: 'FLOW_RECORDED_ONLY' };
            continue;
          }
          const previous = await browser.gallery();
          const { ref, resolution } = await browser.ready(scene.imagePrompt);
          const latest = await this.ctx.studio.getProject(a, id);
          if (latest.scenes[sceneId]?.flowKeyframe) continue;
          if (!flowKeyframeProgress(latest)?.waiting || latest.version !== current.version) throw new FlowHold('FLOW_SCENE_MISMATCH');
          await this.assertRights(a, rightsId);
          submission = { promptHash, previous, resolution };
          // This is written before clicking. Any failure from here can only reconcile results or use a manual original.
          await reserve(path, submission);
          try { await browser.submit(ref); }
          catch { throw new FlowHold('FLOW_RESULT_UNKNOWN'); }
        }
        let source: string;
        try {
          source = recorded?.url ?? await this.findImage(browser, scene.imagePrompt, submission.previous, recordedOnly);
          if (!browser.imageUrl(source)) throw new FlowHold('FLOW_RESULT_UNKNOWN');
          if (recorded) await browser.verifyImage(source, scene.imagePrompt);
        } catch (e) {
          if (!(e instanceof FlowHold) || !['FLOW_RESULT_UNKNOWN', 'FLOW_PROMPT_MISMATCH', 'FLOW_RESULT_AMBIGUOUS'].includes(e.message)) throw e;
          if (!held || held.reason === 'FLOW_RECORDED_ONLY') held = { state: 'HELD', sceneId, reason: e.message };
          await browser.openGallery();
          continue;
        }
        await replace(resultPath, recorded ?? { url: source });
        const filePath = resolve(dir, `${sceneId}.original`);
        const saved = await stat(filePath).catch((e) => {
          if (e.code !== 'ENOENT') throw e;
        });
        if (!saved || !recorded?.sha256) {
          const partial = `${filePath}.${randomUUID()}.download`;
          await browser.download(source, partial);
          const downloaded = await stat(partial);
          if (!downloaded.isFile() || downloaded.size > MAX_UPLOAD_BYTES) throw new FlowHold('FLOW_IMAGE_INVALID');
          if (saved) {
            const same = saved.isFile() && saved.size === downloaded.size && (await readFile(partial)).equals(await readFile(filePath));
            await unlink(partial);
            if (!same) throw new FlowHold('FLOW_IMAGE_INVALID');
          } else await rename(partial, filePath);
        }
        const file = await stat(filePath);
        if (!file.isFile() || file.size > MAX_UPLOAD_BYTES) throw new FlowHold('FLOW_IMAGE_INVALID');
        await browser.openGallery();
        const bytes = await readFile(filePath);
        const digest = sha256Hex(bytes);
        if (recorded?.sha256 && recorded.sha256 !== digest) throw new FlowHold('FLOW_IMAGE_INVALID');
        const extension = sniff(bytes)?.split('/')[1];
        await this.catalog.uploadFlowKeyframe(a, id, sceneId, { rightsId, sourceRef: source, filename: `${sceneId}-flow-original.${extension ?? 'image'}` }, bytes, 'ORCA_WEB');
        await replace(resultPath, { url: source, sha256: digest });
      }
      if (held) {
        await replace(statusPath, { ...held, ...(held.reason === 'FLOW_RESULT_UNKNOWN' && lookupAfter ? { lookupAfter } : {}) });
        return;
      }
      const pAfter = await this.ctx.studio.getProject(a, id);
      const progress = flowKeyframeProgress(pAfter);
      if (progress?.waiting && progress.registered === progress.total) {
        await this.ctx.studio.completeFlowKeyframes(a, id, pAfter.version);
      }
      if (this.ctx.studio.queue instanceof InMemoryQueue) await this.ctx.studio.drain();
      await replace(statusPath, { state: 'COMPLETE' });
    } catch (e) {
      const reason = e instanceof FlowHold ? e.message : e instanceof DomainError && e.code === 'VALIDATION' ? 'FLOW_IMAGE_INVALID' : 'FLOW_REGISTRATION_HELD';
      await replace(statusPath, { state: 'HELD', sceneId, reason });
    }
  }

  private async findImage(browser: FlowBrowser, prompt: string, before: string[], recordedOnly: boolean) {
    const stop = Date.now() + initialWaitMs;
    const inspected = new Set<string>();
    do {
      const current = await browser.gallery();
      const remaining = before.slice();
      const added = current.filter((title) => {
        const i = remaining.indexOf(title);
        if (i < 0) return true;
        remaining.splice(i, 1);
        return false;
      });
      const matches = new Set<string>();
      if (added.some((title) => current.filter((item) => item === title).length !== 1)) throw new FlowHold('FLOW_RESULT_AMBIGUOUS');
      for (const title of added.filter((title) => !inspected.has(title))) {
        inspected.add(title);
        try {
          const match = await browser.openImage(title, prompt);
          if (added.length === 1) return match;
          matches.add(match);
        }
        catch (e) {
          if (!(e instanceof FlowHold) || e.message !== 'FLOW_PROMPT_MISMATCH') throw e;
        }
        await browser.openGallery();
      }
      if (matches.size === 1) return [...matches][0]!;
      if (matches.size > 1) throw new FlowHold('FLOW_RESULT_AMBIGUOUS');
      if (recordedOnly) break;
      await delay(3000);
    } while (Date.now() < stop);
    throw new FlowHold('FLOW_RESULT_UNKNOWN');
  }
}

const services = new WeakMap<PlatformContext, FlowProduction>();
export function flowProduction(ctx: PlatformContext): FlowProduction {
  let instance = services.get(ctx);
  if (!instance) {
    instance = new FlowProduction(ctx);
    services.set(ctx, instance);
  }
  return instance;
}
