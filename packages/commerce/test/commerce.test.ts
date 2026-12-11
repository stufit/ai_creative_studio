import { describe, expect, it } from 'vitest';
import { ManualCommerceProvider, ctr } from '../src';

describe('commerce', () => {
  const w = { from: '2026-12-01', to: '2026-12-07', scope: 'campaign:c1' };
  it('A21 CTR/CVR are null for zero denominator, missing data or mismatched windows', () => {
    expect(ctr({ value: 5, window: w }, { value: 100, window: w })).toBe(0.05);
    expect(ctr({ value: 5, window: w }, { value: 0, window: w })).toBeNull();
    expect(ctr({ value: null, window: w }, { value: 100, window: w })).toBeNull();
    expect(ctr({ value: 5, window: w }, { value: 100, window: { ...w, to: '2026-12-08' } })).toBeNull();
    expect(ctr({ value: 0, window: w }, { value: 100, window: w })).toBe(0);
  });
  it('A16 manual adapter exposes no API-backed capability', async () => {
    const p = new ManualCommerceProvider();
    expect(await p.capabilities()).toEqual(['REPORT_IMPORT']);
    expect((p as any).getProduct).toBeUndefined();
    expect((p as any).createLink).toBeUndefined();
  });
});
