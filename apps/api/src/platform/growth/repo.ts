import { randomUUID } from 'node:crypto';
import { DomainError } from '@acs/contracts';
import { Prisma, type PrismaClient } from '@acs/db';
import { isUuid } from '@acs/persistence';
import type { PlatformContext } from '../context';
import type { ReportStatus } from './partners';

/**
 * Growth data outside PlatformStore: revenue_events (append-only), click_events (no IP), analytics_snapshots and
 * commerce_report_imports. In-memory maps in memory mode, Prisma when ctx.db is present. One repo per context.
 */
export type AttributionLevel = 'TRACKING_LINK' | 'CAMPAIGN' | 'ACCOUNT';
/** State of a report key after an event (lets us compute the next deltas and count purchases without re-reading all lines). */
export interface RevenueAfter { status: ReportStatus; commissionKrw: number; gmvKrw: number | null; quantity: number | null }
export interface RevenueProvenance {
  source: 'CSV' | 'PARTNERS_API' | 'PARTNERS_MOCK';
  line: number; date: string; subId: string | null; orderId: string | null; productId: string | null;
  after: RevenueAfter;
  /** Why this event exists: first line, re-sync correction, or cancellation. */
  reason: 'NEW' | 'CORRECTION' | 'CANCEL';
}
export interface RevenueRow {
  id: string; workspaceId: string; accountId: string; externalEventId: string; revision: number;
  /** ORDER (first line of a key), ADJUSTMENT (correction / status move), CANCEL_ADJUSTMENT (cancellation). */
  type: 'ORDER' | 'ADJUSTMENT' | 'CANCEL_ADJUSTMENT';
  /** Signed delta in KRW for `status`. Net per status = sum of amounts. */
  amountMinor: number; currency: 'KRW'; eventDate: Date; status: ReportStatus; provenance: RevenueProvenance;
  reportImportId: string | null; trackingLinkId: string | null; attributionLevel: AttributionLevel; createdAt: Date;
}
export interface ClickRow {
  id: string; workspaceId: string; eventId: string; occurredAt: Date;
  /** LANDING_CLICK, or DWELL:<bucket> (consented sessions only). */
  attributionMethod: string;
  /** NONE (minimal count, no consent) or ANALYTICS (visitor consented). */
  consentScope: 'NONE' | 'ANALYTICS';
  trackingLinkId: string | null; srcPlatform: string | null; landingPageId: string | null; createdAt: Date;
}
export interface SnapshotRow {
  id: string; workspaceId: string; postId: string | null; sampledAt: Date; source: 'API' | 'MANUAL';
  /** Post metrics { views, likes?, comments? } or partners click lines { kind:'PARTNERS_CLICKS', key, subId, date, clicks, trackingLinkId }. */
  metrics: Record<string, unknown>; createdAt: Date;
}
export interface ImportRow {
  id: string; workspaceId: string; accountId: string; periodStart: Date; periodEnd: Date; fileHash: string; schemaVersion: string;
  status: 'DRY_RUN' | 'COMMITTED' | 'REJECTED'; importedAt: Date; importedById: string | null;
}

export interface GrowthRepo {
  /** The workspace's Coupang Partners commerce account (created on first use; status UNVERIFIED until checked). */
  partnersAccount(workspaceId: string): Promise<string>;
  revenue(workspaceId: string, externalEventIds?: string[]): Promise<RevenueRow[]>;
  /** Appends all rows or none. A (account, key, revision) clash = someone else synced concurrently → CONFLICT. */
  appendRevenue(rows: Omit<RevenueRow, 'id' | 'createdAt'>[]): Promise<void>;
  clicks(workspaceId: string): Promise<ClickRow[]>;
  /** false when the eventId was already recorded (beacon retries are idempotent). */
  addClick(row: Omit<ClickRow, 'id' | 'createdAt'>, destinationId: string | null): Promise<boolean>;
  snapshots(workspaceId: string, o?: { postIds?: string[]; partnersClicks?: boolean }): Promise<SnapshotRow[]>;
  addSnapshot(row: Omit<SnapshotRow, 'id' | 'createdAt'>): Promise<SnapshotRow>;
  updateSnapshot(workspaceId: string, id: string, metrics: Record<string, unknown>): Promise<void>;
  imports(workspaceId: string): Promise<ImportRow[]>;
  addImport(row: Omit<ImportRow, 'id'>): Promise<ImportRow>;
  /** Durable mode: a destinations row (kind LANDING) for a landing page, needed by click_events.destination_id. */
  landingDestination(workspaceId: string, handle: string): Promise<string | null>;
}

const conflict = () => new DomainError('CONFLICT', 'Another report sync wrote the same lines; retry', [], 'CONCURRENT_SYNC');

export class MemoryGrowthRepo implements GrowthRepo {
  private rev: RevenueRow[] = [];
  private clk: ClickRow[] = [];
  private snaps = new Map<string, SnapshotRow>();
  private imps: ImportRow[] = [];
  constructor(private readonly now: () => Date) {}
  async partnersAccount(workspaceId: string) { return `acct_partners_${workspaceId}`; }
  async revenue(workspaceId: string, keys?: string[]) {
    const k = keys ? new Set(keys) : null;
    return this.rev.filter((r) => r.workspaceId === workspaceId && (!k || k.has(r.externalEventId))).map((r) => structuredClone(r));
  }
  async appendRevenue(rows: Omit<RevenueRow, 'id' | 'createdAt'>[]) {
    for (const r of rows) if (this.rev.some((x) => x.accountId === r.accountId && x.externalEventId === r.externalEventId && x.revision === r.revision)) throw conflict();
    for (const r of rows) this.rev.push({ ...structuredClone(r), id: randomUUID(), createdAt: this.now() });
  }
  async clicks(workspaceId: string) { return this.clk.filter((c) => c.workspaceId === workspaceId).map((c) => ({ ...c })); }
  async addClick(row: Omit<ClickRow, 'id' | 'createdAt'>) {
    if (this.clk.some((c) => c.workspaceId === row.workspaceId && c.eventId === row.eventId)) return false;
    this.clk.push({ ...row, id: randomUUID(), createdAt: this.now() });
    return true;
  }
  async snapshots(workspaceId: string, o: { postIds?: string[]; partnersClicks?: boolean } = {}) {
    return [...this.snaps.values()].filter((s) => s.workspaceId === workspaceId
      && (o.postIds ? !!s.postId && o.postIds.includes(s.postId) : true)
      && (o.partnersClicks ? s.postId === null && s.metrics.kind === 'PARTNERS_CLICKS' : true)).map((s) => structuredClone(s));
  }
  async addSnapshot(row: Omit<SnapshotRow, 'id' | 'createdAt'>) {
    if (row.postId && [...this.snaps.values()].some((s) => s.postId === row.postId && s.sampledAt.getTime() === row.sampledAt.getTime())) {
      throw Object.assign(new Error('duplicate snapshot'), { duplicate: true });
    }
    const s = { ...structuredClone(row), id: randomUUID(), createdAt: this.now() };
    this.snaps.set(s.id, s);
    return structuredClone(s);
  }
  async updateSnapshot(workspaceId: string, id: string, metrics: Record<string, unknown>) {
    const s = this.snaps.get(id);
    if (s && s.workspaceId === workspaceId) s.metrics = structuredClone(metrics);
  }
  async imports(workspaceId: string) { return this.imps.filter((i) => i.workspaceId === workspaceId).map((i) => ({ ...i })); }
  async addImport(row: Omit<ImportRow, 'id'>) { const r = { ...row, id: randomUUID() }; this.imps.push(r); return { ...r }; }
  async landingDestination() { return null; }
}

export class PrismaGrowthRepo implements GrowthRepo {
  constructor(private readonly db: PrismaClient) {}
  async partnersAccount(workspaceId: string) {
    const found = await this.db.commerceAccount.findFirst({ where: { workspaceId, provider: 'COUPANG_PARTNERS', accountRef: 'default' } });
    if (found) return found.id;
    try {
      return (await this.db.commerceAccount.create({ data: { workspaceId, provider: 'COUPANG_PARTNERS', accountRef: 'default', permissions: [], status: 'UNVERIFIED' } })).id;
    } catch {
      return (await this.db.commerceAccount.findFirstOrThrow({ where: { workspaceId, provider: 'COUPANG_PARTNERS', accountRef: 'default' } })).id;
    }
  }
  async revenue(workspaceId: string, keys?: string[]) {
    if (!isUuid(workspaceId)) return [];
    const rows = await this.db.revenueEvent.findMany({ where: { workspaceId, ...(keys ? { externalEventId: { in: keys } } : {}) }, orderBy: [{ externalEventId: 'asc' }, { revision: 'asc' }] });
    return rows.map((r) => ({
      id: r.id, workspaceId: r.workspaceId, accountId: r.accountId, externalEventId: r.externalEventId, revision: r.revision, type: r.type as RevenueRow['type'],
      amountMinor: Number(r.amountMinor), currency: 'KRW' as const, eventDate: r.eventDate, status: r.status, provenance: r.provenance as unknown as RevenueProvenance,
      reportImportId: r.reportImportId, trackingLinkId: r.trackingLinkId, attributionLevel: r.attributionLevel, createdAt: r.createdAt,
    }));
  }
  async appendRevenue(rows: Omit<RevenueRow, 'id' | 'createdAt'>[]) {
    if (!rows.length) return;
    try {
      await this.db.$transaction(rows.map((r) => this.db.revenueEvent.create({ data: {
        workspaceId: r.workspaceId, accountId: r.accountId, externalEventId: r.externalEventId, revision: r.revision, type: r.type, amountMinor: BigInt(r.amountMinor),
        currency: r.currency, eventDate: r.eventDate, status: r.status, provenance: r.provenance as unknown as Prisma.InputJsonValue, reportImportId: r.reportImportId,
        trackingLinkId: r.trackingLinkId, attributionLevel: r.attributionLevel,
      } })));
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict();
      throw e;
    }
  }
  async clicks(workspaceId: string) {
    if (!isUuid(workspaceId)) return [];
    const rows = await this.db.clickEvent.findMany({ where: { workspaceId } });
    return rows.map((r) => ({ id: r.id, workspaceId: r.workspaceId, eventId: r.eventId, occurredAt: r.occurredAt, attributionMethod: r.attributionMethod, consentScope: r.consentScope as ClickRow['consentScope'], trackingLinkId: r.trackingLinkId, srcPlatform: r.srcPlatform, landingPageId: r.landingPageId, createdAt: r.createdAt }));
  }
  async addClick(row: Omit<ClickRow, 'id' | 'createdAt'>, destinationId: string | null) {
    if (!destinationId) return false; // click_events.destination_id is required; the landing page always has one in durable mode
    try {
      await this.db.clickEvent.create({ data: { workspaceId: row.workspaceId, eventId: row.eventId, occurredAt: row.occurredAt, attributionMethod: row.attributionMethod, consentScope: row.consentScope, trackingLinkId: row.trackingLinkId, srcPlatform: row.srcPlatform, landingPageId: row.landingPageId, destinationId } });
      return true;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return false;
      throw e;
    }
  }
  async snapshots(workspaceId: string, o: { postIds?: string[]; partnersClicks?: boolean } = {}) {
    if (!isUuid(workspaceId)) return [];
    const rows = await this.db.analyticsSnapshot.findMany({ where: { workspaceId, ...(o.postIds ? { postId: { in: o.postIds } } : {}), ...(o.partnersClicks ? { postId: null, publishJobId: null } : {}) }, orderBy: { sampledAt: 'asc' } });
    return rows.map((r) => ({ id: r.id, workspaceId: r.workspaceId, postId: r.postId, sampledAt: r.sampledAt, source: r.source, metrics: (r.metricsJson ?? {}) as Record<string, unknown>, createdAt: r.createdAt }))
      .filter((s) => !o.partnersClicks || s.metrics.kind === 'PARTNERS_CLICKS');
  }
  async addSnapshot(row: Omit<SnapshotRow, 'id' | 'createdAt'>) {
    try {
      const r = await this.db.analyticsSnapshot.create({ data: { workspaceId: row.workspaceId, postId: row.postId, sampledAt: row.sampledAt, source: row.source, metricsJson: row.metrics as Prisma.InputJsonValue } });
      return { ...row, id: r.id, createdAt: r.createdAt };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Object.assign(new Error('duplicate snapshot'), { duplicate: true });
      throw e;
    }
  }
  async updateSnapshot(workspaceId: string, id: string, metrics: Record<string, unknown>) {
    await this.db.analyticsSnapshot.updateMany({ where: { workspaceId, id }, data: { metricsJson: metrics as Prisma.InputJsonValue } });
  }
  async imports(workspaceId: string) {
    if (!isUuid(workspaceId)) return [];
    return (await this.db.commerceReportImport.findMany({ where: { workspaceId }, orderBy: { importedAt: 'asc' } })).map((r) => ({ ...r }));
  }
  async addImport(row: Omit<ImportRow, 'id'>) {
    return { ...(await this.db.commerceReportImport.create({ data: { ...row, importedById: row.importedById && isUuid(row.importedById) ? row.importedById : null } })) };
  }
  async landingDestination(workspaceId: string, handle: string) {
    const d = await this.db.destination.create({ data: { workspaceId, kind: 'LANDING', url: `/l/${handle}`, policyVersion: 'landing-v1' } });
    return d.id;
  }
}

const REPOS = new WeakMap<PlatformContext, GrowthRepo>();
export function growthRepo(ctx: PlatformContext): GrowthRepo {
  let r = REPOS.get(ctx);
  if (!r) { r = ctx.db ? new PrismaGrowthRepo(ctx.db) : new MemoryGrowthRepo(ctx.now); REPOS.set(ctx, r); }
  return r;
}
