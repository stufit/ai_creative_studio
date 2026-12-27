import { randomUUID } from 'node:crypto';
import { DomainError, isDomainError } from '@acs/contracts';
import type { Actor, Approval, ProjectInspection, ProjectRecord, PublishJob, RenderRecord } from '@acs/orchestrator';
import { OPERATORS, type PlatformContext, READERS, fail, oneOf, optDate, str } from '../context';
import { postViews7d } from '../growth/metrics';
import { notify } from '../notifications/notify';
import { ACTIVE_POST_STATES, cancelActivePosts, kst } from '../posts/posts.core';
import type { Post } from '../store/platform-store';
import { type ChannelRow, channelView, getChannel, listChannels, markPublished } from './channels.service';
import { MockPublisher } from './mock-publisher';
import { platformUrl } from './platform-urls';

/**
 * Library (W02/W03), posts and publishing (W09), docs/PLATFORM_WEB_DESIGN.md §2.1, §2.3, §5.2, §5.3, §5.9, §6.4, §8.2.
 * The Studio holds every rule about approvals and publishing; this service only records posts around it and refuses
 * anything the approval binding does not cover (render + channel).
 */
const PLATFORMS: Post['platform'][] = ['YOUTUBE', 'INSTAGRAM', 'TIKTOK', 'OTHER'];
const KINDS: Post['kind'][] = ['API', 'MANUAL_SYSTEM', 'EXTERNAL'];
const PROBLEM_STATES: Post['state'][] = ['FAILED', 'PUBLISH_UNKNOWN', 'RECONCILING', 'BLOCKED'];
export const POST_TABS = { SCHEDULED: ['SCHEDULED', 'PUBLISHING'], PUBLISHED: ['PUBLISHED'], PROBLEM: PROBLEM_STATES, MANUAL: ['MANUAL_PENDING'], CLOSED: ['CANCELED', 'REMOVED'] } as Record<string, Post['state'][]>;

export const projectTitle = (p: ProjectRecord): string => p.title ?? p.storyboard?.title ?? p.request.input.topic ?? '제목 없음';
const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

/** Library state groups (same vocabulary as the board columns, §5.4). */
export function stateGroup(state: string): string {
  if (state === 'DRAFT') return 'PLANNING';
  if (['VALIDATING', 'READY', 'GENERATING', 'QUALITY_CHECK', 'RENDERING', 'FINAL_QA', 'AD_COMPLIANCE', 'CANCEL_REQUESTED'].includes(state)) return 'GENERATING';
  if (state === 'REVIEW_REQUIRED') return 'REVIEW';
  if (state === 'APPROVED') return 'APPROVED';
  if (state === 'SCHEDULED') return 'SCHEDULED';
  if (['PUBLISHING', 'PUBLISHED', 'PARTIALLY_PUBLISHED'].includes(state)) return 'PUBLISHED';
  if (state === 'CANCELED') return 'CANCELED';
  if (state === 'FAILED') return 'FAILED';
  return 'BLOCKED';
}

const liveApproval = (i: ProjectInspection): Approval | undefined =>
  i.approvals.find((a) => a.kind === 'ADMIN' && !a.revokedAt && a.renderId === i.project.renderId && a.renderId === i.project.approvedRenderId);

interface Index { projects: Map<string, ProjectRecord>; renders: Map<string, RenderRecord>; channels: Map<string, ChannelRow> }
async function index(ctx: PlatformContext, actor: Actor): Promise<Index> {
  const [projects, renders, channels] = await Promise.all([ctx.studio.listProjects(actor), ctx.studio.listRenders(actor), listChannels(ctx, actor.workspaceId)]);
  return { projects: new Map(projects.map((p) => [p.id, p])), renders: new Map(renders.map((r) => [r.id, r])), channels: new Map(channels.map((c) => [c.id, c])) };
}

export function postView(p: Post, ix: Index, views?: number | null) {
  const project = ix.projects.get(p.projectId), render = p.renderId ? ix.renders.get(p.renderId) : undefined, ch = p.channelId ? ix.channels.get(p.channelId) : undefined;
  return {
    id: p.id, projectId: p.projectId, projectTitle: project ? projectTitle(project) : null, projectState: project?.state ?? null,
    renderId: p.renderId, renderVersion: render?.version ?? null, renderSha256: render?.output.sha256 ?? null,
    channelId: p.channelId, channelName: ch?.displayName ?? null, publishMode: ch?.publishMode ?? null, platform: p.platform, kind: p.kind, state: p.state, stateReason: p.stateReason,
    approvalId: p.approvalId, systemApproval: p.kind !== 'EXTERNAL', url: p.url, externalPostId: p.externalPostId,
    scheduledAtUtc: iso(p.scheduledAtUtc), scheduleLocal: p.scheduleLocal, publishedAt: iso(p.publishedAt), removedAt: iso(p.removedAt), createdAt: iso(p.createdAt),
    views7d: views === undefined ? null : views,
  };
}
export type PostView = ReturnType<typeof postView>;

// ------------------------------------------------------------------------------------------------ library (W02)
const PLATFORM_RANK: Partial<Record<Post['state'], number>> = { PUBLISHED: 5, PUBLISHING: 4, SCHEDULED: 3, MANUAL_PENDING: 2, FAILED: 1, PUBLISH_UNKNOWN: 1, RECONCILING: 1, BLOCKED: 1 };
function platformSummary(posts: Post[]) {
  const best = new Map<Post['platform'], Post>();
  for (const p of posts) {
    const r = PLATFORM_RANK[p.state];
    if (r === undefined) continue;
    const cur = best.get(p.platform);
    if (!cur || r > (PLATFORM_RANK[cur.state] ?? 0)) best.set(p.platform, p);
  }
  return PLATFORMS.filter((pl) => best.has(pl)).map((pl) => {
    const p = best.get(pl)!;
    const status = p.state === 'PUBLISHED' ? (p.kind === 'API' ? 'PUBLISHED' : 'LINKED') : p.state === 'SCHEDULED' || p.state === 'PUBLISHING' ? 'SCHEDULED' : p.state === 'MANUAL_PENDING' ? 'MANUAL_PENDING' : 'FAILED';
    return { platform: pl, status, state: p.state, kind: p.kind };
  });
}
const sumViews = (ids: string[], views: Record<string, number | null>): number | null => {
  const known = ids.map((id) => views[id]).filter((v): v is number => typeof v === 'number');
  return known.length ? known.reduce((a, b) => a + b, 0) : null; // null = no data, never 0
};

export async function library(ctx: PlatformContext, actor: Actor, q: Record<string, unknown>) {
  await ctx.requireRole(actor, READERS);
  const ix = await index(ctx, actor);
  const posts = await ctx.store.posts.find(actor.workspaceId);
  const published = posts.filter((p) => p.state === 'PUBLISHED');
  const views = await postViews7d(ctx, actor.workspaceId, published.map((p) => p.id));
  const latest = new Map<string, RenderRecord>();
  for (const r of ix.renders.values()) if ((latest.get(r.projectId)?.version ?? -1) < r.version) latest.set(r.projectId, r);
  const archived = String(q.archived ?? 'exclude');
  const items = [...ix.projects.values()].map((p) => {
    const ps = posts.filter((x) => x.projectId === p.id);
    const approved = p.approvedRenderId ? ix.renders.get(p.approvedRenderId) : undefined;
    return {
      id: p.id, title: projectTitle(p), purpose: p.request.purpose, origin: p.origin ?? 'SYSTEM', state: p.state, stateGroup: stateGroup(p.state), stateReasons: p.stateReasons,
      archived: !!p.archivedAt, archivedAt: p.archivedAt ?? null, createdAt: p.createdAt, format: p.request.format,
      productVersionId: p.request.input.productVersionId ?? null,
      latestVersion: latest.get(p.id)?.version ?? null, approvedVersion: approved?.version ?? null,
      thumbnailUrl: p.external?.thumbnailUrl ?? null,
      platforms: platformSummary(ps), postCount: ps.length,
      views7d: sumViews(ps.filter((x) => x.state === 'PUBLISHED').map((x) => x.id), views),
    };
  });
  const purpose = q.purpose ? String(q.purpose) : '', group = q.state ? String(q.state) : '', platform = q.platform ? String(q.platform) : '';
  const text = q.q ? String(q.q).trim().toLowerCase() : '';
  const filtered = items.filter((it) => {
    if (archived === 'exclude' && it.archived) return false;
    if (archived === 'only' && !it.archived) return false;
    if (purpose === 'EXTERNAL' ? it.origin !== 'EXTERNAL' : purpose && it.purpose !== purpose) return false;
    if (q.noApproval === 'true' && it.origin !== 'EXTERNAL') return false;
    if (group && it.stateGroup !== group && it.state !== group) return false;
    if (platform === 'NONE' && it.platforms.some((x) => x.status === 'PUBLISHED' || x.status === 'LINKED')) return false;
    if (platform && platform !== 'NONE' && !it.platforms.some((x) => x.platform === platform)) return false;
    if (text && !it.title.toLowerCase().includes(text)) return false;
    return true;
  });
  const counts: Record<string, number> = { ALL: 0 };
  for (const it of items) if (archived === 'include' || (archived === 'only') === it.archived) { counts.ALL! += 1; counts[it.stateGroup] = (counts[it.stateGroup] ?? 0) + 1; }
  return { items: filtered, total: items.length, counts };
}

// ------------------------------------------------------------------------------------------------ video detail (W03)
export async function videoDetail(ctx: PlatformContext, actor: Actor, projectId: string) {
  const role = await ctx.requireRole(actor, READERS);
  const insp = await ctx.studio.inspect(actor, projectId);
  const p = insp.project;
  const [renders, channels, posts] = await Promise.all([ctx.studio.listRenders(actor, projectId), listChannels(ctx, actor.workspaceId), ctx.store.posts.find(actor.workspaceId, { projectId }, { orderBy: 'createdAt', desc: true })]);
  const ix: Index = { projects: new Map([[p.id, p]]), renders: new Map(renders.map((r) => [r.id, r])), channels: new Map(channels.map((c) => [c.id, c])) };
  const views = await postViews7d(ctx, actor.workspaceId, posts.filter((x) => x.state === 'PUBLISHED').map((x) => x.id));
  const live = liveApproval(insp);
  const now = ctx.now();
  return {
    role,
    video: {
      id: p.id, title: projectTitle(p), purpose: p.request.purpose, format: p.request.format, origin: p.origin ?? 'SYSTEM', state: p.state, stateGroup: stateGroup(p.state),
      stateReasons: p.stateReasons, archived: !!p.archivedAt, archivedAt: p.archivedAt ?? null, createdAt: p.createdAt, caption: p.caption,
      disclosures: p.disclosures.map((d) => ({ code: d.code, text: d.text })), external: p.external ?? null,
      renderId: p.renderId ?? null, approvedRenderId: p.approvedRenderId ?? null,
      views7d: sumViews(posts.filter((x) => x.state === 'PUBLISHED').map((x) => x.id), views),
    },
    product: insp.productVersion ? { id: insp.productVersion.id, name: insp.productVersion.name, source: insp.productVersion.source } : null,
    renders: renders.map((r) => {
      const approvals = insp.approvals.filter((a) => a.renderId === r.id);
      const parent = r.parentRenderId ? ix.renders.get(r.parentRenderId) : undefined;
      return {
        id: r.id, version: r.version, cause: r.cause ?? (r.version === 1 ? 'INITIAL' : null), parentRenderId: r.parentRenderId ?? null, parentVersion: parent?.version ?? null,
        sha256: r.output.sha256, bytes: r.output.bytes, createdAt: r.createdAt ?? null, mock: r.output.uri.startsWith('mock:'), current: r.id === p.renderId,
        approved: !!live && live.renderId === r.id,
        approvals: approvals.map((a) => ({ id: a.id, channelIds: a.channelIds, approvedAt: a.approvedAt, revokedAt: a.revokedAt ?? null, revokeReason: a.revokeReason ?? null })),
      };
    }).reverse(),
    approval: live ? { id: live.id, renderId: live.renderId, renderVersion: ix.renders.get(live.renderId)?.version ?? null, approvedAt: live.approvedAt, channelIds: live.channelIds } : null,
    posts: posts.map((x) => postView(x, ix, views[x.id])),
    channels: channels.map((c) => channelView(c, now)),
  };
}

export async function updateVideo(ctx: PlatformContext, actor: Actor, projectId: string, body: Record<string, unknown>) {
  await ctx.requireRole(actor, OPERATORS);
  const patch: { title?: string; archived?: boolean } = {};
  if (body.title !== undefined) patch.title = str(body.title, 'title', 120);
  if (body.archived !== undefined) patch.archived = body.archived === true;
  const p = await ctx.studio.updateProjectMeta(actor, projectId, patch);
  return { id: p.id, title: projectTitle(p), archived: !!p.archivedAt, archivedAt: p.archivedAt ?? null };
}

/**
 * "게시용 다운로드": only the approved render, only for a channel bound by that approval (403 otherwise). The file name
 * carries the version and the hash prefix (S4). No signed URL service exists yet; the render's URI is returned as is.
 */
export async function downloadForPosting(ctx: PlatformContext, actor: Actor, projectId: string, renderId: string, channelId: unknown) {
  await ctx.requireRole(actor, OPERATORS);
  const cid = str(channelId, 'channelId', 64);
  const insp = await ctx.studio.inspect(actor, projectId);
  const render = (await ctx.studio.listRenders(actor, projectId)).find((r) => r.id === renderId);
  if (!render) throw new DomainError('NOT_FOUND', 'Render not found');
  const live = liveApproval(insp);
  if (!live || live.renderId !== renderId) throw new DomainError('FORBIDDEN', 'Only the approved version can be downloaded for posting', [], 'RENDER_NOT_APPROVED');
  if (!live.channelIds.includes(cid)) throw new DomainError('FORBIDDEN', 'The approval does not include this channel', [], 'CHANNEL_NOT_BOUND');
  assertPlatformAllowed(insp, cid);
  const ch = await getChannel(ctx, actor.workspaceId, cid);
  const slug = projectTitle(insp.project).replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_|_$/g, '').slice(0, 40) || 'video';
  return {
    fileName: `${slug}_v${render.version}_${render.output.sha256.slice(0, 4)}_${ch.platform.toLowerCase()}.mp4`,
    uri: render.output.uri, sha256: render.output.sha256, bytes: render.output.bytes, mock: render.output.mock === true || render.output.uri.startsWith('mock:'), version: render.version,
    fileUrl: render.output.uri.startsWith('acs-render://') && ctx.renderDir ? `/v1/review/${encodeURIComponent(projectId)}/renders/${encodeURIComponent(renderId)}/content` : null,
    channel: { id: ch.id, platform: ch.platform, displayName: ch.displayName }, caption: insp.project.caption,
    disclosures: insp.project.disclosures.map((d) => ({ code: d.code, text: d.text })),
  };
}

// ------------------------------------------------------------------------------------------------ posts (W09)
export async function listPosts(ctx: PlatformContext, actor: Actor, q: Record<string, unknown>) {
  await ctx.requireRole(actor, READERS);
  const ix = await index(ctx, actor);
  const from = optDate(q.from, 'from'), to = optDate(q.to, 'to');
  const tab = q.tab ? oneOf(String(q.tab), Object.keys(POST_TABS), 'tab') : null;
  const states = q.state ? String(q.state).split(',') : null;
  const all = await ctx.store.posts.find(actor.workspaceId, {}, { orderBy: 'createdAt', desc: true });
  const at = (p: Post) => p.scheduledAtUtc ?? p.publishedAt ?? p.createdAt;
  const inRange = (p: Post) => (!from || at(p) >= from) && (!to || at(p) < to);
  const base = all.filter((p) => (!q.platform || p.platform === q.platform) && (!q.kind || p.kind === q.kind) && (!q.projectId || p.projectId === q.projectId));
  const rows = base.filter((p) => inRange(p) && (!tab || POST_TABS[tab]!.includes(p.state)) && (!states || states.includes(p.state)));
  const views = await postViews7d(ctx, actor.workspaceId, rows.filter((p) => p.state === 'PUBLISHED').map((p) => p.id));
  const counts = Object.fromEntries(Object.entries(POST_TABS).map(([k, s]) => [k, base.filter((p) => s.includes(p.state)).length]));
  return { posts: rows.map((p) => postView(p, ix, views[p.id])), counts, adapter: (await ctx.flags(actor.workspaceId)).publishing.adapter };
}

async function loadPost(ctx: PlatformContext, actor: Actor, id: string): Promise<Post> {
  const p = await ctx.store.posts.get(actor.workspaceId, id);
  if (!p) throw new DomainError('NOT_FOUND', 'Post not found');
  return p;
}
const changed = (ctx: PlatformContext, actor: Actor | null, p: Post) => ctx.events.emit('post.changed', { actor, workspaceId: p.workspaceId, postId: p.id, projectId: p.projectId, state: p.state });
async function viewOne(ctx: PlatformContext, actor: Actor, p: Post) { return postView(p, await index(ctx, actor)); }

/** The live approval must be the one the post was made from, and bind the post's render and channel. */
async function requireBinding(ctx: PlatformContext, actor: Actor, projectId: string, renderId: string | null, channelId: string | null, approvalId?: string | null): Promise<Approval> {
  const insp = await ctx.studio.inspect(actor, projectId);
  const live = liveApproval(insp);
  if (!live || (renderId && live.renderId !== renderId) || (approvalId && live.id !== approvalId)) {
    throw new DomainError('APPROVAL_REQUIRED', 'No valid approval for this version', [], 'RENDER_APPROVAL');
  }
  if (!channelId || !live.channelIds.includes(channelId)) {
    throw new DomainError('APPROVAL_REQUIRED', 'This version has no approval for this channel; add the channel in review and approve again', [], 'CHANNEL_NOT_BOUND');
  }
  assertPlatformAllowed(insp, channelId);
  return live;
}

/**
 * The rights records of the project must allow the channel's platform (user decision 2026-12-13). Approval already
 * refuses such a channel; this catches a record narrowed after approval (manual link, download, schedule, publish).
 */
export function assertPlatformAllowed(insp: ProjectInspection, channelId: string): void {
  const ch = insp.channels.find((c) => c.id === channelId);
  const pr = ch && insp.platformRights.find((x) => x.platform === ch.platform);
  if (pr && !pr.allowed) {
    throw new DomainError('CONFLICT', `권리 기록이 ${PLATFORM_NAME[pr.platform] ?? pr.platform} 게시를 허용하지 않습니다. 권리 기록을 고치거나 이 채널을 빼고 다시 승인하세요.`,
      pr.blockedBy.map((id) => ({ path: 'rightsRecordId', message: `RIGHTS_PLATFORM_NOT_ALLOWED:${pr.platform}:${id}` })), 'RIGHTS_PLATFORM_NOT_ALLOWED');
  }
}
const PLATFORM_NAME: Record<string, string> = { YOUTUBE_SHORTS: 'YouTube', INSTAGRAM_REELS: 'Instagram', TIKTOK: 'TikTok', OTHER: '기타 플랫폼' };

/** PUT|PATCH /v1/posts/:id/schedule — API posts in SCHEDULED only. The time is not part of the binding: no re-approval. */
export async function reschedule(ctx: PlatformContext, actor: Actor, id: string, body: Record<string, unknown>) {
  await ctx.requireRole(actor, OPERATORS);
  const { projectId } = await loadPost(ctx, actor, id);
  const at = optDate(body.scheduledAt, 'scheduledAt') ?? fail('scheduledAt', 'required');
  if (at.getTime() <= ctx.now().getTime()) fail('scheduledAt', 'must be in the future');
  // Project SCHEDULED and the post's time commit together.
  let next!: Post;
  await ctx.transaction({ workspaceId: actor.workspaceId, projectId, exclusive: true }, async (stage) => {
    const post = await loadPost(ctx, actor, id);
    if (post.kind !== 'API') throw new DomainError('CONFLICT', 'Only API posts have a schedule', [], 'NOT_API_POST');
    if (post.state !== 'SCHEDULED') throw new DomainError('CONFLICT', `Post in state ${post.state} cannot be rescheduled`, [], 'NOT_SCHEDULED');
    await requireBinding(ctx, actor, post.projectId, post.renderId, post.channelId, post.approvalId);
    const project = await ctx.studio.getProject(actor, post.projectId);
    if (project.state === 'APPROVED') await ctx.studio.setScheduled(actor, post.projectId, true);
    stage(async (tx) => { next = await tx.store.posts.update(actor.workspaceId, id, { scheduledAtUtc: at, scheduleLocal: kst(at) }); });
  });
  await changed(ctx, actor, next);
  return viewOne(ctx, actor, next);
}

/** POST /v1/posts/:id/cancel — not yet published posts only. The project goes back to APPROVED when nothing is scheduled. */
export async function cancelPost(ctx: PlatformContext, actor: Actor, id: string) {
  await ctx.requireRole(actor, OPERATORS);
  const { projectId } = await loadPost(ctx, actor, id);
  // The post cancel and the project's return to APPROVED commit together.
  let next!: Post;
  await ctx.transaction({ workspaceId: actor.workspaceId, projectId, exclusive: true }, async (stage) => {
    const post = await loadPost(ctx, actor, id);
    if (!ACTIVE_POST_STATES.includes(post.state)) throw new DomainError('CONFLICT', `Post in state ${post.state} cannot be canceled`, [], 'NOT_CANCELABLE');
    const others = await ctx.store.posts.count(actor.workspaceId, { projectId: post.projectId, kind: 'API', state: 'SCHEDULED' });
    const stillScheduled = others - (post.kind === 'API' && post.state === 'SCHEDULED' ? 1 : 0);
    if (!stillScheduled) {
      const project = await ctx.studio.getProject(actor, post.projectId);
      if (project.state === 'SCHEDULED') await ctx.studio.setScheduled(actor, post.projectId, false).catch(() => undefined);
    }
    stage(async (tx) => { next = await tx.store.posts.update(actor.workspaceId, id, { state: 'CANCELED', stateReason: 'USER' }); });
  });
  await changed(ctx, actor, next);
  return viewOne(ctx, actor, next);
}

/** POST /v1/posts/:id/manual-link — MANUAL_PENDING → PUBLISHED once a person registers the published URL. */
export async function registerManualLink(ctx: PlatformContext, actor: Actor, id: string, body: Record<string, unknown>) {
  await ctx.requireRole(actor, OPERATORS);
  const post = await loadPost(ctx, actor, id);
  if (post.kind !== 'MANUAL_SYSTEM' || post.state !== 'MANUAL_PENDING') throw new DomainError('CONFLICT', `Post ${post.kind}/${post.state} is not waiting for a link`, [], 'NOT_MANUAL_PENDING');
  const url = platformUrl(post.platform, body.url);
  const publishedAt = optDate(body.publishedAt, 'publishedAt') ?? ctx.now();
  await requireBinding(ctx, actor, post.projectId, post.renderId, post.channelId, post.approvalId);
  await assertUrlFree(ctx, actor.workspaceId, url);
  const next = await ctx.store.posts.update(actor.workspaceId, id, { state: 'PUBLISHED', url, publishedAt, stateReason: null, registeredBy: actor.userId });
  await changed(ctx, actor, next);
  return viewOne(ctx, actor, next);
}

/**
 * POST /v1/posts/manual — register a link for an approved version on a manual channel without a pending card
 * (re-post, or a card that was canceled). Same rule: the channel must be in the live approval binding.
 */
export async function registerManualPost(ctx: PlatformContext, actor: Actor, body: Record<string, unknown>) {
  await ctx.requireRole(actor, OPERATORS);
  const projectId = str(body.projectId, 'projectId', 64), renderId = str(body.renderId, 'renderId', 64), channelId = str(body.channelId, 'channelId', 64);
  const ch = await getChannel(ctx, actor.workspaceId, channelId);
  if (ch.publishMode !== 'MANUAL') throw new DomainError('CONFLICT', 'API channels are published by the scheduler, not by link registration', [], 'API_CHANNEL');
  const url = platformUrl(ch.platform, body.url);
  const publishedAt = optDate(body.publishedAt, 'publishedAt') ?? ctx.now();
  const approval = await requireBinding(ctx, actor, projectId, renderId, channelId);
  await assertUrlFree(ctx, actor.workspaceId, url);
  const pending = await ctx.store.posts.findOne(actor.workspaceId, { projectId, approvalId: approval.id, channelId, state: 'MANUAL_PENDING' });
  const next = pending
    ? await ctx.store.posts.update(actor.workspaceId, pending.id, { state: 'PUBLISHED', url, publishedAt, stateReason: null, registeredBy: actor.userId })
    : await ctx.store.posts.insert({
      id: randomUUID(), workspaceId: actor.workspaceId, projectId, renderId, channelId, platform: ch.platform, kind: 'MANUAL_SYSTEM', publishJobId: null, approvalId: approval.id,
      url, externalPostId: null, state: 'PUBLISHED', stateReason: null, scheduledAtUtc: null, scheduleLocal: null, publishedAt, removedAt: null, registeredBy: actor.userId,
    });
  await changed(ctx, actor, next);
  return viewOne(ctx, actor, next);
}

async function assertUrlFree(ctx: PlatformContext, workspaceId: string, url: string): Promise<void> {
  if (await ctx.store.posts.findOne(workspaceId, { url })) throw new DomainError('CONFLICT', 'This link is already registered', [{ path: 'url', message: 'duplicate' }], 'DUPLICATE');
}

/** POST /v1/posts/:id/remove — the operator took a published post down on the platform (record only). */
export async function removePost(ctx: PlatformContext, actor: Actor, id: string) {
  await ctx.requireRole(actor, OPERATORS);
  const post = await loadPost(ctx, actor, id);
  if (post.state !== 'PUBLISHED') throw new DomainError('CONFLICT', `Post in state ${post.state} is not published`, [], 'NOT_PUBLISHED');
  const next = await ctx.store.posts.update(actor.workspaceId, id, { state: 'REMOVED', removedAt: ctx.now() });
  await changed(ctx, actor, next);
  return viewOne(ctx, actor, next);
}

/**
 * POST /v1/posts/:id/reconcile — PUBLISH_UNKNOWN never re-posts automatically. Without an outcome the post goes to
 * RECONCILING ("확인 중"); a person who checked the platform then records PUBLISHED (with the link or external id) or FAILED.
 */
export async function reconcilePost(ctx: PlatformContext, actor: Actor, id: string, body: Record<string, unknown>) {
  await ctx.requireRole(actor, OPERATORS);
  const post = await loadPost(ctx, actor, id);
  if (post.state !== 'PUBLISH_UNKNOWN' && post.state !== 'RECONCILING') throw new DomainError('CONFLICT', `Post in state ${post.state} has a known outcome`, [], 'NOT_UNKNOWN');
  let next: Post;
  if (body.outcome === undefined || body.outcome === null) {
    next = await ctx.store.posts.update(actor.workspaceId, id, { state: 'RECONCILING' });
  } else if (oneOf(body.outcome, ['PUBLISHED', 'FAILED'] as const, 'outcome') === 'PUBLISHED') {
    const url = body.url ? platformUrl(post.platform, body.url) : null;
    const externalPostId = body.externalPostId ? str(body.externalPostId, 'externalPostId', 200) : post.externalPostId;
    if (!url && !externalPostId) fail('url', 'url or externalPostId is required');
    if (url) await assertUrlFree(ctx, actor.workspaceId, url);
    next = await ctx.store.posts.update(actor.workspaceId, id, { state: 'PUBLISHED', url, externalPostId, publishedAt: post.publishedAt ?? ctx.now(), stateReason: 'RECONCILED' });
  } else {
    next = await ctx.store.posts.update(actor.workspaceId, id, { state: 'FAILED', stateReason: 'RECONCILED_NOT_PUBLISHED' });
  }
  await changed(ctx, actor, next);
  return viewOne(ctx, actor, next);
}

/**
 * POST /v1/posts/:id/publish-now — "지금 발행(모의)". Adapter 'disabled': refused, the post stays SCHEDULED. 'live': not
 * implemented. 'mock': the Studio publishes with the mock publisher (approval, binding, PUBLIC_PUBLISH and preflight all
 * re-checked there) and every API post of that approval is updated from the publish jobs.
 */
export async function publishNow(ctx: PlatformContext, actor: Actor, id: string, dueOnly = false) {
  await ctx.requireRole(actor, OPERATORS);
  const post = await loadPost(ctx, actor, id);
  if (post.kind !== 'API') throw new DomainError('CONFLICT', 'Only API posts are published by the system', [], 'NOT_API_POST');
  if (post.state !== 'SCHEDULED') throw new DomainError('CONFLICT', `Post in state ${post.state} cannot be published`, [], 'NOT_SCHEDULED');
  const adapter = (await ctx.flags(actor.workspaceId)).publishing.adapter;
  if (adapter === 'disabled') throw new DomainError('EXTERNAL_CALL_BLOCKED', 'API publishing is disabled for this workspace; the post stays scheduled', [], 'PUBLISH_DISABLED');
  if (adapter === 'live') throw new DomainError('EXTERNAL_CALL_BLOCKED', 'The live publishing adapter is not implemented', [], 'PUBLISH_LIVE_NOT_IMPLEMENTED');
  if (!post.approvalId || !post.channelId || !post.renderId) {
    throw new DomainError('APPROVAL_REQUIRED', 'The post requires its original publication approval', [], 'RENDER_APPROVAL');
  }
  await requireBinding(ctx, actor, post.projectId, post.renderId, post.channelId, post.approvalId);
  let result: { state: string; jobs: PublishJob[] };
  try {
    result = await ctx.studio.requestPublish(actor, post.projectId, {
      publisher: new MockPublisher(), approvalId: post.approvalId,
      channelId: dueOnly ? post.channelId : undefined,
      checkPost: async () => {
        const current = await loadPost(ctx, actor, id);
        if (current.state !== 'SCHEDULED' || current.approvalId !== post.approvalId) {
          throw new DomainError('CONFLICT', 'The post schedule or approval has changed', [], 'NOT_SCHEDULED');
        }
        if (!dueOnly) return [];
        if (!current.scheduledAtUtc || current.scheduledAtUtc > ctx.now()) {
          throw new DomainError('CONFLICT', 'The post is not due', [], 'NOT_DUE');
        }
        const pending = await ctx.store.posts.find(actor.workspaceId, { approvalId: current.approvalId, kind: 'API', state: 'SCHEDULED' });
        return pending.flatMap((p) => p.channelId ? [p.channelId] : []);
      },
    });
  } catch (e) {
    if (isDomainError(e) && e.reason) await onRefused(ctx, actor, post, e.reason, e.message);
    throw e;
  }
  const ix = await index(ctx, actor);
  const out: Post[] = [];
  for (const job of result.jobs) out.push(await syncJob(ctx, actor, job, ix));
  return { projectState: result.state, posts: out.map((p) => postView(p, ix)) };
}

/**
 * Scheduler (due-posts): API posts whose scheduled time has passed are published through publishNow, acting as the
 * person who approved them (role re-checked). Only with the workspace's mock adapter: `disabled` leaves them SCHEDULED
 * and `live` does not exist in this build. Only the due channel is processed. A refusal is recorded on the posts by publishNow itself (BLOCKED / CANCELED).
 */
export async function runDuePosts(ctx: PlatformContext, workspaceId: string): Promise<{ projectId: string; ok: boolean; error?: string }[]> {
  if ((await ctx.flags(workspaceId)).publishing.adapter !== 'mock') return [];
  const now = ctx.now().getTime();
  const due = (await ctx.store.posts.find(workspaceId, { kind: 'API', state: 'SCHEDULED' }))
    .filter((p) => p.scheduledAtUtc && p.scheduledAtUtc.getTime() <= now && p.registeredBy);
  const out: { projectId: string; ok: boolean; error?: string }[] = [];
  for (const post of due) {
    try {
      await publishNow(ctx, { userId: post.registeredBy!, workspaceId }, post.id, true);
      out.push({ projectId: post.projectId, ok: true });
    } catch (e) { out.push({ projectId: post.projectId, ok: false, error: e instanceof Error ? e.message : String(e) }); }
  }
  return out;
}

async function syncJob(ctx: PlatformContext, actor: Actor, job: PublishJob, ix: Index): Promise<Post> {
  const w = actor.workspaceId;
  const existing = (await ctx.store.posts.findOne(w, { publishJobId: job.id }))
    ?? (await ctx.store.posts.find(w, { projectId: job.projectId, renderId: job.renderId, channelId: job.channelId, kind: 'API', state: ['SCHEDULED', 'PUBLISHING', 'PUBLISH_UNKNOWN', 'FAILED'] }))
      .sort((a, b) => Number(b.approvalId === job.approvalId) - Number(a.approvalId === job.approvalId))[0];
  const state: Post['state'] = job.state === 'PUBLISHED' ? 'PUBLISHED' : job.state === 'FAILED' ? 'FAILED' : job.state === 'UNKNOWN' ? 'PUBLISH_UNKNOWN' : 'PUBLISHING';
  const patch: Partial<Post> = {
    publishJobId: job.id, state, stateReason: job.error ?? null, externalPostId: job.externalPostId ?? null,
    publishedAt: job.publishedAt ? new Date(job.publishedAt) : null,
  };
  if (existing?.state === 'PUBLISHED' && existing.publishJobId === job.id) return existing; // already synced (A27)
  const row = existing
    ? await ctx.store.posts.update(w, existing.id, patch)
    : await ctx.store.posts.insert({
      id: randomUUID(), workspaceId: w, projectId: job.projectId, renderId: job.renderId, channelId: job.channelId, platform: ix.channels.get(job.channelId)?.platform ?? 'OTHER',
      kind: 'API', approvalId: job.approvalId, url: null, scheduledAtUtc: null, scheduleLocal: null, removedAt: null, registeredBy: actor.userId,
      publishJobId: job.id, state, stateReason: patch.stateReason!, externalPostId: patch.externalPostId!, publishedAt: patch.publishedAt!,
    });
  const title = ix.projects.get(job.projectId) ? projectTitle(ix.projects.get(job.projectId)!) : '영상';
  if (state === 'PUBLISHED') {
    await markPublished(ctx, w, job.channelId).catch(() => undefined);
    await notify(ctx, w, { kind: 'POST_PUBLISHED', entityType: 'post', entityId: row.id, href: '/publish', title: `${title} 게시 완료(${row.platform})`, dedupeKey: `post-published:${row.id}` });
  } else if (state === 'FAILED') {
    await notify(ctx, w, { kind: 'POST_FAILED', severity: 'danger', entityType: 'post', entityId: row.id, href: '/publish', title: `${title} 게시 실패(${row.platform})`, body: '자동 재시도는 하지 않습니다. 원인을 확인하세요.', dedupeKey: `post-failed:${row.id}:${job.id}` });
  }
  await changed(ctx, actor, row);
  return row;
}

/** The Studio refused: preflight block → posts BLOCKED; bound data changed → approval voided, posts canceled. */
async function onRefused(ctx: PlatformContext, actor: Actor, post: Post, reason: string, message: string): Promise<void> {
  if (reason.startsWith('BLOCKED_')) {
    for (const p of await ctx.store.posts.find(actor.workspaceId, { projectId: post.projectId, kind: 'API', state: 'SCHEDULED' })) {
      const next = await ctx.store.posts.update(actor.workspaceId, p.id, { state: 'BLOCKED', stateReason: `${reason}: ${message}`.slice(0, 300) });
      await changed(ctx, actor, next);
    }
  } else if (reason === 'BOUND_DATA_CHANGED' || reason === 'RIGHTS_PLATFORM_NOT_ALLOWED') {
    await cancelActivePosts(ctx, actor, actor.workspaceId, post.projectId, reason === 'BOUND_DATA_CHANGED' ? 'APPROVAL_REVOKED' : reason);
    await ctx.events.emit('approval.revoked', { actor, projectId: post.projectId, reason });
  }
}

// ------------------------------------------------------------------------------------------------ external videos (S4)
/**
 * POST /v1/external-videos — a record of a video made and posted outside the system: an EXTERNAL project and one EXTERNAL
 * post that never references a render (DB CHECK too). A system render must go through the approved MANUAL_SYSTEM path.
 */
export async function registerExternal(ctx: PlatformContext, actor: Actor, body: Record<string, unknown>) {
  await ctx.requireRole(actor, OPERATORS);
  if (body.renderId) throw new DomainError('CONFLICT', 'A system render cannot be registered as an external video; use the approved manual posting path', [{ path: 'renderId', message: 'not allowed' }], 'SYSTEM_RENDER_NOT_EXTERNAL');
  const title = str(body.title, 'title', 120);
  const platform = oneOf(body.platform, PLATFORMS, 'platform');
  const url = platformUrl(platform, body.url);
  const publishedAt = optDate(body.publishedAt, 'publishedAt');
  const thumbnailUrl = body.thumbnailUrl ? platformUrl('OTHER', body.thumbnailUrl, 'thumbnailUrl') : undefined;
  let channelId: string | null = null;
  if (body.channelId) {
    const ch = await getChannel(ctx, actor.workspaceId, str(body.channelId, 'channelId', 64));
    if (ch.platform !== platform) fail('channelId', 'channel platform does not match');
    channelId = ch.id;
  }
  await assertUrlFree(ctx, actor.workspaceId, url);
  const project = await ctx.studio.registerExternalVideo(actor, {
    title, purpose: typeof body.purpose === 'string' ? body.purpose : undefined, url, thumbnailUrl, publishedAt: publishedAt?.toISOString(),
    note: typeof body.note === 'string' ? body.note : undefined, productVersionId: typeof body.productVersionId === 'string' && body.productVersionId ? body.productVersionId : undefined,
  });
  const post = await ctx.store.posts.insert({
    id: randomUUID(), workspaceId: actor.workspaceId, projectId: project.id, renderId: null, channelId, platform, kind: 'EXTERNAL', publishJobId: null, approvalId: null,
    url, externalPostId: null, state: 'PUBLISHED', stateReason: null, scheduledAtUtc: null, scheduleLocal: null, publishedAt: publishedAt ?? ctx.now(), removedAt: null, registeredBy: actor.userId,
  });
  await changed(ctx, actor, post);
  const ix = await index(ctx, actor);
  return { project: { id: project.id, title: projectTitle(project), origin: project.origin, state: project.state }, post: postView(post, ix) };
}

export { KINDS as POST_KINDS };
