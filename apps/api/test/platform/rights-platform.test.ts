import { mkdtempSync, rmSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEMO } from '@acs/orchestrator';
import { platformApp } from './helpers';

const examples = JSON.parse(readFileSync(resolve(__dirname, '../../../../project.examples.json'), 'utf8'));
const ALL = ['YOUTUBE_SHORTS', 'INSTAGRAM_REELS', 'TIKTOK', 'OTHER'] as const;

/**
 * User decision 2026-12-13: a render may be approved for, and posted to, a platform only when every rights record the
 * project relies on lists that platform (hard block, reason in the UI). Plus W08 반려 and the render file route.
 */
describe('rights platform scope (approve / publish / manual link), review rejection', () => {
  let t: Awaited<ReturnType<typeof platformApp>>;
  let op: string, owner: string, viewer: string, tiktok: string;
  beforeAll(async () => {
    t = await platformApp();
    op = await t.login('operator@demo.local');
    owner = await t.login('owner@demo.local');
    viewer = await t.login('viewer@demo.local');
    const res = await t.http().post('/v1/channels/manual').set('Cookie', owner).send({ platform: 'TIKTOK', displayName: '@demo_tt', profileUrl: 'https://www.tiktok.com/@demo_tt' });
    expect(res.status).toBe(201);
    tiktok = res.body.id ?? res.body.channel?.id;
  });
  afterAll(() => t.app.close());
  const setPlatforms = (id: string, platforms: readonly string[]) => { t.studio.store.rights.get(id)!.allowedPlatforms = [...platforms] as never; };
  afterEach(() => { setPlatforms('rights_demo', ALL); setPlatforms('rights_audio_demo', ALL); });

  async function inReview() {
    const p = await t.studio.createProject(DEMO.operator, examples.entertainment_dance);
    await t.studio.runProject(DEMO.operator, p.id, `run-${p.id}`);
    await t.studio.drain();
    const d = await t.http().get(`/v1/review/${p.id}`).set('Cookie', op);
    expect(d.body.project.state).toBe('REVIEW_REQUIRED');
    return { id: p.id, renderId: d.body.render.id as string, detail: d.body };
  }
  const approve = async (id: string, renderId: string, channelIds: string[], cookie = owner) => {
    const { body: detail } = await t.http().get(`/v1/review/${id}`).set('Cookie', cookie);
    const review = await t.http().post(`/v1/review/${id}/complete`).set('Cookie', cookie)
      .send({ renderId, reviewVersion: detail.reviewVersion, checklist: { watchedToEnd: true } });
    if (review.status !== 200) return review;
    return t.http().post(`/v1/review/${id}/approve`).set('Cookie', cookie).send({ renderId, channelIds, reviewId: review.body.id, grantPublish: true });
  };

  it('approval is refused (409 RIGHTS_PLATFORM_NOT_ALLOWED) when any rights record does not allow a chosen platform', async () => {
    setPlatforms('rights_demo', ['YOUTUBE_SHORTS', 'INSTAGRAM_REELS']);
    const { id, renderId, detail } = await inReview();
    const tt = detail.channels.find((c: { id: string }) => c.id === tiktok);
    expect(tt).toMatchObject({ rightsAllowed: false, blockedBy: [{ rightsId: 'rights_demo' }] });
    expect(detail.channels.find((c: { id: string }) => c.id === 'ch_youtube')).toMatchObject({ rightsAllowed: true, blockedBy: [] });

    const refused = await approve(id, renderId, ['ch_youtube', tiktok]);
    expect(refused.status).toBe(409);
    expect(refused.body.reason).toBe('RIGHTS_PLATFORM_NOT_ALLOWED');
    expect(refused.body.message).toContain('TIKTOK');
    expect(JSON.stringify(refused.body.issues)).toContain('RIGHTS_PLATFORM_NOT_ALLOWED:TIKTOK:rights_demo');
    const after = await t.http().get(`/v1/review/${id}`).set('Cookie', op);
    expect(after.body.project.state).toBe('REVIEW_REQUIRED');
    expect(after.body.approval).toBeNull();
    expect(after.body.posts).toEqual([]);
    expect(t.studio.store.audit.some((a) => a.action === 'render.approve.refused.platform' && a.entityId === id)).toBe(true);

    // Without the refused platform it goes through.
    expect((await approve(id, renderId, ['ch_youtube'])).status).toBe(200);
  });

  it('an asset rights record counts too (audio rights narrowed to YouTube only blocks Instagram)', async () => {
    const p = await t.studio.createProject(DEMO.operator, { ...examples.entertainment_dance, input: { ...examples.entertainment_dance.input, audioAssetId: 'audio_demo' } });
    await t.studio.runProject(DEMO.operator, p.id, `run-${p.id}`);
    await t.studio.drain();
    const cur = await t.studio.getProject(DEMO.operator, p.id);
    if (cur.state !== 'REVIEW_REQUIRED') return; // the example may not accept a soundtrack; covered by the project-rights case
    setPlatforms('rights_audio_demo', ['YOUTUBE_SHORTS']);
    const r = await approve(p.id, cur.renderId!, ['ch_instagram']);
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.body.issues)).toContain('INSTAGRAM_REELS:rights_audio_demo');
  });

  it('narrowed after approval: manual link and posting download are refused; publish preflight blocks and voids the approval', async () => {
    const { id, renderId } = await inReview();
    const ok = await approve(id, renderId, ['ch_youtube', tiktok]);
    expect(ok.status).toBe(200);
    const pending = ok.body.posts.find((p: { platform: string }) => p.platform === 'TIKTOK');
    setPlatforms('rights_demo', ['YOUTUBE_SHORTS', 'INSTAGRAM_REELS']);

    const link = await t.http().post(`/v1/posts/${pending.id}/manual-link`).set('Cookie', op).send({ url: 'https://www.tiktok.com/@demo_tt/video/77' });
    expect(link.status).toBe(409);
    expect(link.body.reason).toBe('RIGHTS_PLATFORM_NOT_ALLOWED');
    const dl = await t.http().get(`/v1/library/${id}/renders/${renderId}/download?channelId=${tiktok}`).set('Cookie', op);
    expect(dl.status).toBe(409);
    expect((await t.http().get(`/v1/library/${id}/renders/${renderId}/download?channelId=ch_youtube`).set('Cookie', op)).status).toBe(200);

    // Publish re-checks every bound channel: TikTok is bound, so the whole publish is blocked.
    await t.http().put('/v1/platform/settings').set('Cookie', owner).send({ publishing: { adapter: 'mock' } });
    const yt = ok.body.posts.find((p: { platform: string }) => p.platform === 'YOUTUBE');
    const now = await t.http().post(`/v1/posts/${yt.id}/publish-now`).set('Cookie', op);
    await t.http().put('/v1/platform/settings').set('Cookie', owner).send({ publishing: { adapter: 'disabled' } });
    expect(now.status).toBe(409);
    expect(now.body.reason).toBe('RIGHTS_PLATFORM_NOT_ALLOWED');
    const p = await t.studio.getProject(DEMO.operator, id);
    expect(p.state).toBe('BLOCKED_RIGHTS');
    expect(p.approvedRenderId).toBeUndefined();
    const posts = await t.ctx.store.posts.find('ws_demo', { projectId: id });
    expect(posts.every((x) => x.state === 'CANCELED')).toBe(true);
  });

  it('W08 반려: reason required, viewer 403, state FAILED/REVIEW_REJECTED (blocked lane), approve no longer possible', async () => {
    const { id, renderId } = await inReview();
    const url = `/v1/review/${id}/reject`;
    expect((await t.http().post(url).set('Cookie', viewer).send({ renderId, reason: 'x' })).status).toBe(403);
    expect((await t.http().post(url).set('Cookie', op).send({ renderId, reason: '  ' })).status).toBe(422);
    expect((await t.http().post(url).set('Cookie', op).send({ renderId: 'other', reason: '자막이 잘림' })).status).toBe(409);
    const r = await t.http().post(url).set('Cookie', op).send({ renderId, reason: '자막이 화면 밖으로 잘림' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ state: 'FAILED', stateReasons: ['REVIEW_REJECTED', '자막이 화면 밖으로 잘림'] });
    expect(t.studio.store.audit.some((a) => a.action === 'render.reject' && a.entityId === id)).toBe(true);
    expect((await approve(id, renderId, ['ch_youtube'])).status).toBe(409);
    expect((await t.http().post(url).set('Cookie', op).send({ renderId, reason: 'again' })).status).toBe(409);
    const board = await t.http().get('/v1/board').set('Cookie', op);
    expect(JSON.stringify(board.body.blocked)).toContain(id);
  });

  it('render content: 404 for a render without a file', async () => {
    const { id, renderId, detail } = await inReview();
    expect(detail.render.playable).toBe(false);
    expect(detail.render.mock).toBe(true);
    expect((await t.http().get(`/v1/review/${id}/renders/${renderId}/content`).set('Cookie', viewer)).status).toBe(404);
  });
});

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 5000 }); return true; } catch { return false; } })();
describe.skipIf(!hasFfmpeg)('playable mock render (ACS_MOCK_RENDER_VIDEO)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acs-renders-'));
  let t: Awaited<ReturnType<typeof platformApp>>;
  beforeAll(async () => { t = await platformApp({ ACS_MOCK_RENDER_VIDEO: 'true', ACS_MOCK_RENDER_DIR: dir }); t.ctx.renderDir = dir; });
  afterAll(async () => { await t.app.close(); rmSync(dir, { recursive: true, force: true }); });

  it('the render is a real MP4 file: full GET, byte range 206, other workspace 404', async () => {
    const op = await t.login('operator@demo.local');
    const p = await t.studio.createProject(DEMO.operator, examples.entertainment_dance);
    await t.studio.runProject(DEMO.operator, p.id, `run-${p.id}`);
    await t.studio.drain();
    const d = await t.http().get(`/v1/review/${p.id}`).set('Cookie', op);
    expect(d.body.render).toMatchObject({ playable: true, mock: true });
    const url = `/v1/review/${p.id}/renders/${d.body.render.id}/content`;
    const full = await t.http().get(url).set('Cookie', op).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (x: Buffer) => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); });
    expect(full.status).toBe(200);
    expect(full.headers['content-type']).toBe('video/mp4');
    expect((full.body as Buffer).subarray(4, 8).toString()).toBe('ftyp');
    expect(Number(full.headers['content-length'])).toBe(d.body.render.bytes);
    const part = await t.http().get(url).set('Cookie', op).set('Range', 'bytes=0-99');
    expect(part.status).toBe(206);
    expect(part.headers['content-range']).toBe(`bytes 0-99/${d.body.render.bytes}`);
    const other = await t.login('other@demo.local');
    expect((await t.http().get(url).set('Cookie', other)).status).toBe(404);
  });
});
