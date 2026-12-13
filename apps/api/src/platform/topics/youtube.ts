import { YOUTUBE_BUDGET } from './policy';

/**
 * YouTube Data API v3 source adapter (ADR-0014 §2, TT-08). Official API only: one allowlisted host, no redirects,
 * response size and time limits, and a per-Pacific-day unit budget that refuses a call before it is made. The key is
 * sent as a query parameter and never appears in errors, logs or stored rows.
 */
export const YOUTUBE_HOST = 'www.googleapis.com';
const BASE = `https://${YOUTUBE_HOST}/youtube/v3/`;
const MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 20_000;

export interface YtVideo {
  id: string;
  title: string;
  channelId: string;
  channelTitle: string;
  categoryId: string;
  tags: string[];
  publishedAt: string;
  views: number | null;
  comments: number | null;
  durationSec: number | null;
  /** Charts the video was seen on in this run ('KR' overall or 'KR:<categoryId>'), or 'SEARCH'. */
  seenOn: string[];
}

export interface CallRecord { endpoint: 'videos.list' | 'search.list'; detail: string; units: number; ok: boolean; status?: number; reason?: string }

/** Day used by the YouTube quota: it resets at midnight Pacific time. */
export const quotaDay = (at: Date): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

/** Refuses any call that would exceed the day's budget; every attempted call is charged (failed ones too). */
export class QuotaBudget {
  readonly calls: CallRecord[] = [];
  constructor(readonly limit: number, private alreadySpent = 0) {}
  get spent(): number { return this.calls.reduce((n, c) => n + c.units, 0); }
  get remaining(): number { return this.limit - this.alreadySpent - this.spent; }
  canSpend(units: number): boolean { return this.remaining >= units; }
  record(c: CallRecord): void { this.calls.push(c); }
}

export class YouTubeError extends Error {
  constructor(readonly code: 'QUOTA_BUDGET' | 'QUOTA_EXCEEDED' | 'HTTP' | 'TIMEOUT' | 'TOO_LARGE' | 'BAD_RESPONSE' | 'NOT_FOUND' | 'NO_KEY', message: string) { super(message); }
}

export type FetchLike = (url: string, init: { signal: AbortSignal; redirect: 'error'; headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** ISO-8601 duration (PT1M5S) → seconds. */
export function isoDurationSec(d: string | undefined): number | null {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(d ?? '');
  if (!m) return null;
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0);
}

const num = (v: unknown): number | null => (typeof v === 'string' && /^\d+$/.test(v) ? Math.min(Number(v), 2_147_483_647) : null);

interface RawVideo { id?: unknown; snippet?: Record<string, unknown>; statistics?: Record<string, unknown>; contentDetails?: Record<string, unknown> }
export function parseVideo(raw: RawVideo, seenOn: string): YtVideo | null {
  const s = raw.snippet ?? {};
  if (typeof raw.id !== 'string' || typeof s.title !== 'string') return null;
  return {
    id: raw.id, title: s.title, channelId: String(s.channelId ?? ''), channelTitle: String(s.channelTitle ?? ''), categoryId: String(s.categoryId ?? ''),
    tags: Array.isArray(s.tags) ? (s.tags as unknown[]).filter((t): t is string => typeof t === 'string').slice(0, 30) : [],
    publishedAt: String(s.publishedAt ?? ''), views: num(raw.statistics?.viewCount), comments: num(raw.statistics?.commentCount),
    durationSec: isoDurationSec(raw.contentDetails?.duration as string | undefined), seenOn: [seenOn],
  };
}

export class YouTubeClient {
  constructor(private readonly key: string, readonly budget: QuotaBudget, private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike) {
    if (!key) throw new YouTubeError('NO_KEY', 'YouTube API key is not configured');
  }

  private async call(endpoint: CallRecord['endpoint'], path: string, params: Record<string, string>, units: number, detail: string): Promise<Record<string, unknown>> {
    if (!this.budget.canSpend(units)) {
      this.budget.record({ endpoint, detail, units: 0, ok: false, reason: 'QUOTA_BUDGET' });
      throw new YouTubeError('QUOTA_BUDGET', `daily budget would be exceeded by ${endpoint}`);
    }
    const url = new URL(BASE + path);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    if (url.hostname !== YOUTUBE_HOST) throw new YouTubeError('HTTP', 'host not allowed');
    url.searchParams.set('key', this.key);
    const rec: CallRecord = { endpoint, detail, units, ok: false };
    this.budget.record(rec);
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await this.fetchImpl(url.toString(), { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error', headers: { Accept: 'application/json' } });
    } catch (e) {
      rec.reason = (e as Error)?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK';
      throw new YouTubeError(rec.reason === 'TIMEOUT' ? 'TIMEOUT' : 'HTTP', `${endpoint} failed: ${rec.reason}`);
    }
    rec.status = res.status;
    const text = await res.text();
    if (text.length > MAX_BYTES) { rec.reason = 'TOO_LARGE'; throw new YouTubeError('TOO_LARGE', `${endpoint} response too large`); }
    let body: Record<string, unknown>;
    try { body = JSON.parse(text) as Record<string, unknown>; } catch { rec.reason = 'BAD_JSON'; throw new YouTubeError('BAD_RESPONSE', `${endpoint} returned non-JSON`); }
    if (!res.ok) {
      const reason = String(((body.error as { errors?: { reason?: string }[] } | undefined)?.errors?.[0]?.reason) ?? `HTTP_${res.status}`);
      rec.reason = reason;
      if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') throw new YouTubeError('QUOTA_EXCEEDED', `${endpoint}: ${reason}`);
      if (res.status === 404) throw new YouTubeError('NOT_FOUND', `${endpoint}: ${reason}`);
      throw new YouTubeError('HTTP', `${endpoint}: ${reason}`);
    }
    rec.ok = true;
    return body;
  }

  /** chart=mostPopular for KR (overall when categoryId is undefined). 1 unit per page of 50. */
  async mostPopular(o: { categoryId?: string; pages?: number } = {}): Promise<YtVideo[]> {
    const out: YtVideo[] = [];
    const seenOn = o.categoryId ? `KR:${o.categoryId}` : 'KR';
    let pageToken: string | undefined;
    for (let page = 0; page < (o.pages ?? 1); page++) {
      const body = await this.call('videos.list', 'videos', {
        part: 'snippet,statistics,contentDetails', chart: 'mostPopular', regionCode: 'KR', hl: 'ko', maxResults: '50',
        ...(o.categoryId ? { videoCategoryId: o.categoryId } : {}), ...(pageToken ? { pageToken } : {}),
      }, YOUTUBE_BUDGET.costs.videos, `mostPopular ${seenOn} p${page + 1}`);
      for (const it of (body.items as RawVideo[] | undefined) ?? []) { const v = parseVideo(it, seenOn); if (v) out.push(v); }
      pageToken = typeof body.nextPageToken === 'string' ? body.nextPageToken : undefined;
      if (!pageToken) break;
    }
    return out;
  }

  /**
   * Validation search (ADR-0014 §2): recent KR Korean-language shorts for a candidate keyword, then their statistics.
   * 100 + 1 units. Returns the videos with view counts.
   */
  async validate(query: string, publishedAfter: Date): Promise<YtVideo[]> {
    const body = await this.call('search.list', 'search', {
      part: 'id', q: query, type: 'video', regionCode: 'KR', relevanceLanguage: 'ko', videoDuration: 'short', order: 'viewCount',
      safeSearch: 'strict', publishedAfter: publishedAfter.toISOString(), maxResults: '25',
    }, YOUTUBE_BUDGET.costs.search, 'validate');
    const ids = ((body.items as { id?: { videoId?: string } }[] | undefined) ?? []).map((i) => i.id?.videoId).filter((x): x is string => typeof x === 'string');
    if (!ids.length) return [];
    const stats = await this.call('videos.list', 'videos', { part: 'snippet,statistics,contentDetails', id: ids.join(','), maxResults: '50' }, YOUTUBE_BUDGET.costs.videos, 'validate stats');
    return ((stats.items as RawVideo[] | undefined) ?? []).map((it) => parseVideo(it, 'SEARCH')).filter((v): v is YtVideo => !!v);
  }
}
