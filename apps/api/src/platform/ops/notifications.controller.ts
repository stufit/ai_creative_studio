import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import { DomainError } from '@acs/contracts';
import type { Actor } from '@acs/orchestrator';
import { CurrentActor } from '../../auth/auth.guard';
import { OPERATORS, PLATFORM_CONTEXT, PlatformContext, READERS, fail, oneOf } from '../context';
import { MANDATORY_KINDS, NOTIFICATION_KINDS, type NotificationKind } from '../notifications/notify';
import type { Notification } from '../store/platform-store';
import { syncProjectNotifications } from './ops.core';

const view = (n: Notification) => ({
  id: n.id, kind: n.kind, severity: n.severity, entityType: n.entityType, entityId: n.entityId, title: n.title, body: n.body,
  href: n.href, createdAt: n.createdAt.toISOString(), readAt: n.readAt ? n.readAt.toISOString() : null,
});

/**
 * W14 notification centre (§5.14). Read state is per workspace (single-operator scale). Kinds in MANDATORY_KINDS
 * (failure/blocked, rights expiry, token expiry) cannot be switched off. Web push is not implemented (placeholder).
 */
@Controller('v1/notifications')
export class NotificationsController {
  constructor(@Inject(PLATFORM_CONTEXT) private readonly ctx: PlatformContext) {}

  @Get()
  async list(@CurrentActor() a: Actor, @Query('unread') unread?: string, @Query('kind') kind?: string, @Query('limit') limit?: string, @Query('cursor') cursor?: string) {
    await this.ctx.requireRole(a, READERS);
    await syncProjectNotifications(this.ctx, a.workspaceId, await this.ctx.studio.listProjects(a));
    const k = kind ? oneOf(kind, NOTIFICATION_KINDS, 'kind') : undefined;
    const take = Math.min(100, Math.max(1, Number.parseInt(limit ?? '30', 10) || 30));
    const offset = Math.max(0, Number.parseInt(cursor ?? '0', 10) || 0);
    const rows = await this.ctx.store.notifications.find(a.workspaceId, { ...(k ? { kind: k } : {}), ...(unread === 'true' ? { readAt: null } : {}) }, { orderBy: 'createdAt', desc: true });
    const page = rows.slice(offset, offset + take);
    return {
      items: page.map(view), total: rows.length,
      unread: await this.ctx.store.notifications.count(a.workspaceId, { readAt: null }),
      nextCursor: offset + take < rows.length ? String(offset + take) : null,
    };
  }

  @Post('read-all')
  @HttpCode(200)
  async readAll(@CurrentActor() a: Actor, @Body() body: { kind?: string } = {}) {
    await this.ctx.requireRole(a, READERS);
    const k = body?.kind ? oneOf(body.kind, NOTIFICATION_KINDS, 'kind') : undefined;
    const now = this.ctx.now();
    const rows = await this.ctx.store.notifications.find(a.workspaceId, { readAt: null, ...(k ? { kind: k } : {}) });
    for (const n of rows) await this.ctx.store.notifications.update(a.workspaceId, n.id, { readAt: now });
    return { updated: rows.length };
  }

  @Get('settings')
  async settings(@CurrentActor() a: Actor) {
    await this.ctx.requireRole(a, READERS);
    return this.settingsView(a.workspaceId);
  }

  /** Body: { settings: [{ kind, enabled }] } or { [kind]: boolean }. Switching off a mandatory kind is 422. OWNER/OPERATOR. */
  @Put('settings')
  async putSettings(@CurrentActor() a: Actor, @Body() body: unknown) {
    await this.ctx.requireRole(a, OPERATORS);
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const pairs: [unknown, unknown][] = Array.isArray(b.settings)
      ? (b.settings as { kind?: unknown; enabled?: unknown }[]).map((s) => [s?.kind, s?.enabled])
      : Object.entries(b);
    if (!pairs.length) fail('settings', 'required');
    const parsed = pairs.map(([kind, enabled], i) => {
      const k = oneOf(kind, NOTIFICATION_KINDS, `settings[${i}].kind`);
      if (typeof enabled !== 'boolean') fail(`settings[${i}].enabled`, 'boolean');
      if (!enabled && MANDATORY_KINDS.includes(k)) throw new DomainError('VALIDATION', `${k} cannot be switched off`, [{ path: `settings[${i}].enabled`, message: 'mandatory notification' }]);
      return { kind: k, enabled: enabled as boolean };
    });
    for (const s of parsed) {
      const row = await this.ctx.store.notificationSettings.findOne(a.workspaceId, { kind: s.kind });
      if (row) await this.ctx.store.notificationSettings.update(a.workspaceId, row.id, { enabled: s.enabled });
      else await this.ctx.store.notificationSettings.insert({ workspaceId: a.workspaceId, kind: s.kind, enabled: s.enabled });
    }
    return this.settingsView(a.workspaceId);
  }

  @Post(':id/read')
  @HttpCode(200)
  async read(@CurrentActor() a: Actor, @Param('id') id: string) {
    await this.ctx.requireRole(a, READERS);
    const n = await this.ctx.store.notifications.get(a.workspaceId, id);
    if (!n) throw new DomainError('NOT_FOUND', 'Not found');
    return view(n.readAt ? n : await this.ctx.store.notifications.update(a.workspaceId, id, { readAt: this.ctx.now() }));
  }

  private async settingsView(workspaceId: string) {
    const rows = await this.ctx.store.notificationSettings.find(workspaceId);
    const on = (k: NotificationKind) => MANDATORY_KINDS.includes(k) || (rows.find((r) => r.kind === k)?.enabled ?? true);
    return {
      settings: NOTIFICATION_KINDS.map((kind) => ({ kind, enabled: on(kind), mandatory: MANDATORY_KINDS.includes(kind) })),
      /** Web push needs a service worker and VAPID keys: not built yet. */
      webPush: { available: false },
    };
  }
}
