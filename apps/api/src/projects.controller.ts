import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { DomainError } from '@acs/contracts';
import type { Actor, ProjectRecord, Studio } from '@acs/orchestrator';
import { InMemoryQueue } from '@acs/orchestrator';
import { STUDIO } from './studio.factory';

/** Dev-only identity from headers. Real OAuth/session auth replaces this before any shared deployment (task P1-AUTH). */
function actor(h: Record<string, string | undefined>): Actor {
  const userId = h['x-user-id'], workspaceId = h['x-workspace-id'];
  if (!userId || !workspaceId) throw new DomainError('NOT_FOUND', 'Not found');
  return { userId, workspaceId };
}
const view = (p: ProjectRecord) => ({
  id: p.id, state: p.state, stateReasons: p.stateReasons, version: p.version, purpose: p.request.purpose, format: p.request.format,
  executionMode: p.request.executionMode, renderId: p.renderId ?? null, approvedRenderId: p.approvedRenderId ?? null,
  nodes: p.plan?.nodes.map((n) => ({ key: n.key, status: n.status, detail: n.detail })) ?? [],
  scenes: Object.values(p.scenes).map((s) => ({ sceneId: s.sceneId, generationNo: s.generationNo, qa: s.qa ?? null, model: s.media?.modelKey ?? null })),
  disclosures: p.disclosures, compliance: p.compliance ?? null, finalQa: p.finalQa ?? null,
});

@Controller('v1')
export class ProjectsController {
  constructor(@Inject(STUDIO) private readonly studio: Studio) {}

  @Get('health')
  health() { return { status: 'ok', phase: 2, store: this.studio.durable ? 'postgresql' : 'in-memory', paidProviders: false, publishing: false }; }

  @Post('projects')
  async create(@Headers() h: Record<string, string>, @Body() body: unknown) { return view(await this.studio.createProject(actor(h), body)); }

  @Get('projects/:id')
  async get(@Headers() h: Record<string, string>, @Param('id') id: string) { return view(await this.studio.getProject(actor(h), id)); }

  @Post('projects/:id/run')
  @HttpCode(202)
  async run(@Headers() h: Record<string, string>, @Param('id') id: string) {
    const key = h['idempotency-key'];
    if (!key) throw new DomainError('VALIDATION', 'Idempotency-Key header is required');
    const r = await this.studio.runProject(actor(h), id, key);
    // Without a worker process (in-memory queue) the API drains inline so local dev works end to end.
    if (this.studio.queue instanceof InMemoryQueue) await this.studio.drain();
    return r;
  }

  @Get('projects/:id/costs')
  costs(@Headers() h: Record<string, string>, @Param('id') id: string) { return this.studio.costs(actor(h), id); }

  @Post('projects/:id/scenes/:sceneId/regenerate')
  @HttpCode(202)
  async regenerate(@Headers() h: Record<string, string>, @Param('id') id: string, @Param('sceneId') sceneId: string) {
    await this.studio.regenerateScene(actor(h), id, sceneId);
    if (this.studio.queue instanceof InMemoryQueue) await this.studio.drain();
    return { accepted: true };
  }

  @Post('projects/:id/renders/:renderId/approve')
  async approve(@Headers() h: Record<string, string>, @Param('id') id: string, @Param('renderId') renderId: string, @Body() body: { channelIds?: string[] }) {
    const a = await this.studio.approveRender(actor(h), id, { renderId, channelIds: body?.channelIds ?? [] });
    return { approvalId: a.id, bindingHash: a.bindingHash };
  }

  @Post('projects/:id/authorizations')
  async authorize(@Headers() h: Record<string, string>, @Param('id') id: string, @Body() body: { kind: 'PAID_API_CALL' | 'EXTERNAL_FALLBACK' | 'PUBLIC_PUBLISH'; maxAmountKrw?: number; expiresAt?: string }) {
    const a = await this.studio.grantAuthorization(actor(h), { projectId: id, ...body });
    return { authorizationId: a.id, kind: a.kind };
  }

  @Post('projects/:id/publish')
  async publish(@Headers() h: Record<string, string>, @Param('id') id: string) { return this.studio.requestPublish(actor(h), id); }
}
