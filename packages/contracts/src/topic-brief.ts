import { z } from 'zod';

/**
 * Script brief `topic-brief/v1` (ADR-0014 §7), carried inline on a NARRATED_EXPLAINER project (project.input.topicBrief)
 * until the topic inbox (TT-10) stores briefs and projects point at them by ID. The brief is human-approved input:
 * the engine fixes the beat structure from it and the script model only fills the narration of each beat.
 *
 * `factCheckSources` are for the human review screen only and never enter a model prompt. A beat that states a fact
 * cites at least one of them by 1-based index (`sourceRefs`); that rule and the beat order are semantic checks
 * (`briefIssues` in @acs/orchestrator), not schema rules.
 */
export const TOPIC_BRIEF_SCHEMA = 'topic-brief/v1' as const;
/** Allowed topic categories (ADR-0014 §5, owner decision 6). Anything else is not a brief. */
export const TOPIC_CATEGORIES = [
  'HISTORY', 'SCIENCE', 'NATURE_ANIMAL', 'LANGUAGE', 'SEASON_CULTURE', 'MYTH_FOLKLORE', 'HERITAGE_PLACE', 'FOOD', 'TECH_EXPLAINER', 'SPORTS_SCIENCE',
] as const;
export type TopicCategory = (typeof TOPIC_CATEGORIES)[number];
/** Categories whose final video cannot be approved without the reviewer's fact-check confirmation (ADR-0014 §7, TT-14). */
export const FACT_CHECK_REQUIRED_CATEGORIES: readonly TopicCategory[] = ['HISTORY', 'MYTH_FOLKLORE'];
export const TOPIC_PATHS = ['DIRECT', 'ABSTRACTED'] as const;
export const BRIEF_BEAT_PURPOSES = ['HOOK', 'FACT', 'TWIST', 'ENDING'] as const;
export const BRIEF_BEAT_INTENTS = ['QUESTION', 'CONTEXT', 'DETAIL', 'COMPARISON', 'EXAMPLE', 'CONFLICT', 'REVERSAL', 'PAYOFF'] as const;
/** Brief beats: the hook, 4–7 body beats and the payoff (the CTA is added by the engine). */
export const BRIEF_BEATS = { min: 6, max: 9 } as const;
export const BRIEF_LIMITS = { title: 30, hook: 40, angle: 60, hint: 60, term: 40, terms: 20, sources: 8, sourceTitle: 120, url: 500, excerpt: 600, subject: 40 } as const;

const text = (max: number) => z.string().min(1).max(max);
export const briefBeatSchema = z.object({
  purpose: z.enum(BRIEF_BEAT_PURPOSES),
  intent: z.enum(BRIEF_BEAT_INTENTS),
  hint: text(BRIEF_LIMITS.hint),
  sourceRefs: z.array(z.number().int().min(1).max(BRIEF_LIMITS.sources)).max(BRIEF_LIMITS.sources).optional(),
}).strict();
export const factCheckSourceSchema = z.object({
  url: z.string().max(BRIEF_LIMITS.url).regex(/^https:\/\/[^\s/]+\/\S*$/, 'https URL'),
  title: text(BRIEF_LIMITS.sourceTitle),
  /**
   * The passage of the source that backs the beats citing it, copied by the person who entered the source. With an
   * excerpt the fact gate checks each claim against it (numbers, superlatives, the local judge); a claim citing only
   * sources without one cannot pass the gate of an inbox brief.
   */
  excerpt: z.string().min(1).max(BRIEF_LIMITS.excerpt).optional(),
}).strict();
/**
 * What the pictures must show (an animal brief: the named species). `en` is the English common name the image prompts
 * and the picture subject check use (letters, spaces and hyphens only).
 */
export const briefSubjectSchema = z.object({
  ko: text(BRIEF_LIMITS.subject),
  en: z.string().min(2).max(BRIEF_LIMITS.subject).regex(/^[a-z][a-z -]*[a-z]$/, 'lower-case English name'),
}).strict();
export const topicBriefSchema = z.object({
  schema: z.literal(TOPIC_BRIEF_SCHEMA),
  variant: z.literal('NARRATED_EXPLAINER'),
  category: z.enum(TOPIC_CATEGORIES),
  path: z.enum(TOPIC_PATHS),
  title: text(BRIEF_LIMITS.title),
  hook: text(BRIEF_LIMITS.hook),
  angle: text(BRIEF_LIMITS.angle).optional(),
  beats: z.array(briefBeatSchema).min(BRIEF_BEATS.min).max(BRIEF_BEATS.max),
  forbiddenTerms: z.array(text(BRIEF_LIMITS.term)).max(BRIEF_LIMITS.terms),
  factCheckSources: z.array(factCheckSourceSchema).min(1).max(BRIEF_LIMITS.sources),
  /** Set by the topic inbox (TT-11); absent for a brief entered on the create wizard. */
  topicCandidateId: z.string().min(1).max(128).optional(),
  angleId: z.string().min(1).max(128).optional(),
  policyVersion: z.string().min(1).max(64).optional(),
  /** The frozen inbox brief (topic_briefs row and its sha256) this explainer brief was claimed from. */
  inboxBriefId: z.string().min(1).max(128).optional(),
  inboxBriefHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  subject: briefSubjectSchema.optional(),
}).strict();
export type TopicBrief = z.infer<typeof topicBriefSchema>;
export type BriefBeat = z.infer<typeof briefBeatSchema>;
export type BriefSubject = z.infer<typeof briefSubjectSchema>;
