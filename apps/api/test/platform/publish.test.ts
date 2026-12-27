import { completeReview } from '../../../../tests/e2e/helpers';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEMO } from '@acs/orchestrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostsForApproval } from '../../src/platform/posts/posts.core';
import { platformApp } from './helpers';

const examples = JSON.parse(readFileSync(resolve(__dirname, '../../../../project.examples.json'), 'utf8'));

describe('platform publish: library, download, posts, manual links, external videos, mock publish, channels', () => {
  let t: Awaited<ReturnType<typeof platformApp>>;
  let owner: string, op: string, viewer: string;
  let tiktok: string;
  const future = () => new Date(Date.now() + 3 * 86_400_000).toISOString();

  beforeAll(async () => {
    t = await platformApp();
    [owner, op, viewer] = await Promise.all([t.login('owner@demo.local'), t.login('operator@demo.local'), t.login('viewer@demo.local')]);
    const res = await t.http().post('/v1/channels/manual').set('Cookie', owner).send({ platform: 'TIKTOK', displayName: '@demo_tt', profileUrl: 'https://www.tiktok.com/@demo_tt' });
    expect(res.status).toBe(201);
    tiktok = res.body.id;
  });
  afterAll(() => t.app.close());

  /** A dance video run to review and approved for the given channels, with its posts created (what review does). */
  async function approved(channelIds: string[]) {
    const p = await t.studio.createProject(DEMO.operator, examples.entertainment_dance);
    await t.studio.runProject(DEMO.operator, p.id, `run-${p.id}`);
    await t.studio.drain();
    const cur = await t.studio.getProject(DEMO.operator, p.id);
    expect(cur.state).toBe('REVIEW_REQUIRED');
    const a = await t.studio.approveRender(DEMO.owner, p.id, { reviewId: (await completeReview(t.studio, DEMO.owner, p.id)).id, renderId: cur.renderId!, channelIds });
    const posts = await createPostsForApproval(t.ctx, DEMO.owner, { projectId: p.id, renderId: cur.renderId!, approvalId: a.id, channelIds });
    return { projectId: p.id, renderId: cur.renderId!, approvalId: a.id, posts };
  }

  it('download for posting: 403 unless the render is the approved one AND the channel is bound; viewer 403', async () => {
    const p = await t.studio.createProject(DEMO.operator, examples.entertainment_dance);
    await t.studio.runProject(DEMO.operator, p.id, 'dl-run');
    await t.studio.drain();
    const renderId = (await t.studio.getProject(DEMO.operator, p.id)).renderId!;
    const url = (ch: string) => `/v1/library/${p.id}/renders/${renderId}/download?channelId=${ch}`;
    const notApproved = await t.http().get(url(tiktok)).set('Cookie', op);
    expect(notApproved.status).toBe(403);
    expect(notApproved.body.reason).toBe('RENDER_NOT_APPROVED');
    await t.studio.approveRender(DEMO.owner, p.id, { reviewId: (await completeReview(t.studio, DEMO.owner, p.id)).id, renderId, channelIds: [tiktok] });
    const unbound = await t.http().get(url('ch_youtube')).set('Cookie', op);
    expect(unbound.status).toBe(403);
    expect(unbound.body.reason).toBe('CHANNEL_NOT_BOUND');
    expect((await t.http().get(url(tiktok)).set('Cookie', viewer)).status).toBe(403);
    const ok = await t.http().get(url(tiktok)).set('Cookie', op);
    expect(ok.status).toBe(200);
    expect(ok.body.fileName).toMatch(/_v1_[0-9a-f]{4}_tiktok\.mp4$/);
    // A caption change voids the approval: the same download is refused again.
    await t.studio.updateCaption(DEMO.operator, p.id, '새 캡션');
    expect((await t.http().get(url(tiktok)).set('Cookie', op)).status).toBe(403);
  });

  it('manual link: host must match the platform, the channel must be bound, then MANUAL_PENDING → PUBLISHED', async () => {
    const v = await approved(['ch_youtube', tiktok]);
    const pending = v.posts.find((p) => p.channelId === tiktok)!;
    expect(pending).toMatchObject({ kind: 'MANUAL_SYSTEM', state: 'MANUAL_PENDING' });
    expect((await t.http().post(`/v1/posts/${pending.id}/manual-link`).set('Cookie', viewer).send({ url: 'https://www.tiktok.com/@demo_tt/video/1' })).status).toBe(403);
    const wrongHost = await t.http().post(`/v1/posts/${pending.id}/manual-link`).set('Cookie', op).send({ url: 'https://youtube.com/shorts/abc' });
    expect(wrongHost.status).toBe(422);
    const ok = await t.http().post(`/v1/posts/${pending.id}/manual-link`).set('Cookie', op).send({ url: 'https://www.tiktok.com/@demo_tt/video/1' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ state: 'PUBLISHED', url: 'https://www.tiktok.com/@demo_tt/video/1', kind: 'MANUAL_SYSTEM' });

    // Approved for YouTube only: registering a TikTok link for that version is refused.
    const yOnly = await approved(['ch_youtube']);
    const refused = await t.http().post('/v1/posts/manual').set('Cookie', op).send({ projectId: yOnly.projectId, renderId: yOnly.renderId, channelId: tiktok, url: 'https://www.tiktok.com/@demo_tt/video/2' });
    expect(refused.status).toBe(409);
    expect(refused.body.reason).toBe('CHANNEL_NOT_BOUND');

    // Approval voided after the card was made: the pending card can no longer be completed.
    const w = await approved([tiktok]);
    await t.studio.updateCaption(DEMO.operator, w.projectId, '바뀐 캡션');
    const stale = await t.http().post(`/v1/posts/${w.posts[0]!.id}/manual-link`).set('Cookie', op).send({ url: 'https://www.tiktok.com/@demo_tt/video/3' });
    expect(stale.status).toBe(409);
  });

  it('external video: never a system render; EXTERNAL project + EXTERNAL post; duplicate link refused; listed in the library', async () => {
    const v = await approved(['ch_youtube']);
    const sys = await t.http().post('/v1/external-videos').set('Cookie', op).send({ title: 'x', platform: 'YOUTUBE', url: 'https://youtube.com/shorts/sys', renderId: v.renderId });
    expect(sys.status).toBe(409);
    expect(sys.body.reason).toBe('SYSTEM_RENDER_NOT_EXTERNAL');
    expect((await t.http().post('/v1/external-videos').set('Cookie', op).send({ title: 'x', platform: 'INSTAGRAM', url: 'https://youtube.com/shorts/1' })).status).toBe(422);
    expect((await t.http().post('/v1/external-videos').set('Cookie', viewer).send({ title: 'x', platform: 'YOUTUBE', url: 'https://youtube.com/shorts/v' })).status).toBe(403);
    const ok = await t.http().post('/v1/external-videos').set('Cookie', op).send({ title: '작년 여름 언박싱', platform: 'TIKTOK', url: 'https://www.tiktok.com/@demo_tt/video/9', publishedAt: '2025-08-01T03:00:00Z' });
    expect(ok.status).toBe(201);
    expect(ok.body.project).toMatchObject({ origin: 'EXTERNAL', state: 'PUBLISHED' });
    expect(ok.body.post).toMatchObject({ kind: 'EXTERNAL', state: 'PUBLISHED', renderId: null, approvalId: null, systemApproval: false, views7d: null });
    expect((await t.http().post('/v1/external-videos').set('Cookie', op).send({ title: 'dup', platform: 'TIKTOK', url: 'https://www.tiktok.com/@demo_tt/video/9' })).status).toBe(409);
    const lib = await t.http().get('/v1/library?purpose=EXTERNAL').set('Cookie', viewer);
    expect(lib.status).toBe(200);
    const item = lib.body.items.find((i: { id: string }) => i.id === ok.body.project.id);
    expect(item).toMatchObject({ origin: 'EXTERNAL', latestVersion: null, views7d: null });
    expect(item.platforms).toEqual([{ platform: 'TIKTOK', status: 'LINKED', state: 'PUBLISHED', kind: 'EXTERNAL' }]);
    expect(lib.body.items.every((i: { origin: string }) => i.origin === 'EXTERNAL')).toBe(true);
  });

  it('schedule change: API + SCHEDULED + live approval only; project becomes SCHEDULED; cancel returns it to APPROVED', async () => {
    const v = await approved(['ch_youtube', tiktok]);
    const api = v.posts.find((p) => p.kind === 'API')!, manual = v.posts.find((p) => p.kind === 'MANUAL_SYSTEM')!;
    expect((await t.http().put(`/v1/posts/${api.id}/schedule`).set('Cookie', viewer).send({ scheduledAt: future() })).status).toBe(403);
    expect((await t.http().put(`/v1/posts/${api.id}/schedule`).set('Cookie', op).send({ scheduledAt: '2020-01-01T00:00:00Z' })).status).toBe(422);
    expect((await t.http().put(`/v1/posts/${manual.id}/schedule`).set('Cookie', op).send({ scheduledAt: future() })).status).toBe(409);
    const ok = await t.http().put(`/v1/posts/${api.id}/schedule`).set('Cookie', op).send({ scheduledAt: future() });
    expect(ok.status).toBe(200);
    expect(ok.body.scheduleLocal).toBeTruthy();
    expect((await t.studio.getProject(DEMO.operator, v.projectId)).state).toBe('SCHEDULED');
    const cancel = await t.http().post(`/v1/posts/${api.id}/cancel`).set('Cookie', op);
    expect(cancel.body.state).toBe('CANCELED');
    expect((await t.studio.getProject(DEMO.operator, v.projectId)).state).toBe('APPROVED');
    expect((await t.http().put(`/v1/posts/${api.id}/schedule`).set('Cookie', op).send({ scheduledAt: future() })).status).toBe(409);

    const w = await approved(['ch_youtube']);
    await t.studio.updateCaption(DEMO.operator, w.projectId, '캡션 변경');
    const revoked = await t.http().put(`/v1/posts/${w.posts[0]!.id}/schedule`).set('Cookie', op).send({ scheduledAt: future() });
    expect(revoked.status).toBe(409);
    expect(revoked.body.code).toBe('APPROVAL_REQUIRED');
  });

  it('publish now: disabled keeps the post SCHEDULED; mock publishes to PUBLISHED with a fake id; live is not implemented', async () => {
    const v = await approved(['ch_youtube', 'ch_instagram', tiktok]);
    const yt = v.posts.find((p) => p.channelId === 'ch_youtube')!;
    const off = await t.http().post(`/v1/posts/${yt.id}/publish-now`).set('Cookie', op);
    expect(off.status).toBe(409);
    expect(off.body.reason).toBe('PUBLISH_DISABLED');
    expect((await t.ctx.store.posts.get('ws_demo', yt.id))!.state).toBe('SCHEDULED');

    expect((await t.http().put('/v1/platform/settings').set('Cookie', owner).send({ publishing: { adapter: 'live' } })).status).toBe(200);
    expect((await t.http().post(`/v1/posts/${yt.id}/publish-now`).set('Cookie', op)).body.reason).toBe('PUBLISH_LIVE_NOT_IMPLEMENTED');
    await t.http().put('/v1/platform/settings').set('Cookie', owner).send({ publishing: { adapter: 'mock' } });

    // No PUBLIC_PUBLISH authorization yet: the Studio refuses.
    expect((await t.http().post(`/v1/posts/${yt.id}/publish-now`).set('Cookie', op)).status).toBe(409);
    await t.studio.grantAuthorization(DEMO.owner, { projectId: v.projectId, kind: 'PUBLIC_PUBLISH' });
    const pub = await t.http().post(`/v1/posts/${yt.id}/publish-now`).set('Cookie', op);
    expect(pub.status).toBe(200);
    expect(pub.body.projectState).toBe('PUBLISHED');
    expect(pub.body.posts).toHaveLength(2); // API channels only; TikTok stays manual
    for (const p of pub.body.posts) expect(p).toMatchObject({ state: 'PUBLISHED', kind: 'API' });
    expect(pub.body.posts.find((p: { channelId: string }) => p.channelId === 'ch_youtube').externalPostId).toMatch(/^mock-youtube_shorts-/);
    const posts = await t.http().get(`/v1/posts?projectId=${v.projectId}`).set('Cookie', viewer);
    expect(posts.body.posts.map((p: { state: string }) => p.state).sort()).toEqual(['MANUAL_PENDING', 'PUBLISHED', 'PUBLISHED']);
    expect(posts.body.adapter).toBe('mock');
    const n = await t.ctx.store.notifications.find('ws_demo', { kind: 'POST_PUBLISHED' });
    expect(n.length).toBeGreaterThanOrEqual(2);
    // The publisher is not left installed for other requests.
    await expect(t.studio.requestPublish(DEMO.operator, v.projectId)).rejects.toMatchObject({ reason: 'PUBLISH_DISABLED' });

    const lib = await t.http().get('/v1/library').set('Cookie', viewer);
    const item = lib.body.items.find((i: { id: string }) => i.id === v.projectId);
    expect(item.platforms.map((x: { platform: string; status: string }) => `${x.platform}:${x.status}`)).toEqual(['YOUTUBE:PUBLISHED', 'INSTAGRAM:PUBLISHED', 'TIKTOK:MANUAL_PENDING']);
    expect(item.views7d).toBeNull(); // no metrics yet: null, never 0
    await t.http().put('/v1/platform/settings').set('Cookie', owner).send({ publishing: { adapter: 'disabled' } });
  });

  it('video detail and archive; viewer may read but not change', async () => {
    const v = await approved(['ch_youtube']);
    const d = await t.http().get(`/v1/library/${v.projectId}`).set('Cookie', viewer);
    expect(d.status).toBe(200);
    expect(d.body.renders[0]).toMatchObject({ id: v.renderId, version: 1, cause: 'INITIAL', approved: true });
    expect(d.body.approval).toMatchObject({ id: v.approvalId, channelIds: ['ch_youtube'] });
    expect((await t.http().patch(`/v1/library/${v.projectId}`).set('Cookie', viewer).send({ archived: true })).status).toBe(403);
    expect((await t.http().patch(`/v1/library/${v.projectId}`).set('Cookie', op).send({ archived: true })).body.archived).toBe(true);
    const lib = await t.http().get('/v1/library').set('Cookie', op);
    expect(lib.body.items.some((i: { id: string }) => i.id === v.projectId)).toBe(false);
    const arch = await t.http().get('/v1/library?archived=only').set('Cookie', op);
    expect(arch.body.items.map((i: { id: string }) => i.id)).toContain(v.projectId);
  });

  it('channels: manual channel listed, mock connect + test upload, token expiry notice, link policy checklist, owner-only changes', async () => {
    expect((await t.http().post('/v1/channels/manual').set('Cookie', op).send({ platform: 'OTHER', displayName: 'x' })).status).toBe(403);
    expect((await t.http().post('/v1/channels/manual').set('Cookie', owner).send({ platform: 'YOUTUBE', displayName: 'x' })).status).toBe(422);
    expect((await t.http().post('/v1/channels/connect').set('Cookie', owner).send({ platform: 'YOUTUBE', displayName: '@yt2' })).body.reason).toBe('OAUTH_NOT_AVAILABLE');
    await t.http().put('/v1/platform/settings').set('Cookie', owner).send({ publishing: { adapter: 'mock' } });
    const soon = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const conn = await t.http().post('/v1/channels/connect').set('Cookie', owner).send({ platform: 'YOUTUBE', displayName: '@yt2', tokenExpiresAt: soon });
    expect(conn.status).toBe(201);
    expect(conn.body).toMatchObject({ publishMode: 'API', status: 'MOCK_CONNECTED', tokenState: 'EXPIRING', testUploadVerifiedAt: null });
    expect((await t.http().post(`/v1/channels/${conn.body.id}/test-upload`).set('Cookie', op)).status).toBe(403);
    const up = await t.http().post(`/v1/channels/${conn.body.id}/test-upload`).set('Cookie', owner);
    expect(up.status).toBe(200);
    expect(up.body.testUploadVerifiedAt).toBeTruthy();
    expect((await t.http().post(`/v1/channels/${tiktok}/test-upload`).set('Cookie', owner)).body.reason).toBe('MANUAL_CHANNEL');

    const list = await t.http().get('/v1/channels').set('Cookie', viewer);
    expect(list.status).toBe(200);
    expect(list.body.channels.find((c: { id: string }) => c.id === tiktok)).toMatchObject({ platform: 'TIKTOK', publishMode: 'MANUAL', profileUrl: 'https://www.tiktok.com/@demo_tt' });
    await t.http().get('/v1/channels').set('Cookie', op);
    const notes = await t.ctx.store.notifications.find('ws_demo', { kind: 'TOKEN_EXPIRING' });
    expect(notes.filter((x) => x.entityId === conn.body.id)).toHaveLength(1); // deduped

    const verify = await t.http().post(`/v1/channels/${tiktok}/profile-link/verify`).set('Cookie', op).send({});
    expect(verify.body.profileLinkVerifiedAt).toBeTruthy();
    const half = await t.http().put(`/v1/channels/${tiktok}/link-policy`).set('Cookie', op).send({ profileLinkOnly: true, noRedirectOrCloaking: true });
    expect(half.body.linkPolicyComplete).toBe(false);
    const full = await t.http().put(`/v1/channels/${tiktok}/link-policy`).set('Cookie', op).send({ profileLinkOnly: true, noRedirectOrCloaking: true, disclosureShown: true });
    expect(full.body).toMatchObject({ linkPolicyComplete: true, linkPolicy: { checkedBy: 'user_operator' } });
    expect((await t.http().put(`/v1/channels/${tiktok}/link-policy`).set('Cookie', viewer).send({})).status).toBe(403);
    // A changed profile link needs a new check.
    const changed = await t.http().patch(`/v1/channels/${tiktok}`).set('Cookie', owner).send({ profileUrl: 'https://www.tiktok.com/@demo_tt2' });
    expect(changed.body.profileLinkVerifiedAt).toBeNull();
    await t.http().put('/v1/platform/settings').set('Cookie', owner).send({ publishing: { adapter: 'disabled' } });
  });

  it('posts list: tabs and counts; signed-out request is 401', async () => {
    const res = await t.http().get('/v1/posts?tab=MANUAL').set('Cookie', op);
    expect(res.status).toBe(200);
    expect(res.body.posts.every((p: { state: string }) => p.state === 'MANUAL_PENDING')).toBe(true);
    expect(res.body.counts).toHaveProperty('PROBLEM');
    expect((await t.http().get('/v1/posts')).status).toBe(401);
  });
});
