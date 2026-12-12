import { cookies } from 'next/headers';
import type { Me } from './types';

/** Server components call the API directly (loopback) and forward only the session cookie. */
const API = process.env.ACS_API_URL ?? 'http://127.0.0.1:4000';
const SESSION_COOKIE = 'acs_session';

export async function serverFetch(path: string): Promise<Response> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return fetch(`${API}${path}`, {
    cache: 'no-store',
    headers: { Accept: 'application/json', ...(token ? { Cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}` } : {}) },
  });
}

export type SessionResult = { kind: 'ok'; me: Me } | { kind: 'unauthenticated' } | { kind: 'unavailable'; message: string };

/** Who is signed in, or why nobody is. The API is the authority; this only decides what to render. */
export async function getSession(): Promise<SessionResult> {
  if (!(await cookies()).get(SESSION_COOKIE)) return { kind: 'unauthenticated' };
  try {
    const res = await serverFetch('/v1/auth/me');
    if (res.status === 401) return { kind: 'unauthenticated' };
    if (!res.ok) return { kind: 'unavailable', message: `HTTP ${res.status}` };
    return { kind: 'ok', me: (await res.json()) as Me };
  } catch {
    return { kind: 'unavailable', message: 'API 서버에 연결하지 못했습니다' };
  }
}
