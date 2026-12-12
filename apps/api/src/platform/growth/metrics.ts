import type { PlatformContext } from '../context';

/**
 * Post metrics read by other features (library cards, video detail). Owned by the growth feature (performance, W12).
 * Contract: null = no data (never 0). Keys are post ids.
 */
export async function postViews7d(_ctx: PlatformContext, _workspaceId: string, postIds: string[]): Promise<Record<string, number | null>> {
  return Object.fromEntries(postIds.map((id) => [id, null]));
}
