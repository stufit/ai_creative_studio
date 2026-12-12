import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import type { Actor } from '@acs/orchestrator';
import { CurrentActor } from '../../auth/auth.guard';
import { OPERATORS, PLATFORM_CONTEXT, PlatformContext, READERS } from '../context';
import { workspaceChannels } from '../posts/posts.core';
import { catalogFor } from './catalog-adapter';
import { conceptView, generateConcepts, getConcept, listConcepts, selectConcept } from './concepts.core';
import { createRule, listRules, pauseRule, readRule, resumeRule, runRule, updateRule } from './rules.core';

/**
 * W05 wizard: concept drafts (3 per group, mock planner, no budget) and selection (project + one run).
 * GET /v1/concepts/options is the wizard's product/asset source until the catalog feature's /v1/products is wired in.
 */
@Controller('v1')
export class ConceptsController {
  constructor(@Inject(PLATFORM_CONTEXT) private readonly ctx: PlatformContext) {}

  @Get('concepts/options')
  async options(@CurrentActor() a: Actor) {
    await this.ctx.requireRole(a, READERS);
    const [o, channels] = await Promise.all([catalogFor(this.ctx).options(a), workspaceChannels(this.ctx, a)]);
    return { ...o, channels: channels.map((c) => ({ id: c.id, platform: c.platform, displayName: c.displayName ?? null, enabled: c.enabled })) };
  }

  @Post('concepts')
  async create(@CurrentActor() a: Actor, @Body() body: unknown) { return generateConcepts(this.ctx, a, body); }

  @Get('concepts')
  async list(@CurrentActor() a: Actor, @Query('groupId') groupId?: string, @Query('automationRuleId') automationRuleId?: string, @Query('state') state?: string) {
    return { drafts: await listConcepts(this.ctx, a, { groupId, automationRuleId, state }) };
  }

  @Get('concepts/:id')
  async get(@CurrentActor() a: Actor, @Param('id') id: string) { return conceptView(await getConcept(this.ctx, a, id)); }

  @Post('concepts/:id/select')
  @HttpCode(200)
  async select(@CurrentActor() a: Actor, @Param('id') id: string) {
    await this.ctx.requireRole(a, OPERATORS);
    return selectConcept(this.ctx, a, id);
  }
}

/** W13 series & automation rules. Rules plan concepts only; see rules.core.ts for the automation boundary. */
@Controller('v1/automation-rules')
export class AutomationRulesController {
  constructor(@Inject(PLATFORM_CONTEXT) private readonly ctx: PlatformContext) {}

  @Get()
  async list(@CurrentActor() a: Actor) { return { rules: await listRules(this.ctx, a) }; }

  @Post()
  create(@CurrentActor() a: Actor, @Body() body: unknown) { return createRule(this.ctx, a, body); }

  @Get(':id')
  get(@CurrentActor() a: Actor, @Param('id') id: string) { return readRule(this.ctx, a, id); }

  @Put(':id')
  put(@CurrentActor() a: Actor, @Param('id') id: string, @Body() body: unknown) { return updateRule(this.ctx, a, id, body); }

  @Patch(':id')
  patch(@CurrentActor() a: Actor, @Param('id') id: string, @Body() body: unknown) { return updateRule(this.ctx, a, id, body); }

  @Post(':id/pause')
  @HttpCode(200)
  pause(@CurrentActor() a: Actor, @Param('id') id: string) { return pauseRule(this.ctx, a, id); }

  @Post(':id/resume')
  @HttpCode(200)
  resume(@CurrentActor() a: Actor, @Param('id') id: string) { return resumeRule(this.ctx, a, id); }

  @Post(':id/run')
  @HttpCode(200)
  run(@CurrentActor() a: Actor, @Param('id') id: string, @Body() body: unknown) { return runRule(this.ctx, a, id, body); }
}
