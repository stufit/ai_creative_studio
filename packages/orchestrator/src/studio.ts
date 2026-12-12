import { randomUUID } from 'node:crypto';
import {
  type AdminAuthorization, type AuthorizationKind, DomainError, type GenerationProvider, type Platform, type ProjectRequest,
  activeAuthorization, hashJson, isBlocked, parseProjectRequest,
} from '@acs/contracts';
import { POLICY_VERSION, approvalBindingHash } from '@acs/compliance';
import type { FxSnapshot, ModelRegistry } from '@acs/providers';
import { MockRenderer, type Renderer } from '@acs/render';
import { type WorkflowTemplate, compilePlan } from '@acs/workflows';
import { Semaphore } from './budget';
import { type Actor, type Approval, InMemoryStore, type ProjectRecord, type PublishJob } from './domain';
import { Engine } from './engine';
import { InMemoryPersistence, type Persistence, type UnitOfWork, type UnitScope } from './persistence';
import { type PollPolicyResolver, abandonsUnit } from './polling';
import { InMemoryQueue, type JobQueue, type QueueJob } from './queue';

/** SNS publishing port. Phase 1 ships no real implementation; without one, publish requests are refused. */
export interface Publisher {
  publish(input: { channelId: string; platform: Platform; renderUri: string; renderSha256: string; caption: string; idempotencyKey: string }): Promise<{ externalPostId: string }>;
}

export interface StudioOptions {
  registry: ModelRegistry;
  providers: Record<string, GenerationProvider>;
  template: WorkflowTemplate;
  /** In-memory mode: the shared store. Ignored when `persistence` is given. */
  store?: InMemoryStore;
  /** Durable mode (PostgreSQL). Each operation hydrates its own working store and commits it in one transaction. */
  persistence?: Persistence;
  queue?: JobQueue;
  renderer?: Renderer;
  publisher?: Publisher;
  fx?: FxSnapshot;
  now?: () => Date;
  paidProvidersEnabled?: boolean;
  /** Backoff/deadline per provider call (see createPollPolicyResolver). Default: real backoff, zero delay for mock models. */
  pollPolicy?: PollPolicyResolver;
  /** Wait between provider polls; tests inject a fake that advances the injected clock. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Jitter source in [0, 1). */
  random?: () => number;
}

/** Working context of one operation. */
interface Ctx { store: InMemoryStore; engine: Engine }

const OPERATORS = ['OWNER', 'OPERATOR'] as const;

export class Studio {
  readonly queue: JobQueue;
  /** Process-wide: local GPU work is serialized no matter which unit of work asks for it. */
  readonly localGpu = new Semaphore(1);
  private readonly persistence: Persistence;
  private readonly memory?: { store: InMemoryStore; engine: Engine };
  private readonly now: () => Date;
  private readonly publisher?: Publisher;
  private readonly fx: FxSnapshot;
  private readonly stopping = new AbortController();

  constructor(private readonly o: StudioOptions) {
    this.queue = o.queue ?? new InMemoryQueue();
    this.now = o.now ?? (() => new Date());
    this.publisher = o.publisher;
    // Fixed planning rate from the design docs (architecture §13.1); not a live FX quote.
    this.fx = o.fx ?? { usdKrw: 1450, capturedAt: this.now().toISOString(), source: 'design-doc-fixed-assumption' };
    if (o.persistence) {
      this.persistence = o.persistence;
    } else {
      const store = o.store ?? new InMemoryStore();
      this.persistence = new InMemoryPersistence(store);
      this.memory = { store, engine: this.newEngine({ store, commit: async () => {}, release: async () => {} }) };
    }
  }

  /** In-memory mode only (tests, single-process dev). Durable mode has no process-wide store. */
  get store(): InMemoryStore { if (!this.memory) throw new Error('store is only available in in-memory mode'); return this.memory.store; }
  get engine(): Engine { if (!this.memory) throw new Error('engine is only available in in-memory mode'); return this.memory.engine; }
  get durable(): boolean { return !this.memory; }

  private newEngine(u: UnitOfWork): Engine {
    return new Engine({
      store: u.store, registry: this.o.registry, providers: this.o.providers, template: this.o.template, renderer: this.o.renderer ?? new MockRenderer(),
      fx: this.fx, now: this.now, paidProvidersEnabled: this.o.paidProvidersEnabled ?? false,
      ledger: u.ledger, recordAttempt: u.recordAttempt, localGpu: this.localGpu,
      pollPolicy: this.o.pollPolicy, sleep: this.o.sleep, random: this.o.random,
      renewLease: u.renewLease, leaseMs: u.leaseMs, signal: this.stopping.signal,
    });
  }

  /**
   * Worker shutdown: nodes that are waiting on a provider stop polling at once and fail their queue job with
   * CONFLICT/INTERRUPTED. The provider task keeps running; the redelivered job resumes it from the recorded external id.
   * Irreversible for this Studio instance.
   */
  interrupt(): void { this.stopping.abort(); }

  /**
   * Run one operation as a unit of work. Changes are committed when it succeeds AND when it is refused with a
   * DomainError (refusals leave audit rows and may revoke approvals). Unexpected errors commit nothing, and neither
   * do the "deliver again later" conflicts (lost commit race, lost lease, worker shutdown).
   */
  private async work<T>(scope: UnitScope, fn: (c: Ctx) => Promise<T> | T): Promise<T> {
    const u = await this.persistence.open(scope);
    const c: Ctx = this.memory && u.store === this.memory.store ? this.memory : { store: u.store, engine: this.newEngine(u) };
    try {
      const out = await fn(c);
      await u.commit();
      return out;
    } catch (e) {
      if (e instanceof DomainError && !abandonsUnit(e)) await u.commit();
      throw e;
    } finally {
      await u.release();
    }
  }

  // ---------------------------------------------------------------- authz helpers
  private requireRole(c: Ctx, actor: Actor, allowed: readonly string[]): void {
    const role = c.store.role(actor);
    // Non-members learn nothing about the workspace (A07/T12).
    if (!role) throw new DomainError('NOT_FOUND', 'Not found');
    if (!allowed.includes(role)) throw new DomainError('FORBIDDEN', `Role ${role} may not perform this action`);
  }
  private project(c: Ctx, actor: Actor, id: string): ProjectRecord {
    const p = c.store.scoped(c.store.projects, actor.workspaceId, id);
    if (!p || !c.store.role(actor)) {
      this.audit(c, actor, 'access.denied', id);
      throw new DomainError('NOT_FOUND', 'Project not found');
    }
    return p;
  }
  private audit(c: Ctx, actor: Actor, action: string, entityId: string, data?: unknown): void {
    c.store.audit.push({ workspaceId: actor.workspaceId, actorId: actor.userId, action, entityId, at: this.now().toISOString(), data });
  }

  // ---------------------------------------------------------------- projects
  /** POST /v1/projects — schema (422) then ownership of every referenced ID (404, no existence leak). Nothing runs. */
  createProject(actor: Actor, raw: unknown): Promise<ProjectRecord> {
    return this.work({ workspaceId: actor.workspaceId }, (c) => this.doCreate(c, actor, raw));
  }
  private doCreate(c: Ctx, actor: Actor, raw: unknown): ProjectRecord {
    this.requireRole(c, actor, OPERATORS);
    const request: ProjectRequest = parseProjectRequest(raw);
    const s = c.store, w = actor.workspaceId, i = request.input;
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
      this.audit(c, actor, 'project.create.denied', 'n/a', { fields: missing });
      throw new DomainError('NOT_FOUND', 'Referenced resource not found', missing.map((m) => ({ path: `input.${m}`, message: 'not found' })));
    }
    const at = this.now().toISOString();
    const p: ProjectRecord = {
      id: randomUUID(), workspaceId: w, createdBy: actor.userId, request, state: 'DRAFT', stateReasons: [], version: 1, scenes: {},
      disclosures: [], caption: '', routeAudit: [], qaRetries: 0, createdAt: at, updatedAt: at,
    };
    s.projects.set(p.id, p);
    this.audit(c, actor, 'project.create', p.id);
    return p;
  }

  getProject(actor: Actor, id: string): Promise<ProjectRecord> {
    return this.work({ workspaceId: actor.workspaceId, projectId: id }, (c) => this.project(c, actor, id));
  }

  /** POST /v1/projects/:id/run — 202 semantics; the same Idempotency-Key always maps to the same run (T02). */
  async runProject(actor: Actor, id: string, idempotencyKey: string): Promise<{ projectId: string; accepted: boolean; duplicate: boolean }> {
    const out = await this.work({ workspaceId: actor.workspaceId, projectId: id }, (c) => this.doRun(c, actor, id, idempotencyKey));
    await this.relayOutbox();
    return out;
  }
  private doRun(c: Ctx, actor: Actor, id: string, idempotencyKey: string): { projectId: string; accepted: boolean; duplicate: boolean } {
    this.requireRole(c, actor, OPERATORS);
    const p = this.project(c, actor, id);
    const key = `run:${p.workspaceId}:${p.id}:${idempotencyKey}`; // scoped per project, so one key never aliases another project
    if (c.store.idempotency.has(key)) return { projectId: c.store.idempotency.get(key)!, accepted: true, duplicate: true };
    if (p.state === 'DRAFT' && p.plan) {
      // Accepted under another key and still queued: a second start would run two chains over the same project.
      throw new DomainError('CONFLICT', 'Project has already been started');
    } else if (p.state === 'DRAFT') {
      p.plan = compilePlan(this.o.template, p.request);
    } else if (isBlocked(p.state) || p.state === 'FAILED') {
      // Operator fixed the cause: re-run every gate, then resume from the node that stopped.
      c.engine.setState(p, 'VALIDATING', ['RESUME']);
      c.engine.reopen(p, ['validate', 'rights', 'product_snapshot', 'claims']);
      for (const n of p.plan!.nodes) if (n.status === 'FAILED') n.status = 'PENDING';
    } else {
      throw new DomainError('CONFLICT', `Project in state ${p.state} cannot be started`);
    }
    c.store.idempotency.set(key, p.id);
    this.audit(c, actor, 'project.run', p.id, { idempotencyKey });
    this.emitAdvance(c, p);
    return { projectId: p.id, accepted: true, duplicate: false };
  }

  // ---------------------------------------------------------------- outbox → queue → engine
  private emitAdvance(c: Ctx, p: { id: string; workspaceId: string }): void {
    c.store.outbox.push({ id: randomUUID(), type: 'project.advance', workspaceId: p.workspaceId, projectId: p.id });
  }
  /** Transactional-outbox relay (architecture §10.2): the DB row is written first, delivery is retried from it. */
  async relayOutbox(): Promise<void> {
    for (const e of await this.persistence.pendingOutbox()) {
      await this.queue.enqueue({ name: 'project.advance', workspaceId: e.workspaceId, projectId: e.projectId, dedupeId: e.id });
      await this.persistence.markOutboxPublished(e.id, this.now().toISOString());
    }
  }
  /** Queue consumer: one DAG node per job. */
  async handleJob(job: QueueJob): Promise<void> {
    await this.work({ workspaceId: job.workspaceId, projectId: job.projectId, exclusive: true }, async (c) => {
      if (await c.engine.advance(job.projectId)) this.emitAdvance(c, { id: job.projectId, workspaceId: job.workspaceId });
    });
    await this.relayOutbox();
  }
  /** Test/dev convenience for the in-memory queue. */
  async drain(): Promise<void> {
    if (!(this.queue instanceof InMemoryQueue)) throw new Error('drain() requires InMemoryQueue');
    await this.queue.drain((j) => this.handleJob(j));
  }

  // ---------------------------------------------------------------- admin authorization (ADR-0006)
  grantAuthorization(actor: Actor, input: { projectId: string; kind: AuthorizationKind; maxAmountKrw?: number; expiresAt?: string; channelIds?: string[] }): Promise<AdminAuthorization> {
    return this.work({ workspaceId: actor.workspaceId, projectId: input.projectId }, (c) => this.doGrant(c, actor, input));
  }
  private doGrant(c: Ctx, actor: Actor, input: { projectId: string; kind: AuthorizationKind; maxAmountKrw?: number; expiresAt?: string }): AdminAuthorization {
    this.requireRole(c, actor, ['OWNER']);
    const p = this.project(c, actor, input.projectId);
    if (input.kind === 'PAID_API_CALL' && !(input.maxAmountKrw && input.maxAmountKrw > 0)) throw new DomainError('VALIDATION', 'PAID_API_CALL authorization needs maxAmountKrw > 0');
    let bindingHash: string | undefined;
    if (input.kind === 'PUBLIC_PUBLISH') {
      const approval = this.liveApproval(c, p);
      if (!approval) throw new DomainError('CONFLICT', 'PUBLIC_PUBLISH can only be authorized for an approved render');
      bindingHash = approval.bindingHash;
    }
    const a: AdminAuthorization = { id: randomUUID(), workspaceId: p.workspaceId, projectId: p.id, kind: input.kind, maxAmountKrw: input.maxAmountKrw, bindingHash, approvedBy: actor.userId, approvedAt: this.now().toISOString(), expiresAt: input.expiresAt };
    c.store.authorizations.push(a);
    this.audit(c, actor, `authorization.grant.${input.kind}`, p.id, { authorizationId: a.id, maxAmountKrw: a.maxAmountKrw });
    return a;
  }

  // ---------------------------------------------------------------- approval
  private binding(c: Ctx, p: ProjectRecord, channelIds: string[]): string {
    const render = c.store.renders.get(p.renderId!)!;
    return approvalBindingHash({
      renderSha256: render.output.sha256, editManifestHash: render.output.editSpecHash, caption: p.caption,
      ctaDestinationId: p.request.input.destinationId ?? null, channelIds,
      // Live data, not the frozen copy: if anything bound changed since approval the hash no longer matches.
      snapshotHash: hashJson(c.engine.liveSnapshot(p)), disclosureCodes: p.disclosures.map((d) => d.code), policyVersion: POLICY_VERSION,
    });
  }
  private liveApproval(c: Ctx, p: ProjectRecord): Approval | undefined {
    return c.store.approvals.find((a) => a.projectId === p.id && a.renderId === p.approvedRenderId && a.kind === 'ADMIN' && !a.revokedAt);
  }
  private revokeApprovals(c: Ctx, p: ProjectRecord, reason: string): void {
    const at = this.now().toISOString();
    for (const a of c.store.approvals) if (a.projectId === p.id && !a.revokedAt) { a.revokedAt = at; a.revokeReason = reason; }
    for (const a of c.store.authorizations) if (a.projectId === p.id && a.kind === 'PUBLIC_PUBLISH' && !a.revokedAt) a.revokedAt = at;
    p.approvedRenderId = undefined;
  }

  /** POST /v1/renders/:id/approve — a human decision bound to the exact render, caption, CTA, channels and data versions. */
  approveRender(actor: Actor, projectId: string, input: { renderId: string; channelIds: string[] }): Promise<Approval> {
    return this.work({ workspaceId: actor.workspaceId, projectId }, (c) => this.doApprove(c, actor, projectId, input));
  }
  private doApprove(c: Ctx, actor: Actor, projectId: string, input: { renderId: string; channelIds: string[] }): Approval {
    this.requireRole(c, actor, OPERATORS);
    const p = this.project(c, actor, projectId);
    if (p.state !== 'REVIEW_REQUIRED') throw new DomainError('CONFLICT', `Project in state ${p.state} is not awaiting review`);
    if (input.renderId !== p.renderId) throw new DomainError('CONFLICT', 'Only the current render can be approved');
    for (const ch of input.channelIds) if (!c.store.scoped(c.store.channels, p.workspaceId, ch)) throw new DomainError('NOT_FOUND', 'Channel not found');
    const a: Approval = { id: randomUUID(), projectId: p.id, renderId: input.renderId, kind: 'ADMIN', reviewerId: actor.userId, bindingHash: this.binding(c, p, input.channelIds), channelIds: [...input.channelIds], approvedAt: this.now().toISOString() };
    c.store.approvals.push(a);
    p.approvedRenderId = input.renderId;
    c.engine.setState(p, 'APPROVED');
    p.plan!.nodes.find((n) => n.key === 'approval')!.status = 'DONE';
    this.audit(c, actor, 'render.approve', p.id, { renderId: input.renderId, bindingHash: a.bindingHash });
    return a;
  }

  /** Any edit to a bound field voids the approval (A09/T10). */
  updateCaption(actor: Actor, projectId: string, caption: string): Promise<void> {
    return this.work({ workspaceId: actor.workspaceId, projectId }, (c) => this.doCaption(c, actor, projectId, caption));
  }
  private doCaption(c: Ctx, actor: Actor, projectId: string, caption: string): void {
    this.requireRole(c, actor, OPERATORS);
    const p = this.project(c, actor, projectId);
    p.caption = caption;
    if (p.state === 'APPROVED' || p.state === 'SCHEDULED') { this.revokeApprovals(c, p, 'CAPTION_CHANGED'); c.engine.setState(p, 'REVIEW_REQUIRED', ['CAPTION_CHANGED']); }
    this.audit(c, actor, 'project.caption.update', p.id);
  }

  /** POST /v1/scenes/:id/regenerate — new attempt for that scene only; every approval is voided (T08/A22). */
  async regenerateScene(actor: Actor, projectId: string, sceneId: string): Promise<void> {
    await this.work({ workspaceId: actor.workspaceId, projectId }, (c) => this.doRegenerate(c, actor, projectId, sceneId));
    await this.relayOutbox();
  }
  private doRegenerate(c: Ctx, actor: Actor, projectId: string, sceneId: string): void {
    this.requireRole(c, actor, OPERATORS);
    const p = this.project(c, actor, projectId);
    if (p.state !== 'REVIEW_REQUIRED' && p.state !== 'APPROVED') throw new DomainError('CONFLICT', `Cannot regenerate in state ${p.state}`);
    if (p.scenes[sceneId]?.composite) throw new DomainError('CONFLICT', 'Locked-composite scenes are deterministic and cannot be regenerated');
    c.engine.resetScene(p, sceneId);
    this.revokeApprovals(c, p, 'SCENE_REGENERATED');
    c.engine.setState(p, 'GENERATING', [`REGENERATE:${sceneId}`]);
    c.engine.reopen(p, ['generate', 'motion', 'scene_qa', 'render', 'final_qa', 'ad_qa', 'approval']);
    this.audit(c, actor, 'scene.regenerate', p.id, { sceneId });
    this.emitAdvance(c, p);
  }

  /** Operator resolution of SUBMIT_UNKNOWN after checking the provider console (architecture §7.1). */
  async reconcileSubmit(actor: Actor, projectId: string, input: { attemptId: string; outcome: 'NOT_ACCEPTED' }): Promise<void> {
    await this.work({ workspaceId: actor.workspaceId, projectId }, (c) => this.doReconcile(c, actor, projectId, input));
    await this.relayOutbox();
  }
  private async doReconcile(c: Ctx, actor: Actor, projectId: string, input: { attemptId: string; outcome: 'NOT_ACCEPTED' }): Promise<void> {
    this.requireRole(c, actor, OPERATORS);
    const p = this.project(c, actor, projectId);
    if (p.state !== 'SUBMIT_UNKNOWN') throw new DomainError('CONFLICT', 'Project is not in SUBMIT_UNKNOWN');
    const jobIds = new Set([...c.store.jobs.values()].filter((j) => j.projectId === p.id).map((j) => j.id));
    const attempt = c.store.attempts.find((a) => a.id === input.attemptId && a.state === 'SUBMIT_UNKNOWN' && jobIds.has(a.jobId));
    if (!attempt) throw new DomainError('NOT_FOUND', 'Attempt not found');
    c.engine.setState(p, 'RECONCILING');
    attempt.state = 'NOT_ACCEPTED';
    await c.engine.budget.release({ workspaceId: p.workspaceId, projectId: p.id, attemptId: attempt.id, amountKrw: attempt.reservedKrw });
    c.engine.setState(p, 'GENERATING', ['RECONCILED_NOT_ACCEPTED']);
    for (const n of p.plan!.nodes) if (n.status === 'FAILED') n.status = 'PENDING';
    this.audit(c, actor, 'attempt.reconcile', p.id, input);
    this.emitAdvance(c, p);
  }

  costs(actor: Actor, projectId: string): Promise<{ maxCostKrw: number; committedKrw: number; settledKrw: number; entries: number }> {
    return this.work({ workspaceId: actor.workspaceId, projectId }, (c) => {
      const p = this.project(c, actor, projectId);
      return { maxCostKrw: p.request.maxCostKrw, committedKrw: c.engine.budget.committedKrw(p.id), settledKrw: c.engine.budget.settledKrw(p.id), entries: c.store.ledger.filter((e) => e.projectId === p.id).length };
    });
  }

  // ---------------------------------------------------------------- publish (separate, explicitly approved request)
  /**
   * POST /v1/publish-jobs. Requires: APPROVED state, an unrevoked approval whose binding still matches live data,
   * an OWNER PUBLIC_PUBLISH authorization for that binding, and a clean preflight. Never triggered by a generation run.
   */
  requestPublish(actor: Actor, projectId: string): Promise<{ state: string; jobs: PublishJob[] }> {
    return this.work({ workspaceId: actor.workspaceId, projectId, exclusive: true }, (c) => this.doPublish(c, actor, projectId));
  }
  private async doPublish(c: Ctx, actor: Actor, projectId: string): Promise<{ state: string; jobs: PublishJob[] }> {
    this.requireRole(c, actor, OPERATORS);
    const p = this.project(c, actor, projectId);
    if (!this.publisher) throw new DomainError('EXTERNAL_CALL_BLOCKED', 'Publishing is disabled: no publisher is configured in this phase', [], 'PUBLISH_DISABLED');
    const retry = p.state === 'PARTIALLY_PUBLISHED';
    if (p.state !== 'APPROVED' && !retry) throw new DomainError('CONFLICT', `Project in state ${p.state} cannot be published`);
    const approval = this.liveApproval(c, p);
    if (!approval) throw new DomainError('APPROVAL_REQUIRED', 'No valid approval for the current render', [], 'RENDER_APPROVAL');
    if (!retry && this.binding(c, p, approval.channelIds) !== approval.bindingHash) {
      this.revokeApprovals(c, p, 'BOUND_DATA_CHANGED');
      c.engine.setState(p, 'REVIEW_REQUIRED', ['BOUND_DATA_CHANGED']);
      this.audit(c, actor, 'publish.refused.binding', p.id);
      throw new DomainError('CONFLICT', 'Approved content or its bound data changed; a new approval is required', [], 'BOUND_DATA_CHANGED');
    }
    const auth = activeAuthorization(c.store.authorizations.filter((a) => a.workspaceId === p.workspaceId), 'PUBLIC_PUBLISH', p.id, this.now());
    if (!auth || auth.bindingHash !== approval.bindingHash) throw new DomainError('APPROVAL_REQUIRED', 'Public publishing requires an admin PUBLIC_PUBLISH authorization for this approval', [], 'PUBLIC_PUBLISH');
    if (!retry) {
      const pre = c.engine.preflight(p);
      if (pre) { this.revokeApprovals(c, p, 'PREFLIGHT_FAILED'); c.engine.setState(p, pre[0], pre[1]); throw new DomainError('CONFLICT', `Preflight failed: ${pre[1].join(', ')}`, [], pre[0]); }
      c.engine.setState(p, 'SCHEDULED');
    }
    c.engine.setState(p, 'PUBLISHING');
    const render = c.store.renders.get(approval.renderId)!;
    for (const channelId of approval.channelIds) {
      const idempotencyKey = hashJson({ render: render.output.sha256, channelId });
      let job = c.store.publishJobs.find((j) => j.idempotencyKey === idempotencyKey);
      if (!job) {
        const created: PublishJob = { id: randomUUID(), projectId: p.id, renderId: render.id, channelId, approvalId: approval.id, authorizationId: auth.id, bindingHash: approval.bindingHash, idempotencyKey, state: 'PENDING' };
        c.store.publishJobs.push(created);
        job = created;
      }
      if (job.state === 'PUBLISHED') continue; // A27: never re-post to a platform that already succeeded
      try {
        const ch = c.store.channels.get(channelId)!;
        const r = await this.publisher.publish({ channelId, platform: ch.platform, renderUri: render.output.uri, renderSha256: render.output.sha256, caption: p.caption, idempotencyKey });
        job.state = 'PUBLISHED'; job.externalPostId = r.externalPostId; job.publishedAt = this.now().toISOString(); job.error = undefined;
      } catch (e) { job.state = 'FAILED'; job.error = e instanceof Error ? e.message : String(e); }
    }
    const jobs = c.store.publishJobs.filter((j) => j.projectId === p.id && j.renderId === render.id);
    const ok = jobs.filter((j) => j.state === 'PUBLISHED').length;
    c.engine.setState(p, ok === jobs.length ? 'PUBLISHED' : ok > 0 ? 'PARTIALLY_PUBLISHED' : 'FAILED', jobs.filter((j) => j.error).map((j) => `${j.channelId}:${j.error}`));
    this.audit(c, actor, 'publish.result', p.id, { state: p.state, authorizationId: auth.id });
    return { state: p.state, jobs };
  }
}
