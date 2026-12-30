import { randomUUID } from 'node:crypto';
import { type AdminAuthorization, DomainError, type Platform, type ProjectRequest, canonicalJson } from '@acs/contracts';
import { Prisma, type PrismaClient } from '@acs/db';
import {
  type Approval, type Asset, type ChannelPlatform, type ClientReviewDecision, type ClientReviewLink, type GenerationAttempt, type GenerationJob, InMemoryStore, type LedgerBackend, type LedgerEntry,
  type ExtraWrite, type OutboxEvent, type Persistence, type ProjectMeta, type ProjectRecord, type PublishJob, type RenderRecord, type UnitOfWork, type UnitScope,
} from '@acs/orchestrator';
import type { AssetBlobStore } from './asset-store';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

type Tx = Prisma.TransactionClient;
const json = (v: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const jsonOrNull = (v: unknown) => (v === undefined || v === null ? Prisma.JsonNull : json(v));
const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const date = (s: string | null | undefined): Date | null => (s ? new Date(s) : null);
const opt = <T>(v: T | null): T | undefined => (v === null ? undefined : v);

// Runtime names ↔ database enums (the schema predates the runtime naming).
const PLATFORM_FROM_DB: Record<string, Platform> = { YOUTUBE: 'YOUTUBE_SHORTS', INSTAGRAM: 'INSTAGRAM_REELS', TIKTOK: 'TIKTOK', OTHER: 'OTHER' };
const CHANNEL_PLATFORM_FROM_DB: Record<string, ChannelPlatform> = PLATFORM_FROM_DB;
const JOB_TO_DB = { PENDING: 'QUEUED', SUCCEEDED: 'SUCCEEDED', FAILED: 'FAILED' } as const;
const JOB_FROM_DB: Record<string, GenerationJob['state']> = { QUEUED: 'PENDING', RUNNING: 'PENDING', SUCCEEDED: 'SUCCEEDED', FAILED: 'FAILED', CANCELED: 'FAILED', BLOCKED: 'FAILED', SKIPPED: 'FAILED' };
const ATTEMPT_FROM_DB: Record<string, GenerationAttempt['state']> = { QUEUED: 'SUBMITTING', SUBMITTING: 'SUBMITTING', RUNNING: 'RUNNING', SUCCEEDED: 'SUCCEEDED', FAILED: 'FAILED', CANCELED: 'FAILED', UNKNOWN: 'SUBMIT_UNKNOWN', SUBMIT_UNKNOWN: 'SUBMIT_UNKNOWN', NOT_ACCEPTED: 'NOT_ACCEPTED' };
const PUBLISH_TO_DB = { PENDING: 'PENDING', PUBLISHED: 'PUBLISHED', FAILED: 'FAILED', UNKNOWN: 'PUBLISH_UNKNOWN' } as const;
const PUBLISH_FROM_DB: Record<string, PublishJob['state']> = { PENDING: 'PENDING', SCHEDULED: 'PENDING', PUBLISHING: 'UNKNOWN', PUBLISHED: 'PUBLISHED', FAILED: 'FAILED', PUBLISH_UNKNOWN: 'UNKNOWN', RECONCILING: 'UNKNOWN', CANCELED: 'FAILED' };
const TERMINAL_ATTEMPT = new Set(['SUCCEEDED', 'FAILED', 'NOT_ACCEPTED']);

const runRoute = (projectId: string) => `POST /v1/projects/${projectId}/run`;
const conflict = (message: string) => new DomainError('CONFLICT', message, [], 'VERSION_CONFLICT');
const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/** Everything on ProjectRecord that has no dedicated column. */
type Runtime = Pick<ProjectRecord, 'stateReasons' | 'plan' | 'storyboard' | 'scenes' | 'disclosures' | 'caption' | 'renderId' | 'completedReview' | 'compliance' | 'finalQa' | 'routeAudit' | 'qaRetries' | 'draftScript' | 'nextRenderCause' | 'explainer'>;
const runtimeOf = (p: ProjectRecord): Runtime => ({
  stateReasons: p.stateReasons, plan: p.plan, storyboard: p.storyboard, scenes: p.scenes, disclosures: p.disclosures, caption: p.caption,
  renderId: p.renderId, completedReview: p.completedReview, compliance: p.compliance, finalQa: p.finalQa, routeAudit: p.routeAudit, qaRetries: p.qaRetries, draftScript: p.draftScript,
  nextRenderCause: p.nextRenderCause, explainer: p.explainer,
});
/** Library columns of projects (platform web §8.1). */
const metaOf = (row: { origin: string; title: string | null; conceptDraftId: string | null; automationRuleId: string | null; archivedAt: Date | null; externalJson: unknown }): ProjectMeta => ({
  origin: row.origin as ProjectMeta['origin'], title: opt(row.title), conceptDraftId: opt(row.conceptDraftId), automationRuleId: opt(row.automationRuleId),
  archivedAt: opt(iso(row.archivedAt)), external: (row.externalJson ?? undefined) as ProjectMeta['external'],
});
const metaColumns = (p: ProjectRecord) => ({
  title: p.title ?? null, archivedAt: date(p.archivedAt), conceptDraftId: isUuid(p.conceptDraftId) ? p.conceptDraftId : null,
  automationRuleId: isUuid(p.automationRuleId) ? p.automationRuleId : null, externalJson: jsonOrNull(p.external),
});

export interface PrismaPersistenceOptions {
  /** Reads asset bytes (product images are composited byte-for-byte, so the engine needs them). */
  blobs?: AssetBlobStore;
  /**
   * How long a worker may hold a project without a heartbeat before another worker may take over (crash recovery).
   * Nodes that wait on a provider renew it every leaseMs / 3, so it bounds silence, not node duration. Default 15 min.
   */
  leaseMs?: number;
}

/**
 * PostgreSQL-backed persistence (ADR-0008 phase 2).
 *  open()   : load the workspace's reference data and one project aggregate into a working store.
 *  commit() : write every changed row in ONE transaction, guarded by projects.version (optimistic lock).
 *  ledger / recordAttempt : written immediately, outside that transaction, because they must survive a crash
 *                           that happens between "provider was called" and "unit committed".
 */
export class PrismaPersistence implements Persistence {
  private readonly leaseMs: number;
  constructor(private readonly db: PrismaClient, private readonly o: PrismaPersistenceOptions = {}) { this.leaseMs = o.leaseMs ?? 15 * 60_000; }

  async pendingOutbox(): Promise<OutboxEvent[]> {
    const rows = await this.db.outboxEvent.findMany({ where: { publishedAt: null, topic: 'project.advance' }, orderBy: { createdAt: 'asc' }, take: 200 });
    return rows.map((r) => ({ id: r.id, type: 'project.advance' as const, workspaceId: r.workspaceId, projectId: (r.payload as { projectId: string }).projectId }));
  }
  async markOutboxPublished(id: string, at: string): Promise<void> {
    await this.db.outboxEvent.updateMany({ where: { id, publishedAt: null }, data: { publishedAt: new Date(at), attempts: { increment: 1 } } });
  }

  /** Listing rows (newest 200). Runtime fields are read from runtime_json like loadProject does. */
  async listProjects(workspaceId: string): Promise<ProjectRecord[]> {
    if (!isUuid(workspaceId)) return [];
    const rows = await this.db.project.findMany({ where: { workspaceId }, orderBy: { createdAt: 'desc' }, take: 200 });
    return rows.map((row) => {
      const rt = (row.runtimeJson ?? {}) as Partial<Runtime>;
      return {
        id: row.id, workspaceId, createdBy: row.createdById ?? '', request: row.configJson as unknown as ProjectRequest, state: row.state as ProjectRecord['state'],
        stateReasons: rt.stateReasons ?? [], version: row.version, plan: rt.plan, storyboard: rt.storyboard, scenes: rt.scenes ?? {}, disclosures: rt.disclosures ?? [],
        caption: rt.caption ?? '', renderId: rt.renderId, completedReview: rt.completedReview, approvedRenderId: opt(row.approvedRenderId), compliance: rt.compliance, finalQa: rt.finalQa,
        routeAudit: [], qaRetries: rt.qaRetries ?? 0, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(), ...metaOf(row),
      };
    });
  }

  async listRenders(workspaceId: string): Promise<RenderRecord[]> {
    if (!isUuid(workspaceId)) return [];
    const rows = await this.db.render.findMany({ where: { workspaceId }, orderBy: [{ projectId: 'asc' }, { version: 'asc' }], take: 2000 });
    return rows.map((r) => {
      const m = r.manifestJson as unknown as Pick<RenderRecord, 'output' | 'editSpec'>;
      return { id: r.id, projectId: r.projectId, version: r.version, output: m.output, editSpec: m.editSpec, cause: r.cause, parentRenderId: opt(r.parentRenderId), createdAt: r.createdAt.toISOString() };
    });
  }

  async findClientReviewLink(tokenHash: string): Promise<ClientReviewLink | undefined> {
    const r = await this.db.clientReviewLink.findUnique({ where: { tokenHash } });
    return r ? linkFromRow(r) : undefined;
  }

  async open(scope: UnitScope): Promise<UnitOfWork> {
    const store = new InMemoryStore();
    const inert: UnitOfWork = { store, commit: async (extra) => { if (extra) await this.db.$transaction(async (tx) => extra(tx), { timeout: 20_000 }); }, release: async () => {} };
    // Unknown or malformed workspace: nothing to load and nowhere to write. The caller sees "not found".
    if (!isUuid(scope.workspaceId)) return inert;
    const w = scope.workspaceId;
    if (!(await this.db.workspace.findUnique({ where: { id: w }, select: { id: true } }))) return inert;
    const pid = isUuid(scope.projectId) ? scope.projectId : undefined;

    const lease = scope.exclusive && pid ? await this.acquireLease(w, pid) : undefined;
    const release = async () => {
      if (lease && pid) await this.db.project.updateMany({ where: { id: pid, leaseOwner: lease }, data: { leaseOwner: null, leaseExpiresAt: null } });
    };
    // Heartbeat for nodes that wait on a provider longer than one lease. Same owner-token guard as release():
    // once another worker has taken the project (or we released it) this matches no row and reports false.
    const renewLease = lease && pid ? async () => (await this.db.$executeRaw`
      UPDATE projects SET lease_expires_at = now() + (${this.leaseMs} * interval '1 millisecond')
      WHERE id = ${pid}::uuid AND workspace_id = ${w}::uuid AND lease_owner = ${lease}`) === 1 : undefined;
    try {
      const fingerprints = new Map<string, string>();
      const track = (kind: string, id: string, v: unknown) => fingerprints.set(`${kind}:${id}`, canonicalJson(v));
      const changed = (kind: string, id: string, v: unknown) => fingerprints.get(`${kind}:${id}`) !== canonicalJson(v);
      const known = (kind: string, id: string) => fingerprints.has(`${kind}:${id}`);

      await this.loadReference(store, w);
      const loadedVersion = pid ? await this.loadProject(store, w, pid, track) : undefined;
      const loadedKeys = new Set(store.idempotency.keys());

      const recordAttempt = async (job: GenerationJob, attempt: GenerationAttempt) => {
        try {
          await this.db.$transaction(async (tx) => { await this.writeJob(tx, job); await this.writeAttempt(tx, w, attempt); });
        } catch (e) {
          if (isUniqueViolation(e)) throw conflict('The same generation request is already being processed');
          throw e;
        }
        track('job', job.id, job); track('attempt', attempt.id, attempt);
      };

      const commit = async (extra?: ExtraWrite) => {
        try {
          await this.db.$transaction(async (tx) => {
            for (const p of store.projects.values()) {
              if (p.workspaceId !== w) continue;
              if (!known('project', p.id)) { await this.createProject(tx, p); track('project', p.id, p); continue; }
            }
            for (const r of store.renders.values()) if (!known('render', r.id)) { await this.createRender(tx, w, r); track('render', r.id, r); }
            for (const p of store.projects.values()) {
              if (p.id !== pid || loadedVersion === undefined || !changed('project', p.id, p)) continue;
              p.version = Math.max(p.version, loadedVersion + 1);
              const n = await tx.project.updateMany({
                where: { id: p.id, workspaceId: w, version: loadedVersion, ...(lease ? { leaseOwner: lease } : {}) },
                data: {
                  state: p.state, stateReason: p.stateReasons.join('; ').slice(0, 2000) || null, version: p.version,
                  snapshotJson: jsonOrNull(p.snapshot), snapshotHash: p.snapshotHash ?? null, runtimeJson: json(runtimeOf(p)),
                  approvedRenderId: p.approvedRenderId ?? null, ...metaColumns(p),
                },
              });
              if (n.count !== 1) throw conflict('The project was changed by another request; reload and retry');
            }
            for (const j of store.jobs.values()) if (changed('job', j.id, j)) await this.writeJob(tx, j);
            for (const a of store.attempts) if (changed('attempt', a.id, a)) await this.writeAttempt(tx, w, a);
            for (const a of store.approvals) if (changed('approval', a.id, a)) await this.writeApproval(tx, w, a);
            for (const a of store.authorizations) if (changed('authorization', a.id, a)) await this.writeAuthorization(tx, a);
            for (const j of store.publishJobs) if (changed('publish', j.id, j)) await this.writePublishJob(tx, w, j);
            for (const l of store.clientReviewLinks) if (l.workspaceId === w && changed('reviewLink', l.id, l)) await this.writeReviewLink(tx, l);
            for (const d of store.clientReviews) if (d.workspaceId === w && !known('reviewDecision', d.id)) await this.writeReviewDecision(tx, d);
            for (const [k, projectId] of store.idempotency) {
              const prefix = `run:${w}:${projectId}:`;
              if (loadedKeys.has(k) || !k.startsWith(prefix)) continue;
              await tx.idempotencyKey.create({ data: { workspaceId: w, route: runRoute(projectId), key: k.slice(prefix.length), requestHash: projectId, responseJson: { projectId } } });
            }
            if (store.audit.length) {
              await tx.auditEvent.createMany({
                data: store.audit.filter((a) => a.workspaceId === w).map((a) => ({
                  workspaceId: w, actorId: isUuid(a.actorId) ? a.actorId : null, action: a.action, entityType: 'project', entityId: a.entityId,
                  eventTime: new Date(a.at), sanitizedData: json(a.data ?? {}),
                })),
              });
            }
            if (store.outbox.length) {
              await tx.outboxEvent.createMany({ data: store.outbox.map((e) => ({ id: e.id, workspaceId: e.workspaceId, topic: e.type, payload: { projectId: e.projectId } })) });
            }
            // Platform rows of the same operation (posts, notifications, feedback...): one commit or none.
            if (extra) await extra(tx);
          }, { timeout: 20_000 });
        } catch (e) {
          if (isUniqueViolation(e)) throw conflict('Concurrent write detected; reload and retry');
          throw e;
        }
        // Written: a second commit of the same unit must not write them again.
        store.audit.length = 0; store.outbox.length = 0;
        for (const k of store.idempotency.keys()) loadedKeys.add(k);
        for (const p of store.projects.values()) track('project', p.id, p);
        for (const j of store.jobs.values()) track('job', j.id, j);
        for (const a of store.attempts) track('attempt', a.id, a);
        for (const a of store.approvals) track('approval', a.id, a);
        for (const a of store.authorizations) track('authorization', a.id, a);
        for (const j of store.publishJobs) track('publish', j.id, j);
        for (const l of store.clientReviewLinks) track('reviewLink', l.id, l);
        for (const d of store.clientReviews) track('reviewDecision', d.id, d);
      };
      return { store, ledger: this.ledger(), recordAttempt, commit, release, renewLease, leaseMs: renewLease ? this.leaseMs : undefined };
    } catch (e) { await release(); throw e; }
  }

  // ------------------------------------------------------------------ lease
  private async acquireLease(w: string, pid: string): Promise<string | undefined> {
    const token = randomUUID();
    // Database clock on both sides of the comparison, so worker clock skew cannot break mutual exclusion.
    const n = await this.db.$executeRaw`
      UPDATE projects SET lease_owner = ${token}, lease_expires_at = now() + (${this.leaseMs} * interval '1 millisecond')
      WHERE id = ${pid}::uuid AND workspace_id = ${w}::uuid AND (lease_owner IS NULL OR lease_expires_at < now())`;
    if (n === 1) return token;
    if (await this.db.project.findFirst({ where: { id: pid, workspaceId: w }, select: { id: true } })) {
      throw new DomainError('CONFLICT', 'The project is being processed by another worker', [], 'PROJECT_BUSY');
    }
    return undefined;
  }

  // ------------------------------------------------------------------ ledger (immediately durable)
  private ledger(): LedgerBackend {
    const row = (e: LedgerEntry) => ({
      workspaceId: e.workspaceId, projectId: e.projectId, attemptId: e.attemptId, type: e.type, amountKrw: e.amountKrw,
      providerAmountMicroUsd: e.providerMicrosUsd === null ? null : BigInt(Math.round(e.providerMicrosUsd)),
      fxSnapshot: { usdKrw: e.fxUsdKrw }, eventKey: e.eventKey, createdAt: new Date(e.at),
    });
    return {
      reserve: async (e, maxCostKrw) => {
        try {
          await this.db.$transaction(async (tx) => {
            // Row lock serializes every reservation of this project across all processes (architecture §10.4).
            await tx.$queryRaw`SELECT id FROM projects WHERE id = ${e.projectId}::uuid FOR UPDATE`;
            // Replay of an event that is already recorded: nothing to check, nothing to add.
            if (await tx.costLedger.findUnique({ where: { eventKey: e.eventKey }, select: { id: true } })) return;
            const [sum] = await tx.$queryRaw<{ committed: number }[]>`
              SELECT COALESCE(SUM(CASE WHEN type = 'RELEASE' THEN -amount_krw ELSE amount_krw END), 0)::int AS committed
              FROM cost_ledger WHERE project_id = ${e.projectId}::uuid`;
            const committed = sum?.committed ?? 0;
            if (committed + e.amountKrw > maxCostKrw) throw new DomainError('BUDGET', `Budget cap ${maxCostKrw} KRW would be exceeded: committed ${committed} + new ${e.amountKrw}`);
            await tx.costLedger.create({ data: row(e) });
          });
        } catch (err) {
          if (!isUniqueViolation(err)) throw err; // same event key: this reservation already exists
        }
      },
      append: async (e) => {
        try { await this.db.costLedger.create({ data: row(e) }); return true; } catch (err) {
          if (isUniqueViolation(err)) return false;
          throw err;
        }
      },
    };
  }

  // ------------------------------------------------------------------ writes
  private async createProject(tx: Tx, p: ProjectRecord): Promise<void> {
    const r: ProjectRequest = p.request;
    await tx.project.create({
      data: {
        id: p.id, workspaceId: p.workspaceId, schemaVersion: r.schemaVersion, purpose: r.purpose, format: r.format, style: r.style,
        executionMode: r.executionMode, optimizationGoal: r.optimizationGoal, durationSec: r.durationSec, aspectRatio: r.aspectRatio,
        language: r.language, maxCostKrw: r.maxCostKrw, allowCloudFallback: r.allowCloudFallback, autoPublish: r.autoPublish,
        variantCount: r.variantCount, configJson: json(r), state: p.state, stateReason: null, version: p.version, runtimeJson: json(runtimeOf(p)),
        campaignId: isUuid(r.input.campaignId) ? r.input.campaignId : null, createdById: isUuid(p.createdBy) ? p.createdBy : null,
        createdAt: new Date(p.createdAt), origin: p.origin ?? 'SYSTEM', ...metaColumns(p),
      },
    });
  }
  private async createRender(tx: Tx, w: string, r: RenderRecord): Promise<void> {
    await tx.render.create({
      data: {
        id: r.id, workspaceId: w, projectId: r.projectId, version: r.version, editSpecHash: r.output.editSpecHash,
        manifestJson: json({ output: r.output, editSpec: r.editSpec }), manifestHash: r.output.editSpecHash, outputSha256: r.output.sha256,
        cause: r.cause ?? 'INITIAL', parentRenderId: isUuid(r.parentRenderId) ? r.parentRenderId : null, ...(r.createdAt ? { createdAt: new Date(r.createdAt) } : {}),
      },
    });
  }
  private async writeJob(tx: Tx, j: GenerationJob): Promise<void> {
    const state = JOB_TO_DB[j.state], artifactJson = jsonOrNull(j.artifact);
    await tx.generationJob.upsert({
      where: { id: j.id },
      create: { id: j.id, workspaceId: j.workspaceId, projectId: j.projectId, nodeKey: j.nodeKey, capability: j.capability as never, state, logicalKey: j.logicalKey, inputHash: j.inputHash, sceneKey: j.sceneId, artifactJson },
      update: { state, artifactJson },
    });
  }
  private async writeAttempt(tx: Tx, w: string, a: GenerationAttempt): Promise<void> {
    const mutable = {
      state: a.state, externalId: a.externalId ?? null, errorCode: a.error?.slice(0, 500) ?? null, reservedKrw: a.reservedKrw, completedAt: TERMINAL_ATTEMPT.has(a.state) ? new Date() : null,
      // Once the provider accepted the task, submitted_at is the acceptance time on the engine clock (poll deadline origin).
      ...(a.submittedAt ? { submittedAt: new Date(a.submittedAt) } : {}),
    };
    await tx.generationAttempt.upsert({
      where: { id: a.id },
      create: { id: a.id, workspaceId: w, jobId: a.jobId, attemptNo: a.attemptNo, provider: a.provider, modelKey: a.modelKey, executionLocation: a.location, submittedAt: new Date(), ...mutable },
      update: mutable,
    });
  }
  private async writeApproval(tx: Tx, w: string, a: Approval): Promise<void> {
    // A customer (link) decision has no user row; in PostgreSQL it lives in client_review_decisions (customer ads are follow-up scope).
    if (a.kind === 'CLIENT' && !isUuid(a.reviewerId)) return;
    await tx.approval.upsert({
      where: { id: a.id },
      create: { id: a.id, workspaceId: w, kind: a.kind, bindingHash: a.bindingHash, bindingJson: { projectId: a.projectId, channelIds: a.channelIds }, approvedAt: new Date(a.approvedAt), renderId: a.renderId, reviewerId: a.reviewerId, revokedAt: date(a.revokedAt), revokeReason: a.revokeReason ?? null },
      // An approval is never edited; it can only be revoked.
      update: { revokedAt: date(a.revokedAt), revokeReason: a.revokeReason ?? null },
    });
  }
  private async writeAuthorization(tx: Tx, a: AdminAuthorization): Promise<void> {
    await tx.adminAuthorization.upsert({
      where: { id: a.id },
      create: { id: a.id, workspaceId: a.workspaceId, kind: a.kind, maxAmountKrw: a.maxAmountKrw ?? null, scopeJson: json({ bindingHash: a.bindingHash ?? null, approvalId: a.approvalId }), approvedAt: new Date(a.approvedAt), expiresAt: date(a.expiresAt), revokedAt: date(a.revokedAt), projectId: a.projectId, approvedById: a.approvedBy },
      update: { revokedAt: date(a.revokedAt) },
    });
  }
  private async writePublishJob(tx: Tx, w: string, j: PublishJob): Promise<void> {
    const mutable = { state: PUBLISH_TO_DB[j.state], externalPostId: j.externalPostId ?? null, publishedAt: date(j.publishedAt), frozenJson: json({ projectId: j.projectId, error: j.error ?? null }) };
    await tx.publishJob.upsert({
      where: { id: j.id },
      create: { id: j.id, workspaceId: w, idempotencyKey: j.idempotencyKey, bindingHash: j.bindingHash, renderId: j.renderId, channelId: j.channelId, approvalId: j.approvalId, authorizationId: j.authorizationId, ...mutable },
      update: mutable,
    });
  }

  private async writeReviewLink(tx: Tx, l: ClientReviewLink): Promise<void> {
    await tx.clientReviewLink.upsert({
      where: { id: l.id },
      create: { id: l.id, workspaceId: l.workspaceId, projectId: l.projectId, renderId: l.renderId, tokenHash: l.tokenHash, clientLabel: l.clientLabel, createdBy: l.createdBy, createdAt: new Date(l.createdAt), expiresAt: new Date(l.expiresAt), revokedAt: date(l.revokedAt) },
      // Only revocation changes a link.
      update: { revokedAt: date(l.revokedAt) },
    });
  }
  private async writeReviewDecision(tx: Tx, d: ClientReviewDecision): Promise<void> {
    await tx.clientReviewDecision.create({
      data: { id: d.id, workspaceId: d.workspaceId, projectId: d.projectId, renderId: d.renderId, linkId: d.linkId, revisionNo: d.revisionNo, decision: d.decision, reviewerName: d.reviewerName, feedback: d.feedback, bindingHash: d.bindingHash, approvalId: d.approvalId ?? null, createdAt: new Date(d.at) },
    });
  }

  // ------------------------------------------------------------------ reads
  private async loadReference(s: InMemoryStore, w: string): Promise<void> {
    const db = this.db, where = { workspaceId: w };
    const [members, rights, assets, brandVersions, productVersions, claims, campaigns, destinations, offers, channels] = await Promise.all([
      db.membership.findMany({ where }), db.rightsRecord.findMany({ where }), db.asset.findMany({ where }),
      db.brandVersion.findMany({ where, include: { brand: true } }),
      db.productVersion.findMany({ where, include: { product: true, productVariants: { include: { productAssets: true } } } }),
      db.productClaim.findMany({ where }), db.campaign.findMany({ where }), db.destination.findMany({ where, include: { channel: true } }),
      db.offer.findMany({ where }), db.channel.findMany({ where }),
    ]);
    for (const m of members) s.members.push({ userId: m.userId, workspaceId: w, role: m.role, ...(m.clientId ? { clientId: m.clientId } : {}) });
    for (const r of rights) {
      s.rights.set(r.id, {
        id: r.id, workspaceId: w, status: r.revokedAt ? 'REJECTED' : r.permissionStatus, commercialAllowed: r.commercialAllowed,
        generativeProcessingAllowed: r.generativeTransformAllowed, externalTransferAllowed: r.externalTransferAllowed,
        allowedPlatforms: r.allowedPlatforms as Platform[], expiresAt: iso(r.expiresAt), reviewedAt: opt(iso(r.reviewedAt)),
      });
    }
    const productImageIds = new Set(productVersions.flatMap((pv) => pv.productVariants.flatMap((v) => v.productAssets.map((pa) => pa.assetId))));
    for (const a of assets) {
      // Only product images are needed as bytes (locked composite). A missing blob stays empty and fails the hash check later.
      const bytes = productImageIds.has(a.id) ? (await this.o.blobs?.read(a.key)) ?? new Uint8Array() : new Uint8Array();
      s.assets.set(a.id, { id: a.id, workspaceId: w, kind: (a.kind ?? 'EVIDENCE') as Asset['kind'], mime: a.mime, sha256: a.sha256, bytes, rightsId: a.rightsId ?? '' });
    }
    for (const b of brandVersions) s.brandVersions.set(b.id, { id: b.id, workspaceId: w, brandId: b.brandId, versionNo: b.versionNo, name: b.brand.name });
    for (const pv of productVersions) {
      s.productVersions.set(pv.id, {
        id: pv.id, workspaceId: w, productId: pv.productId, source: pv.product.source, name: pv.name, category: pv.category,
        brandVersionId: pv.brandVersionId, rightsRecordId: pv.rightsId, attributes: (pv.attributesJson ?? {}) as Record<string, string>,
        // Composite inputs only: never a provider reference image, and an own photo only as its approved cutout (platform web §2.2, W06-B).
        variants: [...pv.productVariants].sort((a, b) => a.sku.localeCompare(b.sku)).map((v) => ({ id: v.id, sku: v.sku, assetIds: v.productAssets.filter(compositeInput).map((pa) => pa.assetId).sort(), referenceImages: referenceImages(v.productAssets) })),
      });
    }
    for (const c of claims) s.claims.push({ workspaceId: w, claimId: c.id, approvedText: c.approvedText, status: c.status, expiresAt: iso(c.expiresAt), variantIds: c.variantId ? [c.variantId] : null, productVersionId: c.productVersionId });
    for (const c of campaigns) s.campaigns.set(c.id, { id: c.id, workspaceId: w, productVersionId: c.productVersionId, brandVersionId: c.brandVersionId, purpose: c.purpose, clientId: c.clientId, budgetKrw: c.budgetKrw, status: c.status as 'ACTIVE' | 'PAUSED' | 'ENDED' });
    for (const d of destinations) s.destinations.set(d.id, { id: d.id, workspaceId: w, kind: d.kind, platform: d.channel ? PLATFORM_FROM_DB[d.channel.platform] ?? null : null, ref: d.externalRef ?? d.url ?? '', verifiedAt: iso(d.verifiedAt) });
    for (const o of offers) s.offers.set(o.id, { id: o.id, workspaceId: w, productVersionId: o.productVersionId, variantId: o.variantId ?? '', stockStatus: o.stockStatus, validUntil: iso(o.validUntil), priceKrw: o.currency === 'KRW' && o.priceMinor !== null ? Number(o.priceMinor) : null });
    for (const c of channels) s.channels.set(c.id, { id: c.id, workspaceId: w, platform: CHANNEL_PLATFORM_FROM_DB[c.platform]!, enabled: c.enabled, publishMode: c.publishMode, displayName: opt(c.displayName) });
  }

  /** Returns the version the project had when loaded, or undefined when it does not exist in this workspace. */
  private async loadProject(s: InMemoryStore, w: string, pid: string, track: (kind: string, id: string, v: unknown) => void): Promise<number | undefined> {
    const db = this.db;
    const row = await db.project.findFirst({ where: { id: pid, workspaceId: w } });
    if (!row) return undefined;
    const rt = (row.runtimeJson ?? {}) as Partial<Runtime>;
    const p: ProjectRecord = {
      id: row.id, workspaceId: w, createdBy: row.createdById ?? '', request: row.configJson as unknown as ProjectRequest, state: row.state as ProjectRecord['state'],
      stateReasons: rt.stateReasons ?? [], version: row.version, plan: rt.plan, snapshot: opt(row.snapshotJson), snapshotHash: opt(row.snapshotHash),
      storyboard: rt.storyboard, scenes: rt.scenes ?? {}, disclosures: rt.disclosures ?? [], caption: rt.caption ?? '', renderId: rt.renderId, completedReview: rt.completedReview,
      approvedRenderId: opt(row.approvedRenderId), compliance: rt.compliance, finalQa: rt.finalQa, routeAudit: rt.routeAudit ?? [], qaRetries: rt.qaRetries ?? 0,
      draftScript: rt.draftScript, nextRenderCause: rt.nextRenderCause, explainer: rt.explainer, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(), ...metaOf(row),
    };
    s.projects.set(p.id, p); track('project', p.id, p);

    const [jobs, ledger, renders, approvals, authorizations, publishJobs, keys, links, decisions] = await Promise.all([
      db.generationJob.findMany({ where: { workspaceId: w, projectId: pid }, include: { generationAttempts: { orderBy: { attemptNo: 'asc' } } }, orderBy: { createdAt: 'asc' } }),
      db.costLedger.findMany({ where: { workspaceId: w, projectId: pid }, orderBy: { createdAt: 'asc' } }),
      db.render.findMany({ where: { workspaceId: w, projectId: pid }, orderBy: { version: 'asc' } }),
      db.approval.findMany({ where: { workspaceId: w, render: { projectId: pid } }, orderBy: { createdAt: 'asc' } }),
      db.adminAuthorization.findMany({ where: { workspaceId: w, projectId: pid }, orderBy: { createdAt: 'asc' } }),
      db.publishJob.findMany({ where: { workspaceId: w, render: { projectId: pid } }, orderBy: { createdAt: 'asc' } }),
      db.idempotencyKey.findMany({ where: { workspaceId: w, route: runRoute(pid) } }),
      db.clientReviewLink.findMany({ where: { workspaceId: w, projectId: pid }, orderBy: { createdAt: 'asc' } }),
      db.clientReviewDecision.findMany({ where: { workspaceId: w, projectId: pid }, orderBy: { createdAt: 'asc' } }),
    ]);
    for (const j of jobs) {
      const job: GenerationJob = { id: j.id, workspaceId: w, projectId: pid, sceneId: j.sceneKey, nodeKey: j.nodeKey, capability: j.capability, logicalKey: j.logicalKey, inputHash: j.inputHash, state: JOB_FROM_DB[j.state]!, artifact: opt(j.artifactJson) as GenerationJob['artifact'] };
      s.jobs.set(job.id, job); track('job', job.id, job);
      for (const a of j.generationAttempts) {
        const attempt: GenerationAttempt = { id: a.id, jobId: j.id, attemptNo: a.attemptNo, modelKey: a.modelKey, provider: a.provider, location: a.executionLocation, externalId: opt(a.externalId), state: ATTEMPT_FROM_DB[a.state]!, reservedKrw: a.reservedKrw, error: opt(a.errorCode), submittedAt: opt(iso(a.submittedAt)) };
        s.attempts.push(attempt); track('attempt', attempt.id, attempt);
      }
    }
    for (const e of ledger) {
      s.ledger.push({ eventKey: e.eventKey, workspaceId: w, projectId: pid, attemptId: e.attemptId, type: e.type, amountKrw: e.amountKrw, providerMicrosUsd: e.providerAmountMicroUsd === null ? null : Number(e.providerAmountMicroUsd), fxUsdKrw: (e.fxSnapshot as { usdKrw?: number } | null)?.usdKrw ?? 0, at: e.createdAt.toISOString() });
    }
    for (const r of renders) {
      const m = r.manifestJson as unknown as Pick<RenderRecord, 'output' | 'editSpec'>;
      const render: RenderRecord = { id: r.id, projectId: pid, version: r.version, output: m.output, editSpec: m.editSpec, cause: r.cause, parentRenderId: opt(r.parentRenderId), createdAt: r.createdAt.toISOString() };
      s.renders.set(render.id, render); track('render', render.id, render);
    }
    for (const a of approvals) {
      const b = a.bindingJson as { channelIds?: string[] };
      const approval: Approval = { id: a.id, projectId: pid, renderId: a.renderId, kind: a.kind, reviewerId: a.reviewerId, bindingHash: a.bindingHash, channelIds: b.channelIds ?? [], approvedAt: a.approvedAt.toISOString(), revokedAt: opt(iso(a.revokedAt)), revokeReason: opt(a.revokeReason) };
      s.approvals.push(approval); track('approval', approval.id, approval);
    }
    for (const a of authorizations) {
      const scope = a.scopeJson as { bindingHash?: string | null; approvalId?: string | null };
      const auth: AdminAuthorization = { id: a.id, workspaceId: w, projectId: pid, kind: a.kind, maxAmountKrw: opt(a.maxAmountKrw), bindingHash: opt(scope.bindingHash ?? null), approvalId: opt(scope.approvalId ?? null), approvedBy: a.approvedById, approvedAt: a.approvedAt.toISOString(), expiresAt: opt(iso(a.expiresAt)), revokedAt: opt(iso(a.revokedAt)) };
      s.authorizations.push(auth); track('authorization', auth.id, auth);
    }
    for (const j of publishJobs) {
      const f = j.frozenJson as { error?: string | null };
      const job: PublishJob = { id: j.id, projectId: pid, renderId: j.renderId, channelId: j.channelId, approvalId: j.approvalId, authorizationId: j.authorizationId, bindingHash: j.bindingHash, publishedAt: opt(iso(j.publishedAt)), idempotencyKey: j.idempotencyKey, state: PUBLISH_FROM_DB[j.state]!, externalPostId: opt(j.externalPostId), error: opt(f.error ?? null) };
      s.publishJobs.push(job); track('publish', job.id, job);
    }
    for (const k of keys) s.idempotency.set(`run:${w}:${pid}:${k.key}`, pid);
    for (const r of links) { const l = linkFromRow(r); s.clientReviewLinks.push(l); track('reviewLink', l.id, l); }
    for (const r of decisions) {
      const d: ClientReviewDecision = { id: r.id, workspaceId: w, projectId: pid, renderId: r.renderId, linkId: r.linkId, revisionNo: r.revisionNo, decision: r.decision as ClientReviewDecision['decision'], reviewerName: r.reviewerName, feedback: r.feedback, bindingHash: r.bindingHash, approvalId: opt(r.approvalId), at: r.createdAt.toISOString() };
      s.clientReviews.push(d); track('reviewDecision', d.id, d);
    }
    return row.version;
  }
}

/** LICENSED images are usable as registered; OWN_PHOTO only once a person approved the derived cutout; PROVIDER_REFERENCE never. */
/** Registered originals (own photos and licensed images, not derivatives, never provider references) with their angle: the edit sources of ad recipes. */
export const referenceImages = (pas: readonly { assetId: string; angle: string; origin: string; parentAssetId: string | null }[]): { assetId: string; angle: string }[] =>
  pas.filter((pa) => pa.parentAssetId === null && (pa.origin === 'OWN_PHOTO' || pa.origin === 'LICENSED'))
    .map((pa) => ({ assetId: pa.assetId, angle: pa.angle })).sort((a, b) => a.assetId.localeCompare(b.assetId));

export const compositeInput = (pa: { origin: string; approvedAt: Date | null }): boolean =>
  pa.origin === 'LICENSED' || (pa.origin === 'OWN_PHOTO' && pa.approvedAt !== null);

function linkFromRow(r: { id: string; workspaceId: string; projectId: string; renderId: string; tokenHash: string; clientLabel: string; createdBy: string; createdAt: Date; expiresAt: Date; revokedAt: Date | null }): ClientReviewLink {
  return { id: r.id, workspaceId: r.workspaceId, projectId: r.projectId, renderId: r.renderId, tokenHash: r.tokenHash, clientLabel: r.clientLabel, createdBy: r.createdBy, createdAt: r.createdAt.toISOString(), expiresAt: r.expiresAt.toISOString(), revokedAt: opt(iso(r.revokedAt)) };
}
