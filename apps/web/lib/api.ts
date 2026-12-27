import type {
  ClientReviewLinkCreated, ClientReviewView, Health, Me, ProjectCosts, ProjectDetail, ProjectSummary, ApiIssue,
} from './types';

/**
 * Browser-side API client. Every call goes to same-origin /api/* (proxied to apps/api by next.config.mjs) with the
 * HttpOnly session cookie. The server re-checks identity, role and workspace on every request; anything the UI hides
 * based on role is a convenience, not a control.
 */
export const API_BASE = '/api';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly issues: ApiIssue[] = [], readonly reason: string | null = null) {
    super(message);
    this.name = 'ApiError';
  }
  get unauthenticated(): boolean { return this.status === 401; }
}

/** Korean message for an error, for toasts and alerts. Field-level issues stay on `issues`. */
export function errorMessage(e: unknown): string {
  if (!(e instanceof ApiError)) return '서버에 연결하지 못했습니다. 잠시 후 다시 시도하세요.';
  switch (e.status) {
    case 401: return '로그인이 필요합니다.';
    case 403: return '이 작업을 할 권한이 없습니다.';
    case 404: return '찾을 수 없거나 접근할 수 없는 항목입니다.';
    // Domain refusals that already carry a Korean explanation (e.g. RIGHTS_PLATFORM_NOT_ALLOWED) are shown as is.
    case 409: return /[가-힣]/.test(e.message) ? e.message : `현재 상태에서는 할 수 없는 작업입니다. (${e.reason ?? e.message})`;
    case 422: return '입력값을 확인하세요.';
    case 429: return e.message || '요청이 너무 많습니다. 잠시 후 다시 시도하세요.';
    default: return e.status >= 500 ? '서버 오류가 발생했습니다.' : e.message;
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  idempotencyKey?: string;
  signal?: AbortSignal;
  /** Default true: a 401 sends the browser to /login and keeps the current path in `next`. */
  redirectOnUnauthenticated?: boolean;
}

export async function apiFetch<T>(path: string, o: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (o.body !== undefined) headers['Content-Type'] = 'application/json';
  if (o.idempotencyKey) headers['Idempotency-Key'] = o.idempotencyKey;
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: o.method ?? 'GET', headers, credentials: 'same-origin', cache: 'no-store', signal: o.signal,
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
    });
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK', '서버에 연결하지 못했습니다.');
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null) as Record<string, unknown> | null;
  if (!res.ok) {
    const err = new ApiError(res.status, String(data?.code ?? 'HTTP_' + res.status), String(data?.message ?? res.statusText), (data?.issues as ApiIssue[]) ?? [], (data?.reason as string) ?? null);
    if (err.unauthenticated && o.redirectOnUnauthenticated !== false && typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
      window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
    }
    throw err;
  }
  return data as T;
}

/** New key per user action; reuse the same key when retrying that action so the server runs it once (T02). */
export const newIdempotencyKey = (): string => crypto.randomUUID();

export const api = {
  health: () => apiFetch<Health>('/v1/health', { redirectOnUnauthenticated: false }),
  auth: {
    login: (email: string, password: string) => apiFetch<Me & { token: string }>('/v1/auth/login', { method: 'POST', body: { email, password }, redirectOnUnauthenticated: false }),
    logout: () => apiFetch<void>('/v1/auth/logout', { method: 'POST', redirectOnUnauthenticated: false }),
    me: () => apiFetch<Me>('/v1/auth/me'),
    switchWorkspace: (workspaceId: string) => apiFetch<Me>('/v1/auth/workspace', { method: 'POST', body: { workspaceId } }),
  },
  projects: {
    list: () => apiFetch<{ projects: ProjectSummary[] }>('/v1/projects'),
    get: (id: string, signal?: AbortSignal) => apiFetch<ProjectDetail>(`/v1/projects/${encodeURIComponent(id)}`, { signal }),
    completeFlow: (id: string, version: number) => apiFetch<{ duplicate: boolean }>(`/v1/projects/${encodeURIComponent(id)}/flow-keyframes/complete`, { method: 'POST', body: { version } }),
    create: (request: unknown) => apiFetch<ProjectDetail>('/v1/projects', { method: 'POST', body: request }),
    run: (id: string, idempotencyKey: string) => apiFetch<{ projectId: string; accepted: boolean; duplicate: boolean }>(`/v1/projects/${encodeURIComponent(id)}/run`, { method: 'POST', idempotencyKey }),
    costs: (id: string) => apiFetch<ProjectCosts>(`/v1/projects/${encodeURIComponent(id)}/costs`),
    regenerateScene: (id: string, sceneId: string) => apiFetch<{ accepted: boolean }>(`/v1/projects/${encodeURIComponent(id)}/scenes/${encodeURIComponent(sceneId)}/regenerate`, { method: 'POST' }),
    approve: (id: string, renderId: string, channelIds: string[]) => apiFetch<{ approvalId: string; bindingHash: string }>(`/v1/projects/${encodeURIComponent(id)}/renders/${encodeURIComponent(renderId)}/approve`, { method: 'POST', body: { channelIds } }),
    createClientReviewLink: (id: string, input: { clientLabel?: string; expiresInHours?: number }) => apiFetch<ClientReviewLinkCreated>(`/v1/projects/${encodeURIComponent(id)}/client-review-links`, { method: 'POST', body: input }),
    revokeClientReviewLink: (id: string, linkId: string) => apiFetch<void>(`/v1/projects/${encodeURIComponent(id)}/client-review-links/${encodeURIComponent(linkId)}`, { method: 'DELETE' }),
  },
  /** Customer link: no session, the token is the credential. Never redirect a customer to the staff login. */
  clientReview: {
    view: (token: string) => apiFetch<ClientReviewView>(`/v1/client-review/${encodeURIComponent(token)}`, { redirectOnUnauthenticated: false }),
    decide: (token: string, input: { decision: 'APPROVED' | 'CHANGES_REQUESTED'; reviewerName: string; feedback?: string }) =>
      apiFetch<{ revisionNo: number; decision: string; at: string }>(`/v1/client-review/${encodeURIComponent(token)}/decision`, { method: 'POST', body: input, redirectOnUnauthenticated: false }),
    assetUrl: (token: string, assetId: string) => `${API_BASE}/v1/client-review/${encodeURIComponent(token)}/assets/${encodeURIComponent(assetId)}/content`,
  },
};
