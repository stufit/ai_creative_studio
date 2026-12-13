import { createHash } from 'node:crypto';
import { CANONICAL, CATEGORY_LEXICON, STOPWORDS } from './policy';
import type { YtVideo } from './youtube';

/**
 * Normalization and deterministic clustering (ADR-0014 §4, step 1). No model is involved: titles and tags are split into
 * tokens, a token becomes a topic keyword when videos from at least two channels share it (or it is an allowlisted
 * category term), and keywords whose video sets overlap are merged into one cluster.
 */

/** NFKC, lower case, bracketed tags removed, emoji and punctuation turned into spaces. */
export function normalizeText(s: string): string {
  return s.normalize('NFKC').toLowerCase()
    .replace(/[\[【(（][^\]】)）]{0,20}[\]】)）]/g, ' ')
    .replace(/#/g, ' ')
    // Bare jamo (ㅋㅋ, ㄷㄷ, ㅠㅠ; NFKC turns them into conjoining jamo) carry no topic.
    .replace(/[\u1100-\u11ff\u3130-\u318f]+/g, ' ')
    .replace(/[^\p{L}\p{N}♥\s/]/gu, ' ')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Longest first. Only stripped when at least two characters remain.
const PARTICLES = ['에서는', '에게서', '으로는', '이라는', '이라고', '에서', '에게', '한테', '으로', '처럼', '보다', '까지', '부터', '이랑', '라는', '라고', '은', '는', '이', '가', '을', '를', '의', '에', '로', '와', '과', '도', '만', '요'];
const LEXICON_TERMS = new Set(Object.values(CATEGORY_LEXICON).flat());
export function stripParticle(t: string): string {
  if (LEXICON_TERMS.has(t)) return t;
  for (const p of PARTICLES) if (t.length - p.length >= 2 && t.endsWith(p)) return t.slice(0, -p.length);
  return t;
}

/** Tokens of one text: normalized, particles stripped, stopwords, numbers and single letters (unless a lexicon term) dropped. */
export function tokens(s: string): string[] {
  const out: string[] = [];
  for (const raw of normalizeText(s).split(' ')) {
    if (!raw) continue;
    const s0 = stripParticle(raw);
    const t = CANONICAL[s0] ?? CANONICAL[raw] ?? s0;
    if (STOPWORDS.has(t) || STOPWORDS.has(raw) || /^\d+$/.test(t)) continue;
    if ([...t].length < 2 && !LEXICON_TERMS.has(t)) continue;
    out.push(t);
  }
  return out;
}

/**
 * Tokens a video contributes: its title tokens (hashtags in the title included), each counted once. The tags field is
 * not used: in the 2026-12-14 sample it was mostly unrelated catch-all tags (English, channel names) that glued
 * unrelated videos together.
 */
export function videoTokens(v: Pick<YtVideo, 'title'>): Set<string> {
  return new Set(tokens(v.title));
}

export interface Cluster {
  key: string;
  keywords: string[];
  videoIds: string[];
}

export interface ClusterOptions {
  /** A keyword needs videos from at least this many channels (allowlisted category terms need one). Default 2. */
  minChannels?: number;
  /** Keywords in more than this share of all videos are too generic. Default 0.15. */
  maxShare?: number;
  /** Merge two keywords when the Jaccard overlap of their video sets is at least this. Default 0.5. */
  mergeJaccard?: number;
  /** ... or when the smaller set lies mostly inside the larger (overlap coefficient, both sets ≥ 2). Default 0.67. */
  mergeContainment?: number;
  /** Keywords kept per cluster label. Default 3. */
  labelKeywords?: number;
}

const inter = (a: Set<string>, b: Set<string>) => { let i = 0; for (const x of a) if (b.has(x)) i++; return i; };
const jaccard = (a: Set<string>, b: Set<string>) => { const i = inter(a, b); return i / (a.size + b.size - i || 1); };
const containment = (a: Set<string>, b: Set<string>) => (Math.min(a.size, b.size) < 2 ? 0 : inter(a, b) / Math.min(a.size, b.size));

export function clusterVideos(videos: YtVideo[], o: ClusterOptions = {}): Cluster[] {
  const minChannels = o.minChannels ?? 2, maxShare = o.maxShare ?? 0.15, merge = o.mergeJaccard ?? 0.5, contain = o.mergeContainment ?? 0.67, labelN = o.labelKeywords ?? 3;
  const byKeyword = new Map<string, { videos: Set<string>; channels: Set<string> }>();
  for (const v of videos) {
    for (const t of videoTokens(v)) {
      const e = byKeyword.get(t) ?? { videos: new Set<string>(), channels: new Set<string>() };
      e.videos.add(v.id); e.channels.add(v.channelId || v.channelTitle);
      byKeyword.set(t, e);
    }
  }
  const cap = Math.max(3, Math.floor(videos.length * maxShare));
  const keywords = [...byKeyword.entries()]
    .filter(([k, e]) => e.videos.size <= cap && (e.channels.size >= minChannels || LEXICON_TERMS.has(k)))
    // Most videos first, then most channels, then the keyword itself: the order is fully deterministic.
    .sort((a, b) => b[1].videos.size - a[1].videos.size || b[1].channels.size - a[1].channels.size || (a[0] < b[0] ? -1 : 1));

  const clusters: { keywords: string[]; videos: Set<string> }[] = [];
  for (const [k, e] of keywords) {
    const hit = clusters.find((c) => jaccard(c.videos, e.videos) >= merge || containment(c.videos, e.videos) >= contain);
    if (hit) { hit.keywords.push(k); for (const id of e.videos) hit.videos.add(id); } else clusters.push({ keywords: [k], videos: new Set(e.videos) });
  }
  return clusters.map((c) => {
    const kw = c.keywords.slice(0, labelN);
    return { key: clusterKey(kw), keywords: kw, videoIds: [...c.videos].sort() };
  });
}

/** Stable key of a cluster: its label keywords sorted, hashed (same keywords on another day → same key). */
export const clusterKey = (keywords: string[]): string => `yt:${createHash('sha256').update([...keywords].sort().join('|')).digest('hex').slice(0, 16)}`;
