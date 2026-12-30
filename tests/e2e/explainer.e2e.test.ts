import { describe, expect, it } from 'vitest';
import { EXPLAINER, beatIssues, isSoftCode, spokenCounts, briefIssues, explainerSkeleton, forbiddenTermHits, readFill, retime } from '@acs/orchestrator';
import type { ModelEntry } from '@acs/providers';
import { DEMO, type Rig, createAndRun, example, nodeStatus, rig } from './helpers';

/**
 * ENTERTAINMENT × WHAT_IF narrated explainer (project.input.topicBrief): the brief fixes the beats, the script model
 * fills narration + picture description per beat, pictures are FLUX keyframes + LTX clips on pinned profiles, checked
 * by the deterministic scene check; a clip that still fails after the one retry batch falls back to Ken Burns.
 */
const explainer = (patch: (x: any) => void = () => {}) => example('entertainment_explainer', patch);
const BRIEF = explainer().input.topicBrief;
const BEATS = BRIEF.beats.length;

function explainerRig(o: { quality?: (req: any) => Record<string, unknown> | undefined; takeSec?: (text: string) => number } = {}): Rig {
  const r = rig();
  const base = r.registry.models.find((m) => m.key === 'mock.local')!;
  for (const key of Object.values(EXPLAINER.profiles)) r.registry.models.push({ ...base, key } as ModelEntry);
  const local = r.providers['mock-local']!;
  // STT hears exactly the synthesized text; the take length is reported like whisper.local's durationSec when asked.
  const textByAudio = new Map<string, string>();
  local.sttOverride = (req) => {
    const text = textByAudio.get(req.inputAssetIds[0]!) ?? '';
    return o.takeSec ? { text, durationSec: o.takeSec(text) } : { text };
  };
  const result = local.result.bind(local);
  local.result = async (task) => {
    const out = await result(task);
    const req = local.submits[Number(task.externalId.split('-').pop()) - 1];
    if (req?.capability === 'TTS') textByAudio.set(out.artifacts[0]!.sha256!, req.prompt!);
    return out;
  };
  if (o.quality) local.qualityOverride = o.quality;
  return r;
}
const calls = (r: Rig, capability: string) => r.providers['mock-local']!.submits.filter((s) => s.capability === capability);
/** Script fills only (the claim / line judges are SCRIPT calls too). */
const fills = (r: Rig) => calls(r, 'SCRIPT').filter((s) => Array.isArray(s.options.explainerBeats));
const live = async (r: Rig, id: string) => (await r.studio.getProject(DEMO.operator, id)) as any;

describe('narrated explainer (ENTERTAINMENT × WHAT_IF)', () => {
  it('runs the brief to REVIEW_REQUIRED on the pinned local profiles', async () => {
    const r = explainerRig();
    const p = await createAndRun(r, explainer());
    const l = await live(r, p.id);
    expect(l.state, JSON.stringify(l.stateReasons)).toBe('REVIEW_REQUIRED');
    // One fill-only script call on the pinned model; the brief's sources never reach a prompt.
    const script = fills(r);
    expect(script).toHaveLength(1);
    expect(script[0]!.modelKey).toBe(EXPLAINER.profiles.script);
    for (const src of BRIEF.factCheckSources) expect(r.providers['mock-local']!.submits.some((s) => String(s.prompt).includes(src.url))).toBe(false);
    expect(String(script[0]!.prompt)).toContain(BRIEF.beats[1].hint);
    // One keyframe + one clip per beat (the CTA reuses the payoff picture), each keyframe and clip checked without a prompt.
    expect(calls(r, 'IMAGE_GENERATE').map((c) => [c.modelKey, c.width, c.height])).toEqual(Array(BEATS).fill([EXPLAINER.profiles.keyframe, 704, 1280]));
    expect(calls(r, 'IMAGE_EDIT')).toHaveLength(0);
    expect(calls(r, 'IMAGE_TO_VIDEO').map((c) => c.modelKey)).toEqual(Array(BEATS).fill(EXPLAINER.profiles.video));
    const checks = calls(r, 'QUALITY_CHECK');
    expect(checks).toHaveLength(BEATS * 2);
    expect(checks.every((c) => c.modelKey === EXPLAINER.profiles.check && c.prompt === undefined)).toBe(true);
    // A clip is checked against its own keyframe (no product reference); a keyframe alone.
    const kfs = calls(r, 'IMAGE_GENERATE').length;
    expect(checks.filter((c) => c.options.rubric === 'EXPLAINER_CLIP').every((c) => c.inputAssetIds.length === 2)).toBe(true);
    expect(checks.filter((c) => c.options.rubric === 'EXPLAINER_KEYFRAME').map((c) => c.inputAssetIds.length)).toEqual(Array(kfs).fill(1));
    // Narration: every scene (hook, beats, CTA) on Supertonic F4 with a round trip; hook and CTA are fixed text.
    const tts = calls(r, 'TTS');
    expect(tts).toHaveLength(BEATS + 1);
    expect(tts.every((c) => c.modelKey === EXPLAINER.profiles.tts && c.options.voiceProfileId === 'F4')).toBe(true);
    expect(tts[0]!.prompt).toBe(BRIEF.hook);
    expect(tts[tts.length - 1]!.prompt).toBe(EXPLAINER.cta.tts);
    expect(nodeStatus(l)).toMatchObject({ product_snapshot: 'SKIPPED', claims: 'SKIPPED', composite: 'SKIPPED', ad_qa: 'SKIPPED' });
    expect(l.disclosures.map((d: any) => d.code)).toEqual(['AI_GENERATED']);
    expect(l.snapshot.topicBriefHash).toMatch(/^[0-9a-f]{64}$/);
    const render = [...r.store.renders.values()].find((x) => x.projectId === p.id)!;
    const beat = render.editSpec.beat!;
    expect(beat.shots.map((s) => s.kind)).toEqual([...Array(BEATS).fill('clip'), 'frame']);
    // The hook question is shown once, as its caption (no separate title tag).
    expect(beat.tags).toEqual([]);
    expect(beat.lines[0]!.caption).toBe(BRIEF.hook);
    expect(beat.ctaText).toBe(EXPLAINER.cta.button);
    expect(render.editSpec.cta).toBeNull();
    expect(beat.shots.reduce((n, s) => n + s.durationMs, 0)).toBe(25_000);
  });

  it('keeps Sohee on the hook, all body lines and CTA, and blocks if the profile is missing', async () => {
    const selected = explainer((x) => { x.input.voiceProfileId = 'sohee'; x.input.keyframeSource = 'MANUAL_UPLOAD'; });
    const r = explainerRig({ takeSec: () => 1 });
    const base = r.registry.models.find((m) => m.key === EXPLAINER.profiles.tts)!;
    const modelKey = 'qwen.tts.1.7b.customvoice';
    r.registry.models.push({ ...base, key: modelKey });
    const p = await createAndRun(r, selected);
    expect(nodeStatus(p).generate).toBe('WAITING_HUMAN');
    expect(calls(r, 'TTS')).toHaveLength(BEATS + 1);
    expect(calls(r, 'TTS').every((c) => c.modelKey === modelKey && c.options.voiceProfileId === 'sohee' && c.options.seed === 42)).toBe(true);
    expect(calls(r, 'STT')).toHaveLength(BEATS + 1);
    expect(calls(r, 'TTS').at(-1)?.prompt).toBe(EXPLAINER.cta.tts);
    const missing = explainerRig();
    const blocked = await createAndRun(missing, selected);
    expect(blocked.state).toBe('BLOCKED_UNSUPPORTED');
    expect(calls(missing, 'TTS')).toHaveLength(0);
    expect(calls(missing, 'IMAGE_GENERATE')).toHaveLength(0);
  });

  it('resumes a locally failed clip after the old task stops, keeping completed scenes, images and speech', async () => {
    const r = explainerRig();
    const local = r.providers['mock-local']!;
    const submit = local.submit.bind(local);
    local.submit = async (req) => {
      if (req.capability === 'IMAGE_TO_VIDEO' && local.submitCount('IMAGE_TO_VIDEO') === 1) local.failNext('FAILED', 'IMAGE_TO_VIDEO');
      return submit(req);
    };
    const p = await createAndRun(r, explainer());
    expect(p.state).toBe('BLOCKED_UNSUPPORTED');
    const first = p.scenes.s01!.media!.sha256;
    const before = local.submits.length;
    await r.studio.runProject(DEMO.operator, p.id, 'resume');
    await r.studio.drain();
    const resumed = await r.studio.getProject(DEMO.operator, p.id);
    expect(resumed.state).toBe('REVIEW_REQUIRED');
    expect(resumed.scenes.s01!.media!.sha256).toBe(first);
    expect(local.submits.slice(before).some((req) => req.capability === 'TTS' || req.capability === 'STT')).toBe(false);
    const videos = calls(r, 'IMAGE_TO_VIDEO');
    expect(videos.map((req) => req.options.shotId)).toEqual(['s01', 's02', ...BRIEF.beats.slice(1).map((_: unknown, i: number) => `s0${i + 2}`)]);
    expect(videos[1]?.inputAssetIds).toEqual(videos[2]?.inputAssetIds);
  });

  it('waits for all Flow originals, rejects the failed keyframe, and resumes only the changed scene input', async () => {
    const rejected = 'a'.repeat(64);
    const r = explainerRig({ quality: (req) => {
      const rejectedOriginal = req.options.rubric === 'EXPLAINER_KEYFRAME' && req.inputAssetIds.includes('wrong-image');
      const wrongClip = req.options.rubric === 'EXPLAINER_CLIP' && req.options.sceneId === 's02';
      return rejectedOriginal || wrongClip ? { hardFails: ['FOREIGN_TEXT'] } : undefined;
    } });
    const p = await createAndRun(r, explainer((x) => { x.input.keyframeSource = 'MANUAL_UPLOAD'; x.durationSec = 30; }));
    const operator = DEMO.operator;
    expect(nodeStatus(p).generate).toBe('WAITING_HUMAN');
    expect(calls(r, 'IMAGE_GENERATE')).toHaveLength(0);
    expect(calls(r, 'IMAGE_TO_VIDEO')).toHaveLength(0);
    const complete = (version: number) => r.studio.completeFlowKeyframes(operator, p.id, version);
    await expect(complete(p.version)).rejects.toMatchObject({ code: 'CONFLICT' });
    const scenes = p.storyboard!.scenes.filter((s) => s.purpose !== 'CTA');
    const setImage = (sceneId: string, assetId: string, sha256: string, previous: string | null = null, rightsId = 'rights_demo', actor = operator) => {
      const image = { assetId, sha256, mime: 'image/png', sourceRef: 'synthetic-test-id', rightsId, filename: 'fixture.png' };
      return r.studio.registerFlowKeyframe(actor, p.id, sceneId, image, previous, async () => {
        r.store.assets.set(assetId, { id: assetId, kind: 'FLOW_KEYFRAME', workspaceId: p.workspaceId, mime: image.mime, sha256, rightsId, bytes: new Uint8Array() });
      });
    };
    await expect(setImage('s01', 'foreign-rights', rejected, null, 'rights_other')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(setImage('s01', 'other-workspace', rejected, null, 'rights_other', DEMO.outsider)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(setImage('s01', 'viewer-upload', rejected, null, 'rights_demo', DEMO.viewer)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(setImage(p.storyboard!.scenes.at(-1)!.sceneId, 'cta-image', rejected)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    for (const [index, scene] of scenes.entries()) await setImage(scene.sceneId, index === 0 ? 'wrong-image' : scene.sceneId, index === 0 ? rejected : String(index).repeat(64));
    expect((await setImage('s01', 'duplicate', rejected)).assetId).toBe('wrong-image');
    expect(r.store.assets.has('duplicate')).toBe(false);
    const version = p.version;
    await expect(complete(version - 1)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await complete(version)).toEqual({ duplicate: false });
    expect(await complete(version)).toEqual({ duplicate: true });
    await r.studio.drain();
    expect(nodeStatus(p).generate).toBe('WAITING_HUMAN');
    expect(p.scenes.s01!.keyframeCheck).toMatchObject({ passed: false, codes: ['FOREIGN_TEXT'] });
    expect(calls(r, 'IMAGE_TO_VIDEO')).toHaveLength(0);
    const tts = calls(r, 'TTS').length;
    const replacement = 'b'.repeat(64);
    await expect(setImage('s01', 'stale-image', replacement)).rejects.toMatchObject({ code: 'CONFLICT' });
    await setImage('s01', 'corrected', replacement, 'wrong-image');
    await complete(p.version);
    await r.studio.drain();
    expect(p.state, JSON.stringify(p.stateReasons)).toBe('REVIEW_REQUIRED');
    expect(calls(r, 'IMAGE_GENERATE')).toHaveLength(0);
    expect(calls(r, 'TTS')).toHaveLength(tts);
    expect(calls(r, 'QUALITY_CHECK').filter((c) => c.options.rubric === 'EXPLAINER_KEYFRAME')).toHaveLength(scenes.length + 1);
    const clips = calls(r, 'IMAGE_TO_VIDEO');
    expect(clips.map((c) => c.modelKey)).toEqual(Array(scenes.length + 1).fill(EXPLAINER.profiles.video));
    expect(clips.map((c) => c.options.shotId)).toEqual([...scenes.map((s) => s.sceneId), 's02']);
    expect(clips[0]!.inputAssetIds).toEqual([replacement]);
    expect(clips.at(-1)!.inputAssetIds).toEqual([p.scenes.s02!.flowKeyframe!.sha256]);
    expect(p.scenes.s02!.fallback).toMatchObject({ kind: 'KEN_BURNS', codes: ['FOREIGN_TEXT'] });
    expect(p.scenes.s01!.flowKeyframe).toMatchObject({ assetId: 'corrected', sha256: replacement, rightsId: 'rights_demo' });
    expect([...r.store.renders.values()].find((x) => x.projectId === p.id)!.editSpec.beat!.shots.reduce((n, s) => n + s.durationMs, 0)).toBe(30_000);
  });

  it('resumes only a timed-out Flow audio attempt after the local provider confirms cancellation', async () => {
    const r = explainerRig();
    const p = await createAndRun(r, explainer((x) => { x.input.keyframeSource = 'MANUAL_UPLOAD'; }));
    const sceneId = p.storyboard!.scenes.at(-1)!.sceneId;
    const stt = [...r.store.jobs.values()].find((j) => j.sceneId === sceneId && j.capability === 'STT')!;
    const failed = r.store.attempts.find((a) => a.jobId === stt.id)!;
    p.scenes[sceneId]!.audio = undefined;
    p.scenes[sceneId]!.lineCheck = undefined;
    p.plan!.nodes.find((n) => n.key === 'audio')!.status = 'FAILED';
    p.plan!.nodes.find((n) => n.key === 'generate')!.status = 'PENDING';
    p.state = 'BLOCKED_UNSUPPORTED';
    stt.state = 'FAILED';
    stt.artifact = undefined;
    failed.state = 'FAILED';
    failed.error = 'POLL_TIMEOUT';

    const provider = r.providers['mock-local']!;
    const status = provider.status.bind(provider);
    provider.status = (task) => task.externalId === failed.externalId ? Promise.resolve('RUNNING') : status(task);
    const count = r.submits();
    await r.studio.runProject(DEMO.operator, p.id, 'before-confirmation');
    await r.studio.drain();
    expect(p.state).toBe('BLOCKED_UNSUPPORTED');
    expect(r.submits()).toBe(count);

    provider.status = (task) => task.externalId === failed.externalId ? Promise.resolve('CANCELED') : status(task);
    await r.studio.runProject(DEMO.operator, p.id, 'after-confirmation');
    await r.studio.drain();
    expect(nodeStatus(p).generate).toBe('WAITING_HUMAN');
    expect(r.submits()).toBe(count + 1);
    const resumed = await r.studio.getProject(DEMO.operator, p.id);
    expect(resumed.scenes[sceneId]!.lineCheck?.passed).toBe(true);
  });

  it('re-times the scenes from the narration takes and keeps the total length', async () => {
    const r = explainerRig({ takeSec: (t) => Math.max(0.8, [...t].filter((c) => /[가-힣]/.test(c)).length / 8.7) });
    const p = await createAndRun(r, explainer());
    const l = await live(r, p.id);
    expect(l.state, JSON.stringify(l.stateReasons)).toBe('REVIEW_REQUIRED');
    const scenes = l.storyboard.scenes;
    expect(scenes.reduce((n: number, s: any) => n + s.durationMs, 0)).toBe(25_000);
    expect(scenes[0].durationMs).toBeGreaterThanOrEqual(EXPLAINER.hookMs);
    for (const s of scenes) expect(s.durationMs).toBeGreaterThanOrEqual(l.scenes[s.sceneId].takeMs + EXPLAINER.lineGapMs);
    // The clip length follows the re-timed slot.
    const s02 = scenes.find((s: any) => s.sceneId === 's02');
    expect(calls(r, 'IMAGE_TO_VIDEO').find((c) => c.options.shotId === 's02')!.durationSec! * 1000).toBeLessThanOrEqual(s02.durationMs);
  });

  it('a line Whisper never hears right gets ten seeds, then fails with its best error rate before any picture', async () => {
    const r = explainerRig();
    const local = r.providers['mock-local']!;
    const exact = local.sttOverride!;
    // Lines are spoken in scene order and each STT follows its TTS: the second distinct line (s02) always comes back
    // with its last three syllables dropped; every other line is heard exactly.
    const s02 = () => [...new Set(calls(r, 'TTS').map((c) => c.prompt))][1];
    local.sttOverride = (req) => {
      const heard = exact(req) as { text: string };
      return calls(r, 'TTS').at(-1)!.prompt === s02() ? { ...heard, text: heard.text.slice(0, -3) } : heard;
    };
    const p = await createAndRun(r, explainer());
    const l = await live(r, p.id);
    expect(l.state).toBe('FAILED');
    expect(l.stateReasons[0]).toMatch(/^TTS_ROUND_TRIP_FAILED:s02:cer=0\.\d+$/);
    expect(calls(r, 'TTS').filter((c) => c.prompt === s02())).toHaveLength(EXPLAINER.ttsSeeds.length);
    expect(EXPLAINER.ttsSeeds).toHaveLength(10);
    expect(calls(r, 'IMAGE_GENERATE')).toHaveLength(0);
  });

  it('a narration that cannot fit the video fails before any picture is made', async () => {
    const r = explainerRig({ takeSec: () => 4.5 });
    const p = await createAndRun(r, explainer());
    const l = await live(r, p.id);
    expect(l.state).toBe('FAILED');
    expect(l.stateReasons.some((x: string) => x.startsWith('HOOK_TAKE_TOO_LONG') || x.startsWith('NARRATION_OVER_DURATION'))).toBe(true);
    expect(calls(r, 'IMAGE_GENERATE')).toHaveLength(0);
  });

  it('gate 3: failing beats get one more answer with fixed repair lines only; passing beats are kept', async () => {
    const SCENES = ['looking up from a riverbank', 'grazing in tall grass', 'swimming across a pond', 'sleeping under a tree in rain', 'walking on sand at dusk', 'resting on mossy rocks at night', 'standing among reeds', 'peeking from a burrow'];
    const r = explainerRig();
    const local = r.providers['mock-local']!;
    let n = 0;
    local.scriptOverride = (req) => {
      n += 1;
      const beats = (req.options.explainerBeats as any[]).map((b, i) => ({
        beatId: b.beatId, narration: b.hook ? '' : `첫 답 줄 ${i}`, visual: `A capybara ${SCENES[i]} ${n === 1 ? 'first' : 'second'}`,
      }));
      if (n === 1) {
        beats[2]!.narration = '이 동물은 주식 투자처럼 수익률이 아주 좋아요';
        beats[3]!.visual = 'A capybara holding a sign with the words HELLO';
      }
      return { beats };
    };
    const p = await createAndRun(r, explainer());
    const l = await live(r, p.id);
    expect(l.state, JSON.stringify(l.stateReasons)).toBe('REVIEW_REQUIRED');
    const scripts = fills(r);
    expect(scripts.map((c) => c.options.seed)).toEqual([0, 1]);
    const retry = String(scripts[1]!.prompt);
    expect(retry).toContain('blocked topic');
    expect(retry).toContain('must not contain text');
    expect(retry).not.toContain('수익률');
    expect(retry).not.toContain('HELLO');
    expect(l.explainer.script.map((a: any) => a.codes.length > 0)).toEqual([true, false]);
    const sb = l.storyboard.scenes;
    expect(sb[1].dialogue).toBe('첫 답 줄 1');
    expect(sb[2].dialogue).toBe('첫 답 줄 2');
    expect(sb[3].imagePrompt).toContain('A capybara sleeping under a tree in rain second');
    expect(sb[1].imagePrompt).toContain('grazing in tall grass first');
  });

  it('a beat that still fails gate 3 blocks the project before any media', async () => {
    const r = explainerRig();
    r.providers['mock-local']!.scriptOverride = (req) => ({
      beats: (req.options.explainerBeats as any[]).map((b) => ({ beatId: b.beatId, narration: b.hook ? '' : '의사가 추천하는 최고의 동물이에요 정말로 너무너무 길어요 아주아주', visual: 'A calm river' })),
    });
    const p = await createAndRun(r, explainer());
    const l = await live(r, p.id);
    expect(l.state).toBe('BLOCKED_POLICY');
    expect(l.stateReasons).toContain('EXPLAINER_SCRIPT:s02:LINE_TOO_LONG');
    expect(l.stateReasons.some((x: string) => x.endsWith(':ENDORSEMENT'))).toBe(true);
    expect(l.stateReasons.some((x: string) => x.endsWith(':UNSOURCED_SUPERLATIVE'))).toBe(true);
    expect(calls(r, 'IMAGE_GENERATE')).toHaveLength(0);
    expect(calls(r, 'TTS')).toHaveLength(0);
  });

  it('rejects a brief whose fact has no source, or whose topic hits the gate, before any model call', async () => {
    const r = explainerRig();
    const p = await createAndRun(r, explainer((x) => { delete x.input.topicBrief.beats[2].sourceRefs; }));
    const l = await live(r, p.id);
    expect(l.state).toBe('BLOCKED_UNSUPPORTED');
    expect(l.stateReasons).toContain('BRIEF_FACT_WITHOUT_SOURCE:3');
    const p2 = await createAndRun(r, explainer((x) => { x.input.topicBrief.beats[3].hint = '대통령 선거와 카피바라'; }), 'k2');
    expect((await live(r, p2.id)).stateReasons).toContain('TOPIC_GATE:POLITICS_ELECTION');
    expect(r.submits()).toBe(0);
  });

  it('a clip that fails the scene check is regenerated once alone; keyframe, other clips and lines are kept', async () => {
    let fail = true;
    const r = explainerRig({
      quality: (req) => (req.options.rubric === 'EXPLAINER_CLIP' && req.options.shotId === 's03' && fail ? ((fail = false), { hardFails: ['MOTION_DISCONTINUITY', 'free text the engine ignores'] }) : undefined),
    });
    const p = await createAndRun(r, explainer());
    const l = await live(r, p.id);
    expect(l.state, JSON.stringify(l.stateReasons)).toBe('REVIEW_REQUIRED');
    expect(l.qaRetries).toBe(1);
    const videos = calls(r, 'IMAGE_TO_VIDEO');
    expect(videos).toHaveLength(BEATS + 1);
    expect(videos.filter((c) => c.options.shotId === 's03').map((c) => c.options.seed)).toEqual([...EXPLAINER.videoSeeds]);
    expect(String(videos.filter((c) => c.options.shotId === 's03')[1]!.prompt)).toContain('Regenerate only this shot');
    expect(calls(r, 'IMAGE_GENERATE')).toHaveLength(BEATS);
    expect(calls(r, 'TTS')).toHaveLength(BEATS + 1);
    expect(r.providers['mock-local']!.submits.some((s) => String(s.prompt).includes('free text'))).toBe(false);
    expect(l.scenes.s03.fallback).toBeUndefined();
  });

  it('a clip still failing after the retry batch falls back to Ken Burns over its keyframe, on the record', async () => {
    const r = explainerRig({ quality: (req) => (req.options.rubric === 'EXPLAINER_CLIP' && req.options.shotId === 's04' ? { hardFails: ['MOTION_DISCONTINUITY'] } : undefined) });
    const p = await createAndRun(r, explainer());
    const l = await live(r, p.id);
    expect(l.state, JSON.stringify(l.stateReasons)).toBe('REVIEW_REQUIRED');
    expect(l.scenes.s04.fallback).toMatchObject({ kind: 'KEN_BURNS', codes: ['MOTION_DISCONTINUITY'], generationNo: 1 });
    expect(l.scenes.s04.media.sha256).toBe(l.scenes.s04.keyframe.sha256);
    expect(calls(r, 'IMAGE_TO_VIDEO')).toHaveLength(BEATS + 1);
    const render = [...r.store.renders.values()].find((x) => x.projectId === p.id)!;
    const shot = render.editSpec.beat!.shots.find((s) => s.shotId === 's04')!;
    expect([shot.kind, shot.sourceSha256]).toEqual(['still', l.scenes.s04.keyframe.sha256]);
    expect(['push', 'pull']).toContain(shot.zoom);
    expect(r.store.audit.some((a) => a.action === 'scene.ken_burns_fallback' && (a.data as any).sceneId === 's04')).toBe(true);
  });

  it('brand text in a keyframe tries the next seed; an unreadable clip check stops without regenerating', async () => {
    let first = true;
    const r = explainerRig({ quality: (req) => (req.options.rubric === 'EXPLAINER_KEYFRAME' && req.options.shotId === 's02' && first ? ((first = false), { hardFails: ['FOREIGN_TEXT'] }) : undefined) });
    const p = await createAndRun(r, explainer());
    expect((await live(r, p.id)).state).toBe('REVIEW_REQUIRED');
    expect(calls(r, 'IMAGE_GENERATE').filter((c) => c.options.shotId === 's02').map((c) => c.options.seed)).toEqual(EXPLAINER.keyframeSeeds.slice(0, 2));
    const r2 = explainerRig({ quality: (req) => (req.options.rubric === 'EXPLAINER_CLIP' ? { verdict: 'fine' } : undefined) });
    const p2 = await createAndRun(r2, explainer());
    const l2 = await live(r2, p2.id);
    expect(l2.state).toBe('FAILED');
    expect(l2.stateReasons[0]).toBe('SCENE_QA_UNAVAILABLE:s01');
    expect(calls(r2, 'IMAGE_TO_VIDEO')).toHaveLength(BEATS);
  });

  it('the proof brief: Qwen\'s faithful lines (2026-12-14) fit their beats; Korean picture descriptions are refused', () => {
    const sk = explainerSkeleton(BRIEF, 25);
    // Lines the real script model wrote for the capybara brief; 5.5 syllables/s rejected all five long ones.
    const lines = ['카피바라는 현존하는 가장 큰 설치류입니다', '주로 풀과 수생식물을 뜯어 먹는 초식동물입니다', '보통 열 마리에서 스무 마리가 무리를 지어 삽니다',
      '포식자를 피해 물속에서 최대 다섯 분 동안 숨을 참습니다', '새가 등에 앉아 피부의 기생충을 먹어도 대개 무심합니다', '온순한 초식동물이라 곁에 다른 동물이 있어도 무심한 편입니다'];
    const visual = 'A capybara resting by a calm river at sunrise';
    // They pass every hard check; the ones that say the hint nearly word for word get the soft NARRATION_COPIES_HINT (one repair, never a block).
    lines.forEach((narration, i) => expect(beatIssues(sk[i + 1]!, { narration, visual }, BRIEF).filter((c) => !isSoftCode(c))).toEqual([]));
    expect(beatIssues(sk[1]!, { narration: lines[0]!, visual }, BRIEF)).toEqual(['NARRATION_COPIES_HINT']);
    expect(beatIssues(sk[1]!, { narration: lines[0]!, visual: '물가 풀을 갉아먹는 카피바라' }, BRIEF).filter((c) => !isSoftCode(c))).toEqual(['VISUAL_NOT_ENGLISH']);
    expect(beatIssues(sk[1]!, { narration: lines[0]!, visual: 'capybaras swimming 挨 together' }, BRIEF).filter((c) => !isSoftCode(c))).toEqual(['VISUAL_NOT_ENGLISH']);
  });

  it('Whisper\'s digits and the narration\'s native counts compare equal; other words are left alone', () => {
    expect(spokenCounts('보통 열 마리에서 스무 마리가 무리를 지어 함께 삽니다')).toBe('보통 10마리에서 20마리가 무리를 지어 함께 삽니다');
    expect(spokenCounts('최대 다섯 분 동안 숨을 참습니다')).toBe('최대 5분 동안 숨을 참습니다');
    expect(spokenCounts('스물다섯 명, 한 번, 세 가지')).toBe('25명, 1번, 3가지');
    expect(spokenCounts('카피바라는 현존하는 가장 큰 설치류입니다')).toBe('카피바라는 현존하는 가장 큰 설치류입니다');
    expect(spokenCounts('물에서 세 마리')).toBe('물에서 3마리');
    expect(spokenCounts('한국에서 열린 축제')).toBe('한국에서 열린 축제');
  });

  it('forbidden terms match across spacing, case and 초성; the brief rules are deterministic', () => {
    expect(forbiddenTermHits('오늘의 Lotte World 이야기', ['lotteworld'])).toEqual(['lotteworld']);
    expect(forbiddenTermHits('카 피 바 라 가 좋아', ['카피바라'])).toEqual(['카피바라']);
    expect(forbiddenTermHits('ㅋㅍㅂㄹ 최고', ['카피바라'])).toEqual(['카피바라']);
    expect(forbiddenTermHits('카멜레온', ['카피바라'])).toEqual([]);
    expect(briefIssues(BRIEF, { durationSec: 25, language: 'ko-KR' })).toEqual([]);
    expect(briefIssues(BRIEF, { durationSec: 35, language: 'en' })).toEqual(['BRIEF_DURATION:35', 'BRIEF_LANGUAGE:en']);
    const sk = explainerSkeleton(BRIEF, 25);
    expect(sk.map((s) => s.purpose)).toEqual(['HOOK', 'SETUP', 'SETUP', 'SETUP', 'SETUP', 'TWIST', 'ENDING', 'CTA']);
    expect(sk.reduce((n, s) => n + s.durationMs, 0)).toBe(25_000);
    expect(readFill({ beats: [{ beatId: 's01' }] }, sk)).toBeNull();
    const t = retime(sk, Object.fromEntries(sk.map((s) => [s.sceneId, 1500])), 25_000)!;
    expect(t.reduce((n, s) => n + s.durationMs, 0)).toBe(25_000);
    expect(retime(sk, { s01: 1000 }, 25_000)).toBeNull();
  });
});
