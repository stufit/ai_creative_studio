import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AngleGenerator } from '../../src/platform/topics/angles';
import { collectYouTubeTopics, generateTopicAngles } from '../../src/platform/topics/collect';
import { fakeYouTube } from './topics-fixtures';
import { platformApp } from './helpers';

/** W17 topic inbox API (ADR-0014 §10) on the in-memory platform with synthetic YouTube data. */
describe('topic inbox API', () => {
  let t: Awaited<ReturnType<typeof platformApp>>;
  let op: string, owner: string, viewer: string;
  type Item = { id: string; label: string; path: string; state: string; version: number; gateState: string; angles: { id: string; state: string }[] };
  const items = async (tab = 'today'): Promise<Item[]> => (await t.http().get(`/v1/topics?tab=${tab}`).set('Cookie', viewer)).body.items;
  const byLabel = async (label: string) => (await items()).find((i) => i.label === label || i.label.startsWith(`${label} · `))!;
  const approve = (who: string, c: Item, extra: Record<string, unknown> = {}) =>
    t.http().post(`/v1/topics/${c.id}/approve`).set('Cookie', who).send({ angleId: c.angles[0]!.id, version: c.version, ...extra });

  beforeAll(async () => {
    t = await platformApp();
    [op, owner, viewer] = await Promise.all([t.login('operator@demo.local'), t.login('owner@demo.local'), t.login('viewer@demo.local')]);
    const deps = { store: t.ctx.store, now: t.ctx.now };
    await collectYouTubeTopics(deps, 'ws_demo', { apiKey: 'k', trigger: 'MANUAL', fetchImpl: fakeYouTube({ searchResults: () => [] }).fetch, categoryCharts: ['15', '28', '25', '17', '26', '22', '24'], popularPages: 1 });
    const gen: AngleGenerator = { modelRef: 'test', generate: async (i) => ({ angles: [
      { title: `${i.keywords[0]} 이야기`, hook: '알고 보면 다른 이유', shortability: 'ONE_FACT', hints: ['1', '2', '3', '4', '5'] },
      { title: `${i.keywords[0]} 두 번째`, hook: '또 다른 이유', shortability: 'LIST_3', hints: ['1', '2', '3', '4', '5'] },
    ] }) };
    await generateTopicAngles(deps, 'ws_demo', gen);
  });
  afterAll(async () => { await t?.app.close(); });

  it('lists today\'s gated candidates for any member; rejected tab gives counts by code and never adult labels', async () => {
    const list = await t.http().get('/v1/topics').set('Cookie', viewer);
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ formatReady: true, limits: { inbox: 10, approvals: 3, generations: 2 }, policyVersion: 'topic-gate/yt-1' });
    const labels = list.body.items.map((i: Item) => i.label.split(' · ')[0]);
    expect(labels).toEqual(expect.arrayContaining(['카피바라', '블랙홀', '붕어빵', '펭귄']));
    expect(list.body.items.every((i: Item) => ['PASS', 'ABSTRACT_ONLY'].includes(i.gateState))).toBe(true);
    expect(list.body.items.find((i: Item) => i.label === '펭귄').path).toBe('ABSTRACTED');
    const rej = await t.http().get('/v1/topics?tab=rejected').set('Cookie', viewer);
    expect(rej.body.byCode).toMatchObject({ POLITICS_ELECTION: expect.any(Number), TRAGEDY_DISASTER: expect.any(Number) });
    expect(rej.body.items.every((x: { codes: string[] }) => !x.codes.includes('ADULT'))).toBe(true);
    expect((await t.http().get('/v1/topics?tab=nope').set('Cookie', viewer)).status).toBe(422);
  });

  it('approve: viewer 403, brief frozen with hash and READY_FOR_FORMAT hand-off (the explainer format is open), second approve 409', async () => {
    const c = await byLabel('카피바라');
    expect((await approve(viewer, c)).status).toBe(403);
    expect((await approve(op, c, { voiceProfileId: 'missing-voice' })).status).toBe(422);
    const r = await approve(op, c, { voiceProfileId: 'sohee' });
    expect(r.status).toBe(200);
    expect(r.body.brief.brief.voiceProfileId).toBe('sohee');
    expect(r.body.brief).toMatchObject({ schema: 'topic-brief/v1', handoffState: 'READY_FOR_FORMAT', consumer: 'ENTERTAINMENT/WHAT_IF/NARRATED_EXPLAINER' });
    expect(r.body.brief.briefHash).toMatch(/^[0-9a-f]{64}$/);
    expect(r.body.brief.brief).toMatchObject({ category: 'NATURE_ANIMAL', path: 'DIRECT', durationSec: 25, beats: expect.any(Array) });
    expect(r.body.brief.brief.factCheckSources).toEqual([]);
    expect(r.body.brief.brief.discoverySources[0]).toMatch(/^https:\/\/www\.youtube\.com\/watch/);
    const again = await approve(op, { ...c, version: c.version + 1 });
    expect(again.status).toBe(409);
    const detail = await t.http().get(`/v1/topics/${c.id}`).set('Cookie', viewer);
    expect(detail.body.state).toBe('APPROVED');
    expect(detail.body.decisions).toEqual([expect.objectContaining({ action: 'APPROVE', policyVersion: 'topic-gate/yt-1' })]);
    expect(detail.body.angles.find((a: { state: string }) => a.state === 'SELECTED')).toBeTruthy();
  });

  it('two concurrent approvals of one candidate give one brief', async () => {
    const c = await byLabel('블랙홀');
    const [a, b] = await Promise.all([approve(op, c), approve(owner, c)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const briefs = await t.http().get('/v1/topic-briefs').set('Cookie', viewer);
    expect(briefs.body.briefs.filter((x: { candidateId: string }) => x.candidateId === c.id)).toHaveLength(1);
  });

  it('the abstracted path needs OWNER and an explicit confirmation', async () => {
    const c = await byLabel('펭귄');
    expect((await approve(op, c)).status).toBe(403);
    const no = await approve(owner, c);
    expect(no.status).toBe(422);
    expect(no.body.issues[0].path).toBe('confirmAbstract');
    const yes = await approve(owner, c, { confirmAbstract: true });
    expect(yes.status).toBe(200);
    expect(yes.body.brief.brief.path).toBe('ABSTRACTED');
    expect(yes.body.brief.brief.forbiddenTerms).toEqual(expect.arrayContaining(['가상쇼']));
  });

  it('daily approval cap → 429; expired → 409; decisions are immutable; a claim without sources is refused', async () => {
    const c = await byLabel('붕어빵');
    const capped = await approve(op, c);
    expect(capped.status).toBe(429);
    expect(capped.body.reason).toBe('DAILY_APPROVAL_CAP');

    await t.ctx.store.topicCandidates.update('ws_demo', c.id, { expiresAt: new Date(Date.now() - 1000) });
    const expired = await t.http().post(`/v1/topics/${c.id}/dismiss`).set('Cookie', op).send({ reasonCode: 'OFF_CHANNEL' });
    expect(expired.status).toBe(409);
    expect(expired.body.reason).toBe('EXPIRED');

    const d = (await t.ctx.store.topicDecisions.find('ws_demo'))[0]!;
    await expect(t.ctx.store.topicDecisions.update('ws_demo', d.id, { reasonCode: 'X' })).rejects.toMatchObject({ reason: 'APPEND_ONLY' });
    await expect(t.ctx.store.topicDecisions.delete('ws_demo', d.id)).rejects.toMatchObject({ reason: 'APPEND_ONLY' });
    const brief = (await t.ctx.store.topicBriefs.find('ws_demo'))[0]!;
    await expect(t.ctx.store.topicBriefs.update('ws_demo', brief.id, { briefHash: 'x' })).rejects.toMatchObject({ reason: 'APPEND_ONLY' });

    const claim = await t.http().post(`/v1/topic-briefs/${brief.id}/claim`).set('Cookie', op).send({ projectId: 'p1' });
    expect(claim.status).toBe(422);
    expect(claim.body.issues).toEqual(expect.arrayContaining([{ path: 'projectId', message: 'unknown field' }, expect.objectContaining({ path: 'sources' })]));
  });

  it('dismiss needs a listed reason; block and hold classification are OWNER only', async () => {
    const hold = (await items('hold'))[0]!;
    expect(hold.gateState).toBe('HOLD');
    expect((await t.http().post(`/v1/topics/${hold.id}/dismiss`).set('Cookie', op).send({ reasonCode: 'because' })).status).toBe(422);
    expect((await t.http().post(`/v1/topics/${hold.id}/hold/classify`).set('Cookie', op).send({ category: 'SCIENCE' })).status).toBe(403);
    const cl = await t.http().post(`/v1/topics/${hold.id}/hold/classify`).set('Cookie', owner).send({ category: 'SCIENCE', version: hold.version });
    expect(cl.status).toBe(200);
    expect(cl.body).toMatchObject({ gateState: 'PASS', category: 'SCIENCE', state: 'ANGLES_PENDING' });
    expect((await t.http().post(`/v1/topics/${hold.id}/block`).set('Cookie', op).send({})).status).toBe(403);
    const bl = await t.http().post(`/v1/topics/${hold.id}/block`).set('Cookie', owner).send({ reason: 'test' });
    expect(bl.status).toBe(200);
    expect(await t.ctx.store.topicBlocklist.count('ws_demo')).toBe(1);
  });

  it('source status shows whether a key is set, never its value; collecting without a key is refused', async () => {
    const s = await t.http().get('/v1/trend-sources').set('Cookie', viewer);
    expect(s.body.sources[0]).toMatchObject({ key: 'YOUTUBE_DATA', quota: { dailyUnits: 2024 } });
    expect(JSON.stringify(s.body)).not.toMatch(/AIza/);
    if (!process.env.ACS_YOUTUBE_TREND_API_KEY) {
      const c = await t.http().post('/v1/trend-sources/youtube/collect').set('Cookie', owner);
      expect(c.status).toBe(503);
      expect(c.body.reason).toBe('SOURCE_DISABLED');
    }
    expect((await t.http().post('/v1/trend-sources/youtube/collect').set('Cookie', op)).status).toBe(403);
  });

  it('collects public sources through the shared OWNER route with no YouTube key and shows them to members', async () => {
    const now = t.ctx.now();
    const requests: string[] = [];
    vi.stubEnv('ACS_YOUTUBE_TREND_API_KEY', '');
    vi.stubEnv('ACS_TOPIC_ANGLE_PYTHON', '');
    vi.stubGlobal('fetch', async (target: string) => {
      const url = new URL(target);
      requests.push(url.hostname);
      if (url.hostname === 'wikimedia.org') {
        const [, year, month, day] = url.pathname.match(/(\d{4})\/(\d{2})\/(\d{2})$/)!;
        return Response.json({ items: [{ year, month, day, project: 'ko.wikipedia', access: 'all-access',
          articles: [{ article: '경복궁', rank: 1, views: 500 }] }] });
      }
      if (url.hostname === 'trends.google.com') return new Response(
        `<rss xmlns:t="https://trends.google.com/trending/rss"><channel><title>Fixture</title><item><title>경복궁</title><t:approx_traffic>500+</t:approx_traffic><pubDate>${now.toUTCString()}</pubDate></item></channel></rss>`,
      );
      throw new Error('unexpected source');
    });
    try {
      expect((await t.http().post('/v1/trend-sources/collect').set('Cookie', op)).status).toBe(403);
      expect(requests).toHaveLength(0);
      const collected = await t.http().post('/v1/trend-sources/collect').set('Cookie', owner);
      expect(collected.status).toBe(200);
      expect(collected.body.publicRuns).toMatchObject([
        { sourceKey: 'WIKIPEDIA_KO_TOP', observations: 1 }, { sourceKey: 'GOOGLE_TRENDS_RSS', observations: 1 },
      ]);
      expect(requests.sort()).toEqual(['trends.google.com', 'wikimedia.org', 'wikimedia.org']);
      const topic = await byLabel('경복궁');
      const detail = await t.http().get(`/v1/topics/${topic.id}`).set('Cookie', viewer);
      expect(detail.body).toMatchObject({
        sourceKeys: ['WIKIPEDIA_KO_TOP', 'GOOGLE_TRENDS_RSS'], policyVersion: 'topic-gate/multi-1',
        evidence: [{ signal: 500, signalUnit: 'PAGEVIEWS' }, { signal: 500, signalUnit: 'APPROX_SEARCHES' }],
        scoreBreakdown: { crossSource: 1, velocity: 0 },
      });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

});
