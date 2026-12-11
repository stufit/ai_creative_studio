import { describe, expect, it } from 'vitest';
import { AD_RUBRIC, MOTION_RUBRIC, frameToleranceMs, scoreRubric, technicalIssues } from '../src';

describe('quality', () => {
  const probe = { width: 1080, height: 1920, fps: 30, durationMs: 30000, videoCodec: 'h264', audioCodec: 'aac', decodedOk: true };
  const exp = { width: 1080, height: 1920, fps: 30, durationMs: 30000, toleranceMs: frameToleranceMs(30) };
  it('A26 technical gate: resolution, fps, duration ±1 frame, decode', () => {
    expect(technicalIssues(probe, exp)).toEqual([]);
    expect(technicalIssues({ ...probe, durationMs: 30034 }, exp)).toEqual([]);
    expect(technicalIssues({ ...probe, durationMs: 30035 }, exp)).toHaveLength(1);
    expect(technicalIssues({ ...probe, width: 720, height: 1280, decodedOk: false, fps: 24 }, exp)).toEqual(['DECODE_FAILED', 'RESOLUTION_720x1280', 'FPS_24']);
  });
  it('rubrics: weights sum to 100, thresholds 80 / 85, hard fail overrides score', () => {
    for (const r of [MOTION_RUBRIC, AD_RUBRIC]) expect(Object.values(r.weights).reduce((a, b) => a + b)).toBe(100);
    expect(scoreRubric(MOTION_RUBRIC, { motionSimilarity: 4, character: 4, anatomy: 4, temporal: 4, fun: 4 })).toMatchObject({ score: 80, passed: true });
    expect(scoreRubric(AD_RUBRIC, { productAccuracy: 4, claimDisclosure: 4, hookStory: 4, mediaQuality: 4, cta: 4 })).toMatchObject({ score: 80, passed: false });
    expect(scoreRubric(AD_RUBRIC, { productAccuracy: 5, claimDisclosure: 5, hookStory: 5, mediaQuality: 5, cta: 5 }, ['X']).passed).toBe(false);
  });
  it('a missing rubric item (e.g. failed pose detection) is not a good score', () => {
    expect(scoreRubric(MOTION_RUBRIC, { character: 5, anatomy: 5, temporal: 5, fun: 5 })).toEqual({ score: null, passed: false, missing: ['motionSimilarity'] });
  });
});
