import { describe, expect, it } from 'vitest';
import { BACKDROP_TRANSFORM, backdropPrompt } from '@acs/orchestrator';
import { type CompositeInput, MockRenderer, lockedComposite } from '@acs/render';
import { completeReview, DEMO, createAndRun, example, nodeStatus, rig } from './helpers';

/** A30 (Phase-1 scope): one product ad and one dance clip, each end-to-end on mock providers. */
describe('E2E product ad — OWN_PRODUCT × MINIATURE × HYBRID', () => {
  it('runs every DAG node, binds the real product original, and stops at human review', async () => {
    const r = rig();
    const p = await createAndRun(r, example('own_product'));

    expect(p.state).toBe('REVIEW_REQUIRED');
    expect(nodeStatus(p)).toEqual({
      validate: 'DONE', rights: 'DONE', product_snapshot: 'DONE', claims: 'DONE', plan: 'DONE', storyboard: 'DONE', assets: 'DONE',
      audio: 'DONE', generate: 'DONE', motion: 'SKIPPED', composite: 'DONE', scene_qa: 'DONE', render: 'DONE', final_qa: 'DONE',
      ad_qa: 'DONE', approval: 'WAITING_HUMAN', preflight: 'DEFERRED', publish: 'DEFERRED', analytics: 'DEFERRED',
    });

    // Storyboard: 5 scenes, 30s, last two are locked composites of the registered product image.
    expect(p.storyboard!.scenes.map((s) => [s.purpose, s.renderStrategy])).toEqual([
      ['HOOK', 'GENERATIVE'], ['PROBLEM', 'GENERATIVE'], ['DEMO', 'GENERATIVE'], ['PRODUCT_REVEAL', 'LOCKED_COMPOSITE'], ['CTA', 'LOCKED_COMPOSITE'],
    ]);
    const original = r.store.assets.get('asset_product_demo')!.sha256;
    expect(p.scenes.s4!.composite!.sourceSha256).toBe(original);
    expect(p.scenes.s5!.composite!.sourceSha256).toBe(original);

    // Every model call went through a provider adapter; HYBRID stayed local; nothing paid.
    const local = r.providers['mock-local']!;
    expect({ SCRIPT: local.submitCount('SCRIPT'), IMAGE: local.submitCount('IMAGE_GENERATE'), I2V: local.submitCount('IMAGE_TO_VIDEO'), TTS: local.submitCount('TTS'), QA: local.submitCount('QUALITY_CHECK'), MOTION: local.submitCount('MOTION_TRANSFER') })
      .toEqual({ SCRIPT: 1, IMAGE: 3, I2V: 3, TTS: 1, QA: 3, MOTION: 0 });
    expect(r.providers['mock-cloud']!.submitCount()).toBe(0);
    expect(p.routeAudit.every((d) => d.selected?.key === 'mock.local')).toBe(true);
    // The audit trail records why each real model was not used.
    // HYBRID without allowCloudFallback: cloud models are excluded before anything else; local ones for being disabled.
    expect(p.routeAudit[0]!.considered.find((c) => c.key === 'gpt62.sol')?.reason).toBe('CLOUD_FALLBACK_NOT_ALLOWED');
    expect(p.routeAudit[0]!.considered.find((c) => c.key === 'qwen35.9b')?.reason).toContain('DISABLED');

    // Render contract + QA + compliance.
    const render = r.store.renders.get(p.renderId!)!;
    expect(render.output.probe).toMatchObject({ width: 1080, height: 1920, fps: 30, durationMs: 30000 });
    expect(render.editSpec.disclosures.map((d) => d.code)).toEqual(['AI_GENERATED', 'FICTIONAL_DEPICTION']);
    expect(render.editSpec.cta).toEqual({ destinationId: 'dest_demo', text: '제품 정보는 프로필에서' });
    expect(p.finalQa).toMatchObject({ technical: [], passed: true, score: 100 });
    expect(p.compliance).toMatchObject({ passed: true, hardFailCodes: [], requiresHumanReview: true });

    // Cost record exists and is zero for mock.
    expect(await r.studio.costs(DEMO.operator, p.id)).toMatchObject({ maxCostKrw: 15000, committedKrw: 0, settledKrw: 0 });
    expect(r.store.ledger.filter((e) => e.type === 'SETTLE')).toHaveLength(11);

    // Human approval → APPROVED. Nothing is published by the run or by approval.
    const approval = await r.studio.approveRender(DEMO.owner, p.id, { reviewId: (await completeReview(r.studio, DEMO.owner, p.id)).id, renderId: p.renderId!, channelIds: ['ch_youtube'] });
    expect(p.state).toBe('APPROVED');
    expect(approval.bindingHash).toMatch(/^[0-9a-f]{64}$/);
    expect(r.store.publishJobs).toHaveLength(0);
    expect(r.store.audit.map((a) => a.action)).toEqual(expect.arrayContaining(['project.create', 'project.run', 'project.state.REVIEW_REQUIRED', 'render.approve']));
  });

  it('also runs as PRODUCT_SHOWCASE and in CLOUD_ONLY (mock cloud)', async () => {
    const r = rig();
    const p = await createAndRun(r, example('own_product', (x) => { x.format = 'PRODUCT_SHOWCASE'; x.executionMode = 'CLOUD_ONLY'; x.durationSec = 40; }));
    expect(p.state).toBe('REVIEW_REQUIRED');
    expect(r.providers['mock-local']!.submitCount()).toBe(0);
    expect(r.providers['mock-cloud']!.submitCount()).toBeGreaterThan(0);
    expect(r.store.renders.get(p.renderId!)!.output.probe.durationMs).toBe(40000);
  });
});

describe('E2E dance — ENTERTAINMENT × DANCE × LOCAL_ONLY', () => {
  it('A23 skips the ad nodes, transfers motion per segment locally, and stops at human review', async () => {
    const r = rig();
    const p = await createAndRun(r, example('entertainment_dance'));

    expect(p.state).toBe('REVIEW_REQUIRED');
    expect(nodeStatus(p)).toEqual({
      validate: 'DONE', rights: 'DONE', product_snapshot: 'SKIPPED', claims: 'SKIPPED', plan: 'DONE', storyboard: 'DONE', assets: 'DONE',
      audio: 'SKIPPED', generate: 'SKIPPED', motion: 'DONE', composite: 'SKIPPED', scene_qa: 'DONE', render: 'DONE', final_qa: 'DONE',
      ad_qa: 'SKIPPED', approval: 'WAITING_HUMAN', preflight: 'DEFERRED', publish: 'DEFERRED', analytics: 'DEFERRED',
    });
    expect(p.storyboard!.scenes.map((s) => s.durationMs)).toEqual([10000, 10000, 10000]);

    // T01: LOCAL_ONLY made zero cloud calls.
    const local = r.providers['mock-local']!;
    expect(r.providers['mock-cloud']!.submitCount()).toBe(0);
    expect({ SCRIPT: local.submitCount('SCRIPT'), MOTION: local.submitCount('MOTION_TRANSFER'), QA: local.submitCount('QUALITY_CHECK') }).toEqual({ SCRIPT: 1, MOTION: 3, QA: 3 });
    const motion = local.submits.filter((s) => s.capability === 'MOTION_TRANSFER');
    expect(motion.every((s) => s.inputAssetIds.join() === 'char_demo,motion_demo' && s.options.keepOriginalSound === false)).toBe(true);
    // T06: local GPU work never overlapped.
    expect(r.studio.engine.localGpu.maxObserved).toBe(1);

    expect(p.finalQa).toMatchObject({ technical: [], score: 85, passed: true });
    expect(p.compliance).toBeUndefined();
    expect(p.disclosures.map((d) => d.code)).toEqual(['AI_GENERATED']);
    expect(r.store.renders.get(p.renderId!)!.editSpec.cta).toBeNull();

    await r.studio.approveRender(DEMO.operator, p.id, { reviewId: (await completeReview(r.studio, DEMO.operator, p.id)).id, renderId: p.renderId!, channelIds: ['ch_youtube', 'ch_instagram'] });
    expect(p.state).toBe('APPROVED');
  });
});

describe('E2E product ad — generated backdrops for LOCKED_COMPOSITE scenes', () => {
  it('generates one product-free backdrop per composite scene from a fixed prompt and keeps the original product', async () => {
    const inputs: CompositeInput[] = [];
    const mock = new MockRenderer();
    const renderer = {
      render: (spec: Parameters<MockRenderer['render']>[0]) => mock.render(spec),
      composite: async (i: CompositeInput) => { inputs.push(i); const o = lockedComposite(i); return { ...o, uri: `acs-composite://${o.sha256}.png` }; },
    };
    const r = rig({ renderer, compositeBackgrounds: 'GENERATED' });
    const p = await createAndRun(r, example('own_product'));
    expect(p.state).toBe('REVIEW_REQUIRED');
    // 3 generative keyframes + 2 backdrops; motion clips only for the generative scenes.
    const local = r.providers['mock-local']!;
    expect({ IMAGE: local.submitCount('IMAGE_GENERATE'), I2V: local.submitCount('IMAGE_TO_VIDEO') }).toEqual({ IMAGE: 5, I2V: 3 });
    expect(inputs.map((i) => i.scene.sceneId)).toEqual(['s4', 's5']);
    for (const i of inputs) {
      const bg = p.scenes[i.scene.sceneId]!.background!;
      expect(i).toMatchObject({ backgroundUri: bg.uri, backgroundSha256: bg.sha256, transform: BACKDROP_TRANSFORM });
      expect(i.sourceBytes).toBe(r.store.assets.get('asset_product_demo')!.bytes);
    }
    expect(backdropPrompt(0, false)).not.toMatch(/\{|storyboard/i);
    expect(backdropPrompt(1, true)).toContain('studio sweep');
    expect(p.compliance).toMatchObject({ passed: true, hardFailCodes: [] });
  });
});
