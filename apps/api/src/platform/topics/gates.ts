import { normalizeText, stripParticle, tokens } from './cluster';
import {
  ABSTRACT_LEXICON, CATEGORIES, GENERIC_WORDS, HARD_MEDIA_CHARTS, CATEGORY_LEXICON, CATEGORY_WEIGHTS, REJECT_LEXICON, type TopicCategory, YOUTUBE_CATEGORY_PRIOR, YOUTUBE_CATEGORY_TRIGGER,
} from './policy';

/**
 * Gates 1 and 2 (ADR-0014 §5). Deterministic: word lists, YouTube chart categories and the workspace blocklist.
 * The default is the allowlist: a cluster that does not land in an allowlisted category is HOLD, not PASS.
 */
export type GateState = 'PASS' | 'ABSTRACT_ONLY' | 'HOLD' | 'REJECTED' | 'NOISE';
export interface GateInput {
  keywords: string[];
  /** Member video titles and their YouTube category ids (titles are only matched here, never sent to a model). */
  members: { title: string; categoryId: string; channelTitle: string }[];
}
export interface Blocklist { terms: string[]; categories: string[] }
export interface GateResult {
  state: GateState;
  codes: string[];
  category: TopicCategory | null;
  path: 'DIRECT' | 'ABSTRACTED' | null;
  /** Label keywords that are allowlisted category terms: the topic itself. Empty unless a category was found. */
  anchors: string[];
  /**
   * Words the angle, script and captions must never use: label keywords that are not category terms (YouTube alone
   * cannot tell a common noun from a person, channel or product name, so every unknown word is treated as a name) and the
   * member channels' names. Set on both paths.
   */
  forbiddenTerms: string[];
}

const isAscii = (s: string) => /^[\x20-\x7e]+$/.test(s);
/**
 * One-character and ASCII terms match a whole token; terms with a space match the text. Longer Korean terms match inside
 * a token in `contains` mode (reject lists: err on the side of rejecting) and at the start of a token in `prefix` mode
 * (category lists: "목소리" must not count as "소리").
 */
export function termHits(text: string, terms: readonly string[], mode: 'contains' | 'prefix' = 'contains'): string[] {
  const norm = normalizeText(text);
  const toks = new Set(norm.split(' ').flatMap((t) => [t, stripParticle(t)]));
  const out: string[] = [];
  for (const raw of terms) {
    const term = raw.toLowerCase();
    if (term.includes(' ')) { if (norm.includes(term)) out.push(raw); continue; }
    if (term === '♥') { if (text.includes('♥')) out.push(raw); continue; }
    if (isAscii(term) || [...term].length < 2) { if (toks.has(term)) out.push(raw); continue; }
    // prefix: the whole token, or a longer token that starts with a term of three or more letters ("카피바라들").
    for (const t of toks) if (mode === 'prefix' ? t === term || ([...term].length >= 3 && t.startsWith(term)) : t.includes(term)) { out.push(raw); break; }
  }
  return out;
}

/** Codes of `lexicon` that hit a label keyword, or at least half of the titles. */
function lexiconCodes(lexicon: Record<string, string[]>, keywords: string[], titles: string[]): string[] {
  const label = keywords.join(' ');
  const need = Math.max(1, Math.ceil(titles.length / 2));
  return Object.entries(lexicon).filter(([, terms]) => termHits(label, terms).length > 0 || titles.filter((t) => termHits(t, terms).length > 0).length >= need).map(([code]) => code);
}

/** Label keywords that are allowlisted terms of any category (the cluster's anchors). */
export const anchorsOf = (keywords: string[]): string[] => keywords.filter((k) => CATEGORIES.some((c) => termHits(k, CATEGORY_LEXICON[c], 'prefix').length > 0));

/**
 * Allowlisted category. A category needs at least one label keyword in its list (titles alone never classify: in the
 * 2026-12-14 sample, clusters on generic words such as "낯선" passed through title majorities). Title majority and the
 * YouTube chart prior only break ties. Remaining ties → higher channel weight.
 */
export function classify(keywords: string[], members: GateInput['members']): TopicCategory | null {
  const label = keywords.join(' ');
  const score = new Map<TopicCategory, number>();
  for (const c of CATEGORIES) {
    const k = termHits(label, CATEGORY_LEXICON[c], 'prefix').length * 2;
    if (!k) continue;
    const t = members.filter((m) => termHits(m.title, CATEGORY_LEXICON[c], 'prefix').length > 0).length / Math.max(1, members.length);
    const prior = members.filter((m) => YOUTUBE_CATEGORY_PRIOR[m.categoryId] === c).length / Math.max(1, members.length);
    // A title-only hit counts when at least half of the members agree; the label decides otherwise.
    const s = k + (t >= 0.5 ? 1 : 0) + (prior >= 0.5 ? 1 : 0);
    if (s > 0) score.set(c, s);
  }
  if (!score.size) return null;
  return [...score.entries()].sort((a, b) => b[1] - a[1] || CATEGORY_WEIGHTS[b[0]] - CATEGORY_WEIGHTS[a[0]] || CATEGORIES.indexOf(a[0]) - CATEGORIES.indexOf(b[0]))[0]![0];
}

const uniq = <T>(a: T[]) => [...new Set(a)];

export function gate1(input: GateInput, block: Blocklist = { terms: [], categories: [] }): GateResult {
  const titles = input.members.map((m) => m.title);
  const base = { category: null, path: null, anchors: [] as string[], forbiddenTerms: [] as string[] };
  if (!input.keywords.length) return { ...base, state: 'NOISE', codes: ['NOISE'] };

  const blocked = block.terms.filter((t) => termHits(input.keywords.join(' '), [t]).length || titles.some((x) => termHits(x, [t]).length));
  if (blocked.length) return { ...base, state: 'REJECTED', codes: ['BLOCKLIST'] };

  const reject = lexiconCodes(REJECT_LEXICON, input.keywords, titles);
  if (reject.length) return { ...base, state: 'REJECTED', codes: reject };

  // Triggers that allow only the abstracted path: chart category of the majority of members, abstract lexicon, or a
  // keyword that is (part of) a member channel's name.
  const triggers: string[] = [];
  const byChart = new Map<string, number>();
  for (const m of input.members) { const c = YOUTUBE_CATEGORY_TRIGGER[m.categoryId]; if (c) byChart.set(c, (byChart.get(c) ?? 0) + 1); }
  for (const [code, n] of byChart) if (n >= Math.max(1, Math.ceil(input.members.length / 2))) triggers.push(code);
  // Music and game charts: the subject is the work itself (song, game). Nothing to abstract; rejected.
  const media = input.members.filter((m) => HARD_MEDIA_CHARTS.has(m.categoryId)).length;
  if (media >= Math.max(1, Math.ceil(input.members.length / 2))) return { ...base, state: 'REJECTED', codes: ['COPYRIGHTED_MEDIA'] };
  triggers.push(...lexiconCodes(ABSTRACT_LEXICON, input.keywords, titles));
  const channelTokens = new Set(input.members.flatMap((m) => tokens(m.channelTitle)));
  if (input.keywords.some((k) => channelTokens.has(k))) triggers.push('BRAND_IP');

  const category = classify(input.keywords, input.members);
  if (category && block.categories.includes(category)) return { ...base, state: 'REJECTED', codes: ['BLOCKLIST'] };
  const codes = uniq(triggers);
  if (!category) return { ...base, state: codes.length ? 'REJECTED' : 'HOLD', codes: codes.length ? codes : ['UNCLASSIFIED'] };
  const anchors = anchorsOf(input.keywords);
  const forbidden = uniq([
    ...input.keywords.filter((k) => !anchors.includes(k) && !GENERIC_WORDS.has(k)),
    ...input.members.map((m) => normalizeText(m.channelTitle)).filter((s) => s.length >= 2),
  ]).slice(0, 30);
  if (!codes.length) return { state: 'PASS', codes: [], category, path: 'DIRECT', anchors, forbiddenTerms: forbidden };
  return { state: 'ABSTRACT_ONLY', codes, category, path: 'ABSTRACTED', anchors, forbiddenTerms: forbidden };
}

/** Text of a generated angle that gate 2 checks. */
export interface AngleText { title: string; hook: string; hints: string[] }
/**
 * Gate 2: the same reject lexicon plus the cluster's forbidden terms, on the model's output. The result is codes only;
 * the model text is never put into another prompt.
 */
export function gate2(a: AngleText, forbiddenTerms: string[], block: Blocklist = { terms: [], categories: [] }): string[] {
  const text = [a.title, a.hook, ...a.hints].join(' ');
  const codes = Object.entries(REJECT_LEXICON).filter(([, terms]) => termHits(text, terms).length > 0).map(([c]) => c);
  if (forbiddenTermHit(text, forbiddenTerms)) codes.push('FORBIDDEN_TERM');
  if (block.terms.some((t) => termHits(text, [t]).length)) codes.push('BLOCKLIST');
  return uniq(codes);
}

/** Forbidden term match that ignores spaces and case (ADR-0014 §7 variants: spacing, case). */
export function forbiddenTermHit(text: string, terms: string[]): boolean {
  const squash = (s: string) => normalizeText(s).replace(/\s+/g, '');
  const t = squash(text);
  return terms.some((x) => { const f = squash(x); return f.length >= 2 && t.includes(f); });
}
