import { Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import type { Actor } from '@acs/orchestrator';
import { CurrentActor } from '../../auth/auth.guard';
import { OPERATORS, PLATFORM_CONTEXT, PlatformContext, READERS, fail } from '../context';
import { cancelActivePosts } from '../posts/posts.core';
import { board, boardColumn, cardOf, costs, dashboard, localQueue, projectCost, syncProjectNotifications } from './ops.core';

/**
 * Operations screens: nav badges (§4.1), home W01, board W04 + local GPU queue relay, costs W15.
 * Reads are for OWNER/OPERATOR/VIEWER; cancel is OWNER/OPERATOR (the Studio re-checks). Non-members see 404.
 */
@Controller('v1')
export class OpsController {
  constructor(@Inject(PLATFORM_CONTEXT) private readonly ctx: PlatformContext) {}

  /** Badge counters polled by the app shell. review = projects awaiting human review; notifications = unread. */
  @Get('nav/counts')
  async navCounts(@CurrentActor() a: Actor) {
    await this.ctx.requireRole(a, READERS);
    const projects = await this.ctx.studio.listProjects(a);
    await syncProjectNotifications(this.ctx, a.workspaceId, projects);
    return {
      review: projects.filter((p) => boardColumn(p.state) === 'REVIEW').length,
      notifications: await this.ctx.store.notifications.count(a.workspaceId, { readAt: null }),
    };
  }

  @Get('dashboard/summary')
  async summary(@CurrentActor() a: Actor) {
    await this.ctx.requireRole(a, READERS);
    return dashboard(this.ctx, a);
  }

  @Get('board')
  async board(@CurrentActor() a: Actor, @Query('purpose') purpose?: string) {
    await this.ctx.requireRole(a, READERS);
    return board(this.ctx, a, { purpose: purpose || undefined });
  }

  /**
   * Cancel request (architecture §9.3). Nothing in flight → CANCELED; a run in progress → CANCEL_REQUESTED until the
   * engine stops. The response carries the real state; the UI never shows "취소됨" before the server does.
   */
  @Post('projects/:id/cancel')
  @HttpCode(200)
  async cancel(@CurrentActor() a: Actor, @Param('id') id: string) {
    await this.ctx.requireRole(a, OPERATORS);
    const before = await this.ctx.studio.getProject(a, id);
    const hadApproval = !!before.approvedRenderId;
    // CANCELED voids the approval; its not-yet-published posts are canceled in the same unit of work.
    const p = await this.ctx.transaction({ workspaceId: a.workspaceId, projectId: id }, async (stage) => {
      const p = await this.ctx.studio.requestCancel(a, id);
      if (p.state === 'CANCELED') stage(async (tx) => { await cancelActivePosts(tx, a, a.workspaceId, id, 'CANCELED'); });
      return p;
    });
    if (p.state === 'CANCELED' && hadApproval) await this.ctx.events.emit('approval.revoked', { actor: a, projectId: p.id, reason: 'CANCELED' });
    return cardOf(p, this.ctx.now(), await projectCost(this.ctx, a, p));
  }

  /** Local GPU queue as relayed by the API (derived view; this build never contacts a worker). */
  @Get('workers/local/queue')
  async queue(@CurrentActor() a: Actor) {
    await this.ctx.requireRole(a, READERS);
    return localQueue(this.ctx, a);
  }

  @Get('costs')
  async costs(@CurrentActor() a: Actor, @Query('month') month?: string) {
    await this.ctx.requireRole(a, READERS);
    if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail('month', 'YYYY-MM');
    return costs(this.ctx, a, month || undefined);
  }
}
