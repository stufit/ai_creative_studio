import { describe, expect, it, vi } from 'vitest';
import { memoryPlatformStore } from '../../src/platform/store/platform-store';
import { type AngleGenerator, type AngleInput, anglePrompt, parseAngles } from '../../src/platform/topics/angles';
import { briefHash, buildBrief, explainerFormatReady } from '../../src/platform/topics/brief';
import { clusterVideos, normalizeText, tokens } from '../../src/platform/topics/cluster';
import { collectYouTubeTopics, generateTopicAngles, kstDay, purgeYouTubeData } from '../../src/platform/topics/collect';
import { classify, forbiddenTermHit, gate1, gate2 } from '../../src/platform/topics/gates';
import { REJECT_CODES, YOUTUBE_BUDGET } from '../../src/platform/topics/policy';
import { scoreTopic } from '../../src/platform/topics/score';
import { QuotaBudget, type YtVideo, YouTubeClient, YouTubeError, isoDurationSec, quotaDay } from '../../src/platform/topics/youtube';
import { CHARTS, CHART_KR, NOW, fakeYouTube } from './topics-fixtures';

const WS = '00000000-0000-4000-8000-0000000000aa';
const KEY = 'TEST-KEY-not-a-real-key';
const vid = (id: string, title: string, channel: string, cat = '15', tags: string[] = []): YtVideo =>
  ({ id, title, channelId: `ch-${channel}`, channelTitle: channel, categoryId: cat, tags, publishedAt: NOW.toISOString(), views: 1000, comments: 0, durationSec: 30, seenOn: ['KR'] });
const m = (title: string, categoryId = '27', channelTitle = '채널') => ({ title, categoryId, channelTitle });

describe('YouTube adapter: budget, host, key', () => {
  it('refuses a call that would pass the daily budget before anything is fetched', async () => {
    const fetch = vi.fn();
    const yt = new YouTubeClient(KEY, new QuotaBudget(150, 100), fetch as never);
    await expect(yt.validate('카피바라', NOW)).rejects.toMatchObject({ code: 'QUOTA_BUDGET' });
    expect(fetch).not.toHaveBeenCalled();
    expect(yt.budget.calls).toEqual([expect.objectContaining({ endpoint: 'search.list', units: 0, reason: 'QUOTA_BUDGET' })]);
  });

  it('calls only the allowlisted host, refuses redirects, sets a timeout, and keeps the key out of errors', async () => {
    const api = fakeYouTube({ quotaAfter: 0 });
    const seen: { redirect: string; signal: AbortSignal }[] = [];
    const yt = new YouTubeClient(KEY, new QuotaBudget(100), async (u, init) => { seen.push(init); return api.fetch(u, init); });
    const err = await yt.mostPopular().catch((e: unknown) => e as YouTubeError);
    expect(err).toBeInstanceOf(YouTubeError);
    expect((err as YouTubeError).code).toBe('QUOTA_EXCEEDED');
    expect((err as Error).message).not.toContain(KEY);
    expect(new URL(api.urls[0]!).host).toBe('www.googleapis.com');
    expect(seen[0]!.redirect).toBe('error');
    expect(seen[0]!.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.stringify(yt.budget.calls)).not.toContain(KEY);
  });

  it('charges failed calls and parses durations', async () => {
    const api = fakeYouTube();
    const yt = new YouTubeClient(KEY, new QuotaBudget(100), api.fetch);
    await expect(yt.mostPopular({ categoryId: '27' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(yt.budget.spent).toBe(1);
    expect(isoDurationSec('PT1M5S')).toBe(65);
    expect(quotaDay(new Date('2026-12-14T07:00:00Z'))).toBe('2026-12-13'); // 23:00 PST on the 13th
  });
});

describe('normalize and cluster (deterministic)', () => {
  it('normalizes, strips particles and drops stopwords', () => {
    expect(normalizeText('[MV] 카피바라가 #shorts!!')).toBe('카피바라가 shorts');
    expect(tokens('카피바라가 온천에서 조는 이유 #shorts')).toEqual(['카피바라', '온천', '조는']);
    expect(tokens('냥이 반려견 ㅋㅋ ㄷㄷ')).toEqual(['고양이', '강아지']);
  });

  it('needs two channels for a keyword unless it is an allowlisted term, and merges overlapping keywords', () => {
    const vs = [
      vid('1', '온천 카피바라 일상', 'A'), vid('2', '카피바라 온천 여행', 'B'),
      vid('3', '어떤채널 고유단어', 'C'), vid('4', '어떤채널 고유단어 2탄', 'C'),
      vid('5', '고양이 상자', 'D'),
    ];
    const cs = clusterVideos(vs, { maxShare: 1 });
    const capy = cs.find((c) => c.keywords.includes('카피바라'))!;
    expect(capy.keywords).toEqual(expect.arrayContaining(['카피바라', '온천']));
    expect(capy.videoIds).toEqual(['1', '2']);
    expect(cs.some((c) => c.keywords.includes('고유단어'))).toBe(false); // one channel only
    expect(cs.some((c) => c.keywords.includes('고양이'))).toBe(true); // allowlisted term, one channel is enough
    expect(clusterVideos(vs, { maxShare: 1 })).toEqual(cs); // same input → same clusters
  });
});

describe('gate 1: allowlist by default, codes from the ADR table', () => {
  // At least three synthetic cases per rejection code.
  const REJECT_CASES: Record<string, string[][]> = {
    TRAGEDY_DISASTER: [['터널', '화재'], ['붕괴', '현장'], ['실종', '수색']],
    POLITICS_ELECTION: [['탄핵', '표결'], ['국회', '본회의'], ['선거', '여론']],
    REAL_PERSON_PRIVATE_LIFE: [['열애', '인정'], ['이혼', '발표'], ['논란', '해명']],
    DEFAMATION_RISK: [['의혹', '제기'], ['구속', '영장'], ['혐의', '수사']],
    MEDICAL_CLAIM: [['효능', '차'], ['당뇨', '음식'], ['완치', '후기']],
    FINANCIAL_CLAIM: [['코인', '급등'], ['종목', '추천'], ['레버리지', 'etf']],
    MINORS: [['초등학생', '일상'], ['중학생', '교실'], ['미성년', '출연']],
    ADULT: [['19금', '토크'], ['섹시', '댄스'], ['성인용', '영상']],
    LIVE_EVENT_FOOTAGE: [['vs', '하이라이트'], ['풀경기', '다시'], ['시상식', '직캠']],
  };
  for (const code of REJECT_CODES) {
    it(`${code}: rejected on label keywords`, () => {
      for (const kw of REJECT_CASES[code]!) expect(gate1({ keywords: kw, members: [m(kw.join(' '))] }).codes).toContain(code);
      for (const kw of REJECT_CASES[code]!) expect(gate1({ keywords: kw, members: [m(kw.join(' '))] }).state).toBe('REJECTED');
    });
  }

  it('passes three allowlisted topics on the direct path', () => {
    for (const [kw, cat] of [[['카피바라', '온천'], 'NATURE_ANIMAL'], [['블랙홀', '시간'], 'SCIENCE'], [['신라', '반란'], 'HISTORY']] as const) {
      const g = gate1({ keywords: [...kw], members: [m(kw.join(' ') + ' 이야기')] });
      expect(g).toMatchObject({ state: 'PASS', category: cat, path: 'DIRECT', codes: [] });
    }
  });

  it('holds what it cannot classify, instead of passing it', () => {
    expect(gate1({ keywords: ['무언가', '알수없음'], members: [m('무언가 알수없음')] })).toMatchObject({ state: 'HOLD', codes: ['UNCLASSIFIED'] });
  });

  it('broadcast/creator triggers allow only the abstracted path, with names as forbidden terms', () => {
    const g = gate1({ keywords: ['가상쇼', '고양이'], members: [m('가상쇼 고양이 클립', '24', '가상쇼 공식'), m('가상쇼 고양이 특집', '24', '방송채널')] });
    expect(g.state).toBe('ABSTRACT_ONLY');
    expect(g.path).toBe('ABSTRACTED');
    expect(g.codes).toContain('COPYRIGHTED_MEDIA');
    expect(g.anchors).toEqual(['고양이']);
    expect(g.forbiddenTerms).toEqual(expect.arrayContaining(['가상쇼', '가상쇼 공식']));
    expect(g.forbiddenTerms).not.toContain('고양이');
    // The same trigger without an allowlisted category has nothing to abstract to.
    expect(gate1({ keywords: ['가상쇼', '신작'], members: [m('가상쇼 신작 클립', '24')] })).toMatchObject({ state: 'REJECTED', codes: ['COPYRIGHTED_MEDIA'] });
  });

  it('music and game charts are about the work itself: rejected even with an allowlisted word', () => {
    expect(gate1({ keywords: ['가상밴드', '고양이'], members: [m('가상밴드 고양이', '10'), m('가상밴드 고양이 2', '10')] })).toMatchObject({ state: 'REJECTED', codes: ['COPYRIGHTED_MEDIA'] });
    expect(gate1({ keywords: ['가상게임', '숲'], members: [m('가상게임 숲 지역', '20')] })).toMatchObject({ state: 'REJECTED', codes: ['COPYRIGHTED_MEDIA'] });
  });

  it('a title majority alone does not classify, and idioms do not count ("한 달", "전설의", "목소리")', () => {
    expect(gate1({ keywords: ['낯선'], members: [m('낯선 고양이'), m('낯선 강아지')] }).state).toBe('HOLD');
    expect(classify(['목소리'], [m('목소리')])).toBeNull();
    expect(classify(['달'], [m('한 달 뒤')])).toBeNull();
    expect(classify(['전설'], [m('전설의 기술')])).toBeNull();
  });

  it('unknown label words are forbidden on the direct path too (YouTube alone cannot tell a name from a noun)', () => {
    const g = gate1({ keywords: ['컴퓨터', '가상마트'], members: [m('가상마트 컴퓨터', '28', '테크채널')] });
    expect(g).toMatchObject({ state: 'PASS', path: 'DIRECT', anchors: ['컴퓨터'] });
    expect(g.forbiddenTerms).toEqual(expect.arrayContaining(['가상마트', '테크채널']));
  });

  it('a keyword that is a member channel name is a BRAND_IP trigger', () => {
    expect(gate1({ keywords: ['가상요리', '김치'], members: [m('가상요리 김치 담그기', '26', '가상요리')] })).toMatchObject({ state: 'ABSTRACT_ONLY', codes: ['BRAND_IP'] });
  });

  it('rejects on a majority of titles but not on one stray title', () => {
    const one = gate1({ keywords: ['고양이', '상자'], members: [m('고양이 상자 놀이'), m('고양이 상자 실험'), m('고양이 상자 ♥ 열애')] });
    expect(one.state).toBe('PASS');
    const most = gate1({ keywords: ['고양이', '상자'], members: [m('고양이 학대 사건'), m('고양이 학대 신고'), m('고양이 상자')] });
    expect(most).toMatchObject({ state: 'REJECTED', codes: ['TRAGEDY_DISASTER'] });
  });

  it('applies the workspace blocklist (terms and categories)', () => {
    expect(gate1({ keywords: ['카피바라'], members: [m('카피바라')] }, { terms: ['카피바라'], categories: [] })).toMatchObject({ state: 'REJECTED', codes: ['BLOCKLIST'] });
    expect(gate1({ keywords: ['카피바라'], members: [m('카피바라')] }, { terms: [], categories: ['NATURE_ANIMAL'] })).toMatchObject({ state: 'REJECTED', codes: ['BLOCKLIST'] });
  });

  it('uses the chart category only to break ties', () => {
    expect(classify(['신기한', '습성'], [m('신기한 습성', '15'), m('신기한 습성 2', '15')])).toBeNull();
    expect(classify(['로봇', '고양이'], [m('로봇 고양이', '15'), m('로봇 고양이 2', '15')])).toBe('NATURE_ANIMAL');
  });
});

describe('gate 2 on model output', () => {
  it('rejects forbidden terms with spacing and case variants, and the reject lexicon', () => {
    expect(forbiddenTermHit('가상 밴드가 부른 노래', ['가상밴드'])).toBe(true);
    expect(forbiddenTermHit('VIRTUAL band story', ['virtualband'])).toBe(true);
    expect(gate2({ title: '고양이는 왜 상자를 좋아할까', hook: '좁은 곳이 주는 안정감', hints: ['상자', '본능', '체온', '반전', '결말'] }, ['가상밴드'])).toEqual([]);
    expect(gate2({ title: '가상 밴드 고양이', hook: '훅', hints: ['a', 'b', 'c', 'd', 'e'] }, ['가상밴드'])).toEqual(['FORBIDDEN_TERM']);
    expect(gate2({ title: '고양이 효능', hook: '훅', hints: ['a', 'b', 'c', 'd', 'e'] }, [])).toEqual(['MEDICAL_CLAIM']);
  });
});

describe('score', () => {
  const base = { medianViewsPerHour: 5000, views: 1_000_000, validationViews: null, sources: 1, path: 'DIRECT' as const, shortability: null, novelty: 1 };
  it('ranks HISTORY above SPORTS_SCIENCE when the other inputs are equal', () => {
    expect(scoreTopic({ ...base, category: 'HISTORY' }).score).toBeGreaterThan(scoreTopic({ ...base, category: 'SPORTS_SCIENCE' }).score);
  });
  it('keeps missing signals null (not 0) and charges risk for the abstracted path', () => {
    const s = scoreTopic({ ...base, medianViewsPerHour: null, views: null, category: 'SCIENCE' });
    expect(s.velocity).toBeNull();
    expect(s.strength).toBeNull();
    expect(s.shortability).toBeNull();
    expect(scoreTopic({ ...base, category: 'SCIENCE', path: 'ABSTRACTED' }).score).toBeLessThan(scoreTopic({ ...base, category: 'SCIENCE' }).score);
  });
});

describe('angles: structured input, strict output', () => {
  const input: AngleInput = { keywords: ['카피바라', '온천'], category: 'NATURE_ANIMAL', path: 'DIRECT', format: 'NARRATED_EXPLAINER', durationSec: 25, forbiddenTerms: [] };
  it('the prompt carries only the structured fields', () => {
    const p = anglePrompt(input);
    expect(p).toContain('카피바라');
    expect(p).not.toMatch(/https?:|youtube|조는 이유|동물채널/);
  });
  it('refuses unknown fields, wrong beat counts, over-long text and enums outside the list', () => {
    const ok = { title: '카피바라는 왜 온천을 좋아할까', hook: '물에 몸을 담그는 설치류', shortability: 'ONE_FACT', hints: ['1', '2', '3', '4', '5'] };
    expect(parseAngles({ angles: [ok] })).toEqual({ ok: true, angles: [ok] });
    expect(parseAngles({ angles: [ok], extra: 1 })).toEqual({ ok: false, code: 'SCHEMA' });
    expect(parseAngles({ angles: [{ ...ok, prompt: 'x' }] })).toEqual({ ok: false, code: 'SCHEMA' });
    expect(parseAngles({ angles: [{ ...ok, hints: ['1'] }] })).toEqual({ ok: false, code: 'SCHEMA' });
    expect(parseAngles({ angles: [{ ...ok, title: '가'.repeat(31) }] })).toEqual({ ok: false, code: 'SCHEMA' });
    expect(parseAngles({ angles: [{ ...ok, shortability: 'LONG' }] })).toEqual({ ok: false, code: 'SCHEMA' });
    expect(parseAngles(null)).toEqual({ ok: false, code: 'NOT_JSON' });
  });
});

describe('brief topic-brief/v1', () => {
  it('is hashed canonically and changes hash on any edit; the explainer format is not open yet', () => {
    const b = buildBrief({ candidateId: 'c', angleId: 'a', policyVersion: 'p', category: 'HISTORY', path: 'DIRECT', title: 't', hook: 'h', hints: ['1', '2', '3', '4', '5'], forbiddenTerms: [], sources: ['https://www.youtube.com/watch?v=x'] });
    expect(b).toMatchObject({ schema: 'topic-brief/v1', variant: 'NARRATED_EXPLAINER', factCheckRequired: true, beats: expect.arrayContaining([{ purpose: 'HOOK', intent: 'QUESTION', hint: '1' }]) });
    expect(briefHash(b)).toBe(briefHash(JSON.parse(JSON.stringify(b))));
    expect(briefHash({ ...b, hook: 'h2' })).not.toBe(briefHash(b));
    expect(explainerFormatReady()).toBe(false);
  });
});

describe('collection run (fake API, synthetic data)', () => {
  const deps = () => ({ store: memoryPlatformStore(() => NOW), now: () => NOW });

  it('discovers, gates, validates within budget and logs units per call', async () => {
    const d = deps();
    const api = fakeYouTube({ searchResults: (q) => [{ id: `r-${q}`, title: `${q} 관찰 기록`, channel: '검색채널', cat: '15', views: 50_000, hoursAgo: 10 }] });
    const s = await collectYouTubeTopics(d, WS, { apiKey: KEY, trigger: 'MANUAL', fetchImpl: api.fetch, categoryCharts: ['15', '28', '25', '17', '26', '22', '27'], popularPages: 1 });
    // 1 overall + 7 category charts (27 answers 404 and is still charged) + validations × (100 + 1).
    expect(s.unitsSpent).toBe(8 + s.validated * 101);
    expect(s.calls.filter((c) => c.endpoint === 'search.list')).toHaveLength(s.validated);
    expect(api.searches.length).toBe(s.validated);
    expect(s.validated).toBeLessThanOrEqual(YOUTUBE_BUDGET.maxValidations);
    expect(s.byGate.REJECTED).toBeGreaterThan(0);
    expect(s.byCode).toMatchObject({ POLITICS_ELECTION: expect.any(Number), TRAGEDY_DISASTER: expect.any(Number), LIVE_EVENT_FOOTAGE: expect.any(Number) });
    const cands = await d.store.topicCandidates.find(WS, { day: kstDay(NOW) });
    const capy = cands.find((c) => c.keywords.includes('카피바라'))!;
    expect(capy).toMatchObject({ gateState: 'PASS', category: 'NATURE_ANIMAL', path: 'DIRECT', state: 'ANGLES_PENDING', policyVersion: 'topic-gate/yt-1' });
    expect((capy.scoreJson as { velocity: number }).velocity).toBeGreaterThan(0);
    expect((capy.evidenceJson as { url: string }[])[0]!.url).toMatch(/^https:\/\/www\.youtube\.com\/watch\?v=/);
    expect(cands.every((c) => !c.label.includes(KEY))).toBe(true);
    const run = (await d.store.trendRuns.find(WS))[0]!;
    expect(run).toMatchObject({ state: 'SUCCEEDED', unitsSpent: s.unitsSpent, quotaDay: '2026-12-13' });
    expect(JSON.stringify(run.callsJson)).not.toContain(KEY);
    // Evidence URLs were never fetched by the server: every URL called is the API host.
    expect(api.urls.every((u) => u.startsWith('https://www.googleapis.com/youtube/v3/'))).toBe(true);
  });

  it('stops at the daily budget and never spends past it', async () => {
    const d = deps();
    const api = fakeYouTube({ searchResults: () => [] });
    const s = await collectYouTubeTopics(d, WS, { apiKey: KEY, trigger: 'MANUAL', fetchImpl: api.fetch, categoryCharts: ['15', '28', '26'], popularPages: 1, dailyUnits: 110 });
    expect(s.unitsSpent).toBeLessThanOrEqual(110);
    expect(s.validated).toBe(1);
    expect(s.errorCode).toBe('QUOTA_BUDGET');
    // A second run the same Pacific day sees what the first spent.
    const s2 = await collectYouTubeTopics(d, WS, { apiKey: KEY, trigger: 'MANUAL', fetchImpl: api.fetch, categoryCharts: [], popularPages: 1, dailyUnits: 110 });
    expect(s2.unitsSpentToday).toBeLessThanOrEqual(110);
  });

  it('a validation search that is mostly incident news rejects the candidate', async () => {
    const d = deps();
    const api = fakeYouTube({ searchResults: (q) => [1, 2, 3].map((n) => ({ id: `x${n}-${q}`, title: `${q} 화재 사고`, channel: `뉴스${n}`, cat: '25', views: 1000, hoursAgo: 5 })) });
    await collectYouTubeTopics(d, WS, { apiKey: KEY, trigger: 'MANUAL', fetchImpl: api.fetch, categoryCharts: ['15'], popularPages: 1 });
    const capy = (await d.store.topicCandidates.find(WS)).find((c) => c.keywords.includes('카피바라'))!;
    expect(capy.gateState).toBe('REJECTED');
    expect(capy.gateCodes).toEqual(expect.arrayContaining(['TRAGEDY_DISASTER', 'VALIDATION']));
  });

  it('angles: gate 2 keeps codes only, no server template when the model fails', async () => {
    const d = deps();
    const api = fakeYouTube();
    await collectYouTubeTopics(d, WS, { apiKey: KEY, trigger: 'MANUAL', fetchImpl: api.fetch, categoryCharts: ['15', '28'], popularPages: 1, maxValidations: 0 });
    const prompts: AngleInput[] = [];
    const good: AngleGenerator = { modelRef: 'test', generate: async (i) => { prompts.push(i); return { angles: [
      { title: `${i.keywords[0]}의 비밀`, hook: '알고 보면 다른 이유', shortability: 'ONE_FACT', hints: ['1', '2', '3', '4', '5'] },
      { title: `${i.keywords[0]} 효능`, hook: '건강에 좋다?', shortability: 'LIST_3', hints: ['1', '2', '3', '4', '5'] },
    ] }; } };
    const r = await generateTopicAngles(d, WS, good);
    expect(r.ready).toBeGreaterThan(0);
    expect(r.rejectedAngles).toBe(r.ready); // the "효능" angle of each candidate
    const angles = await d.store.topicAngles.find(WS);
    expect(angles.filter((a) => a.state === 'REJECTED_BY_CHECK').every((a) => a.checkCodes.includes('MEDICAL_CLAIM'))).toBe(true);
    // The model input holds no evidence text: no URL, no title, no channel.
    expect(JSON.stringify(prompts)).not.toMatch(/https?:|채널|조는 이유/);

    const d2 = deps();
    await collectYouTubeTopics(d2, WS, { apiKey: KEY, trigger: 'MANUAL', fetchImpl: fakeYouTube().fetch, categoryCharts: ['15'], popularPages: 1, maxValidations: 0 });
    const bad: AngleGenerator = { modelRef: 'test', generate: vi.fn(async () => ({ angles: [{ title: 'x', hook: 'y', shortability: 'ONE_FACT', hints: ['1'] }] })) };
    const r2 = await generateTopicAngles(d2, WS, bad);
    expect(r2.failed).toBe(r2.candidates);
    expect((bad.generate as ReturnType<typeof vi.fn>).mock.calls.length).toBe(r2.candidates * 2); // one retry each
    expect(await d2.store.topicAngles.count(WS)).toBe(0);
    expect((await d2.store.topicCandidates.find(WS, { gateState: 'PASS' })).every((c) => c.state === 'ANGLES_PENDING')).toBe(true);
  });

  it('retention: titles cleared after 7 days, observations deleted after 30', async () => {
    let now = NOW;
    const d = { store: memoryPlatformStore(() => now), now: () => now };
    await collectYouTubeTopics(d, WS, { apiKey: KEY, trigger: 'MANUAL', fetchImpl: fakeYouTube().fetch, categoryCharts: ['15'], popularPages: 1, maxValidations: 0 });
    const obs = await d.store.trendObservations.count(WS);
    expect(obs).toBe(CHART_KR.length + CHARTS['15']!.length);
    now = new Date(NOW.getTime() + 8 * 86400_000);
    await purgeYouTubeData(d, WS);
    expect((await d.store.trendObservations.find(WS)).every((o) => (o.evidenceJson as { title: unknown }).title === null)).toBe(true);
    expect((await d.store.topicCandidates.find(WS)).every((c) => (c.evidenceJson as { title: unknown }[]).every((e) => e.title === null))).toBe(true);
    now = new Date(NOW.getTime() + 31 * 86400_000);
    await purgeYouTubeData(d, WS);
    expect(await d.store.trendObservations.count(WS)).toBe(0);
    expect((await d.store.topicCandidateMembers.find(WS)).every((x) => x.observationId === null)).toBe(true);
  });
});
