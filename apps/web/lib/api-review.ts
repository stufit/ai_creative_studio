import type { FlowKeyframeRegistration } from './types';
import { API_BASE, apiFetch } from './api';

/** Review screens (W08) — response shapes of apps/api/src/platform/review. */

export interface ReviewListItem {
  id: string; title: string; purpose: string; format: string; executionMode: string; state: string; stateReasons: string[];
  reviewStatus: 'PENDING' | 'COMPLETED';
  renderId: string | null; sceneCount: number; qaAverage: number | null; hardFailCount: number; updatedAt: string; createdAt: string;
}
export interface ReviewScene {
  index: number; sceneId: string; purpose: string; renderStrategy: string; startMs: number; durationMs: number; visualDescription: string;
  onScreenText: string; fictionalDepiction: boolean; claimIds: string[]; generationNo: number;
  qa: { passed: boolean; score: number | null; hardFails: string[] } | null; locked: boolean; regenerating: boolean; model: string | null; mock: boolean | null;
  original: { assetId: string; sha256: string; mime: string; size: number } | null;
  composite: { sourceSha256: string; sourceMatchesOriginal: boolean } | null; feedbackToday: number;
}
export interface ReviewRender {
  id: string; version: number; sha256: string; bytes: number; probe: { width?: number; height?: number; fps?: number; durationMs?: number; [k: string]: unknown } | null;
  editSpecHash: string; mock: boolean; playable: boolean; cause: string | null; parentRenderId: string | null; createdAt: string | null;
}
export interface CheckItem { key: string; label: string; status: 'pass' | 'fail' | 'warn' | 'info'; detail: string }
export interface ReviewPost { id: string; channelId: string | null; platform: string; kind: string; state: string; stateReason: string | null; scheduledAtUtc: string | null; scheduleLocal: string | null }
export interface FeedbackRecord {
  id: string; sceneId: string; sceneIds: string[]; text: string; authorId: string; createdAt: string; baseRenderId: string; resultRenderId: string | null;
  state: 'REJECTED_BY_POLICY' | 'QUEUED' | 'DONE' | 'FAILED'; estimateKrw: number | null; estimateSec: number | null; actualCostKrw: number | null; invalidatedApprovalId: string | null;
}
export interface ExplainerSource {
  ref: number; url: string; title: string; excerpt: string | null;
  provenance?: { provider: 'WIKIPEDIA_KO'; revision: string; retrievedAt: string } | null;
}
export interface ExplainerReview {
  category: string; path: string; hook: string; forbiddenTerms: string[]; factCheckRequired: boolean; sources: ExplainerSource[];
  subject: { ko: string; en: string } | null; inboxBriefId: string | null; inboxBriefHash: string | null; angle: string | null; factGate: { ran: boolean; modelKey: string | null } | null; styleNotes?: string[];
  lines: {
    sceneId: string; purpose: string; text: string; intent: string | null; sources: ExplainerSource[]; media: 'CLIP' | 'STILL' | 'KEN_BURNS' | 'OPTICS_DIAGRAM' | null;
    hint: string | null; claimVerdict: string | null; lineFact: string | null; grammar: string | null;
    fallback: { codes: string[]; generationNo: number } | null; keyframeCheck: { passed: boolean; codes: string[]; seed?: number; subjectChecked: boolean } | null;
    keyframeModel?: string | null; clipModel?: string | null; flowKeyframe?: FlowKeyframeRegistration | null;
    clipCheck: { passed: boolean; codes: string[] } | null; generationNo: number;
  }[];
}
export interface CompletedReview { id: string; renderId: string; completedAt: string }
export interface ReviewDetail {
  role: string;
  permissions: { approve: boolean; feedback: boolean; editCaption: boolean; grantPublish: boolean };
  project: {
    id: string; title: string; state: string; stateReasons: string[]; version: number; purpose: string; format: string; style: string; executionMode: string;
    durationSec: number; caption: string; commercial: boolean; renderId: string | null; approvedRenderId: string | null; updatedAt: string;
  };
  render: ReviewRender | null;
  renders: (ReviewRender | null)[];
  scenes: ReviewScene[];
  hardFails: { source: string; code: string; sceneId?: string }[];
  approvable: { ok: boolean; blockers: string[] };
  compliance: { passed: boolean; hardFailCodes: string[]; policyVersion: string } | null;
  finalQa: { technical: string[]; score: number | null; passed: boolean } | null;
  claims: { claimId: string; text: string; status: string; expiresAt: string | null }[];
  disclosures: { code: string; text: string }[];
  checklist: CheckItem[];
  /** Narrated explainers (ENTERTAINMENT × WHAT_IF): sources and the line of each scene with its beat's sources. */
  explainer?: ExplainerReview | null;
  product: { name: string; source: string } | null;
  originals: { assetId: string; kind: string; mime: string; sha256: string; size: number }[];
  channels: {
    id: string; platform: string; displayName: string | null; publishMode: 'API' | 'MANUAL';
    /** false = some rights record of the project does not allow this platform (approval is refused). */
    rightsAllowed: boolean; blockedBy: { rightsId: string; label: string | null }[];
  }[];
  publishAuthorized: boolean;
  reviewVersion: string | null;
  completedReview: CompletedReview | null;
  approval: { id: string; renderId: string; bindingHash: string; channelIds: string[]; approvedAt: string } | null;
  approvals: { id: string; renderId: string; kind: string; approvedAt: string; revokedAt: string | null; revokeReason: string | null }[];
  posts: ReviewPost[];
  costs: { maxCostKrw: number; committedKrw: number; settledKrw: number };
  feedback: FeedbackRecord[];
  feedbackRules: { maxChars: number; dailyLimit: number; previewTtlSec: number };
}
export interface FeedbackPreview {
  token: string; expiresAt: string; sceneIds: string[]; text: string; policy: { rule: string; passed: boolean }[];
  steps: { sceneId: string; capability: string; modelKey: string | null; location: 'LOCAL' | 'CLOUD' | null; billing: string | null; estimateKrw: number | null; estimateSec: number | null }[];
  estimateKrw: number | null; estimateSec: number | null; executionMode: string;
  budget: { maxCostKrw: number; committedKrw: number; remainingKrw: number };
  paidAuthorizationRequired: boolean; queueAhead: number | null;
  invalidates: { approvals: number; activePosts: number; recheck: string[] };
  usage: { today: number; limit: number };
}
export interface ApproveResult { approvalId: string; bindingHash: string; authorizationId: string | null; state: string; posts: ReviewPost[] }

const enc = encodeURIComponent;
export const reviewApi = {
  list: () => apiFetch<{ items: ReviewListItem[] }>('/v1/review'),
  get: (id: string) => apiFetch<ReviewDetail>(`/v1/review/${enc(id)}`),
  complete: (id: string, body: { renderId: string; reviewVersion: string; checklist: { watchedToEnd: boolean; factChecked: boolean } }) =>
    apiFetch<CompletedReview>(`/v1/review/${enc(id)}/complete`, { method: 'POST', body }),
  approve: (id: string, body: { renderId: string; reviewId: string; channelIds: string[]; scheduleAt?: Record<string, string | null>; grantPublish: boolean }) =>
    apiFetch<ApproveResult>(`/v1/review/${enc(id)}/approve`, { method: 'POST', body }),
  grantPublish: (id: string, approvalId: string) =>
    apiFetch<{ authorizationId: string }>(`/v1/projects/${enc(id)}/authorizations`, { method: 'POST', body: { kind: 'PUBLIC_PUBLISH', approvalId } }),
  caption: (id: string, caption: string) =>
    apiFetch<{ caption: string; state: string; approvalRevoked: boolean; canceledPosts: number }>(`/v1/review/${enc(id)}/caption`, { method: 'PATCH', body: { caption } }),
  previewFeedback: (id: string, sceneId: string, text: string, adjacentSceneIds: string[] = []) =>
    apiFetch<FeedbackPreview>(`/v1/review/${enc(id)}/scenes/${enc(sceneId)}/feedback/preview`, { method: 'POST', body: { text, adjacentSceneIds } }),
  commitFeedback: (id: string, sceneId: string, token: string, text: string) =>
    apiFetch<{ feedback: FeedbackRecord; revokedApprovalIds: string[]; canceledPosts: number; state: string }>(`/v1/review/${enc(id)}/scenes/${enc(sceneId)}/feedback/commit`, { method: 'POST', body: { token, text } }),
  reject: (id: string, renderId: string, reason: string) =>
    apiFetch<{ state: string; stateReasons: string[]; canceledPosts: number }>(`/v1/review/${enc(id)}/reject`, { method: 'POST', body: { renderId, reason } }),
  renderUrl: (id: string, renderId: string) => `${API_BASE}/v1/review/${enc(id)}/renders/${enc(renderId)}/content`,
  assetUrl: (id: string, assetId: string) => `${API_BASE}/v1/review/${enc(id)}/assets/${enc(assetId)}/content`,
};
