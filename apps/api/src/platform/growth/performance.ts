import { DomainError } from '@acs/contracts';
import type { Actor } from '@acs/orchestrator';
import type { PlatformContext } from '../context';
import type { Post, TrackingLink } from '../store/platform-store';
import { postViewsDetail } from './metrics';
import { partnersAdapter } from './partners';
import { projectInfo } from './projects-info';
import { type ImportResult, type KeyState, fileHash, importReport, keyStates, parseReportCsv } from './reports';
import { type SnapshotRow, growthRepo } from './repo';

/**
 * Performance (W12, §5.12, §6.5). Every number is null when its source has no data (never 0): views without a snapshot,
 * clicks without a public landing page or click report, revenue before any report import. Revenue is attributed to a
 * video × platform only through a matched subId; everything else is an account-level total.
 */
type Platform = TrackingLink['platform'];
const PLATFORMS: Platform[] = ['YOUTUBE', 'INSTAGRAM', 'TIKTOK', 'OTHER'];

export interface Range { from: Date; to: Date; fromDate: string; toDate: string; platform: Platform | null }
export function parseRange(q: { from?: unknown; to?: unknown; platform?: unknown }, now: Date): Range {
  const d = (v: unknown, path: string): string | null => {
    if (v === undefined || v === '') return null;
    const s = String(v);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) throw new DomainError('VALIDATION', `${path}: YYYY-MM-DD`, [{ path, message: 'YYYY-MM-DD' }]);
    return s;
  };
  const kstToday = new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
  const toDate = d(q.to, 'to') ?? kstToday;
  const fromDate = d(q.from, 'from') ?? new Date(Date.parse(`${toDate}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10);
  if (fromDate > toDate) throw new DomainError('VALIDATION', 'from after to', [{ path: 'from', message: 'from ≤ to' }]);
  const platform = q.platform === undefined || q.platform === '' ? null : PLATFORMS.includes(q.platform as Platform) ? q.platform as Platform : (() => { throw new DomainError('VALIDATION', 'platform', [{ path: 'platform', message: PLATFORMS.join(', ') }]); })();
  return { fromDate, toDate, from: new Date(`${fromDate}T00:00:00+09:00`), to: new Date(Date.parse(`${toDate}T00:00:00+09:00`) + 86_400_000 - 1), platform };
}

const sumOrNull = (xs: (number | null)[]): number | null => (xs.some((x) => x !== null) ? xs.reduce<number>((a, x) => a + (x ?? 0), 0) : null);

interface Loaded {
  links: TrackingLink[]; posts: Post[]; keys: KeyState[]; hasRevenue: boolean; landingClicks: { trackingLinkId: string | null; occurredAt: Date }[]; clicksKnown: boolean;
  partnerClicks: SnapshotRow[]; hasPartnerClicks: boolean; views: Awaited<ReturnType<typeof postViewsDetail>>;
  freshness: { viewsAt: string | null; landingAt: string | null; partnersAt: string | null; importAt: string | null };
}

async function load(ctx: PlatformContext, ws: string, r: Range): Promise<Loaded> {
  const repo = growthRepo(ctx);
  const [links, posts, revenue, clicks, pclicks, imports, page, flags] = await Promise.all([
    ctx.store.trackingLinks.find(ws), ctx.store.posts.find(ws), repo.revenue(ws), repo.clicks(ws), repo.snapshots(ws, { partnersClicks: true }), repo.imports(ws),
    ctx.store.landingPages.find(ws), ctx.flags(ws),
  ]);
  const inRange = (date: string) => date >= r.fromDate && date <= r.toDate;
  const views = await postViewsDetail(ctx, ws, posts.map((p) => p.id));
  const landingClicks = clicks.filter((c) => c.attributionMethod === 'LANDING_CLICK' && c.occurredAt >= r.from && c.occurredAt <= r.to);
  const lastView = Object.values(views).map((v) => v.sampledAt).filter((x): x is string => !!x).sort().pop() ?? null;
  return {
    links, posts, keys: keyStates(revenue).filter((k) => inRange(k.date)), hasRevenue: revenue.length > 0,
    landingClicks, clicksKnown: clicks.length > 0 || (page.length > 0 && flags.landing.enabled && !!flags.landing.partnersActivityRegisteredAt),
    partnerClicks: pclicks.filter((s) => inRange(String(s.metrics.date))), hasPartnerClicks: pclicks.length > 0, views,
    freshness: {
      viewsAt: lastView,
      landingAt: clicks.map((c) => c.occurredAt.toISOString()).sort().pop() ?? null,
      partnersAt: [...revenue.map((e) => e.createdAt.toISOString()), ...pclicks.map((s) => String(s.metrics.updatedAt ?? s.createdAt.toISOString()))].sort().pop() ?? null,
      importAt: imports.map((i) => i.importedAt.toISOString()).sort().pop() ?? null,
    },
  };
}

interface Cell {
  views7d: number | null; viewsLatest: number | null; landingClicks: number | null; partnerClicks: number | null;
  purchases: number | null; canceled: number | null; pendingKrw: number | null; confirmedKrw: number | null; reversedKrw: number | null;
}
function revenueCell(keys: KeyState[], hasRevenue: boolean): Pick<Cell, 'purchases' | 'canceled' | 'pendingKrw' | 'confirmedKrw' | 'reversedKrw'> {
  if (!hasRevenue) return { purchases: null, canceled: null, pendingKrw: null, confirmedKrw: null, reversedKrw: null };
  return {
    purchases: keys.filter((k) => k.after.status !== 'REVERSED' && k.net.PENDING + k.net.CONFIRMED > 0).length,
    canceled: keys.filter((k) => k.after.status === 'REVERSED').length,
    pendingKrw: keys.reduce((a, k) => a + k.net.PENDING, 0), confirmedKrw: keys.reduce((a, k) => a + k.net.CONFIRMED, 0), reversedKrw: keys.reduce((a, k) => a + k.net.REVERSED, 0),
  };
}

function cell(d: Loaded, posts: Post[], links: TrackingLink[]): Cell {
  const ids = new Set(links.map((l) => l.id));
  return {
    views7d: sumOrNull(posts.map((p) => d.views[p.id]?.views7d ?? null)),
    viewsLatest: sumOrNull(posts.map((p) => d.views[p.id]?.latest ?? null)),
    landingClicks: d.clicksKnown ? d.landingClicks.filter((c) => c.trackingLinkId && ids.has(c.trackingLinkId)).length : null,
    partnerClicks: d.hasPartnerClicks ? d.partnerClicks.filter((s) => ids.has(String(s.metrics.trackingLinkId))).reduce((a, s) => a + Number(s.metrics.clicks ?? 0), 0) : null,
    ...revenueCell(d.keys.filter((k) => k.level === 'TRACKING_LINK' && k.trackingLinkId && ids.has(k.trackingLinkId)), d.hasRevenue),
  };
}

export async function videos(ctx: PlatformContext, actor: Actor, r: Range) {
  const ws = actor.workspaceId;
  const d = await load(ctx, ws, r);
  const plat = (p: Platform) => !r.platform || r.platform === p;
  const projectIds = [...new Set([...d.links.map((l) => l.projectId), ...d.posts.map((p) => p.projectId)])];
  const info = await projectInfo(ctx, ws, projectIds);
  const rows = [];
  for (const projectId of projectIds) {
    const links = d.links.filter((l) => l.projectId === projectId && plat(l.platform));
    const posts = d.posts.filter((p) => p.projectId === projectId && plat(p.platform));
    if (!links.length && !posts.length) continue;
    const platforms = PLATFORMS.filter((p) => links.some((l) => l.platform === p) || posts.some((x) => x.platform === p));
    const cost = await ctx.studio.costs(actor, projectId).then((c) => c.settledKrw, () => null);
    const byPlatform = platforms.map((platform) => {
      const pl = links.filter((l) => l.platform === platform), pp = posts.filter((p) => p.platform === platform);
      const c = cell(d, pp, pl);
      return {
        platform, ...c, attribution: pl.some((l) => l.subId) ? 'SUBID' as const : 'ACCOUNT' as const,
        subIds: pl.map((l) => l.subId).filter((x): x is string => !!x),
        posts: pp.map((p) => ({ id: p.id, url: p.url, state: p.state, publishedAt: p.publishedAt?.toISOString() ?? null, views7d: d.views[p.id]?.views7d ?? null, viewsLatest: d.views[p.id]?.latest ?? null, sampledAt: d.views[p.id]?.sampledAt ?? null, source: d.views[p.id]?.source ?? null })),
      };
    });
    const confirmed = sumOrNull(byPlatform.map((b) => b.confirmedKrw));
    rows.push({
      projectId, title: info.get(projectId)?.title ?? '영상', productName: info.get(projectId)?.productName ?? null, purpose: info.get(projectId)?.purpose ?? null,
      variableCostKrw: cost, contributionKrw: confirmed === null || cost === null ? null : confirmed - cost, platforms: byPlatform,
    });
  }
  const account = d.keys.filter((k) => k.level !== 'TRACKING_LINK');
  const unmatchedClicks = d.partnerClicks.filter((s) => !s.metrics.trackingLinkId);
  return {
    range: { from: r.fromDate, to: r.toDate, platform: r.platform },
    rows,
    /** Revenue that could not be attributed to a video (no / unknown subId): shown only as this total. */
    accountTotal: { ...revenueCell(account, d.hasRevenue), partnerClicks: d.hasPartnerClicks ? unmatchedClicks.reduce((a, s) => a + Number(s.metrics.clicks ?? 0), 0) : null },
    freshness: d.freshness,
  };
}

export async function summary(ctx: PlatformContext, actor: Actor, r: Range) {
  const ws = actor.workspaceId;
  const v = await videos(ctx, actor, r);
  const d = await load(ctx, ws, r);
  const cells = v.rows.flatMap((x) => x.platforms);
  const views = sumOrNull(cells.map((c) => c.viewsLatest));
  const landingClicks = d.clicksKnown ? (r.platform ? sumOrNull(cells.map((c) => c.landingClicks)) ?? 0 : d.landingClicks.length) : null;
  const rev = revenueCell(r.platform ? d.keys.filter((k) => k.level === 'TRACKING_LINK' && d.links.some((l) => l.id === k.trackingLinkId && l.platform === r.platform)) : d.keys, d.hasRevenue);
  const cost = sumOrNull(v.rows.map((x) => x.variableCostKrw));
  // CTR / CVR only over the same scope: videos that have both numbers. Otherwise "범위 불일치" (null + reason).
  const both = cells.filter((c) => c.viewsLatest !== null && c.landingClicks !== null);
  const ctr = both.length && both.reduce((a, c) => a + c.viewsLatest!, 0) > 0 ? both.reduce((a, c) => a + c.landingClicks!, 0) / both.reduce((a, c) => a + c.viewsLatest!, 0) : null;
  const attributed = cells.filter((c) => c.landingClicks !== null && c.purchases !== null);
  const clicksA = attributed.reduce((a, c) => a + c.landingClicks!, 0);
  const cvr = attributed.length && clicksA > 0 ? attributed.reduce((a, c) => a + c.purchases!, 0) / clicksA : null;
  return {
    range: v.range,
    kpi: {
      views, landingClicks, partnerClicks: d.hasPartnerClicks ? d.partnerClicks.reduce((a, s) => a + Number(s.metrics.clicks ?? 0), 0) : null,
      ctr, ctrScope: ctr === null ? 'SCOPE_MISMATCH' as const : 'SAME_VIDEOS' as const,
      purchases: rev.purchases, cvr, canceled: rev.canceled, pendingKrw: rev.pendingKrw, confirmedKrw: rev.confirmedKrw, reversedKrw: rev.reversedKrw,
      variableCostKrw: cost, contributionKrw: rev.confirmedKrw === null || cost === null ? null : rev.confirmedKrw - cost,
    },
    funnel: [
      { step: 'VIEWS', value: views }, { step: 'CLICKS', value: landingClicks }, { step: 'PURCHASES', value: rev.purchases },
      { step: 'CONFIRMED', value: d.hasRevenue ? d.keys.filter((k) => k.after.status === 'CONFIRMED').length : null }, { step: 'CANCELED', value: rev.canceled },
    ],
    freshness: d.freshness,
  };
}

// ------------------------------------------------------------------ imports and manual metrics

export async function uploadReport(ctx: PlatformContext, actor: Actor, body: { csv?: unknown; dryRun?: unknown }): Promise<ImportResult> {
  const csv = typeof body.csv === 'string' ? body.csv : '';
  if (!csv.trim()) throw new DomainError('VALIDATION', 'csv required', [{ path: 'csv', message: 'CSV 내용이 필요합니다' }]);
  if (csv.length > 2_000_000) throw new DomainError('VALIDATION', 'csv too large', [{ path: 'csv', message: '2MB 이하' }]);
  const parsed = parseReportCsv(csv);
  return importReport(ctx, actor.workspaceId, { rows: parsed.rows, errors: parsed.errors, dryRun: body.dryRun !== false, source: 'CSV', fileHash: fileHash(csv), actorId: actor.userId, kind: parsed.kind });
}

/** Re-sync the last N days from the Partners API (mock in development). Reports are not real time, so this upserts. */
export async function partnersSync(ctx: PlatformContext, actor: Actor, body: { days?: unknown; dryRun?: unknown }): Promise<ImportResult> {
  const ws = actor.workspaceId;
  const flags = await ctx.flags(ws);
  const adapter = partnersAdapter(flags);
  if (!adapter) throw new DomainError('EXTERNAL_CALL_BLOCKED', 'Partners API is disabled; upload the report CSV instead', [], 'PARTNERS_API_DISABLED');
  const n = Math.min(Math.max(Number(body.days ?? 7) || 7, 1), 60);
  const today = new Date(ctx.now().getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - (n - 1) * 86_400_000).toISOString().slice(0, 10);
  const subIds = (await ctx.store.trackingLinks.find(ws)).map((l) => l.subId).filter((x): x is string => !!x);
  const rows = await adapter.reports(from, today, subIds);
  return importReport(ctx, ws, { rows, dryRun: body.dryRun === true, source: adapter.name === 'mock' ? 'PARTNERS_MOCK' : 'PARTNERS_API', kind: 'mixed' });
}

export async function importsList(ctx: PlatformContext, actor: Actor) {
  return (await growthRepo(ctx).imports(actor.workspaceId)).sort((a, b) => b.importedAt.getTime() - a.importedAt.getTime())
    .map((i) => ({ id: i.id, fileHash: i.fileHash, status: i.status, importedAt: i.importedAt.toISOString(), periodStart: i.periodStart.toISOString(), periodEnd: i.periodEnd.toISOString(), schemaVersion: i.schemaVersion }));
}

/** Manual post metrics (source MANUAL) for platforms without an analytics connection (D8). */
export async function addManualMetrics(ctx: PlatformContext, actor: Actor, postId: string, body: { views?: unknown; likes?: unknown; comments?: unknown; sampledAt?: unknown }) {
  const ws = actor.workspaceId;
  const post = await ctx.store.posts.get(ws, postId);
  if (!post) throw new DomainError('NOT_FOUND', 'Not found');
  const n = (v: unknown, path: string, required: boolean): number | null => {
    if (v === undefined || v === null || v === '') { if (required) throw new DomainError('VALIDATION', `${path} required`, [{ path, message: 'required' }]); return null; }
    const x = Number(v);
    if (!Number.isInteger(x) || x < 0 || x > 1e12) throw new DomainError('VALIDATION', `${path}: non-negative integer`, [{ path, message: 'non-negative integer' }]);
    return x;
  };
  const views = n(body.views, 'views', true)!;
  const metrics: Record<string, unknown> = { views };
  const likes = n(body.likes, 'likes', false), comments = n(body.comments, 'comments', false);
  // Unknown stays absent (null), never 0.
  if (likes !== null) metrics.likes = likes;
  if (comments !== null) metrics.comments = comments;
  const at = body.sampledAt ? new Date(String(body.sampledAt)) : ctx.now();
  if (Number.isNaN(at.getTime()) || at.getTime() > ctx.now().getTime() + 60_000) throw new DomainError('VALIDATION', 'sampledAt', [{ path: 'sampledAt', message: 'valid time, not in the future' }]);
  try {
    const s = await growthRepo(ctx).addSnapshot({ workspaceId: ws, postId, sampledAt: at, source: 'MANUAL', metrics: { ...metrics, enteredBy: actor.userId } });
    return { id: s.id, postId, sampledAt: s.sampledAt.toISOString(), source: s.source, views, likes, comments };
  } catch (e) {
    if ((e as { duplicate?: boolean }).duplicate) throw new DomainError('CONFLICT', 'A snapshot for this time exists', [], 'DUPLICATE');
    throw e;
  }
}
