import { type RequestOptions, apiFetch } from './api';
import type { FlowKeyframeProgress } from './types';

/** Typed client for the ops endpoints (home, board, GPU queue, notifications, costs, feature status). null = unknown. */

export type BoardColumnKey = 'PLANNING' | 'GENERATING' | 'REVIEW' | 'APPROVED' | 'SCHEDULED' | 'PUBLISHED' | 'BLOCKED' | 'DONE';
export interface CostView { maxCostKrw: number | null; committedKrw: number | null; settledKrw: number | null }
export interface BoardCard {
  id: string; title: string | null; topic: string | null; purpose: string; format: string; state: string; stateReasons: string[];
  column: BoardColumnKey; executionMode: string; location: 'LOCAL' | 'CLOUD' | 'HYBRID'; node: string | null;
  flowKeyframes?: FlowKeyframeProgress | null;
  progress: { done: number; total: number } | null; createdAt: string; updatedAt: string; elapsedSec: number; inStateSec: number;
  cost: CostView; renderId: string | null;
}
export interface Board { columns: { key: Exclude<BoardColumnKey, 'BLOCKED' | 'DONE'>; total: number; cards: BoardCard[] }[]; blocked: BoardCard[]; generatedAt: string }

export interface LocalQueue {
  worker: {
    status: 'connected' | 'disconnected'; lastHeartbeatAt: string | null; device: string | null; models: string[]; memoryPressure: string | null; concurrency: number;
    readiness?: string | null; slots?: { max: number; busy: number; queued: number } | null;
    swapBytes?: number | null; unifiedMemoryBytes?: number | null; mlxPeakBytes?: number | null;
  };
  running: {
    projectId: string; title: string | null; sceneId: string | null; modelKey: string; startedAt: string | null; elapsedSec: number | null;
    nodeKey?: string | null; capability?: string | null; worker?: { state: string; progress: number } | null;
  }[];
  queued: { projectId: string; title: string | null; node: string | null; position: number }[];
  mode?: 'local' | 'mock' | 'legacy' | null;
  source: 'derived' | 'worker'; generatedAt: string;
}

/** GET /v1/health: which execution backend the API wired (public, no worker URL or token). */
export interface Health {
  status: string; store: string;
  inference: {
    mode: 'local' | 'mock' | 'legacy'; renderer: 'ffmpeg' | 'mock'; mockProviders: boolean; localWorker: 'connected' | 'unavailable' | 'not_configured';
    localProfiles: { profileKey: string; capabilities: string[]; runnable: boolean }[];
  } | null;
}

export interface ProjectBrief { id: string; title: string | null; purpose: string; state: string; stateReasons: string[]; updatedAt: string }
export interface DashboardSummary {
  counts: { reviewWaiting: number; conceptsWaiting: number; claimCandidates: number; blocked: number; failed: number; unreadNotifications: number };
  inProduction: Record<'PLANNING' | 'GENERATING' | 'REVIEW' | 'APPROVED' | 'SCHEDULED', number>;
  review: ProjectBrief[]; blocked: ProjectBrief[];
  attention: { id: string; kind: string; severity: string; title: string; href: string | null; createdAt: string }[];
  todayPosts: { id: string; projectId: string; title: string | null; platform: string; kind: string; state: string; scheduledAtUtc: string }[];
  gpu: { status: 'connected' | 'disconnected'; running: number; queued: number };
  costs: { month: string; committedKrw: number | null; settledKrw: number | null; monthlyCapKrw: number | null };
  commission7d: { confirmedKrw: number | null; pendingKrw: number | null };
  generatedAt: string;
}

export interface NotificationItem { id: string; kind: string; severity: string; entityType: string; entityId: string; title: string; body: string; href: string | null; createdAt: string; readAt: string | null }
export interface NotificationPage { items: NotificationItem[]; total: number; unread: number; nextCursor: string | null }
export interface NotificationSettings { settings: { kind: string; enabled: boolean; mandatory: boolean }[]; webPush: { available: boolean } }

export interface CostsReport {
  month: string | null; months: string[];
  totals: CostView & { projects: number; unknown: number };
  caps: { dailyKrw: number | null; monthlyKrw: number | null };
  projects: (CostView & { projectId: string; title: string | null; purpose: string; state: string; createdAt: string })[];
}

export interface SupportMatrix {
  combos: { purpose: string; format: string }[];
  purposes: { purpose: string; formats: string[] }[];
  styles: string[]; executionModes: string[]; productRenderModes: string[]; durationSec: { min: number; max: number }; conceptCount: number;
  features: { affiliateVideos: boolean; clientAd: boolean; partnersApi: boolean; subIdAttribution: boolean; landingPublic: boolean; publishing: string; segmentationModel: boolean };
}
export interface PlatformFlags {
  partners: { apiEnabled: boolean; mockAdapter: boolean; subIdAttribution: boolean; verifiedAt: string | null };
  landing: { enabled: boolean; partnersActivityUrl: string | null; partnersActivityRegisteredAt: string | null };
  publishing: { adapter: 'disabled' | 'mock' | 'live' };
  segmentationModel: boolean;
  clientAd: false;
}
export interface PlatformSettings { flags: PlatformFlags; effective: { landingPublic: boolean } }

// lib/api.ts RequestOptions has no 'PUT' yet; fetch accepts it as-is.
const PUT = 'PUT' as unknown as RequestOptions['method'];
const q = (o: Record<string, string | undefined>) => {
  const s = new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => !!e[1])).toString();
  return s ? `?${s}` : '';
};
const id = encodeURIComponent;

export const opsApi = {
  dashboard: (signal?: AbortSignal) => apiFetch<DashboardSummary>('/v1/dashboard/summary', { signal }),
  board: (purpose?: string, signal?: AbortSignal) => apiFetch<Board>(`/v1/board${q({ purpose })}`, { signal }),
  queue: (signal?: AbortSignal) => apiFetch<LocalQueue>('/v1/workers/local/queue', { signal }),
  health: (signal?: AbortSignal) => apiFetch<Health>('/v1/health', { signal }),
  cancel: (projectId: string) => apiFetch<BoardCard>(`/v1/projects/${id(projectId)}/cancel`, { method: 'POST' }),
  notifications: (f: { unread?: boolean; kind?: string; cursor?: string; limit?: number }, signal?: AbortSignal) =>
    apiFetch<NotificationPage>(`/v1/notifications${q({ unread: f.unread ? 'true' : undefined, kind: f.kind, cursor: f.cursor, limit: f.limit ? String(f.limit) : undefined })}`, { signal }),
  read: (nid: string) => apiFetch<NotificationItem>(`/v1/notifications/${id(nid)}/read`, { method: 'POST' }),
  readAll: () => apiFetch<{ updated: number }>('/v1/notifications/read-all', { method: 'POST', body: {} }),
  notificationSettings: (signal?: AbortSignal) => apiFetch<NotificationSettings>('/v1/notifications/settings', { signal }),
  putNotificationSettings: (settings: { kind: string; enabled: boolean }[]) => apiFetch<NotificationSettings>('/v1/notifications/settings', { method: PUT, body: { settings } }),
  costs: (month?: string, signal?: AbortSignal) => apiFetch<CostsReport>(`/v1/costs${q({ month })}`, { signal }),
  supportMatrix: (signal?: AbortSignal) => apiFetch<SupportMatrix>('/v1/support-matrix', { signal }),
  settings: (signal?: AbortSignal) => apiFetch<PlatformSettings>('/v1/platform/settings', { signal }),
  putSettings: (patch: unknown) => apiFetch<PlatformSettings>('/v1/platform/settings', { method: PUT, body: patch }),
};

export const NOTIFICATION_KIND_LABEL: Record<string, string> = {
  REVIEW_REQUIRED: '검수 대기', CONCEPTS_READY: '시안 선택 대기', FAILED: '실패', BLOCKED: '차단', PRICE_CHANGED: '가격·품절 변동',
  RIGHTS_EXPIRING: '권리 만료', CLAIM_EXPIRING: 'claim 만료', TOKEN_EXPIRING: '토큰 만료', BUDGET: '예산', AUTHORIZATION_REQUIRED: '허가 요청',
  POST_CANCELED: '게시 취소', POST_PUBLISHED: '게시 완료', POST_FAILED: '게시 실패', MANUAL_POST_DUE: '수동 게시 예정',
};
