import { apiFetch, newIdempotencyKey } from './api';

/** Typed client for the W17 topic inbox (ADR-0014 §10). null = unknown (never shown as 0). */

export type TopicCategory = 'HISTORY' | 'SCIENCE' | 'NATURE_ANIMAL' | 'LANGUAGE' | 'SEASON_CULTURE' | 'MYTH_FOLKLORE' | 'HERITAGE_PLACE' | 'FOOD' | 'TECH_EXPLAINER' | 'SPORTS_SCIENCE';
export type TopicTab = 'today' | 'hold' | 'rejected' | 'past';
export interface TopicAngle { id: string; position: number; format: string; durationSec: number; title: string; hook: string; beats: string[]; shortability: string | null; state: 'DRAFT' | 'SELECTED' | 'REJECTED_BY_CHECK'; checkCodes: string[]; modelRef: string }
export interface ScoreBreakdown { velocity: number | null; strength: number | null; crossSource: number; formatFit: number | null; shortability: number | null; novelty: number; risk: number; score: number; medianViewsPerHour?: number | null; views?: number | null; members?: number; angleError?: string; weightsVersion?: string }
export interface TopicItem {
  id: string; day: string; label: string; keywords: string[]; category: TopicCategory | null; path: 'DIRECT' | 'ABSTRACTED' | null;
  gateState: 'PASS' | 'ABSTRACT_ONLY' | 'HOLD' | 'REJECTED' | 'NOISE'; gateCodes: string[]; policyVersion: string; score: number | null; scoreBreakdown: ScoreBreakdown;
  state: 'NEW' | 'ANGLES_PENDING' | 'READY' | 'APPROVED' | 'DISMISSED' | 'EXPIRED'; sourceKeys: string[]; firstSeenAt: string; lastSeenAt: string; expiresAt: string; version: number;
  forbiddenTerms: string[]; validation: { query: string; results: number; views: number; medianViewsPerHour: number | null } | null;
  evidence: { url: string; title: string | null; channelTitle: string | null; views: number | null; publishedAt: string | null }[];
  angles: TopicAngle[];
}
export interface TopicList {
  day: string; tab: TopicTab; policyVersion: string; weightsVersion: string; limits: { inbox: number; approvals: number; generations: number }; approvalsToday: number;
  formatReady: boolean; formatKey: string; totals: Record<string, number>;
  lastRun: { id: string; state: string; startedAt: string; unitsSpent: number; counts: { videos?: number; usable?: number; validated?: number }; errorCode: string | null } | null;
  items?: TopicItem[]; byCode?: Record<string, number>;
}
export interface RejectedList extends TopicList { byCode: Record<string, number>; items: never }
export interface InboxBrief {
  title: string; hook: string; factCheckRequired: boolean; forbiddenTerms: string[]; category: TopicCategory; path: 'DIRECT' | 'ABSTRACTED';
  beats: { purpose: string; intent: string; hint: string }[]; factCheckSources: string[];
}
export interface BriefView { id: string; candidateId: string; briefHash: string; consumer: string; handoffState: 'WAITING_FORMAT' | 'READY_FOR_FORMAT' | 'CONSUMED'; projectId: string | null; consumedAt: string | null; brief: InboxBrief }
/** Body of POST /v1/topic-briefs/:id/claim (the person's sources, beats and subject; the server builds the explainer brief). */
export interface ClaimBody {
  title?: string; hook?: string; subject?: { ko: string; en: string };
  beats: { purpose: string; intent: string; hint: string; sourceRefs?: number[] }[];
  sources: { url: string; title: string; excerpt?: string }[];
}

export const DISMISS_REASONS = [
  { key: 'NOT_INTERESTING', label: '관심 없음' }, { key: 'OFF_CHANNEL', label: '채널 성격과 다름' }, { key: 'TOO_SENSITIVE', label: '민감함' },
  { key: 'DUPLICATE', label: '중복' }, { key: 'HARD_TO_VISUALIZE', label: '영상화 어려움' }, { key: 'OTHER', label: '기타' },
] as const;

export const CATEGORY_LABEL: Record<TopicCategory, string> = {
  HISTORY: '역사', SCIENCE: '과학', NATURE_ANIMAL: '자연·동물', LANGUAGE: '언어', SEASON_CULTURE: '절기·문화', MYTH_FOLKLORE: '신화·민담',
  HERITAGE_PLACE: '문화유산·장소', FOOD: '음식', TECH_EXPLAINER: '기술 원리', SPORTS_SCIENCE: '스포츠 원리',
};
/** Gate codes → Korean (ADR-0014 §5). */
export const CODE_LABEL: Record<string, string> = {
  TRAGEDY_DISASTER: '사고·재난·범죄', POLITICS_ELECTION: '정치·선거·사법', REAL_PRIVATE_INDIVIDUAL: '일반인', REAL_PERSON_PRIVATE_LIFE: '실존 인물 사생활',
  DEFAMATION_RISK: '의혹·수사·재판', MEDICAL_CLAIM: '의료 효능 주장', FINANCIAL_CLAIM: '투자·금융', MINORS: '미성년자', ADULT: '성인', LIVE_EVENT_FOOTAGE: '경기·방송 장면',
  COPYRIGHTED_MEDIA: '음악·게임·방송 저작물', REAL_PERSON: '실존 인물·크리에이터', BRAND_IP: '브랜드·채널·상표', NEWS_SOURCE: '뉴스 보도', NOISE: '잡음',
  UNCLASSIFIED: '카테고리 판정 불가', BLOCKLIST: '차단어', VALIDATION: '검증 검색 결과', ANGLES_REJECTED: '각도 모두 검사 실패', OWNER_CLASSIFIED: '소유자가 분류',
  FORBIDDEN_TERM: '금지어 포함',
};

const enc = encodeURIComponent;
export const topicsApi = {
  list: (tab: TopicTab, date?: string, signal?: AbortSignal) => apiFetch<TopicList>(`/v1/topics?tab=${tab}${date ? `&date=${enc(date)}` : ''}`, { signal }),
  approve: (id: string, angleId: string, version: number, confirmAbstract: boolean) =>
    apiFetch<{ candidateId: string; decisionId: string; brief: BriefView }>(`/v1/topics/${enc(id)}/approve`, { method: 'POST', body: { angleId, version, confirmAbstract }, idempotencyKey: newIdempotencyKey() }),
  dismiss: (id: string, reasonCode: string, version: number) => apiFetch<TopicItem>(`/v1/topics/${enc(id)}/dismiss`, { method: 'POST', body: { reasonCode, version } }),
  block: (id: string, value: string, reason: string) => apiFetch<unknown>(`/v1/topics/${enc(id)}/block`, { method: 'POST', body: { kind: 'TERM', value, reason } }),
  classify: (id: string, category: TopicCategory, version: number) => apiFetch<TopicItem>(`/v1/topics/${enc(id)}/hold/classify`, { method: 'POST', body: { category, version } }),
  briefs: (signal?: AbortSignal) => apiFetch<{ formatReady: boolean; consumer: string; briefs: BriefView[] }>('/v1/topic-briefs', { signal }),
  claim: (briefId: string, body: ClaimBody) =>
    apiFetch<{ projectId: string; conceptDraftId: string; state: string }>(`/v1/topic-briefs/${enc(briefId)}/claim`, { method: 'POST', body, idempotencyKey: newIdempotencyKey() }),
};
