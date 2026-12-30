import { stat } from 'node:fs/promises';
import { DomainError, isCommercial } from '@acs/contracts';
import { RENDER_URI_SCHEME, resolveRenderUri } from '@acs/render';
import { type Actor, InMemoryQueue, type ProjectInspection, reviewHardFails } from '@acs/orchestrator';
import { type PlatformContext, OPERATORS, READERS, fail, optDate, str } from '../context';
import { catalogRepo } from '../catalog/catalog.repo';
import { ACTIVE_POST_STATES, cancelActivePosts, createPostsForApproval, workspaceChannels } from '../posts/posts.core';
import type { Post, SceneFeedback } from '../store/platform-store';
import { FEEDBACK_DAILY_LIMIT, FEEDBACK_MAX_CHARS, PREVIEW_TTL_MS, checkFeedback } from './policy';
import { checklist, explainerView, feedbackView, postView, renderView, sceneRows } from './review.view';
import { issuePreviewToken, sha256, textHash, verifyPreviewToken } from './token';

/**
 * W08 review, approval and human scene feedback (docs/PLATFORM_WEB_DESIGN.md §5.8, §6.3, §7; HUMAN_SCENE_FEEDBACK.md).
 * Order of writes: the Studio call first (it holds the domain rules and may refuse), then the platform rows.
 */
export class ReviewService {
  constructor(private readonly ctx: PlatformContext) {}

  // ------------------------------------------------------------------ list / detail
  async list(actor: Actor) {
    await this.ctx.requireRole(actor, READERS);
    const projects = (await this.ctx.studio.listProjects(actor)).filter((p) => p.state === 'REVIEW_REQUIRED' && !p.archivedAt && p.origin !== 'EXTERNAL');
    return {
      items: await Promise.all(projects.map(async (p) => {
        const current = p.completedReview ? await this.ctx.studio.inspect(actor, p.id) : undefined;
        const fails = reviewHardFails(p);
        const scores = Object.values(p.scenes).map((s) => s.qa?.score).filter((x): x is number => typeof x === 'number');
        return {
          id: p.id, title: p.title ?? p.storyboard?.title ?? p.request.input.topic, purpose: p.request.purpose, format: p.request.format,
          executionMode: p.request.executionMode, state: p.state, stateReasons: p.stateReasons, renderId: p.renderId ?? null,
          sceneCount: p.storyboard?.scenes.length ?? 0, qaAverage: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
          reviewStatus: current?.completedReview ? 'COMPLETED' : 'PENDING',
          hardFailCount: fails.length, updatedAt: p.updatedAt, createdAt: p.createdAt,
        };
      })),
    };
  }

  async detail(actor: Actor, projectId: string) {
    const role = await this.ctx.requireRole(actor, READERS);
    await this.settleFeedback(actor, projectId);
    const i = await this.ctx.studio.inspect(actor, projectId);
    const p = i.project, now = this.ctx.now();
    const [renders, feedback, posts, channels, costs] = await Promise.all([
      this.ctx.studio.listRenders(actor, projectId),
      this.ctx.store.sceneFeedback.find(actor.workspaceId, { projectId }, { desc: true }),
      this.ctx.store.posts.find(actor.workspaceId, { projectId }, { desc: true }),
      workspaceChannels(this.ctx, actor),
      this.ctx.studio.costs(actor, projectId),
    ]);
    const fails = reviewHardFails(p);
    const blockedIds = new Set(i.platformRights.flatMap((x) => x.blockedBy));
    const rightsLabels = new Map(blockedIds.size ? (await catalogRepo(this.ctx).listRights(actor.workspaceId)).filter((r) => blockedIds.has(r.id)).map((r) => [r.id, r.label]) : []);
    const live = i.approvals.find((a) => a.renderId === p.approvedRenderId && a.kind === 'ADMIN' && !a.revokedAt) ?? null;
    const operator = OPERATORS.includes(role);
    const blockers = [
      ...(p.state !== 'REVIEW_REQUIRED' ? [`STATE:${p.state}`] : []),
      ...(!i.render ? ['NO_RENDER'] : []),
      ...(p.archivedAt ? ['ARCHIVED'] : []),
      ...(fails.length ? ['HARD_FAIL'] : []),
    ];
    return {
      role,
      permissions: { approve: operator, feedback: operator, editCaption: operator, grantPublish: role === 'OWNER' },
      project: {
        id: p.id, title: p.title ?? p.storyboard?.title ?? p.request.input.topic, state: p.state, stateReasons: p.stateReasons, version: p.version,
        purpose: p.request.purpose, format: p.request.format, style: p.request.style, executionMode: p.request.executionMode,
        durationSec: p.request.durationSec, caption: p.caption, commercial: isCommercial(p.request.purpose), renderId: p.renderId ?? null,
        approvedRenderId: p.approvedRenderId ?? null, updatedAt: p.updatedAt,
      },
      render: renderView(i.render),
      renders: renders.map(renderView).reverse(),
      scenes: sceneRows(i, feedback, now),
      hardFails: fails,
      approvable: { ok: blockers.length === 0 && operator, blockers },
      compliance: p.compliance ? { passed: p.compliance.passed, hardFailCodes: p.compliance.hardFailCodes, policyVersion: p.compliance.policyVersion } : null,
      finalQa: p.finalQa ?? null,
      claims: i.claims.map((c) => ({ claimId: c.claimId, text: c.approvedText, status: c.status, expiresAt: c.expiresAt })),
      disclosures: p.disclosures.map((d) => ({ code: d.code, text: d.text })),
      checklist: checklist(i, now),
      explainer: explainerView(i),
      product: i.productVersion ? { name: i.productVersion.name, source: i.productVersion.source } : null,
      originals: i.assets.map((a) => ({ assetId: a.id, kind: a.kind, mime: a.mime, sha256: a.sha256, size: a.size })),
      channels: channels.filter((c) => c.enabled).map((c) => {
        const pr = i.platformRights.find((x) => x.platform === c.platform);
        return {
          id: c.id, platform: c.platform, displayName: c.displayName ?? null, publishMode: c.publishMode ?? 'API',
          // Hard block (2026-12-13): a channel whose platform some rights record does not allow cannot be approved.
          rightsAllowed: pr?.allowed ?? true,
          blockedBy: (pr?.blockedBy ?? []).map((id) => ({ rightsId: id, label: rightsLabels.get(id) ?? null })),
        };
      }),
      publishAuthorized: i.publishAuthorized,
      reviewVersion: i.reviewVersion ?? null,
      completedReview: i.completedReview ? this.reviewResult(i.completedReview) : null,
      approval: live ? { id: live.id, renderId: live.renderId, bindingHash: live.bindingHash, channelIds: live.channelIds, approvedAt: live.approvedAt } : null,
      approvals: i.approvals.map((a) => ({ id: a.id, renderId: a.renderId, kind: a.kind, approvedAt: a.approvedAt, revokedAt: a.revokedAt ?? null, revokeReason: a.revokeReason ?? null })),
      posts: posts.map(postView),
      costs: { maxCostKrw: costs.maxCostKrw, committedKrw: costs.committedKrw, settledKrw: costs.settledKrw },
      feedback: feedback.map(feedbackView),
      feedbackRules: { maxChars: FEEDBACK_MAX_CHARS, dailyLimit: FEEDBACK_DAILY_LIMIT, previewTtlSec: PREVIEW_TTL_MS / 1000 },
    };
  }

  async complete(actor: Actor, projectId: string, body: Record<string, unknown>) {
    await this.ctx.requireRole(actor, OPERATORS);
    const checklist = body.checklist as Record<string, unknown> | undefined;
    const review = await this.ctx.studio.completeReview(actor, projectId, {
      renderId: str(body.renderId, 'renderId', 64),
      reviewVersion: str(body.reviewVersion, 'reviewVersion', 64),
      watchedToEnd: checklist?.watchedToEnd === true,
      factChecked: checklist?.factChecked === true,
    });
    return this.reviewResult(review);
  }

  private reviewResult(review: NonNullable<ProjectInspection['completedReview']>) {
    return { id: review.id, renderId: review.renderId, completedAt: review.completedAt };
  }

  // ------------------------------------------------------------------ publication approval and scheduling
  async approve(actor: Actor, projectId: string, body: Record<string, unknown>) {
    const role = await this.ctx.requireRole(actor, OPERATORS);
    const renderId = str(body.renderId, 'renderId', 64);
    const channelIds = Array.isArray(body.channelIds) ? [...new Set(body.channelIds.map((id) => str(id, 'channelIds', 64)))] : fail('channelIds', 'required');
    if (!channelIds.length) fail('channelIds', '게시 채널을 하나 이상 선택하세요');
    if (typeof body.reviewId !== 'string' || !body.reviewId) {
      throw new DomainError('APPROVAL_REQUIRED', '이 버전의 검수를 먼저 완료하세요.', [], 'REVIEW_COMPLETION_REQUIRED');
    }
    const reviewId = str(body.reviewId, 'reviewId', 64);
    if (body.grantPublish !== undefined && typeof body.grantPublish !== 'boolean') fail('grantPublish', 'boolean required');
    if (body.grantPublish === true && role !== 'OWNER') throw new DomainError('FORBIDDEN', '공개 게시 허가는 소유자만 할 수 있습니다.');
    const scheduleAt = this.parseSchedule(body.scheduleAt, channelIds);

    // One unit of work: approval, PUBLIC_PUBLISH, SCHEDULED and the posts commit together or not at all.
    let posts: Post[] = [];
    const { approval, authorizationId, state } = await this.ctx.transaction({ workspaceId: actor.workspaceId, projectId }, async (stage) => {
      const { channels } = await this.ctx.studio.inspect(actor, projectId);
      for (const id of channelIds) {
        const channel = channels.find((c) => c.id === id && c.enabled);
        if (!channel) throw new DomainError('NOT_FOUND', 'Channel not found', [{ path: 'channelIds', message: id }]);
        if (channel.publishMode === 'MANUAL' && scheduleAt[id]) fail(`scheduleAt.${id}`, '수동 게시 채널은 예약할 수 없습니다');
      }
      const approval = await this.ctx.studio.approveRender(actor, projectId, { renderId, reviewId, channelIds });
      let authorizationId: string | undefined;
      if (body.grantPublish === true) {
        authorizationId = (await this.ctx.studio.grantAuthorization(actor, { projectId, kind: 'PUBLIC_PUBLISH', approvalId: approval.id })).id;
      }
      const timedApi = channelIds.some((id) => (channels.find((c) => c.id === id)?.publishMode ?? 'API') === 'API' && scheduleAt[id]);
      const state = timedApi ? (await this.ctx.studio.setScheduled(actor, projectId, true)).state : 'APPROVED';
      stage(async (tx) => { posts = await createPostsForApproval(tx, actor, { projectId, renderId, approvalId: approval.id, channelIds, scheduleAt }); });
      return { approval, authorizationId, state };
    });
    await this.ctx.events.emit('approval.granted', { actor, projectId, renderId, approvalId: approval.id, channelIds, authorizationId });
    return { approvalId: approval.id, bindingHash: approval.bindingHash, authorizationId: authorizationId ?? null, state, posts: posts.map(postView) };
  }

  /** W08 반려: reason required; the project leaves review (board: blocked lane). Not-yet-published posts are canceled. */
  async reject(actor: Actor, projectId: string, body: Record<string, unknown>) {
    await this.ctx.requireRole(actor, OPERATORS);
    const renderId = str(body.renderId, 'renderId', 64);
    const reason = str(body.reason, 'reason', 500);
    let canceled = 0;
    const p = await this.ctx.transaction({ workspaceId: actor.workspaceId, projectId }, async (stage) => {
      const p = await this.ctx.studio.rejectRender(actor, projectId, { renderId, reason });
      stage(async (tx) => { canceled = (await cancelActivePosts(tx, actor, actor.workspaceId, projectId, 'REVIEW_REJECTED')).length; });
      return p;
    });
    return { state: p.state, stateReasons: p.stateReasons, canceledPosts: canceled };
  }

  private parseSchedule(v: unknown, channelIds: string[]): Record<string, Date | null> {
    if (v === undefined || v === null || v === '') return {};
    const entries = typeof v === 'string' ? channelIds.map((id) => [id, v] as const)
      : typeof v === 'object' && !Array.isArray(v) ? Object.entries(v)
      : fail('scheduleAt', 'ISO time or { channelId: ISO time }');
    const out: Record<string, Date | null> = Object.create(null);
    for (const [k, x] of entries) {
      if (!channelIds.includes(k)) fail(`scheduleAt.${k}`, '승인할 채널만 예약할 수 있습니다');
      const d = optDate(x, `scheduleAt.${k}`);
      if (d && d.getTime() <= this.ctx.now().getTime()) fail(`scheduleAt.${k}`, '미래 시각을 선택하세요');
      out[k] = d;
    }
    return out;
  }

  // ------------------------------------------------------------------ caption (A09: a change voids the approval)
  async updateCaption(actor: Actor, projectId: string, body: Record<string, unknown>) {
    await this.ctx.requireRole(actor, OPERATORS);
    const caption = typeof body.caption === 'string' ? body.caption.trim() : fail('caption', 'required');
    if (caption.length > 2200) fail('caption', '캡션은 2,200자 이하여야 합니다');
    let approvalRevoked = false;
    let canceled = 0;
    const after = await this.ctx.transaction({ workspaceId: actor.workspaceId, projectId, exclusive: true }, async (stage) => {
      const before = await this.ctx.studio.getProject(actor, projectId);
      const hadApproval = !!before.approvedRenderId;
      await this.ctx.studio.updateCaption(actor, projectId, caption);
      const after = await this.ctx.studio.getProject(actor, projectId);
      approvalRevoked = hadApproval && !after.approvedRenderId;
      if (approvalRevoked) stage(async (tx) => { canceled = (await cancelActivePosts(tx, actor, actor.workspaceId, projectId, 'CAPTION_CHANGED')).length; });
      return after;
    });
    if (approvalRevoked) await this.ctx.events.emit('approval.revoked', { actor, projectId, reason: 'CAPTION_CHANGED' });
    return { caption, state: after.state, approvalRevoked, canceledPosts: canceled };
  }

  // ------------------------------------------------------------------ scene feedback (HF-01~11)
  /** HF-01..05, 09, 10, 11 checks + HF-06 estimate. Changes nothing; returns a signed 10-minute token. */
  async previewFeedback(actor: Actor, projectId: string, sceneId: string, body: Record<string, unknown>) {
    await this.ctx.requireRole(actor, OPERATORS); // HF-01: only an authenticated OWNER/OPERATOR
    const text = typeof body.text === 'string' ? body.text : fail('text', 'required');
    const i = await this.ctx.studio.inspect(actor, projectId);
    const sceneIds = this.targetScenes(i, sceneId, body.adjacentSceneIds);
    const policy = this.runPolicy(i, text);
    await this.assertDailyLimit(actor, projectId, sceneIds);
    const est = await this.ctx.studio.estimateSceneRegeneration(actor, projectId, sceneIds);
    this.assertEstimate(est);
    const activePosts = await this.ctx.store.posts.count(actor.workspaceId, { projectId, state: ACTIVE_POST_STATES });
    const exp = this.ctx.now().getTime() + PREVIEW_TTL_MS;
    const token = issuePreviewToken({ ws: actor.workspaceId, pid: projectId, uid: actor.userId, sid: sceneId, sids: sceneIds, ver: est.version, rid: est.renderId, th: textHash(text), est: est.estimateKrw, sec: est.estimateSec, exp });
    const today = await this.todayCount(actor, projectId, sceneIds);
    return {
      token, expiresAt: new Date(exp).toISOString(),
      sceneIds, text: text.trim(), policy: policy.checks,
      steps: est.steps, estimateKrw: est.estimateKrw, estimateSec: est.estimateSec, executionMode: est.executionMode,
      budget: { maxCostKrw: est.maxCostKrw, committedKrw: est.committedKrw, remainingKrw: est.remainingKrw },
      paidAuthorizationRequired: est.paidAuthorizationRequired, queueAhead: est.queueAhead,
      invalidates: { approvals: est.liveApprovalIds.length, activePosts, recheck: ['장면 QA', '최종 QA', ...(isCommercial(i.project.request.purpose) ? ['광고 컴플라이언스', '제품 원본 해시'] : []), '사람 재검수·재승인'] },
      usage: { today, limit: FEEDBACK_DAILY_LIMIT },
    };
  }

  /** Token-bound commit: record (append-only) → Studio regenerates with cause HUMAN_FEEDBACK (approvals voided) → posts canceled. */
  async commitFeedback(actor: Actor, projectId: string, sceneId: string, body: Record<string, unknown>) {
    await this.ctx.requireRole(actor, OPERATORS);
    const claims = verifyPreviewToken(body.token, this.ctx.now());
    const text = typeof body.text === 'string' ? body.text : fail('text', 'required');
    const mismatch = claims.ws !== actor.workspaceId || claims.pid !== projectId || claims.sid !== sceneId || claims.uid !== actor.userId || claims.th !== textHash(text);
    if (mismatch) throw new DomainError('CONFLICT', '미리보기와 요청 내용이 다릅니다. 다시 미리보기 하세요.', [], 'PREVIEW_TOKEN_MISMATCH');
    const tokenHash = sha256(String(body.token));
    if (await this.ctx.store.sceneFeedback.findOne(actor.workspaceId, { previewTokenHash: tokenHash })) {
      throw new DomainError('CONFLICT', '이미 사용한 미리보기입니다.', [], 'PREVIEW_TOKEN_USED');
    }
    const i = await this.ctx.studio.inspect(actor, projectId);
    if (i.project.version !== claims.ver || (i.project.renderId ?? null) !== claims.rid) {
      throw new DomainError('CONFLICT', '미리보기 이후 영상이 바뀌었습니다. 다시 미리보기 하세요.', [], 'STALE_PREVIEW');
    }
    // Re-run every check: claims, budget and the daily count may have changed in the last 10 minutes.
    const sceneIds = this.targetScenes(i, sceneId, claims.sids.filter((x) => x !== sceneId));
    const policy = this.runPolicy(i, text);
    await this.assertDailyLimit(actor, projectId, sceneIds);
    const est = await this.ctx.studio.estimateSceneRegeneration(actor, projectId, sceneIds);
    this.assertEstimate(est);

    // ADR-0009: the engine RESERVEs each attempt in the project ledger before calling a model; the check above refuses
    // (429) when the estimate no longer fits, so nothing is reserved for a regeneration that cannot finish.
    // The regeneration request, its append-only feedback record and the post cancellations commit together (HF-07, HF-08).
    let row!: SceneFeedback;
    let canceled: Post[] = [];
    const r = await this.ctx.transaction({ workspaceId: actor.workspaceId, projectId, exclusive: true }, async (stage) => {
      const r = await this.ctx.studio.regenerateScene(actor, projectId, sceneId, {
        cause: 'HUMAN_FEEDBACK', humanDirection: text.trim(), alsoSceneIds: sceneIds.slice(1), expect: { version: claims.ver, renderId: claims.rid },
      });
      stage(async (tx) => {
        row = await tx.store.sceneFeedback.insert({
          workspaceId: actor.workspaceId, projectId, sceneId, baseRenderId: claims.rid!, authorId: actor.userId, text: text.trim(),
          policyResultJson: { passed: true, checks: policy.checks, sceneIds, policyVersion: 'HF-2026-12-12' } as never,
          estimateKrw: est.estimateKrw, estimateSec: est.estimateSec, previewTokenHash: tokenHash,
          attemptId: null, resultRenderId: null, actualCostKrw: null, invalidatedApprovalId: r.revokedApprovalIds.at(-1) ?? null, state: 'QUEUED',
        });
        // HF-07: scheduled posts are canceled and the operator is told (notify inside cancelActivePosts).
        canceled = await cancelActivePosts(tx, actor, actor.workspaceId, projectId, 'SCENE_FEEDBACK');
      });
      return r;
    });
    if (r.revokedApprovalIds.length || canceled.length) await this.ctx.events.emit('approval.revoked', { actor, projectId, reason: 'SCENE_FEEDBACK' });
    // Without a worker (in-memory queue) the API drains inline, like POST /projects/:id/run.
    if (this.ctx.studio.queue instanceof InMemoryQueue) await this.ctx.studio.drain();
    await this.settleFeedback(actor, projectId);
    const done = (await this.ctx.store.sceneFeedback.get(actor.workspaceId, row.id))!;
    return { feedback: feedbackView(done), revokedApprovalIds: r.revokedApprovalIds, canceledPosts: canceled.length, state: (await this.ctx.studio.getProject(actor, projectId)).state };
  }

  async listFeedback(actor: Actor, projectId: string) {
    await this.ctx.requireRole(actor, READERS);
    await this.ctx.studio.getProject(actor, projectId); // 404 outside the workspace
    await this.settleFeedback(actor, projectId);
    return { items: (await this.ctx.store.sceneFeedback.find(actor.workspaceId, { projectId }, { desc: true })).map(feedbackView) };
  }

  /** Fill the result fields of QUEUED feedback once the run that served it ended (only result fields may change, HF-08). */
  private async settleFeedback(actor: Actor, projectId: string): Promise<void> {
    const queued = await this.ctx.store.sceneFeedback.find(actor.workspaceId, { projectId, state: 'QUEUED' });
    if (!queued.length) return;
    const i = await this.ctx.studio.inspect(actor, projectId);
    const p = i.project;
    const running = ['VALIDATING', 'READY', 'GENERATING', 'QUALITY_CHECK', 'RENDERING', 'FINAL_QA', 'AD_COMPLIANCE', 'CANCEL_REQUESTED'].includes(p.state);
    if (running) return;
    const jobs = new Map(i.jobs.map((j) => [j.id, j]));
    for (const f of queued) {
      const sceneIds = ((f.policyResultJson ?? {}) as { sceneIds?: string[] }).sceneIds ?? [f.sceneId];
      const since = f.createdAt.getTime() - 5_000;
      const attempts = i.attempts.filter((a) => sceneIds.includes(jobs.get(a.jobId)?.sceneId ?? ''));
      const ids = new Set(attempts.map((a) => a.id));
      const settled = i.ledger.filter((e) => e.type === 'SETTLE' && e.attemptId && ids.has(e.attemptId) && Date.parse(e.at) >= since);
      const produced = p.renderId && p.renderId !== f.baseRenderId ? p.renderId : null;
      await this.ctx.store.sceneFeedback.update(actor.workspaceId, f.id, {
        state: produced && p.state === 'REVIEW_REQUIRED' || produced && ['APPROVED', 'SCHEDULED', 'PUBLISHED'].includes(p.state) ? 'DONE' : 'FAILED',
        resultRenderId: produced, attemptId: attempts.at(-1)?.id ?? null,
        actualCostKrw: settled.length ? settled.reduce((a, e) => a + e.amountKrw, 0) : null,
      } as Partial<SceneFeedback>);
    }
  }

  private targetScenes(i: ProjectInspection, sceneId: string, adjacent: unknown): string[] {
    const p = i.project;
    if (!['REVIEW_REQUIRED', 'APPROVED', 'SCHEDULED'].includes(p.state) || !p.renderId) {
      throw new DomainError('CONFLICT', `검수 단계(현재 ${p.state})에서만 장면 피드백을 보낼 수 있습니다.`, [], 'NOT_IN_REVIEW');
    }
    const order = (p.storyboard?.scenes ?? []).map((s) => s.sceneId);
    const at = order.indexOf(sceneId);
    if (at < 0) throw new DomainError('NOT_FOUND', 'Scene not found');
    const extra = adjacent === undefined || adjacent === null ? [] : Array.isArray(adjacent) ? [...new Set(adjacent.map(String))].filter((x) => x !== sceneId) : fail('adjacentSceneIds', 'array');
    // HF-02: one scene, or explicitly chosen neighbours (at most 2: the scene before and the scene after).
    if (extra.length > 2) throw new DomainError('VALIDATION', '인접 장면은 최대 2개까지 함께 고칠 수 있습니다.', [{ path: 'adjacentSceneIds', message: 'HF-02' }], 'HF-02');
    for (const x of extra) if (Math.abs(order.indexOf(x) - at) !== 1) throw new DomainError('VALIDATION', '바로 앞뒤 장면만 함께 고칠 수 있습니다.', [{ path: 'adjacentSceneIds', message: 'HF-02' }], 'HF-02');
    const ids = [sceneId, ...extra];
    const sb = new Map((p.storyboard?.scenes ?? []).map((s) => [s.sceneId, s]));
    for (const id of ids) {
      const locked = !!p.scenes[id]?.composite || ['LOCKED_COMPOSITE', 'STATIC_MOTION', 'REAL_FOOTAGE'].includes(sb.get(id)?.renderStrategy ?? '');
      if (locked) {
        throw new DomainError('VALIDATION', '제품 잠금 합성 장면(🔒)은 피드백 대상이 아닙니다. 제품 원본 교체는 상품 새 버전 등록으로 하세요.', [{ path: 'sceneId', message: 'HF-05' }], 'HF-05');
      }
    }
    return ids;
  }

  private runPolicy(i: ProjectInspection, text: string) {
    const p = i.project;
    const systemTexts = [
      p.caption, ...(p.storyboard?.scenes ?? []).flatMap((s) => [s.visualDescription, s.onScreenText, s.dialogue, s.imagePrompt ?? '', s.videoPrompt ?? '']),
      ...Object.values(i.productVersion?.attributes ?? {}), ...Object.values(p.scenes).flatMap((s) => s.qa?.hardFails ?? []), ...(p.compliance?.hardFailCodes ?? []),
    ].filter((x): x is string => typeof x === 'string' && !!x);
    const res = checkFeedback({
      text, commercial: isCommercial(p.request.purpose), hasProduct: !!p.request.input.productVersionId,
      approvedClaimTexts: i.claims.filter((c) => c.status === 'APPROVED').map((c) => c.approvedText), systemTexts,
    });
    if (!res.passed) {
      const r = res.rejection!;
      throw new DomainError('VALIDATION', r.message, [{ path: 'text', message: r.fix }], r.rule === 'HF-04' ? `${r.rule}:${r.code}` : r.rule);
    }
    return res;
  }

  private async todayCount(actor: Actor, projectId: string, sceneIds: string[]): Promise<number> {
    const since = this.ctx.now().getTime() - 86_400_000;
    const rows = await this.ctx.store.sceneFeedback.find(actor.workspaceId, { projectId });
    return Math.max(0, ...sceneIds.map((sid) => rows.filter((f) => f.createdAt.getTime() >= since && f.state !== 'REJECTED_BY_POLICY'
      && (((f.policyResultJson ?? {}) as { sceneIds?: string[] }).sceneIds ?? [f.sceneId]).includes(sid)).length));
  }
  /** HF-10: per scene, rolling 24 hours, separate from the automatic retry budget. */
  private async assertDailyLimit(actor: Actor, projectId: string, sceneIds: string[]): Promise<void> {
    if (await this.todayCount(actor, projectId, sceneIds) >= FEEDBACK_DAILY_LIMIT) {
      throw new DomainError('BUDGET', `이 장면은 오늘 피드백 재생성 한도(${FEEDBACK_DAILY_LIMIT}회)에 도달했습니다.`, [], 'HF-10');
    }
  }
  private assertEstimate(est: Awaited<ReturnType<PlatformContext['studio']['estimateSceneRegeneration']>>): void {
    if (!est.runnable || est.estimateKrw === null) throw new DomainError('CONFLICT', '이 장면을 다시 만들 수 있는 모델이 없습니다(실행 모드 기준).', [], 'NO_RUNNABLE_MODEL');
    if (est.estimateKrw > est.remainingKrw) {
      throw new DomainError('BUDGET', `예상 비용 ${est.estimateKrw.toLocaleString('ko-KR')}원이 남은 예산 ${est.remainingKrw.toLocaleString('ko-KR')}원을 넘습니다.`, [], 'HF-06:BUDGET');
    }
    if (est.paidAuthorizationRequired && !est.paidAuthorized) {
      throw new DomainError('APPROVAL_REQUIRED', '유료 모델을 쓰려면 소유자의 유료 호출(PAID_API_CALL) 허가가 필요합니다.', [], 'PAID_API_CALL');
    }
  }

  /**
   * The render file for the review player and posting download (READERS). Only renders of this project, only
   * `acs-render://` URIs resolved inside the configured render directory; anything else is 404.
   */
  async renderFile(actor: Actor, projectId: string, renderId: string): Promise<{ path: string; size: number; sha256: string; version: number }> {
    await this.ctx.requireRole(actor, READERS);
    const r = (await this.ctx.studio.listRenders(actor, projectId)).find((x) => x.id === renderId);
    if (!r || !this.ctx.renderDir || !r.output.uri.startsWith(RENDER_URI_SCHEME)) throw new DomainError('NOT_FOUND', 'Render file not found');
    let path: string;
    try { path = resolveRenderUri(r.output.uri, this.ctx.renderDir); } catch { throw new DomainError('NOT_FOUND', 'Render file not found'); }
    const st = await stat(path).catch(() => undefined);
    if (!st?.isFile()) throw new DomainError('NOT_FOUND', 'Render file not found');
    return { path, size: st.size, sha256: r.output.sha256, version: r.version };
  }

  async asset(actor: Actor, projectId: string, assetId: string) {
    await this.ctx.requireRole(actor, READERS);
    return this.ctx.studio.projectAsset(actor, projectId, assetId);
  }
}
