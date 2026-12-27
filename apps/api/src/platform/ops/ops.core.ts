import { flowKeyframeProgress, type Actor, type ProjectRecord } from '@acs/orchestrator';
import type { PlatformContext } from '../context';
import { commissionTotals } from '../growth/metrics';
import { notify } from '../notifications/notify';

/**
 * Operations views (docs/PLATFORM_WEB_DESIGN.md §5.1 W01, §5.4 W04, §5.15 W15): derived from the Studio's projects and
 * the platform store. Nothing here changes a project; unknown numbers are null, never 0.
 */

/** §5.4 state → column. Same mapping as apps/web/lib/labels.ts boardColumn(). */
export type BoardColumn = 'PLANNING' | 'GENERATING' | 'REVIEW' | 'APPROVED' | 'SCHEDULED' | 'PUBLISHED' | 'BLOCKED' | 'DONE';
export const BOARD_COLUMN_ORDER: Exclude<BoardColumn, 'BLOCKED' | 'DONE'>[] = ['PLANNING', 'GENERATING', 'REVIEW', 'APPROVED', 'SCHEDULED', 'PUBLISHED'];
const GENERATING = ['VALIDATING', 'READY', 'GENERATING', 'QUALITY_CHECK', 'RENDERING', 'FINAL_QA', 'AD_COMPLIANCE', 'CANCEL_REQUESTED'];
export function boardColumn(state: string): BoardColumn {
  if (state === 'DRAFT') return 'PLANNING';
  if (GENERATING.includes(state)) return 'GENERATING';
  if (state === 'REVIEW_REQUIRED') return 'REVIEW';
  if (state === 'APPROVED') return 'APPROVED';
  if (state === 'SCHEDULED') return 'SCHEDULED';
  if (['PUBLISHING', 'PUBLISHED', 'PARTIALLY_PUBLISHED'].includes(state)) return 'PUBLISHED';
  if (state === 'CANCELED') return 'DONE';
  return 'BLOCKED';
}
export const isBlockedState = (s: string) => boardColumn(s) === 'BLOCKED';

const LOCAL_MODES = ['LOCAL_ONLY', 'HYBRID'];
const ms = (iso: string | Date) => (typeof iso === 'string' ? new Date(iso) : iso).getTime();
const title = (p: ProjectRecord) => p.storyboard?.title ?? p.request.input.topic ?? null;

export interface CostView { maxCostKrw: number | null; committedKrw: number | null; settledKrw: number | null }
/** Sum of the known values; null when every value is unknown (no projects at all is a real 0). */
export const sumKnown = (v: (number | null)[]): number | null => {
  const known = v.filter((x): x is number => x !== null);
  return known.length ? known.reduce((s, x) => s + x, 0) : v.length ? null : 0;
};
const NO_COST: CostView = { maxCostKrw: null, committedKrw: null, settledKrw: null };

/** studio.costs for one project. Externally made videos have no ledger here: their cost is unknown (null). */
export async function projectCost(ctx: PlatformContext, actor: Actor, p: ProjectRecord): Promise<CostView> {
  if (p.request.purpose === 'EXTERNAL' as never) return NO_COST;
  try {
    const c = await ctx.studio.costs(actor, p.id);
    return { maxCostKrw: c.maxCostKrw ?? null, committedKrw: c.committedKrw, settledKrw: c.settledKrw };
  } catch {
    return NO_COST;
  }
}

/** Scene progress from the storyboard; null until a storyboard exists. */
function progress(p: ProjectRecord): { done: number; total: number } | null {
  const total = p.storyboard?.scenes.length ?? 0;
  if (!total) return null;
  const done = p.storyboard!.scenes.filter((s) => !!p.scenes[s.sceneId]?.media).length;
  return { done, total };
}
function currentNode(p: ProjectRecord): string | null {
  const n = p.plan?.nodes.find((x) => x.status === 'RUNNING') ?? p.plan?.nodes.find((x) => x.status === 'PENDING');
  return n?.key ?? null;
}

export interface BoardCard {
  id: string; title: string | null; topic: string | null; purpose: string; format: string; state: string; stateReasons: string[];
  column: BoardColumn; executionMode: string; location: 'LOCAL' | 'CLOUD' | 'HYBRID'; node: string | null;
  flowKeyframes?: ReturnType<typeof flowKeyframeProgress>;
  progress: { done: number; total: number } | null; createdAt: string; updatedAt: string;
  /** Seconds since creation / since the last state change. */
  elapsedSec: number; inStateSec: number; cost: CostView; renderId: string | null;
}

export function cardOf(p: ProjectRecord, now: Date, cost: CostView): BoardCard {
  const mode = p.request.executionMode;
  return {
    id: p.id, title: title(p), topic: p.request.input.topic ?? null, purpose: p.request.purpose, format: p.request.format, state: p.state,
    stateReasons: [...p.stateReasons], column: boardColumn(p.state), executionMode: mode,
    location: mode === 'LOCAL_ONLY' ? 'LOCAL' : mode === 'CLOUD_ONLY' ? 'CLOUD' : 'HYBRID', node: currentNode(p), progress: progress(p), flowKeyframes: flowKeyframeProgress(p),
    createdAt: p.createdAt, updatedAt: p.updatedAt,
    elapsedSec: Math.max(0, Math.round((now.getTime() - ms(p.createdAt)) / 1000)),
    inStateSec: Math.max(0, Math.round((now.getTime() - ms(p.updatedAt)) / 1000)),
    cost, renderId: p.renderId ?? null,
  };
}

/** Cards per column; the published column is capped (the library holds the rest) with its true total. */
export async function board(ctx: PlatformContext, actor: Actor, filter: { purpose?: string } = {}) {
  const now = ctx.now();
  const all = (await ctx.studio.listProjects(actor)).filter((p) => !filter.purpose || p.request.purpose === filter.purpose);
  const PUBLISHED_CAP = 12;
  const shown: ProjectRecord[] = [];
  let publishedTotal = 0;
  for (const p of all) {
    const col = boardColumn(p.state);
    if (col === 'DONE') continue;
    if (col === 'PUBLISHED' && ++publishedTotal > PUBLISHED_CAP) continue;
    shown.push(p);
  }
  const cards = await Promise.all(shown.map(async (p) => cardOf(p, now, await projectCost(ctx, actor, p))));
  return {
    columns: BOARD_COLUMN_ORDER.map((key) => {
      const c = cards.filter((x) => x.column === key);
      return { key, total: key === 'PUBLISHED' ? publishedTotal : c.length, cards: c };
    }),
    blocked: cards.filter((x) => x.column === 'BLOCKED'),
    generatedAt: now.toISOString(),
  };
}

// ---------------------------------------------------------------- local GPU queue relay (§5.4)
/**
 * The API relays the local worker's view; the browser never talks to the loopback worker. This build never contacts a
 * worker: the queue is derived from projects in production, and the worker is "disconnected" unless a heartbeat was
 * recorded (by a future worker relay) within HEARTBEAT_TTL_MS.
 */
export interface WorkerHeartbeat {
  at: Date; device?: string | null; models?: string[]; memoryPressure?: string | null;
  /** Worker readiness and slots (GET /v1/health/ready); resources (GET /v1/worker). */
  status?: string | null; slots?: { max: number; busy: number; queued: number } | null;
  swapBytes?: number | null; unifiedMemoryBytes?: number | null; mlxPeakBytes?: number | null; availableDiskBytes?: number | null;
}
const HEARTBEAT_TTL_MS = 30_000;
const heartbeats = new WeakMap<PlatformContext, Map<string, WorkerHeartbeat>>();
export function recordWorkerHeartbeat(ctx: PlatformContext, workspaceId: string, hb: WorkerHeartbeat): void {
  const m = heartbeats.get(ctx) ?? new Map<string, WorkerHeartbeat>();
  m.set(workspaceId, hb);
  heartbeats.set(ctx, m);
}

/** Read-only job status relay (GET /v1/jobs/{id}); 2 s cap so a slow worker never stalls the board. */
async function workerJob(ctx: PlatformContext, externalId: string | undefined): Promise<{ state: string; progress: number } | null> {
  if (!ctx.localWorker || !externalId) return null;
  try {
    const j = await ctx.localWorker.getJob(externalId, { timeoutMs: 2_000 });
    return { state: j.status, progress: Math.max(0, Math.min(1, Number(j.progress) || 0)) };
  } catch { return null; }
}

export async function localQueue(ctx: PlatformContext, actor: Actor, projects?: ProjectRecord[]) {
  const now = ctx.now();
  const list = projects ?? await ctx.studio.listProjects(actor);
  const local = list.filter((p) => boardColumn(p.state) === 'GENERATING' && LOCAL_MODES.includes(p.request.executionMode) && !flowKeyframeProgress(p)?.waiting)
    .sort((a, b) => ms(a.updatedAt) - ms(b.updatedAt));
  const running: {
    projectId: string; title: string | null; sceneId: string | null; modelKey: string; startedAt: string | null; elapsedSec: number | null;
    /** Relayed from the local worker's job status (read-only); null when the worker is not reachable. */
    worker: { state: string; progress: number } | null; nodeKey: string | null; capability: string | null;
  }[] = [];
  const queued: { projectId: string; title: string | null; node: string | null; position: number }[] = [];
  for (const p of local) {
    let active: { sceneId: string | null; modelKey: string; startedAt: string | null; nodeKey: string | null; capability: string | null; externalId?: string } | undefined;
    try {
      const i = await ctx.studio.inspect(actor, p.id);
      const jobs = new Map(i.jobs.map((j) => [j.id, j]));
      const a = i.attempts.find((x) => x.location === 'LOCAL' && (x.state === 'RUNNING' || x.state === 'SUBMITTING'));
      const job = a && jobs.get(a.jobId);
      if (a) active = { sceneId: job?.sceneId ?? null, modelKey: a.modelKey, startedAt: a.submittedAt ?? null, nodeKey: job?.nodeKey ?? null, capability: job?.capability ?? null, externalId: a.externalId };
    } catch { /* project vanished or no access: skip */ }
    if (active) {
      const { externalId, ...shown } = active;
      running.push({ projectId: p.id, title: title(p), ...shown, worker: await workerJob(ctx, externalId), elapsedSec: active.startedAt ? Math.max(0, Math.round((now.getTime() - ms(active.startedAt)) / 1000)) : null });
    }
    else queued.push({ projectId: p.id, title: title(p), node: currentNode(p), position: queued.length + 1 });
  }
  const hb = heartbeats.get(ctx)?.get(actor.workspaceId);
  const connected = !!hb && now.getTime() - hb.at.getTime() <= HEARTBEAT_TTL_MS;
  return {
    worker: {
      status: connected ? 'connected' as const : 'disconnected' as const,
      lastHeartbeatAt: hb ? hb.at.toISOString() : null,
      device: connected ? hb!.device ?? null : null,
      models: connected ? hb!.models ?? [] : [],
      memoryPressure: connected ? hb!.memoryPressure ?? null : null,
      readiness: connected ? hb!.status ?? null : null,
      slots: connected ? hb!.slots ?? null : null,
      swapBytes: connected ? hb!.swapBytes ?? null : null,
      unifiedMemoryBytes: connected ? hb!.unifiedMemoryBytes ?? null : null,
      mlxPeakBytes: connected ? hb!.mlxPeakBytes ?? null : null,
      /** Global concurrency 1 (server queue policy); the order cannot be changed from the UI. */
      concurrency: 1,
    },
    running, queued,
    /** Execution backend of the API process: 'local' relays the worker, 'mock' never touches a GPU. */
    mode: ctx.inference?.mode ?? null,
    source: ctx.localWorker ? 'worker' as const : 'derived' as const,
    generatedAt: now.toISOString(),
  };
}

// ---------------------------------------------------------------- notifications derived from project states (§5.14)
const NOTIFY_BLOCKED = ['SUBMIT_UNKNOWN', 'PUBLISH_UNKNOWN'];
/**
 * Raise REVIEW_REQUIRED / FAILED / BLOCKED notifications for the projects' current states. Idempotent: the dedupe key is
 * project + state + state version, so a project that re-enters a state later notifies again, a repeat call does not.
 */
export async function syncProjectNotifications(ctx: PlatformContext, workspaceId: string, projects: ProjectRecord[]): Promise<void> {
  for (const p of projects) {
    const name = title(p) ?? '제목 없음';
    const key = `project:${p.id}:${p.state}:v${p.version}`;
    if (p.state === 'REVIEW_REQUIRED') {
      await notify(ctx, workspaceId, { kind: 'REVIEW_REQUIRED', severity: 'warning', entityType: 'project', entityId: p.id, title: `검수 대기: ${name}`, body: '렌더가 완료되어 사람 검수가 필요합니다.', href: `/review/${p.id}`, dedupeKey: key });
    } else if (p.state === 'FAILED') {
      await notify(ctx, workspaceId, { kind: 'FAILED', severity: 'danger', entityType: 'project', entityId: p.id, title: `실패: ${name}`, body: p.stateReasons.join(', '), href: '/board', dedupeKey: key });
    } else if (p.state.startsWith('BLOCKED_') || NOTIFY_BLOCKED.includes(p.state)) {
      await notify(ctx, workspaceId, { kind: 'BLOCKED', severity: 'danger', entityType: 'project', entityId: p.id, title: `차단: ${name}`, body: [p.state, ...p.stateReasons].join(', '), href: '/board', dedupeKey: key });
    }
  }
}

// ---------------------------------------------------------------- dashboard (§5.1)
/** KST calendar-day bounds [start, end) containing `now`. */
export function kstDay(now: Date): { start: Date; end: Date } {
  const k = new Date(now.getTime() + 9 * 3_600_000);
  const start = new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate()) - 9 * 3_600_000);
  return { start, end: new Date(start.getTime() + 86_400_000) };
}
/** 'YYYY-MM' of `d` in KST. */
export const kstMonth = (d: Date | string): string => new Date(ms(d) + 9 * 3_600_000).toISOString().slice(0, 7);

const ATTENTION_KINDS = ['RIGHTS_EXPIRING', 'TOKEN_EXPIRING', 'CLAIM_EXPIRING', 'AUTHORIZATION_REQUIRED', 'BUDGET', 'PRICE_CHANGED', 'MANUAL_POST_DUE', 'POST_FAILED'];

export async function dashboard(ctx: PlatformContext, actor: Actor) {
  const now = ctx.now(), w = actor.workspaceId;
  const projects = await ctx.studio.listProjects(actor);
  await syncProjectNotifications(ctx, w, projects);
  const by = (col: BoardColumn) => projects.filter((p) => boardColumn(p.state) === col);
  const brief = (p: ProjectRecord) => ({ id: p.id, title: title(p), purpose: p.request.purpose, state: p.state, stateReasons: [...p.stateReasons], updatedAt: p.updatedAt });
  const blocked = by('BLOCKED');

  const concepts = await ctx.store.conceptDrafts.find(w, { state: 'DRAFT' as never });
  const selectedGroups = new Set((await ctx.store.conceptDrafts.find(w, { state: 'SELECTED' as never })).map((c) => c.groupId));
  const conceptGroups = new Set(concepts.filter((c) => !selectedGroups.has(c.groupId)).map((c) => c.groupId));
  const claimCandidates = await ctx.store.claimCandidates.count(w, { state: 'CANDIDATE' as never });

  const unread = await ctx.store.notifications.find(w, { readAt: null }, { orderBy: 'createdAt', desc: true });
  const attention = unread.filter((n) => ATTENTION_KINDS.includes(n.kind)).slice(0, 10)
    .map((n) => ({ id: n.id, kind: n.kind, severity: n.severity, title: n.title, href: n.href, createdAt: n.createdAt.toISOString() }));

  const { start, end } = kstDay(now);
  const posts = (await ctx.store.posts.find(w, {}, { orderBy: 'scheduledAtUtc' }))
    .filter((p) => p.scheduledAtUtc && p.scheduledAtUtc >= start && p.scheduledAtUtc < end && p.state !== 'CANCELED' && p.state !== 'REMOVED');
  const byId = new Map(projects.map((p) => [p.id, p]));

  const month = kstMonth(now);
  const monthProjects = projects.filter((p) => kstMonth(p.createdAt) === month);
  const monthCosts = await Promise.all(monthProjects.map((p) => projectCost(ctx, actor, p)));
  const q = await localQueue(ctx, actor, projects);

  return {
    counts: {
      reviewWaiting: by('REVIEW').length,
      conceptsWaiting: conceptGroups.size,
      claimCandidates,
      blocked: blocked.filter((p) => p.state !== 'FAILED').length,
      failed: blocked.filter((p) => p.state === 'FAILED').length,
      unreadNotifications: unread.length,
    },
    inProduction: Object.fromEntries((['PLANNING', 'GENERATING', 'REVIEW', 'APPROVED', 'SCHEDULED'] as const).map((c) => [c, by(c).length])) as Record<'PLANNING' | 'GENERATING' | 'REVIEW' | 'APPROVED' | 'SCHEDULED', number>,
    review: by('REVIEW').slice(0, 5).map(brief),
    blocked: blocked.slice(0, 10).map(brief),
    attention,
    todayPosts: posts.map((p) => ({
      id: p.id, projectId: p.projectId, title: byId.get(p.projectId) ? title(byId.get(p.projectId)!) : null, platform: p.platform, kind: p.kind,
      state: p.state, scheduledAtUtc: p.scheduledAtUtc!.toISOString(),
    })),
    gpu: { status: q.worker.status, running: q.running.length, queued: q.queued.length },
    /** This KST month, projects created this month. Monthly cap arrives with P1-OPS: null until then. */
    costs: { month, committedKrw: sumKnown(monthCosts.map((c) => c.committedKrw)), settledKrw: sumKnown(monthCosts.map((c) => c.settledKrw)), monthlyCapKrw: null as number | null },
    /** Last 7 KST days incl. today, from the growth feature (null until a Partners report was imported). */
    commission7d: await commission7d(ctx, w, now),
    generatedAt: now.toISOString(),
  };
}

async function commission7d(ctx: PlatformContext, workspaceId: string, now: Date): Promise<{ confirmedKrw: number | null; pendingKrw: number | null }> {
  const day = (d: Date) => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
  try {
    const r = await commissionTotals(ctx, workspaceId, day(new Date(now.getTime() - 6 * 86_400_000)), day(now));
    return { confirmedKrw: r.confirmedKrw, pendingKrw: r.pendingKrw };
  } catch {
    return { confirmedKrw: null, pendingKrw: null };
  }
}

// ---------------------------------------------------------------- costs (§5.15)
export async function costs(ctx: PlatformContext, actor: Actor, month?: string) {
  const projects = (await ctx.studio.listProjects(actor)).filter((p) => !month || kstMonth(p.createdAt) === month);
  const rows = await Promise.all(projects.map(async (p) => ({
    projectId: p.id, title: title(p), purpose: p.request.purpose, state: p.state, createdAt: p.createdAt, ...(await projectCost(ctx, actor, p)),
  })));
  const total = (k: keyof CostView) => sumKnown(rows.map((r) => r[k]));
  const months = [...new Set((await ctx.studio.listProjects(actor)).map((p) => kstMonth(p.createdAt)))].sort().reverse();
  return {
    month: month ?? null, months,
    totals: { maxCostKrw: total('maxCostKrw'), committedKrw: total('committedKrw'), settledKrw: total('settledKrw'), projects: rows.length, unknown: rows.filter((r) => r.committedKrw === null).length },
    caps: { dailyKrw: null as number | null, monthlyKrw: null as number | null },
    projects: rows,
  };
}
