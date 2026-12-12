import type { Post } from '../store/platform-store';
import { fail } from '../context';

/**
 * Published-link checks (platform web S4, §5.9): the system only checks the URL's FORM and host. It never fetches the page.
 * OTHER accepts any http(s) host.
 */
const HOSTS: Record<Post['platform'], string[] | null> = {
  YOUTUBE: ['youtube.com', 'youtu.be'],
  INSTAGRAM: ['instagram.com', 'instagr.am'],
  TIKTOK: ['tiktok.com'],
  OTHER: null,
};

export function parseHttpUrl(raw: unknown, path: string): URL {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return fail(path, 'required');
  if (s.length > 1000) return fail(path, 'at most 1000 characters');
  let u: URL;
  try { u = new URL(s); } catch { return fail(path, 'invalid URL'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') fail(path, 'only http(s) URLs');
  if (u.username || u.password) fail(path, 'credentials in URL are not allowed');
  return u;
}

export const hostMatches = (platform: Post['platform'], u: URL): boolean => {
  const allowed = HOSTS[platform];
  if (!allowed) return true;
  const h = u.hostname.toLowerCase();
  return allowed.some((d) => h === d || h.endsWith(`.${d}`));
};

/** Validated, normalized published link for the platform (422 when the host belongs to another platform). */
export function platformUrl(platform: Post['platform'], raw: unknown, path = 'url'): string {
  const u = parseHttpUrl(raw, path);
  if (!hostMatches(platform, u)) fail(path, `URL host ${u.hostname} does not belong to ${platform}`);
  u.hash = '';
  return u.toString();
}

/** Platform guessed from a URL (the link form pre-fills it; the user can change it). */
export function guessPlatform(raw: string): Post['platform'] | null {
  try {
    const u = new URL(raw);
    for (const p of ['YOUTUBE', 'INSTAGRAM', 'TIKTOK'] as const) if (hostMatches(p, u)) return p;
    return 'OTHER';
  } catch { return null; }
}
