import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import type { Actor } from '@acs/orchestrator';
import { CurrentActor } from '../../auth/auth.guard';
import { OPERATORS, PLATFORM_CONTEXT, PlatformContext, READERS } from '../context';
import * as ch from './channels.service';
import * as svc from './publish.service';

type B = Record<string, unknown>;
const body = (b: unknown): B => (b && typeof b === 'object' ? (b as B) : {});

/** W02 / W03 — content library and video detail (docs/PLATFORM_WEB_DESIGN.md §5.2, §5.3). */
@Controller('v1')
export class LibraryController {
  constructor(@Inject(PLATFORM_CONTEXT) private readonly ctx: PlatformContext) {}

  @Get('library')
  list(@CurrentActor() a: Actor, @Query() q: B) { return svc.library(this.ctx, a, q); }

  @Get('library/:projectId')
  detail(@CurrentActor() a: Actor, @Param('projectId') id: string) { return svc.videoDetail(this.ctx, a, id); }

  @Patch('library/:projectId')
  update(@CurrentActor() a: Actor, @Param('projectId') id: string, @Body() b: unknown) { return svc.updateVideo(this.ctx, a, id, body(b)); }

  @Get('library/:projectId/renders/:renderId/download')
  download(@CurrentActor() a: Actor, @Param('projectId') id: string, @Param('renderId') renderId: string, @Query('channelId') channelId: string) {
    return svc.downloadForPosting(this.ctx, a, id, renderId, channelId);
  }

  @Post('external-videos')
  external(@CurrentActor() a: Actor, @Body() b: unknown) { return svc.registerExternal(this.ctx, a, body(b)); }

  @Post('library/external-videos')
  externalAlias(@CurrentActor() a: Actor, @Body() b: unknown) { return svc.registerExternal(this.ctx, a, body(b)); }
}

/** W09 — posts, schedule, manual links, reconcile, mock publish (§5.9, §6.4). */
@Controller('v1/posts')
export class PostsController {
  constructor(@Inject(PLATFORM_CONTEXT) private readonly ctx: PlatformContext) {}

  @Get()
  list(@CurrentActor() a: Actor, @Query() q: B) { return svc.listPosts(this.ctx, a, q); }

  @Post('manual')
  manual(@CurrentActor() a: Actor, @Body() b: unknown) { return svc.registerManualPost(this.ctx, a, body(b)); }

  @Put(':id/schedule')
  schedule(@CurrentActor() a: Actor, @Param('id') id: string, @Body() b: unknown) { return svc.reschedule(this.ctx, a, id, body(b)); }

  @Patch(':id/schedule')
  schedulePatch(@CurrentActor() a: Actor, @Param('id') id: string, @Body() b: unknown) { return svc.reschedule(this.ctx, a, id, body(b)); }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@CurrentActor() a: Actor, @Param('id') id: string) { return svc.cancelPost(this.ctx, a, id); }

  @Post(':id/manual-link')
  @HttpCode(200)
  link(@CurrentActor() a: Actor, @Param('id') id: string, @Body() b: unknown) { return svc.registerManualLink(this.ctx, a, id, body(b)); }

  @Post(':id/reconcile')
  @HttpCode(200)
  reconcile(@CurrentActor() a: Actor, @Param('id') id: string, @Body() b: unknown) { return svc.reconcilePost(this.ctx, a, id, body(b)); }

  @Post(':id/remove')
  @HttpCode(200)
  remove(@CurrentActor() a: Actor, @Param('id') id: string) { return svc.removePost(this.ctx, a, id); }

  @Post(':id/publish-now')
  @HttpCode(200)
  publishNow(@CurrentActor() a: Actor, @Param('id') id: string) { return svc.publishNow(this.ctx, a, id); }
}

/** W10 — channels (§5.10). Connection changes are OWNER-only; profile-link and link-policy checks are operator tasks. */
@Controller('v1/channels')
export class ChannelsController {
  constructor(@Inject(PLATFORM_CONTEXT) private readonly ctx: PlatformContext) {}

  @Get()
  async list(@CurrentActor() a: Actor) {
    await this.ctx.requireRole(a, READERS);
    const rows = await ch.listChannels(this.ctx, a.workspaceId);
    await ch.notifyExpiringTokens(this.ctx, a.workspaceId, rows);
    const flags = await this.ctx.flags(a.workspaceId);
    const now = this.ctx.now();
    return { channels: rows.map((c) => ch.channelView(c, now)), adapter: flags.publishing.adapter, manualPlatforms: ch.MANUAL_PLATFORMS, apiPlatforms: ch.API_PLATFORMS, tokenWarnDays: ch.TOKEN_WARN_DAYS };
  }

  @Post('manual')
  async manual(@CurrentActor() a: Actor, @Body() b: unknown) {
    await this.ctx.requireRole(a, ['OWNER']);
    return ch.channelView(await ch.addManualChannel(this.ctx, a, body(b)), this.ctx.now());
  }

  @Post('connect')
  async connect(@CurrentActor() a: Actor, @Body() b: unknown) {
    await this.ctx.requireRole(a, ['OWNER']);
    return ch.channelView(await ch.connectApiChannel(this.ctx, a, body(b)), this.ctx.now());
  }

  @Patch(':id')
  async update(@CurrentActor() a: Actor, @Param('id') id: string, @Body() b: unknown) {
    await this.ctx.requireRole(a, ['OWNER']);
    return ch.channelView(await ch.updateChannel(this.ctx, a, id, body(b)), this.ctx.now());
  }

  @Post(':id/disconnect')
  @HttpCode(200)
  async disconnect(@CurrentActor() a: Actor, @Param('id') id: string) {
    await this.ctx.requireRole(a, ['OWNER']);
    return ch.channelView(await ch.disconnectChannel(this.ctx, a, id), this.ctx.now());
  }

  @Post(':id/test-upload')
  @HttpCode(200)
  async testUpload(@CurrentActor() a: Actor, @Param('id') id: string) {
    await this.ctx.requireRole(a, ['OWNER']);
    const r = await ch.testUpload(this.ctx, a, id);
    return { ...ch.channelView(r, this.ctx.now()), externalTestId: r.externalTestId };
  }

  @Post(':id/profile-link/verify')
  @HttpCode(200)
  async verify(@CurrentActor() a: Actor, @Param('id') id: string, @Body() b: unknown) {
    await this.ctx.requireRole(a, OPERATORS);
    return ch.channelView(await ch.verifyProfileLink(this.ctx, a, id, body(b)), this.ctx.now());
  }

  @Put(':id/link-policy')
  async policy(@CurrentActor() a: Actor, @Param('id') id: string, @Body() b: unknown) {
    await this.ctx.requireRole(a, OPERATORS);
    return ch.channelView(await ch.setLinkPolicy(this.ctx, a, id, body(b)), this.ctx.now());
  }
}
