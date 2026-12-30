import { createHash } from 'node:crypto';
import { isSupported } from '@acs/workflows';
import { ANGLE_FORMAT, BEAT_SKELETON } from './angles';
import { BRIEF_SCHEMA, type TopicCategory } from './policy';
import { needsFactCheck } from './score';

/**
 * Script brief `topic-brief/v1` (ADR-0014 §7), frozen at approval with its hash. This is the hand-off point to the
 * NARRATED_EXPLAINER format (TT-09, built separately): the format's script step reads `title`, `hook` and `beats` and the
 * format skeleton only. Claim requires the operator to supply factual excerpts separately.
 */
export interface TopicBriefV1 {
  schema: typeof BRIEF_SCHEMA;
  topicCandidateId: string;
  angleId: string;
  policyVersion: string;
  category: TopicCategory;
  path: 'DIRECT' | 'ABSTRACTED';
  purpose: typeof ANGLE_FORMAT.purpose;
  format: typeof ANGLE_FORMAT.format;
  variant: typeof ANGLE_FORMAT.variant;
  durationSec: number;
  language: 'ko-KR';
  title: string;
  hook: string;
  voiceProfileId?: string;
  keyframeSource?: 'LOCAL_FLUX' | 'MANUAL_UPLOAD' | 'FLOW_BROWSER';
  beats: { purpose: string; intent: string; hint: string }[];
  forbiddenTerms: string[];
  discoverySources?: string[];
  /** Legacy inbox briefs may list discovery URLs here. The claim uses operator-supplied excerpts. */
  factCheckSources: string[];
  factCheckRequired: boolean;
  disclosure: 'AI_GENERATED_IMAGERY';
}

/** Consumer key the explainer format registers under; the hand-off row names it. */
export const BRIEF_CONSUMER = `${ANGLE_FORMAT.purpose}/${ANGLE_FORMAT.format}/${ANGLE_FORMAT.variant}`;

export function buildBrief(i: {
  candidateId: string; angleId: string; policyVersion: string; category: TopicCategory; path: 'DIRECT' | 'ABSTRACTED';
  title: string; hook: string; hints: string[]; forbiddenTerms: string[]; sources: string[]; durationSec?: number;
  voiceProfileId?: string; keyframeSource?: TopicBriefV1['keyframeSource'];
}): TopicBriefV1 {
  return {
    schema: BRIEF_SCHEMA, topicCandidateId: i.candidateId, angleId: i.angleId, policyVersion: i.policyVersion,
    category: i.category, path: i.path, purpose: ANGLE_FORMAT.purpose, format: ANGLE_FORMAT.format, variant: ANGLE_FORMAT.variant,
    durationSec: i.durationSec ?? ANGLE_FORMAT.durationSec, language: 'ko-KR', title: i.title, hook: i.hook, ...(i.voiceProfileId && { voiceProfileId: i.voiceProfileId }),
    ...(i.keyframeSource && { keyframeSource: i.keyframeSource }),
    beats: BEAT_SKELETON.map((b, n) => ({ ...b, hint: i.hints[n] ?? '' })),
    forbiddenTerms: i.forbiddenTerms, discoverySources: i.sources, factCheckSources: [], factCheckRequired: needsFactCheck(i.category),
    disclosure: 'AI_GENERATED_IMAGERY',
  };
}

/** Canonical JSON (sorted keys) → sha256. Any edit to the brief gives a new hash. */
export function briefHash(b: TopicBriefV1): string {
  const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v);
  return createHash('sha256').update(JSON.stringify(canon(b))).digest('hex');
}

/** Is the explainer format open in the execution matrix? Until it is, the brief waits (WAITING_FORMAT). */
export const explainerFormatReady = (): boolean => isSupported(ANGLE_FORMAT.purpose, ANGLE_FORMAT.format as never);
