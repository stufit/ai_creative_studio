import { createReadStream } from 'node:fs';
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Req, Res } from '@nestjs/common';
import type { Actor } from '@acs/orchestrator';
import { CurrentActor } from '../../auth/auth.guard';
import { PLATFORM_CONTEXT, type PlatformContext } from '../context';
import { ReviewService } from './review.service';

interface HttpRes { setHeader(n: string, v: string): void; end(b: Buffer): void }
interface StreamRes { setHeader(n: string, v: string): void; status(c: number): void; end(): void }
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

  @Post(':projectId/complete')
  @HttpCode(200)
  complete(@CurrentActor() a: Actor, @Param('projectId') id: string, @Body() body: unknown) { return this.svc.complete(a, id, obj(body)); }

  @Post(':projectId/approve')
  @HttpCode(200)
  approve(@CurrentActor() a: Actor, @Param('projectId') id: string, @Body() body: unknown) { return this.svc.approve(a, id, obj(body)); }

  @Post(':projectId/reject')
  @HttpCode(200)
  reject(@CurrentActor() a: Actor, @Param('projectId') id: string, @Body() body: unknown) { return this.svc.reject(a, id, obj(body)); }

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

  /** The render as video/mp4 with byte ranges (the player seeks). 404 when the render has no file (placeholder mock). */
  @Get(':projectId/renders/:renderId/content')
  async render(@CurrentActor() a: Actor, @Param('projectId') id: string, @Param('renderId') renderId: string, @Req() req: { headers: Record<string, string | undefined> }, @Res() res: StreamRes) {
    const f = await this.svc.renderFile(a, id, renderId);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('ETag', `"${f.sha256}"`);
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    let start = 0, end = f.size - 1;
    if (m && (m[1] || m[2])) {
      start = m[1] ? Number(m[1]) : Math.max(0, f.size - Number(m[2]));
      end = m[1] && m[2] ? Math.min(Number(m[2]), f.size - 1) : f.size - 1;
      if (start > end || start >= f.size) { res.status(416); res.setHeader('Content-Range', `bytes */${f.size}`); res.end(); return; }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${f.size}`);
    }
    res.setHeader('Content-Length', String(end - start + 1));
    createReadStream(f.path, { start, end }).pipe(res as unknown as NodeJS.WritableStream);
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
