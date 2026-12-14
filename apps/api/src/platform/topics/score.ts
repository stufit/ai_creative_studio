import { CATEGORY_WEIGHTS, FACT_CHECK_CATEGORIES, SHORTABILITY_SCORE, type TopicCategory, WEIGHTS_VERSION } from './policy';

/**
 * Score (ADR-0014 §6):
 *   score = 100 × (0.25·velocity + 0.15·strength + 0.10·crossSource + 0.20·formatFit + 0.20·shortability + 0.10·novelty) − 40·risk
 * A missing signal stays null in the breakdown and adds nothing; the other weights are not re-normalized.
 *
 * YouTube-only definitions (this slice):
 *  - velocity: views per hour since publish, median over the cluster's videos; log10(1 + vph) / 5 (100k views/h = 1).
 *    A proxy: the ADR's day-over-day ratio needs a previous run's observation of the same videos.
 *  - strength: log10(1 + max(cluster views, validation views)) / 7 (10M views = 1).
 *  - crossSource: always 0 with one DISCOVER source.
 *  - formatFit: channel category weight; the NARRATED_EXPLAINER format is the target for every allowlisted category.
 *  - shortability: from the angle model's enum; null until angles exist.
 */
export const WEIGHTS = { velocity: 0.25, strength: 0.15, crossSource: 0.1, formatFit: 0.2, shortability: 0.2, novelty: 0.1 } as const;

export interface ScoreInput {
  medianViewsPerHour: number | null;
  views: number | null;
  validationViews: number | null;
  sources: number;
  category: TopicCategory | null;
  path: 'DIRECT' | 'ABSTRACTED' | null;
  shortability: string | null;
  /** Same cluster approved in the last 30 days → 0; three or more approvals in the same category → 0.5. */
  novelty: number;
}
export interface ScoreBreakdown {
  weightsVersion: string;
  velocity: number | null; strength: number | null; crossSource: number; formatFit: number | null; shortability: number | null; novelty: number; risk: number;
  score: number;
}

const clip = (x: number) => Math.max(0, Math.min(1, x));
const r3 = (x: number) => Math.round(x * 1000) / 1000;

export function scoreTopic(i: ScoreInput): ScoreBreakdown {
  const velocity = i.medianViewsPerHour === null ? null : r3(clip(Math.log10(1 + i.medianViewsPerHour) / 5));
  const views = Math.max(i.views ?? -1, i.validationViews ?? -1);
  const strength = views < 0 ? null : r3(clip(Math.log10(1 + views) / 7));
  const crossSource = i.sources >= 2 ? 1 : 0;
  const formatFit = i.category ? CATEGORY_WEIGHTS[i.category] : null;
  const shortability = i.shortability ? SHORTABILITY_SCORE[i.shortability] ?? null : null;
  let risk = i.path === 'ABSTRACTED' ? 0.3 : 0;
  if (i.category === 'HISTORY' || i.category === 'MYTH_FOLKLORE') risk += 0.1;
  const sum = WEIGHTS.velocity * (velocity ?? 0) + WEIGHTS.strength * (strength ?? 0) + WEIGHTS.crossSource * crossSource
    + WEIGHTS.formatFit * (formatFit ?? 0) + WEIGHTS.shortability * (shortability ?? 0) + WEIGHTS.novelty * i.novelty;
  return { weightsVersion: WEIGHTS_VERSION, velocity, strength, crossSource, formatFit, shortability, novelty: i.novelty, risk: r3(risk), score: Math.round((100 * sum - 40 * risk) * 10) / 10 };
}

export const needsFactCheck = (c: TopicCategory | null): boolean => !!c && FACT_CHECK_CATEGORIES.has(c);

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
