/**
 * Trend topic policy (ADR-0014 §5, §6), first slice: YouTube Data API v3 is the only source.
 *
 * Everything here is deterministic data. A change to any list or weight is a new policy version: candidates keep the
 * version they were judged with, and decisions record it.
 */
export const POLICY_VERSION = 'topic-gate/yt-1';
export const PUBLIC_POLICY_VERSION = 'topic-gate/multi-1';
export const WEIGHTS_VERSION = 'topic-weights/1';
export const BRIEF_SCHEMA = 'topic-brief/v1';
export const SOURCE_YOUTUBE = 'YOUTUBE_DATA';

export const CATEGORIES = [
  'HISTORY', 'SCIENCE', 'NATURE_ANIMAL', 'LANGUAGE', 'SEASON_CULTURE', 'MYTH_FOLKLORE', 'HERITAGE_PLACE', 'FOOD', 'TECH_EXPLAINER', 'SPORTS_SCIENCE',
] as const;
export type TopicCategory = (typeof CATEGORIES)[number];

/** Channel category weights (owner decision 8, information/trivia channel). Stored with WEIGHTS_VERSION. */
export const CATEGORY_WEIGHTS: Record<TopicCategory, number> = {
  HISTORY: 1.0, SCIENCE: 1.0, NATURE_ANIMAL: 1.0,
  LANGUAGE: 0.9, MYTH_FOLKLORE: 0.9, HERITAGE_PLACE: 0.9,
  SEASON_CULTURE: 0.8,
  FOOD: 0.7, TECH_EXPLAINER: 0.7,
  SPORTS_SCIENCE: 0.6,
};

/** Daily counts (owner decision 7, starting assumption): inbox cards, topic approvals, generations handed off. */
export const DAILY = { inbox: 10, approvals: 3, generations: 2 } as const;
/**
 * Generations per KST day handed off by claim. ACS_TOPIC_DAILY_GENERATIONS (a positive integer) overrides the default
 * for a test stack; anything else falls back to DAILY.generations.
 */
export function dailyGenerations(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.ACS_TOPIC_DAILY_GENERATIONS);
  return Number.isInteger(n) && n > 0 && n <= 50 ? n : DAILY.generations;
}
/** Unapproved candidates expire after 48 hours (ADR-0014 §9). */
export const CANDIDATE_TTL_MS = 48 * 3600_000;

/**
 * YouTube quota (ADR-0014 §2): about 2,024 units per Pacific day out of the free 10,000. search.list costs 100,
 * videos.list and videoCategories.list cost 1 per page. The budget counts every call made, failed calls included.
 */
export const YOUTUBE_BUDGET = { dailyUnits: 2024, maxValidations: 15, popularPages: 4, costs: { search: 100, videos: 1 } } as const;
/**
 * YouTube video categories asked for their own KR mostPopular chart. The overall chart has carried only music and
 * gaming since 2025-07-21, so per-category charts are where non-music videos show up. 19 and 27 answer 404 for KR
 * (checked 2026-12-13) and are not asked.
 */
export const YOUTUBE_CATEGORY_CHARTS = ['1', '2', '15', '17', '20', '22', '23', '24', '25', '26', '28'] as const;

/**
 * Hard rejection codes (ADR-0014 §5). A cluster is REJECTED when a label keyword hits, or when at least half of its
 * member titles hit. Terms of one character match a whole token only; longer terms match inside a token; a term with a
 * space matches the normalized title text.
 */
export const REJECT_LEXICON: Record<string, string[]> = {
  TRAGEDY_DISASTER: ['사고', '참사', '사망', '숨져', '숨진', '별세', '추모', '재난', '화재', '붕괴', '테러', '살인', '범죄', '자살', '폭행', '실종', '흉기', '납치', '피해자', '유족', '학대', '폭격', '전쟁 피해', '사건'],
  POLITICS_ELECTION: ['대통령', '국회', '의원', '정당', '선거', '투표', '여당', '야당', '탄핵', '장관', '총리', '민주당', '국민의힘', '검찰', '검사', '판사', '법원', '대법', '헌재', '시국', '계엄', '정치', '대선', '총선', '정부'],
  REAL_PERSON_PRIVATE_LIFE: ['열애', '이혼', '결혼', '임신', '출산', '파경', '폭로', '논란', '사생활', '연애', '♥', '해명', '사과문', '불화'],
  DEFAMATION_RISK: ['의혹', '고발', '고소', '수사', '재판', '기소', '구속', '체포', '혐의', '피소', '루머', '사기', '갑질'],
  MEDICAL_CLAIM: ['치료', '효능', '완치', '암', '당뇨', '질병', '처방', '증상', '병원', '약효', '건강기능', '혈압', '다이어트약'],
  FINANCIAL_CLAIM: ['주식', '종목', '코인', '비트코인', '투자', '레버리지', 'etf', '수익률', '부동산', '청약', '급등주', '매수', '매도', '재테크', '대출'],
  MINORS: ['초등학생', '중학생', '고등학생', '초딩', '중딩', '고딩', '미성년', '아동', '유치원생'],
  ADULT: ['19금', '성인', '섹시', '야한', '노출', '섹스', '성인용', '야동', '몸매'],
  LIVE_EVENT_FOOTAGE: ['vs', '하이라이트', '중계', '라인업', '풀경기', '골장면', '시상식', '직캠', '생방송', '본방', '다시보기', '예고', '티저', 'teaser', 'highlights', 'live'],
};
export const REJECT_CODES = Object.keys(REJECT_LEXICON);

/**
 * Codes that allow only the abstracted path (ABSTRACT_ONLY): the trigger is music, a game, a broadcast, a creator or a
 * person. Without an allowlisted category there is nothing to abstract to, and the cluster is REJECTED with that code.
 */
export const ABSTRACT_LEXICON: Record<string, string[]> = {
  COPYRIGHTED_MEDIA: ['mv', 'm/v', '뮤직비디오', '드라마', '예능', '애니', 'ost', 'cover', '커버', 'official', '공식', '앨범', '노래', '음원', '플레이', '공략', '게임', '영화', '웹툰', '클립', '무대', '챌린지'],
  REAL_PERSON: ['선수', '배우', '가수', '아이돌', '멤버', '감독', '유튜버', '브이로그', 'vlog', '먹방'],
  BRAND_IP: ['신제품', '언박싱', '리뷰', '출시', '광고', '협찬'],
};
/** YouTube video category → trigger code (the chart a video sits on says what it is about). */
export const YOUTUBE_CATEGORY_TRIGGER: Record<string, string> = {
  '1': 'COPYRIGHTED_MEDIA', '10': 'COPYRIGHTED_MEDIA', '20': 'COPYRIGHTED_MEDIA', '23': 'COPYRIGHTED_MEDIA', '24': 'COPYRIGHTED_MEDIA', '43': 'COPYRIGHTED_MEDIA', '44': 'COPYRIGHTED_MEDIA',
  '17': 'REAL_PERSON', '22': 'REAL_PERSON',
  '25': 'NEWS_SOURCE',
  '2': 'BRAND_IP',
};

/** Music (10) and gaming (20) charts: a cluster mostly from these is about the work itself and is rejected. */
export const HARD_MEDIA_CHARTS: ReadonlySet<string> = new Set(['10', '20']);

/**
 * Allowlisted categories (owner decision 6, starting assumption). Matched in prefix mode (gates.termHits). Words that are
 * mostly idioms in titles were taken out after the 2026-12-14 sample: 전설(의) "legendary", 기술 "skill", 달 "month",
 * 새 "new", 개 "piece", 벌 "punishment", 절 "bow".
 */
export const CATEGORY_LEXICON: Record<TopicCategory, string[]> = {
  HISTORY: ['역사', '조선', '고려', '신라', '백제', '고구려', '삼국', '왕조', '임금', '유물', '고대', '중세', '로마', '이집트', '피라미드', '문명', '제국', '황제', '왕', '세종대왕', '이순신', '역사적', '옛날'],
  SCIENCE: ['과학', '우주', '행성', '블랙홀', '은하', '천문', '물리', '화학', '생물', '실험', '지구', '보름달', '태양', '화성', '중력', '원자', '분자', '세포', 'dna', '진화', '공룡', '화석', '기후', '날씨', '지진', '화산', '번개', '수학', '착시', '뇌', '빛', '소리', '온도', '자석', '현미경'],
  NATURE_ANIMAL: ['동물', '고양이', '강아지', '냥이', '댕댕이', '앵무새', '펭귄', '판다', '카피바라', '고래', '상어', '돌고래', '곤충', '개미', '나비', '거미', '뱀', '악어', '사자', '호랑이', '곰', '여우', '수달', '햄스터', '토끼', '거북', '물고기', '식물', '꽃', '나무', '숲', '자연', '야생', '새끼', '꿀벌', '철새', '반려견', '반려묘', '푸바오', '바다'],
  LANGUAGE: ['한국어', '맞춤법', '한글', '어원', '단어', '영어', '일본어', '사투리', '신조어', '발음', '띄어쓰기', '외래어', '속담', '사자성어', '어휘'],
  SEASON_CULTURE: ['크리스마스', '성탄절', '연말', '새해', '설날', '추석', '동지', '팥죽', '절기', '기념일', '수능', '겨울', '첫눈', '산타', '트리', '연휴', '축제', '핼러윈', '할로윈', '눈사람', '송년', '연말정산'],
  MYTH_FOLKLORE: ['신화', '민담', '설화', '전래동화', '도깨비', '요괴', '제우스', '구미호', '미신', '용', '괴담'],
  HERITAGE_PLACE: ['유적', '문화재', '유산', '궁궐', '경복궁', '성곽', '사찰', '한옥', '랜드마크', '세계유산', '박물관', '성당', '탑', '섬', '명소'],
  FOOD: ['요리', '레시피', '음식', '김치', '라면', '떡볶이', '빵', '디저트', '과일', '채소', '커피', '간식', '붕어빵', '호떡', '고구마', '귤', '딸기', '김밥', '국밥', '반찬', '제철'],
  TECH_EXPLAINER: ['인공지능', 'ai', '로봇', '반도체', '컴퓨터', '스마트폰', '발명', '코딩', '인터넷', '배터리', '전기차', '드론'],
  SPORTS_SCIENCE: ['체력', '근육', '운동', '스트레칭', '홈런', '투구', '회전', '마라톤', '수영', '스키', '스케이트', '피겨', '축구공', '야구공', '자세'],
};
/** YouTube category prior: one extra hit for this allowlisted category when the member video sits on that chart. */
export const YOUTUBE_CATEGORY_PRIOR: Record<string, TopicCategory> = { '15': 'NATURE_ANIMAL' };

/**
 * Generic explanatory nouns: neither topic anchors nor possible names, so they are not forbidden either (a forbidden
 * "원리" would reject every explainer angle in gate 2).
 */
export const GENERIC_WORDS = new Set(['원리', '비밀', '정체', '차이', '습성', '행동', '구조', '기원', '효과', '사실', '진실', '능력', '본능', '방식', '과정', '종류', '특징', '레시피', '만드는', '온천', '겨울나기', '무리']);

/** Synonyms folded into one token before clustering, so one subject does not split into several candidates. */
export const CANONICAL: Record<string, string> = {
  반려견: '강아지', 댕댕이: '강아지', 멍멍이: '강아지', 냥이: '고양이', 반려묘: '고양이', 길냥이: '고양이', 고냥이: '고양이',
  할로윈: '핼러윈', 성탄절: '크리스마스', 인공지능: 'ai',
};

/** Words that never make a topic on their own (titles are full of them). */
export const STOPWORDS = new Set([
  'shorts', 'short', '쇼츠', '숏츠', '숏폼', '영상', '레전드', '반응', '진짜', '이거', '그냥', '오늘', '지금', '최초', '공개', '모음', '최신', '역대', '근황', '모습', '이유', '방법', '정리', '총정리', '하는', '하기',
  'the', 'a', 'an', 'of', 'and', 'to', 'in', 'on', 'for', 'with', 'is', 'my', 'me', 'you', 'ft', 'feat', 'ep', 'full', 'ver', 'version', 'video', 'new', 'vs.',
  '편', '화', '회', '부', '탄', '시즌', '이번', '여기', '우리', '정말', '완전', '대박', '드디어', '결국', '처음', '마지막', '모든', '하나', '사람', '사람들', '때', '것', '수', '왜', '뭐', '어떻게', '무엇', '누구',
  'ㅋㅋ', 'ㅋㅋㅋ', 'ㅎㅎ', 'ㅠㅠ', '1편', '2편', '3편',
]);

/** Shortability enum the angle model answers with (ADR-0014 §6) and its score. */
export const SHORTABILITY_SCORE: Record<string, number> = { ONE_FACT: 1, LIST_3: 0.9, STORY_ARC: 0.8, TOO_BROAD: 0.2 };

/** Categories whose facts need a human source check before approval (ADR-0014 §7, TT-14). */
export const FACT_CHECK_CATEGORIES: ReadonlySet<TopicCategory> = new Set(['HISTORY', 'MYTH_FOLKLORE', 'SCIENCE', 'HERITAGE_PLACE']);

/** Reason codes accepted on dismiss (the inbox shows a fixed list; free text goes to `note`, never to a model). */
export const DISMISS_REASONS = ['NOT_INTERESTING', 'OFF_CHANNEL', 'TOO_SENSITIVE', 'DUPLICATE', 'HARD_TO_VISUALIZE', 'OTHER'] as const;
