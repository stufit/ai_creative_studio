import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { DomainError } from '@acs/contracts';
import type { Actor } from '@acs/orchestrator';
import { CurrentActor } from '../../auth/auth.guard';
import { OPERATORS, PLATFORM_CONTEXT, PlatformContext } from '../context';
import { MlxScriptAngleGenerator } from './angles';
import { autoPrepareTopic, topicScriptModel } from './auto-script';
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
  async approve(@CurrentActor() a: Actor, @Param('id') id: string, @Body() body: unknown) {
    const result = await approveTopic(this.ctx, a, id, body);
    const model = topicScriptModel();
    if (!model || result.brief.handoffState !== 'READY_FOR_FORMAT') return result;
    return { ...result, brief: await autoPrepareTopic(this.ctx, a, result.brief.id, { complete: (prompt, mode) => model.complete(prompt, true, mode) }) };
  }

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
  async briefs(@CurrentActor() a: Actor, @Query('state') state?: string) {
    return { ...await listBriefs(this.ctx, a, { state }), automationEnabled: !!topicScriptModel() };
  }

  @Post('topic-briefs/:id/prepare')
  @HttpCode(200)
  async prepare(@CurrentActor() a: Actor, @Param('id') id: string) {
    await this.ctx.requireRole(a, OPERATORS);
    const model = topicScriptModel();
    if (!model) throw new DomainError('DEPENDENCY', '로컬 대본 모델이 준비되지 않았습니다.', [], 'MODEL_UNAVAILABLE');
    return autoPrepareTopic(this.ctx, a, id, { complete: (prompt, mode) => model.complete(prompt, true, mode) });
  }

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
