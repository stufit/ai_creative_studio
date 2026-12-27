import { describe, expect, it } from 'vitest';
import { PROJECT_STATES, assertTransition, canTransition, hashJson } from '../src';

describe('project state machine', () => {
  it('follows the happy path for ads and entertainment', () => {
    const ad = ['DRAFT', 'VALIDATING', 'READY', 'GENERATING', 'QUALITY_CHECK', 'RENDERING', 'FINAL_QA', 'AD_COMPLIANCE', 'REVIEW_REQUIRED', 'APPROVED', 'SCHEDULED', 'PUBLISHING', 'PUBLISHED'] as const;
    ad.slice(1).forEach((to, i) => expect(canTransition(ad[i]!, to), `${ad[i]}->${to}`).toBe(true));
    expect(canTransition('FINAL_QA', 'REVIEW_REQUIRED')).toBe(true);
  });
  it('never skips review or approval on the way to publishing', () => {
    for (const s of PROJECT_STATES) {
      if (s !== 'SCHEDULED' && s !== 'PARTIALLY_PUBLISHED') expect(canTransition(s, 'PUBLISHING'), s).toBe(false);
      if (s !== 'APPROVED' && s !== 'PUBLISHING') expect(canTransition(s, 'SCHEDULED'), s).toBe(false);
      if (s !== 'REVIEW_REQUIRED') expect(canTransition(s, 'APPROVED') && s !== 'SCHEDULED', s).toBe(false);
    }
    expect(() => assertTransition('RENDERING', 'PUBLISHED')).toThrow(/Illegal/);
  });
  it('unknown outcomes only resolve through RECONCILING', () => {
    expect(canTransition('SUBMIT_UNKNOWN', 'GENERATING')).toBe(false);
    expect(canTransition('SUBMIT_UNKNOWN', 'RECONCILING')).toBe(true);
    expect(canTransition('PUBLISH_UNKNOWN', 'PUBLISHING')).toBe(false);
  });
  it('canonical hash ignores key order', () => {
    expect(hashJson({ a: 1, b: [{ y: 2, x: 1 }] })).toBe(hashJson({ b: [{ x: 1, y: 2 }], a: 1 }));
    expect(hashJson({ a: 1 })).not.toBe(hashJson({ a: 2 }));
  });
});
