import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Role } from '@acs/contracts';
import type { PrismaClient } from '@acs/db';
import type { Actor, Studio } from '@acs/orchestrator';
import { DEMO_DB_IDS, isUuid } from '@acs/persistence';

/**
 * P1-AUTH: password login + server-side sessions (opaque token in an HttpOnly cookie, or `Authorization: Bearer`).
 * Users and sessions live behind an AuthStore: process memory in in-memory mode, PostgreSQL (users.password_hash,
 * user_sessions) in durable mode, so a login survives an API restart and works with ACS_STORE=prisma.
 * Roles come from the workspace memberships, so every domain check is still made by the Studio on each request.
 */
export interface UserRecord { id: string; email: string; displayName: string; passwordHash: string | null }
export interface Session { id: string; tokenHash: string; userId: string; workspaceId: string; createdAt: number; expiresAt: number }
export interface WorkspaceMembership { workspaceId: string; role: Role; clientId: string | null }

export interface AuthStore {
  userByEmail(email: string): Promise<UserRecord | undefined>;
  user(id: string): Promise<UserRecord | undefined>;
  /** Insert a user, or set the password of an existing one (seeding only). */
  saveUser(u: UserRecord): Promise<void>;
  memberships(userId: string): Promise<WorkspaceMembership[]>;
  createSession(s: Session): Promise<void>;
  session(tokenHash: string): Promise<Session | undefined>;
  updateSession(tokenHash: string, patch: { expiresAt?: number; workspaceId?: string }): Promise<void>;
  deleteSession(tokenHash: string): Promise<void>;
}

export const SESSION_COOKIE = 'acs_session';
export const SESSION_TTL_MS = 12 * 3_600_000;
/** Sliding expiry is written back at most once a minute per session (durable mode would otherwise write on every request). */
const TOUCH_EVERY_MS = 60_000;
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
  // Automated flows only (scripts/e2e-flow.mjs, scripts/ui-flow.mjs): their own workspace in PostgreSQL mode.
  { id: 'user_e2e_owner', email: 'e2e-owner@demo.local', displayName: 'E2E 소유자' },
  { id: 'user_e2e_viewer', email: 'e2e-viewer@demo.local', displayName: 'E2E 열람자' },
];

/** In-memory mode: users and sessions in maps, memberships from the studio's shared store. */
export class MemoryAuthStore implements AuthStore {
  private readonly users = new Map<string, UserRecord>();
  private readonly sessions = new Map<string, Session>();
  constructor(private readonly studio: Studio) {}
  async userByEmail(email: string) { return [...this.users.values()].find((u) => u.email === email); }
  async user(id: string) { return this.users.get(id); }
  async saveUser(u: UserRecord) { this.users.set(u.id, { ...u }); }
  async memberships(userId: string) {
    return this.studio.store.members.filter((m) => m.userId === userId).map((m) => ({ workspaceId: m.workspaceId, role: m.role, clientId: m.clientId ?? null }));
  }
  async createSession(s: Session) { this.sessions.set(s.tokenHash, { ...s }); }
  async session(tokenHash: string) { const s = this.sessions.get(tokenHash); return s && { ...s }; }
  async updateSession(tokenHash: string, patch: { expiresAt?: number; workspaceId?: string }) {
    const s = this.sessions.get(tokenHash);
    if (s) Object.assign(s, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
  }
  async deleteSession(tokenHash: string) { this.sessions.delete(tokenHash); }
}

/** Durable mode: users.password_hash, user_sessions and memberships in PostgreSQL. */
export class PrismaAuthStore implements AuthStore {
  constructor(private readonly db: PrismaClient) {}
  private toUser(u: { id: string; email: string; displayName: string; passwordHash: string | null } | null): UserRecord | undefined {
    return u ? { id: u.id, email: u.email, displayName: u.displayName, passwordHash: u.passwordHash } : undefined;
  }
  async userByEmail(email: string) { return this.toUser(await this.db.user.findUnique({ where: { email } })); }
  async user(id: string) { return isUuid(id) ? this.toUser(await this.db.user.findUnique({ where: { id } })) : undefined; }
  async saveUser(u: UserRecord) {
    await this.db.user.upsert({ where: { id: u.id }, create: { id: u.id, email: u.email, displayName: u.displayName, passwordHash: u.passwordHash }, update: { email: u.email, displayName: u.displayName, passwordHash: u.passwordHash } });
  }
  async memberships(userId: string) {
    if (!isUuid(userId)) return [];
    const rows = await this.db.membership.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
    return rows.map((m) => ({ workspaceId: m.workspaceId, role: m.role as Role, clientId: m.clientId }));
  }
  async createSession(s: Session) {
    await this.db.userSession.create({ data: { id: s.id, tokenHash: s.tokenHash, userId: s.userId, workspaceId: s.workspaceId, createdAt: new Date(s.createdAt), expiresAt: new Date(s.expiresAt) } });
  }
  async session(tokenHash: string) {
    const r = await this.db.userSession.findUnique({ where: { tokenHash } });
    return r ? { id: r.id, tokenHash: r.tokenHash, userId: r.userId, workspaceId: r.workspaceId, createdAt: r.createdAt.getTime(), expiresAt: r.expiresAt.getTime() } : undefined;
  }
  async updateSession(tokenHash: string, patch: { expiresAt?: number; workspaceId?: string }) {
    await this.db.userSession.updateMany({ where: { tokenHash }, data: { ...(patch.expiresAt !== undefined ? { expiresAt: new Date(patch.expiresAt) } : {}), ...(patch.workspaceId ? { workspaceId: patch.workspaceId } : {}) } });
  }
  async deleteSession(tokenHash: string) { await this.db.userSession.deleteMany({ where: { tokenHash } }); }
}

export class AuthService {
  readonly store: AuthStore;
  constructor(studio: Studio, private readonly now: () => number = Date.now, store?: AuthStore) {
    this.store = store ?? new MemoryAuthStore(studio);
  }

  /**
   * Demo users get ACS_DEV_PASSWORD (default `demo1234`). In-memory mode creates them; durable mode sets the password of the
   * seeded fixture users (fixture IDs from @acs/persistence) and leaves any user that already has a password alone.
   */
  async seedDemoUsers(password: string, durable = false, studio?: Studio): Promise<void> {
    // In memory nothing persists, so the e2e accounts simply join the demo workspace (no separate fixture set there).
    if (!durable && studio && !studio.durable) {
      const m = studio.store.members;
      if (!m.some((x) => x.userId === 'user_e2e_owner')) m.push({ userId: 'user_e2e_owner', workspaceId: 'ws_demo', role: 'OWNER' }, { userId: 'user_e2e_viewer', workspaceId: 'ws_demo', role: 'VIEWER' });
    }
    for (const u of DEMO_USERS) {
      const id = durable ? (DEMO_DB_IDS as Record<string, string>)[u.id] : u.id;
      if (!id) continue;
      const existing = await this.store.user(id);
      if (durable && !existing) continue; // only fixtures that the demo seed created
      if (existing?.passwordHash) continue;
      await this.store.saveUser({ id, email: u.email, displayName: u.displayName, passwordHash: hashPassword(password) });
    }
  }
  async addUser(u: { id?: string; email: string; displayName: string; password: string }): Promise<UserRecord> {
    const email = u.email.trim().toLowerCase();
    if (await this.store.userByEmail(email)) throw new Error(`user ${email} exists`);
    const rec: UserRecord = { id: u.id ?? randomUUID(), email, displayName: u.displayName, passwordHash: hashPassword(u.password) };
    await this.store.saveUser(rec);
    return rec;
  }
  user(id: string): Promise<UserRecord | undefined> { return this.store.user(id); }
  memberships(userId: string): Promise<WorkspaceMembership[]> { return this.store.memberships(userId); }
  async membership(actor: Actor): Promise<WorkspaceMembership | undefined> {
    return (await this.memberships(actor.userId)).find((m) => m.workspaceId === actor.workspaceId);
  }

  /** Same answer for unknown email and wrong password. */
  async login(email: string, password: string, workspaceId?: string): Promise<{ token: string; session: Session } | undefined> {
    const user = await this.store.userByEmail(String(email ?? '').trim().toLowerCase());
    // Always run scrypt so timing does not reveal whether the email exists.
    const ok = verifyPassword(String(password ?? ''), user?.passwordHash ?? hashPassword('x', '00'));
    if (!user || !user.passwordHash || !ok) return undefined;
    const ms = await this.memberships(user.id);
    const m = (workspaceId && ms.find((x) => x.workspaceId === workspaceId)) || ms[0];
    if (!m) return undefined;
    return this.issue(user.id, m.workspaceId);
  }
  private async issue(userId: string, workspaceId: string): Promise<{ token: string; session: Session }> {
    const token = randomBytes(32).toString('base64url');
    const at = this.now();
    const session: Session = { id: randomUUID(), tokenHash: sha256(token), userId, workspaceId, createdAt: at, expiresAt: at + SESSION_TTL_MS };
    await this.store.createSession(session);
    return { token, session };
  }

  /** Sliding expiry; a session whose membership was removed stops working immediately. */
  async resolve(token: string | undefined): Promise<Session | undefined> {
    if (!token) return undefined;
    const s = await this.store.session(sha256(token));
    if (!s) return undefined;
    const at = this.now();
    if (s.expiresAt <= at || !(await this.membership({ userId: s.userId, workspaceId: s.workspaceId }))) {
      await this.store.deleteSession(s.tokenHash);
      return undefined;
    }
    const next = at + SESSION_TTL_MS;
    if (next - s.expiresAt >= TOUCH_EVERY_MS) { await this.store.updateSession(s.tokenHash, { expiresAt: next }); s.expiresAt = next; }
    return s;
  }
  async switchWorkspace(token: string, workspaceId: string): Promise<Session | undefined> {
    const s = await this.resolve(token);
    if (!s || !(await this.membership({ userId: s.userId, workspaceId }))) return undefined;
    await this.store.updateSession(s.tokenHash, { workspaceId });
    s.workspaceId = workspaceId;
    return s;
  }
  async logout(token: string | undefined): Promise<void> { if (token) await this.store.deleteSession(sha256(token)); }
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
