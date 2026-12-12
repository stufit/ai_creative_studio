import type { PlatformContext } from '../context';
import type { Notification } from '../store/platform-store';

/**
 * Notification kinds (docs/PLATFORM_WEB_DESIGN.md §5.14). MANDATORY kinds cannot be switched off.
 * Owned by the notifications feature; other features only call notify().
 */
export const NOTIFICATION_KINDS = [
  'REVIEW_REQUIRED', 'CONCEPTS_READY', 'FAILED', 'BLOCKED', 'PRICE_CHANGED', 'RIGHTS_EXPIRING', 'CLAIM_EXPIRING', 'TOKEN_EXPIRING',
  'BUDGET', 'AUTHORIZATION_REQUIRED', 'POST_CANCELED', 'POST_PUBLISHED', 'POST_FAILED', 'MANUAL_POST_DUE',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];
export const MANDATORY_KINDS: NotificationKind[] = ['FAILED', 'BLOCKED', 'RIGHTS_EXPIRING', 'TOKEN_EXPIRING'];

export interface NotifyInput {
  kind: NotificationKind; severity?: 'info' | 'warning' | 'danger'; entityType: string; entityId: string;
  title: string; body?: string; href?: string;
  /** Same key = same event: a second notify() is a no-op (dedupe). */
  dedupeKey: string;
}

/** Create a notification once per dedupe key, unless its kind is switched off. Returns undefined when skipped. */
export async function notify(ctx: PlatformContext, workspaceId: string, n: NotifyInput): Promise<Notification | undefined> {
  if (!MANDATORY_KINDS.includes(n.kind)) {
    const setting = await ctx.store.notificationSettings.findOne(workspaceId, { kind: n.kind });
    if (setting && !setting.enabled) return undefined;
  }
  if (await ctx.store.notifications.findOne(workspaceId, { dedupeKey: n.dedupeKey })) return undefined;
  try {
    return await ctx.store.notifications.insert({
      workspaceId, kind: n.kind, severity: n.severity ?? 'info', entityType: n.entityType, entityId: n.entityId,
      title: n.title.slice(0, 200), body: (n.body ?? '').slice(0, 1000), href: n.href ?? null, dedupeKey: n.dedupeKey, readAt: null,
    });
  } catch {
    return undefined; // lost a race on the same dedupe key
  }
}
