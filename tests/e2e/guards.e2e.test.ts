import { describe, expect, it } from 'vitest';
import { DomainError } from '@acs/contracts';
import { Budget, InMemoryStore, Semaphore } from '@acs/orchestrator';
import { completeReview, DEMO, NOW, createAndRun, disableModel, example, rig } from './helpers';

const code = async (fn: () => unknown): Promise<string> => { try { await fn(); } catch (e) { return (e as DomainError).code; } return 'NO_ERROR'; };
const codeAsync = async (fn: () => Promise<unknown>): Promise<string> => { try { await fn(); } catch (e) { return `${(e as DomainError).code}:${(e as DomainError).reason ?? ''}`; } return 'NO_ERROR'; };
const ad = (patch: (x: any) => void = () => {}) => example('own_product', patch);
const dance = (patch: (x: any) => void = () => {}) => example('entertainment_dance', patch);

describe('project creation contract (HTTP 422 / 404 / 403)', () => {
  it('A02 A03 A04 A05 A06 are rejected as VALIDATION before anything is stored', async () => {
    const r = rig();
    const bad = [
      example('affiliate_ugc', (x) => delete x.input.affiliateLinkId), dance((x) => (x.input.productId = 'p')), dance((x) => delete x.input.motionAssetId),
      dance((x) => (x.allowCloudFallback = true)), ad((x) => (x.autoPublish = true)), ad((x) => (x.engine = 'STORY')),
    ];
    for (const b of bad) expect(await code(() => r.studio.createProject(DEMO.operator, b))).toBe('VALIDATION');
    expect(r.store.projects.size).toBe(0);
  });
  it('A07 T12 other-workspace IDs look like missing rows; non-members and viewers cannot act', async () => {
    const r = rig();
    expect(await code(() => r.studio.createProject(DEMO.operator, dance((x) => (x.input.characterAssetId = 'char_other'))))).toBe('NOT_FOUND');
    expect(await code(() => r.studio.createProject(DEMO.outsider, dance()))).toBe('NOT_FOUND');
    expect(await code(() => r.studio.createProject(DEMO.viewer, dance()))).toBe('FORBIDDEN');
    expect(await code(() => r.studio.createProject({ userId: 'nobody', workspaceId: 'ws_demo' }, dance()))).toBe('NOT_FOUND');
    const p = await r.studio.createProject(DEMO.operator, dance());
    expect(await code(() => r.studio.getProject(DEMO.outsider, p.id))).toBe('NOT_FOUND');
    expect(await codeAsync(() => r.studio.runProject(DEMO.outsider, p.id, 'k'))).toBe('NOT_FOUND:');
    expect(r.store.audit.some((a) => a.action === 'access.denied' && a.entityId === p.id)).toBe(true); // A29
    expect(await code(() => r.studio.grantAuthorization(DEMO.operator, { projectId: p.id, kind: 'PAID_API_CALL', maxAmountKrw: 1000 }))).toBe('FORBIDDEN');
  });
});

describe('gates block before any model call', () => {
  it('A01 A24 schema-valid combinations without a template end in BLOCKED_UNSUPPORTED with zero calls', async () => {
    for (const req of [example('client_dance'), example('entertainment_drama'), ad((x) => (x.variantCount = 3)), ad((x) => (x.input.productRenderMode = 'APPROVED_GENERATIVE'))]) {
      const r = rig();
      const p = await createAndRun(r, req);
      expect(p.state).toBe('BLOCKED_UNSUPPORTED');
      expect(r.submits()).toBe(0);
    }
  });
  it('A24 with only the real registry (all 49 models disabled) nothing can run', async () => {
    const r = rig({ onlyRealRegistry: true });
    const p = await createAndRun(r, dance());
    expect(p.state).toBe('BLOCKED_UNSUPPORTED');
    expect(p.stateReasons[0]).toBe('NO_RUNNABLE_MODEL:SCRIPT');
    expect(r.submits()).toBe(0);
  });
  it('T01 A05 LOCAL_ONLY never falls through to cloud when no local model is runnable', async () => {
    const r = rig({ paidCloud: true, paidEnabled: true });
    disableModel(r, 'mock.local');
    const p = await createAndRun(r, dance());
    expect(p.state).toBe('BLOCKED_UNSUPPORTED');
    expect(r.submits()).toBe(0);
    expect(p.routeAudit[0]!.considered.filter((c) => c.reason === 'MODE_LOCAL_ONLY').map((c) => c.key)).toEqual(expect.arrayContaining(['mock.cloud', 'mock.cloud.paid', 'gpt62.sol']));
  });
  it('T09 rights pending/expired → BLOCKED_RIGHTS', async () => {
    for (const mutate of [(s: InMemoryStore) => (s.rights.get('rights_demo')!.status = 'PENDING'), (s: InMemoryStore) => (s.rights.get('rights_demo')!.expiresAt = '2026-12-01T00:00:00Z')]) {
      const r = rig(); mutate(r.store);
      const p = await createAndRun(r, dance());
      expect(p.state).toBe('BLOCKED_RIGHTS');
      expect(r.submits()).toBe(0);
    }
  });
  it('A08 claim PENDING / EXPIRED / other SKU → BLOCKED_CLAIM; fixing it and re-running resumes', async () => {
    for (const mutate of [(c: any) => (c.status = 'PENDING'), (c: any) => (c.expiresAt = '2026-01-01T00:00:00Z'), (c: any) => (c.variantIds = ['black_demo'])]) {
      const r = rig(); mutate(r.store.claims[0]);
      const p = await createAndRun(r, ad());
      expect(p.state).toBe('BLOCKED_CLAIM');
      expect(r.submits()).toBe(0);
    }
    const r = rig(); r.store.claims[0]!.status = 'PENDING';
    const p = await createAndRun(r, ad());
    r.store.claims[0]!.status = 'APPROVED';
    await r.studio.runProject(DEMO.operator, p.id, 'k2'); await r.studio.drain();
    expect(p.state).toBe('REVIEW_REQUIRED');
  });
  it('A14 description-URL destination and unverified destination → BLOCKED_DESTINATION; restricted category → BLOCKED_POLICY', async () => {
    let r = rig(); r.store.destinations.get('dest_demo')!.kind = 'DESCRIPTION_URL';
    expect((await createAndRun(r, ad())).state).toBe('BLOCKED_DESTINATION');
    r = rig(); r.store.destinations.get('dest_demo')!.verifiedAt = null;
    expect((await createAndRun(r, ad())).state).toBe('BLOCKED_DESTINATION');
    r = rig(); r.store.productVersions.get('pv_demo')!.category = 'COSMETIC';
    const p = await createAndRun(r, ad());
    expect([p.state, p.stateReasons, r.submits()]).toEqual(['BLOCKED_POLICY', ['RESTRICTED_CATEGORY:COSMETIC'], 0]);
  });
  it('A25 an invalid storyboard stops the run before media generation', async () => {
    const r = rig(); r.studio.engine.scriptOptionOverrides = { durationSec: 20 };
    const p = await createAndRun(r, ad());
    expect(p.state).toBe('FAILED');
    expect(r.providers['mock-local']!.submitCount('IMAGE_GENERATE')).toBe(0);
  });
});

describe('paid calls, budget and external fallback need admin authorization (ADR-0006)', () => {
  const paidRig = (paidEnabled: boolean) => { const r = rig({ paidCloud: true, paidEnabled }); disableModel(r, 'mock.cloud'); return r; };
  const cloudAd = (patch: (x: any) => void = () => {}) => ad((x) => { x.executionMode = 'CLOUD_ONLY'; patch(x); });
  const paid = (r: ReturnType<typeof rig>) => r.providers['mock-cloud-paid']!;

  it('no authorization → zero paid calls, project waits', async () => {
    const r = paidRig(true);
    const p = await createAndRun(r, cloudAd());
    expect(p.state).toBe('BLOCKED_POLICY');
    expect(p.stateReasons[0]).toBe('APPROVAL_REQUIRED:PAID_API_CALL');
    expect(paid(r).submitCount()).toBe(0);
    expect(r.store.ledger).toHaveLength(0);
  });
  it('authorization alone is not enough while the deployment switch is off', async () => {
    const r = paidRig(false);
    const p = await r.studio.createProject(DEMO.operator, cloudAd());
    await r.studio.grantAuthorization(DEMO.owner, { projectId: p.id, kind: 'PAID_API_CALL', maxAmountKrw: 15000 });
    await r.studio.runProject(DEMO.operator, p.id, 'k'); await r.studio.drain();
    expect(p.stateReasons[0]).toBe('EXTERNAL_CALL_BLOCKED:PAID_DISABLED');
    expect(paid(r).submitCount()).toBe(0);
  });
  it('owner authorization + switch on → runs, reserves, settles, stays under the cap', async () => {
    const r = paidRig(true);
    const p = await createAndRun(r, cloudAd());
    await r.studio.grantAuthorization(DEMO.owner, { projectId: p.id, kind: 'PAID_API_CALL', maxAmountKrw: 15000 });
    await r.studio.runProject(DEMO.operator, p.id, 'k2'); await r.studio.drain();
    expect(p.state).toBe('REVIEW_REQUIRED');
    const c = await r.studio.costs(DEMO.operator, p.id);
    expect(c.settledKrw).toBeGreaterThan(0);
    expect(c.committedKrw).toBe(c.settledKrw); // every reservation was released on settle
    expect(c.settledKrw).toBeLessThanOrEqual(15000);
    expect(r.store.ledger.every((e) => e.fxUsdKrw === 1450)).toBe(true);
  });
  it('authorized amount smaller than the estimate → blocked mid-run without overspending', async () => {
    const r = paidRig(true);
    const p = await r.studio.createProject(DEMO.operator, cloudAd());
    await r.studio.grantAuthorization(DEMO.owner, { projectId: p.id, kind: 'PAID_API_CALL', maxAmountKrw: 400 });
    await r.studio.runProject(DEMO.operator, p.id, 'k'); await r.studio.drain();
    expect(p.stateReasons[0]).toBe('APPROVAL_REQUIRED:PAID_API_CALL_AMOUNT');
    expect((await r.studio.costs(DEMO.operator, p.id)).committedKrw).toBeLessThanOrEqual(400);
  });
  it('project budget cap → BLOCKED_BUDGET, committed never exceeds maxCostKrw', async () => {
    const r = paidRig(true);
    const p = await r.studio.createProject(DEMO.operator, cloudAd((x) => (x.maxCostKrw = 500)));
    await r.studio.grantAuthorization(DEMO.owner, { projectId: p.id, kind: 'PAID_API_CALL', maxAmountKrw: 50000 });
    await r.studio.runProject(DEMO.operator, p.id, 'k'); await r.studio.drain();
    expect(p.state).toBe('BLOCKED_BUDGET');
    expect((await r.studio.costs(DEMO.operator, p.id)).committedKrw).toBeLessThanOrEqual(500);
  });
  it('T03 A18 concurrent reservations cannot jointly exceed the cap; replays are idempotent', async () => {
    const store = new InMemoryStore();
    const b = new Budget(store, () => NOW, 1450);
    const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => Promise.resolve().then(() => b.reserve({ workspaceId: 'w', projectId: 'p', attemptId: `a${i}`, amountKrw: 3000, maxCostKrw: 15000 }))));
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(5);
    expect(b.committedKrw('p')).toBe(15000);
    await b.settle({ workspaceId: 'w', projectId: 'p', attemptId: 'a0', reservedKrw: 3000, actualKrw: 2500, providerMicrosUsd: 1_724_138 });
    await b.settle({ workspaceId: 'w', projectId: 'p', attemptId: 'a0', reservedKrw: 3000, actualKrw: 2500, providerMicrosUsd: 1_724_138 }); // A28 replay
    expect(b.committedKrw('p')).toBe(14500);
    expect(b.settledKrw('p')).toBe(2500);
  });
  it('HYBRID: local failure does not switch to cloud unless allowed AND authorized', async () => {
    // not allowed by the project
    let r = rig(); r.providers['mock-local']!.failNext('FAILED', 'IMAGE_TO_VIDEO');
    let p = await createAndRun(r, ad());
    expect([p.state, r.providers['mock-cloud']!.submitCount()]).toEqual(['BLOCKED_UNSUPPORTED', 0]);
    // allowed by the project, but no admin authorization yet
    r = rig(); r.providers['mock-local']!.failNext('FAILED', 'IMAGE_TO_VIDEO');
    p = await createAndRun(r, ad((x) => (x.allowCloudFallback = true)));
    expect([p.state, p.stateReasons[0], r.providers['mock-cloud']!.submitCount()]).toEqual(['BLOCKED_POLICY', 'APPROVAL_REQUIRED:EXTERNAL_FALLBACK', 0]);
    // owner authorizes → only the failed job moves to cloud
    await r.studio.grantAuthorization(DEMO.owner, { projectId: p.id, kind: 'EXTERNAL_FALLBACK' });
    await r.studio.runProject(DEMO.operator, p.id, 'k2'); await r.studio.drain();
    expect(p.state).toBe('REVIEW_REQUIRED');
    expect(r.providers['mock-cloud']!.submits.map((s) => s.capability)).toEqual(['IMAGE_TO_VIDEO']);
  });
});

describe('HYBRID with no runnable local model (planned cloud use is also blocked)', () => {
  it('fallback not allowed → BLOCKED_UNSUPPORTED; allowed but unauthorized → waits; authorized → runs on cloud', async () => {
    let r = rig(); disableModel(r, 'mock.local');
    let p = await createAndRun(r, ad());
    expect([p.state, r.submits()]).toEqual(['BLOCKED_UNSUPPORTED', 0]);
    r = rig(); disableModel(r, 'mock.local');
    p = await createAndRun(r, ad((x) => (x.allowCloudFallback = true)));
    expect([p.state, p.stateReasons[0], r.submits()]).toEqual(['BLOCKED_POLICY', 'APPROVAL_REQUIRED:EXTERNAL_FALLBACK', 0]);
    await r.studio.grantAuthorization(DEMO.owner, { projectId: p.id, kind: 'EXTERNAL_FALLBACK' });
    await r.studio.runProject(DEMO.operator, p.id, 'k2'); await r.studio.drain();
    expect(p.state).toBe('REVIEW_REQUIRED');
    expect(r.providers['mock-local']!.submitCount()).toBe(0);
    expect(r.providers['mock-cloud']!.submitCount()).toBeGreaterThan(0);
  });
});

describe('idempotency, retries and unknown outcomes', () => {
  it('a queued run cannot be started a second time under a different key', async () => {
    const r = rig();
    const p = await r.studio.createProject(DEMO.operator, dance());
    await r.studio.runProject(DEMO.operator, p.id, 'k1');
    expect(await codeAsync(() => r.studio.runProject(DEMO.operator, p.id, 'k2'))).toBe('CONFLICT:');
    expect(r.store.outbox).toHaveLength(1);
  });
  it('T02 same Idempotency-Key returns the same run and causes no extra calls', async () => {
    const r = rig();
    const p = await createAndRun(r, dance(), 'same');
    const before = r.submits();
    const again = await r.studio.runProject(DEMO.operator, p.id, 'same'); await r.studio.drain();
    expect(again).toEqual({ projectId: p.id, accepted: true, duplicate: true });
    expect(r.submits()).toBe(before);
    expect(await codeAsync(() => r.studio.runProject(DEMO.operator, p.id, 'other'))).toBe('CONFLICT:');
  });
  it('transient errors are retried at most twice', async () => {
    const r = rig(); r.providers['mock-local']!.failNext('TRANSIENT', 'TTS', 2);
    const p = await createAndRun(r, ad());
    expect([p.state, r.providers['mock-local']!.submitCount('TTS')]).toEqual(['REVIEW_REQUIRED', 3]);
  });
  it('T04 A28 SUBMIT_UNKNOWN is never resubmitted automatically; operator reconciles', async () => {
    const r = rig(); const local = r.providers['mock-local']!;
    local.failNext('UNKNOWN', 'MOTION_TRANSFER');
    const p = await createAndRun(r, dance());
    expect(p.state).toBe('SUBMIT_UNKNOWN');
    expect(local.submitCount('MOTION_TRANSFER')).toBe(1);
    await r.studio.drain();
    expect(await codeAsync(() => r.studio.runProject(DEMO.operator, p.id, 'retry'))).toBe('CONFLICT:');
    expect(local.submitCount('MOTION_TRANSFER')).toBe(1);
    const attemptId = p.stateReasons[0]!.replace('attempt:', '');
    await r.studio.reconcileSubmit(DEMO.operator, p.id, { attemptId, outcome: 'NOT_ACCEPTED' }); await r.studio.drain();
    expect([p.state, local.submitCount('MOTION_TRANSFER')]).toEqual(['REVIEW_REQUIRED', 4]);
  });
  it('scene QA hard fail → one retry of that scene only; persistent failure → FAILED', async () => {
    let r = rig(); let local = r.providers['mock-local']!; let n = 0;
    local.qualityOverride = (req) => (req.options.sceneId === 'd2' && n++ === 0 ? { hardFails: ['MOTION_DISCONTINUITY', 'BACKGROUND_DISCONTINUITY'], rubric: {} } : undefined);
    let p = await createAndRun(r, dance());
    expect([p.state, local.submitCount('MOTION_TRANSFER'), p.scenes.d2!.generationNo, p.scenes.d1!.generationNo]).toEqual(['REVIEW_REQUIRED', 4, 1, 0]);
    expect(local.submits.filter((req) => req.capability === 'QUALITY_CHECK').map((req) => req.options.sceneId)).toEqual(['d1', 'd2', 'd3', 'd2']);
    expect(local.submits.filter((req) => req.capability === 'MOTION_TRANSFER').at(-1)?.prompt).toContain('Simplify to a single camera move');
    expect(local.submits.find((req) => req.capability === 'QUALITY_CHECK')?.prompt).toContain('REFLECTION_MISMATCH');
    r = rig(); local = r.providers['mock-local']!;
    local.qualityOverride = (req) => (req.options.sceneId === 'd2' ? { hardFails: ['LIMB_DISTORTION'], rubric: {} } : undefined);
    p = await createAndRun(r, dance());
    expect([p.state, local.submitCount('MOTION_TRANSFER')]).toEqual(['FAILED', 4]);
  });
  it('a missing QA score (e.g. pose detection failed) is a failure, not a pass', async () => {
    const r = rig(); r.providers['mock-local']!.qualityOverride = () => ({ hardFails: [], rubric: { character: 5 } });
    const p = await createAndRun(r, dance());
    expect(p.state).toBe('FAILED');
    expect(p.stateReasons).toContain('SCENE_QA_UNAVAILABLE:d1');
    expect(r.providers['mock-local']!.submitCount('MOTION_TRANSFER')).toBe(3);
  });
  it('retries an ad reflection defect with the same keyframe and skips passing scenes, audio and locked composites', async () => {
    const r = rig();
    const local = r.providers['mock-local']!;
    let scoredS2 = 0;
    local.qualityOverride = (req) => {
      if (req.options.sceneId === 's1') return { hardFails: ['PRODUCT_IDENTITY_CHANGED'], rubric: { hookStory: 5, mediaQuality: 5 } };
      if (req.options.sceneId === 's2' && scoredS2++ === 0) return { hardFails: ['REFLECTION_MISMATCH'], rubric: { hookStory: 5, mediaQuality: 5 } };
      return undefined;
    };
    const p = await createAndRun(r, ad());
    expect(p.state).toBe('REVIEW_REQUIRED');
    const generation = local.submits.filter((req) => req.capability === 'IMAGE_TO_VIDEO');
    expect(generation).toHaveLength(4);
    expect(generation[3]?.inputAssetIds).toEqual(generation[1]?.inputAssetIds);
    expect(generation[3]?.prompt).toContain('keep it aligned with the subject and camera motion');
    expect(local.submitCount('IMAGE_GENERATE')).toBe(3);
    expect(local.submitCount('TTS')).toBe(1);
    expect(local.submits.filter((req) => req.capability === 'QUALITY_CHECK').map((req) => req.options.sceneId)).toEqual(['s1', 's2', 's3', 's2']);
    expect(Object.values(p.scenes).filter((scene) => scene.generationNo > 0).map((scene) => scene.sceneId)).toEqual(['s2']);
    expect(p.scenes.s4?.composite?.sourceSha256).toBe(r.store.assets.get('asset_product_demo')!.sha256);
  });
  it('retries only below-threshold ad scenes when the project-wide score would fail', async () => {
    const r = rig();
    const local = r.providers['mock-local']!;
    let scoredS2 = 0;
    local.qualityOverride = (req) => req.options.sceneId === 's2' && scoredS2++ === 0
      ? { hardFails: [], rubric: { productAccuracy: 3, claimDisclosure: 3, hookStory: 3, mediaQuality: 2, cta: 3 } }
      : undefined;
    const p = await createAndRun(r, ad());
    expect(p.state).toBe('REVIEW_REQUIRED');
    expect(Object.values(p.scenes).filter((scene) => scene.generationNo > 0).map((scene) => scene.sceneId)).toEqual(['s2']);
    expect(local.submitCount('IMAGE_TO_VIDEO')).toBe(4);
    expect(r.store.renders.size).toBe(1);
  });
  it('T06 the GPU semaphore serializes concurrent local work', async () => {
    const s = new Semaphore(1);
    await Promise.all(Array.from({ length: 5 }, () => s.run(() => new Promise((res) => setTimeout(res, 2)))));
    expect(s.maxObserved).toBe(1);
  });
});

describe('ad compliance hard fails stop before review', () => {
  it('A10 fake testimonial in generated script', async () => {
    const r = rig(); r.studio.engine.scriptOptionOverrides = { injectDialogue: '제가 직접 써봤는데 인생템이에요' };
    const p = await createAndRun(r, ad());
    expect([p.state, p.stateReasons]).toEqual(['BLOCKED_POLICY', ['AD_HARD_FAIL:FAKE_ENDORSEMENT:s1']]);
  });
  it('A11 product scene regenerated under LOCKED_COMPOSITE', async () => {
    const r = rig(); r.studio.engine.scriptOptionOverrides = { generativeProductScene: true };
    const p = await createAndRun(r, ad());
    expect(p.state).toBe('BLOCKED_POLICY');
    expect(p.stateReasons).toContain('AD_HARD_FAIL:PRODUCT_REGENERATED:s4');
    expect(r.providers['mock-local']!.submitCount('IMAGE_GENERATE')).toBe(0);
  });
  it('A12 composited bytes differ from the registered original', async () => {
    const r = rig(); r.store.assets.get('asset_product_demo')!.bytes = new TextEncoder().encode('tampered');
    const p = await createAndRun(r, ad());
    expect(p.stateReasons).toEqual(['AD_HARD_FAIL:PRODUCT_HASH_MISMATCH:s4', 'AD_HARD_FAIL:PRODUCT_HASH_MISMATCH:s5']);
  });
});

describe('approval binding and publishing', () => {
  const approved = async (o: Parameters<typeof rig>[0] = {}, channels = ['ch_youtube', 'ch_instagram']) => {
    const r = rig(o);
    const p = await createAndRun(r, ad());
    await r.studio.approveRender(DEMO.owner, p.id, { reviewId: (await completeReview(r.studio, DEMO.owner, p.id)).id, renderId: p.renderId!, channelIds: channels });
    return { r, p };
  };
  it('T08 A22 regenerating one scene re-runs only that scene and voids the approval', async () => {
    const { r, p } = await approved();
    const local = r.providers['mock-local']!; const firstRender = p.renderId;
    await r.studio.regenerateScene(DEMO.operator, p.id, 's2'); await r.studio.drain();
    expect(p.state).toBe('REVIEW_REQUIRED');
    expect([local.submitCount('IMAGE_GENERATE'), local.submitCount('IMAGE_TO_VIDEO'), local.submitCount('SCRIPT'), local.submitCount('TTS')]).toEqual([4, 4, 1, 1]);
    expect(p.renderId).not.toBe(firstRender);
    expect(p.approvedRenderId).toBeUndefined();
    expect(r.store.approvals.every((a) => a.revokeReason === 'SCENE_REGENERATED')).toBe(true);
    expect(await codeAsync(() => r.studio.regenerateScene(DEMO.operator, p.id, 's4'))).toBe('CONFLICT:');
  });
  it('T10 A09 caption change after approval → back to review', async () => {
    const { r, p } = await approved();
    await r.studio.updateCaption(DEMO.operator, p.id, '새 캡션');
    expect([p.state, r.store.approvals[0]!.revokeReason]).toEqual(['REVIEW_REQUIRED', 'CAPTION_CHANGED']);
  });
  it('publishing is disabled when no publisher is configured (Phase-1 default wiring)', async () => {
    const { r, p } = await approved();
    expect(await codeAsync(() => r.studio.requestPublish(DEMO.owner, p.id))).toBe('EXTERNAL_CALL_BLOCKED:PUBLISH_DISABLED');
  });
  it('no publish without approval, and none without an OWNER PUBLIC_PUBLISH authorization', async () => {
    const r = rig({ withPublisher: true });
    const p = await createAndRun(r, ad());
    expect(await codeAsync(() => r.studio.requestPublish(DEMO.owner, p.id))).toBe('CONFLICT:');
    expect(await code(() => r.studio.grantAuthorization(DEMO.owner, { projectId: p.id, kind: 'PUBLIC_PUBLISH' }))).toBe('CONFLICT');
    await r.studio.approveRender(DEMO.owner, p.id, { reviewId: (await completeReview(r.studio, DEMO.owner, p.id)).id, renderId: p.renderId!, channelIds: ['ch_youtube'] });
    expect(await codeAsync(() => r.studio.requestPublish(DEMO.owner, p.id))).toBe('APPROVAL_REQUIRED:PUBLIC_PUBLISH');
    expect(await code(() => r.studio.grantAuthorization(DEMO.operator, { projectId: p.id, kind: 'PUBLIC_PUBLISH' }))).toBe('FORBIDDEN');
    expect(r.publisher.calls).toHaveLength(0);
    expect(p.state).toBe('APPROVED');
  });
  it('A09 A15 bound data changed after approval (CTA destination, rights) → publish refused, approval void', async () => {
    for (const mutate of [(s: InMemoryStore) => (s.destinations.get('dest_demo')!.ref = 'changed-link'), (s: InMemoryStore) => (s.rights.get('rights_demo')!.status = 'EXPIRED'), (s: InMemoryStore) => (s.claims[0]!.status = 'REJECTED')]) {
      const { r, p } = await approved({ withPublisher: true });
      await r.studio.grantAuthorization(DEMO.owner, { projectId: p.id, kind: 'PUBLIC_PUBLISH' });
      mutate(r.store);
      expect(await codeAsync(() => r.studio.requestPublish(DEMO.owner, p.id))).toBe('CONFLICT:BOUND_DATA_CHANGED');
      expect([p.state, r.publisher.calls.length, p.approvedRenderId]).toEqual(['REVIEW_REQUIRED', 0, undefined]);
      // the old authorization died with the approval
      expect(r.store.authorizations.every((a) => a.revokedAt)).toBe(true);
    }
  });
  it('approved + authorized → mock publish; A27 partial failure retries only the failed platform', async () => {
    const { r, p } = await approved({ withPublisher: true });
    await r.studio.grantAuthorization(DEMO.owner, { projectId: p.id, kind: 'PUBLIC_PUBLISH' });
    r.publisher.failChannels.add('ch_instagram');
    expect((await r.studio.requestPublish(DEMO.owner, p.id)).state).toBe('PARTIALLY_PUBLISHED');
    r.publisher.failChannels.clear();
    expect((await r.studio.requestPublish(DEMO.owner, p.id)).state).toBe('PUBLISHED');
    expect(r.publisher.calls.map((c) => c.channelId)).toEqual(['ch_youtube', 'ch_instagram', 'ch_instagram']);
    expect(await codeAsync(() => r.studio.requestPublish(DEMO.owner, p.id))).toBe('CONFLICT:');
  });
});

describe('idempotency key scope', () => {
  it('the same key on two different projects starts both (found by live API smoke test)', async () => {
    const r = rig();
    const a = await createAndRun(r, dance(), 'shared');
    const b = await createAndRun(r, ad(), 'shared');
    expect([a.state, b.state]).toEqual(['REVIEW_REQUIRED', 'REVIEW_REQUIRED']);
  });
});
