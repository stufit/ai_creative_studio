import { describe, expect, it } from 'vitest';
import {
  EXPLAINER, beatIssues, briefIssues, explainerImagePrompt, explainerSkeleton, factCheckRequired, koreanGrammarIssues, numbersIn, readClaimJudge, readLineJudge,
  sourceGateIssues, subjectCheckPrompt, visualNamesSubject,
} from '@acs/orchestrator';
import type { ModelEntry } from '@acs/providers';
import { DEMO, type Rig, createAndRun, example, rig } from './helpers';

/**
 * Fact, grammar and subject gates of the narrated explainer (docs/SCENE_QUALITY.md "설명형 쇼츠"): the claim judge before
 * the script, the line judge in the script loop, deterministic Korean rules, and the picture subject check.
 */
const EXCERPT = '카피바라(capybara)는 현존하는 가장 큰 설치류이다. 주로 풀과 수생식물을 먹는 초식동물이다. 보통 10~20마리가 무리를 지어 산다. '
  + '포식자를 피해 물속에서 최대 5분 동안 숨을 참을 수 있다. 새가 등에 앉아 피부의 기생충을 먹어도 대개 무심하다. 온순하여 곁에 다른 동물이 있어도 무심한 편이다.';
const backed = (patch: (x: any) => void = () => {}) => example('entertainment_explainer', (x) => {
  const b = x.input.topicBrief;
  b.factCheckSources = b.factCheckSources.map((s: any) => ({ ...s, excerpt: EXCERPT }));
  b.subject = { ko: '카피바라', en: 'capybara' };
  patch(x);
});
const BRIEF = backed().input.topicBrief;
const BEATS = BRIEF.beats.length;

function gateRig(o: { quality?: (req: any) => Record<string, unknown> | undefined; judge?: (req: any) => unknown } = {}): Rig {
  const r = rig();
  const base = r.registry.models.find((m) => m.key === 'mock.local')!;
  for (const key of Object.values(EXPLAINER.profiles)) r.registry.models.push({ ...base, key } as ModelEntry);
  const local = r.providers['mock-local']!;
  local.sttOverride = (req) => ({ text: textByAudio.get(req.inputAssetIds[0]!) ?? '' });
  const textByAudio = new Map<string, string>();
  const result = local.result.bind(local);
  local.result = async (task) => {
    const out = await result(task);
    const req = local.submits[Number(task.externalId.split('-').pop()) - 1];
    if (req?.capability === 'TTS') textByAudio.set(out.artifacts[0]!.sha256!, req.prompt!);
    return out;
  };
  if (o.quality) local.qualityOverride = o.quality;
  if (o.judge) local.judgeOverride = o.judge;
  return r;
}
const calls = (r: Rig, capability: string) => r.providers['mock-local']!.submits.filter((s) => s.capability === capability);
const fills = (r: Rig) => calls(r, 'SCRIPT').filter((s) => Array.isArray(s.options.explainerBeats));
const judges = (r: Rig, kind: 'factJudge' | 'lineJudge') => calls(r, 'SCRIPT').filter((s) => Array.isArray(s.options[kind]));
const live = async (r: Rig, id: string) => (await r.studio.getProject(DEMO.operator, id)) as any;

describe('explainer fact gate (claim judge before the script)', () => {
  it('judges every factual beat against its excerpts first, on the pinned judge, then runs to review', async () => {
    const r = gateRig();
    const p = await createAndRun(r, backed());
    const l = await live(r, p.id);
    expect(l.state, JSON.stringify(l.stateReasons)).toBe('REVIEW_REQUIRED');
    const [claim] = judges(r, 'factJudge');
    expect(r.providers['mock-local']!.submits[0]).toBe(claim);
    expect(claim!.modelKey).toBe(EXPLAINER.profiles.judge);
    expect(claim!.options.factJudge).toEqual(['s02', 's03', 's04', 's05', 's06', 's07']);
    expect(String(claim!.prompt)).toContain(BRIEF.beats[3].hint);
    expect(String(claim!.prompt)).toContain('10~20마리가 무리를 지어');
    expect(l.explainer.factCheck).toMatchObject({ ran: true, claims: expect.arrayContaining([{ sceneId: 's05', verdict: 'SUPPORTED' }]) });
    // Excerpts are judge data only: never in the script fill or a picture prompt.
    for (const c of [...fills(r), ...calls(r, 'IMAGE_GENERATE')]) expect(String(c.prompt)).not.toContain('기생충을 먹어도 대개 무심하다. 온순하여');
    expect(factCheckRequired(BRIEF)).toBe(false);
  });

  it('a claim the excerpts contradict or do not state stops the project for a person before any script or picture', async () => {
    const r = gateRig({ judge: (req) => (req.options.factJudge ? { claims: req.options.factJudge.map((id: string) => ({ id, verdict: id === 's06' ? 'CONTRADICTED' : id === 's03' ? 'NOT_IN_SOURCE' : 'SUPPORTED' })) } : undefined) });
    const p = await createAndRun(r, backed());
    const l = await live(r, p.id);
    expect(l.state).toBe('BLOCKED_POLICY');
    expect(l.stateReasons).toEqual(['FACT_REVIEW_REQUIRED', 'FACT_CHECK:s03:NOT_IN_SOURCE', 'FACT_CHECK:s06:CONTRADICTED']);
    expect(fills(r)).toHaveLength(0);
    expect(calls(r, 'TTS')).toHaveLength(0);
    expect(calls(r, 'IMAGE_GENERATE')).toHaveLength(0);
  });

  it('an unreadable judge answer stops the project; it is never taken as supported', async () => {
    const r = gateRig({ judge: (req) => (req.options.factJudge ? { claims: [{ id: 's02', verdict: 'PROBABLY' }] } : undefined) });
    const p = await createAndRun(r, backed());
    const l = await live(r, p.id);
    expect([l.state, l.stateReasons]).toEqual(['FAILED', ['FACT_CHECK_UNAVAILABLE']]);
    expect(fills(r)).toHaveLength(0);
  });

  it('a wizard brief without excerpts is not judged, and its review needs the fact-check box', async () => {
    const plain = example('entertainment_explainer').input.topicBrief;
    expect(factCheckRequired(plain)).toBe(true);
    const r = gateRig();
    const p = await createAndRun(r, example('entertainment_explainer'));
    const l = await live(r, p.id);
    expect(l.state).toBe('REVIEW_REQUIRED');
    expect(judges(r, 'factJudge')).toHaveLength(0);
    expect(l.explainer.factCheck.ran).toBe(false);
  });
});

describe('explainer line judge and Korean rules', () => {
  it('a line the judge finds ungrammatical or unsourced gets the one repair with fixed sentences; other lines are kept', async () => {
    let n = 0;
    const r = gateRig({ judge: (req) => {
      if (!req.options.lineJudge) return undefined;
      n += 1;
      return { lines: req.options.lineJudge.map((id: string) => ({ id, fact: n === 1 && id === 's04' ? 'NOT_IN_SOURCE' : 'SUPPORTED', grammar: n === 1 && id === 's03' ? 'PARTICLE' : 'OK' })) };
    } });
    const p = await createAndRun(r, backed());
    const l = await live(r, p.id);
    expect(l.state, JSON.stringify(l.stateReasons)).toBe('REVIEW_REQUIRED');
    const [first, second] = fills(r);
    expect(second).toBeDefined();
    const retry = String(second!.prompt);
    expect(retry).toContain('Check the particles');
    expect(retry).toContain('Say only what the hint says');
    const lj = judges(r, 'lineJudge');
    expect(lj.map((c) => c.options.lineJudge)).toEqual([['s02', 's03', 's04', 's05', 's06', 's07'], ['s03', 's04']]);
    expect(String(lj[0]!.prompt)).toContain(EXCERPT.slice(0, 20));
    expect(l.explainer.script.map((a: any) => a.codes)).toEqual([['s03:GRAMMAR_PARTICLE', 's04:NARRATION_NOT_IN_SOURCE'], []]);
    expect(first).toBeDefined();
  });

  it('Korean rules: native numbers before counters, particles after a final consonant, no doubled words', () => {
    expect(koreanGrammarIssues('보통 십 마리에서 스물 마리가 함께 살아요')).toEqual(['GRAMMAR_COUNTER']);
    expect(koreanGrammarIssues('보통 열 마리에서 스무 마리가 함께 살아요')).toEqual([]);
    expect(koreanGrammarIssues('이십오 명이 모였어요')).toEqual(['GRAMMAR_COUNTER']);
    expect(koreanGrammarIssues('둘 마리가 놀아요')).toEqual(['GRAMMAR_COUNTER']);
    expect(koreanGrammarIssues('삼 개월 동안 자라요')).toEqual([]);
    expect(koreanGrammarIssues('일명 물의 돼지라고 불러요')).toEqual([]);
    expect(koreanGrammarIssues('이 개는 순해요')).toEqual([]);
    expect(koreanGrammarIssues('펭귄를 보세요')).toEqual(['GRAMMAR_PARTICLE']);
    expect(koreanGrammarIssues('펭귄와 물개가 놀아요')).toEqual(['GRAMMAR_PARTICLE']);
    expect(koreanGrammarIssues('바다으로 뛰어들어요')).toEqual(['GRAMMAR_PARTICLE']);
    expect(koreanGrammarIssues('물으로 들어가요')).toEqual(['GRAMMAR_PARTICLE']);
    expect(koreanGrammarIssues('펭귄을 보고 바다로 물로 들어가요 마을을 지나 가을에')).toEqual([]);
    expect(koreanGrammarIssues('펭귄은 정말 정말 빨라요')).toEqual(['GRAMMAR_REPEAT']);
    const sk = explainerSkeleton(BRIEF, 25);
    expect(beatIssues(sk[3]!, { narration: '보통 십 마리가 무리를 지어요', visual: 'Capybaras resting by a river' }, BRIEF)).toEqual(['GRAMMAR_COUNTER']);
  });

  it('judge answers are enums only: anything else is not read', () => {
    expect(readClaimJudge({ claims: [{ id: 's02', verdict: 'SUPPORTED' }] }, ['s02'])).toEqual({ s02: 'SUPPORTED' });
    expect(readClaimJudge({ claims: [{ id: 's02', verdict: 'SUPPORTED', why: 'x' }] }, ['s02', 's03'])).toBeNull();
    expect(readLineJudge({ lines: [{ id: 's02', fact: 'SUPPORTED', grammar: 'BAD' }] }, ['s02'])).toBeNull();
    expect(readLineJudge({ lines: [{ id: 's02', fact: 'SUPPORTED', grammar: 'COUNTER' }] }, ['s02'])).toEqual({ s02: { fact: 'SUPPORTED', grammar: 'COUNTER' } });
    // Real run (호랑이, 2026-12-14): Qwen echoed the input under `items` with the line, hint and sources. Only the enums are kept.
    expect(readLineJudge({ items: [{ id: 's02', line: '호랑이는…', hint: 'x', sources: ['y'], fact: 'SUPPORTED', grammar: 'OK' }] }, ['s02']))
      .toEqual({ s02: { fact: 'SUPPORTED', grammar: 'OK' } });
    expect(readLineJudge({ items: [{ id: 's02', line: '호랑이는…', fact: 'maybe', grammar: 'OK' }] }, ['s02'])).toBeNull();
  });
});

describe('explainer source gate (deterministic)', () => {
  it('numbers, superlatives and the subject must be in the cited excerpts; inbox briefs need an excerpt for every claim', () => {
    expect(sourceGateIssues(BRIEF, { requireExcerpts: true })).toEqual([]);
    expect(numbersIn('보통 열 마리, 1,000번, 3.5배')).toEqual(['10', '1000', '3.5']);
    const wrong = structuredClone(BRIEF);
    wrong.beats[4].hint = '포식자를 피해 물속에서 최대 15분 동안 숨을 참는다';
    wrong.beats[2].hint = '세계에서 가장 빠른 설치류다';
    wrong.factCheckSources = wrong.factCheckSources.map((s: any) => ({ ...s, excerpt: s.excerpt.replace('가장 큰', '큰') }));
    expect(sourceGateIssues(wrong, { requireExcerpts: true })).toEqual(['CLAIM_SUPERLATIVE_NOT_IN_SOURCE:s02', 'CLAIM_SUPERLATIVE_NOT_IN_SOURCE:s03', 'CLAIM_NUMBER_NOT_IN_SOURCE:s05:15']);
    const plain = example('entertainment_explainer').input.topicBrief;
    expect(sourceGateIssues(plain, { requireExcerpts: false })).toEqual([]);
    expect(sourceGateIssues(plain, { requireExcerpts: true })).toContain('CLAIM_WITHOUT_EXCERPT:s02');
    expect(briefIssues({ ...plain, inboxBriefId: 'b1' }, { durationSec: 25, language: 'ko-KR' })).toEqual(expect.arrayContaining(['BRIEF_SUBJECT_REQUIRED', 'FACT_SOURCE:CLAIM_WITHOUT_EXCERPT:s02']));
    expect(sourceGateIssues({ ...BRIEF, subject: { ko: '펭귄', en: 'penguin' } }, { requireExcerpts: true })).toEqual(['SUBJECT_NOT_IN_SOURCES']);
  });
});

describe('explainer picture subject (the named animal)', () => {
  it('visuals must name the subject; the picture prompt describes it; the check prompt lists look-alikes', () => {
    const sk = explainerSkeleton(BRIEF, 25);
    expect(beatIssues(sk[1]!, { narration: '카피바라는 가장 큰 설치류예요', visual: 'A large rodent resting on the riverbank' }, BRIEF)).toEqual(['VISUAL_SUBJECT_MISSING']);
    expect(visualNamesSubject('Two capybaras swimming', BRIEF.subject)).toBe(true);
    expect(explainerImagePrompt('A capybara by a river', BRIEF.subject)).toContain('The main animal is clearly a capybara (large barrel-shaped rodent');
    expect(subjectCheckPrompt(BRIEF.subject)).toContain('hamster, guinea pig, beaver, otter');
  });

  it('a keyframe that shows a look-alike tries the next seed; every keyframe and clip is checked on the vision profile', async () => {
    let first = true;
    const r = gateRig({ quality: (req) => (req.options.rubric === 'EXPLAINER_SUBJECT' && req.options.shotId === 's02' && !req.options.sampleEndMs && first ? ((first = false), { hardFails: ['SUBJECT_MISMATCH', 'looks like a hamster'], rubric: { subjectMatch: 0 } }) : undefined) });
    const p = await createAndRun(r, backed());
    const l = await live(r, p.id);
    expect(l.state, JSON.stringify(l.stateReasons)).toBe('REVIEW_REQUIRED');
    expect(calls(r, 'IMAGE_GENERATE').filter((c) => c.options.shotId === 's02').map((c) => c.options.seed)).toEqual(EXPLAINER.keyframeSeeds.slice(0, 2));
    const subject = calls(r, 'QUALITY_CHECK').filter((c) => c.options.rubric === 'EXPLAINER_SUBJECT');
    expect(subject.every((c) => c.modelKey === EXPLAINER.profiles.subjectCheck && String(c.prompt).includes('must be a capybara'))).toBe(true);
    expect(subject).toHaveLength(BEATS + 1 + BEATS);
    expect(r.providers['mock-local']!.submits.some((s) => String(s.prompt).includes('looks like a hamster'))).toBe(false);
    expect(l.scenes.s02.keyframeCheck).toMatchObject({ passed: true, seed: EXPLAINER.keyframeSeeds[1] });
  });

  it('a clip that drifts to a look-alike is redone once from its keyframe, then falls back to Ken Burns', async () => {
    const r = gateRig({ quality: (req) => (req.options.rubric === 'EXPLAINER_SUBJECT' && req.options.shotId === 's05' && req.options.sampleEndMs ? { hardFails: ['SUBJECT_MISMATCH'], rubric: { subjectMatch: 1 } } : undefined) });
    const p = await createAndRun(r, backed());
    const l = await live(r, p.id);
    expect(l.state, JSON.stringify(l.stateReasons)).toBe('REVIEW_REQUIRED');
    const s05 = calls(r, 'IMAGE_TO_VIDEO').filter((c) => c.options.shotId === 's05');
    expect(s05).toHaveLength(2);
    expect(String(s05[1]!.prompt)).toContain('Keep the subject identity');
    expect(calls(r, 'IMAGE_GENERATE').filter((c) => c.options.shotId === 's05')).toHaveLength(1);
    expect(l.scenes.s05.fallback).toMatchObject({ kind: 'KEN_BURNS', codes: ['SUBJECT_MISMATCH'] });
  });

  it('an unreadable subject check of a keyframe stops the project', async () => {
    const r = gateRig({ quality: (req) => (req.options.rubric === 'EXPLAINER_SUBJECT' ? { verdict: 'capybara' } : undefined) });
    const p = await createAndRun(r, backed());
    const l = await live(r, p.id);
    expect([l.state, l.stateReasons[0]]).toEqual(['FAILED', 'KEYFRAME_SUBJECT_CHECK_UNAVAILABLE:s01']);
    expect(calls(r, 'IMAGE_TO_VIDEO')).toHaveLength(0);
  });
});
