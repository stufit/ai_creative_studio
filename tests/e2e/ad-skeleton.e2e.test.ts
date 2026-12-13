import { describe, expect, it } from 'vitest';
import { adFillPrompt, adSceneSkeleton, applyAdSkeleton } from '@acs/orchestrator';
import { parseStoryboard } from '@acs/contracts';
import { adPackshotIssues } from '@acs/compliance';

const claims = [{ claimId: 'c1', approvedText: '한 손에 쥐는 크기' }, { claimId: 'c2', approvedText: '짐벌에 달린 카메라' }, { claimId: 'c3', approvedText: '본체 앞면의 화면' }];

describe('ad scene skeleton', () => {
  it('30 s LOCKED_COMPOSITE: one 3 s generated scene, one claim per product scene, 4 s packshot + CTA last', () => {
    const sk = adSceneSkeleton({ durationSec: 30, productAssetIds: ['a', 'b', 'c'], claims, productRenderMode: 'LOCKED_COMPOSITE' })!;
    expect(sk.map((x) => [x.purpose, x.renderStrategy, x.durationMs, x.productAssetIds, x.claimIds, x.onScreenText])).toEqual([
      ['HOOK', 'GENERATIVE', 3000, [], [], ''],
      ['PRODUCT_REVEAL', 'LOCKED_COMPOSITE', 7800, ['a'], ['c1'], '한 손에 쥐는 크기'], ['DEMO', 'LOCKED_COMPOSITE', 7600, ['b'], ['c2'], '짐벌에 달린 카메라'],
      ['DEMO', 'LOCKED_COMPOSITE', 7600, ['c'], ['c3'], '본체 앞면의 화면'], ['CTA', 'LOCKED_COMPOSITE', 4000, ['a'], [], ''],
    ]);
    expect(sk.reduce((t, x) => { expect(x.startMs).toBe(t); return t + x.durationMs; }, 0)).toBe(30_000);
    const sb = { durationMs: 30_000, scenes: sk.map((x) => ({ ...x, characterIds: [], visualDescription: '', dialogue: '', imagePrompt: '', videoPrompt: '', fictionalDepiction: false, audioStrategy: 'TTS' as const })) };
    expect(adPackshotIssues(sb as never, 30)).toEqual([]);
    // Long ads add generated clips only to keep each product still within the 10 s scene limit.
    const long = adSceneSkeleton({ durationSec: 60, productAssetIds: ['a'], claims, productRenderMode: 'LOCKED_COMPOSITE' })!;
    expect(long.filter((x) => x.renderStrategy === 'GENERATIVE').length).toBe(9);
    expect(long.every((x) => x.durationMs <= 10_000)).toBe(true);
  });
  it('STATIC_MOTION never plans a generated scene; no product or mode → no skeleton', () => {
    const sk = adSceneSkeleton({ durationSec: 15, productAssetIds: ['a'], claims: [], productRenderMode: 'STATIC_MOTION' })!;
    expect(sk.every((x) => x.renderStrategy === 'STATIC_MOTION' && x.productAssetIds.length === 1)).toBe(true);
    expect(sk.reduce((t, x) => t + x.durationMs, 0)).toBe(15_000);
    expect(adSceneSkeleton({ durationSec: 30, productAssetIds: [], claims, productRenderMode: 'LOCKED_COMPOSITE' })).toBeNull();
    expect(adSceneSkeleton({ durationSec: 30, productAssetIds: ['a'], claims, productRenderMode: 'APPROVED_GENERATIVE' })).toBeNull();
  });
  it('restores only timing of a draft that follows the skeleton; the model\'s bindings are kept for the guards', () => {
    const sk = adSceneSkeleton({ durationSec: 30, productAssetIds: ['a'], claims: claims.slice(0, 1), productRenderMode: 'LOCKED_COMPOSITE' })!;
    const draft = { durationMs: 25_000, scenes: sk.map((x) => ({ sceneId: x.sceneId, startMs: 0, durationMs: 1000, renderStrategy: 'GENERATIVE', productAssetIds: ['zz'] })) };
    const fixed = applyAdSkeleton(draft, sk) as typeof draft;
    expect(fixed.durationMs).toBe(30_000);
    expect(fixed.scenes.map((x) => [x.startMs, x.durationMs])).toEqual(sk.map((x) => [x.startMs, x.durationMs]));
    expect(fixed.scenes.every((x) => x.renderStrategy === 'GENERATIVE' && x.productAssetIds[0] === 'zz')).toBe(true);
    const other = { scenes: [{ sceneId: 'x1' }] };
    expect(applyAdSkeleton(other, sk)).toBe(other);
  });
  it('a fill-only draft gets every structural field from the skeleton and parses as a valid storyboard', () => {
    const sk = adSceneSkeleton({ durationSec: 30, productAssetIds: ['a', 'b'], claims, productRenderMode: 'LOCKED_COMPOSITE' })!;
    const prompt = adFillPrompt(sk, { topic: 't', language: 'ko-KR' });
    expect(prompt).toContain(`exactly ${sk.length} scenes`);
    const fill = { title: 'T', scenes: sk.map((x) => ({ sceneId: x.sceneId, visualDescription: 'v', dialogue: x.purpose === 'CTA' ? '자세한 정보는 프로필에서' : x.claimIds.length ? '화면도 선명해요' : '', imagePrompt: 'park', videoPrompt: 'slow pan' })) };
    const sb = parseStoryboard(applyAdSkeleton(fill, sk), { durationSec: 30, allowedClaimIds: claims.map((c) => c.claimId), allowedProductAssetIds: ['a', 'b'] });
    expect(sb.scenes.map((x) => [x.renderStrategy, x.durationMs, x.claimIds, x.onScreenText, x.audioStrategy, x.fictionalDepiction])).toEqual(
      sk.map((x) => [x.renderStrategy, x.durationMs, x.claimIds, x.purpose === 'CTA' ? '자세한 정보는 프로필에서' : x.onScreenText, x.purpose === 'CTA' || x.claimIds.length ? 'TTS' : 'SILENT', x.renderStrategy === 'GENERATIVE']));
    // Claim scenes speak the approved text, never the model's own wording.
    expect(sb.scenes.filter((x) => x.claimIds.length).map((x) => x.dialogue)).toEqual(claims.map((c) => c.approvedText));
    // A model that adds structure of its own is not a fill-only draft: only timing is restored and the guards judge the rest.
    const full = { scenes: sk.map((x) => ({ sceneId: x.sceneId, renderStrategy: 'GENERATIVE' })) };
    expect((applyAdSkeleton(full, sk) as typeof full).scenes.every((x) => x.renderStrategy === 'GENERATIVE')).toBe(true);
  });
});
