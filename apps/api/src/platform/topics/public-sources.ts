import { SaxesParser } from 'saxes';
import { SourceError, readSource, type FetchLike } from './source-http';

export const SOURCE_WIKIPEDIA = 'WIKIPEDIA_KO_TOP';
export const SOURCE_GOOGLE = 'GOOGLE_TRENDS_RSS';
export const RSS_FRESH_MS = 24 * 3600_000;
const DAY_MS = 86400_000;
const WIKI_TOP = 'https://wikimedia.org/api/rest_v1/metrics/pageviews/top/ko.wikipedia/all-access/';
export const WIKI_AGENT = 'AICreativeStudioTrendBot/1.0 (https://github.com/stufit/ai_creative_studio)';
const GOOGLE_FEED = 'https://trends.google.com/trending/rss?geo=KR';
const GOOGLE_DISCOVERY = 'https://trends.google.com/trending?geo=KR';
const TRENDS_NS = 'https://trends.google.com/trending/rss';

export type PublicSourceKey = typeof SOURCE_WIKIPEDIA | typeof SOURCE_GOOGLE;
export interface ArticleLink { title: string; url: string }
export interface DiscoveryEvidence {
  sourceKey: PublicSourceKey;
  title: string;
  url: string;
  metricDate: string;
  relatedLinks?: ArticleLink[];
  rank?: number;
}
export interface PublicSignal {
  sourceKey: PublicSourceKey;
  externalKey: string;
  signal: number;
  signalUnit: 'PAGEVIEWS' | 'APPROX_SEARCHES';
  velocityRatio: number | null;
  ratioLowerBound?: boolean;
  evidence: DiscoveryEvidence;
}
export interface PublicCall { endpoint: string; detail: string; units: 0; ok: boolean; reason?: string }
interface PublicSnapshot { signals: PublicSignal[]; skipped: number; metricDate: string | null; errorCode: string | null }
const bad = () => new SourceError('BAD_RESPONSE');
const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 2_147_483_647;
export const discoveryKey = (title: string) => title.normalize('NFKC').toLowerCase().replace(/[_\s]+/g, ' ').trim();

async function publicRequest(url: string, accept: string, fetchImpl: FetchLike | undefined, calls: PublicCall[], detail: string, parse: (body: string) => void, userAgent?: string) {
  const target = new URL(url);
  const call: PublicCall = { endpoint: target.pathname, detail, units: 0, ok: false };
  calls.push(call);
  try {
    const res = await readSource(target, { Accept: accept, ...(userAgent ? { 'User-Agent': userAgent } : {}) }, fetchImpl);
    if (!res.ok) throw new SourceError(`HTTP_${res.status}`);
    parse(res.body);
    call.ok = true;
  } catch (e) {
    call.reason = e instanceof SourceError ? e.code : 'BAD_RESPONSE';
    throw new SourceError(call.reason);
  }
}

interface Pageview { article: string; views: number; rank: number }
function pageviews(body: string, date: string): Pageview[] {
  const { items } = JSON.parse(body) as { items?: { project: string; access: string; year: string; month: string; day: string; articles?: Pageview[] }[] };
  if (!Array.isArray(items)) throw bad();
  if (items.length === 0) throw new SourceError('DATA_DELAYED');
  const [item] = items;
  if (!item || item.project !== 'ko.wikipedia' || item.access !== 'all-access' ||
      [item.year, item.month, item.day].join('-') !== date || !Array.isArray(item.articles)) throw bad();
  if (item.articles.length === 0) throw new SourceError('DATA_DELAYED');
  if (item.articles.length > 1000 || item.articles.some((r) => !r || typeof r.article !== 'string' || !r.article.trim() ||
      !isCount(r.views) || !isCount(r.rank) || r.rank < 1 || r.rank > 1000)) throw bad();
  return item.articles;
}

const NON_ARTICLE = /^(?:특수|토론|사용자(?:토론| 토론)?|위키백과(?:토론| 토론)?|백|위키프로젝트(?:토론| 토론)?|파일(?:토론| 토론)?|그림|미디어|미디어위키(?:토론| 토론)?|틀(?:토론| 토론)?|도움말(?:토론| 토론)?|분류(?:토론| 토론)?|포털(?:토론| 토론)?|초안(?:토론| 토론)?|모듈(?:토론| 토론)?|special|talk|user(?: talk)?|wikipedia(?: talk)?|wp|project(?: talk)?|file(?: talk)?|image(?: talk)?|media|mediawiki(?: talk)?|template(?: talk)?|help(?: talk)?|category(?: talk)?|portal(?: talk)?|draft(?: talk)?|module(?: talk)?|timedtext(?: talk)?|gadget(?: definition)?(?: talk)?)\s*:/i;
const WIKI_NOISE = new Set(['대문', 'main page', '문화방송', '한국방송공사', '한국교육방송공사', 'sbs', '네이버', '다음', '구글', '유튜브']);
export function articleTopic(article: string): boolean {
  const key = discoveryKey(article);
  return !NON_ARTICLE.test(key) && !WIKI_NOISE.has(key) && !/\(동음이의(?:어)?\)$/.test(key);
}

export async function wikipediaSnapshot(now: Date, fetchImpl: FetchLike | undefined, calls: PublicCall[]): Promise<PublicSnapshot> {
  const date = (daysAgo: number) => new Date(now.getTime() - daysAgo * DAY_MS).toISOString().slice(0, 10);
  const get = async (day: string) => {
    let rows: Pageview[] = [];
    await publicRequest(WIKI_TOP + day.replace(/-/g, '/'), 'application/json', fetchImpl, calls, day,
      (body) => { rows = pageviews(body, day); }, WIKI_AGENT);
    return rows;
  };
  let metricDate = date(1), errorCode: string | null = null;
  let current: Pageview[], previous: Pageview[] = [];
  try {
    current = await get(metricDate);
  } catch (e) {
    const code = (e as SourceError).code;
    if (code !== 'HTTP_404' && code !== 'DATA_DELAYED') throw e;
    metricDate = date(2);
    current = await get(metricDate);
    errorCode = 'DATA_DELAYED';
  }
  if (!errorCode) {
    try { previous = await get(date(2)); }
    catch (e) { errorCode = (e as SourceError).code; }
  }
  const previousByTitle = new Map(previous.map((r) => [r.article, r.views]));
  const floor = previous.length === 1000 ? Math.min(...previous.map((r) => r.views)) : undefined;
  const seen = new Set<string>();
  const signals: PublicSignal[] = [];
  for (const r of current) {
    if (!articleTopic(r.article) || seen.has(r.article)) continue;
    seen.add(r.article);
    const before = previousByTitle.get(r.article) ?? floor;
    const url = new URL('https://ko.wikipedia.org/w/index.php');
    url.searchParams.set('title', r.article);
    signals.push({
      sourceKey: SOURCE_WIKIPEDIA, externalKey: r.article, signal: r.views, signalUnit: 'PAGEVIEWS',
      velocityRatio: before ? r.views / before : null, ratioLowerBound: !!before && !previousByTitle.has(r.article),
      evidence: { sourceKey: SOURCE_WIKIPEDIA, title: r.article.replace(/_/g, ' '), url: url.href, metricDate, rank: r.rank },
    });
  }
  return { signals, skipped: current.length - signals.length, metricDate, errorCode };
}

interface RssItem { title?: string; pubDate?: string; traffic?: string; news: ArticleLink[] }
function safeArticleLink(title: string | undefined, raw: string | undefined): ArticleLink | null {
  if (!title || !raw || raw.length > 2048) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return { title: title.slice(0, 300), url: url.href };
  } catch { return null; }
}

/** RSS 2.0 parser using the extension namespace URI, independent of the feed's chosen prefix. */
function rssItems(xml: string): RssItem[] {
  const items: RssItem[] = [];
  const path: string[] = [];
  let channel = false;
  let item: RssItem | undefined;
  let news: { title?: string; url?: string } | undefined;
  let field: ((value: string) => void) | undefined;
  let value = '';
  const parser = new SaxesParser({ xmlns: true });
  parser.on('error', () => { throw bad(); });
  parser.on('doctype', () => { throw bad(); });
  parser.on('opentag', (tag) => {
    if (field) throw bad();
    path.push(tag.uri === TRENDS_NS ? `ht:${tag.local}` : tag.uri ? '?' : tag.local);
    const key = path.join('/');
    if (key === 'rss/channel/title') field = (text) => { channel = !!text; };
    if (key === 'rss/channel/item') item = { news: [] };
    if (item && path.length === 4) {
      const current = item;
      switch (key) {
        case 'rss/channel/item/title': field = (text) => { current.title = text; }; break;
        case 'rss/channel/item/pubDate': field = (text) => { current.pubDate = text; }; break;
        case 'rss/channel/item/ht:approx_traffic': field = (text) => { current.traffic = text; }; break;
        case 'rss/channel/item/ht:news_item': news = {}; break;
      }
    }
    if (news) {
      const current = news;
      if (key === 'rss/channel/item/ht:news_item/ht:news_item_title') field = (text) => { current.title = text; };
      if (key === 'rss/channel/item/ht:news_item/ht:news_item_url') field = (text) => { current.url = text; };
    }
  });
  const append = (text: string) => { if (field) value += text; };
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => {
    field?.(value.trim());
    field = undefined;
    value = '';
    const key = path.join('/');
    if (item && news && key === 'rss/channel/item/ht:news_item') {
      const link = safeArticleLink(news.title, news.url);
      if (link && item.news.length < 3 && !item.news.some((r) => r.url === link.url)) item.news.push(link);
      news = undefined;
    }
    if (item && key === 'rss/channel/item') {
      items.push(item);
      item = undefined;
    }
    path.pop();
  });
  parser.write(xml).close();
  if (!channel) throw bad();
  return items;
}

export async function googleSnapshot(now: Date, fetchImpl: FetchLike | undefined, calls: PublicCall[]): Promise<PublicSnapshot> {
  const byKey = new Map<string, PublicSignal>();
  let items = 0;
  await publicRequest(GOOGLE_FEED, 'application/rss+xml', fetchImpl, calls, 'KR', (body) => {
    for (const r of rssItems(body)) {
      items++;
      const t = Date.parse(r.pubDate ?? '');
      const bucket = r.traffic?.trim();
      const count = bucket && /^(?:\d+|\d{1,3}(?:,\d{3})+)\+?$/.test(bucket) ? Number(bucket.replace(/[, +]/g, '')) : NaN;
      if (!r.title || !Number.isFinite(t) || !isCount(count)) throw bad();
      if (r.title.length > 300 || t > now.getTime() || now.getTime() - t >= RSS_FRESH_MS) continue;
      const key = discoveryKey(r.title);
      const old = byKey.get(key);
      const metricDate = new Date(t).toISOString();
      if (!key || (old && (old.evidence.metricDate > metricDate || (old.evidence.metricDate === metricDate && old.signal >= count)))) continue;
      byKey.set(key, {
        sourceKey: SOURCE_GOOGLE, externalKey: key, signal: count, signalUnit: 'APPROX_SEARCHES', velocityRatio: null,
        evidence: { sourceKey: SOURCE_GOOGLE, title: r.title, url: GOOGLE_DISCOVERY, metricDate, relatedLinks: r.news },
      });
    }
  });
  return { signals: [...byKey.values()], skipped: items - byKey.size, metricDate: null, errorCode: items && !byKey.size ? 'NO_FRESH_ITEMS' : null };
}
