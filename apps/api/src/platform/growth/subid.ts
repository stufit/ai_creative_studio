import type { TrackingLink } from '../store/platform-store';

/**
 * Coupang Partners subId rules (docs/PLATFORM_WEB_DESIGN.md §5.11, §11-D1). One subId per video × platform × placement,
 * shaped `{channel}_{videoKey}_{placement}`, e.g. `yt_abc12345_desc`. Only [A-Za-z0-9_] and short, so it survives the
 * deeplink API, report CSVs and spreadsheet round trips.
 *
 * SUBID_MAX is our own conservative limit: the real maximum length / charset accepted by the Partners API must be
 * re-checked in the official guide after the account is connected (§11-D1).
 */
export const SUBID_MAX = 30;
export const SUBID_RE = /^[A-Za-z0-9_]+$/;
export const PLACEMENT_RE = /^[a-z0-9]{1,8}$/;

export type LinkPlatform = TrackingLink['platform'];
export const PLATFORM_CODE: Record<LinkPlatform, string> = { YOUTUBE: 'yt', INSTAGRAM: 'ig', TIKTOK: 'tt', OTHER: 'ot' };
export const CODE_PLATFORM: Record<string, LinkPlatform> = { yt: 'YOUTUBE', ig: 'INSTAGRAM', tt: 'TIKTOK', ot: 'OTHER' };

/**
 * Placements issued automatically on approval. `profile` = profile link / landing card (the clickable path on Shorts and
 * Reels). `desc` = YouTube description (only a secondary path: Shorts description URLs are treated as not clickable, so it
 * is never the only purchase path). Other placements (e.g. `pin` for a pinned comment) can be issued by hand.
 */
export const DEFAULT_PLACEMENTS: Record<LinkPlatform, string[]> = { YOUTUBE: ['profile', 'desc'], INSTAGRAM: ['profile'], TIKTOK: ['profile'], OTHER: ['profile'] };

/** Empty list = valid. */
export function subIdIssues(s: unknown): string[] {
  if (typeof s !== 'string' || !s) return ['required'];
  const out: string[] = [];
  if (s.length > SUBID_MAX) out.push(`at most ${SUBID_MAX} characters`);
  if (!SUBID_RE.test(s)) out.push('only A-Z, a-z, 0-9 and _');
  return out;
}
export const isValidSubId = (s: unknown): s is string => subIdIssues(s).length === 0;

/** Video key: the project id without separators, lowercase, first `len` characters (8 by default; longer on a clash). */
export const videoKey = (projectId: string, len = 8): string => projectId.replace(/[^A-Za-z0-9]/g, '').toLowerCase().slice(0, len);

export function makeSubId(projectId: string, platform: LinkPlatform, placement: string, keyLen = 8): string {
  if (!PLACEMENT_RE.test(placement)) throw new Error(`invalid placement: ${placement}`);
  const s = `${PLATFORM_CODE[platform]}_${videoKey(projectId, keyLen)}_${placement}`;
  if (!isValidSubId(s)) throw new Error(`generated subId is invalid: ${s}`);
  return s;
}

export function parseSubId(s: string): { platform: LinkPlatform; videoKey: string; placement: string } | null {
  if (!isValidSubId(s)) return null;
  const m = /^([a-z]{2})_([a-z0-9]+)_([a-z0-9]{1,8})$/.exec(s);
  if (!m || !CODE_PLATFORM[m[1]!]) return null;
  return { platform: CODE_PLATFORM[m[1]!]!, videoKey: m[2]!, placement: m[3]! };
}

/**
 * A subId not used by another video of the workspace: the 8-character key grows (10, 12, …) only when another project
 * already holds the same prefix. The same video × platform × placement always gets the same subId back.
 */
export async function uniqueSubId(taken: (subId: string) => Promise<{ projectId: string } | undefined>, projectId: string, platform: LinkPlatform, placement: string): Promise<string> {
  const max = videoKey(projectId, 64).length;
  for (let len = 8; len <= Math.max(8, max); len += 2) {
    const s = makeSubId(projectId, platform, placement, len);
    if (s.length > SUBID_MAX) break;
    const owner = await taken(s);
    if (!owner || owner.projectId === projectId) return s;
  }
  throw new Error('no free subId for this project');
}
