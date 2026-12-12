import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { DomainError } from '@acs/contracts';
import type { Actor } from '@acs/orchestrator';
import { CurrentActor, Public } from '../../auth/auth.guard';
import { OPERATORS, PLATFORM_CONTEXT, PlatformContext, READERS, oneOf, str } from '../context';
import type { TrackingLink } from '../store/platform-store';
import { getLanding, publicLanding, putCards, putLanding, recordEvent } from './landing';
import { isCoupangUrl, partnersAdapter } from './partners';
import { addManualMetrics, importsList, parseRange, partnersSync, summary, uploadReport, videos } from './performance';
import { projectInfo } from './projects-info';
import { keyStates } from './reports';
import { growthRepo } from './repo';
import { SUBID_MAX, subIdIssues } from './subid';
import { issueOne, updateLink } from './tracking';

const PLATFORMS = ['YOUTUBE', 'INSTAGRAM', 'TIKTOK', 'OTHER'] as const;

/** W11 tracking links (§5.11). Readers see them; owners/operators issue, edit and deactivate. */
@Controller('v1/tracking-links')
export class TrackingLinksController {
  constructor(@Inject(PLATFORM_CONTEXT) private readonly ctx: PlatformContext) {}

  @Get()
  async list(@CurrentActor() a: Actor, @Query('projectId') projectId?: string) {
    await this.ctx.requireRole(a, READERS);
    const ws = a.workspaceId;
    const links = await this.ctx.store.trackingLinks.find(ws, projectId ? { projectId } : {}, { orderBy: 'issuedAt', desc: true });
    const repo = growthRepo(this.ctx);
    const [clicks, revenue, info, flags] = await Promise.all([repo.clicks(ws), repo.revenue(ws), projectInfo(this.ctx, ws, links.map((l) => l.projectId)), this.ctx.flags(ws)]);
    const keys = keyStates(revenue);
    const hasRevenue = revenue.length > 0, hasClicks = clicks.length > 0;
    return {
      subIdAttribution: flags.partners.subIdAttribution, partners: { apiEnabled: flags.partners.apiEnabled, mockAdapter: flags.partners.mockAdapter, adapter: partnersAdapter(flags)?.name ?? null },
      subIdRule: { pattern: '{yt|ig|tt|ot}_{영상ID 8자}_{위치}', charset: 'A-Z a-z 0-9 _', maxLength: SUBID_MAX, verified: false },
      links: links.map((l) => {
        const mine = keys.filter((k) => k.trackingLinkId === l.id && k.level === 'TRACKING_LINK');
        return {
          ...view(l), projectTitle: info.get(l.projectId)?.title ?? null, productName: info.get(l.projectId)?.productName ?? null,
          landingClicks: hasClicks ? clicks.filter((c) => c.trackingLinkId === l.id && c.attributionMethod === 'LANDING_CLICK').length : null,
          pendingKrw: hasRevenue ? mine.reduce((s, k) => s + k.net.PENDING, 0) : null,
          confirmedKrw: hasRevenue ? mine.reduce((s, k) => s + k.net.CONFIRMED, 0) : null,
        };
      }),
    };
  }

  /** Hand-issued placement (e.g. `pin`) for an approved video. */
  @Post()
  async create(@CurrentActor() a: Actor, @Body() body: { projectId?: unknown; platform?: unknown; placement?: unknown }) {
    await this.ctx.requireRole(a, OPERATORS);
    const projectId = str(body?.projectId, 'projectId', 128);
    const platform = oneOf(body?.platform, PLATFORMS, 'platform');
    const placement = str(body?.placement ?? 'profile', 'placement', 8);
    const insp = await this.ctx.studio.inspect(a, projectId);
    const approval = [...insp.approvals].reverse().find((x) => !x.revokedAt && x.renderId === insp.project.approvedRenderId);
    if (!approval) throw new DomainError('CONFLICT', 'The video has no valid approval', [], 'APPROVAL_REQUIRED');
    return view(await issueOne(this.ctx, a.workspaceId, { projectId, platform, placement, approvalId: approval.id }));
  }

  @Patch(':id')
  async update(@CurrentActor() a: Actor, @Param('id') id: string, @Body() body: { officialUrl?: unknown; status?: unknown }) {
    await this.ctx.requireRole(a, OPERATORS);
    return view(await updateLink(this.ctx, a, id, body ?? {}));
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  async deactivate(@CurrentActor() a: Actor, @Param('id') id: string) {
    await this.ctx.requireRole(a, OPERATORS);
    const l = await this.ctx.store.trackingLinks.get(a.workspaceId, id);
    if (!l) throw new DomainError('NOT_FOUND', 'Not found');
    return view(l.status === 'DISABLED' ? l : await this.ctx.store.trackingLinks.update(a.workspaceId, id, { status: 'DISABLED' }));
  }

  /** Official link through the Partners deeplink API (mock in development; the real adapter refuses until verified). */
  @Post(':id/deeplink')
  @HttpCode(200)
  async deeplink(@CurrentActor() a: Actor, @Param('id') id: string, @Body() body: { productUrl?: unknown }) {
    await this.ctx.requireRole(a, OPERATORS);
    const l = await this.ctx.store.trackingLinks.get(a.workspaceId, id);
    if (!l) throw new DomainError('NOT_FOUND', 'Not found');
    if (!l.subId) throw new DomainError('CONFLICT', 'Link has no subId', [], 'SUBID_MISSING');
    const url = str(body?.productUrl, 'productUrl', 2000);
    if (!isCoupangUrl(url)) throw new DomainError('VALIDATION', 'productUrl: coupang.com https URL', [{ path: 'productUrl', message: 'coupang.com https URL' }]);
    const adapter = partnersAdapter(await this.ctx.flags(a.workspaceId));
    if (!adapter) throw new DomainError('EXTERNAL_CALL_BLOCKED', 'Partners API is disabled; paste the link made on the Partners site', [], 'PARTNERS_API_DISABLED');
    const [r] = await adapter.deeplink([url], l.subId);
    return { ...view(await updateLink(this.ctx, a, id, { officialUrl: r!.shortenUrl })), adapter: adapter.name };
  }
}

const view = (l: TrackingLink) => ({
  id: l.id, projectId: l.projectId, platform: l.platform, placement: l.placement, subId: l.subId, subIdIssues: l.subId ? subIdIssues(l.subId) : [],
  officialUrl: l.officialUrl || null, status: l.status, issuedAt: l.issuedAt.toISOString(), approvalId: l.approvalId, updatedAt: l.updatedAt.toISOString(),
});

/** Landing page management (OPERATORS). Publishing it is decided by flags (OWNER, /v1/platform/settings). */
@Controller('v1/landing-page')
export class LandingPageController {
  constructor(@Inject(PLATFORM_CONTEXT) private readonly ctx: PlatformContext) {}
  @Get()
  async get(@CurrentActor() a: Actor) { await this.ctx.requireRole(a, OPERATORS); return getLanding(this.ctx, a); }
  @Put()
  async put(@CurrentActor() a: Actor, @Body() body: { handle?: unknown; title?: unknown }) { await this.ctx.requireRole(a, OPERATORS); return putLanding(this.ctx, a, body ?? {}); }
  @Put('cards')
  async cards(@CurrentActor() a: Actor, @Body() body: { cards?: unknown }) { await this.ctx.requireRole(a, OPERATORS); return putCards(this.ctx, a, body ?? {}); }
}

interface NoStore { setHeader(n: string, v: string): void }

/**
 * Public landing API: no session, no cookies, never a redirect. 404 unless the page is public (D2).
 * The beacon reads only its JSON body — not the IP, not the user agent, not cookies.
 */
@Public()
@Controller('v1/public/landing')
export class PublicLandingController {
  constructor(@Inject(PLATFORM_CONTEXT) private readonly ctx: PlatformContext) {}
  @Get(':handle')
  async get(@Param('handle') handle: string, @Query('src') src: string | undefined, @Res({ passthrough: true }) res: NoStore) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    return publicLanding(this.ctx, handle, src);
  }
  @Post(':handle/events')
  @HttpCode(202)
  async event(@Param('handle') handle: string, @Body() body: Record<string, unknown>, @Res({ passthrough: true }) res: NoStore) {
    res.setHeader('Cache-Control', 'no-store');
    return recordEvent(this.ctx, handle, body && typeof body === 'object' ? body : {});
  }
}

/** W12 performance (§5.12). */
@Controller('v1/performance')
export class PerformanceController {
  constructor(@Inject(PLATFORM_CONTEXT) private readonly ctx: PlatformContext) {}
  @Get('summary')
  async summary(@CurrentActor() a: Actor, @Query() q: Record<string, string>) { await this.ctx.requireRole(a, READERS); return summary(this.ctx, a, parseRange(q, this.ctx.now())); }
  @Get('videos')
  async videos(@CurrentActor() a: Actor, @Query() q: Record<string, string>) { await this.ctx.requireRole(a, READERS); return videos(this.ctx, a, parseRange(q, this.ctx.now())); }
  @Get('report-imports')
  async imports(@CurrentActor() a: Actor) { await this.ctx.requireRole(a, READERS); return { imports: await importsList(this.ctx, a) }; }
  /** { csv, dryRun } — dryRun defaults to true; commit with dryRun:false. */
  @Post('report-imports')
  @HttpCode(200)
  async upload(@CurrentActor() a: Actor, @Body() body: { csv?: unknown; dryRun?: unknown }) { await this.ctx.requireRole(a, OPERATORS); return uploadReport(this.ctx, a, body ?? {}); }
  @Post('partners-sync')
  @HttpCode(200)
  async sync(@CurrentActor() a: Actor, @Body() body: { days?: unknown; dryRun?: unknown }) { await this.ctx.requireRole(a, OPERATORS); return partnersSync(this.ctx, a, body ?? {}); }
  @Post('posts/:postId/metrics')
  async metrics(@CurrentActor() a: Actor, @Param('postId') postId: string, @Body() body: Record<string, unknown>) { await this.ctx.requireRole(a, OPERATORS); return addManualMetrics(this.ctx, a, postId, body ?? {}); }
}
