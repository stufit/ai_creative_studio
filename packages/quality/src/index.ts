/** Media facts as reported by a probe (ffprobe in production, the mock renderer in Phase 1). */
export interface MediaProbe { width: number; height: number; fps: number; durationMs: number; videoCodec: string; audioCodec: string | null; decodedOk: boolean }

export interface TechnicalExpectation { width: number; height: number; fps: number; durationMs: number; toleranceMs: number }
export const DELIVERY_SPEC = { width: 1080, height: 1920, fps: 30 } as const;

/** Hard technical gate (architecture §11.2): any code here is a hard failure. */
export function technicalIssues(p: MediaProbe, e: TechnicalExpectation): string[] {
  const out: string[] = [];
  if (!p.decodedOk) out.push('DECODE_FAILED');
  if (p.width !== e.width || p.height !== e.height) out.push(`RESOLUTION_${p.width}x${p.height}`);
  if (p.fps !== e.fps) out.push(`FPS_${p.fps}`);
  if (Math.abs(p.durationMs - e.durationMs) > e.toleranceMs) out.push(`DURATION_${p.durationMs}ms_expected_${e.durationMs}ms`);
  if (p.videoCodec !== 'h264') out.push(`VIDEO_CODEC_${p.videoCodec}`);
  return out;
}
/** ±1 frame at the delivery frame rate. */
export const frameToleranceMs = (fps: number): number => Math.ceil(1000 / fps);

export type Rubric = Record<string, number>;
export interface RubricSpec { weights: Record<string, number>; passScore: number }
/** Motion rubric: architecture §11.2 (pass ≥ 80). */
export const MOTION_RUBRIC: RubricSpec = { weights: { motionSimilarity: 30, character: 25, anatomy: 20, temporal: 15, fun: 10 }, passScore: 80 };
/** Ad rubric: commerce design §5 (pass ≥ 85). */
export const AD_RUBRIC = { weights: { productAccuracy: 30, claimDisclosure: 25, hookStory: 20, mediaQuality: 15, cta: 10 }, passScore: 85 } satisfies RubricSpec;

export function adSceneRubric(scope: { hasProductReference: boolean; hasClaims: boolean; isCta: boolean }): RubricSpec {
  const { productAccuracy, claimDisclosure, cta, ...visualWeights } = AD_RUBRIC.weights;
  return { passScore: AD_RUBRIC.passScore, weights: {
    ...visualWeights,
    ...(scope.hasProductReference ? { productAccuracy } : {}),
    ...(scope.hasClaims ? { claimDisclosure } : {}),
    ...(scope.isCta ? { cta } : {}),
  } };
}

export const SCENE_VISUAL_CHECKS = {
  SUBJECT_SHAPE_DRIFT: 'Keep the subject identity, silhouette, proportions and markings stable through the shot.',
  MOTION_DISCONTINUITY: 'Use continuous position and direction changes, without jumps, sliding at contact points or sudden reversals.',
  REFLECTION_MISMATCH: 'If a reflection is visible, keep it aligned with the subject and camera motion; let water distort it without inventing a separate motion.',
  BACKGROUND_DISCONTINUITY: 'Keep the set geometry, lighting and shadows consistent through the shot, except for planned gradual changes.',
  PRODUCT_IDENTITY_CHANGED: 'Where a registered product reference is supplied, preserve its shape, proportions, color, logo and packaging.',
} as const;
export type SceneVisualIssue = keyof typeof SCENE_VISUAL_CHECKS;

export function sceneVisualIssues(codes: readonly string[]): SceneVisualIssue[] {
  return [...new Set(codes.filter((code): code is SceneVisualIssue => Object.hasOwn(SCENE_VISUAL_CHECKS, code)))];
}

/**
 * Keyframe product check of an APPROVED_GENERATIVE recipe shot (a still compared with the registered product photo it was
 * edited from). Only these codes count; anything else in the answer is ignored, and an answer without a valid list is
 * QA_INVALID_RESPONSE (the shot is not regenerated on an unreadable answer).
 */
export const KEYFRAME_PRODUCT_CHECKS = {
  PRODUCT_IDENTITY_CHANGED: SCENE_VISUAL_CHECKS.PRODUCT_IDENTITY_CHANGED,
  PRODUCT_LOGO_CHANGED: 'Logos and printed text on the product appear in the same places as on the reference, with the same marks; no extra, missing or garbled marks.',
} as const;
export type KeyframeProductIssue = keyof typeof KEYFRAME_PRODUCT_CHECKS;
export function keyframeProductIssues(codes: readonly string[]): KeyframeProductIssue[] {
  return [...new Set(codes.filter((code): code is KeyframeProductIssue => Object.hasOwn(KEYFRAME_PRODUCT_CHECKS, code)))];
}
/**
 * Deterministic scene-QA gate of an APPROVED_GENERATIVE recipe clip (Apple Vision clip check). Only these codes count;
 * shape drift, such as a body that turns to another side, is not among them and stays a human review item.
 */
export const RECIPE_CLIP_CHECKS = {
  ...KEYFRAME_PRODUCT_CHECKS,
  MOTION_DISCONTINUITY: SCENE_VISUAL_CHECKS.MOTION_DISCONTINUITY,
} as const;
export type RecipeClipIssue = keyof typeof RECIPE_CLIP_CHECKS;
export function recipeClipIssues(codes: readonly string[]): RecipeClipIssue[] {
  return [...new Set(codes.filter((code): code is RecipeClipIssue => Object.hasOwn(RECIPE_CLIP_CHECKS, code)))];
}

export function meanQaScore(scores: readonly number[]): number | null {
  return scores.length ? Math.round(10 * scores.reduce((sum, score) => sum + score, 0) / scores.length) / 10 : null;
}

export interface ScoreResult { score: number | null; passed: boolean; missing: string[] }
/** Weighted 0–5 rubric → 0–100. A missing or invalid item is never treated as a good score. */
export function scoreRubric(spec: RubricSpec, rubric: Rubric, hardFails: readonly string[] = []): ScoreResult {
  const missing = Object.keys(spec.weights).filter((k) => !Number.isFinite(rubric[k]) || rubric[k]! < 0 || rubric[k]! > 5);
  if (missing.length) return { score: null, passed: false, missing };
  const weights = Object.entries(spec.weights);
  const totalWeight = weights.reduce((sum, [, weight]) => sum + weight, 0);
  const score = weights.reduce((sum, [key, weight]) => sum + rubric[key]! * weight, 0) * 20 / totalWeight;
  return { score: Math.round(score * 10) / 10, passed: hardFails.length === 0 && score >= spec.passScore, missing: [] };
}
