import { randomUUID } from 'node:crypto';
import { DomainError } from '@acs/contracts';
import type { Actor, Channel } from '@acs/orchestrator';
import { type PlatformContext, fail, oneOf, optDate, str } from '../context';
import { notify } from '../notifications/notify';
import { POST_PLATFORM } from '../posts/posts.core';
import type { Post } from '../store/platform-store';
import { parseHttpUrl } from './platform-urls';

/**
 * Channels (W10, platform web §5.10, §8.1). The Studio keeps the runtime fields (platform, enabled, publishMode, displayName)
 * that approval and publishing need. The connection fields (status, token expiry, profile link, test upload, link policy)
 * live in the `channels` table in durable mode and in a process map in memory mode (lost on restart, like the in-memory Studio).
 *
 * D2 link policy (as decided): our landing page may be the profile link only; no automatic redirect, no cloaking; the
 * affiliate disclosure is shown. The per-channel checklist records that a person checked those three on the platform.
 */
export type ChannelStatus = 'CONNECTED' | 'MOCK_CONNECTED' | 'MANUAL' | 'DISCONNECTED' | 'EXPIRED' | 'INSUFFICIENT_SCOPE';
export interface LinkPolicy { profileLinkOnly: boolean; noRedirectOrCloaking: boolean; disclosureShown: boolean; note: string | null; checkedAt: string | null; checkedBy: string | null }
interface Extra {
  status: string; scopes: string[]; tokenExpiresAt: Date | null; profileUrl: string | null; profileLinkVerifiedAt: Date | null;
  testUploadVerifiedAt: Date | null; lastPublishedAt: Date | null; linkPolicyJson: unknown; createdAt: Date;
}
export interface ChannelRow extends Extra { id: string; workspaceId: string; platform: Post['platform']; runtimePlatform: Channel['platform']; enabled: boolean; publishMode: 'API' | 'MANUAL'; displayName: string | null }

const RUNTIME: Record<Post['platform'], Channel['platform']> = { YOUTUBE: 'YOUTUBE_SHORTS', INSTAGRAM: 'INSTAGRAM_REELS', TIKTOK: 'TIKTOK', OTHER: 'OTHER' };
/** TikTok and other platforms have no API publishing in this phase: they are manual channels. */
export const API_PLATFORMS: Post['platform'][] = ['YOUTUBE', 'INSTAGRAM'];
export const MANUAL_PLATFORMS: Post['platform'][] = ['TIKTOK', 'OTHER'];
export const TOKEN_WARN_DAYS = 7;

const extras = new WeakMap<PlatformContext, Map<string, Extra>>();
const memExtras = (ctx: PlatformContext) => { let m = extras.get(ctx); if (!m) extras.set(ctx, (m = new Map())); return m; };
const defaultExtra = (ch: Channel): Extra => ({
  status: (ch.publishMode ?? 'API') === 'MANUAL' ? 'MANUAL' : ch.enabled ? 'MOCK_CONNECTED' : 'DISCONNECTED',
  scopes: [], tokenExpiresAt: null, profileUrl: null, profileLinkVerifiedAt: null, testUploadVerifiedAt: null, lastPublishedAt: null, linkPolicyJson: null, createdAt: new Date(0),
});

export async function listChannels(ctx: PlatformContext, workspaceId: string): Promise<ChannelRow[]> {
  if (ctx.db) {
    const rows = await ctx.db.channel.findMany({ where: { workspaceId }, orderBy: { createdAt: 'asc' } });
    return rows.map((c) => ({
      id: c.id, workspaceId, platform: c.platform as Post['platform'], runtimePlatform: RUNTIME[c.platform as Post['platform']], enabled: c.enabled,
      publishMode: c.publishMode, displayName: c.displayName, status: c.status, scopes: c.scopes, tokenExpiresAt: c.tokenExpiresAt, profileUrl: c.profileUrl,
      profileLinkVerifiedAt: c.profileLinkVerifiedAt, testUploadVerifiedAt: c.testUploadVerifiedAt, lastPublishedAt: c.lastPublishedAt, linkPolicyJson: c.linkPolicyJson, createdAt: c.createdAt,
    }));
  }
  const m = memExtras(ctx);
  return [...ctx.studio.store.channels.values()].filter((c) => c.workspaceId === workspaceId).map((c) => ({
    ...(m.get(c.id) ?? defaultExtra(c)), id: c.id, workspaceId, platform: POST_PLATFORM[c.platform], runtimePlatform: c.platform, enabled: c.enabled,
    publishMode: c.publishMode ?? 'API', displayName: c.displayName ?? null,
  }));
}

export async function getChannel(ctx: PlatformContext, workspaceId: string, id: string): Promise<ChannelRow> {
  const ch = (await listChannels(ctx, workspaceId)).find((c) => c.id === id);
  if (!ch) throw new DomainError('NOT_FOUND', 'Channel not found');
  return ch;
}

type Patch = Partial<Omit<ChannelRow, 'id' | 'workspaceId' | 'platform' | 'runtimePlatform' | 'createdAt'>>;
async function patchChannel(ctx: PlatformContext, workspaceId: string, id: string, patch: Patch): Promise<ChannelRow> {
  const cur = await getChannel(ctx, workspaceId, id);
  if (ctx.db) {
    await ctx.db.channel.update({
      where: { workspaceId_id: { workspaceId, id } },
      data: {
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}), ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}), ...(patch.scopes !== undefined ? { scopes: patch.scopes } : {}),
        ...(patch.tokenExpiresAt !== undefined ? { tokenExpiresAt: patch.tokenExpiresAt } : {}), ...(patch.profileUrl !== undefined ? { profileUrl: patch.profileUrl } : {}),
        ...(patch.profileLinkVerifiedAt !== undefined ? { profileLinkVerifiedAt: patch.profileLinkVerifiedAt } : {}),
        ...(patch.testUploadVerifiedAt !== undefined ? { testUploadVerifiedAt: patch.testUploadVerifiedAt } : {}),
        ...(patch.lastPublishedAt !== undefined ? { lastPublishedAt: patch.lastPublishedAt } : {}),
        ...(patch.linkPolicyJson !== undefined ? { linkPolicyJson: patch.linkPolicyJson as never } : {}),
      },
    });
  } else {
    const rt = ctx.studio.store.channels.get(id)!;
    if (patch.enabled !== undefined) rt.enabled = patch.enabled;
    if (patch.displayName !== undefined) rt.displayName = patch.displayName ?? undefined;
    const { enabled: _e, displayName: _d, publishMode: _p, ...rest } = patch;
    const m = memExtras(ctx);
    m.set(id, { ...(m.get(id) ?? defaultExtra(rt)), ...rest });
  }
  return { ...cur, ...patch };
}

/** Last successful API publish on the channel (shown on the channel card). */
export const markPublished = (ctx: PlatformContext, workspaceId: string, id: string): Promise<ChannelRow> => patchChannel(ctx, workspaceId, id, { lastPublishedAt: ctx.now() });

async function createChannel(ctx: PlatformContext, actor: Actor, c: {
  platform: Post['platform']; publishMode: 'API' | 'MANUAL'; displayName: string; status: ChannelStatus; scopes: string[]; tokenExpiresAt: Date | null; profileUrl: string | null;
}): Promise<ChannelRow> {
  const id = randomUUID();
  if (ctx.db) {
    await ctx.db.channel.create({
      data: {
        id, workspaceId: actor.workspaceId, platform: c.platform, externalChannelId: `${c.publishMode === 'MANUAL' ? 'manual' : 'mock'}:${id}`, displayName: c.displayName,
        enabled: true, publishMode: c.publishMode, status: c.status, scopes: c.scopes, tokenExpiresAt: c.tokenExpiresAt, profileUrl: c.profileUrl,
      },
    });
  } else {
    ctx.studio.store.channels.set(id, { id, workspaceId: actor.workspaceId, platform: RUNTIME[c.platform], enabled: true, publishMode: c.publishMode, displayName: c.displayName });
    memExtras(ctx).set(id, { status: c.status, scopes: c.scopes, tokenExpiresAt: c.tokenExpiresAt, profileUrl: c.profileUrl, profileLinkVerifiedAt: null, testUploadVerifiedAt: null, lastPublishedAt: null, linkPolicyJson: null, createdAt: ctx.now() });
  }
  return getChannel(ctx, actor.workspaceId, id);
}

/** POST /v1/channels/manual — TikTok / other: a person posts the approved file and registers the link. */
export function addManualChannel(ctx: PlatformContext, actor: Actor, body: Record<string, unknown>): Promise<ChannelRow> {
  const platform = oneOf(body.platform, MANUAL_PLATFORMS, 'platform');
  const displayName = str(body.displayName, 'displayName', 80);
  const profileUrl = body.profileUrl ? parseHttpUrl(body.profileUrl, 'profileUrl').toString() : null;
  return createChannel(ctx, actor, { platform, publishMode: 'MANUAL', displayName, status: 'MANUAL', scopes: [], tokenExpiresAt: null, profileUrl });
}

/**
 * POST /v1/channels/connect — YouTube / Instagram. Real OAuth is not implemented in this phase; with the mock adapter a
 * mock connection is recorded (no network). Otherwise refused with a clear reason.
 */
export async function connectApiChannel(ctx: PlatformContext, actor: Actor, body: Record<string, unknown>): Promise<ChannelRow> {
  const platform = oneOf(body.platform, API_PLATFORMS, 'platform');
  const displayName = str(body.displayName, 'displayName', 80);
  const adapter = (await ctx.flags(actor.workspaceId)).publishing.adapter;
  if (adapter !== 'mock') throw new DomainError('EXTERNAL_CALL_BLOCKED', 'OAuth connection is not available in this phase (publishing adapter is not mock)', [], 'OAUTH_NOT_AVAILABLE');
  const tokenExpiresAt = optDate(body.tokenExpiresAt, 'tokenExpiresAt') ?? new Date(ctx.now().getTime() + 60 * 86_400_000);
  const scopes = platform === 'YOUTUBE' ? ['youtube.upload', 'youtube.readonly'] : ['instagram_content_publish', 'instagram_basic'];
  const profileUrl = body.profileUrl ? parseHttpUrl(body.profileUrl, 'profileUrl').toString() : null;
  return createChannel(ctx, actor, { platform, publishMode: 'API', displayName, status: 'MOCK_CONNECTED', scopes, tokenExpiresAt, profileUrl });
}

export function disconnectChannel(ctx: PlatformContext, actor: Actor, id: string): Promise<ChannelRow> {
  return patchChannel(ctx, actor.workspaceId, id, { enabled: false, status: 'DISCONNECTED' });
}

export async function updateChannel(ctx: PlatformContext, actor: Actor, id: string, body: Record<string, unknown>): Promise<ChannelRow> {
  const cur = await getChannel(ctx, actor.workspaceId, id);
  const patch: Patch = {};
  if (body.displayName !== undefined) patch.displayName = str(body.displayName, 'displayName', 80);
  if (body.profileUrl !== undefined) {
    const next = body.profileUrl ? parseHttpUrl(body.profileUrl, 'profileUrl').toString() : null;
    if (next !== cur.profileUrl) { patch.profileUrl = next; patch.profileLinkVerifiedAt = null; } // a new link needs a new check
  }
  return patchChannel(ctx, actor.workspaceId, id, patch);
}

/** POST /v1/channels/:id/test-upload — private test upload through the mock adapter (OWNER; no network). */
export async function testUpload(ctx: PlatformContext, actor: Actor, id: string): Promise<ChannelRow & { externalTestId: string }> {
  const ch = await getChannel(ctx, actor.workspaceId, id);
  if (ch.publishMode !== 'API') throw new DomainError('CONFLICT', 'Manual channels have no API upload', [], 'MANUAL_CHANNEL');
  if (!ch.enabled) throw new DomainError('CONFLICT', 'Channel is disconnected', [], 'CHANNEL_DISCONNECTED');
  const adapter = (await ctx.flags(actor.workspaceId)).publishing.adapter;
  if (adapter === 'disabled') throw new DomainError('EXTERNAL_CALL_BLOCKED', 'Publishing adapter is disabled', [], 'PUBLISH_DISABLED');
  if (adapter === 'live') throw new DomainError('EXTERNAL_CALL_BLOCKED', 'Live publishing adapter is not implemented', [], 'PUBLISH_LIVE_NOT_IMPLEMENTED');
  const row = await patchChannel(ctx, actor.workspaceId, id, { testUploadVerifiedAt: ctx.now() });
  return { ...row, externalTestId: `mock-private-${randomUUID().slice(0, 8)}` };
}

/** POST /v1/channels/:id/profile-link/verify — a person checked on a real device that the profile link is ours. */
export async function verifyProfileLink(ctx: PlatformContext, actor: Actor, id: string, body: Record<string, unknown>): Promise<ChannelRow> {
  const ch = await getChannel(ctx, actor.workspaceId, id);
  if (!ch.profileUrl) fail('profileUrl', 'set the profile URL first');
  return patchChannel(ctx, actor.workspaceId, id, { profileLinkVerifiedAt: body.verified === false ? null : ctx.now() });
}

/** PUT /v1/channels/:id/link-policy — D2 checklist (profile link only, no redirect/cloaking, disclosure shown). */
export async function setLinkPolicy(ctx: PlatformContext, actor: Actor, id: string, body: Record<string, unknown>): Promise<ChannelRow> {
  await getChannel(ctx, actor.workspaceId, id);
  const policy: LinkPolicy = {
    profileLinkOnly: body.profileLinkOnly === true, noRedirectOrCloaking: body.noRedirectOrCloaking === true, disclosureShown: body.disclosureShown === true,
    note: typeof body.note === 'string' ? body.note.trim().slice(0, 500) || null : null, checkedAt: ctx.now().toISOString(), checkedBy: actor.userId,
  };
  return patchChannel(ctx, actor.workspaceId, id, { linkPolicyJson: policy });
}

export const linkPolicy = (ch: ChannelRow): LinkPolicy => {
  const j = (ch.linkPolicyJson ?? {}) as Partial<LinkPolicy>;
  return { profileLinkOnly: !!j.profileLinkOnly, noRedirectOrCloaking: !!j.noRedirectOrCloaking, disclosureShown: !!j.disclosureShown, note: j.note ?? null, checkedAt: j.checkedAt ?? null, checkedBy: j.checkedBy ?? null };
};

export function channelView(ch: ChannelRow, now: Date) {
  const days = ch.tokenExpiresAt ? Math.floor((ch.tokenExpiresAt.getTime() - now.getTime()) / 86_400_000) : null;
  const policy = linkPolicy(ch);
  const tokenState = ch.publishMode === 'MANUAL' || days === null ? null : days < 0 ? 'EXPIRED' : days <= TOKEN_WARN_DAYS ? 'EXPIRING' : 'OK';
  return {
    id: ch.id, platform: ch.platform, runtimePlatform: ch.runtimePlatform, displayName: ch.displayName, publishMode: ch.publishMode, enabled: ch.enabled,
    status: tokenState === 'EXPIRED' ? 'EXPIRED' : ch.status, scopes: ch.scopes, tokenExpiresAt: ch.tokenExpiresAt?.toISOString() ?? null, tokenDaysLeft: days, tokenState,
    profileUrl: ch.profileUrl, profileLinkVerifiedAt: ch.profileLinkVerifiedAt?.toISOString() ?? null, testUploadVerifiedAt: ch.testUploadVerifiedAt?.toISOString() ?? null,
    lastPublishedAt: ch.lastPublishedAt?.toISOString() ?? null, linkPolicy: policy,
    linkPolicyComplete: policy.profileLinkOnly && policy.noRedirectOrCloaking && policy.disclosureShown,
  };
}
export type ChannelView = ReturnType<typeof channelView>;

/** TOKEN_EXPIRING (mandatory kind): once per channel and expiry date, when 7 days or fewer remain (or already expired). */
export async function notifyExpiringTokens(ctx: PlatformContext, workspaceId: string, channels: ChannelRow[]): Promise<void> {
  const now = ctx.now();
  for (const ch of channels) {
    if (ch.publishMode !== 'API' || !ch.enabled || !ch.tokenExpiresAt) continue;
    const days = Math.floor((ch.tokenExpiresAt.getTime() - now.getTime()) / 86_400_000);
    if (days > TOKEN_WARN_DAYS) continue;
    await notify(ctx, workspaceId, {
      kind: 'TOKEN_EXPIRING', severity: days < 0 ? 'danger' : 'warning', entityType: 'channel', entityId: ch.id, href: '/settings/channels',
      title: days < 0 ? `${ch.displayName ?? ch.platform} 채널 토큰이 만료되었습니다` : `${ch.displayName ?? ch.platform} 채널 토큰이 ${Math.max(days, 0)}일 후 만료됩니다`,
      body: '만료되면 예약된 API 게시가 실패합니다. 채널 연결 화면에서 재연결하세요.',
      dedupeKey: `token-expiring:${ch.id}:${ch.tokenExpiresAt.toISOString().slice(0, 10)}`,
    });
  }
}
