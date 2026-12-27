import { sha256Hex } from '@acs/contracts';
import { MockProvider, LOCAL_WORKER_PROVIDER_KEY } from '@acs/providers';
import { describe, expect, it } from 'vitest';
import { completeReview, DEMO, createAndRun, example, nodeStatus, rig } from './helpers';
import { AD_MOOD_SHOTS } from '@acs/orchestrator';

/** Contract v2.1: licensed soundtrack, STATIC_MOTION product ads, 5–60 second pieces. */
describe('v2.1 dance with a licensed soundtrack', () => {
  it('soundtrack is rights-checked, laid into the edit spec and bound to the approval', async () => {
    const r = rig();
    const p = await createAndRun(r, example('entertainment_dance_audio'));
    expect(p.state).toBe('REVIEW_REQUIRED');
    expect(p.storyboard!.scenes.every((s) => s.audioStrategy === 'LICENSED_AUDIO')).toBe(true);
    const audio = r.store.assets.get('audio_demo')!;
    expect(r.store.renders.get(p.renderId!)!.editSpec.soundtrack).toEqual({ assetId: 'audio_demo', sha256: audio.sha256 });
    // the reference video's own sound is still dropped
    expect(r.providers['mock-local']!.submits.filter((s) => s.capability === 'MOTION_TRANSFER').every((s) => s.options.keepOriginalSound === false)).toBe(true);

    // Swapping the audio file after approval voids the approval at publish time.
    const r2 = rig({ withPublisher: true });
    const q = await createAndRun(r2, example('entertainment_dance_audio'));
    await r2.studio.approveRender(DEMO.owner, q.id, { reviewId: (await completeReview(r2.studio, DEMO.owner, q.id)).id, renderId: q.renderId!, channelIds: ['ch_youtube'] });
    await r2.studio.grantAuthorization(DEMO.owner, { projectId: q.id, kind: 'PUBLIC_PUBLISH' });
    r2.store.assets.get('audio_demo')!.sha256 = 'different-file';
    await expect(r2.studio.requestPublish(DEMO.owner, q.id)).rejects.toMatchObject({ reason: 'BOUND_DATA_CHANGED' });
    expect(r2.publisher.calls).toHaveLength(0);
  });
  it('soundtrack rights pending / expired / wrong asset kind → BLOCKED_RIGHTS before any call', async () => {
    for (const mutate of [(r: ReturnType<typeof rig>) => (r.store.rights.get('rights_audio_demo')!.status = 'PENDING'), (r: ReturnType<typeof rig>) => (r.store.rights.get('rights_audio_demo')!.expiresAt = '2026-01-01T00:00:00Z'), (r: ReturnType<typeof rig>) => (r.store.assets.get('audio_demo')!.kind = 'MOTION_VIDEO')]) {
      const r = rig(); mutate(r);
      const p = await createAndRun(r, example('entertainment_dance_audio'));
      expect([p.state, r.submits()]).toEqual(['BLOCKED_RIGHTS', 0]);
    }
  });
  it('another workspace\'s audio asset is a 404 at creation; no soundtrack still runs silent', async () => {
    const r = rig();
    await expect((async () => r.studio.createProject(DEMO.operator, example('entertainment_dance_audio', (x) => (x.input.audioAssetId = 'char_other'))))()).rejects.toThrow(/not found/i);
    const p = await createAndRun(r, example('entertainment_dance'));
    expect(p.storyboard!.scenes.every((s) => s.audioStrategy === 'SILENT')).toBe(true);
    expect(r.store.renders.get(p.renderId!)!.editSpec.soundtrack).toBeNull();
  });
});

describe('v2.1 STATIC_MOTION product ad (real photo, pan/zoom only)', () => {
  it('generates no picture at all: only script and narration calls, every scene from the registered original', async () => {
    const r = rig();
    const p = await createAndRun(r, example('own_product_static'));
    expect(p.state).toBe('REVIEW_REQUIRED');
    expect(nodeStatus(p)).toMatchObject({ generate: 'SKIPPED', motion: 'SKIPPED', composite: 'DONE', ad_qa: 'DONE', audio: 'DONE' });
    const local = r.providers['mock-local']!;
    expect([local.submitCount('IMAGE_GENERATE'), local.submitCount('IMAGE_TO_VIDEO'), local.submitCount('QUALITY_CHECK'), local.submitCount('SCRIPT'), local.submitCount('TTS')]).toEqual([0, 0, 0, 1, 1]);
    const original = r.store.assets.get('asset_product_demo')!.sha256;
    expect(Object.values(p.scenes).map((s) => [s.composite?.strategy, s.composite?.sourceSha256 === original])).toEqual(Array(5).fill(['STATIC_MOTION', true]));
    expect(r.store.renders.get(p.renderId!)!.output.probe.durationMs).toBe(20000);
    // Real photos only, but the narration voice is synthetic → still disclosed.
    expect(p.disclosures.map((d) => d.code)).toEqual(['AI_GENERATED']);
    expect(p.compliance).toMatchObject({ passed: true });
    expect(p.finalQa).toMatchObject({ technical: [], score: null, passed: true });
  });
  it('a generated scene inside a STATIC_MOTION project is a hard fail', async () => {
    const r = rig(); r.studio.engine.scriptOptionOverrides = { staticOnly: false };
    const p = await createAndRun(r, example('own_product_static'));
    expect(p.state).toBe('BLOCKED_POLICY');
    expect(p.stateReasons).toContain('AD_HARD_FAIL:GENERATED_SCENE_IN_STATIC_PROJECT:s1');
  });
});

describe('v2.1 duration range 5–60s', () => {
  it.each([5, 12, 60])('ad and dance run end-to-end at %ds', async (durationSec) => {
    for (const name of ['own_product', 'entertainment_dance']) {
      const r = rig();
      const p = await createAndRun(r, example(name, (x) => (x.durationSec = durationSec)));
      expect(p.state, `${name} ${durationSec}s`).toBe('REVIEW_REQUIRED');
      expect(r.store.renders.get(p.renderId!)!.output.probe.durationMs).toBe(durationSec * 1000);
      expect(p.storyboard!.scenes.every((s) => s.durationMs >= 1000 && s.durationMs <= 10000)).toBe(true);
    }
  });
  it('4s and 61s are rejected at creation', async () => {
    const r = rig();
    for (const d of [4, 61]) await expect((async () => r.studio.createProject(DEMO.operator, example('entertainment_dance', (x) => (x.durationSec = d))))()).rejects.toThrow(/Invalid project request/);
  });
});

it('a fill-only ad draft drops a failing mood line, keeps claim lines verbatim and takes generated picture prompts from the mood library', async () => {
  const setup = async (moodLine: string, imagePrompt = 'open sky over a calm horizon') => {
    const r = rig();
    const original = r.providers['mock-local']!;
    const local = new MockProvider({ key: LOCAL_WORKER_PROVIDER_KEY, location: 'LOCAL', billing: 'FREE', capabilities: await original.capabilities() });
    r.providers[LOCAL_WORKER_PROVIDER_KEY] = local;
    for (const model of r.registry.models) if (model.provider === original.key) model.provider = LOCAL_WORKER_PROVIDER_KEY;
    local.scriptOverride = (req) => {
      const n = Number(/Return exactly (\d+) scenes/.exec(req.prompt ?? '')?.[1]);
      return { title: 'T', scenes: Array.from({ length: n }, (_, i) => ({
        sceneId: `s${i + 1}`, visualDescription: 'v', dialogue: i === 0 ? moodLine : i === n - 1 ? '자세한 정보는 프로필에서' : i === n - 2 ? '흔들림 없이 선명해요' : '바람이 좋네요', imagePrompt: i === 0 ? imagePrompt : 'open sky', videoPrompt: 'slow push-in',
      })) };
    };
    return { r, p: await createAndRun(r, example('own_product')) };
  };
  const { r, p } = await setup('새벽 안개가 호수 위로緩緩히 퍼지네요');
  expect(p.state).toBe('REVIEW_REQUIRED');
  expect(p.storyboard!.scenes[0]).toMatchObject({ dialogue: '', onScreenText: '', audioStrategy: 'SILENT' });
  // The CTA line is spoken and shown (as the CTA button).
  expect(p.storyboard!.scenes.at(-1)).toMatchObject({ purpose: 'CTA', dialogue: '자세한 정보는 프로필에서', onScreenText: '자세한 정보는 프로필에서' });
  // Claim scenes speak the approved text, never the model's "흔들림 없이 선명해요".
  expect(p.storyboard!.scenes.filter((x) => x.claimIds.length).map((x) => x.dialogue)).toEqual(['가죽 케이스']);
  expect(r.store.audit.filter((a) => a.action === 'storyboard.mood_line_dropped').map((a) => a.data)).toEqual([{ sceneId: 's1', codes: ['SCRIPT_LANGUAGE_MIXED:s1'] }]);
  // The model's picture prompt for a generated scene is never used: the engine takes the fixed mood shot instead.
  const replaced = await setup('바람이 좋네요', 'a hand holding a small camera');
  expect(replaced.p.state).toBe('REVIEW_REQUIRED');
  expect(replaced.p.storyboard!.scenes[0]).toMatchObject({ dialogue: '바람이 좋네요', onScreenText: '바람이 좋네요' });
  const generated = replaced.p.storyboard!.scenes.filter((x) => x.renderStrategy === 'GENERATIVE');
  expect(generated.length).toBeGreaterThan(0);
  generated.forEach((x, i) => expect({ imagePrompt: x.imagePrompt, videoPrompt: x.videoPrompt }).toEqual(AD_MOOD_SHOTS[i % AD_MOOD_SHOTS.length]));
  expect(generated.some((x) => /camera|hand/.test(x.imagePrompt))).toBe(false);
});

it('passes explicit motion roles and structured script and QA prompts to the local worker provider', async () => {
  const r = rig();
  const original = r.providers['mock-local']!;
  const local = new MockProvider({ key: LOCAL_WORKER_PROVIDER_KEY, location: 'LOCAL', billing: 'FREE', capabilities: await original.capabilities() });
  r.providers[LOCAL_WORKER_PROVIDER_KEY] = local;
  for (const model of r.registry.models) {
    if (model.provider === original.key) model.provider = LOCAL_WORKER_PROVIDER_KEY;
  }
  const dance = example('entertainment_dance');
  const result = await createAndRun(r, dance);
  expect(result.state).toBe('REVIEW_REQUIRED');
  expect(local.submits.find((req) => req.capability === 'MOTION_TRANSFER')?.options).toMatchObject({
    inputRoles: { [dance.input.characterAssetId]: 'character_image', [dance.input.motionAssetId]: 'driving_video' },
    executionMode: dance.executionMode,
  });
  expect(local.submits.find((req) => req.capability === 'SCRIPT')?.prompt).toContain(`"format":"${dance.format}"`);
  const quality = local.submits.find((req) => req.capability === 'QUALITY_CHECK')!;
  expect(quality.prompt).toContain('motionSimilarity');
  expect(quality.prompt).toContain('A held pose or pause is valid');
  expect(quality.options.inputRoles).toEqual({
    [quality.inputAssetIds[0]!]: 'video', [dance.input.motionAssetId]: 'reference_video',
  });
  const ad = example('own_product');
  await createAndRun(r, ad);
  const adScript = local.submits.filter((req) => req.capability === 'SCRIPT').at(-1)?.prompt;
  // Ads are fill-only: the engine fixes timing, strategy and product/claim bindings; the model sees the approved text, not IDs.
  expect(adScript).toContain('Return exactly 8 scenes');
  expect(adScript).toContain('"onScreenText":"가죽 케이스"');
  expect(adScript).not.toContain(ad.input.claimIds[0]);
  expect(adScript).not.toContain('productAssetIds');
  const adQuality = local.submits.filter((req) => req.capability === 'QUALITY_CHECK').at(-1)?.prompt;
  expect(adQuality).toContain('mediaQuality');
  expect(adQuality).not.toContain('productAccuracy');
});

it('binds the background and occlusion mask to the scoped asset rights and composite hashes', async () => {
  const r = rig();
  for (const id of ['backdrop', 'mask']) {
    const bytes = new TextEncoder().encode(id);
    r.store.assets.set(id, {
      id, workspaceId: DEMO.operator.workspaceId, kind: 'PRODUCT_IMAGE', bytes, mime: 'image/png',
      sha256: sha256Hex(bytes), rightsId: 'rights_demo',
    });
  }
  const p = await createAndRun(r, example('own_product', (req) => {
    req.input.compositeBackgroundAssetId = 'backdrop';
    req.input.compositeOcclusionAssetId = 'mask';
  }));
  expect(p.state).toBe('REVIEW_REQUIRED');
  expect(p.scenes.s4?.composite).toMatchObject({
    backgroundSha256: r.store.assets.get('backdrop')!.sha256, occlusionSha256: r.store.assets.get('mask')!.sha256,
  });
  const missing = await createAndRun(r, example('own_product', (req) => {
    req.input.compositeBackgroundAssetId = 'missing';
  }));
  expect(missing.state).toBe('BLOCKED_RIGHTS');
  expect(missing.stateReasons).toContain('ASSET_MISSING:missing');
});
