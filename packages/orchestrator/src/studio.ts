import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  type AdminAuthorization, type AuthorizationKind, type Capability, DomainError, type GenerationProvider, PLATFORMS, type Platform, type ProjectRequest,
  activeAuthorization, canTransition, hashJson, isBlocked, parseProjectRequest,
} from '@acs/contracts';
import { POLICY_VERSION, approvalBindingHash, platformIssues, rightsIssues } from '@acs/compliance';
import { type FxSnapshot, type ModelRegistry, localArtifactPath, route, usdMicrosToKrw } from '@acs/providers';
import { MockRenderer, type Renderer } from '@acs/render';
import { type WorkflowTemplate, compilePlan } from '@acs/workflows';
import { Semaphore } from './budget';
import { type Actor, type Approval, type ClientReviewDecision, type ClientReviewLink, type CompletedReview, type FlowKeyframe, InMemoryStore, type MediaRef, type ProjectRecord, type PublishJob, type RenderCause, type RenderRecord } from './domain';
import { Engine } from './engine';
import { EXPLAINER, factCheckRequired, flowKeyframeProgress, flowKeyframeScenes } from './explainer';
import { type ExtraWrite, InMemoryPersistence, type Persistence, type UnitOfWork, type UnitScope } from './persistence';
import { type PollPolicyResolver, abandonsUnit } from './polling';
import { reviewHardFails } from './review';
import { InMemoryQueue, type JobQueue, type QueueJob } from './queue';

/** SNS publishing port. Phase 1 ships no real implementation; without one, publish requests are refused. */
export interface Publisher {
  publish(input: { channelId: string; platform: Platform; renderUri: string; renderSha256: string; caption: string; idempotencyKey: string }): Promise<{ externalPostId: string }>;
}

interface PublishOptions {
  publisher?: Publisher;
  approvalId?: string;
  channelId?: string;
  /** Recheck platform rows after acquiring the project lease, before the publisher is called. */
  checkPost?: () => Promise<string[]>;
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
  /** LOCKED_COMPOSITE scenes without a registered background: GENERATED = product-free backdrop from IMAGE_GENERATE. Default NONE. */
  compositeBackgrounds?: 'GENERATED' | 'NONE';
}

/** Working context of one operation. */
interface Ctx { store: InMemoryStore; engine: Engine }

const OPERATORS = ['OWNER', 'OPERATOR'] as const;

export class Studio {
  readonly queue: JobQueue;
  /** Process-wide: local GPU work is serialized no matter which unit of work asks for it. */
  readonly localGpu = new Semaphore(1);
  private readonly persistence: Persistence;
  /** The in-memory store has no database lease to serialize upload and completion. */
  private readonly flowWrites = new Semaphore(1);
  private readonly memory?: { store: InMemoryStore; engine: Engine };
  private readonly now: () => Date;
  private publisher?: Publisher;
  private readonly fx: FxSnapshot;
  private readonly stopping = new AbortController();
  /** The unit of the surrounding transaction(), if any (per async context). */
  private readonly ambient = new AsyncLocalStorage<{ scope: UnitScope; c: Ctx }>();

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
      pollPolicy: this.o.pollPolicy, sleep: this.o.sleep, random: this.o.random, compositeBackgrounds: this.o.compositeBackgrounds,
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
    const amb = this.ambient.getStore();
    if (amb) {
      // Inside transaction(): reuse its unit; the outer call commits once (with the staged platform writes).
      const same = amb.scope.workspaceId === scope.workspaceId && (!scope.projectId || scope.projectId === amb.scope.projectId) && (!scope.exclusive || amb.scope.exclusive);
      if (!same) throw new Error(`Studio.transaction(${amb.scope.workspaceId}/${amb.scope.projectId ?? '-'}) cannot include an operation on ${scope.workspaceId}/${scope.projectId ?? '-'}`);
      return fn(amb.c);
    }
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

  /**
   * Several Studio operations on ONE project plus caller writes (platform rows: posts, notifications, feedback…) as one
   * unit of work. Studio calls made inside `fn` share the unit; `stage(write)` queues writes that run inside the commit
   * transaction after the Studio rows (PostgreSQL: `tx` is the Prisma transaction client; in memory: undefined), so a
   * failure anywhere commits nothing. On a refusal (DomainError) the refusal's audit rows are still recorded, in a
   * separate small unit, like a plain operation would. In-memory mode applies changes as they happen (no rollback).
   */
  async transaction<T>(scope: UnitScope, fn: (stage: (write: ExtraWrite) => void) => Promise<T>): Promise<T> {
    if (this.ambient.getStore()) throw new Error('Studio.transaction cannot be nested');
    const u = await this.persistence.open(scope);
    const c: Ctx = this.memory && u.store === this.memory.store ? this.memory : { store: u.store, engine: this.newEngine(u) };
    const writes: ExtraWrite[] = [];
    const auditFrom = c.store.audit.length;
    let out: T;
    try {
      out = await this.ambient.run({ scope, c }, () => fn((w) => { writes.push(w); }));
      await u.commit(async (tx) => { for (const w of writes) await w(tx); });
    } catch (e) {
      if (e instanceof DomainError && !abandonsUnit(e) && !this.memory) {
        const audit = c.store.audit.slice(auditFrom);
        if (audit.length) await this.work({ workspaceId: scope.workspaceId }, (x) => { x.store.audit.push(...audit); }).catch(() => undefined);
      }
      throw e;
    } finally {
      await u.release();
    }
    await this.relayOutbox();
    return out;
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
    const member = c.store.member(actor);
    // A CLIENT_REVIEWER sees only its own client's projects; anything else looks missing (A29).
    const outOfScope = !!p && member?.role === 'CLIENT_REVIEWER' && (!member.clientId || projectClientId(c.store, p) !== member.clientId);
    if (!p || !member || outOfScope) {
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
  createProject(actor: Actor, raw: unknown, projectId?: string): Promise<ProjectRecord> {
    return this.work({ workspaceId: actor.workspaceId, projectId }, (c) => this.doCreate(c, actor, raw, projectId ?? randomUUID()));
  }
  private doCreate(c: Ctx, actor: Actor, raw: unknown, id: string): ProjectRecord {
    this.requireRole(c, actor, OPERATORS);
    if (c.store.projects.has(id)) throw new DomainError('CONFLICT', 'Project already exists');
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
      id, workspaceId: w, createdBy: actor.userId, request, state: 'DRAFT', stateReasons: [], version: 1, scenes: {},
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
    if (!this.ambient.getStore()) await this.relayOutbox();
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
      const failed = p.plan!.nodes.find((node) => node.status === 'FAILED');
      if (p.request.input.topicBrief && failed) p.explainer = { ...p.explainer, resumeNode: failed.key };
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

  /** The caller persists the asset row inside the same transaction as this scene binding. */
  async registerFlowKeyframe(actor: Actor, projectId: string, sceneId: string,
    keyframe: FlowKeyframe, previousAssetId: string | null, persist: ExtraWrite): Promise<FlowKeyframe> {
    const register = () => this.transaction({ workspaceId: actor.workspaceId, projectId, exclusive: true }, (stage) => {
      return this.work({ workspaceId: actor.workspaceId, projectId, exclusive: true }, async (c) => {
        this.requireRole(c, actor, OPERATORS);
        const p = this.project(c, actor, projectId);
        if (!flowKeyframeScenes(p).some((s) => s.sceneId === sceneId)) throw new DomainError('NOT_FOUND', 'Flow 장면을 찾을 수 없습니다.');
        const st = p.scenes[sceneId]!;
        const old = st.flowKeyframe;
        if (old?.sha256 === keyframe.sha256 && old.rightsId === keyframe.rightsId && old.sourceRef === keyframe.sourceRef) return old;
        if (!flowKeyframeProgress(p)?.waiting || (old?.assetId ?? null) !== previousAssetId) {
          throw new DomainError('CONFLICT', '장면이 변경되었습니다. 새로 고친 뒤 다시 등록하세요.');
        }
        const rights = c.store.scoped(c.store.rights, p.workspaceId, keyframe.rightsId);
        if (!rights) throw new DomainError('NOT_FOUND', '권리 기록을 찾을 수 없습니다.');
        const codes = rightsIssues(rights, { commercial: false, externalTransfer: false, now: this.now() });
        if (codes.length) throw new DomainError('CONFLICT', '생성 처리가 허용된 승인 권리가 필요합니다.', codes.map((message) => ({ path: 'rightsId', message })));
        // In memory there is no rollback; register before applying the new binding.
        if (this.memory) {
          await persist(undefined);
          if (!flowKeyframeProgress(p)?.waiting || (st.flowKeyframe?.assetId ?? null) !== previousAssetId) {
            throw new DomainError('CONFLICT', '장면이 변경되었습니다. 새로 고친 뒤 다시 등록하세요.');
          }
        } else stage(persist);
        if (old) c.engine.resetScene(p, sceneId);
        st.flowKeyframe = keyframe;
        p.version += 1;
        p.updatedAt = this.now().toISOString();
        this.audit(c, actor, 'scene.flow_keyframe.registered', p.id, { sceneId, ...keyframe, previousAssetId });
        const progress = flowKeyframeProgress(p);
        if (p.request.input.topicBrief?.inboxBriefId && progress?.waiting && progress.registered === progress.total) {
          this.advanceFlowKeyframes(c, actor, p, p.version);
        }
        return keyframe;
      });
    });
    return this.memory ? this.flowWrites.run(register) : register();
  }

  async completeFlowKeyframes(actor: Actor, projectId: string, version: number): Promise<{ duplicate: boolean }> {
    const complete = () => this.work({ workspaceId: actor.workspaceId, projectId, exclusive: true }, (c) => {
      this.requireRole(c, actor, OPERATORS);
      const p = this.project(c, actor, projectId);
      const progress = flowKeyframeProgress(p);
      if (p.explainer?.flowCompletedVersions?.includes(version)) return { duplicate: true };
      if (!progress?.waiting || progress.registered !== progress.total || p.version !== version) {
        throw new DomainError('CONFLICT', '현재 장면 목록을 확인하고 누락되거나 반려된 이미지를 다시 등록하세요.');
      }
      this.advanceFlowKeyframes(c, actor, p, version);
      return { duplicate: false };
    });
    const out = await (this.memory ? this.flowWrites.run(complete) : complete());
    await this.relayOutbox();
    return out;
  }

  private advanceFlowKeyframes(c: Ctx, actor: Actor, p: ProjectRecord, version: number): void {
    const node = p.plan!.nodes.find((n) => n.key === 'generate')!;
    p.explainer = { ...p.explainer, flowCompletedVersions: [...(p.explainer?.flowCompletedVersions ?? []), version] };
    node.status = 'PENDING';
    node.detail = undefined;
    p.version += 1;
    p.updatedAt = this.now().toISOString();
    this.audit(c, actor, 'project.flow_keyframes.completed', p.id, { version });
    this.emitAdvance(c, p);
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
  grantAuthorization(actor: Actor, input: { projectId: string; kind: AuthorizationKind; maxAmountKrw?: number; expiresAt?: string; channelIds?: string[]; approvalId?: string }): Promise<AdminAuthorization> {
    return this.work({ workspaceId: actor.workspaceId, projectId: input.projectId }, (c) => this.doGrant(c, actor, input));
  }
  private doGrant(c: Ctx, actor: Actor, input: { projectId: string; kind: AuthorizationKind; maxAmountKrw?: number; expiresAt?: string; approvalId?: string }): AdminAuthorization {
    this.requireRole(c, actor, ['OWNER']);
    const p = this.project(c, actor, input.projectId);
    if (input.kind === 'PAID_API_CALL' && !(input.maxAmountKrw && input.maxAmountKrw > 0)) throw new DomainError('VALIDATION', 'PAID_API_CALL authorization needs maxAmountKrw > 0');
    let approval: Approval | undefined;
    if (input.kind === 'PUBLIC_PUBLISH') {
      approval = this.liveApproval(c, p);
      if (!approval || p.archivedAt || !['APPROVED', 'SCHEDULED', 'PARTIALLY_PUBLISHED'].includes(p.state)) {
        throw new DomainError('CONFLICT', 'PUBLIC_PUBLISH can only be authorized for an approved render');
      }
      if ((input.approvalId !== undefined && approval.id !== input.approvalId) || this.binding(c, p, approval.channelIds) !== approval.bindingHash ||
          (p.completedReview && !this.currentReview(p, this.reviewBinding(c, p)))) {
        throw new DomainError('CONFLICT', '게시 승인 버전이 변경되었습니다.', [], 'BOUND_DATA_CHANGED');
      }
      const existing = this.publishAuthorization(c, p, approval);
      if (existing && !input.expiresAt) return existing;
      // This write races with caption changes and new approvals through the same project version.
      p.version += 1;
      p.updatedAt = this.now().toISOString();
    }
    const a: AdminAuthorization = { id: randomUUID(), workspaceId: p.workspaceId, projectId: p.id, kind: input.kind,
      maxAmountKrw: input.maxAmountKrw, bindingHash: approval?.bindingHash, approvalId: approval?.id,
      approvedBy: actor.userId, approvedAt: this.now().toISOString(), expiresAt: input.expiresAt };
    c.store.authorizations.push(a);
    this.audit(c, actor, `authorization.grant.${input.kind}`, p.id, { authorizationId: a.id, approvalId: a.approvalId, maxAmountKrw: a.maxAmountKrw });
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
    return c.store.approvals.find((a) => a.projectId === p.id && a.renderId === p.renderId && a.renderId === p.approvedRenderId && a.kind === 'ADMIN' && !a.revokedAt);
  }
  private publishAuthorization(c: Ctx, p: ProjectRecord, approval: Approval): AdminAuthorization | undefined {
    const matches = c.store.authorizations.filter((a) => a.workspaceId === p.workspaceId && a.bindingHash === approval.bindingHash &&
      (a.approvalId === approval.id || (!a.approvalId && !p.completedReview)));
    return activeAuthorization(matches, 'PUBLIC_PUBLISH', p.id, this.now());
  }

  private revokeApprovals(c: Ctx, p: ProjectRecord, reason: string): void {
    const at = this.now().toISOString();
    for (const a of c.store.approvals) if (a.projectId === p.id && !a.revokedAt) { a.revokedAt = at; a.revokeReason = reason; }
    for (const a of c.store.authorizations) if (a.projectId === p.id && a.kind === 'PUBLIC_PUBLISH' && !a.revokedAt) a.revokedAt = at;
    p.approvedRenderId = undefined;
    p.completedReview = undefined;
  }

  /** Review covers the exact content and rights. Channel selection only affects the subsequent publish binding. */
  private reviewBinding(c: Ctx, p: ProjectRecord): string {
    const rights = c.engine.rightsRecordsOf(p).sort((a, b) => a.id.localeCompare(b.id));
    return hashJson({
      content: this.binding(c, p, []),
      rights: rights.map((record) => ({ ...record, expired: !!record.expiresAt && new Date(record.expiresAt) <= this.now() })),
    });
  }

  private reviewVersion(p: ProjectRecord, bindingHash: string): string {
    return hashJson({ projectId: p.id, version: p.version, renderId: p.renderId, bindingHash });
  }

  private currentReview(p: ProjectRecord, bindingHash: string): CompletedReview | undefined {
    const review = p.completedReview;
    return review?.renderId === p.renderId && review?.bindingHash === bindingHash ? review : undefined;
  }

  private assertReviewable(c: Ctx, p: ProjectRecord, renderId: string): void {
    if (p.state !== 'REVIEW_REQUIRED' || p.archivedAt || p.origin === 'EXTERNAL') {
      throw new DomainError('CONFLICT', `Project in state ${p.state} is not awaiting review`, [], 'NOT_IN_REVIEW');
    }
    if (!renderId || renderId !== p.renderId || !c.store.renders.has(renderId)) {
      throw new DomainError('CONFLICT', 'Only the current render can be reviewed', [], 'STALE_RENDER');
    }
    const fails = reviewHardFails(p);
    if (fails.length) throw new DomainError('CONFLICT', `하드 실패가 있어 검수를 완료할 수 없습니다: ${fails.map((f) => f.code).join(', ')}`, [], 'HARD_FAIL');
  }

  completeReview(actor: Actor, projectId: string, input: { renderId: string; reviewVersion: string; watchedToEnd: boolean; factChecked?: boolean }): Promise<CompletedReview> {
    return this.work({ workspaceId: actor.workspaceId, projectId }, (c) => {
      this.requireRole(c, actor, OPERATORS);
      const p = this.project(c, actor, projectId);
      this.assertReviewable(c, p, input.renderId);
      if (input.watchedToEnd !== true) {
        throw new DomainError('VALIDATION', '영상을 끝까지 재생한 뒤 검수를 완료하세요', [{ path: 'checklist.watchedToEnd', message: 'required' }]);
      }
      if (p.request.input.topicBrief && factCheckRequired(p.request.input.topicBrief) && input.factChecked !== true) {
        throw new DomainError('CONFLICT', '이 주제는 출처와 대사를 대조한 뒤 사실 확인을 체크해야 합니다', [{ path: 'checklist.factChecked', message: 'required' }], 'FACT_CHECK_REQUIRED');
      }
      const bindingHash = this.reviewBinding(c, p);
      const current = this.currentReview(p, bindingHash);
      const version = this.reviewVersion(p, bindingHash);
      if (input.reviewVersion !== version && input.reviewVersion !== current?.reviewVersion) {
        throw new DomainError('CONFLICT', '검수 내용이 변경되었습니다. 새로고침 후 다시 검수하세요.', [], 'STALE_REVIEW');
      }
      if (current) return current;
      const pre = c.engine.preflight(p);
      if (pre) throw new DomainError('CONFLICT', `검수 요건을 확인하세요: ${pre[1].join(', ')}`, [], pre[0]);
      const review: CompletedReview = { id: randomUUID(), renderId: input.renderId, reviewVersion: version, bindingHash, reviewerId: actor.userId, completedAt: this.now().toISOString() };
      p.completedReview = review;
      p.version += 1;
      p.updatedAt = review.completedAt;
      this.audit(c, actor, 'render.review.complete', p.id, { ...review, watchedToEnd: true, factChecked: input.factChecked === true });
      return review;
    });
  }

  /** A separate human decision binds the reviewed render to explicitly selected publishing channels. */
  approveRender(actor: Actor, projectId: string, input: { renderId: string; reviewId: string; channelIds: string[] }): Promise<Approval> {
    return this.work({ workspaceId: actor.workspaceId, projectId }, (c) => this.doApprove(c, actor, projectId, input));
  }
  private doApprove(c: Ctx, actor: Actor, projectId: string, input: { renderId: string; reviewId: string; channelIds: string[] }): Approval {
    this.requireRole(c, actor, OPERATORS);
    const p = this.project(c, actor, projectId);
    this.assertReviewable(c, p, input.renderId);
    const review = this.currentReview(p, this.reviewBinding(c, p));
    if (!review || review.id !== input.reviewId) throw new DomainError('APPROVAL_REQUIRED', '이 버전의 검수를 먼저 완료하세요.', [], 'REVIEW_COMPLETION_REQUIRED');
    if (!input.channelIds.length) throw new DomainError('VALIDATION', '게시 채널을 하나 이상 선택하세요', [{ path: 'channelIds', message: 'required' }]);
    for (const ch of input.channelIds) if (!c.store.scoped(c.store.channels, p.workspaceId, ch)?.enabled) throw new DomainError('NOT_FOUND', 'Channel not found');
    // Hard block (user decision 2026-12-13): every rights record the project relies on must allow every chosen platform.
    const notAllowed = c.engine.platformGate(p, input.channelIds);
    if (notAllowed.length) {
      this.audit(c, actor, 'render.approve.refused.platform', p.id, { renderId: input.renderId, issues: notAllowed });
      throw platformRefusal(notAllowed);
    }
    const pre = c.engine.preflight(p);
    if (pre) throw new DomainError('CONFLICT', `게시 요건을 확인하세요: ${pre[1].join(', ')}`, [], pre[0]);
    const a: Approval = { id: randomUUID(), projectId: p.id, renderId: input.renderId, kind: 'ADMIN', reviewerId: actor.userId, bindingHash: this.binding(c, p, input.channelIds), channelIds: [...input.channelIds], approvedAt: this.now().toISOString() };
    c.store.approvals.push(a);
    p.approvedRenderId = input.renderId;
    c.engine.setState(p, 'APPROVED');
    p.plan!.nodes.find((n) => n.key === 'approval')!.status = 'DONE';
    this.audit(c, actor, 'render.approve', p.id, { renderId: input.renderId, bindingHash: a.bindingHash, reviewId: review.id, channelIds: a.channelIds });
    return a;
  }

  /**
   * W08 반려 (§5.8-5): a person watched the current render and refuses it. The reason is recorded (audit + state reason)
   * and the project goes to the board's blocked lane as FAILED/REVIEW_REJECTED. Re-running it (POST /run) re-validates
   * and returns it to review; scene feedback is the way to change it.
   */
  rejectRender(actor: Actor, projectId: string, input: { renderId: string; reason: string }): Promise<ProjectRecord> {
    return this.work({ workspaceId: actor.workspaceId, projectId }, (c) => {
      this.requireRole(c, actor, OPERATORS);
      const p = this.project(c, actor, projectId);
      if (p.state !== 'REVIEW_REQUIRED') throw new DomainError('CONFLICT', `Project in state ${p.state} is not awaiting review`, [], 'NOT_IN_REVIEW');
      if (input.renderId !== p.renderId) throw new DomainError('CONFLICT', 'Only the current render can be rejected', [], 'STALE_RENDER');
      const reason = String(input.reason ?? '').trim();
      if (!reason) throw new DomainError('VALIDATION', 'reason is required', [{ path: 'reason', message: 'required' }]);
      if (reason.length > 500) throw new DomainError('VALIDATION', 'reason is at most 500 characters', [{ path: 'reason', message: 'at most 500 characters' }]);
      this.revokeApprovals(c, p, 'REVIEW_REJECTED');
      c.engine.setState(p, 'FAILED', ['REVIEW_REJECTED', reason]);
      this.audit(c, actor, 'render.reject', p.id, { renderId: input.renderId, reason });
      return p;
    });
  }

  /** Any edit to a bound field voids the approval (A09/T10). */
  updateCaption(actor: Actor, projectId: string, caption: string): Promise<void> {
    return this.work({ workspaceId: actor.workspaceId, projectId, exclusive: true }, (c) => this.doCaption(c, actor, projectId, caption));
  }
  private doCaption(c: Ctx, actor: Actor, projectId: string, caption: string): void {
    this.requireRole(c, actor, OPERATORS);
    const p = this.project(c, actor, projectId);
    if (p.state === 'PUBLISHING') throw new DomainError('CONFLICT', '게시 실행 중에는 캡션을 수정할 수 없습니다.', [], 'PROJECT_BUSY');
    if (p.caption === caption) return;
    p.caption = caption;
    if (p.state === 'REVIEW_REQUIRED') p.completedReview = undefined;
    p.version += 1;
    p.updatedAt = this.now().toISOString();
    if (p.state === 'APPROVED' || p.state === 'SCHEDULED') { this.revokeApprovals(c, p, 'CAPTION_CHANGED'); c.engine.setState(p, 'REVIEW_REQUIRED', ['CAPTION_CHANGED']); }
    this.audit(c, actor, 'project.caption.update', p.id);
  }

  /**
   * POST /v1/scenes/:id/regenerate — new attempt for that scene only; every approval is voided (T08/A22).
   * Platform web scene feedback (docs/HUMAN_SCENE_FEEDBACK.md) passes `opts`: the reviewer's direction for those scenes
   * (HF-03 slot), adjacent scenes (HF-02), the render cause, and the project version/render the preview was made for
   * (HF-06: a stale preview is refused with 409 STALE_PREVIEW, nothing changes).
   */
  async regenerateScene(actor: Actor, projectId: string, sceneId: string, opts: RegenerateOptions = {}): Promise<RegenerateResult> {
    const out = await this.work({ workspaceId: actor.workspaceId, projectId, exclusive: true }, (c) => this.doRegenerate(c, actor, projectId, sceneId, opts));
    await this.relayOutbox();
    return out;
  }
  private doRegenerate(c: Ctx, actor: Actor, projectId: string, sceneId: string, opts: RegenerateOptions): RegenerateResult {
    this.requireRole(c, actor, OPERATORS);
    const p = this.project(c, actor, projectId);
    if (opts.expect && (p.version !== opts.expect.version || (p.renderId ?? null) !== opts.expect.renderId)) {
      throw new DomainError('CONFLICT', 'The project changed since the preview; preview again', [], 'STALE_PREVIEW');
    }
    if (p.state !== 'REVIEW_REQUIRED' && p.state !== 'APPROVED' && p.state !== 'SCHEDULED') throw new DomainError('CONFLICT', `Cannot regenerate in state ${p.state}`);
    const sceneIds = [sceneId, ...(opts.alsoSceneIds ?? []).filter((x) => x !== sceneId)];
    for (const id of sceneIds) {
      if (!p.scenes[id]) throw new DomainError('NOT_FOUND', 'Scene not found');
      if (p.scenes[id]!.composite) throw new DomainError('CONFLICT', 'Locked-composite scenes are deterministic and cannot be regenerated');
    }
    const revokedApprovalIds = c.store.approvals.filter((a) => a.projectId === p.id && !a.revokedAt).map((a) => a.id);
    for (const id of sceneIds) {
      c.engine.resetScene(p, id);
      p.scenes[id]!.humanDirection = opts.humanDirection || undefined;
    }
    const feedback = opts.cause === 'HUMAN_FEEDBACK';
    this.revokeApprovals(c, p, feedback ? 'SCENE_FEEDBACK' : 'SCENE_REGENERATED');
    if (opts.cause) p.nextRenderCause = opts.cause;
    if (p.state === 'SCHEDULED') c.engine.setState(p, 'REVIEW_REQUIRED', [feedback ? 'SCENE_FEEDBACK' : 'SCENE_REGENERATED']);
    c.engine.setState(p, 'GENERATING', sceneIds.map((id) => `${feedback ? 'FEEDBACK' : 'REGENERATE'}:${id}`));
    c.engine.reopen(p, ['generate', 'motion', 'scene_qa', 'render', 'final_qa', 'ad_qa', 'approval']);
    this.audit(c, actor, feedback ? 'scene.feedback.regenerate' : 'scene.regenerate', p.id, { sceneIds, cause: opts.cause ?? null, revokedApprovalIds });
    this.emitAdvance(c, p);
    return { sceneIds, revokedApprovalIds, version: p.version };
  }

  /** Trusted local maintenance entry point for a verified replacement clip and narration set. */
  async reviseLocalExplainer(actor: Actor, projectId: string, input: {
    expect: { version: number; renderId: string };
    clip: { sceneId: string; media: MediaRef; flowSha256: string; check: string };
    takes: Record<string, { media: MediaRef; durationMs: number; lineCheck: NonNullable<ProjectRecord['scenes'][string]['lineCheck']> }>;
  }): Promise<RenderRecord> {
    if (!this.durable) throw new Error('Local explainer revisions require transactional persistence');
    const scope = { workspaceId: actor.workspaceId, projectId, exclusive: true };
    return this.transaction(scope, () => this.work(scope, async (c) => {
      this.requireRole(c, actor, OPERATORS);
      const p = this.project(c, actor, projectId);
      if (p.version !== input.expect.version || p.renderId !== input.expect.renderId) {
        throw new DomainError('CONFLICT', 'The project changed since the previous render was inspected', [], 'STALE_PREVIEW');
      }
      const previous = c.store.renders.get(input.expect.renderId);
      if (p.request.executionMode !== 'LOCAL_ONLY' || p.request.input.keyframeSource !== 'MANUAL_UPLOAD'
        || p.request.format !== 'WHAT_IF' || !p.request.input.topicBrief || !p.plan || !p.storyboard
        || !previous?.editSpec.beat || previous.output.mock
        || !['REVIEW_REQUIRED', 'APPROVED', 'SCHEDULED'].includes(p.state)) {
        throw new DomainError('CONFLICT', 'Expected a completed local Flow explainer');
      }
      const preflight = c.engine.preflight(p);
      if (preflight) throw new DomainError('CONFLICT', preflight[1].join(', '), [], preflight[0]);
      const clip = p.scenes[input.clip.sceneId];
      const shot = previous.editSpec.beat.shots.find((s) => s.sceneId === input.clip.sceneId);
      if (!clip || clip.composite || shot?.kind !== 'clip' || clip.flowKeyframe?.sha256 !== input.clip.flowSha256 || !input.clip.check.trim()
        || !Object.values(p.scenes).every((scene) => scene.qa?.passed)) {
        throw new DomainError('CONFLICT', 'Expected checked scenes and the matching original Flow keyframe');
      }
      const verifyRef = (media: MediaRef, ext: 'mp4' | 'wav') => {
        localArtifactPath('.', media.uri);
        if (!media.uri.endsWith('.' + ext) || !/^[a-f0-9]{64}$/.test(media.sha256) || !media.modelKey) {
          throw new DomainError('VALIDATION', 'Expected a local artifact with a SHA-256 and provenance');
        }
      };
      verifyRef(input.clip.media, 'mp4');
      const lines = previous.editSpec.beat.lines;
      if (Object.keys(input.takes).length !== lines.length) throw new DomainError('VALIDATION', 'Expected one take per line');
      for (const [index, line] of lines.entries()) {
        const take = input.takes[line.sceneId];
        const endMs = lines[index + 1]?.atMs ?? p.storyboard.durationMs;
        if (!take?.lineCheck.passed || !(take.lineCheck.cer >= 0 && take.lineCheck.cer <= EXPLAINER.ttsMaxCer)
          || !Number.isSafeInteger(take.durationMs) || take.durationMs < 1 || line.atMs + take.durationMs > endMs) {
          throw new DomainError('VALIDATION', `Narration must pass transcription and fit its slot: ${line.sceneId}`);
        }
        verifyRef(take.media, 'wav');
      }

      const oldClipSha256 = clip.media?.sha256;
      clip.media = input.clip.media;
      clip.humanDirection = undefined;
      clip.qaRetryIssues = undefined;
      clip.qa = { passed: true, score: null, hardFails: [] };
      clip.checkModelKey = input.clip.check;
      clip.subjectModelKey = undefined;
      for (const line of lines) {
        const scene = p.scenes[line.sceneId]!;
        const take = input.takes[line.sceneId]!;
        scene.audio = take.media;
        scene.takeMs = take.durationMs;
        scene.lineCheck = take.lineCheck;
      }
      this.revokeApprovals(c, p, 'LOCAL_MEDIA_REVISED');
      if (p.state === 'SCHEDULED') c.engine.setState(p, 'REVIEW_REQUIRED', ['LOCAL_MEDIA_REVISED']);
      p.nextRenderCause = 'HUMAN_FEEDBACK';
      c.engine.setState(p, 'GENERATING', ['LOCAL_MEDIA_REVISED']);
      c.engine.reopen(p, ['render', 'final_qa', 'approval']);
      this.audit(c, actor, 'explainer.media.revised', p.id, {
        sceneId: clip.sceneId, oldClipSha256, clip: input.clip, takes: input.takes, parentRenderId: previous.id,
      });
      while (await c.engine.advance(p.id)) { /* Run only the reopened render and review nodes. */ }
      const revised = c.store.renders.get(p.renderId!);
      if (!revised || revised.output.mock || revised.parentRenderId !== previous.id || !p.finalQa?.passed || p.state !== 'REVIEW_REQUIRED') {
        throw new Error(`Explainer revision failed: ${p.stateReasons.join(', ')}`);
      }
      return revised;
    }));
  }

  /**
   * HF-06 preview: which models a regeneration of these scenes would use, where they run, and the upper-bound cost and
   * time — computed with the same router and provider estimates as a real run, changing nothing. Routing follows the
   * project's own execution mode and cloud consent (HF-11).
   */
  estimateSceneRegeneration(actor: Actor, projectId: string, sceneIds: string[]): Promise<SceneRegenerationEstimate> {
    return this.work({ workspaceId: actor.workspaceId, projectId }, async (c) => {
      this.requireRole(c, actor, OPERATORS);
      const p = this.project(c, actor, projectId);
      const sb = p.storyboard;
      if (!sb || !p.plan) throw new DomainError('CONFLICT', 'Project has no storyboard yet');
      const active = (key: string) => p.plan!.nodes.some((n) => n.key === key && n.status !== 'SKIPPED');
      const steps: SceneRegenerationEstimate['steps'] = [];
      let paidRequired = false;
      for (const id of sceneIds) {
        const s = sb.scenes.find((x) => x.sceneId === id);
        if (!s) throw new DomainError('NOT_FOUND', 'Scene not found');
        const caps: Capability[] = s.renderStrategy === 'GENERATIVE' && active('generate') ? ['IMAGE_GENERATE', 'IMAGE_TO_VIDEO']
          : active('motion') ? ['MOTION_TRANSFER'] : s.renderStrategy === 'GENERATIVE' ? ['IMAGE_GENERATE', 'IMAGE_TO_VIDEO'] : [];
        for (const capability of [...caps, 'QUALITY_CHECK' as Capability]) {
          const d = route(this.o.registry, { capability, executionMode: p.request.executionMode, allowCloudFallback: p.request.allowCloudFallback, now: this.now() });
          const model = d.selected, provider = model ? this.o.providers[model.provider] : undefined;
          if (!model || !provider) { steps.push({ sceneId: id, capability, modelKey: null, location: null, billing: null, estimateKrw: null, estimateSec: null }); continue; }
          const est = await provider.estimateCost({ jobId: 'estimate', attemptId: 'estimate', workspaceId: p.workspaceId, capability, modelKey: model.key, inputAssetIds: [], durationSec: s.durationMs / 1000, options: {} });
          const krw = est.currency === 'USD' ? usdMicrosToKrw(est.upperBoundMicros, this.fx) : Math.ceil(est.upperBoundMicros / 1_000_000);
          if (model.billing === 'PAID') paidRequired = true;
          steps.push({ sceneId: id, capability, modelKey: model.key, location: model.location, billing: model.billing, estimateKrw: krw, estimateSec: stepSeconds(capability, model.location, !!model.isMock) });
        }
      }
      const known = steps.every((x) => x.estimateKrw !== null);
      const committed = c.engine.budget.committedKrw(p.id);
      const paidAuth = activeAuthorization(c.store.authorizations.filter((a) => a.workspaceId === p.workspaceId), 'PAID_API_CALL', p.id, this.now());
      const busy = this.memory ? [...c.store.projects.values()].filter((x) => x.workspaceId === p.workspaceId && x.id !== p.id && ['GENERATING', 'QUALITY_CHECK', 'RENDERING'].includes(x.state)).length : null;
      return {
        projectId: p.id, version: p.version, renderId: p.renderId ?? null, state: p.state, executionMode: p.request.executionMode,
        steps, runnable: known,
        estimateKrw: known ? steps.reduce((a, x) => a + (x.estimateKrw ?? 0), 0) : null,
        estimateSec: known ? steps.reduce((a, x) => a + (x.estimateSec ?? 0), 0) + 20 : null,
        maxCostKrw: p.request.maxCostKrw, committedKrw: committed, remainingKrw: Math.max(0, p.request.maxCostKrw - committed),
        paidAuthorizationRequired: paidRequired, paidAuthorized: !paidRequired || !!paidAuth,
        liveApprovalIds: c.store.approvals.filter((a) => a.projectId === p.id && !a.revokedAt).map((a) => a.id),
        queueAhead: busy,
      };
    });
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

  // ---------------------------------------------------------------- listing / inspection (web UI)
  /** GET /v1/projects — newest first. In-memory mode reads the shared store; durable mode asks the persistence adapter. */
  async listProjects(actor: Actor): Promise<ProjectRecord[]> {
    return this.work({ workspaceId: actor.workspaceId }, async (c) => {
      const member = c.store.member(actor);
      if (!member) throw new DomainError('NOT_FOUND', 'Not found');
      const rows = this.memory ? [...c.store.projects.values()].filter((p) => p.workspaceId === actor.workspaceId)
        : await (this.persistence.listProjects?.(actor.workspaceId) ?? Promise.resolve([]));
      const visible = member.role === 'CLIENT_REVIEWER' ? rows.filter((p) => !!member.clientId && projectClientId(c.store, p) === member.clientId) : rows;
      return visible.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    });
  }

  /**
   * Everything about one project a reviewer may need, read in one unit of work (customer review link, later the review screens).
   * Returned objects are the working store's rows: callers must treat them as read-only and must not expose asset bytes.
   */
  inspect(actor: Actor, projectId: string): Promise<ProjectInspection> {
    return this.work({ workspaceId: actor.workspaceId, projectId }, (c) => {
      const p = this.project(c, actor, projectId);
      return this.inspection(c, p, c.store.role(actor)!);
    });
  }
  /** Bytes of a file the project's inspection lists (product originals, character, motion source). Members only (review screen). */
  projectAsset(actor: Actor, projectId: string, assetId: string): Promise<{ mime: string; bytes: Uint8Array; sha256: string }> {
    return this.work({ workspaceId: actor.workspaceId, projectId }, (c) => {
      const p = this.project(c, actor, projectId);
      if (!this.inspection(c, p, c.store.role(actor)!).assets.some((a) => a.id === assetId)) throw new DomainError('NOT_FOUND', 'Asset not found');
      const a = c.store.scoped(c.store.assets, p.workspaceId, assetId)!;
      return { mime: a.mime, bytes: a.bytes, sha256: a.sha256 };
    });
  }
  private inspection(c: Ctx, p: ProjectRecord, role: string): ProjectInspection {
    const s = c.store, w = p.workspaceId, i = p.request.input;
    const jobs = [...s.jobs.values()].filter((j) => j.projectId === p.id);
    const jobIds = new Set(jobs.map((j) => j.id));
    const pv = s.scoped(s.productVersions, w, i.productVersionId);
    const rightsRecords = c.engine.rightsRecordsOf(p);
    const assetIds = new Set<string>([
      ...(pv?.variants.find((v) => v.id === i.variantId)?.assetIds ?? []),
      ...Object.values(p.scenes).map((sc) => sc.composite?.productAssetId).filter((x): x is string => !!x),
      ...[i.characterAssetId, i.motionAssetId, i.audioAssetId, i.compositeBackgroundAssetId, i.compositeOcclusionAssetId].filter((x): x is string => !!x),
    ]);
    const bindingHash = p.renderId && s.renders.has(p.renderId) ? this.reviewBinding(c, p) : undefined;
    const approval = this.liveApproval(c, p);
    return {
      role, project: p,
      publishAuthorized: !!approval && !!this.publishAuthorization(c, p, approval),
      reviewVersion: bindingHash ? this.reviewVersion(p, bindingHash) : undefined,
      completedReview: bindingHash ? this.currentReview(p, bindingHash) : undefined,
      render: p.renderId ? s.renders.get(p.renderId) : undefined,
      approvals: s.approvals.filter((a) => a.projectId === p.id),
      clientReviews: s.clientReviews.filter((r) => r.projectId === p.id && r.workspaceId === w),
      clientReviewLinks: s.clientReviewLinks.filter((l) => l.projectId === p.id && l.workspaceId === w),
      ledger: s.ledger.filter((e) => e.projectId === p.id),
      jobs, attempts: s.attempts.filter((a) => jobIds.has(a.jobId)),
      productVersion: pv, brandVersion: s.scoped(s.brandVersions, w, i.brandVersionId),
      claims: s.claims.filter((x) => x.workspaceId === w && (i.claimIds ?? []).includes(x.claimId)),
      destination: s.scoped(s.destinations, w, i.destinationId), offer: s.scoped(s.offers, w, i.offerSnapshotId),
      rights: s.scoped(s.rights, w, i.rightsRecordId), campaign: s.scoped(s.campaigns, w, i.campaignId),
      assets: [...assetIds].map((id) => s.scoped(s.assets, w, id)).filter((a): a is NonNullable<typeof a> => !!a)
        .map(({ bytes, ...meta }) => ({ ...meta, size: bytes.length })),
      channels: [...s.channels.values()].filter((ch) => ch.workspaceId === w),
      platformRights: PLATFORMS.map((platform) => {
        const blockedBy = platformIssues(rightsRecords, [platform]).map((x) => x.split(':').at(-1)!);
        return { platform, allowed: blockedBy.length === 0, blockedBy };
      }),
    };
  }

  // ---------------------------------------------------------------- customer review link (A07, A22, A29)
  /** Owner/operator issues a link for the CURRENT render. The token is returned once; only its hash is kept (client_review_links). */
  createClientReviewLink(actor: Actor, projectId: string, input: { clientLabel?: string; expiresInHours?: number }): Promise<{ link: ClientReviewLink; token: string }> {
    return this.work({ workspaceId: actor.workspaceId, projectId }, (c) => {
      this.requireRole(c, actor, OPERATORS);
      const p = this.project(c, actor, projectId);
      if (!p.renderId || (p.state !== 'REVIEW_REQUIRED' && p.state !== 'APPROVED')) throw new DomainError('CONFLICT', `Project in state ${p.state} has no render to review`);
      const hours = Math.min(Math.max(Math.trunc(input.expiresInHours ?? 72), 1), 24 * 14);
      const token = randomBytes(32).toString('base64url');
      const now = this.now();
      const link: ClientReviewLink = {
        id: randomUUID(), workspaceId: p.workspaceId, projectId: p.id, renderId: p.renderId, tokenHash: tokenHash(token),
        clientLabel: (input.clientLabel ?? '').trim().slice(0, 120) || '고객 검수자', createdBy: actor.userId,
        createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + hours * 3_600_000).toISOString(),
      };
      c.store.clientReviewLinks.push(link);
      this.audit(c, actor, 'client_review.link.create', p.id, { linkId: link.id, renderId: link.renderId, expiresAt: link.expiresAt });
      return { link, token };
    });
  }

  revokeClientReviewLink(actor: Actor, projectId: string, linkId: string): Promise<void> {
    return this.work({ workspaceId: actor.workspaceId, projectId }, (c) => {
      this.requireRole(c, actor, OPERATORS);
      const p = this.project(c, actor, projectId);
      const link = c.store.clientReviewLinks.find((l) => l.id === linkId && l.projectId === p.id && l.workspaceId === p.workspaceId);
      if (!link) throw new DomainError('NOT_FOUND', 'Link not found');
      link.revokedAt ??= this.now().toISOString();
      this.audit(c, actor, 'client_review.link.revoke', p.id, { linkId });
    });
  }

  /**
   * Resolve a customer token. Unknown, revoked or expired tokens are indistinguishable (404) and audited.
   * A link whose render was superseded still resolves (read-only) so the customer is told a newer version exists.
   */
  async clientReview(token: string, access?: { assetId?: string }): Promise<ClientReviewView> {
    const link = await this.linkFor(token);
    return this.work({ workspaceId: link.workspaceId, projectId: link.projectId }, (c) => {
      const p = c.store.scoped(c.store.projects, link.workspaceId, link.projectId);
      if (!p) throw this.linkDenied(c, link, 'project_missing');
      const view = this.inspection(c, p, 'CLIENT_LINK');
      if (access?.assetId !== undefined && !view.assets.some((a) => a.id === access.assetId)) {
        // A29: a valid link never opens files outside its own project.
        throw this.linkDenied(c, link, 'asset_out_of_scope', { assetId: access.assetId });
      }
      return { link, superseded: p.renderId !== link.renderId, inspection: view };
    });
  }

  /** Asset bytes reachable through a customer link (only files of that link's project). */
  async clientReviewAsset(token: string, assetId: string): Promise<{ mime: string; bytes: Uint8Array; sha256: string }> {
    const link = await this.linkFor(token);
    return this.work({ workspaceId: link.workspaceId, projectId: link.projectId }, (c) => {
      const p = c.store.scoped(c.store.projects, link.workspaceId, link.projectId);
      if (!p) throw this.linkDenied(c, link, 'project_missing');
      // A29: a valid link never opens files outside its own project.
      if (!this.inspection(c, p, 'CLIENT_LINK').assets.some((a) => a.id === assetId)) throw this.linkDenied(c, link, 'asset_out_of_scope', { assetId });
      const a = c.store.scoped(c.store.assets, link.workspaceId, assetId)!;
      return { mime: a.mime, bytes: a.bytes, sha256: a.sha256 };
    });
  }

  /**
   * Customer decision on the render the link was issued for. Independent of the internal ADMIN approval (commerce §5):
   * APPROVED records a CLIENT approval bound to the same binding hash; a re-render supersedes the link (409, A22).
   */
  async decideClientReview(token: string, input: { decision: 'APPROVED' | 'CHANGES_REQUESTED'; reviewerName: string; feedback?: string }): Promise<ClientReviewDecision> {
    const link = await this.linkFor(token);
    return this.work({ workspaceId: link.workspaceId, projectId: link.projectId }, (c) => {
      const p = c.store.scoped(c.store.projects, link.workspaceId, link.projectId);
      if (!p) throw this.linkDenied(c, link, 'project_missing');
      if (input.decision !== 'APPROVED' && input.decision !== 'CHANGES_REQUESTED') throw new DomainError('VALIDATION', 'decision must be APPROVED or CHANGES_REQUESTED', [{ path: 'decision', message: 'invalid' }]);
      const reviewerName = (input.reviewerName ?? '').trim().slice(0, 80);
      if (!reviewerName) throw new DomainError('VALIDATION', 'reviewerName is required', [{ path: 'reviewerName', message: 'required' }]);
      const feedback = (input.feedback ?? '').trim().slice(0, 4000);
      if (input.decision === 'CHANGES_REQUESTED' && !feedback) throw new DomainError('VALIDATION', 'feedback is required when requesting changes', [{ path: 'feedback', message: 'required' }]);
      if (p.renderId !== link.renderId) throw new DomainError('CONFLICT', 'This render was replaced; a new review link is required', [], 'RENDER_SUPERSEDED');
      if (p.state !== 'REVIEW_REQUIRED' && p.state !== 'APPROVED') throw new DomainError('CONFLICT', `Project in state ${p.state} is not awaiting review`);
      const at = this.now().toISOString();
      const bindingHash = this.binding(c, p, []);
      const prior = c.store.clientReviews.filter((r) => r.projectId === p.id && r.renderId === link.renderId);
      const actorId = `client-link:${link.id}`;
      let approvalId: string | undefined;
      if (input.decision === 'APPROVED') {
        for (const a of c.store.approvals) if (a.projectId === p.id && a.kind === 'CLIENT' && !a.revokedAt) { a.revokedAt = at; a.revokeReason = 'SUPERSEDED_BY_CLIENT_DECISION'; }
        const a: Approval = { id: randomUUID(), projectId: p.id, renderId: link.renderId, kind: 'CLIENT', reviewerId: actorId, bindingHash, channelIds: [], approvedAt: at };
        c.store.approvals.push(a);
        approvalId = a.id;
      } else {
        for (const a of c.store.approvals) if (a.projectId === p.id && a.kind === 'CLIENT' && !a.revokedAt) { a.revokedAt = at; a.revokeReason = 'CLIENT_CHANGES_REQUESTED'; }
      }
      const d: ClientReviewDecision = {
        id: randomUUID(), workspaceId: p.workspaceId, projectId: p.id, renderId: link.renderId, linkId: link.id, revisionNo: prior.length + 1,
        decision: input.decision, reviewerName, feedback, bindingHash, approvalId, at,
      };
      c.store.clientReviews.push(d);
      c.store.audit.push({ workspaceId: p.workspaceId, actorId, action: `client_review.${input.decision === 'APPROVED' ? 'approve' : 'request_changes'}`, entityId: p.id, at, data: { linkId: link.id, renderId: link.renderId, bindingHash } });
      return d;
    });
  }

  private async linkFor(token: string): Promise<ClientReviewLink> {
    const hash = tokenHash(String(token ?? ''));
    const link = this.memory ? this.memory.store.clientReviewLinks.find((l) => l.tokenHash === hash) : await this.persistence.findClientReviewLink?.(hash);
    const now = this.now();
    if (!link || link.revokedAt || new Date(link.expiresAt) <= now) {
      const event = { workspaceId: link?.workspaceId ?? 'unknown', actorId: 'client-link', action: 'client_review.denied', entityId: link?.projectId ?? 'n/a', at: now.toISOString(), data: { reason: !link ? 'unknown_token' : link.revokedAt ? 'revoked' : 'expired' } };
      // An unknown token has no workspace to audit into in PostgreSQL mode; a known but dead link is audited in its own workspace.
      if (this.memory) this.memory.store.audit.push(event);
      else if (link) await this.work({ workspaceId: link.workspaceId }, (c) => { c.store.audit.push(event); });
      throw new DomainError('NOT_FOUND', 'Review link not found');
    }
    return link;
  }
  private linkDenied(c: Ctx, link: ClientReviewLink, reason: string, data?: Record<string, unknown>): DomainError {
    c.store.audit.push({ workspaceId: link.workspaceId, actorId: `client-link:${link.id}`, action: 'client_review.denied', entityId: link.projectId, at: this.now().toISOString(), data: { reason, ...data } });
    return new DomainError('NOT_FOUND', 'Not found');
  }

  // ---------------------------------------------------------------- library / board (platform web)
  /** GET /v1/projects/:id/renders and the library: every render of the workspace (newest version last per project). */
  async listRenders(actor: Actor, projectId?: string): Promise<RenderRecord[]> {
    if (projectId) {
      return this.work({ workspaceId: actor.workspaceId, projectId }, (c) => {
        const p = this.project(c, actor, projectId);
        return [...c.store.renders.values()].filter((r) => r.projectId === p.id).sort((a, b) => a.version - b.version);
      });
    }
    const visible = new Set((await this.listProjects(actor)).map((p) => p.id));
    const rows = this.memory ? [...this.memory.store.renders.values()] : await (this.persistence.listRenders?.(actor.workspaceId) ?? Promise.resolve([]));
    return rows.filter((r) => visible.has(r.projectId)).sort((a, b) => a.version - b.version);
  }

  /**
   * POST /v1/projects/:id/cancel (architecture §9.3). Nothing in flight: CANCELED at once (approvals voided). A run in
   * progress: CANCEL_REQUESTED, and the engine stops before its next node. Never shown as canceled before it is.
   */
  async requestCancel(actor: Actor, projectId: string): Promise<ProjectRecord> {
    const out = await this.work({ workspaceId: actor.workspaceId, projectId }, (c) => {
      this.requireRole(c, actor, OPERATORS);
      const p = this.project(c, actor, projectId);
      if (canTransition(p.state, 'CANCELED')) {
        this.revokeApprovals(c, p, 'CANCELED');
        c.engine.setState(p, 'CANCELED', ['CANCELED_BY_USER']);
      } else if (canTransition(p.state, 'CANCEL_REQUESTED')) {
        c.engine.setState(p, 'CANCEL_REQUESTED', ['CANCEL_REQUESTED_BY_USER']);
        this.emitAdvance(c, p);
      } else {
        throw new DomainError('CONFLICT', `Project in state ${p.state} cannot be canceled`);
      }
      this.audit(c, actor, 'project.cancel', p.id, { state: p.state });
      return p;
    });
    await this.relayOutbox();
    return out;
  }

  /** Library metadata only (title, archive, concept/rule link). Never touches bound fields, so approvals stay valid. */
  updateProjectMeta(actor: Actor, projectId: string, patch: { title?: string; archived?: boolean; conceptDraftId?: string; automationRuleId?: string }): Promise<ProjectRecord> {
    return this.work({ workspaceId: actor.workspaceId, projectId }, (c) => {
      this.requireRole(c, actor, OPERATORS);
      const p = this.project(c, actor, projectId);
      if (patch.title !== undefined) p.title = String(patch.title).trim().slice(0, 120) || undefined;
      if (patch.archived !== undefined) p.archivedAt = patch.archived ? (p.archivedAt ?? this.now().toISOString()) : undefined;
      if (patch.conceptDraftId !== undefined) p.conceptDraftId = patch.conceptDraftId;
      if (patch.automationRuleId !== undefined) p.automationRuleId = patch.automationRuleId;
      p.updatedAt = this.now().toISOString();
      p.version += 1;
      this.audit(c, actor, 'project.meta.update', p.id, { fields: Object.keys(patch) });
      return p;
    });
  }

  /**
   * POST /v1/library/external-videos — a video made and posted outside this system (platform web S4). It is a record:
   * state PUBLISHED from the start, no plan, no render, so run/approve/publish all refuse it (DB CHECK as well).
   */
  registerExternalVideo(actor: Actor, input: { title: string; purpose?: string; url?: string; thumbnailUrl?: string; publishedAt?: string; note?: string; productVersionId?: string }): Promise<ProjectRecord> {
    return this.work({ workspaceId: actor.workspaceId }, (c) => {
      this.requireRole(c, actor, OPERATORS);
      const title = String(input.title ?? '').trim().slice(0, 120);
      if (!title) throw new DomainError('VALIDATION', 'title is required', [{ path: 'title', message: 'required' }]);
      const purpose = (['ENTERTAINMENT', 'OWN_PRODUCT', 'AFFILIATE'] as const).find((x) => x === input.purpose) ?? 'ENTERTAINMENT';
      if (input.productVersionId && !c.store.scoped(c.store.productVersions, actor.workspaceId, input.productVersionId)) {
        throw new DomainError('NOT_FOUND', 'Referenced resource not found', [{ path: 'productVersionId', message: 'not found' }]);
      }
      const at = this.now().toISOString();
      // A minimal, schema-shaped request so every reader can treat it like any project; nothing ever executes it.
      const request = {
        schemaVersion: '2.1', purpose, format: purpose === 'ENTERTAINMENT' ? 'DANCE' : 'PRODUCT_SHOWCASE', style: 'REALISTIC', executionMode: 'LOCAL_ONLY',
        optimizationGoal: 'REACH', durationSec: 15, aspectRatio: '9:16', language: 'ko-KR', maxCostKrw: 0, allowCloudFallback: false, autoPublish: false, variantCount: 1,
        input: { topic: title, ...(input.productVersionId ? { productVersionId: input.productVersionId } : {}) },
      } as unknown as ProjectRequest;
      const p: ProjectRecord = {
        id: randomUUID(), workspaceId: actor.workspaceId, createdBy: actor.userId, request, state: 'PUBLISHED', stateReasons: ['EXTERNAL_RECORD'], version: 1, scenes: {},
        disclosures: [], caption: '', routeAudit: [], qaRetries: 0, createdAt: at, updatedAt: at, origin: 'EXTERNAL', title,
        external: { url: input.url, thumbnailUrl: input.thumbnailUrl, publishedAt: input.publishedAt, note: input.note?.slice(0, 500) },
      };
      c.store.projects.set(p.id, p);
      this.audit(c, actor, 'project.external.register', p.id);
      return p;
    });
  }

  /** Wire the SNS publishing port after construction (platform publish adapter: disabled / mock / live per workspace). */
  /** Swap the publisher; returns the previous one so a caller can restore it. */
  setPublisher(p: Publisher | undefined): Publisher | undefined { const prev = this.publisher; this.publisher = p; return prev; }

  /**
   * Approved ↔ scheduled (publish screen). SCHEDULED means "an API post waits for its time"; the approval binding does not
   * include the time, so (un)scheduling never needs a new approval. Publishing itself is still requestPublish().
   */
  setScheduled(actor: Actor, projectId: string, scheduled: boolean): Promise<ProjectRecord> {
    return this.work({ workspaceId: actor.workspaceId, projectId }, (c) => {
      this.requireRole(c, actor, OPERATORS);
      const p = this.project(c, actor, projectId);
      const target = scheduled ? 'SCHEDULED' : 'APPROVED';
      if (p.state === target) return p;
      if (!this.liveApproval(c, p)) throw new DomainError('APPROVAL_REQUIRED', 'No valid approval for the current render', [], 'RENDER_APPROVAL');
      if (!(scheduled ? p.state === 'APPROVED' : p.state === 'SCHEDULED')) throw new DomainError('CONFLICT', `Project in state ${p.state} cannot be ${scheduled ? 'scheduled' : 'unscheduled'}`);
      c.engine.setState(p, target);
      this.audit(c, actor, scheduled ? 'project.schedule' : 'project.unschedule', p.id);
      return p;
    });
  }

  /** Role of the actor in its workspace (undefined = not a member). Cheap in memory; one unit of work in PostgreSQL. */
  memberRole(actor: Actor): Promise<string | undefined> {
    return this.work({ workspaceId: actor.workspaceId }, (c) => c.store.role(actor));
  }

  // ---------------------------------------------------------------- publish (separate, explicitly approved request)
  /**
   * POST /v1/publish-jobs. Requires: APPROVED state, an unrevoked approval whose binding still matches live data,
   * an OWNER PUBLIC_PUBLISH authorization for that binding, and a clean preflight. Never triggered by a generation run.
   */
  requestPublish(actor: Actor, projectId: string, options: PublishOptions = {}): Promise<{ state: string; jobs: PublishJob[] }> {
    return this.work({ workspaceId: actor.workspaceId, projectId, exclusive: true }, (c) => this.doPublish(c, actor, projectId, options));
  }
  private async doPublish(c: Ctx, actor: Actor, projectId: string, options: PublishOptions): Promise<{ state: string; jobs: PublishJob[] }> {
    this.requireRole(c, actor, OPERATORS);
    const p = this.project(c, actor, projectId);
    const publisher = options.publisher ?? this.publisher;
    if (!publisher) throw new DomainError('EXTERNAL_CALL_BLOCKED', 'Publishing is disabled: no publisher is configured in this phase', [], 'PUBLISH_DISABLED');
    const retry = p.state === 'PARTIALLY_PUBLISHED';
    if (p.archivedAt || (p.state !== 'APPROVED' && p.state !== 'SCHEDULED' && !retry)) throw new DomainError('CONFLICT', `Project in state ${p.state} cannot be published`);
    const approval = this.liveApproval(c, p);
    if (!approval || (options.approvalId && options.approvalId !== approval.id)) throw new DomainError('APPROVAL_REQUIRED', 'No valid approval for the current render', [], 'RENDER_APPROVAL');
    if (this.binding(c, p, approval.channelIds) !== approval.bindingHash) {
      this.revokeApprovals(c, p, 'BOUND_DATA_CHANGED');
      if (!retry) c.engine.setState(p, 'REVIEW_REQUIRED', ['BOUND_DATA_CHANGED']);
      this.audit(c, actor, 'publish.refused.binding', p.id);
      throw new DomainError('CONFLICT', 'Approved content or its bound data changed; a new approval is required', [], 'BOUND_DATA_CHANGED');
    }
    const auth = this.publishAuthorization(c, p, approval);
    if (!auth) throw new DomainError('APPROVAL_REQUIRED', 'Public publishing requires an admin PUBLIC_PUBLISH authorization for this approval', [], 'PUBLIC_PUBLISH');
    // Manual platforms (TikTok, other) are bound by the approval but published by a person (posts, platform web §2.3).
    const apiChannelIds = approval.channelIds.filter((id) => (c.store.channels.get(id)?.publishMode ?? 'API') === 'API');
    const targets = options.channelId ? apiChannelIds.filter((id) => id === options.channelId) : apiChannelIds;
    if (targets.some((id) => !c.store.scoped(c.store.channels, p.workspaceId, id)?.enabled)) {
      throw new DomainError('CONFLICT', '게시 채널이 비활성화되었습니다.', [], 'CHANNEL_DISABLED');
    }
    if (!targets.length) throw new DomainError('CONFLICT', 'The approval has no API channel to publish to', [], 'NO_API_CHANNEL');
    const pendingChannels = await options.checkPost?.();
    if (this.liveApproval(c, p)?.id !== approval.id || (p.state !== 'APPROVED' && p.state !== 'SCHEDULED' && p.state !== 'PARTIALLY_PUBLISHED')) {
      throw new DomainError('CONFLICT', '게시 승인이나 상태가 변경되었습니다.', [], 'RENDER_APPROVAL');
    }
    // Re-check the platform scope of the rights right before posting: a record may have been narrowed since approval.
    const notAllowed = c.engine.platformGate(p, approval.channelIds);
    if (notAllowed.length) {
      this.revokeApprovals(c, p, 'RIGHTS_PLATFORM_NOT_ALLOWED');
      if (!retry) c.engine.setState(p, 'BLOCKED_RIGHTS', notAllowed);
      this.audit(c, actor, 'publish.refused.platform', p.id, { issues: notAllowed });
      throw platformRefusal(notAllowed);
    }
    const pre = c.engine.preflight(p);
    if (pre) { this.revokeApprovals(c, p, 'PREFLIGHT_FAILED'); if (!retry) c.engine.setState(p, pre[0], pre[1]); throw new DomainError('CONFLICT', `Preflight failed: ${pre[1].join(', ')}`, [], pre[0]); }
    if (p.completedReview && !this.currentReview(p, this.reviewBinding(c, p))) {
      this.revokeApprovals(c, p, 'BOUND_DATA_CHANGED');
      if (!retry) c.engine.setState(p, 'REVIEW_REQUIRED', ['BOUND_DATA_CHANGED']);
      this.audit(c, actor, 'publish.refused.binding', p.id);
      throw new DomainError('CONFLICT', '검수한 영상의 권리 정보가 변경되었습니다.', [], 'BOUND_DATA_CHANGED');
    }
    if (!retry && p.state !== 'SCHEDULED') c.engine.setState(p, 'SCHEDULED');
    c.engine.setState(p, 'PUBLISHING');
    const render = c.store.renders.get(approval.renderId)!;
    for (const channelId of targets) {
      // The render id is part of the key: two projects (or renders) can produce byte-identical files (mock renders
      // share one file per edit spec), and each is still its own post. A retry of the same render keeps its key.
      const idempotencyKey = hashJson({ renderId: render.id, render: render.output.sha256, channelId });
      let job = c.store.publishJobs.find((j) => j.idempotencyKey === idempotencyKey);
      if (!job) {
        const created: PublishJob = { id: randomUUID(), projectId: p.id, renderId: render.id, channelId, approvalId: approval.id, authorizationId: auth.id, bindingHash: approval.bindingHash, idempotencyKey, state: 'PENDING' };
        c.store.publishJobs.push(created);
        job = created;
      }
      if (job.state === 'PUBLISHED') continue; // A27: never re-post to a platform that already succeeded
      try {
        const ch = c.store.channels.get(channelId)!;
        const r = await publisher.publish({ channelId, platform: ch.platform as Platform, renderUri: render.output.uri, renderSha256: render.output.sha256, caption: p.caption, idempotencyKey });
        job.state = 'PUBLISHED'; job.externalPostId = r.externalPostId; job.publishedAt = this.now().toISOString(); job.error = undefined;
      } catch (e) { job.state = 'FAILED'; job.error = e instanceof Error ? e.message : String(e); }
    }
    const jobs = c.store.publishJobs.filter((j) => j.projectId === p.id && j.renderId === render.id && apiChannelIds.includes(j.channelId));
    const pending = pendingChannels?.some((id) => apiChannelIds.includes(id) && !jobs.some((job) => job.channelId === id));
    const ok = jobs.filter((j) => j.state === 'PUBLISHED').length;
    c.engine.setState(p, pending ? 'SCHEDULED' : ok === jobs.length ? 'PUBLISHED' : ok > 0 ? 'PARTIALLY_PUBLISHED' : 'FAILED', jobs.filter((j) => j.error).map((j) => `${j.channelId}:${j.error}`));
    this.audit(c, actor, 'publish.result', p.id, { state: p.state, authorizationId: auth.id });
    return { state: p.state, jobs: jobs.filter((job) => targets.includes(job.channelId)) };
  }
}

/** Rough wall-clock per step for the preview (HF-06). Mock models answer at once. */
function stepSeconds(cap: Capability, location: 'LOCAL' | 'CLOUD', mock: boolean): number {
  if (mock) return 2;
  const local: Partial<Record<Capability, number>> = { IMAGE_GENERATE: 60, IMAGE_TO_VIDEO: 420, MOTION_TRANSFER: 480, QUALITY_CHECK: 45 };
  const cloud: Partial<Record<Capability, number>> = { IMAGE_GENERATE: 20, IMAGE_TO_VIDEO: 150, MOTION_TRANSFER: 180, QUALITY_CHECK: 15 };
  return (location === 'LOCAL' ? local : cloud)[cap] ?? 60;
}

export interface RegenerateOptions {
  cause?: RenderCause;
  /** HF-03: vetted reviewer text for the `human_direction` slot of these scenes' next generation. */
  humanDirection?: string;
  /** HF-02: explicitly selected adjacent scenes (the caller checks adjacency). */
  alsoSceneIds?: string[];
  /** The project version and current render the preview was computed for. */
  expect?: { version: number; renderId: string | null };
}
export interface RegenerateResult { sceneIds: string[]; revokedApprovalIds: string[]; version: number }
export interface SceneRegenerationEstimate {
  projectId: string; version: number; renderId: string | null; state: string; executionMode: string;
  steps: { sceneId: string; capability: string; modelKey: string | null; location: 'LOCAL' | 'CLOUD' | null; billing: 'FREE' | 'PAID' | null; estimateKrw: number | null; estimateSec: number | null }[];
  /** False when some step has no runnable model (the regeneration would block). */
  runnable: boolean;
  estimateKrw: number | null; estimateSec: number | null;
  maxCostKrw: number; committedKrw: number; remainingKrw: number;
  paidAuthorizationRequired: boolean; paidAuthorized: boolean;
  liveApprovalIds: string[];
  /** Other projects of the workspace currently generating (null = unknown in durable mode). */
  queueAhead: number | null;
}

/** 409 RIGHTS_PLATFORM_NOT_ALLOWED with one issue per (platform, rights record) — the UI lists them as the reason. */
function platformRefusal(issues: string[]): DomainError {
  const platforms = [...new Set(issues.map((x) => x.split(':')[1]))];
  return new DomainError('CONFLICT', `권리 기록이 허용하지 않는 플랫폼이 있습니다: ${platforms.join(', ')}`,
    issues.map((x) => ({ path: 'channelIds', message: x })), 'RIGHTS_PLATFORM_NOT_ALLOWED');
}

const tokenHash = (token: string): string => createHash('sha256').update(token).digest('hex');

/** The client a project belongs to: explicit input.clientId, else its campaign's client. */
export function projectClientId(s: InMemoryStore, p: ProjectRecord): string | null {
  return p.request.input.clientId ?? s.scoped(s.campaigns, p.workspaceId, p.request.input.campaignId)?.clientId ?? null;
}

export interface ProjectInspection {
  role: string;
  project: ProjectRecord;
  reviewVersion?: string;
  completedReview?: CompletedReview;
  publishAuthorized: boolean;
  render?: import('./domain').RenderRecord;
  approvals: Approval[];
  clientReviews: ClientReviewDecision[];
  clientReviewLinks: ClientReviewLink[];
  ledger: import('./domain').LedgerEntry[];
  jobs: import('./domain').GenerationJob[];
  attempts: import('./domain').GenerationAttempt[];
  productVersion?: import('./domain').ProductVersion;
  brandVersion?: import('./domain').BrandVersion;
  claims: (import('@acs/compliance').ClaimRecord & { workspaceId: string })[];
  destination?: import('@acs/compliance').Destination;
  offer?: import('@acs/compliance').Offer;
  rights?: import('@acs/compliance').RightsRecord;
  campaign?: import('./domain').Campaign;
  /** Metadata only; bytes are served by a separate, access-checked route. */
  assets: (Omit<import('./domain').Asset, 'bytes'> & { size: number })[];
  channels: import('./domain').Channel[];
  /** Per platform: allowed by every rights record the project relies on, else the ids of the records that do not allow it. */
  platformRights: { platform: Platform; allowed: boolean; blockedBy: string[] }[];
}
export interface ClientReviewView { link: ClientReviewLink; superseded: boolean; inspection: ProjectInspection }
