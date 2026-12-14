import { describe, expect, it } from 'vitest';
import { memoryPlatformStore } from '../../src/platform/store/platform-store';
import { collectTopics, generateTopicAngles } from '../../src/platform/topics/collect';
import { googleSnapshot, SOURCE_GOOGLE, SOURCE_WIKIPEDIA, wikipediaSnapshot } from '../../src/platform/topics/public-sources';
import { type FetchLike, readSource } from '../../src/platform/topics/source-http';
import { scoreTopic } from '../../src/platform/topics/score';
import { fakeYouTube, NOW } from './topics-fixtures';

const WS = '00000000-0000-4000-8000-0000000000aa';
const WIKI = 'wikimedia.org', GOOGLE = 'trends.google.com', YOUTUBE = 'www.googleapis.com';
const wiki = (date: string, rows: [string, number][]) => {
  const [year, month, day] = date.split('-');
  return JSON.stringify({ items: [{ project: 'ko.wikipedia', access: 'all-access', year, month, day,
    articles: rows.map(([article, views], index) => ({ article, views, rank: index + 1 })) }] });
};
const rssItem = (title: string, count = '1,200+', date = 'Mon, 14 Dec 2026 08:50:00 +0900', content = '') =>
  `<item><title>${title}</title><t:approx_traffic>${count}</t:approx_traffic><pubDate>${date}</pubDate>${content}</item>`;
const article = (title: string, url: string) =>
  `<t:news_item><t:news_item_title>${title}</t:news_item_title><t:news_item_url>${url}</t:news_item_url></t:news_item>`;
const rss = (...items: string[]) => `<?xml version="1.0"?><rss xmlns:t="https://trends.google.com/trending/rss" version="2.0"><channel><title>Test feed</title>${items.join('')}</channel></rss>`;
const response = (body: string, status = 200) => new Response(body, { status });

describe('public topic sources', () => {
  it('reads traffic buckets and offset timestamps, deduplicates, limits article links and ignores stale or future items', async () => {
    const body = rss(rssItem('빛 &amp; 소리', '200+', undefined, article('합성 링크', 'https://news.example/report?q=a&amp;b=c')
      + article('스크립트', 'javascript:alert(1)') + article('가상 기사 둘', 'https://example.test/2')
      + article('가상 기사 셋', 'https://example.test/3') + article('가상 기사 넷', 'https://example.test/4')),
    rssItem('빛 &amp; 소리', '100+'), rssItem('<![CDATA[블랙홀]]>'),
    rssItem('지난 자료', '500+', 'Sat, 12 Dec 2026 09:30:00 +0900'),
    rssItem('미래 자료', '500+', 'Mon, 14 Dec 2026 10:30:00 +0900'));
    const calls: string[] = [];
    const data = await googleSnapshot(NOW, async (url, options) => {
      calls.push(url);
      expect(options.redirect).toBe('error');
      expect(options.signal).toBeInstanceOf(AbortSignal);
      return response(body);
    }, []);
    expect(calls).toEqual(['https://trends.google.com/trending/rss?geo=KR']);
    expect(data).toMatchObject({ skipped: 3, errorCode: null, signals: [
      { externalKey: '빛 & 소리', signal: 200, evidence: { metricDate: '2026-12-13T23:50:00.000Z',
        relatedLinks: [{ title: '합성 링크', url: 'https://news.example/report?q=a&b=c' }, { url: 'https://example.test/2' }, { url: 'https://example.test/3' }] } },
      { externalKey: '블랙홀', signal: 1200 },
    ] });
  });

  it('rejects DTDs, invalid feed shape and oversized response streams without opening other hosts', async () => {
    for (const body of ['<!DOCTYPE rss SYSTEM "https://example.test/a">' + rss(), '<html/>', rss(rssItem('블랙홀', 'NaN'))]) {
      await expect(googleSnapshot(NOW, async () => response(body), [])).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
    }
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(10 * 1024 * 1024 + 1)); controller.close(); } });
    await expect(readSource(new URL('https://trends.google.com/'), {}, async () => new Response(stream))).rejects.toMatchObject({ code: 'TOO_LARGE' });
    const forbidden: FetchLike = async () => { throw new Error('must never fetch'); };
    await expect(readSource(new URL('https://example.test/'), {}, forbidden)).rejects.toMatchObject({ code: 'HOST_NOT_ALLOWED' });
  });

  it('uses UTC across the KST date boundary, skips namespaces and uses a full previous chart for a lower bound', async () => {
    const now = new Date('2026-12-13T15:30:00Z'); // Dec 14 KST, Dec 13 UTC
    const dates: string[] = [];
    const data = await wikipediaSnapshot(now, async (url, init) => {
      expect(init.headers['User-Agent']).toContain('https://github.com/stufit/ai_creative_studio');
      const d = url.slice(-10).replace(/\//g, '-');
      dates.push(d);
      return response(d === '2026-12-12'
        ? wiki(d, [['위키백과:대문', 10000], ['파일_토론:가상', 950], ['가상_(동음이의)', 910], ['블랙홀', 800], ['한글', 400]])
        : wiki(d, [['블랙홀', 200], ...Array.from({ length: 999 }, (_, i): [string, number] => [`합성_${i}`, 100])]));
    }, []);
    expect(dates).toEqual(['2026-12-12', '2026-12-11']);
    expect(data).toMatchObject({ skipped: 3, signals: [
      { externalKey: '블랙홀', velocityRatio: 4, evidence: { metricDate: '2026-12-12' } },
      { externalKey: '한글', velocityRatio: 4 },
    ] });
  });

  it('falls back on latest-day 404 and leaves velocity unknown', async () => {
    const data = await wikipediaSnapshot(NOW, async (url) => url.endsWith('/13')
      ? response('', 404) : response(wiki('2026-12-12', [['블랙홀', 800]])), []);
    expect(data).toMatchObject({ metricDate: '2026-12-12', errorCode: 'DATA_DELAYED', signals: [{ velocityRatio: null }] });
  });

  it('combines three distinct discovery sources once, with separate metrics and durable membership', async () => {
    const deps = { store: memoryPlatformStore(() => NOW), now: () => NOW };
    const yt = fakeYouTube();
    const fetchImpl: FetchLike = async (url, init) => {
      const host = new URL(url).hostname;
      if (host === WIKI) {
        return response(url.endsWith('/13')
          ? wiki('2026-12-13', [['블랙홀', 900], ['상상기업_(고양이)', 600], ['고양이_폭로', 400]])
          : wiki('2026-12-12', [['블랙홀', 450]]));
      }
      if (host === GOOGLE) return response(rss(rssItem('블랙홀'), rssItem('블랙홀', '400+'), rssItem('상상기업 고양이'), rssItem('고양이 폭로')));
      if (host === YOUTUBE) return yt.fetch(url, init);
      throw new Error('unexpected fetch host');
    };
    const options = { apiKey: 'fixture', trigger: 'CLI' as const, fetchImpl, categoryCharts: ['28'], popularPages: 1, maxValidations: 0 };
    for (let i = 0; i < 2; i++) await collectTopics(deps, WS, options);
    const topics = await deps.store.topicCandidates.find(WS);
    const matched = topics.filter((t) => t.label === '블랙홀');
    expect(matched).toHaveLength(1);
    const [candidate] = matched;
    expect(candidate).toMatchObject({
      sourceKeys: ['YOUTUBE_DATA', SOURCE_WIKIPEDIA, SOURCE_GOOGLE], gateState: 'PASS',
      scoreJson: { crossSource: 1, publicMetrics: { wikipedia: { views: 900, ratio: 2 }, google: { searchesLowerBound: 1200, ratio: null } } },
    });
    expect(await deps.store.topicCandidateMembers.count(WS, { candidateId: candidate!.id })).toBe(4);
    expect(await deps.store.trendObservations.count(WS, { sourceKey: SOURCE_WIKIPEDIA })).toBe(3);
    expect(await deps.store.trendObservations.count(WS, { sourceKey: SOURCE_GOOGLE })).toBe(3);
    expect(topics.find((t) => t.label === '고양이 폭로')).toMatchObject({ gateState: 'REJECTED', sourceKeys: [SOURCE_WIKIPEDIA, SOURCE_GOOGLE] });
    expect(topics.filter((t) => t.gateCodes.includes('ENTITY_UNRESOLVED'))).toHaveLength(2);
    const { strength } = scoreTopic({ medianViewsPerHour: null, views: null, validationViews: null, sources: 2, category: 'SCIENCE',
      path: 'DIRECT', shortability: null, novelty: 1, publicMetrics: { wikipedia: { views: 900, date: '2026-12-13', ratio: 2 }, google: null } });
    expect(strength).toBeCloseTo(Math.log10(901) / 4.5, 3);
    await generateTopicAngles(deps, WS, { modelRef: 'fixture', generate: async () => ({
      angles: [{ title: '가상 주제 동작 확인', hook: '어떤 원리일까?', shortability: 'ONE_FACT', hints: ['하나', '둘', '셋', '넷', '다섯'] }],
    }) });
    expect(await deps.store.topicCandidates.get(WS, candidate!.id)).toMatchObject({ state: 'READY',
      scoreJson: { crossSource: 1, publicMetrics: { wikipedia: { views: 900 } } },
    });
  });

  it('keeps collecting with missing key, malformed Google and a delayed Wikimedia day, or with YouTube offline', async () => {
    const deps = { store: memoryPlatformStore(() => NOW), now: () => NOW };
    const delayed: FetchLike = async (url) => {
      const host = new URL(url).hostname;
      if (host === GOOGLE) return response('<rss><invalid>');
      if (host === YOUTUBE) throw new Error('offline');
      return url.endsWith('/13') ? response('', 404) : response(wiki('2026-12-12', [['한글', 503]]));
    };
    const first = await collectTopics(deps, WS, { trigger: 'SCHEDULED', fetchImpl: delayed });
    expect(first).toMatchObject({ unitsSpent: 0, usable: 1, publicRuns: [
      { sourceKey: SOURCE_WIKIPEDIA, errorCode: 'DATA_DELAYED', observations: 1 },
      { sourceKey: SOURCE_GOOGLE, errorCode: 'BAD_RESPONSE', observations: 0 },
    ] });
    expect(await deps.store.trendRuns.count(WS, { sourceKey: 'YOUTUBE_DATA' })).toBe(0);
    expect((await deps.store.topicCandidates.find(WS))[0]).toMatchObject({ label: '한글', velocity: null, sourceKeys: [SOURCE_WIKIPEDIA] });
    const second = await collectTopics(deps, WS, { trigger: 'SCHEDULED', apiKey: 'fixture', categoryCharts: [], fetchImpl: async (url) => {
      const host = new URL(url).hostname;
      if (host === YOUTUBE) throw new Error('offline');
      if (host === WIKI) return response('', 503);
      return response(rss(rssItem('크리스마스')));
    } });
    expect(second).toMatchObject({ errorCode: 'HTTP', unitsSpent: 1, publicRuns: [
      { errorCode: 'HTTP_503', observations: 0 }, { errorCode: null, observations: 1 },
    ] });
    expect(await deps.store.topicCandidates.findOne(WS, { label: '크리스마스' })).toMatchObject({ sourceKeys: [SOURCE_GOOGLE], velocity: null });
  });

  it('uses Google bucket change only across distinct observations of the same occurrence', async () => {
    let now = NOW;
    const deps = { store: memoryPlatformStore(() => now), now: () => now };
    let count = '200+';
    let published = 'Mon, 14 Dec 2026 08:50:00 +0900';
    const fetchImpl: FetchLike = async (url) => new URL(url).hostname === WIKI
      ? response('', 503) : response(rss(rssItem('크리스마스', count, published)));
    const options = { trigger: 'CLI' as const, fetchImpl };
    await collectTopics(deps, WS, options);
    now = new Date(NOW.getTime() + 3600_000);
    count = '400+';
    await collectTopics(deps, WS, options);
    expect(await deps.store.topicCandidates.findOne(WS, { label: '크리스마스' })).toMatchObject({ velocity: 0.333 });
    now = new Date(NOW.getTime() + 2 * 3600_000);
    published = 'Mon, 14 Dec 2026 11:10:00 +0900';
    await collectTopics(deps, WS, options);
    expect(await deps.store.topicCandidates.findOne(WS, { label: '크리스마스' })).toMatchObject({ velocity: null });
  });
});
