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
export const AD_RUBRIC: RubricSpec = { weights: { productAccuracy: 30, claimDisclosure: 25, hookStory: 20, mediaQuality: 15, cta: 10 }, passScore: 85 };

export interface ScoreResult { score: number | null; passed: boolean; missing: string[] }
/** Weighted 0–5 rubric → 0–100. A missing or invalid item is never treated as a good score. */
export function scoreRubric(spec: RubricSpec, rubric: Rubric, hardFails: readonly string[] = []): ScoreResult {
  const missing = Object.keys(spec.weights).filter((k) => typeof rubric[k] !== 'number' || rubric[k]! < 0 || rubric[k]! > 5);
  if (missing.length) return { score: null, passed: false, missing };
  const score = Object.entries(spec.weights).reduce((s, [k, w]) => s + (rubric[k]! / 5) * w, 0);
  return { score: Math.round(score * 10) / 10, passed: hardFails.length === 0 && score >= spec.passScore, missing: [] };
}
