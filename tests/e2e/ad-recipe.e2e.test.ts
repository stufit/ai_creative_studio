import { describe, expect, it } from 'vitest';
import { sha256Hex } from '@acs/contracts';
import { OSMO_POCKET4_CONCEPT1, PRODUCT_VIEWS, VIEW_ANGLES, characterErrorRate, recipeViewAssets, sttNormalise } from '@acs/orchestrator';
import type { ModelEntry } from '@acs/providers';
import { DEMO, type Rig, createAndRun, example, nodeStatus, rig } from './helpers';

/**
 * APPROVED_GENERATIVE recipe ads (project.input.adRecipeId): the recipe is the plan, every keyframe / clip / line runs on
 * its pinned model, keyframes are checked against the registered photo, and the scene-QA retry regenerates failed shots only.
 */
const R = OSMO_POCKET4_CONCEPT1;
const VIEWS = PRODUCT_VIEWS.map((v) => `osmo_${v.toLowerCase()}`);
// Registered originals with their catalog angle (SIDE is a LEFT photo); the composite list stays a cutout only.
const REFS = PRODUCT_VIEWS.map((v, i) => ({ assetId: VIEWS[i]!, angle: VIEW_ANGLES[v][0]! }));

function recipeRig(o: { quality?: (req: any) => Record<string, unknown> | undefined } = {}): Rig {
  const r = rig();
  const w = DEMO.workspaceId;
  for (const id of VIEWS) {
    const bytes = new TextEncoder().encode(`PHOTO-${id}`);
    r.store.assets.set(id, { id, workspaceId: w, kind: 'PRODUCT_IMAGE', mime: 'image/png', bytes, sha256: sha256Hex(bytes), rightsId: 'rights_demo' });
  }
  const pv = r.store.productVersions.get('pv_demo')!;
  pv.variants[0]!.referenceImages = [...REFS];
  for (const [claimId, approvedText] of [['claim_front_screen', '본체 앞면의 화면'], ['claim_gimbal', '짐벌에 달린 카메라']] as const) {
    r.store.claims.push({ workspaceId: w, claimId, approvedText, status: 'APPROVED', expiresAt: null, variantIds: ['brown_demo'], productVersionId: 'pv_demo' });
  }
  // The recipe's pinned profiles, served by the local mock provider.
  const base = r.registry.models.find((m) => m.key === 'mock.local')!;
  for (const key of Object.values(R.profiles)) r.registry.models.push({ ...base, key } as ModelEntry);
  const local = r.providers['mock-local']!;
  // STT hears exactly the line that was synthesized (the TTS request prompt is the recipe's tts text).
  const lineByTts = new Map(R.scenes.map((s) => [s.line.tts, s.line.expected]));
  const ttsByAudio = new Map<string, string>();
  local.sttOverride = (req) => ({ text: ttsByAudio.get(req.inputAssetIds[0]!) ?? '' });
  const result = local.result.bind(local);
  local.result = async (task) => {
    const out = await result(task);
    const req = local.submits[Number(task.externalId.split('-').pop()) - 1]; // mock task IDs count submits
    if (req?.capability === 'TTS') ttsByAudio.set(out.artifacts[0]!.sha256!, lineByTts.get(req.prompt!) ?? '');
    return out;
  };
  if (o.quality) local.qualityOverride = o.quality;
  return r;
}

const recipeAd = () => example('own_product', (x) => {
  x.schemaVersion = '2.1';
  x.format = 'PRODUCT_SHOWCASE';
  x.executionMode = 'LOCAL_ONLY';
  x.input.productRenderMode = 'APPROVED_GENERATIVE';
  x.input.adRecipeId = R.id;
  x.input.presenterType = 'FICTIONAL_AI';
  x.input.claimIds = ['claim_front_screen', 'claim_gimbal'];
});

const calls = (r: Rig, capability: string) => r.providers['mock-local']!.submits.filter((s) => s.capability === capability);

describe('ad recipe (APPROVED_GENERATIVE)', () => {
  it('runs the recipe to REVIEW_REQUIRED on the pinned models, without a script model', async () => {
    const r = recipeRig();
    const p = await createAndRun(r, recipeAd());
    const live = await r.studio.getProject(DEMO.operator, p.id) as any;
    expect(live.state, JSON.stringify(live.stateReasons)).toBe('REVIEW_REQUIRED');
    expect(calls(r, 'SCRIPT')).toHaveLength(0);
    const stills = R.shots.filter((s) => s.kind !== 'frame').length, clips = R.shots.filter((s) => s.kind === 'clip').length;
    expect(calls(r, 'IMAGE_EDIT').map((c) => c.modelKey)).toEqual(Array(stills).fill(R.profiles.keyframe));
    expect(calls(r, 'IMAGE_TO_VIDEO').map((c) => c.modelKey)).toEqual(Array(clips).fill(R.profiles.video));
    expect(calls(r, 'TTS').every((c) => c.modelKey === R.profiles.tts && c.options.voiceProfileId === R.voice.voiceProfileId)).toBe(true);
    expect(calls(r, 'STT')).toHaveLength(R.scenes.length);
    // Keyframes edit the registered photo of their view at the recipe size and seed.
    const first = calls(r, 'IMAGE_EDIT')[0]!;
    expect(first.inputAssetIds).toEqual([VIEWS[PRODUCT_VIEWS.indexOf(R.shots[0]!.view!)]]);
    expect([first.width, first.height, first.options.seed]).toEqual([704, 1280, R.shots[0]!.keyframe!.seeds[0]]);
    expect(nodeStatus(live).composite).toBe('SKIPPED');
    expect(live.disclosures.map((d: any) => d.code).sort()).toEqual(['AI_GENERATED', 'VIRTUAL_PRESENTER']);
    expect(live.compliance.passed).toBe(true);
    const render = [...r.store.renders.values()].find((x) => x.projectId === p.id)!;
    expect(render.editSpec.beat?.shots).toHaveLength(R.shots.length);
    expect(render.editSpec.beat?.lines.map((l) => l.sceneId)).toEqual(R.scenes.map((s) => s.sceneId));
  });

  it('uses the selected Supertonic speaker for every ad line and keeps the round trip', async () => {
    const r = recipeRig();
    const request = recipeAd();
    request.input.voiceProfileId = 'M1';
    const p = await createAndRun(r, request);
    expect(p.state).toBe('REVIEW_REQUIRED');
    expect(calls(r, 'TTS').map((c) => [c.modelKey, c.options.voiceProfileId, c.prompt])).toEqual(
      R.scenes.map((scene) => [R.profiles.tts, 'M1', scene.line.tts]),
    );
    expect(calls(r, 'STT')).toHaveLength(R.scenes.length);
  });

  it('a failed keyframe product check tries the next recipe seed; other shots are not called again', async () => {
    const target = R.shots[2]!;
    let failed = 0;
    const r = recipeRig({
      quality: (req) => req.options.rubric === 'KEYFRAME_PRODUCT' && req.options.shotId === target.shotId && failed++ === 0
        ? { hardFails: ['PRODUCT_LOGO_CHANGED', 'some free text the engine must ignore'], rubric: {} } : undefined,
    });
    const p = await createAndRun(r, recipeAd());
    expect(((await r.studio.getProject(DEMO.operator, p.id)) as any).state).toBe('REVIEW_REQUIRED');
    const edits = calls(r, 'IMAGE_EDIT');
    expect(edits.filter((c) => c.options.shotId === target.shotId).map((c) => c.options.seed)).toEqual(target.keyframe!.seeds.slice(0, 2));
    expect(edits.filter((c) => c.options.shotId !== target.shotId)).toHaveLength(R.shots.filter((s) => s.kind !== 'frame').length - 1);
    // The QA text never reaches a generation prompt.
    expect(r.providers['mock-local']!.submits.some((s) => String(s.prompt).includes('free text'))).toBe(false);
  });

  it('an unreadable keyframe check stops the project instead of regenerating', async () => {
    const r = recipeRig({ quality: (req) => (req.options.rubric === 'KEYFRAME_PRODUCT' ? { verdict: 'looks fine' } : undefined) });
    const p = await createAndRun(r, recipeAd());
    const live = await r.studio.getProject(DEMO.operator, p.id) as any;
    expect(live.state).toBe('FAILED');
    expect(live.stateReasons[0]).toMatch(/^KEYFRAME_CHECK_UNAVAILABLE:/);
    expect(calls(r, 'IMAGE_EDIT')).toHaveLength(1);
  });

  it('a failed keyframe check job ends FAILED KEYFRAME_CHECK_UNAVAILABLE, not a blocked capability, and calls nothing else', async () => {
    const r = recipeRig();
    r.providers['mock-local']!.failNext('FAILED', 'QUALITY_CHECK');
    const p = await createAndRun(r, recipeAd());
    const live = await r.studio.getProject(DEMO.operator, p.id) as any;
    expect(live.state).toBe('FAILED');
    expect(live.stateReasons[0]).toBe(`KEYFRAME_CHECK_UNAVAILABLE:${R.shots[0]!.shotId}`);
    expect(calls(r, 'IMAGE_EDIT')).toHaveLength(1);
    expect(calls(r, 'QUALITY_CHECK')).toHaveLength(1);
    expect(calls(r, 'IMAGE_TO_VIDEO')).toHaveLength(0);
  });

  it('the keyframe check runs on the deterministic profile with the shot marks and no prompt', async () => {
    const r = recipeRig();
    await createAndRun(r, recipeAd());
    const checks = calls(r, 'QUALITY_CHECK').filter((c) => c.options.rubric === 'KEYFRAME_PRODUCT');
    expect(checks).toHaveLength(R.shots.filter((s) => s.kind !== 'frame').length);
    expect(checks.every((c) => c.modelKey === R.profiles.productCheck && c.prompt === undefined)).toBe(true);
    const marked = R.shots.filter((s) => s.keyframe?.marks?.length).map((s) => s.shotId);
    expect(marked).toEqual(R.shots.filter((s) => s.view === 'SIDE').map((s) => s.shotId));
    for (const c of checks) expect(c.options.requiredMarks).toEqual(marked.includes(String(c.options.shotId)) ? ['POCKET 4'] : []);
    // Scene QA of the clips stays on the VLM profile.
    expect(calls(r, 'QUALITY_CHECK').filter((c) => c.options.rubric === 'AD').every((c) => c.modelKey === R.profiles.quality)).toBe(true);
  });

  it('scene QA retry regenerates only the failed clip with the next seed; keyframes, other clips and lines are kept', async () => {
    const target = R.shots.find((s) => s.shotId === 's05')!;
    let fail = true;
    const r = recipeRig({
      quality: (req) => {
        if (req.options.rubric !== 'AD_CLIP' || req.options.shotId !== target.shotId || !fail) return undefined;
        fail = false;
        return { hardFails: ['MOTION_DISCONTINUITY'], rubric: { productAccuracy: 5, motionContinuity: 0 } };
      },
    });
    const p = await createAndRun(r, recipeAd());
    const live = await r.studio.getProject(DEMO.operator, p.id) as any;
    expect(live.state, JSON.stringify(live.stateReasons)).toBe('REVIEW_REQUIRED');
    expect(live.qaRetries).toBe(1);
    const videos = calls(r, 'IMAGE_TO_VIDEO');
    const clips = R.shots.filter((s) => s.kind === 'clip').length;
    expect(videos).toHaveLength(clips + 1);
    expect(videos.filter((c) => c.options.shotId === target.shotId).map((c) => c.options.seed)).toEqual(target.video!.seeds.slice(0, 2));
    expect(calls(r, 'IMAGE_EDIT')).toHaveLength(R.shots.filter((s) => s.kind !== 'frame').length);
    expect(calls(r, 'TTS')).toHaveLength(R.scenes.length);
    // The retry prompt carries only the fixed repair line of the allowed code.
    const retry = videos.filter((c) => c.options.shotId === target.shotId)[1]!;
    expect(retry.prompt).toContain(target.video!.prompt);
    expect(retry.prompt).toContain('Regenerate only this shot');
  });

  it('scene QA gates on the deterministic clip check; the Qwen answer is only a hookStory note', async () => {
    const r = recipeRig({
      quality: (req) => req.options.rubric === 'AD'
        ? { hardFails: ['PRODUCT_IDENTITY_CHANGED', 'free text from the VLM'], rubric: { productAccuracy: 0, hookStory: 3, mediaQuality: 0, claimDisclosure: 0, cta: 0 } }
        : undefined,
    });
    const p = await createAndRun(r, recipeAd());
    const live = await r.studio.getProject(DEMO.operator, p.id) as any;
    expect(live.state, JSON.stringify(live.stateReasons)).toBe('REVIEW_REQUIRED');
    expect(live.qaRetries).toBe(0);
    const clipChecks = calls(r, 'QUALITY_CHECK').filter((c) => c.options.rubric === 'AD_CLIP');
    const clips = R.shots.filter((s) => s.kind === 'clip');
    expect(clipChecks.map((c) => c.options.shotId)).toEqual(clips.map((s) => s.shotId));
    expect(clipChecks.every((c) => c.modelKey === R.profiles.productCheck && c.prompt === undefined && typeof c.options.sampleEndMs === 'number')).toBe(true);
    for (const c of clipChecks) expect(c.options.requiredMarks).toEqual(clips.find((s) => s.shotId === c.options.shotId)!.keyframe!.marks ?? []);
    const shotQa = clips.map((s) => live.scenes[s.sceneId].shots[s.shotId].qa);
    expect(shotQa.every((q: any) => q.passed && q.hookStory === 3 && q.modelKey === R.profiles.productCheck)).toBe(true);
    expect(calls(r, 'IMAGE_TO_VIDEO')).toHaveLength(clips.length);
    expect(r.providers['mock-local']!.submits.some((s) => String(s.prompt).includes('free text'))).toBe(false);
  });

  it('an unavailable clip check ends FAILED SCENE_QA_UNAVAILABLE without regenerating anything', async () => {
    const r = recipeRig({ quality: (req) => (req.options.rubric === 'AD_CLIP' ? { verdict: 'fine' } : undefined) });
    const p = await createAndRun(r, recipeAd());
    const live = await r.studio.getProject(DEMO.operator, p.id) as any;
    expect(live.state).toBe('FAILED');
    expect(live.stateReasons[0]).toMatch(/^SCENE_QA_UNAVAILABLE:/);
    expect(calls(r, 'IMAGE_TO_VIDEO')).toHaveLength(R.shots.filter((s) => s.kind === 'clip').length);
  });

  it('an unreadable Qwen note is logged as null and does not stop the project', async () => {
    const r = recipeRig({ quality: (req) => (req.options.rubric === 'AD' ? { verdict: 'fine' } : undefined) });
    const p = await createAndRun(r, recipeAd());
    const live = await r.studio.getProject(DEMO.operator, p.id) as any;
    expect(live.state, JSON.stringify(live.stateReasons)).toBe('REVIEW_REQUIRED');
    const first = R.shots.find((s) => s.kind === 'clip')!;
    expect(live.scenes[first.sceneId].shots[first.shotId].qa.hookStory).toBeNull();
  });

  it('a line whose STT round trip differs is replaced by the next seed', async () => {
    const r = recipeRig();
    const local = r.providers['mock-local']!;
    const original = local.sttOverride!;
    let first = true;
    local.sttOverride = (req) => (first ? ((first = false), { text: '잠깐 얘 방금 쳐다봤어' }) : original(req));
    const p = await createAndRun(r, recipeAd());
    const live = await r.studio.getProject(DEMO.operator, p.id) as any;
    expect(live.state, JSON.stringify(live.stateReasons)).toBe('REVIEW_REQUIRED');
    const s01 = calls(r, 'TTS').filter((c) => c.prompt === R.scenes[0]!.line.tts);
    expect(s01.map((c) => c.options.seed)).toEqual(R.scenes[0]!.line.seeds.slice(0, 2));
    expect(live.scenes.s01.lineCheck).toEqual({ seed: R.scenes[0]!.line.seeds[1], cer: 0, passed: true });
  });

  it('blocks a recipe without the approved claim texts or the four product views before any model call', async () => {
    const r = recipeRig();
    r.store.productVersions.get('pv_demo')!.variants[0]!.referenceImages = REFS.slice(0, 3);
    const p = await createAndRun(r, recipeAd());
    const live = await r.studio.getProject(DEMO.operator, p.id) as any;
    expect(live.state).toBe('BLOCKED_UNSUPPORTED');
    expect(live.stateReasons).toContain('AD_RECIPE_PRODUCT_VIEW_MISSING:FRONT');
    expect(r.submits()).toBe(0);
    const r2 = recipeRig();
    const oneClaim = recipeAd();
    oneClaim.input.claimIds = ['claim_front_screen'];
    const p2 = await createAndRun(r2, oneClaim);
    const live2 = await r2.studio.getProject(DEMO.operator, p2.id) as any;
    expect(live2.state).toBe('BLOCKED_UNSUPPORTED');
    expect(live2.stateReasons.some((x: string) => x.startsWith('AD_RECIPE_CLAIM_NOT_APPROVED:s13'))).toBe(true);
    expect(r2.submits()).toBe(0);
  });

  it('normalises STT text with the recipe equivalents', () => {
    const n = (t: string) => sttNormalise(t, R.sttEquivalents);
    expect(characterErrorRate(n('토요일 두 시, 난 누워 있고'), n('토요일 2시 난 누워있고.'))).toBe(0);
    expect(characterErrorRate(n('짐벌 카메라, 오즈모 포켓4'), n('짐벌 카메라. 오즈모 포켓포!'))).toBe(0);
    expect(characterErrorRate(n('잠깐, 얘 방금 나 쳐다봤어?'), n('잠깐 얘 방금 쳐다봤어'))).toBeGreaterThan(0);
  });

  it('maps recipe views to registered photo angles and refuses two photos for one view', () => {
    expect(recipeViewAssets(REFS).views).toEqual(Object.fromEntries(PRODUCT_VIEWS.map((v, i) => [v, VIEWS[i]])));
    const twoSides = [...REFS, { assetId: 'osmo_right', angle: 'RIGHT' }];
    const m = recipeViewAssets(twoSides);
    expect(m.views.SIDE).toBeUndefined();
    expect(m.ambiguous).toEqual(['SIDE']);
  });
});
