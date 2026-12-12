import { DomainError } from '@acs/contracts';
import type { Actor } from '@acs/orchestrator';
import type { PlatformContext } from '../context';
import { type PlatformFlags, landingPublic } from '../flags';
import type { LandingItem, LandingPage, TrackingLink } from '../store/platform-store';
import { projectInfo } from './projects-info';
import { growthRepo } from './repo';
import { syncLandingItems } from './tracking';

/**
 * Profile-link landing page `/l/{handle}` (§5.11, §11-D2 as decided).
 *  - Public only when landingPublic(flags): the operator wants it AND its URL is registered as a Partners activity page
 *    (with the time a person checked). Otherwise the public API answers 404 as if it did not exist.
 *  - The page never redirects: the visitor clicks a card's plain link (rel="sponsored noopener") to the official partner URL.
 *    No auto redirect, no cloaking, the destination host is shown, disclosures on the page and on every card.
 *  - Analytics: a click beacon stores event id, card (tracking link), time and src platform only — no IP, no cookie, no
 *    user agent. Dwell time is recorded only when the visitor consented, and only as a coarse bucket.
 */
export const DISCLOSURE_VERSION = 'coupang-partners-v1';
export const PAGE_DISCLOSURE = '이 페이지는 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.';
const CARD_DISCLOSURE: Record<string, string> = {
  AFFILIATE: '쿠팡 파트너스 제휴 링크 · 구매 시 수수료를 받을 수 있습니다',
  OWN_PRODUCT: '광고 · 자사 상품 링크',
};
const cardDisclosure = (purpose: string) => CARD_DISCLOSURE[purpose] ?? '광고 · 제휴 링크';
export const HANDLE_RE = /^[a-z0-9][a-z0-9-]{2,29}$/;
const SRC: Record<string, TrackingLink['platform']> = { yt: 'YOUTUBE', ig: 'INSTAGRAM', tt: 'TIKTOK', ot: 'OTHER' };

export function landingBlockers(f: PlatformFlags): string[] {
  const out: string[] = [];
  if (!f.landing.enabled) out.push('LANDING_DISABLED');
  if (!f.landing.partnersActivityUrl) out.push('ACTIVITY_URL_MISSING');
  if (!f.landing.partnersActivityRegisteredAt) out.push('ACTIVITY_REGISTRATION_UNCHECKED');
  return out;
}

// ------------------------------------------------------------------ management (OPERATORS)

export async function getLanding(ctx: PlatformContext, actor: Actor) {
  const ws = actor.workspaceId;
  const flags = await ctx.flags(ws);
  const page = (await ctx.store.landingPages.find(ws))[0] ?? null;
  if (page) await syncLandingItems(ctx, ws);
  const fresh = page ? (await ctx.store.landingPages.get(ws, page.id))! : null;
  return {
    page: fresh && { id: fresh.id, handle: fresh.handle, title: fresh.title, publishedVersion: fresh.publishedVersion, disclosureTemplateVersion: fresh.disclosureTemplateVersion, verifiedAt: fresh.verifiedAt?.toISOString() ?? null, path: `/l/${fresh.handle}` },
    public: landingPublic(flags), blockers: landingBlockers(flags),
    activity: { url: flags.landing.partnersActivityUrl, registeredAt: flags.landing.partnersActivityRegisteredAt, enabled: flags.landing.enabled },
    disclosure: PAGE_DISCLOSURE,
    cards: fresh ? await cards(ctx, ws, fresh, { all: true }) : [],
  };
}

export async function putLanding(ctx: PlatformContext, actor: Actor, body: { handle?: unknown; title?: unknown }) {
  const ws = actor.workspaceId;
  const handle = String(body.handle ?? '').trim().toLowerCase();
  if (!HANDLE_RE.test(handle)) throw new DomainError('VALIDATION', 'handle: 3-30 of a-z, 0-9, -', [{ path: 'handle', message: '영문 소문자·숫자·하이픈 3~30자' }]);
  const title = String(body.title ?? '').trim().slice(0, 80) || '추천 상품';
  const page = (await ctx.store.landingPages.find(ws))[0];
  const taken = (await ctx.store.landingPages.findAnyWorkspace({ handle }))[0];
  if (taken && taken.id !== page?.id) throw new DomainError('CONFLICT', 'handle already in use', [{ path: 'handle', message: '이미 사용 중인 주소입니다' }], 'DUPLICATE');
  if (page) {
    // A new handle is a new URL: the Partners activity registration must be checked again (D2).
    if (page.handle !== handle) await ctx.setFlags(ws, { landing: { partnersActivityRegisteredAt: null } });
    await ctx.store.landingPages.update(ws, page.id, { handle, title, publishedVersion: page.publishedVersion + 1 });
  } else {
    const destinationId = await growthRepo(ctx).landingDestination(ws, handle);
    await ctx.store.landingPages.insert({ workspaceId: ws, handle, title, destinationId, disclosureTemplateVersion: DISCLOSURE_VERSION, publishedVersion: 1, verifiedAt: null });
  }
  return getLanding(ctx, actor);
}

/** Card order and visibility, by project (all platform items of a video move together). */
export async function putCards(ctx: PlatformContext, actor: Actor, body: { cards?: unknown }) {
  const ws = actor.workspaceId;
  const page = (await ctx.store.landingPages.find(ws))[0];
  if (!page) throw new DomainError('NOT_FOUND', 'Landing page not created');
  const list = Array.isArray(body.cards) ? body.cards as { projectId?: unknown; visible?: unknown; hiddenReason?: unknown }[] : null;
  if (!list) throw new DomainError('VALIDATION', 'cards: array', [{ path: 'cards', message: 'array' }]);
  const items = await ctx.store.landingItems.find(ws, { landingPageId: page.id });
  const links = new Map((await ctx.store.trackingLinks.find(ws, { id: items.map((i) => i.trackingLinkId) })).map((l) => [l.id, l]));
  for (const [idx, c] of list.entries()) {
    const pid = String(c.projectId ?? '');
    const mine = items.filter((i) => links.get(i.trackingLinkId)?.projectId === pid);
    if (!mine.length) throw new DomainError('VALIDATION', `cards.${idx}: unknown card`, [{ path: `cards.${idx}.projectId`, message: 'unknown card' }]);
    const visible = c.visible !== false;
    for (const i of mine) await ctx.store.landingItems.update(ws, i.id, { position: idx, visible, hiddenReason: visible ? null : String(c.hiddenReason ?? '운영자 숨김').slice(0, 200) });
  }
  await ctx.store.landingPages.update(ws, page.id, { publishedVersion: page.publishedVersion + 1 });
  return getLanding(ctx, actor);
}

interface Card {
  id: string; projectId: string; title: string; productName: string | null; disclosure: string; position: number; visible: boolean; hiddenReason: string | null;
  /** Item chosen for the visitor's platform; its official URL is the plain link target. null href = not purchasable now. */
  itemId: string; href: string | null; host: string | null; available: boolean; unavailableReason: string | null;
  links: { itemId: string; trackingLinkId: string; platform: string; subId: string | null; status: string; officialUrl: string }[];
}

async function cards(ctx: PlatformContext, ws: string, page: LandingPage, o: { all: boolean; src?: TrackingLink['platform'] | null }): Promise<Card[]> {
  const items = await ctx.store.landingItems.find(ws, { landingPageId: page.id });
  const links = new Map((await ctx.store.trackingLinks.find(ws, { id: items.map((i) => i.trackingLinkId) })).map((l) => [l.id, l]));
  const byProject = new Map<string, { item: LandingItem; link: TrackingLink }[]>();
  for (const item of items) {
    const link = links.get(item.trackingLinkId);
    if (!link) continue;
    byProject.set(link.projectId, [...(byProject.get(link.projectId) ?? []), { item, link }]);
  }
  const info = await projectInfo(ctx, ws, [...byProject.keys()]);
  const out: Card[] = [];
  for (const [projectId, group] of byProject) {
    const live = group.filter((g) => g.link.status !== 'DISABLED');
    if (!live.length && !o.all) continue; // approval voided: the video is not on the public page
    const pick = (o.src && live.find((g) => g.link.platform === o.src)) || live.find((g) => g.link.platform === 'OTHER') || live[0] || group[0]!;
    const usable = pick.link.status === 'ACTIVE' && !!pick.link.officialUrl;
    const visible = group.every((g) => g.item.visible);
    if (!visible && !o.all) continue;
    const p = info.get(projectId);
    out.push({
      id: pick.item.id, projectId, title: p?.title ?? '상품', productName: p?.productName ?? null, disclosure: cardDisclosure(p?.purpose ?? ''),
      position: Math.min(...group.map((g) => g.item.position)), visible, hiddenReason: group.find((g) => g.item.hiddenReason)?.item.hiddenReason ?? null,
      itemId: pick.item.id, href: usable ? pick.link.officialUrl : null, host: usable ? new URL(pick.link.officialUrl).host : null, available: usable,
      unavailableReason: usable ? null : pick.link.status === 'SOLD_OUT' ? '품절' : pick.link.status === 'EXPIRED' ? '판매 종료' : pick.link.status === 'DISABLED' ? '승인 무효' : '링크 준비 중',
      links: o.all ? group.map((g) => ({ itemId: g.item.id, trackingLinkId: g.link.id, platform: g.link.platform, subId: g.link.subId, status: g.link.status, officialUrl: g.link.officialUrl })) : [],
    });
  }
  out.sort((a, b) => a.position - b.position);
  // Public view: links not ready yet (no official URL) are left out instead of showing a dead card.
  return o.all ? out : out.filter((c) => c.available || c.unavailableReason === '품절' || c.unavailableReason === '판매 종료');
}

// ------------------------------------------------------------------ public

async function publicPage(ctx: PlatformContext, handle: string): Promise<{ page: LandingPage; flags: PlatformFlags }> {
  const h = String(handle ?? '').toLowerCase();
  const page = HANDLE_RE.test(h) ? (await ctx.store.landingPages.findAnyWorkspace({ handle: h }))[0] : undefined;
  if (!page) throw new DomainError('NOT_FOUND', 'Not found');
  const flags = await ctx.flags(page.workspaceId);
  if (!landingPublic(flags)) throw new DomainError('NOT_FOUND', 'Not found');
  return { page, flags };
}

export async function publicLanding(ctx: PlatformContext, handle: string, src: unknown) {
  const { page } = await publicPage(ctx, handle);
  const platform = typeof src === 'string' ? SRC[src] ?? null : null;
  const list = await cards(ctx, page.workspaceId, page, { all: false, src: platform });
  return {
    handle: page.handle, title: page.title, disclosure: PAGE_DISCLOSURE, disclosureTemplateVersion: page.disclosureTemplateVersion, version: page.publishedVersion,
    analytics: { clicks: 'minimal', dwell: 'consent' },
    cards: list.map((c) => ({ id: c.itemId, title: c.title, productName: c.productName, disclosure: c.disclosure, href: c.href, host: c.host, available: c.available, unavailableReason: c.unavailableReason })),
  };
}

// Per-handle rate limit (no per-visitor key: we do not keep IPs). Generous for a single-operator site.
const WINDOW_MS = 10_000, MAX_PER_WINDOW = 200;
const buckets = new Map<string, { at: number; n: number }>();
const DWELL_BUCKETS: [number, string][] = [[10_000, 'lt10s'], [30_000, '10to30s'], [60_000, '30to60s'], [Infinity, 'gt60s']];
const EVENT_ID_RE = /^[A-Za-z0-9-]{8,64}$/;

/** POST /v1/public/landing/:handle/events — { type: 'click'|'dwell', eventId, itemId?, src?, consent, dwellMs? }. */
export async function recordEvent(ctx: PlatformContext, handle: string, body: Record<string, unknown>): Promise<{ recorded: boolean }> {
  const { page } = await publicPage(ctx, handle);
  const now = ctx.now().getTime();
  const b = buckets.get(page.id);
  if (b && now - b.at < WINDOW_MS) { if (++b.n > MAX_PER_WINDOW) throw new DomainError('BUDGET', '요청이 너무 많습니다', [], 'RATE_LIMITED'); } else buckets.set(page.id, { at: now, n: 1 });
  const type = body.type;
  if (type !== 'click' && type !== 'dwell') throw new DomainError('VALIDATION', 'type: click or dwell', [{ path: 'type', message: 'click or dwell' }]);
  const eventId = String(body.eventId ?? '');
  if (!EVENT_ID_RE.test(eventId)) throw new DomainError('VALIDATION', 'eventId', [{ path: 'eventId', message: '8-64 of A-Z, a-z, 0-9, -' }]);
  const consent = body.consent === true;
  const src = typeof body.src === 'string' && SRC[body.src] ? body.src : null;
  const ws = page.workspaceId;
  let trackingLinkId: string | null = null;
  if (type === 'click') {
    const item = typeof body.itemId === 'string' ? await ctx.store.landingItems.get(ws, body.itemId) : undefined;
    if (!item || item.landingPageId !== page.id) throw new DomainError('VALIDATION', 'itemId', [{ path: 'itemId', message: 'unknown card' }]);
    trackingLinkId = item.trackingLinkId;
  } else if (!consent) {
    throw new DomainError('VALIDATION', 'dwell needs consent', [{ path: 'consent', message: '체류 시간은 동의한 경우에만 기록합니다' }], 'CONSENT_REQUIRED');
  }
  const dwellMs = Number(body.dwellMs);
  const method = type === 'click' ? 'LANDING_CLICK' : `DWELL:${DWELL_BUCKETS.find(([max]) => (Number.isFinite(dwellMs) ? dwellMs : 0) < max)![1]}`;
  const recorded = await growthRepo(ctx).addClick({
    workspaceId: ws, eventId, occurredAt: ctx.now(), attributionMethod: method, consentScope: consent ? 'ANALYTICS' : 'NONE', trackingLinkId, srcPlatform: src, landingPageId: page.id,
  }, page.destinationId);
  return { recorded };
}
