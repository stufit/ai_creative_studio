import type { FetchLike } from '../../src/platform/topics/youtube';

/**
 * Synthetic YouTube API responses for the trend topic tests. Every title, channel and tag is made up; no real person,
 * channel or video is named. IDs are fake.
 */
export interface FakeVideo { id: string; title: string; channel: string; cat: string; views: number; hoursAgo: number; tags?: string[] }

export const NOW = new Date('2026-12-14T00:30:00Z'); // 09:30 KST

export const CHART_KR: FakeVideo[] = [
  { id: 'm1', title: '가상밴드 신곡 MV', channel: '가상밴드 공식', cat: '10', views: 3_000_000, hoursAgo: 30 },
  { id: 'm2', title: '가상밴드 신곡 라이브 무대', channel: '음악방송채널', cat: '10', views: 800_000, hoursAgo: 20 },
  { id: 'g1', title: '가상게임 신규 시즌 공략', channel: '게임채널A', cat: '20', views: 400_000, hoursAgo: 10 },
  { id: 'g2', title: '가상게임 시즌 플레이', channel: '게임채널B', cat: '20', views: 300_000, hoursAgo: 12 },
];
export const CHARTS: Record<string, FakeVideo[]> = {
  '15': [
    { id: 'a1', title: '카피바라가 온천에서 조는 이유', channel: '동물채널A', cat: '15', views: 500_000, hoursAgo: 24, tags: ['카피바라', '동물'] },
    { id: 'a2', title: '카피바라 무리의 겨울나기', channel: '동물채널B', cat: '15', views: 200_000, hoursAgo: 40, tags: ['카피바라'] },
    { id: 'a3', title: '고양이가 상자를 좋아하는 진짜 이유', channel: '동물채널C', cat: '15', views: 900_000, hoursAgo: 18 },
  ],
  '28': [
    { id: 's1', title: '블랙홀 사진은 어떻게 찍었을까', channel: '과학채널A', cat: '28', views: 150_000, hoursAgo: 50 },
    { id: 's2', title: '블랙홀 근처에서 시간이 느려지는 원리', channel: '과학채널B', cat: '28', views: 120_000, hoursAgo: 60 },
  ],
  '25': [
    { id: 'n1', title: '국회 본회의 탄핵 표결 결과', channel: '뉴스채널A', cat: '25', views: 2_000_000, hoursAgo: 5 },
    { id: 'n2', title: '탄핵 표결 이후 여당 반응', channel: '뉴스채널B', cat: '25', views: 1_000_000, hoursAgo: 6 },
    { id: 'n3', title: '고속도로 화재 사고 현장', channel: '뉴스채널A', cat: '25', views: 700_000, hoursAgo: 3 },
    { id: 'n4', title: '터널 화재 사고 원인 조사', channel: '뉴스채널C', cat: '25', views: 600_000, hoursAgo: 4 },
  ],
  '17': [
    { id: 'p1', title: '가상팀 vs 예시팀 하이라이트', channel: '스포츠채널A', cat: '17', views: 900_000, hoursAgo: 8 },
    { id: 'p2', title: '가상팀 vs 예시팀 풀경기 하이라이트', channel: '스포츠채널B', cat: '17', views: 500_000, hoursAgo: 9 },
  ],
  '26': [
    { id: 'f1', title: '겨울 붕어빵 반죽 레시피', channel: '요리채널A', cat: '26', views: 250_000, hoursAgo: 30 },
    { id: 'f2', title: '붕어빵 틀 없이 만드는 법', channel: '요리채널B', cat: '26', views: 180_000, hoursAgo: 35 },
    { id: 'h1', title: '가상도구 정리 요령', channel: '살림채널A', cat: '26', views: 90_000, hoursAgo: 30 },
    { id: 'h2', title: '가상도구 수납 요령', channel: '살림채널B', cat: '26', views: 80_000, hoursAgo: 31 },
  ],
  '24': [
    { id: 'e1', title: '가상쇼 펭귄 특집', channel: '가상쇼 공식', cat: '24', views: 400_000, hoursAgo: 15 },
    { id: 'e2', title: '펭귄 행진 장면 가상쇼', channel: '예능클립채널', cat: '24', views: 300_000, hoursAgo: 16 },
  ],
  '22': [
    { id: 'v1', title: '가상인물 일상 브이로그', channel: '가상인물', cat: '22', views: 300_000, hoursAgo: 20 },
    { id: 'v2', title: '가상인물 주말 브이로그', channel: '가상인물 서브', cat: '22', views: 200_000, hoursAgo: 22 },
  ],
};

const iso = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * 3600_000).toISOString();
const item = (v: FakeVideo) => ({
  id: v.id,
  snippet: { title: v.title, channelId: `ch-${v.channel}`, channelTitle: v.channel, categoryId: v.cat, publishedAt: iso(v.hoursAgo), tags: v.tags ?? [] },
  statistics: { viewCount: String(v.views), commentCount: '10' },
  contentDetails: { duration: 'PT45S' },
});

export interface FakeApi { fetch: FetchLike; urls: string[]; searches: string[] }
/** A fake of the two endpoints. 404 for unknown category charts (like 19 and 27 for KR); `quotaAfter` simulates quotaExceeded. */
export function fakeYouTube(o: { searchResults?: (q: string) => FakeVideo[]; quotaAfter?: number } = {}): FakeApi {
  const urls: string[] = [], searches: string[] = [];
  const pool = new Map<string, FakeVideo>();
  const all = [...CHART_KR, ...Object.values(CHARTS).flat()];
  const json = (status: number, body: unknown) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
  const fetch: FetchLike = async (raw) => {
    urls.push(raw);
    if (o.quotaAfter !== undefined && urls.length > o.quotaAfter) return json(403, { error: { errors: [{ reason: 'quotaExceeded' }] } });
    const u = new URL(raw);
    if (u.pathname.endsWith('/search')) {
      const q = u.searchParams.get('q') ?? '';
      searches.push(q);
      const res = o.searchResults?.(q) ?? [];
      for (const v of res) pool.set(v.id, v);
      return json(200, { items: res.map((v) => ({ id: { kind: 'youtube#video', videoId: v.id } })) });
    }
    if (u.searchParams.get('chart') === 'mostPopular') {
      const cat = u.searchParams.get('videoCategoryId');
      if (cat && !CHARTS[cat]) return json(404, { error: { errors: [{ reason: 'notFound' }] } });
      return json(200, { items: (cat ? CHARTS[cat]! : CHART_KR).map(item) });
    }
    const ids = (u.searchParams.get('id') ?? '').split(',');
    return json(200, { items: ids.map((id) => pool.get(id) ?? all.find((v) => v.id === id)).filter(Boolean).map((v) => item(v as FakeVideo)) });
  };
  return { fetch, urls, searches };
}
