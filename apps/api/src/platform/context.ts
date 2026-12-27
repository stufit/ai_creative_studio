import { DomainError, type Role } from '@acs/contracts';
import type { PrismaClient } from '@acs/db';
import type { Actor, Studio } from '@acs/orchestrator';
import type { AssetBlobStore } from '@acs/persistence';
import type { LocalWorkerClient, LocalWorkerProvider } from '@acs/providers';
import type { AuthService } from '../auth/auth.service';
import type { InferenceInfo } from '../studio.factory';
import { DEFAULT_FLAGS, type PlatformFlags, mergeFlags } from './flags';
import { type PlatformEvent, type PlatformEventMap, PlatformEvents } from './events';
import { type PlatformStore, prismaPlatformStore } from './store/platform-store';

export const PLATFORM_CONTEXT = Symbol('PLATFORM_CONTEXT');
export const OPERATORS: Role[] = ['OWNER', 'OPERATOR'];
export const READERS: Role[] = ['OWNER', 'OPERATOR', 'VIEWER'];

/**
 * What every platform feature service needs: the Studio (project aggregate and its rules), the platform store
 * (posts, concepts, notifications, ...), the database in durable mode, feature flags, events and the clock.
 * Permission checks here mirror the Studio's (non-members see "not found", wrong role is 403); the Studio re-checks
 * whatever goes through it.
 */
export class PlatformContext {
  readonly events = new PlatformEvents();
  /** Directory of `acs-render://` files (Runtime.renderDir); unset = renders have no playable file. */
  renderDir?: string;
  /** Execution backend of this process (mock / local worker); unset in tests that build a bare Studio. */
  inference?: InferenceInfo;
  /** Loopback worker for queue diagnostics and authorized, TTS-only previews. */
  localWorker?: LocalWorkerClient;
  localProvider?: LocalWorkerProvider;
  localArtifactDir?: string;
  constructor(
    readonly studio: Studio,
    readonly store: PlatformStore,
    readonly auth: AuthService,
    readonly db?: PrismaClient,
    readonly blobs?: AssetBlobStore,
    readonly now: () => Date = () => new Date(),
  ) {}

  get durable(): boolean { return this.studio.durable; }

  /**
   * One unit of work over a project: Studio calls made inside `fn` and the platform writes queued with `stage` commit
   * together (PostgreSQL: one transaction; a failure anywhere leaves neither). A staged write gets a context whose
   * `store` writes through the transaction; events it emits are delivered after the commit.
   */
  async transaction<T>(scope: { workspaceId: string; projectId: string; exclusive?: boolean }, fn: (stage: (write: (tx: PlatformContext) => Promise<void>) => void) => Promise<T>): Promise<T> {
    const queued: [PlatformEvent, unknown][] = [];
    const events = new BufferedEvents(queued);
    const out = await this.studio.transaction(scope, (stage) => fn((write) => stage(async (tx) => {
      const store = tx ? prismaPlatformStore(tx as PrismaClient) : this.store;
      await write(this.bound(store, events));
    })));
    for (const [e, payload] of queued) await this.events.emit(e, payload as never);
    return out;
  }
  private bound(store: PlatformStore, events: PlatformEvents): PlatformContext {
    const c = Object.create(this) as PlatformContext;
    Object.defineProperty(c, 'store', { value: store });
    Object.defineProperty(c, 'events', { value: events });
    return c;
  }

  async role(actor: Actor): Promise<Role | undefined> {
    return (await this.auth.membership(actor))?.role;
  }
  /** NOT_FOUND for non-members (no workspace leak), FORBIDDEN for a role outside `allowed`. CLIENT_REVIEWER never passes by default. */
  async requireRole(actor: Actor, allowed: Role[] = READERS): Promise<Role> {
    const role = await this.role(actor);
    if (!role) throw new DomainError('NOT_FOUND', 'Not found');
    if (!allowed.includes(role)) throw new DomainError('FORBIDDEN', `Role ${role} may not perform this action`);
    return role;
  }

  async flags(workspaceId: string): Promise<PlatformFlags> {
    const row = await this.store.platformSettings.findOne(workspaceId, {});
    return mergeFlags(DEFAULT_FLAGS, row?.flagsJson);
  }
  async setFlags(workspaceId: string, patch: unknown): Promise<PlatformFlags> {
    const cur = await this.flags(workspaceId);
    const next = mergeFlags(cur, deepMerge(cur, patch));
    const row = await this.store.platformSettings.findOne(workspaceId, {});
    if (row) await this.store.platformSettings.update(workspaceId, row.id, { flagsJson: next as never });
    else await this.store.platformSettings.insert({ workspaceId, flagsJson: next as never });
    return next;
  }
}

/** Collects emits inside a transaction; PlatformContext.transaction delivers them once the commit succeeded. */
class BufferedEvents extends PlatformEvents {
  constructor(private readonly queue: [PlatformEvent, unknown][]) { super(); }
  override async emit<E extends PlatformEvent>(event: E, payload: PlatformEventMap[E]): Promise<void> { this.queue.push([event, payload]); }
}

function deepMerge(a: unknown, b: unknown): unknown {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return b === undefined ? a : b;
  const out: Record<string, unknown> = { ...(a as Record<string, unknown>) };
  for (const [k, v] of Object.entries(b)) out[k] = deepMerge((a as Record<string, unknown> | undefined)?.[k], v);
  return out;
}

/** Parse helpers shared by the feature controllers (422 with a field path, like the Studio). */
export const fail = (path: string, message: string): never => { throw new DomainError('VALIDATION', message, [{ path, message }]); };
export const str = (v: unknown, path: string, max = 200, required = true): string => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s && required) fail(path, 'required');
  if (s.length > max) fail(path, `at most ${max} characters`);
  return s;
};
export const oneOf = <T extends string>(v: unknown, allowed: readonly T[], path: string): T => (allowed.includes(v as T) ? (v as T) : fail(path, `one of ${allowed.join(', ')}`));
export const optDate = (v: unknown, path: string): Date | null => {
  if (v === undefined || v === null || v === '') return null;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? fail(path, 'invalid date') : d;
};
