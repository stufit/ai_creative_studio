import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AngleGenerator } from '../../src/platform/topics/angles';
import { countsTowardCap, subjectFor } from '../../src/platform/topics/claim';
import { DAILY, dailyGenerations } from '../../src/platform/topics/policy';
import { collectYouTubeTopics, generateTopicAngles } from '../../src/platform/topics/collect';
import { fakeYouTube } from './topics-fixtures';
import { platformApp } from './helpers';

/**
 * Inbox → explainer hand-off (POST /v1/topic-briefs/:id/claim): the approved inbox brief becomes a NARRATED_EXPLAINER
 * project only with sources whose excerpts back every factual beat; otherwise nothing is created and the brief waits.
 */
describe('topic brief claim → narrated explainer', () => {
  let t: Awaited<ReturnType<typeof platformApp>>;
  let op: string, viewer: string;
  let briefId: string;
  const SRC = 'https://ko.wikipedia.org/wiki/%EC%B9%B4%ED%94%BC%EB%B0%94%EB%9D%BC';
  const beats = (ending = '온순해서 다른 동물과 잘 지낸다') => [
    { purpose: 'HOOK', intent: 'QUESTION', hint: '새가 앉아도 태평한 카피바라' },
    { purpose: 'FACT', intent: 'CONTEXT', hint: '카피바라는 현존하는 가장 큰 설치류다', sourceRefs: [1] },
    { purpose: 'FACT', intent: 'DETAIL', hint: '풀과 수생식물을 먹는 초식동물이다', sourceRefs: [1] },
    { purpose: 'FACT', intent: 'DETAIL', hint: '보통 10~20마리가 무리를 지어 산다', sourceRefs: [1] },
    { purpose: 'TWIST', intent: 'REVERSAL', hint: '물속에서 5분까지 숨을 참는다', sourceRefs: [1] },
    { purpose: 'ENDING', intent: 'PAYOFF', hint: ending, sourceRefs: [1] },
  ];
  const excerpt = '카피바라는 현존하는 가장 큰 설치류이다. 풀과 수생식물을 먹는 초식동물이다. 보통 10~20마리가 무리를 이룬다. 물속에서 5분까지 숨을 참을 수 있다. 온순하여 다른 동물과 잘 지낸다.';
  const good = { title: '카피바라는 왜 모두와 친할까', hook: '카피바라는 왜 모두와 친할까?', beats: beats(), sources: [{ url: SRC, title: '카피바라 - 위키백과', excerpt }] };
  const claim = (body: unknown, who = op) => t.http().post(`/v1/topic-briefs/${briefId}/claim`).set('Cookie', who).send(body as object);

  beforeAll(async () => {
    t = await platformApp();
    [op, viewer] = await Promise.all([t.login('operator@demo.local'), t.login('viewer@demo.local')]);
    const deps = { store: t.ctx.store, now: t.ctx.now };
    await collectYouTubeTopics(deps, 'ws_demo', { apiKey: 'k', trigger: 'MANUAL', fetchImpl: fakeYouTube({ searchResults: () => [] }).fetch, categoryCharts: ['15', '28'], popularPages: 1 });
    const gen: AngleGenerator = { modelRef: 'test', generate: async (i) => ({ angles: [
      { title: `${i.keywords[0]} 이야기`, hook: '알고 보면 다른 이유', shortability: 'ONE_FACT', hints: ['힌트1', '힌트2', '힌트3', '힌트4', '힌트5'] },
    ] }) };
    await generateTopicAngles(deps, 'ws_demo', gen);
    const items = (await t.http().get('/v1/topics').set('Cookie', viewer)).body.items as { id: string; label: string; version: number; angles: { id: string }[] }[];
    const c = items.find((i) => i.label.split(' · ')[0] === '카피바라')!;
    const ok = await t.http().post(`/v1/topics/${c.id}/approve`).set('Cookie', op).send({ angleId: c.angles[0]!.id, version: c.version });
    expect(ok.status).toBe(200);
    expect(ok.body.brief.handoffState).toBe('READY_FOR_FORMAT');
    briefId = ok.body.brief.id;
  });
  afterAll(async () => { await t?.app.close(); });

  it('maps inbox labels to a picture subject', () => {
    expect(subjectFor('펭귄')).toEqual({ ko: '펭귄', en: 'penguin' });
    expect(subjectFor('나무 · 판다')).toEqual({ ko: '판다', en: 'panda' });
    expect(subjectFor('컴퓨터')).toBeUndefined();
  });

  it('refuses the model angle as it is: five beats, no excerpt behind any claim; nothing is created', async () => {
    const before = (await t.ctx.store.conceptDrafts.find('ws_demo', {})).length;
    const r = await claim({ sources: [{ url: SRC, title: '카피바라 - 위키백과' }] });
    expect(r.status).toBe(422);
    expect(r.body.reason, JSON.stringify(r.body)).toBe('FACT_SOURCES_INSUFFICIENT');
    const codes = (r.body.issues as { message: string }[]).map((i) => i.message);
    expect(codes).toEqual(expect.arrayContaining(['BRIEF_BEAT_COUNT:5', 'BRIEF_FACT_WITHOUT_SOURCE:2']));
    expect((await t.ctx.store.conceptDrafts.find('ws_demo', {})).length).toBe(before);
    expect((await t.ctx.store.topicBriefs.get('ws_demo', briefId))!.handoffState).toBe('READY_FOR_FORMAT');
  });

  it('refuses beats whose numbers or superlatives are not in the cited excerpt, or that cite a source without one', async () => {
    const wrong = beats();
    wrong[4] = { ...wrong[4]!, hint: '물속에서 15분까지 숨을 참는다' };
    wrong[2] = { ...wrong[2]!, hint: '세계에서 가장 빠른 초식동물이다' };
    const r = await claim({ ...good, beats: wrong, sources: [{ url: SRC, title: 't', excerpt: excerpt.replace('가장 큰', '큰') }] });
    expect(r.status).toBe(422);
    const codes = (r.body.issues as { message: string }[]).map((i) => i.message);
    expect(codes).toEqual(expect.arrayContaining(['FACT_SOURCE:CLAIM_NUMBER_NOT_IN_SOURCE:s05:15', 'FACT_SOURCE:CLAIM_SUPERLATIVE_NOT_IN_SOURCE:s03']));
    const noExcerpt = await claim({ ...good, sources: [{ url: SRC, title: 't' }] });
    expect((noExcerpt.body.issues as { message: string }[]).map((i) => i.message)).toContain('FACT_SOURCE:CLAIM_WITHOUT_EXCERPT:s02');
    expect((await claim({ ...good, subject: { ko: '펭귄', en: 'penguin' } })).body.issues.map((i: { message: string }) => i.message)).toContain('FACT_SOURCE:SUBJECT_NOT_IN_SOURCES');
  });

  it('rejects discovery metric URLs even when a claim supplies a plausible excerpt', async () => {
    for (const url of ['https://trends.google.com/trending?geo=KR', 'https://wikimedia.org/api/rest_v1/metrics/pageviews/top/ko.wikipedia/all-access/2026/12/13']) {
      const r = await claim({ ...good, sources: [{ ...good.sources[0]!, url }] });
      expect(r.status).toBe(422);
      expect(r.body.reason).toBe('FACT_SOURCES_INSUFFICIENT');
      expect(r.body.issues).toContainEqual({ path: 'topicBrief.factCheckSources.0.url', message: 'FACT_SOURCE:DISCOVERY_METRICS' });
    }
    expect((await t.ctx.store.topicBriefs.get('ws_demo', briefId))!.handoffState).toBe('READY_FOR_FORMAT');
  });

  it('viewer cannot claim; a backed claim creates and starts the project and consumes the brief once', async () => {
    expect((await claim(good, viewer)).status).toBe(403);
    const r = await claim(good);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const row = (await t.ctx.store.topicBriefs.get('ws_demo', briefId))!;
    expect(row).toMatchObject({ handoffState: 'CONSUMED', projectId: r.body.projectId });
    const p = await t.studio.getProject({ userId: 'user_operator', workspaceId: 'ws_demo' }, r.body.projectId);
    expect(p.request).toMatchObject({ purpose: 'ENTERTAINMENT', format: 'WHAT_IF', durationSec: 25 });
    const brief = p.request.input.topicBrief!;
    expect(brief).toMatchObject({ inboxBriefId: briefId, inboxBriefHash: row.briefHash, subject: { ko: '카피바라', en: 'capybara' }, category: 'NATURE_ANIMAL', angle: '카피바라 이야기' });
    expect(brief.factCheckSources[0]!.excerpt).toBe(excerpt);
    const again = await claim(good);
    expect(again.status).toBe(409);
    expect(again.body.reason).toBe('ALREADY_CONSUMED');
  });

  it('keeps the daily generation cap at 2 unless a test stack sets a positive ACS_TOPIC_DAILY_GENERATIONS', () => {
    expect(DAILY.generations).toBe(2);
    expect(dailyGenerations({})).toBe(2);
    expect(dailyGenerations({ ACS_TOPIC_DAILY_GENERATIONS: '3' })).toBe(3);
    for (const v of ['0', '-1', '2.5', 'many', '']) expect(dailyGenerations({ ACS_TOPIC_DAILY_GENERATIONS: v })).toBe(2);
  });

  it('does not count a claim whose project failed or was blocked before any picture or clip job (owner decision 2026-12-14)', () => {
    const textOnly = [{ capability: 'SCRIPT' }, { capability: 'SCRIPT' }, { capability: 'TTS' }, { capability: 'STT' }, { capability: 'QUALITY_CHECK' }];
    // The real stops of 2026-12-14: 호랑이 FAILED on the line judge, 판다 BLOCKED on an over-long line, both before media.
    expect(countsTowardCap({ project: { state: 'FAILED' }, jobs: textOnly })).toBe(false);
    expect(countsTowardCap({ project: { state: 'BLOCKED_POLICY' }, jobs: textOnly.slice(0, 2) })).toBe(false);
    expect(countsTowardCap({ project: { state: 'BLOCKED_BUDGET' }, jobs: [] })).toBe(false);
  });

  it('still counts a claim that reached media generation, is still running, or was canceled', () => {
    for (const capability of ['IMAGE_GENERATE', 'IMAGE_TO_VIDEO', 'IMAGE_EDIT', 'MOTION_TRANSFER']) {
      expect(countsTowardCap({ project: { state: 'FAILED' }, jobs: [{ capability: 'SCRIPT' }, { capability }] })).toBe(true);
      expect(countsTowardCap({ project: { state: 'BLOCKED_POLICY' }, jobs: [{ capability }] })).toBe(true);
    }
    for (const state of ['VALIDATING', 'GENERATING', 'REVIEW_REQUIRED', 'APPROVED', 'CANCELED']) expect(countsTowardCap({ project: { state }, jobs: [] })).toBe(true);
  });
});
