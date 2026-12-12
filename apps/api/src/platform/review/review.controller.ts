import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Res } from '@nestjs/common';
import type { Actor } from '@acs/orchestrator';
import { CurrentActor } from '../../auth/auth.guard';
import { PLATFORM_CONTEXT, type PlatformContext } from '../context';
import { ReviewService } from './review.service';

interface HttpRes { setHeader(n: string, v: string): void; end(b: Buffer): void }
const obj = (b: unknown): Record<string, unknown> => (b && typeof b === 'object' && !Array.isArray(b) ? b as Record<string, unknown> : {});

/**
 * W08 검수·피드백·승인 (docs/PLATFORM_WEB_DESIGN.md §5.8). Reading: OWNER/OPERATOR/VIEWER. Everything that changes a
 * project: OWNER/OPERATOR (the Studio re-checks). PUBLIC_PUBLISH is recorded only when the approver is the OWNER.
 */
@Controller('v1/review')
export class ReviewController {
  private readonly svc: ReviewService;
  constructor(@Inject(PLATFORM_CONTEXT) ctx: PlatformContext) { this.svc = new ReviewService(ctx); }

  @Get()
  list(@CurrentActor() a: Actor) { return this.svc.list(a); }

  @Get(':projectId')
  detail(@CurrentActor() a: Actor, @Param('projectId') id: string) { return this.svc.detail(a, id); }

  @Post(':projectId/approve')
  @HttpCode(200)
  approve(@CurrentActor() a: Actor, @Param('projectId') id: string, @Body() body: unknown) { return this.svc.approve(a, id, obj(body)); }

  @Put(':projectId/caption')
  putCaption(@CurrentActor() a: Actor, @Param('projectId') id: string, @Body() body: unknown) { return this.svc.updateCaption(a, id, obj(body)); }
  @Patch(':projectId/caption')
  patchCaption(@CurrentActor() a: Actor, @Param('projectId') id: string, @Body() body: unknown) { return this.svc.updateCaption(a, id, obj(body)); }

  @Get(':projectId/feedback')
  feedback(@CurrentActor() a: Actor, @Param('projectId') id: string) { return this.svc.listFeedback(a, id); }

  @Post(':projectId/scenes/:sceneId/feedback/preview')
  @HttpCode(200)
  preview(@CurrentActor() a: Actor, @Param('projectId') id: string, @Param('sceneId') sceneId: string, @Body() body: unknown) {
    return this.svc.previewFeedback(a, id, sceneId, obj(body));
  }

  @Post(':projectId/scenes/:sceneId/feedback/commit')
  @HttpCode(202)
  commit(@CurrentActor() a: Actor, @Param('projectId') id: string, @Param('sceneId') sceneId: string, @Body() body: unknown) {
    return this.svc.commitFeedback(a, id, sceneId, obj(body));
  }

  /** Originals listed by the review (product PNG, character, motion source). Same scope rules as the project. */
  @Get(':projectId/assets/:assetId/content')
  async asset(@CurrentActor() a: Actor, @Param('projectId') id: string, @Param('assetId') assetId: string, @Res() res: HttpRes) {
    const f = await this.svc.asset(a, id, assetId);
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(Buffer.from(f.bytes));
  }
}
