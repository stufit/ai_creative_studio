import type { PlatformContext } from '../context';
import { keyStates } from './reports';
import { growthRepo } from './repo';

/**
 * Post metrics read by other features (library cards, video detail). Owned by the growth feature (performance, W12).
 * Contract: null = no data (never 0). Keys are post ids.
 *
 * "views 7d" = cumulative views in the latest analytics snapshot taken within the first 7 days after the post was published
 * (any snapshot when the publish time is unknown). No snapshot in that window → null.
 */
export async function postViews7d(ctx: PlatformContext, workspaceId: string, postIds: string[]): Promise<Record<string, number | null>> {
  const d = await postViewsDetail(ctx, workspaceId, postIds);
  return Object.fromEntries(postIds.map((id) => [id, d[id]?.views7d ?? null]));
}

export interface PostViews { views7d: number | null; latest: number | null; sampledAt: string | null; source: 'API' | 'MANUAL' | null }

export async function postViewsDetail(ctx: PlatformContext, workspaceId: string, postIds: string[]): Promise<Record<string, PostViews>> {
  const out: Record<string, PostViews> = Object.fromEntries(postIds.map((id) => [id, { views7d: null, latest: null, sampledAt: null, source: null }]));
  if (!postIds.length) return out;
  const [snaps, posts] = await Promise.all([
    growthRepo(ctx).snapshots(workspaceId, { postIds }),
    ctx.store.posts.find(workspaceId, { id: postIds }),
  ]);
  for (const id of postIds) {
    const mine = snaps.filter((s) => s.postId === id && typeof s.metrics.views === 'number').sort((a, b) => a.sampledAt.getTime() - b.sampledAt.getTime());
    if (!mine.length) continue;
    const last = mine[mine.length - 1]!;
    const published = posts.find((p) => p.id === id)?.publishedAt ?? null;
    const window = published ? mine.filter((s) => s.sampledAt.getTime() <= published.getTime() + 7 * 86_400_000) : mine;
    const w = window[window.length - 1];
    out[id] = { views7d: w ? (w.metrics.views as number) : null, latest: last.metrics.views as number, sampledAt: last.sampledAt.toISOString(), source: last.source };
  }
  return out;
}

/**
 * Commission over [fromDate, toDate] (YYYY-MM-DD, KST report dates), for the home screen and other summaries.
 * null = no Partners report has ever been imported (unknown), 0 = imported and nothing earned.
 */
export async function commissionTotals(ctx: PlatformContext, workspaceId: string, fromDate: string, toDate: string): Promise<{ pendingKrw: number | null; confirmedKrw: number | null }> {
  const events = await growthRepo(ctx).revenue(workspaceId);
  if (!events.length) return { pendingKrw: null, confirmedKrw: null };
  const keys = keyStates(events).filter((k) => k.date >= fromDate && k.date <= toDate);
  return { pendingKrw: keys.reduce((a, k) => a + k.net.PENDING, 0), confirmedKrw: keys.reduce((a, k) => a + k.net.CONFIRMED, 0) };
}
