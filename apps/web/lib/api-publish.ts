import { API_BASE, ApiError, apiFetch, errorMessage } from './api';

/** Typed client for the publish feature: library (W02/W03), posts (W09), channels (W10). */

export type PostPlatform = 'YOUTUBE' | 'INSTAGRAM' | 'TIKTOK' | 'OTHER';
export type PostKind = 'API' | 'MANUAL_SYSTEM' | 'EXTERNAL';
export type PostState = 'SCHEDULED' | 'PUBLISHING' | 'PUBLISHED' | 'FAILED' | 'PUBLISH_UNKNOWN' | 'RECONCILING' | 'CANCELED' | 'BLOCKED' | 'MANUAL_PENDING' | 'REMOVED';
export type PublishAdapter = 'disabled' | 'mock' | 'live';
export type PostTab = 'SCHEDULED' | 'PUBLISHED' | 'PROBLEM' | 'MANUAL' | 'CLOSED';

export interface PostView {
  id: string; projectId: string; projectTitle: string | null; projectState: string | null;
  renderId: string | null; renderVersion: number | null; renderSha256: string | null;
  channelId: string | null; channelName: string | null; publishMode: 'API' | 'MANUAL' | null; platform: PostPlatform; kind: PostKind; state: PostState; stateReason: string | null;
  approvalId: string | null; systemApproval: boolean; url: string | null; externalPostId: string | null;
  scheduledAtUtc: string | null; scheduleLocal: string | null; publishedAt: string | null; removedAt: string | null; createdAt: string | null;
  /** null = no data (never 0). */
  views7d: number | null;
}

export interface PlatformChip { platform: PostPlatform; status: 'PUBLISHED' | 'LINKED' | 'SCHEDULED' | 'MANUAL_PENDING' | 'FAILED'; state: PostState; kind: PostKind }
export interface LibraryItem {
  id: string; title: string; purpose: string; origin: 'SYSTEM' | 'EXTERNAL'; state: string; stateGroup: string; stateReasons: string[];
  archived: boolean; archivedAt: string | null; createdAt: string; format: string; productVersionId: string | null;
  latestVersion: number | null; approvedVersion: number | null; thumbnailUrl: string | null;
  platforms: PlatformChip[]; postCount: number; views7d: number | null;
}
export interface LibraryResponse { items: LibraryItem[]; total: number; counts: Record<string, number> }
export interface LibraryQuery { purpose?: string; state?: string; platform?: string; archived?: 'exclude' | 'include' | 'only'; q?: string; noApproval?: boolean }

export interface LinkPolicy { profileLinkOnly: boolean; noRedirectOrCloaking: boolean; disclosureShown: boolean; note: string | null; checkedAt: string | null; checkedBy: string | null }
export interface ChannelView {
  id: string; platform: PostPlatform; runtimePlatform: string; displayName: string | null; publishMode: 'API' | 'MANUAL'; enabled: boolean;
  status: string; scopes: string[]; tokenExpiresAt: string | null; tokenDaysLeft: number | null; tokenState: 'OK' | 'EXPIRING' | 'EXPIRED' | null;
  profileUrl: string | null; profileLinkVerifiedAt: string | null; testUploadVerifiedAt: string | null; lastPublishedAt: string | null;
  linkPolicy: LinkPolicy; linkPolicyComplete: boolean;
}

export interface RenderVersion {
  id: string; version: number; cause: string | null; parentRenderId: string | null; parentVersion: number | null; sha256: string; bytes: number;
  createdAt: string | null; mock: boolean; current: boolean; approved: boolean;
  approvals: { id: string; channelIds: string[]; approvedAt: string; revokedAt: string | null; revokeReason: string | null }[];
}
export interface VideoDetail {
  role: string;
  video: {
    id: string; title: string; purpose: string; format: string; origin: 'SYSTEM' | 'EXTERNAL'; state: string; stateGroup: string; stateReasons: string[];
    archived: boolean; archivedAt: string | null; createdAt: string; caption: string; disclosures: { code: string; text: string }[];
    external: { url?: string; thumbnailUrl?: string; publishedAt?: string; note?: string } | null;
    renderId: string | null; approvedRenderId: string | null; views7d: number | null;
  };
  product: { id: string; name: string; source: string } | null;
  renders: RenderVersion[];
  approval: { id: string; renderId: string; renderVersion: number | null; approvedAt: string; channelIds: string[] } | null;
  posts: PostView[];
  channels: ChannelView[];
}
export interface DownloadInfo {
  fileName: string; uri: string; sha256: string; bytes: number; mock: boolean; version: number;
  channel: { id: string; platform: PostPlatform; displayName: string | null }; caption: string; disclosures: { code: string; text: string }[];
}
export interface PostsResponse { posts: PostView[]; counts: Record<PostTab, number>; adapter: PublishAdapter }
export interface ChannelsResponse { channels: ChannelView[]; adapter: PublishAdapter; manualPlatforms: PostPlatform[]; apiPlatforms: PostPlatform[]; tokenWarnDays: number }

const e = encodeURIComponent;
const qs = (o: Record<string, string | number | boolean | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '' && v !== false) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const publishApi = {
  library: (q: LibraryQuery = {}, signal?: AbortSignal) => apiFetch<LibraryResponse>(`/v1/library${qs({ ...q })}`, { signal }),
  video: (id: string, signal?: AbortSignal) => apiFetch<VideoDetail>(`/v1/library/${e(id)}`, { signal }),
  updateVideo: (id: string, patch: { title?: string; archived?: boolean }) => apiFetch<{ id: string; archived: boolean }>(`/v1/library/${e(id)}`, { method: 'PATCH', body: patch }),
  download: (projectId: string, renderId: string, channelId: string) => apiFetch<DownloadInfo>(`/v1/library/${e(projectId)}/renders/${e(renderId)}/download${qs({ channelId })}`),
  registerExternal: (input: { title: string; platform: PostPlatform; url: string; purpose?: string; thumbnailUrl?: string; publishedAt?: string | null; note?: string; channelId?: string }) =>
    apiFetch<{ project: { id: string; title: string }; post: PostView }>('/v1/external-videos', { method: 'POST', body: input }),

  posts: (q: { tab?: PostTab; from?: string; to?: string; platform?: string; projectId?: string } = {}, signal?: AbortSignal) => apiFetch<PostsResponse>(`/v1/posts${qs(q)}`, { signal }),
  reschedule: (id: string, scheduledAt: string) => apiFetch<PostView>(`/v1/posts/${e(id)}/schedule`, { method: 'PATCH', body: { scheduledAt } }),
  cancel: (id: string) => apiFetch<PostView>(`/v1/posts/${e(id)}/cancel`, { method: 'POST' }),
  manualLink: (id: string, url: string, publishedAt?: string | null) => apiFetch<PostView>(`/v1/posts/${e(id)}/manual-link`, { method: 'POST', body: { url, publishedAt } }),
  manualPost: (input: { projectId: string; renderId: string; channelId: string; url: string; publishedAt?: string | null }) => apiFetch<PostView>('/v1/posts/manual', { method: 'POST', body: input }),
  reconcile: (id: string, input: { outcome?: 'PUBLISHED' | 'FAILED'; url?: string; externalPostId?: string }) => apiFetch<PostView>(`/v1/posts/${e(id)}/reconcile`, { method: 'POST', body: input }),
  remove: (id: string) => apiFetch<PostView>(`/v1/posts/${e(id)}/remove`, { method: 'POST' }),
  publishNow: (id: string) => apiFetch<{ projectState: string; posts: PostView[] }>(`/v1/posts/${e(id)}/publish-now`, { method: 'POST' }),

  channels: (signal?: AbortSignal) => apiFetch<ChannelsResponse>('/v1/channels', { signal }),
  addManualChannel: (input: { platform: PostPlatform; displayName: string; profileUrl?: string }) => apiFetch<ChannelView>('/v1/channels/manual', { method: 'POST', body: input }),
  connectChannel: (input: { platform: PostPlatform; displayName: string; profileUrl?: string }) => apiFetch<ChannelView>('/v1/channels/connect', { method: 'POST', body: input }),
  updateChannel: (id: string, patch: { displayName?: string; profileUrl?: string | null }) => apiFetch<ChannelView>(`/v1/channels/${e(id)}`, { method: 'PATCH', body: patch }),
  disconnect: (id: string) => apiFetch<ChannelView>(`/v1/channels/${e(id)}/disconnect`, { method: 'POST' }),
  testUpload: (id: string) => apiFetch<ChannelView & { externalTestId: string }>(`/v1/channels/${e(id)}/test-upload`, { method: 'POST' }),
  verifyProfileLink: (id: string) => apiFetch<ChannelView>(`/v1/channels/${e(id)}/profile-link/verify`, { method: 'POST', body: {} }),
  // apiFetch has no PUT; the link-policy route accepts PUT only, so it goes through fetch directly.
  setLinkPolicy: (id: string, p: { profileLinkOnly: boolean; noRedirectOrCloaking: boolean; disclosureShown: boolean; note?: string }) => putJson<ChannelView>(`/v1/channels/${e(id)}/link-policy`, p),
};

async function putJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, { method: 'PUT', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, credentials: 'same-origin', cache: 'no-store', body: JSON.stringify(body) });
  const data = await res.json().catch(() => null) as Record<string, unknown> | null;
  if (!res.ok) throw new ApiError(res.status, String(data?.code ?? `HTTP_${res.status}`), String(data?.message ?? res.statusText), [], (data?.reason as string) ?? null);
  return data as T;
}

/** Korean text for the server's refusal reasons on this feature's screens. */
export const PUBLISH_REASON: Record<string, string> = {
  RENDER_NOT_APPROVED: '승인된 버전만 게시용으로 내려받을 수 있습니다.',
  CHANNEL_NOT_BOUND: '이 버전은 해당 채널 게시 승인이 없습니다 — 검수 화면에서 채널을 추가한 뒤 다시 승인하세요.',
  RENDER_APPROVAL: '현재 유효한 승인이 없습니다. 검수 화면에서 다시 승인하세요.',
  PUBLISH_DISABLED: 'API 게시가 꺼져 있습니다(설정 > 기능 상태). 게시물은 예약 상태로 남습니다.',
  PUBLISH_LIVE_NOT_IMPLEMENTED: '실제 게시 어댑터는 아직 구현되지 않았습니다.',
  PUBLIC_PUBLISH: '소유자의 공개 발행 허가가 필요합니다.',
  BOUND_DATA_CHANGED: '승인 후 내용이 바뀌어 승인이 무효화되었습니다. 다시 검수하세요.',
  SYSTEM_RENDER_NOT_EXTERNAL: '시스템이 만든 영상은 외부 영상으로 등록할 수 없습니다. 승인 후 수동 게시 경로를 쓰세요.',
  DUPLICATE: '이미 등록된 링크입니다.',
  OAUTH_NOT_AVAILABLE: 'OAuth 연결은 아직 제공되지 않습니다. 개발 환경에서는 게시 어댑터를 “모의”로 바꾸면 모의 연결을 만들 수 있습니다.',
  MANUAL_CHANNEL: '수동 채널은 API 업로드가 없습니다.',
  NOT_SCHEDULED: '예약 상태인 게시물만 가능합니다.',
  NO_API_CHANNEL: '승인에 API 채널이 없습니다.',
};

/** Error text for this feature: a known refusal reason in Korean, else the shared message. */
export function publishError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.reason && PUBLISH_REASON[err.reason]) return PUBLISH_REASON[err.reason]!;
    if (err.status === 422 && err.issues.length) return `입력값을 확인하세요: ${err.issues.map((i) => `${i.path} ${i.message}`).join(', ')}`;
  }
  return errorMessage(err);
}
