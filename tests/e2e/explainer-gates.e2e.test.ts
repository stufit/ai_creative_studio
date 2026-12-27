import { describe, expect, it } from 'vitest';
import {
  EXPLAINER, beatIssues, briefIssues, dropsMethodRestriction, explainerImagePrompt, explainerSkeleton, factCheckRequired, koreanGrammarIssues, numbersIn, readClaimJudge, readLineJudge, readSpokenReview, subjectAsEvent,
  sourceGateIssues, subjectCheckPrompt, visualNamesSubject, copiesHint, shotVarietyIssues, shotOf, shotForBrief, motionPromptOf, tidyNarration,
} from '@acs/orchestrator';
import type { ModelEntry } from '@acs/providers';
import { mockExplainerFill } from '../../packages/providers/src/mock/mock-scripts';
import { explainerView } from '../../apps/api/src/platform/review/review.view';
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
const judges = (r: Rig, kind: 'factJudge' | 'lineJudge' | 'storyJudge') => calls(r, 'SCRIPT').filter((s) => Array.isArray(s.options[kind]));
const live = async (r: Rig, id: string) => (await r.studio.getProject(DEMO.operator, id)) as any;

const SHARK_SOURCE = '상어는 경골어류와 달리 부레가 없기 때문에 이를 이용해 부력을 얻을 수 없다.';

function scriptLines(r: Rig, first: Record<string, string>, repair = first) {
  let n = 0;
  r.providers['mock-local']!.scriptOverride = (req) => {
    const values = n++ === 0 ? first : repair;
    const fill = mockExplainerFill(req.options.explainerBeats as Parameters<typeof mockExplainerFill>[0], String(req.options.explainerSubject));
    for (const beat of fill.beats) beat.narration = values[beat.beatId] ?? beat.narration;
    return fill;
  };
}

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
  it.each([true, false])('rechecks just the repaired factual and awkward lines (repair succeeds: %s)', async (fixed) => {
    const r = gateRig();
    const rejected = { s03: '이빨은 계속 바뀌는 일이에요', s04: '부레가 없어서 뜰 수 없거든요' };
    scriptLines(r, rejected, fixed ? { s03: '상어는 평생 이빨이 새로 나요', s04: '부레로 몸을 띄우는 건 상어에겐 불가능해요' } : rejected);
    const p = await createAndRun(r, backed((x) => {
      const b = x.input.topicBrief;
      b.beats[2].hint = '상어 이빨은 평생 계속 교체된다';
      b.beats[3].hint = '상어는 부레로 부력을 얻지 못한다';
      b.factCheckSources[1].excerpt = '상어의 이빨은 평생 동안 지속적으로 교체된다.';
      b.factCheckSources[2].excerpt = SHARK_SOURCE;
      b.beats[2].sourceRefs = [2];
      b.beats[3].sourceRefs = [3];
      b.beats[1].sourceRefs = b.beats[4].sourceRefs = [1];
    }));
    const l = await live(r, p.id);
    expect(l.state, JSON.stringify(l.stateReasons)).toBe(fixed ? 'REVIEW_REQUIRED' : 'BLOCKED_POLICY');
    expect(fills(r)).toHaveLength(2);
    const [, second] = fills(r);
    const retry = String(second!.prompt);
    expect(retry).toContain('Rewrite unnatural lines');
    expect(retry).toContain('Keep any qualifier');
    expect(retry).not.toContain(SHARK_SOURCE);
    const lj = judges(r, 'lineJudge');
    const allLines = ['s02', 's03', 's04', 's05', 's06', 's07'];
    const repairedLines = ['s03', 's04'];
    expect(lj.map((c) => c.options.lineJudge)).toEqual([allLines, repairedLines]);
    expect(String(lj[0]!.prompt)).toContain(SHARK_SOURCE);
    const failures = ['s03:GRAMMAR_AWKWARD', 's04:NARRATION_NOT_IN_SOURCE'];
    expect(l.explainer.script.map((a: any) => a.codes)).toEqual([failures, fixed ? [] : failures]);
    if (fixed) {
      const view = explainerView(await r.studio.inspect(DEMO.operator, p.id))!;
      expect(view.lines[3]).toMatchObject({ sceneId: 's04', lineFact: 'SUPPORTED', grammar: 'OK', sources: [{ ref: 3, excerpt: SHARK_SOURCE }] });
      expect(view.lines[0]).toMatchObject({ purpose: 'HOOK', text: BRIEF.hook, lineFact: null, grammar: null });
      expect(view.lines.at(-1)).toMatchObject({ purpose: 'CTA', lineFact: null, grammar: null });
    } else {
      expect(l.stateReasons).toEqual(failures.map((c) => `EXPLAINER_SCRIPT:${c}`));
      expect(calls(r, 'TTS')).toHaveLength(0);
      expect(calls(r, 'IMAGE_GENERATE')).toHaveLength(0);
    }
  });

  it.each([
    ['lineJudge', {}, ['NARRATION_CHECK_UNAVAILABLE']],
    ['spokenReview', { lines: [] }, ['NARRATION_CHECK_UNAVAILABLE', 'NARRATION_CHECK:spoken']],
    ['spokenReview', { lines: [{ id: 's03', grammar: 'MAYBE' }] }, ['NARRATION_CHECK_UNAVAILABLE', 'NARRATION_CHECK:spoken']],
  ])('fails closed if %s has missing or malformed verdicts', async (check, answer, reasons) => {
    const r = gateRig({ judge: (req) => req.options[check] ? answer : undefined });
    scriptLines(r, { s03: '먹이를 다루는 부분이에요' });
    const p = await createAndRun(r, backed());
    const l = await live(r, p.id);
    expect([l.state, l.stateReasons]).toEqual(['FAILED', reasons]);
    expect(fills(r)).toHaveLength(1);
    expect(calls(r, 'TTS')).toHaveLength(0);
    expect(calls(r, 'IMAGE_GENERATE')).toHaveLength(0);
  });

  it('a narration check timeout follows the existing pinned model failure path before any media', async () => {
    const r = gateRig();
    scriptLines(r, { s03: '먹이를 다루는 부분이에요' });
    const local = r.providers['mock-local']!;
    const status = local.status.bind(local);
    local.status = async (task) => {
      const req = local.submits[Number(task.externalId.split('-').pop()) - 1];
      return req?.options.spokenReview ? 'RUNNING' : status(task);
    };
    const p = await createAndRun(r, backed());
    const l = await live(r, p.id);
    expect([l.state, l.stateReasons[0]]).toEqual(['BLOCKED_UNSUPPORTED', 'NO_RUNNABLE_MODEL:SCRIPT']);
    expect(r.store.attempts.some((a) => a.state === 'FAILED' && a.error === 'POLL_TIMEOUT')).toBe(true);
    expect(fills(r)).toHaveLength(1);
    expect(calls(r, 'TTS')).toHaveLength(0);
    expect(calls(r, 'IMAGE_GENERATE')).toHaveLength(0);
  });

  it('reads only focused Korean verdicts for candidate lines and uses no judge text on repair', async () => {
    const r = gateRig({ judge: (req) => req.options.spokenReview
      ? { lines: [{ id: 's03', grammar: 'AWKWARD', comment: 'ignored judge text' }] } : undefined });
    scriptLines(r, { s03: '먹이를 다루는 부분이에요' }, { s03: '주로 풀을 뜯어 먹어요' });
    const p = await createAndRun(r, backed());
    expect((await live(r, p.id)).state).toBe('REVIEW_REQUIRED');
    const spoken = calls(r, 'SCRIPT').filter((c) => c.options.spokenReview);
    expect(spoken.map((c) => c.options.spokenReview)).toEqual([['s03']]);
    expect(spoken[0]!.prompt).not.toContain(EXCERPT);
    expect(fills(r)[1]!.prompt).toContain('Rewrite unnatural lines');
    expect(fills(r)[1]!.prompt).not.toContain('ignored judge text');
  });

  it('preserves qualified paraphrases and applies the narrow scope and Korean rules', () => {
    const item = { sceneId: 's06', line: '부레가 없어서 뜰 수 없거든요', hint: '부레로 부력을 얻을 수 없다', excerpts: [SHARK_SOURCE] };
    expect(dropsMethodRestriction(item)).toBe(true);
    expect(dropsMethodRestriction({ ...item, line: '부레가 없어서 물속에서만 살 수 있어요' })).toBe(true);
    expect(dropsMethodRestriction({ ...item, line: '부레가 없어서 부레로 부력을 얻을 수 없어요' })).toBe(false);
    expect(dropsMethodRestriction({ ...item, line: '상어는 부레로 뜨는 게 불가능해요' })).toBe(false);
    expect(dropsMethodRestriction({ ...item, excerpts: [] })).toBe(false);
    expect(dropsMethodRestriction({ ...item, excerpts: [SHARK_SOURCE, '상어는 부력이 없어서 아예 뜰 수 없다.'] })).toBe(false);
    expect(dropsMethodRestriction({ ...item, excerpts: [SHARK_SOURCE + ' 상어는 수면 위로 떠오를 수 없다.'] })).toBe(false);
    expect(subjectAsEvent('이빨은 계속 바뀌는 일이에요')).toBe(true);
    expect(subjectAsEvent('이빨은 계속 바뀌어요')).toBe(false);
    expect(subjectAsEvent('다음은 얼음이 다시 녹는 일이에요')).toBe(false);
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
    const row = { id: 's02', fact: 'SUPPORTED', grammar: 'COUNTER' };
    expect(readLineJudge({ items: [{ ...row, line: '호랑이는…' }] }, ['s02'])).toEqual({ s02: { fact: 'SUPPORTED', grammar: 'COUNTER' } });
    expect(readLineJudge({ lines: [row, row] }, ['s02', 's03'])).toBeNull();
    expect(readLineJudge({ lines: [row, { ...row, id: 's04' }] }, ['s02', 's03'])).toBeNull();
    expect(readSpokenReview({ lines: [{ ...row, grammar: 'BAD' }] }, ['s02'])).toBeNull();
    expect(readSpokenReview({ lines: [{ ...row, extra: 'x' }] }, ['s02'])).toEqual({ s02: 'COUNTER' });
  });
});

describe('automatic inbox explainer story review', () => {
  const automatic = () => backed((x) => {
    x.input.topicBrief.inboxBriefId = 'approved-inbox-brief';
    for (const source of x.input.topicBrief.factCheckSources) {
      source.provenance = { provider: 'WIKIPEDIA_KO', revision: '1234', retrievedAt: '2026-12-15T00:00:00Z' };
    }
  });

  it.each([true, false])('repairs a repeated ending without changing the preceding clue (resolved: %s)', async (fixed) => {
    const prior = '곁에 다른 동물이 와도 무심하죠.';
    const repeated = '곁에 다른 동물이 와도 무심하거든요.';
    const closure = '그래서 새가 등에 앉아도 차분해 보여요.';
    const r = gateRig();
    scriptLines(r, { s06: prior, s07: repeated }, { s06: '다른 대사로 불필요하게 바꿔요.', s07: fixed ? closure : repeated });
    const p = await createAndRun(r, automatic());
    const l = await live(r, p.id);
    expect(l.state, JSON.stringify(l.stateReasons)).toBe(fixed ? 'REVIEW_REQUIRED' : 'BLOCKED_POLICY');
    expect(fills(r)).toHaveLength(2);
    expect(judges(r, 'lineJudge').at(-1)?.options.lineJudge).toEqual(['s07']);
    expect(String(fills(r)[1]?.prompt)).toContain('s07: Add the assigned point instead of restating the previous line');
    if (fixed) {
      expect(l.storyboard.scenes.find((s: { sceneId: string }) => s.sceneId === 's06').dialogue).toBe(prior);
      const ending = l.storyboard.scenes.find((s: { sceneId: string }) => s.sceneId === 's07');
      expect(ending.dialogue).toBe(closure);
      expect(ending.imagePrompt).toContain('return to the opening subject');
    } else {
      expect(l.stateReasons).toContain('EXPLAINER_SCRIPT:s07:STORY_REPEATED_POINT');
      expect(r.providers['mock-local']!.submits.every((c) => c.capability === 'SCRIPT')).toBe(true);
    }
  });

  it('keeps a distinct clue after confirming a repetition verdict and proposes a new opening once', async () => {
    const original = BRIEF.hook;
    const candidate = '등에 새가 와도 왜 태연할까요?';
    const long = '카피바라는 왜 만나는 동물들과 이렇게 모두 친하게 지낼까요?';
    const wrong = '카피바라 등은 어떻게 생겼나요?';
    const r = gateRig({ judge: (req) => {
      if (req.options.storyJudge) return { issues: [{ id: 's03', codes: ['STORY_REPEATED_POINT'] }] };
      if (req.options.repetitionJudge) return { issues: [] };
      if (req.options.openingDraft) return { candidates: [long, wrong, candidate] };
      if (req.options.openingJudge) {
        expect(req.prompt).not.toContain(long);
        return { verdicts: [{ id: 1, result: 'CHANGED_QUESTION' }, { id: 2, result: 'ACCEPT' }] };
      }
    } });
    scriptLines(r, { s01: original });
    const p = await createAndRun(r, automatic());
    const l = await live(r, p.id);
    expect(l.state, JSON.stringify(l.stateReasons)).toBe('REVIEW_REQUIRED');
    expect(l.storyboard.scenes[0]).toMatchObject({ dialogue: candidate, onScreenText: candidate });
    expect(l.request.input.topicBrief.hook).toBe(original);
    expect(calls(r, 'SCRIPT').filter((c) => c.options.openingDraft)).toHaveLength(1);
    expect(calls(r, 'SCRIPT').filter((c) => c.options.openingJudge)).toHaveLength(1);
    expect(calls(r, 'SCRIPT').filter((c) => c.options.repetitionJudge)).toHaveLength(1);
  });

  it.each([
    ['ACCEPTED', '카피바라, 왜 다 친할까요?', { verdicts: [{ id: 1, result: 'ACCEPT' }] }, true],
    ['REJECTED', '카피바라, 왜 다 친할까요?', { verdicts: [{ id: 1, result: 'UNSUPPORTED_CLUE' }] }, true],
    ['CHECK_UNAVAILABLE', '카피바라, 왜 다 친할까요?', { verdicts: [{ id: 2, result: 'ACCEPT' }] }, true],
    ['LENGTH', '카피바라는 왜 만나는 동물들과 이렇게 모두 친하게 지낼까요?', { verdicts: [{ id: 1, result: 'ACCEPT' }] }, true],
    [undefined, '카피바라, 왜 다 친할까요?', { verdicts: [{ id: 1, result: 'ACCEPT' }] }, false],
  ] as const)('uses a verified opener consistently and preserves the editorial question (%s)', async (status, candidate, answer, automaticBrief) => {
    const r = gateRig({ judge: (req) => req.options.openingJudge ? answer : undefined });
    const input = automaticBrief ? automatic() : backed();
    const original = structuredClone(input.input.topicBrief);
    scriptLines(r, { s01: candidate });
    const p = await createAndRun(r, input);
    const l = await live(r, p.id);
    const spoken = status === 'ACCEPTED' ? candidate : original.hook;
    expect(l.state, JSON.stringify(l.stateReasons)).toBe('REVIEW_REQUIRED');
    expect(l.request.input.topicBrief).toEqual(original);
    expect(l.explainer.opening).toBe(status);
    expect(l.storyboard.scenes[0]).toMatchObject({ dialogue: spoken, onScreenText: spoken });
    expect(calls(r, 'TTS')[0]?.prompt).toBe(spoken);
    expect(r.store.renders.get(l.renderId)?.editSpec.beat?.lines[0]?.caption).toBe(spoken);
    expect(calls(r, 'SCRIPT').filter((c) => c.options.openingJudge)).toHaveLength(automaticBrief && status !== 'LENGTH' ? 1 : 0);
  });

  it('checks each reported defect when the story judge separates two codes for one scene', async () => {
    const r = gateRig({ judge: (req) => {
      if (req.options.storyJudge) return { issues: [
        { id: 's07', codes: ['STORY_REPEATED_POINT'] },
        { id: 's07', codes: ['STORY_ENDING_UNANSWERED'] },
      ] };
      if (req.options.repetitionJudge) return { issues: [] };
      if (req.options.endingJudge) return { result: 'DOES_NOT_ANSWER' };
    } });
    const p = await createAndRun(r, automatic());
    const l = await live(r, p.id);
    expect(l.state).toBe('BLOCKED_POLICY');
    expect(l.stateReasons).toContain('EXPLAINER_SCRIPT:s07:STORY_ENDING_UNANSWERED');
    expect(calls(r, 'SCRIPT').filter((c) => c.options.repetitionJudge)).toHaveLength(2);
    expect(calls(r, 'SCRIPT').filter((c) => c.options.endingJudge)).toHaveLength(2);
  });

  it('builds a short spoken question from a visible cue while leaving the frozen question intact', async () => {
    const input = automatic();
    const brief = input.input.topicBrief;
    brief.hook = '왜 이렇게 태연할까요?';
    brief.beats[0].hint = brief.hook;
    const expected = '등 위에 새, ' + brief.hook;
    const r = gateRig({ judge: (req) => {
      if (req.options.openingDraft) return ['등 위에 새'];
      if (req.options.openingJudge) {
        expect(req.prompt).toContain(expected);
        return { verdicts: [{ id: 1, result: 'ACCEPT' }] };
      }
    } });
    scriptLines(r, { s01: '' });
    const p = await createAndRun(r, input);
    const l = await live(r, p.id);
    expect(l.request.input.topicBrief).toEqual(brief);
    expect(l.storyboard.scenes[0]).toMatchObject({ dialogue: expected, onScreenText: expected });
  });

  it('does not ask the judge to select a rearrangement of the approved question', async () => {
    const input = automatic();
    const original = input.input.topicBrief.hook;
    const reworded = original.replace(/\?$/, '').split(' ').reverse().join(' ') + '?';
    const r = gateRig({ judge: (req) => req.options.openingDraft ? { candidates: [reworded] } : undefined });
    scriptLines(r, { s01: original });
    const p = await createAndRun(r, input);
    const l = await live(r, p.id);
    expect(l.storyboard.scenes[0]).toMatchObject({ dialogue: original, onScreenText: original });
    expect(calls(r, 'SCRIPT').filter((c) => c.options.openingJudge)).toHaveLength(0);
  });

  it.each([true, false])('repairs only the flagged ending and holds if it still leaves the question open (fixed: %s)', async (fixed) => {
    const rejected = '카피바라는 주로 풀을 먹어요.';
    const answer = '곁에 다른 동물이 있어도 대개 무심하거든요.';
    const r = gateRig({ judge: (req) => {
      if (req.options.storyJudge) return {
        issues: String(req.prompt).includes(answer) ? [] : [{ id: 's07', codes: ['STORY_ENDING_UNANSWERED'] }],
      };
    } });
    scriptLines(r, { s07: rejected }, { s02: '지나치게 긴 대사'.repeat(12), s07: fixed ? answer : rejected });
    const p = await createAndRun(r, automatic());
    const l = await live(r, p.id);
    expect(l.state, JSON.stringify(l.stateReasons)).toBe(fixed ? 'REVIEW_REQUIRED' : 'BLOCKED_POLICY');
    expect(judges(r, 'storyJudge')).toHaveLength(2);
    expect(judges(r, 'lineJudge').at(-1)?.options.lineJudge).toEqual(['s07']);
    expect(String(fills(r)[1]?.prompt)).toContain('s07: Use the supported ending point');
    expect(String(fills(r)[1]?.prompt)).not.toContain(rejected);
    if (fixed) {
      expect(l.storyboard.scenes.find((s: { sceneId: string }) => s.sceneId === 's07').dialogue).toBe(answer);
    } else {
      expect(l.stateReasons).toEqual(['EXPLAINER_SCRIPT:s07:STORY_ENDING_UNANSWERED']);
      expect(r.providers['mock-local']!.submits.every((c) => c.capability === 'SCRIPT')).toBe(true);
    }
  });

  it.each([
    { issues: [{ id: 's07', codes: ['새 지시문'] }] },
    { issues: [{ id: 's02', codes: ['STORY_ENDING_UNANSWERED'] }] },
    { issues: [{ id: 's07', codes: ['STORY_ENDING_UNANSWERED'], advice: 'use my text' }] },
  ])('stops before media when the judge output cannot be used', async (reply) => {
    const r = gateRig({ judge: (req) => req.options.storyJudge ? reply : undefined });
    const p = await createAndRun(r, automatic());
    const l = await live(r, p.id);
    expect([l.state, l.stateReasons]).toEqual(['FAILED', ['STORY_CHECK_UNAVAILABLE']]);
    expect(fills(r)).toHaveLength(1);
    expect(r.providers['mock-local']!.submits.every((c) => c.capability === 'SCRIPT')).toBe(true);
  });

  it('keeps a persistent semantic picture warning for review after the one repair', async () => {
    const r = gateRig({ judge: (req) => req.options.storyJudge ? {
      issues: [{ id: 's05', codes: ['STORY_VISUAL_MISMATCH'] }],
    } : undefined });
    const p = await createAndRun(r, automatic());
    const l = await live(r, p.id);
    expect(l.state, JSON.stringify(l.stateReasons)).toBe('REVIEW_REQUIRED');
    expect(fills(r)).toHaveLength(2);
    expect(judges(r, 'lineJudge').at(-1)?.options.lineJudge).toEqual(['s05']);
    expect(l.explainer.styleNotes).toContain('s05:STORY_VISUAL_MISMATCH');
  });

  it.each(['STORY_ENDING_UNANSWERED', 'STORY_OFF_TOPIC'])('confirms a negative ending verdict (%s) using just the approved answer and actual line', async (code) => {
    const valid = '곁에 다른 동물이 있어도 대개 무심하거든요.';
    const r = gateRig({ judge: (req) => {
      if (req.options.storyJudge) return { issues: [{ id: 's07', codes: [code] }] };
      if (req.options.endingJudge) {
        expect(req.localPrompt ?? req.prompt).toContain(valid);
        expect(req.localPrompt ?? req.prompt).not.toContain('visual');
        return { result: 'ANSWERS' };
      }
    } });
    scriptLines(r, { s07: valid });
    const p = await createAndRun(r, automatic());
    const l = await live(r, p.id);
    expect(l.state).toBe('REVIEW_REQUIRED');
    expect(l.storyboard.scenes.find((s: { sceneId: string }) => s.sceneId === 's07').dialogue).toBe(valid);
    expect(calls(r, 'SCRIPT').filter((c) => c.options.endingJudge).length).toBeGreaterThan(0);
  });

  it.each([true, false])('a second evidence check can catch a new claim the combined check missed (repaired: %s)', async (fixed) => {
    let checks = 0;
    const r = gateRig({ judge: (req) => {
      if (!req.options.lineEvidence) return undefined;
      checks++;
      return { claims: req.options.lineEvidence.map((id: string) => ({
        id, verdict: id === 's03' && (!fixed || checks === 1) ? 'NOT_IN_SOURCE' : 'SUPPORTED',
      })) };
    } });
    scriptLines(r, { s03: '풀과 수생식물을 둥글게 말아 먹어요.' }, fixed ? { s03: '풀과 물에서 자라는 식물을 먹어요.' } : undefined);
    const p = await createAndRun(r, automatic());
    const l = await live(r, p.id);
    expect(l.state, JSON.stringify(l.stateReasons)).toBe(fixed ? 'REVIEW_REQUIRED' : 'BLOCKED_POLICY');
    expect(fills(r)).toHaveLength(2);
    expect(judges(r, 'lineJudge').at(-1)?.options.lineJudge).toContain('s03');
    if (!fixed) expect(r.providers['mock-local']!.submits.every((c) => c.capability === 'SCRIPT')).toBe(true);
  });

  it('rejects a new spoken multiplier before a model can accept it and keeps supported counts', () => {
    const brief = automatic().input.topicBrief;
    const slot = explainerSkeleton(brief, 25)[1]!;
    const visual = 'A capybara in grass in a wide view';
    expect(numbersIn('두 배로 커져요')).toEqual(['2']);
    expect(numbersIn('두 배터리가 놓여 있어요')).toEqual([]);
    expect(beatIssues(slot, { narration: '몸집이 두 배로 커져요', visual }, brief)).toContain('NARRATION_NUMBER_NOT_IN_POINT');
    brief.beats[1].hint = '두 배로 커진다';
    expect(beatIssues(slot, { narration: '크기가 2배로 커져요', visual }, brief)).not.toContain('NARRATION_NUMBER_NOT_IN_POINT');
  });

  it('keeps adjacent views of one process in the same place and uses a subject-neutral camera plan', () => {
    const fill = {
      s01: { narration: '', visual: 'Clear rainbow above distant hills and a shower' },
      s02: { narration: '빛이 물방울에 닿아요', visual: 'Sunbeam entering a droplet above the hills' },
    };
    expect(shotVarietyIssues(fill, Object.keys(fill))).toEqual({});
    expect(shotVarietyIssues({ ...fill, s02: fill.s01 }, Object.keys(fill)).s02).toContain('VISUAL_REPEATS_SHOT');
    const science = { ...BRIEF, category: 'SCIENCE' as const, subject: undefined };
    const motion = motionPromptOf(shotForBrief(science, 3));
    expect(motion).toContain('beside the subject');
    expect(motion).toContain('contact points');
    expect(shotForBrief(science, 0).composition).toContain('opening question');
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

describe('explainer style: own words, shot variety, one hook, number spacing (2026-12-14 cat run)', () => {
  // The cat run's real script answer: narration = the brief hint, s05–s07 pictures with no place at all.
  const CAT = {
    s01: { narration: '', visual: 'dark room with a cat sitting and glowing eyes' },
    s02: { narration: '고양이의 야간 시력은 사람보다 우수하다', visual: 'cat looking at moonlight in a dark forest' },
    s03: { narration: '대신 낮 시간의 시력은 사람보다 열악하다', visual: 'bright sunny day with cat hiding behind a bush' },
    s04: { narration: '고양이의 눈에는 휘막이 있다', visual: 'close up of cat eyes with black vertical slit pupil' },
    s05: { narration: '얼굴의 움직이는 수염이 이동과 지각을 돕는다', visual: 'cat sniffing air with long whiskers twitching' },
    s06: { narration: '귀마다 근육 32 개가 있어 각각의 귀를 따로 움직인다', visual: 'cat turning ears independently in different directions' },
    s07: { narration: '인간의 귀에 너무 높은 소리도 들을 수 있다', visual: 'cat listening to high pitch sound waves in quiet air' },
  };
  const order = Object.keys(CAT);
  const cat = { ko: '고양이', en: 'cat' };
  const framing = (id: string) => shotOf(order.indexOf(id)).framing;

  it('flags a line that says the hint word for word, not one told in other words', () => {
    expect(copiesHint(CAT.s02.narration, '고양이의 야간 시력은 사람보다 우수하다')).toBe(true);
    expect(copiesHint('고양이의 야간 시력은 사람보다 우수해요', '고양이의 야간 시력은 사람보다 우수하다')).toBe(true);
    expect(copiesHint('밤이 되면 고양이 눈은 사람보다 잘 보여요', '고양이의 야간 시력은 사람보다 우수하다')).toBe(false);
    expect(copiesHint('그런데 낮에는 오히려 사람이 더 잘 봐요', '대신 낮 시간의 시력은 사람보다 열악하다')).toBe(false);
  });

  it('flags pictures without a place and repeated shots; close-ups need no place; varied pictures pass', () => {
    const issues = shotVarietyIssues(CAT, order, cat, framing);
    for (const id of ['s05', 's06', 's07']) expect(issues[id]).toContain('VISUAL_SETTING_MISSING');
    expect(issues.s02).toBeUndefined();
    expect(shotVarietyIssues({ a: { narration: '', visual: 'close up of cat eyes' } }, ['a'], cat, () => 'close-up')).toEqual({});
    const varied = {
      s01: { narration: '', visual: 'a cat on a dark windowsill at night with glowing eyes' },
      s02: { narration: 'x', visual: 'a cat walking through a moonlit forest' },
      s03: { narration: 'x', visual: 'a cat squinting in a sunny garden at noon' },
      s04: { narration: 'x', visual: 'a cat stretching on a wooden floor beside a sofa' },
      s05: { narration: 'x', visual: 'a cat sniffing flowers on a stone fence' },
      s06: { narration: 'x', visual: 'a cat sitting in tall grass at dusk turning its ears' },
      s07: { narration: 'x', visual: 'a cat on a snowy roof listening' },
    };
    expect(shotVarietyIssues(varied, order, cat, framing)).toEqual({});
    expect(shotVarietyIssues({ ...varied, s03: { narration: 'x', visual: 'a cat walking through a moonlit forest at night' } }, order, cat, framing).s03).toEqual(['VISUAL_REPEATS_SHOT']);
  });

  it('gives each beat its own framing and camera move, keeps the species line, and joins numbers to counters', () => {
    const prompts = order.map((_, i) => explainerImagePrompt('a cat on a rock', cat, shotOf(i)));
    expect(new Set(prompts).size).toBe(order.length);
    expect(prompts[0]).toContain('medium shot');
    expect(prompts[2]).toContain('close-up');
    expect(prompts.every((x) => x.includes('The main animal is clearly a cat'))).toBe(true);
    expect(new Set(order.map((_, i) => motionPromptOf(shotOf(i)))).size).toBeGreaterThan(3);
    expect(tidyNarration(CAT.s06.narration)).toBe('귀마다 근육 32개가 있어 각각의 귀를 따로 움직인다');
    expect(tidyNarration('8 km 너비, 99 %, 3 마리, 2026 년')).toBe('8km 너비, 99%, 3마리, 2026년');
    expect(tidyNarration('2 와 3')).toBe('2 와 3');
  });

  it('copied lines get one repair with a fixed sentence; a repair that breaks a line keeps the checked copy; style never blocks', async () => {
    const r = gateRig({ judge: (req) => {
      if (!req.options.lineJudge || n !== 2) return undefined;
      return { lines: req.options.lineJudge.map((id: string) => ({ id, fact: id === 's03' ? 'NOT_IN_SOURCE' : 'SUPPORTED', grammar: 'OK' })) };
    } });
    const SCENES = ['on a riverbank at dawn', 'in tall grass at noon', 'swimming in a pond', 'under a tree in the rain', 'on sand at dusk', 'on mossy rocks at night', 'among reeds in a marsh', 'in a forest burrow'];
    let n = 0;
    r.providers['mock-local']!.scriptOverride = (req) => {
      n += 1;
      return { beats: (req.options.explainerBeats as any[]).map((b, i) => ({
        beatId: b.beatId,
        // The style repair for s03 adds a new fact. Keep the earlier line and its verdict in review.
        narration: b.hook ? '' : n === 1 ? b.hint : b.beatId === 's02' ? '설치류 가운데 가장 큰 건 바로 카피바라예요' : b.beatId === 's03' ? '나무 열매도 잘 먹어요' : b.hint,
        visual: `A capybara ${SCENES[i]}`,
      })) };
    };
    const p = await createAndRun(r, backed());
    const l = await live(r, p.id);
    expect(l.state, JSON.stringify(l.stateReasons)).toBe('REVIEW_REQUIRED');
    const f = fills(r);
    expect(f).toHaveLength(2);
    expect(String(f[1]!.prompt)).toContain('Keep its supported nouns and verbs and all conditions.');
    const sb = l.storyboard.scenes;
    expect(sb[1].dialogue).toBe('설치류 가운데 가장 큰 건 바로 카피바라예요');
    expect(sb[2].dialogue).toBe(tidyNarration(BRIEF.beats[2].hint));
    expect(l.explainer.styleNotes).toEqual(expect.arrayContaining(['s03:NARRATION_COPIES_HINT']));
    expect(l.explainer.styleNotes.some((x: string) => x.startsWith('s02:'))).toBe(false);
    expect(l.explainer.lineChecks.at(-1).lines).toContainEqual({ sceneId: 's03', fact: 'NOT_IN_SOURCE', grammar: 'OK', discarded: true });
    const view = explainerView(await r.studio.inspect(DEMO.operator, p.id))!;
    expect(view.lines[2]).toMatchObject({ sceneId: 's03', text: tidyNarration(BRIEF.beats[2].hint), lineFact: 'SUPPORTED' });
  });
});
