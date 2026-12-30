import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { DomainError } from '@acs/contracts';
import type { Actor, Studio } from '@acs/orchestrator';
import { InMemoryQueue } from '@acs/orchestrator';
import { CurrentActor, Public } from './auth/auth.guard';
import { RUNTIME, type Runtime, STUDIO } from './studio.factory';
import { projectSummary, projectView } from './views';

/** Identity comes from the session (SessionGuard). Roles and workspace scope are checked by the Studio on every call. */
@Controller('v1')
export class ProjectsController {
  constructor(@Inject(STUDIO) private readonly studio: Studio, @Inject(RUNTIME) private readonly runtime: Runtime) {}

  /** Public: no URL or token of the worker, only the mode, the renderer and which local profiles are routable. */
  @Public()
  @Get('health')
  health() {
    const i = this.runtime.inference;
    return {
      status: 'ok', phase: 2, store: this.studio.durable ? 'postgresql' : 'in-memory', paidProviders: false, publishing: false,
      inference: i ? {
        mode: i.mode, renderer: i.renderer, mockProviders: i.mockProviders, localWorker: i.worker?.status ?? 'not_configured',
        localProfiles: i.localProfiles.map((p) => ({ profileKey: p.profileKey, capabilities: p.capabilities, runnable: p.runnable })),
      } : null,
    };
  }

  @Get('projects')
  async list(@CurrentActor() a: Actor) { return { projects: (await this.studio.listProjects(a)).map(projectSummary) }; }

  @Post('projects')
  async create(@CurrentActor() a: Actor, @Body() body: unknown) { return projectView(await this.studio.createProject(a, body)); }

  @Get('projects/:id')
  async get(@CurrentActor() a: Actor, @Param('id') id: string) {
    const { project, jobs, attempts } = await this.studio.inspect(a, id);
    const active = new Set(attempts.filter((attempt) => attempt.state === 'SUBMITTING' || attempt.state === 'RUNNING').map((attempt) => attempt.jobId));
    return projectView(project, new Set(jobs.filter((job) => active.has(job.id)).map((job) => job.nodeKey)));
  }

  @Post('projects/:id/run')
  @HttpCode(202)
  async run(@CurrentActor() a: Actor, @Headers('idempotency-key') key: string | undefined, @Param('id') id: string) {
    if (!key) throw new DomainError('VALIDATION', 'Idempotency-Key header is required');
    const r = await this.studio.runProject(a, id, key);
    // Without a worker process (in-memory queue) the API drains inline so local dev works end to end.
    if (this.studio.queue instanceof InMemoryQueue) await this.studio.drain();
    return r;
  }

  @Post('projects/:id/flow-keyframes/complete')
  @HttpCode(202)
  async completeFlowKeyframes(@CurrentActor() a: Actor, @Param('id') id: string, @Body() body: { version?: number }) {
    if (!Number.isSafeInteger(body?.version)) throw new DomainError('VALIDATION', 'Project version is required');
    const out = await this.studio.completeFlowKeyframes(a, id, body.version!);
    if (this.studio.queue instanceof InMemoryQueue) await this.studio.drain();
    return out;
  }

  @Get('projects/:id/costs')
  costs(@CurrentActor() a: Actor, @Param('id') id: string) { return this.studio.costs(a, id); }

  @Post('projects/:id/scenes/:sceneId/regenerate')
  @HttpCode(202)
  async regenerate(@CurrentActor() a: Actor, @Param('id') id: string, @Param('sceneId') sceneId: string) {
    await this.studio.regenerateScene(a, id, sceneId);
    if (this.studio.queue instanceof InMemoryQueue) await this.studio.drain();
    return { accepted: true };
  }

  @Post('projects/:id/renders/:renderId/approve')
  async approve(@CurrentActor() a: Actor, @Param('id') id: string, @Param('renderId') renderId: string, @Body() body: { channelIds?: string[]; reviewId?: string }) {
    const r = await this.studio.approveRender(a, id, { renderId, reviewId: body?.reviewId ?? '', channelIds: Array.isArray(body?.channelIds) ? body.channelIds.map(String) : [] });
    return { approvalId: r.id, bindingHash: r.bindingHash };
  }

  /** Issue a customer review link for the current render. The token appears in this response only. */
  @Post('projects/:id/client-review-links')
  async createLink(@CurrentActor() a: Actor, @Param('id') id: string, @Body() body: { clientLabel?: string; expiresInHours?: number }) {
    const { link, token } = await this.studio.createClientReviewLink(a, id, { clientLabel: body?.clientLabel, expiresInHours: body?.expiresInHours });
    return { id: link.id, token, path: `/review/${token}`, renderId: link.renderId, clientLabel: link.clientLabel, expiresAt: link.expiresAt };
  }

  @Delete('projects/:id/client-review-links/:linkId')
  @HttpCode(204)
  async revokeLink(@CurrentActor() a: Actor, @Param('id') id: string, @Param('linkId') linkId: string): Promise<void> {
    await this.studio.revokeClientReviewLink(a, id, linkId);
  }

  @Post('projects/:id/authorizations')
  async authorize(@CurrentActor() a: Actor, @Param('id') id: string, @Body() body: { kind: 'PAID_API_CALL' | 'EXTERNAL_FALLBACK' | 'PUBLIC_PUBLISH'; maxAmountKrw?: number; expiresAt?: string; approvalId?: string }) {
    const r = await this.studio.grantAuthorization(a, { ...body, projectId: id,
      ...(body?.kind === 'PUBLIC_PUBLISH' && { approvalId: typeof body.approvalId === 'string' ? body.approvalId : '' }),
    });
    return { authorizationId: r.id, kind: r.kind };
  }

  @Post('projects/:id/publish')
  async publish(@CurrentActor() a: Actor, @Param('id') id: string) { return this.studio.requestPublish(a, id); }
}
