import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Role } from '@acs/contracts';
import type { Actor, Studio } from '@acs/orchestrator';

/**
 * P1-AUTH: password login + server-side sessions (opaque token in an HttpOnly cookie, or `Authorization: Bearer`).
 * Users and sessions live in process memory in this phase; roles come from the studio's workspace memberships,
 * so every domain check (OWNER/OPERATOR/CLIENT_REVIEWER/VIEWER) is still made by the Studio on each request.
 * OAuth and a durable user/session table are follow-up work (docs/IMPLEMENTATION_TASKS.md P1-AUTH).
 */
export interface UserRecord { id: string; email: string; displayName: string; passwordHash: string }
export interface Session { id: string; tokenHash: string; userId: string; workspaceId: string; createdAt: number; expiresAt: number }
export interface WorkspaceMembership { workspaceId: string; role: Role; clientId: string | null }

export const SESSION_COOKIE = 'acs_session';
const SESSION_TTL_MS = 12 * 3_600_000;
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

export function hashPassword(password: string, salt = randomBytes(16).toString('hex')): string {
  return `scrypt$${salt}$${scryptSync(password, salt, 32).toString('hex')}`;
}
export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, salt, hex] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hex) return false;
  const a = Buffer.from(hex, 'hex'), b = scryptSync(password, salt, 32);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Fictional demo accounts that mirror the seeded memberships (packages/orchestrator fixtures). Never production data. */
export const DEMO_USERS: { id: string; email: string; displayName: string }[] = [
  { id: 'user_owner', email: 'owner@demo.local', displayName: '데모 소유자' },
  { id: 'user_operator', email: 'operator@demo.local', displayName: '데모 운영자' },
  { id: 'user_viewer', email: 'viewer@demo.local', displayName: '데모 열람자' },
  { id: 'user_client', email: 'client@demo.local', displayName: '데모 고객 검수자' },
  { id: 'user_other', email: 'other@demo.local', displayName: '다른 워크스페이스 소유자' },
];

export class AuthService {
  private readonly users = new Map<string, UserRecord>();
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly studio: Studio, private readonly now: () => number = Date.now) {}

  /** ACS_SEED_DEMO=true: demo users get ACS_DEV_PASSWORD (default `demo1234`). Logged so nobody mistakes it for real auth. */
  seedDemoUsers(password: string): void {
    for (const u of DEMO_USERS) this.addUser({ ...u, password });
  }
  addUser(u: { id?: string; email: string; displayName: string; password: string }): UserRecord {
    const email = u.email.trim().toLowerCase();
    if ([...this.users.values()].some((x) => x.email === email)) throw new Error(`user ${email} exists`);
    const rec: UserRecord = { id: u.id ?? randomUUID(), email, displayName: u.displayName, passwordHash: hashPassword(u.password) };
    this.users.set(rec.id, rec);
    return rec;
  }
  user(id: string): UserRecord | undefined { return this.users.get(id); }

  /** Memberships come from the studio store (in-memory mode). Durable mode has no login yet. */
  memberships(userId: string): WorkspaceMembership[] {
    if (this.studio.durable) return [];
    return this.studio.store.members.filter((m) => m.userId === userId).map((m) => ({ workspaceId: m.workspaceId, role: m.role, clientId: m.clientId ?? null }));
  }
  membership(actor: Actor): WorkspaceMembership | undefined {
    return this.memberships(actor.userId).find((m) => m.workspaceId === actor.workspaceId);
  }

  /** Same answer for unknown email and wrong password. */
  login(email: string, password: string, workspaceId?: string): { token: string; session: Session } | undefined {
    const user = [...this.users.values()].find((u) => u.email === String(email ?? '').trim().toLowerCase());
    // Always run scrypt so timing does not reveal whether the email exists.
    const ok = verifyPassword(String(password ?? ''), user?.passwordHash ?? hashPassword('x', '00'));
    if (!user || !ok) return undefined;
    const ms = this.memberships(user.id);
    const m = (workspaceId && ms.find((x) => x.workspaceId === workspaceId)) || ms[0];
    if (!m) return undefined;
    return this.issue(user.id, m.workspaceId);
  }
  private issue(userId: string, workspaceId: string): { token: string; session: Session } {
    const token = randomBytes(32).toString('base64url');
    const at = this.now();
    const session: Session = { id: randomUUID(), tokenHash: sha256(token), userId, workspaceId, createdAt: at, expiresAt: at + SESSION_TTL_MS };
    this.sessions.set(session.tokenHash, session);
    return { token, session };
  }

  /** Sliding expiry; a session whose membership was removed stops working immediately. */
  resolve(token: string | undefined): Session | undefined {
    if (!token) return undefined;
    const s = this.sessions.get(sha256(token));
    if (!s) return undefined;
    const at = this.now();
    if (s.expiresAt <= at || !this.membership({ userId: s.userId, workspaceId: s.workspaceId })) { this.sessions.delete(s.tokenHash); return undefined; }
    s.expiresAt = at + SESSION_TTL_MS;
    return s;
  }
  switchWorkspace(token: string, workspaceId: string): Session | undefined {
    const s = this.resolve(token);
    if (!s || !this.membership({ userId: s.userId, workspaceId })) return undefined;
    s.workspaceId = workspaceId;
    return s;
  }
  logout(token: string | undefined): void { if (token) this.sessions.delete(sha256(token)); }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const k = part.slice(0, i).trim();
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore malformed */ }
  }
  return out;
}
