import { randomUUID } from 'node:crypto';
import {
  type AdminAuthorization, type AuthorizationKind, DomainError, type GenerationProvider, type Platform, type ProjectRequest,
  activeAuthorization, hashJson, isBlocked, parseProjectRequest,
} from '@acs/contracts';
import { POLICY_VERSION, approvalBindingHash } from '@acs/compliance';
import type { FxSnapshot, ModelRegistry } from '@acs/providers';
import { MockRenderer, type Renderer } from '@acs/render';
import { type WorkflowTemplate, compilePlan } from '@acs/workflows';
import { type Actor, type Approval, InMemoryStore, type ProjectRecord, type PublishJob } from './domain';
import { Engine } from './engine';
import { InMemoryQueue, type JobQueue, type QueueJob } from './queue';

/** SNS publishing port. Phase 1 ships no real implementation; without one, publish requests are refused. */
export interface Publisher {
  publish(input: { channelId: string; platform: Platform; renderUri: string; renderSha256: string; caption: string; idempotencyKey: string }): Promise<{ externalPostId: string }>;
}

export interface StudioOptions {
  registry: ModelRegistry;
  providers: Record<string, GenerationProvider>;
  template: WorkflowTemplate;
  store?: InMemoryStore;
  queue?: JobQueue;
  renderer?: Renderer;
  publisher?: Publisher;
  fx?: FxSnapshot;
  now?: () => Date;
  paidProvidersEnabled?: boolean;
}

const OPERATORS = ['OWNER', 'OPERATOR'] as const;

export class Studio {
  readonly store: InMemoryStore;
  readonly engine: Engine;
  readonly queue: JobQueue;
  private readonly now: () => Date;
  private readonly publisher?: Publisher;

  constructor(private readonly o: StudioOptions) {
    this.store = o.store ?? new InMemoryStore();
    this.queue = o.queue ?? new InMemoryQueue();
    this.now = o.now ?? (() => new Date());
    this.publisher = o.publisher;
    this.engine = new Engine({
      store: this.store, registry: o.registry, providers: o.providers, template: o.template, renderer: o.renderer ?? new MockRenderer(),
      // Fixed planning rate from the design docs (architecture §13.1); not a live FX quote.
      fx: o.fx ?? { usdKrw: 1450, capturedAt: this.now().toISOString(), source: 'design-doc-fixed-assumption' },
      now: this.now, paidProvidersEnabled: o.paidProvidersEnabled ?? false,
    });
  }

  // ---------------------------------------------------------------- authz helpers
  private requireRole(actor: Actor, allowed: readonly string[]): void {
    const role = this.store.role(actor);
    // Non-members learn nothing about the workspace (A07/T12).
    if (!role) throw new DomainError('NOT_FOUND', 'Not found');
    if (!allowed.includes(role)) throw new DomainError('FORBIDDEN', `Role ${role} may not perform this action`);
  }
  private project(actor: Actor, id: string): ProjectRecord {
    const p = this.store.scoped(this.store.projects, actor.workspaceId, id);
    if (!p || !this.store.role(actor)) {
      this.audit(actor, 'access.denied', id);
      throw new DomainError('NOT_FOUND', 'Project not found');
    }
    return p;
  }
  private audit(actor: Actor, action: string, entityId: string, data?: unknown): void {
    this.store.audit.push({ workspaceId: actor.workspaceId, actorId: actor.userId, action, entityId, at: this.now().toISOString(), data });
  }

  // ---------------------------------------------------------------- projects
  /** POST /v1/projects — schema (422) then ownership of every referenced ID (404, no existence leak). Nothing runs. */
  createProject(actor: Actor, raw: unknown): ProjectRecord {
    this.requireRole(actor, OPERATORS);
    const request: ProjectRequest = parseProjectRequest(raw);
    const s = this.store, w = actor.workspaceId, i = request.input;
    const refs: [string, unknown][] = [
      ['rightsRecordId', i.rightsRecordId && s.scoped(s.rights, w, i.rightsRecordId)],
      ['characterAssetId', i.characterAssetId && s.scoped(s.assets, w, i.characterAssetId)],
      ['motionAssetId', i.motionAssetId && s.scoped(s.assets, w, i.motionAssetId)],
      ['audioAssetId', i.audioAssetId && s.scoped(s.assets, w, i.audioAssetId)],
      ['productVersionId', i.productVersionId && s.scoped(s.productVersions, w, i.productVersionId)],
      ['brandVersionId', i.brandVersionId && s.scoped(s.brandVersions, w, i.brandVersionId)],
      ['campaignId', i.campaignId && s.scoped(s.campaigns, w, i.campaignId)],
      ['destinationId', i.destinationId && s.scoped(s.destinations, w, i.destinationId)],
      ['offerSnapshotId', i.offerSnapshotId && s.scoped(s.offers, w, i.offerSnapshotId)],
      ...(i.claimIds ?? []).map((c): [string, unknown] => ['claimIds', s.claims.find((x) => x.workspaceId === w && x.claimId === c)]),
    ];
    const missing = refs.filter(([k, v]) => (i as Record<string, unknown>)[k] !== undefined && !v).map(([k]) => k);
    if (missing.length) {
      this.audit(actor, 'project.create.denied', 'n/a', { fields: missing });
      throw new DomainError('NOT_FOUND', 'Referenced resource not found', missing.map((m) => ({ path: `input.${m}`, message: 'not found' })));
    }
    const at = this.now().toISOString();
    const p: ProjectRecord = {
      id: randomUUID(), workspaceId: w, createdBy: actor.userId, request, state: 'DRAFT', stateReasons: [], version: 1, scenes: {},
      disclosures: [], caption: '', routeAudit: [], qaRetries: 0, createdAt: at, updatedAt: at,
    };
    s.projects.set(p.id, p);
    this.audit(actor, 'project.create', p.id);
    return p;
  }

  getProject(actor: Actor, id: string): ProjectRecord { return this.project(actor, id); }

  /** POST /v1/projects/:id/run — 202 semantics; the same Idempotency-Key always maps to the same run (T02). */
  async runProject(actor: Actor, id: string, idempotencyKey: string): Promise<{ projectId: string; accepted: boolean; duplicate: boolean }> {
    this.requireRole(actor, OPERATORS);
    const p = this.project(actor, id);
    const key = `run:${p.workspaceId}:${p.id}:${idempotencyKey}`; // scoped per project, so one key never aliases another project
    if (this.store.idempotency.has(key)) return { projectId: this.store.idempotency.get(key)!, accepted: true, duplicate: true };
    if (p.state === 'DRAFT') {
      p.plan = compilePlan(this.o.template, p.request);
    } else if (isBlocked(p.state) || p.state === 'FAILED') {
      // Operator fixed the cause: re-run every gate, then resume from the node that stopped.
      this.engine.setState(p, 'VALIDATING', ['RESUME']);
      this.engine.reopen(p, ['validate', 'rights', 'product_snapshot', 'claims']);
      for (const n of p.plan!.nodes) if (n.status === 'FAILED') n.status = 'PENDING';
    } else {
      throw new DomainError('CONFLICT', `Project in state ${p.state} cannot be started`);
    }
    this.store.idempotency.set(key, p.id);
    this.audit(actor, 'project.run', p.id, { idempotencyKey });
    this.emitAdvance(p.id);
    await this.relayOutbox();
    return { projectId: p.id, accepted: true, duplicate: false };
  }

  // ---------------------------------------------------------------- outbox → queue → engine
  private emitAdvance(projectId: string): void {
    this.store.outbox.push({ id: randomUUID(), type: 'project.advance', projectId });
  }
  /** Transactional-outbox relay (architecture §10.2): the DB row is written first, delivery is retried from it. */
  async relayOutbox(): Promise<void> {
    for (const e of this.store.outbox.filter((x) => !x.publishedAt)) {
      await this.queue.enqueue({ name: 'project.advance', projectId: e.projectId, dedupeId: e.id });
      e.publishedAt = this.now().toISOString();
    }
  }
  /** Queue consumer: one DAG node per job. */
  async handleJob(job: QueueJob): Promise<void> {
    if (await this.engine.advance(job.projectId)) { this.emitAdvance(job.projectId); await this.relayOutbox(); }
  }
  /** Test/dev convenience for the in-memory queue. */
  async drain(): Promise<void> {
    if (!(this.queue instanceof InMemoryQueue)) throw new Error('drain() requires InMemoryQueue');
    await this.queue.drain((j) => this.handleJob(j));
  }

  // ---------------------------------------------------------------- admin authorization (ADR-0006)
  grantAuthorization(actor: Actor, input: { projectId: string; kind: AuthorizationKind; maxAmountKrw?: number; expiresAt?: string; channelIds?: string[] }): AdminAuthorization {
    this.requireRole(actor, ['OWNER']);
    const p = this.project(actor, input.projectId);
    if (input.kind === 'PAID_API_CALL' && !(input.maxAmountKrw && input.maxAmountKrw > 0)) throw new DomainError('VALIDATION', 'PAID_API_CALL authorization needs maxAmountKrw > 0');
    let bindingHash: string | undefined;
    if (input.kind === 'PUBLIC_PUBLISH') {
      const approval = this.liveApproval(p);
      if (!approval) throw new DomainError('CONFLICT', 'PUBLIC_PUBLISH can only be authorized for an approved render');
      bindingHash = approval.bindingHash;
    }
    const a: AdminAuthorization = { id: randomUUID(), workspaceId: p.workspaceId, projectId: p.id, kind: input.kind, maxAmountKrw: input.maxAmountKrw, bindingHash, approvedBy: actor.userId, approvedAt: this.now().toISOString(), expiresAt: input.expiresAt };
    this.store.authorizations.push(a);
    this.audit(actor, `authorization.grant.${input.kind}`, p.id, { authorizationId: a.id, maxAmountKrw: a.maxAmountKrw });
    return a;
  }

  // ---------------------------------------------------------------- approval
  private binding(p: ProjectRecord, channelIds: string[]): string {
    const render = this.store.renders.get(p.renderId!)!;
    return approvalBindingHash({
      renderSha256: render.output.sha256, editManifestHash: render.output.editSpecHash, caption: p.caption,
      ctaDestinationId: p.request.input.destinationId ?? null, channelIds,
      // Live data, not the frozen copy: if anything bound changed since approval the hash no longer matches.
      snapshotHash: hashJson(this.engine.liveSnapshot(p)), disclosureCodes: p.disclosures.map((d) => d.code), policyVersion: POLICY_VERSION,
    });
  }
  private liveApproval(p: ProjectRecord): Approval | undefined {
    return this.store.approvals.find((a) => a.projectId === p.id && a.renderId === p.approvedRenderId && a.kind === 'ADMIN' && !a.revokedAt);
  }
  private revokeApprovals(p: ProjectRecord, reason: string): void {
    const at = this.now().toISOString();
    for (const a of this.store.approvals) if (a.projectId === p.id && !a.revokedAt) { a.revokedAt = at; a.revokeReason = reason; }
    for (const a of this.store.authorizations) if (a.projectId === p.id && a.kind === 'PUBLIC_PUBLISH' && !a.revokedAt) a.revokedAt = at;
    p.approvedRenderId = undefined;
  }

  /** POST /v1/renders/:id/approve — a human decision bound to the exact render, caption, CTA, channels and data versions. */
  approveRender(actor: Actor, projectId: string, input: { renderId: string; channelIds: string[] }): Approval {
    this.requireRole(actor, OPERATORS);
    const p = this.project(actor, projectId);
    if (p.state !== 'REVIEW_REQUIRED') throw new DomainError('CONFLICT', `Project in state ${p.state} is not awaiting review`);
    if (input.renderId !== p.renderId) throw new DomainError('CONFLICT', 'Only the current render can be approved');
    for (const c of input.channelIds) if (!this.store.scoped(this.store.channels, p.workspaceId, c)) throw new DomainError('NOT_FOUND', 'Channel not found');
    const a: Approval = { id: randomUUID(), projectId: p.id, renderId: input.renderId, kind: 'ADMIN', reviewerId: actor.userId, bindingHash: this.binding(p, input.channelIds), channelIds: [...input.channelIds], approvedAt: this.now().toISOString() };
    this.store.approvals.push(a);
    p.approvedRenderId = input.renderId;
    this.engine.setState(p, 'APPROVED');
    p.plan!.nodes.find((n) => n.key === 'approval')!.status = 'DONE';
    this.audit(actor, 'render.approve', p.id, { renderId: input.renderId, bindingHash: a.bindingHash });
    return a;
  }

  /** Any edit to a bound field voids the approval (A09/T10). */
  updateCaption(actor: Actor, projectId: string, caption: string): void {
    this.requireRole(actor, OPERATORS);
    const p = this.project(actor, projectId);
    p.caption = caption;
    if (p.state === 'APPROVED' || p.state === 'SCHEDULED') { this.revokeApprovals(p, 'CAPTION_CHANGED'); this.engine.setState(p, 'REVIEW_REQUIRED', ['CAPTION_CHANGED']); }
    this.audit(actor, 'project.caption.update', p.id);
  }

  /** POST /v1/scenes/:id/regenerate — new attempt for that scene only; every approval is voided (T08/A22). */
  async regenerateScene(actor: Actor, projectId: string, sceneId: string): Promise<void> {
    this.requireRole(actor, OPERATORS);
    const p = this.project(actor, projectId);
    if (p.state !== 'REVIEW_REQUIRED' && p.state !== 'APPROVED') throw new DomainError('CONFLICT', `Cannot regenerate in state ${p.state}`);
    if (p.scenes[sceneId]?.composite) throw new DomainError('CONFLICT', 'Locked-composite scenes are deterministic and cannot be regenerated');
    this.engine.resetScene(p, sceneId);
    this.revokeApprovals(p, 'SCENE_REGENERATED');
    this.engine.setState(p, 'GENERATING', [`REGENERATE:${sceneId}`]);
    this.engine.reopen(p, ['generate', 'motion', 'scene_qa', 'render', 'final_qa', 'ad_qa', 'approval']);
    this.audit(actor, 'scene.regenerate', p.id, { sceneId });
    this.emitAdvance(p.id);
    await this.relayOutbox();
  }

  /** Operator resolution of SUBMIT_UNKNOWN after checking the provider console (architecture §7.1). */
  async reconcileSubmit(actor: Actor, projectId: string, input: { attemptId: string; outcome: 'NOT_ACCEPTED' }): Promise<void> {
    this.requireRole(actor, OPERATORS);
    const p = this.project(actor, projectId);
    if (p.state !== 'SUBMIT_UNKNOWN') throw new DomainError('CONFLICT', 'Project is not in SUBMIT_UNKNOWN');
    const attempt = this.store.attempts.find((a) => a.id === input.attemptId && a.state === 'SUBMIT_UNKNOWN');
    if (!attempt) throw new DomainError('NOT_FOUND', 'Attempt not found');
    this.engine.setState(p, 'RECONCILING');
    attempt.state = 'NOT_ACCEPTED';
    this.engine.budget.release({ workspaceId: p.workspaceId, projectId: p.id, attemptId: attempt.id, amountKrw: attempt.reservedKrw });
    this.engine.setState(p, 'GENERATING', ['RECONCILED_NOT_ACCEPTED']);
    for (const n of p.plan!.nodes) if (n.status === 'FAILED') n.status = 'PENDING';
    this.audit(actor, 'attempt.reconcile', p.id, input);
    this.emitAdvance(p.id);
    await this.relayOutbox();
  }

  costs(actor: Actor, projectId: string): { maxCostKrw: number; committedKrw: number; settledKrw: number; entries: number } {
    const p = this.project(actor, projectId);
    return { maxCostKrw: p.request.maxCostKrw, committedKrw: this.engine.budget.committedKrw(p.id), settledKrw: this.engine.budget.settledKrw(p.id), entries: this.store.ledger.filter((e) => e.projectId === p.id).length };
  }

  // ---------------------------------------------------------------- publish (separate, explicitly approved request)
  /**
   * POST /v1/publish-jobs. Requires: APPROVED state, an unrevoked approval whose binding still matches live data,
   * an OWNER PUBLIC_PUBLISH authorization for that binding, and a clean preflight. Never triggered by a generation run.
   */
  async requestPublish(actor: Actor, projectId: string): Promise<{ state: string; jobs: PublishJob[] }> {
    this.requireRole(actor, OPERATORS);
    const p = this.project(actor, projectId);
    if (!this.publisher) throw new DomainError('EXTERNAL_CALL_BLOCKED', 'Publishing is disabled: no publisher is configured in this phase', [], 'PUBLISH_DISABLED');
    const retry = p.state === 'PARTIALLY_PUBLISHED';
    if (p.state !== 'APPROVED' && !retry) throw new DomainError('CONFLICT', `Project in state ${p.state} cannot be published`);
    const approval = this.liveApproval(p);
    if (!approval) throw new DomainError('APPROVAL_REQUIRED', 'No valid approval for the current render', [], 'RENDER_APPROVAL');
    if (!retry && this.binding(p, approval.channelIds) !== approval.bindingHash) {
      this.revokeApprovals(p, 'BOUND_DATA_CHANGED');
      this.engine.setState(p, 'REVIEW_REQUIRED', ['BOUND_DATA_CHANGED']);
      this.audit(actor, 'publish.refused.binding', p.id);
      throw new DomainError('CONFLICT', 'Approved content or its bound data changed; a new approval is required', [], 'BOUND_DATA_CHANGED');
    }
    const auth = activeAuthorization(this.store.authorizations.filter((a) => a.workspaceId === p.workspaceId), 'PUBLIC_PUBLISH', p.id, this.now());
    if (!auth || auth.bindingHash !== approval.bindingHash) throw new DomainError('APPROVAL_REQUIRED', 'Public publishing requires an admin PUBLIC_PUBLISH authorization for this approval', [], 'PUBLIC_PUBLISH');
    if (!retry) {
      const pre = this.engine.preflight(p);
      if (pre) { this.revokeApprovals(p, 'PREFLIGHT_FAILED'); this.engine.setState(p, pre[0], pre[1]); throw new DomainError('CONFLICT', `Preflight failed: ${pre[1].join(', ')}`, [], pre[0]); }
      this.engine.setState(p, 'SCHEDULED');
    }
    this.engine.setState(p, 'PUBLISHING');
    const render = this.store.renders.get(approval.renderId)!;
    for (const channelId of approval.channelIds) {
      const idempotencyKey = hashJson({ render: render.output.sha256, channelId });
      let job = this.store.publishJobs.find((j) => j.idempotencyKey === idempotencyKey);
      if (!job) { job = { id: randomUUID(), projectId: p.id, renderId: render.id, channelId, idempotencyKey, state: 'PENDING' }; this.store.publishJobs.push(job); }
      if (job.state === 'PUBLISHED') continue; // A27: never re-post to a platform that already succeeded
      try {
        const ch = this.store.channels.get(channelId)!;
        const r = await this.publisher.publish({ channelId, platform: ch.platform, renderUri: render.output.uri, renderSha256: render.output.sha256, caption: p.caption, idempotencyKey });
        job.state = 'PUBLISHED'; job.externalPostId = r.externalPostId; job.error = undefined;
      } catch (e) { job.state = 'FAILED'; job.error = e instanceof Error ? e.message : String(e); }
    }
    const jobs = this.store.publishJobs.filter((j) => j.projectId === p.id && j.renderId === render.id);
    const ok = jobs.filter((j) => j.state === 'PUBLISHED').length;
    this.engine.setState(p, ok === jobs.length ? 'PUBLISHED' : ok > 0 ? 'PARTIALLY_PUBLISHED' : 'FAILED', jobs.filter((j) => j.error).map((j) => `${j.channelId}:${j.error}`));
    this.audit(actor, 'publish.result', p.id, { state: p.state, authorizationId: auth.id });
    return { state: p.state, jobs };
  }
}
