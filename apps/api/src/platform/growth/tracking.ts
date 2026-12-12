import { DomainError } from '@acs/contracts';
import type { Actor } from '@acs/orchestrator';
import type { PlatformContext } from '../context';
import type { PlatformEventMap } from '../events';
import { POST_PLATFORM, workspaceChannels } from '../posts/posts.core';
import type { TrackingLink } from '../store/platform-store';
import { DEFAULT_PLACEMENTS, type LinkPlatform, PLACEMENT_RE, uniqueSubId } from './subid';

/**
 * Tracking links (§5.11, §8.3): one per video × platform × placement, issued when a render is approved and disabled when
 * the approval is voided. Issuing is idempotent: the same approval (or a re-approval) never creates a second link for the
 * same video × platform × placement — it re-activates and re-binds the existing one, keeping its subId.
 */
export const LINK_STATUSES = ['ACTIVE', 'EXPIRED', 'DISABLED', 'SOLD_OUT'] as const;

export async function issueForApproval(ctx: PlatformContext, e: PlatformEventMap['approval.granted']): Promise<TrackingLink[]> {
  const ws = e.actor.workspaceId;
  const insp = await ctx.studio.inspect(e.actor, e.projectId);
  // Only videos that sell something get purchase links (entertainment videos have no product).
  if (!insp.project.request.input.productVersionId) return [];
  const approval = insp.approvals.find((a) => a.id === e.approvalId);
  if (!approval || approval.revokedAt) return [];
  const channels = await workspaceChannels(ctx, e.actor);
  const platforms = [...new Set(e.channelIds.map((id) => channels.find((c) => c.id === id)).filter((c) => !!c).map((c) => POST_PLATFORM[c!.platform]))];
  const out: TrackingLink[] = [];
  for (const platform of platforms) {
    for (const placement of DEFAULT_PLACEMENTS[platform]) out.push(await issueOne(ctx, ws, { projectId: e.projectId, platform, placement, approvalId: e.approvalId }));
  }
  await syncLandingItems(ctx, ws);
  return out;
}

/** Issue (or re-activate) one link. Also used for hand-issued placements (POST /v1/tracking-links). */
export async function issueOne(ctx: PlatformContext, ws: string, input: { projectId: string; platform: LinkPlatform; placement: string; approvalId: string | null }): Promise<TrackingLink> {
  if (!PLACEMENT_RE.test(input.placement)) throw new DomainError('VALIDATION', 'placement: 1-8 lowercase letters or digits', [{ path: 'placement', message: '1-8 lowercase letters or digits' }]);
  const existing = await ctx.store.trackingLinks.findOne(ws, { projectId: input.projectId, platform: input.platform, placement: input.placement });
  if (existing) {
    const patch: Partial<TrackingLink> = {};
    if (input.approvalId && existing.approvalId !== input.approvalId) patch.approvalId = input.approvalId;
    if (existing.status === 'DISABLED' && input.approvalId) patch.status = 'ACTIVE';
    return Object.keys(patch).length ? ctx.store.trackingLinks.update(ws, existing.id, patch) : existing;
  }
  const flags = await ctx.flags(ws);
  const subId = flags.partners.subIdAttribution
    ? await uniqueSubId(async (s) => ctx.store.trackingLinks.findOne(ws, { subId: s }), input.projectId, input.platform, input.placement)
    : null;
  try {
    return await ctx.store.trackingLinks.insert({
      workspaceId: ws, projectId: input.projectId, platform: input.platform, placement: input.placement, subId,
      affiliateLinkId: null, destinationId: null, campaignId: null, officialUrl: '', status: 'ACTIVE', issuedAt: ctx.now(), approvalId: input.approvalId,
    });
  } catch (err) {
    // Two handlers raced on the same approval: the other insert won, return its row.
    const again = await ctx.store.trackingLinks.findOne(ws, { projectId: input.projectId, platform: input.platform, placement: input.placement });
    if (again) return again;
    throw err;
  }
}

/** The approval was voided: every live link of the project stops (DISABLED). Sold-out/expired keep their status. */
export async function deactivateForProject(ctx: PlatformContext, e: PlatformEventMap['approval.revoked']): Promise<TrackingLink[]> {
  const ws = e.actor.workspaceId;
  const live = await ctx.store.trackingLinks.find(ws, { projectId: e.projectId, status: 'ACTIVE' });
  const out: TrackingLink[] = [];
  for (const l of live) out.push(await ctx.store.trackingLinks.update(ws, l.id, { status: 'DISABLED' }));
  if (out.length) await bumpLanding(ctx, ws);
  return out;
}

/** Operator edits: official link (made on the Partners site with this subId, or via the deeplink endpoint) and status. */
export async function updateLink(ctx: PlatformContext, actor: Actor, id: string, body: { officialUrl?: unknown; status?: unknown }): Promise<TrackingLink> {
  const ws = actor.workspaceId;
  const link = await ctx.store.trackingLinks.get(ws, id);
  if (!link) throw new DomainError('NOT_FOUND', 'Not found');
  const patch: Partial<TrackingLink> = {};
  if (body.officialUrl !== undefined) patch.officialUrl = checkOfficialUrl(body.officialUrl);
  if (body.status !== undefined) {
    const s = String(body.status);
    if (!(['ACTIVE', 'EXPIRED', 'SOLD_OUT'] as string[]).includes(s)) throw new DomainError('VALIDATION', 'status: ACTIVE, EXPIRED or SOLD_OUT', [{ path: 'status', message: 'ACTIVE, EXPIRED or SOLD_OUT' }]);
    // A link disabled by a voided approval comes back only with a new approval.
    if (s === 'ACTIVE' && link.status === 'DISABLED') throw new DomainError('CONFLICT', 'Link was disabled because the approval was voided; approve the video again', [], 'APPROVAL_REQUIRED');
    patch.status = s as TrackingLink['status'];
  }
  const next = Object.keys(patch).length ? await ctx.store.trackingLinks.update(ws, id, patch) : link;
  if (patch.status || patch.officialUrl !== undefined) await bumpLanding(ctx, ws);
  return next;
}

export function checkOfficialUrl(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return '';
  let u: URL;
  try { u = new URL(s); } catch { throw new DomainError('VALIDATION', 'officialUrl: invalid URL', [{ path: 'officialUrl', message: 'invalid URL' }]); }
  if (u.protocol !== 'https:' || s.length > 2000) throw new DomainError('VALIDATION', 'officialUrl: https URL up to 2000 characters', [{ path: 'officialUrl', message: 'https URL up to 2000 characters' }]);
  return u.toString();
}

// ------------------------------------------------------------------ landing items

/** Every ACTIVE `profile` link of the workspace has a card item on the landing page (newest first). */
export async function syncLandingItems(ctx: PlatformContext, ws: string): Promise<void> {
  const page = (await ctx.store.landingPages.find(ws))[0];
  if (!page) return;
  const items = await ctx.store.landingItems.find(ws, { landingPageId: page.id });
  const all = await ctx.store.trackingLinks.find(ws, { placement: 'profile' }, { orderBy: 'issuedAt' });
  const projectOf = new Map(all.map((l) => [l.id, l.projectId]));
  const placed = items.map((i) => ({ item: i, projectId: projectOf.get(i.trackingLinkId) }));
  const have = new Set(items.map((i) => i.trackingLinkId));
  const missing = all.filter((l) => l.status !== 'DISABLED' && !have.has(l.id));
  if (!missing.length) return;
  let min = items.length ? Math.min(...items.map((i) => i.position)) : 0;
  for (const l of missing) {
    // A project already on the page keeps its slot and visibility; a new project goes on top.
    const sibling = placed.find((p) => p.projectId === l.projectId)?.item;
    try {
      const row = await ctx.store.landingItems.insert({
        workspaceId: ws, landingPageId: page.id, trackingLinkId: l.id, position: sibling ? sibling.position : --min,
        visible: sibling ? sibling.visible : true, hiddenReason: sibling?.hiddenReason ?? null,
      });
      placed.push({ item: row, projectId: l.projectId });
    } catch { /* inserted concurrently */ }
  }
  await ctx.store.landingPages.update(ws, page.id, { publishedVersion: page.publishedVersion + 1 });
}

async function bumpLanding(ctx: PlatformContext, ws: string): Promise<void> {
  const page = (await ctx.store.landingPages.find(ws))[0];
  if (page) await ctx.store.landingPages.update(ws, page.id, { publishedVersion: page.publishedVersion + 1 });
}
