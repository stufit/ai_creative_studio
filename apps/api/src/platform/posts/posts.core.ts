import { randomUUID } from 'node:crypto';
import type { Actor, Channel } from '@acs/orchestrator';
import type { PlatformContext } from '../context';
import { notify } from '../notifications/notify';
import type { Post } from '../store/platform-store';

/**
 * Post lifecycle core (docs/PLATFORM_WEB_DESIGN.md §2.3, §6.4). Owned by the publish feature; review calls these.
 * Runtime platform names (YOUTUBE_SHORTS…) map to the posts.platform enum (YOUTUBE…).
 */
export const POST_PLATFORM: Record<Channel['platform'], Post['platform']> = { YOUTUBE_SHORTS: 'YOUTUBE', INSTAGRAM_REELS: 'INSTAGRAM', TIKTOK: 'TIKTOK', OTHER: 'OTHER' };
export const ACTIVE_POST_STATES: Post['state'][] = ['SCHEDULED', 'MANUAL_PENDING', 'BLOCKED'];

/**
 * After an approval: one post per bound channel. API channels → SCHEDULED at the given time (scheduledAtUtc null =
 * "time still to be picked" on the publish screen); manual channels (TikTok, other) → MANUAL_PENDING until a person
 * uploads the approved file and registers the link.
 */
export async function createPostsForApproval(ctx: PlatformContext, actor: Actor, input: {
  projectId: string; renderId: string; approvalId: string; channelIds: string[]; scheduleAt?: Record<string, Date | null>;
}): Promise<Post[]> {
  const channels = await workspaceChannels(ctx, actor);
  const out: Post[] = [];
  // Idempotent per (approval, channel): calling twice for one approval never duplicates posts.
  const existing = new Set((await ctx.store.posts.find(actor.workspaceId, { approvalId: input.approvalId })).map((p) => p.channelId));
  for (const channelId of input.channelIds) {
    const ch = channels.find((c) => c.id === channelId);
    if (!ch || existing.has(channelId)) continue;
    const manual = (ch.publishMode ?? 'API') === 'MANUAL';
    const at = input.scheduleAt?.[channelId] ?? null;
    out.push(await ctx.store.posts.insert({
      id: randomUUID(), workspaceId: actor.workspaceId, projectId: input.projectId, renderId: input.renderId, channelId, platform: POST_PLATFORM[ch.platform],
      kind: manual ? 'MANUAL_SYSTEM' : 'API', publishJobId: null, approvalId: input.approvalId, url: null, externalPostId: null,
      state: manual ? 'MANUAL_PENDING' : 'SCHEDULED', stateReason: null, scheduledAtUtc: manual ? null : at, scheduleLocal: at ? kst(at) : null,
      publishedAt: null, removedAt: null, registeredBy: actor.userId,
    }));
  }
  for (const p of out) await ctx.events.emit('post.changed', { actor, workspaceId: actor.workspaceId, postId: p.id, projectId: p.projectId, state: p.state });
  return out;
}

/** HF-07 / caption change / cancel: every not-yet-published post of the project is CANCELED with a reason, and the operator is told. */
export async function cancelActivePosts(ctx: PlatformContext, actor: Actor | null, workspaceId: string, projectId: string, reason: string): Promise<Post[]> {
  const active = await ctx.store.posts.find(workspaceId, { projectId, state: ACTIVE_POST_STATES });
  const out: Post[] = [];
  for (const p of active) {
    out.push(await ctx.store.posts.update(workspaceId, p.id, { state: 'CANCELED', stateReason: reason }));
    await ctx.events.emit('post.changed', { actor, workspaceId, postId: p.id, projectId, state: 'CANCELED' });
  }
  if (out.length) {
    await notify(ctx, workspaceId, {
      kind: 'POST_CANCELED', severity: 'warning', entityType: 'project', entityId: projectId, href: `/library/${projectId}`,
      title: `예약된 게시물 ${out.length}건이 취소되었습니다`, body: `사유: ${reasonLabel(reason)}. 새 버전을 승인한 뒤 다시 예약하세요.`,
      dedupeKey: `post-cancel:${projectId}:${out.map((p) => p.id).sort().join(',')}`,
    });
  }
  return out;
}

export async function workspaceChannels(ctx: PlatformContext, actor: Actor): Promise<Channel[]> {
  // inspect() is project-scoped; channels are workspace reference data, so read them through any project-less path.
  if (!ctx.durable) return [...ctx.studio.store.channels.values()].filter((c) => c.workspaceId === actor.workspaceId);
  const rows = await ctx.db!.channel.findMany({ where: { workspaceId: actor.workspaceId }, orderBy: { createdAt: 'asc' } });
  const map: Record<string, Channel['platform']> = { YOUTUBE: 'YOUTUBE_SHORTS', INSTAGRAM: 'INSTAGRAM_REELS', TIKTOK: 'TIKTOK', OTHER: 'OTHER' };
  return rows.map((c) => ({ id: c.id, workspaceId: c.workspaceId, platform: map[c.platform]!, enabled: c.enabled, publishMode: c.publishMode, displayName: c.displayName ?? undefined }));
}

export const kst = (d: Date): string => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'short' }).format(d);
const REASONS: Record<string, string> = {
  APPROVAL_REVOKED: '승인 무효화', SCENE_FEEDBACK: '장면 피드백 재생성으로 승인 무효화', CAPTION_CHANGED: '캡션 변경으로 승인 무효화',
  SCENE_REGENERATED: '장면 재생성으로 승인 무효화', CANCELED: '영상 취소', USER: '사용자 취소',
  RIGHTS_PLATFORM_NOT_ALLOWED: '권리 기록이 게시 플랫폼을 허용하지 않아 승인 무효화', REVIEW_REJECTED: '검수 반려',
};
export const reasonLabel = (r: string): string => REASONS[r] ?? r;
