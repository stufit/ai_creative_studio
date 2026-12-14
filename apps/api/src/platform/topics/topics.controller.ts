import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import type { Actor } from '@acs/orchestrator';
import { CurrentActor } from '../../auth/auth.guard';
import { PLATFORM_CONTEXT, PlatformContext } from '../context';
import { MlxScriptAngleGenerator } from './angles';
import { claimBriefForExplainer } from './claim';
import {
  approveTopic, blockTopic, classifyHeldTopic, collectNow, dismissTopic, getTopic, listBriefs, listTopics, trendSources,
} from './topics.service';

/** W17 topic inbox (docs/PLATFORM_WEB_DESIGN.md §5.16, ADR-0014 §10). */
@Controller('v1')
export class TopicsController {
  constructor(@Inject(PLATFORM_CONTEXT) private readonly ctx: PlatformContext) {}

  @Get('topics')
  list(@CurrentActor() a: Actor, @Query('date') date?: string, @Query('tab') tab?: string) { return listTopics(this.ctx, a, { date, tab }); }

  @Get('topics/:id')
  get(@CurrentActor() a: Actor, @Param('id') id: string) { return getTopic(this.ctx, a, id); }

  @Post('topics/:id/approve')
  @HttpCode(200)
  approve(@CurrentActor() a: Actor, @Param('id') id: string, @Body() body: unknown) { return approveTopic(this.ctx, a, id, body); }

  @Post('topics/:id/dismiss')
  @HttpCode(200)
  dismiss(@CurrentActor() a: Actor, @Param('id') id: string, @Body() body: unknown) { return dismissTopic(this.ctx, a, id, body); }

  @Post('topics/:id/block')
  @HttpCode(200)
  block(@CurrentActor() a: Actor, @Param('id') id: string, @Body() body: unknown) { return blockTopic(this.ctx, a, id, body); }

  @Post('topics/:id/hold/classify')
  @HttpCode(200)
  classify(@CurrentActor() a: Actor, @Param('id') id: string, @Body() body: unknown) { return classifyHeldTopic(this.ctx, a, id, body); }

  @Get('topic-briefs')
  briefs(@CurrentActor() a: Actor, @Query('state') state?: string) { return listBriefs(this.ctx, a, { state }); }

  /**
   * Hand-off: an approved brief becomes a NARRATED_EXPLAINER project. The body adds the sources with excerpts, the beats
   * and the subject; the source gate refuses unbacked claims (422 FACT_SOURCES_INSUFFICIENT) and creates nothing.
   */
  @Post('topic-briefs/:id/claim')
  @HttpCode(200)
  claim(@CurrentActor() a: Actor, @Param('id') id: string, @Body() body: unknown) {
    return claimBriefForExplainer(this.ctx, a, id, body);
  }

  @Get('trend-sources')
  sources(@CurrentActor() a: Actor) { return trendSources(this.ctx, a); }

  @Post('trend-sources/collect')
  @HttpCode(200)
  collect(@CurrentActor() a: Actor) { return collectNow(this.ctx, a, { angles: MlxScriptAngleGenerator.fromEnv() }); }

  @Post('trend-sources/youtube/collect')
  @HttpCode(200)
  collectYouTube(@CurrentActor() a: Actor) { return collectNow(this.ctx, a, { youtubeOnly: true, angles: MlxScriptAngleGenerator.fromEnv() }); }
}
