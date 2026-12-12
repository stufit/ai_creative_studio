import { apiFetch } from './api';

/** Typed client for the growth endpoints (tracking links, landing page, performance). null = no data (never 0). */

export type LinkStatus = 'ACTIVE' | 'EXPIRED' | 'DISABLED' | 'SOLD_OUT';
export type LinkPlatform = 'YOUTUBE' | 'INSTAGRAM' | 'TIKTOK' | 'OTHER';
export interface TrackingLinkView {
  id: string; projectId: string; platform: LinkPlatform; placement: string; subId: string | null; subIdIssues: string[];
  officialUrl: string | null; status: LinkStatus; issuedAt: string; approvalId: string | null; updatedAt: string;
  projectTitle: string | null; productName: string | null; landingClicks: number | null; pendingKrw: number | null; confirmedKrw: number | null;
}
export interface TrackingLinks {
  subIdAttribution: boolean;
  partners: { apiEnabled: boolean; mockAdapter: boolean; adapter: 'mock' | 'coupang' | null };
  subIdRule: { pattern: string; charset: string; maxLength: number; verified: boolean };
  links: TrackingLinkView[];
}

export interface LandingCardAdmin {
  id: string; projectId: string; title: string; productName: string | null; disclosure: string; position: number; visible: boolean; hiddenReason: string | null;
  itemId: string; href: string | null; host: string | null; available: boolean; unavailableReason: string | null;
  links: { itemId: string; trackingLinkId: string; platform: string; subId: string | null; status: string; officialUrl: string }[];
}
export interface LandingAdmin {
  page: { id: string; handle: string; title: string; publishedVersion: number; disclosureTemplateVersion: string; verifiedAt: string | null; path: string } | null;
  public: boolean; blockers: string[];
  activity: { url: string | null; registeredAt: string | null; enabled: boolean };
  disclosure: string; cards: LandingCardAdmin[];
}
export interface PublicLanding {
  handle: string; title: string; disclosure: string; disclosureTemplateVersion: string; version: number;
  analytics: { clicks: 'minimal'; dwell: 'consent' };
  cards: { id: string; title: string; productName: string | null; disclosure: string; href: string | null; host: string | null; available: boolean; unavailableReason: string | null }[];
}

export interface Freshness { viewsAt: string | null; landingAt: string | null; partnersAt: string | null; importAt: string | null }
export interface PerfSummary {
  range: { from: string; to: string; platform: LinkPlatform | null };
  kpi: {
    views: number | null; landingClicks: number | null; partnerClicks: number | null; ctr: number | null; ctrScope: 'SCOPE_MISMATCH' | 'SAME_VIDEOS';
    purchases: number | null; cvr: number | null; canceled: number | null; pendingKrw: number | null; confirmedKrw: number | null; reversedKrw: number | null;
    variableCostKrw: number | null; contributionKrw: number | null;
  };
  funnel: { step: 'VIEWS' | 'CLICKS' | 'PURCHASES' | 'CONFIRMED' | 'CANCELED'; value: number | null }[];
  freshness: Freshness;
}
export interface PerfPost { id: string; url: string | null; state: string; publishedAt: string | null; views7d: number | null; viewsLatest: number | null; sampledAt: string | null; source: 'API' | 'MANUAL' | null }
export interface PerfCell {
  platform: LinkPlatform; views7d: number | null; viewsLatest: number | null; landingClicks: number | null; partnerClicks: number | null;
  purchases: number | null; canceled: number | null; pendingKrw: number | null; confirmedKrw: number | null; reversedKrw: number | null;
  attribution: 'SUBID' | 'ACCOUNT'; subIds: string[]; posts: PerfPost[];
}
export interface PerfVideos {
  range: PerfSummary['range'];
  rows: { projectId: string; title: string; productName: string | null; purpose: string | null; variableCostKrw: number | null; contributionKrw: number | null; platforms: PerfCell[] }[];
  accountTotal: { purchases: number | null; canceled: number | null; pendingKrw: number | null; confirmedKrw: number | null; reversedKrw: number | null; partnerClicks: number | null };
  freshness: Freshness;
}
export type LineOutcome = 'NEW' | 'UNCHANGED' | 'REVISED' | 'CANCELED' | 'ERROR';
export interface ImportResult {
  dryRun: boolean; source: string; fileHash: string | null; importId: string | null; kind: 'order' | 'click' | 'mixed';
  period: { from: string | null; to: string | null };
  counts: { lines: number; new: number; unchanged: number; revised: number; canceled: number; matched: number; unmatched: number; errors: number };
  totals: { pendingKrw: number; confirmedKrw: number; reversedKrw: number; clicks: number };
  appended: number;
  lines: { line: number; kind: 'order' | 'click'; date: string; subId: string | null; outcome: LineOutcome; message?: string; matched: boolean; projectId: string | null; platform: string | null; attributionLevel: string | null; status: string | null; commissionKrw: number | null; clicks: number | null }[];
}

const q = (o: Record<string, string | null | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const growthApi = {
  links: (signal?: AbortSignal, projectId?: string) => apiFetch<TrackingLinks>(`/v1/tracking-links${q({ projectId })}`, { signal }),
  issueLink: (input: { projectId: string; platform: LinkPlatform; placement: string }) => apiFetch<TrackingLinkView>('/v1/tracking-links', { method: 'POST', body: input }),
  updateLink: (id: string, patch: { officialUrl?: string; status?: LinkStatus }) => apiFetch<TrackingLinkView>(`/v1/tracking-links/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
  deactivate: (id: string) => apiFetch<TrackingLinkView>(`/v1/tracking-links/${encodeURIComponent(id)}/deactivate`, { method: 'POST' }),
  deeplink: (id: string, productUrl: string) => apiFetch<TrackingLinkView & { adapter: string }>(`/v1/tracking-links/${encodeURIComponent(id)}/deeplink`, { method: 'POST', body: { productUrl } }),
  landing: (signal?: AbortSignal) => apiFetch<LandingAdmin>('/v1/landing-page', { signal }),
  putLanding: (input: { handle: string; title: string }) => apiFetch<LandingAdmin>('/v1/landing-page', { method: 'PUT', body: input }),
  putCards: (cards: { projectId: string; visible: boolean; hiddenReason?: string }[]) => apiFetch<LandingAdmin>('/v1/landing-page/cards', { method: 'PUT', body: { cards } }),
  /** OWNER only (feature flags). D2: the landing goes public only with a registered Partners activity URL. */
  putLandingFlags: (landing: { enabled?: boolean; partnersActivityUrl?: string | null; partnersActivityRegisteredAt?: string | null }) =>
    apiFetch<unknown>('/v1/platform/settings', { method: 'PUT', body: { landing } }),
  summary: (r: { from?: string; to?: string; platform?: string }, signal?: AbortSignal) => apiFetch<PerfSummary>(`/v1/performance/summary${q(r)}`, { signal }),
  videos: (r: { from?: string; to?: string; platform?: string }, signal?: AbortSignal) => apiFetch<PerfVideos>(`/v1/performance/videos${q(r)}`, { signal }),
  uploadReport: (csv: string, dryRun: boolean) => apiFetch<ImportResult>('/v1/performance/report-imports', { method: 'POST', body: { csv, dryRun } }),
  partnersSync: (days: number) => apiFetch<ImportResult>('/v1/performance/partners-sync', { method: 'POST', body: { days } }),
  addMetrics: (postId: string, m: { views: number; likes?: number; comments?: number }) => apiFetch<unknown>(`/v1/performance/posts/${encodeURIComponent(postId)}/metrics`, { method: 'POST', body: m }),
};
