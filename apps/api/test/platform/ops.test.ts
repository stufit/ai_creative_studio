import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { notify } from '../../src/platform/notifications/notify';
import { boardColumn, kstDay, kstMonth, recordWorkerHeartbeat } from '../../src/platform/ops/ops.core';
import { platformApp } from './helpers';

const examples = JSON.parse(readFileSync(resolve(__dirname, '../../../../project.examples.json'), 'utf8'));

describe('platform ops: nav counts, home, board, GPU queue, notifications, costs', () => {
  let t: Awaited<ReturnType<typeof platformApp>>;
  let owner: string, op: string, viewer: string, outsider: string;
  let reviewId: string, draftId: string, blockedId: string;

  const create = async (body: object) => {
    const r = await t.http().post('/v1/projects').set('Cookie', op).send(body);
    expect(r.status).toBe(201);
    return r.body.id as string;
  };
  const run = async (id: string) => {
    expect((await t.http().post(`/v1/projects/${id}/run`).set('Cookie', op).set('Idempotency-Key', `k-${id}`)).status).toBe(202);
    return (await t.http().get(`/v1/projects/${id}`).set('Cookie', op)).body.state as string;
  };

  beforeAll(async () => {
    t = await platformApp();
    owner = await t.login('owner@demo.local'); op = await t.login('operator@demo.local');
    viewer = await t.login('viewer@demo.local'); outsider = await t.login('other@demo.local');
    reviewId = await create(examples.entertainment_dance);
    expect(await run(reviewId)).toBe('REVIEW_REQUIRED');
    draftId = await create(examples.own_product);
    blockedId = await create({ ...examples.own_product, input: { ...examples.own_product.input, productRenderMode: 'THREE_D' } });
    expect(await run(blockedId)).toMatch(/^BLOCKED_|^FAILED$/);
  });
  afterAll(() => t.app.close());

  it('state → column mapping follows §5.4', () => {
    expect(boardColumn('DRAFT')).toBe('PLANNING');
    for (const s of ['VALIDATING', 'GENERATING', 'RENDERING', 'FINAL_QA', 'AD_COMPLIANCE', 'CANCEL_REQUESTED']) expect(boardColumn(s)).toBe('GENERATING');
    expect(boardColumn('REVIEW_REQUIRED')).toBe('REVIEW');
    expect(boardColumn('APPROVED')).toBe('APPROVED');
    expect(boardColumn('SCHEDULED')).toBe('SCHEDULED');
    for (const s of ['PUBLISHING', 'PUBLISHED', 'PARTIALLY_PUBLISHED']) expect(boardColumn(s)).toBe('PUBLISHED');
    for (const s of ['BLOCKED_CLAIM', 'BLOCKED_BUDGET', 'FAILED', 'SUBMIT_UNKNOWN', 'PUBLISH_UNKNOWN', 'RECONCILING']) expect(boardColumn(s)).toBe('BLOCKED');
    expect(boardColumn('CANCELED')).toBe('DONE');
    expect(kstMonth('2026-11-30T16:00:00Z')).toBe('2026-12'); // 01:00 KST on Dec 1
    expect(kstDay(new Date('2026-12-12T16:00:00Z')).start.toISOString()).toBe('2026-12-12T15:00:00.000Z');
  });

  it('GET /v1/nav/counts: review waiting and unread notifications; non-staff refused', async () => {
    const r = await t.http().get('/v1/nav/counts').set('Cookie', viewer);
    expect(r.status).toBe(200);
    expect(r.body.review).toBe(1);
    // REVIEW_REQUIRED and BLOCKED/FAILED notifications were raised from the project states (once each).
    expect(r.body.notifications).toBe(2);
    expect((await t.http().get('/v1/nav/counts').set('Cookie', viewer)).body.notifications).toBe(2);
    const other = await t.http().get('/v1/nav/counts').set('Cookie', outsider);
    expect(other.body).toEqual({ review: 0, notifications: 0 });
    expect((await t.http().get('/v1/nav/counts')).status).toBe(401);
  });

  it('GET /v1/board: columns + blocked lane with reasons, cost where known', async () => {
    const r = await t.http().get('/v1/board').set('Cookie', viewer);
    expect(r.status).toBe(200);
    expect(r.body.columns.map((c: { key: string }) => c.key)).toEqual(['PLANNING', 'GENERATING', 'REVIEW', 'APPROVED', 'SCHEDULED', 'PUBLISHED']);
    const col = (k: string) => r.body.columns.find((c: { key: string }) => c.key === k);
    expect(col('REVIEW').cards.map((c: { id: string }) => c.id)).toEqual([reviewId]);
    expect(col('PLANNING').cards.map((c: { id: string }) => c.id)).toEqual([draftId]);
    expect(r.body.blocked.map((c: { id: string }) => c.id)).toEqual([blockedId]);
    expect(r.body.blocked[0].stateReasons.length).toBeGreaterThan(0);
    const card = col('REVIEW').cards[0];
    expect(card).toMatchObject({ purpose: 'ENTERTAINMENT', state: 'REVIEW_REQUIRED', location: 'LOCAL' });
    expect(typeof card.cost.committedKrw).toBe('number');
    expect(card.cost.maxCostKrw).toBe(examples.entertainment_dance.maxCostKrw);
    const filtered = await t.http().get('/v1/board?purpose=OWN_PRODUCT').set('Cookie', viewer);
    expect(filtered.body.columns.find((c: { key: string }) => c.key === 'REVIEW').cards).toEqual([]);
  });

  it('GET /v1/workers/local/queue: derived view, worker disconnected without a heartbeat', async () => {
    const r = await t.http().get('/v1/workers/local/queue').set('Cookie', viewer);
    expect(r.status).toBe(200);
    expect(r.body.worker.status).toBe('disconnected');
    expect(r.body.worker.lastHeartbeatAt).toBeNull();
    expect(r.body.source).toBe('derived');
    recordWorkerHeartbeat(t.ctx, 'ws_demo', { at: t.ctx.now(), device: 'test', models: ['m'] });
    expect((await t.http().get('/v1/workers/local/queue').set('Cookie', viewer)).body.worker.status).toBe('connected');
    recordWorkerHeartbeat(t.ctx, 'ws_demo', { at: new Date(Date.now() - 120_000) });
    expect((await t.http().get('/v1/workers/local/queue').set('Cookie', viewer)).body.worker.status).toBe('disconnected');
  });

  it('GET /v1/dashboard/summary: action counts, today posts, unknowns are null', async () => {
    const now = t.ctx.now();
    await t.ctx.store.posts.insert({
      workspaceId: 'ws_demo', projectId: reviewId, renderId: null, channelId: null, platform: 'YOUTUBE', kind: 'API', publishJobId: null, approvalId: null,
      url: null, externalPostId: null, state: 'SCHEDULED', stateReason: null, scheduledAtUtc: new Date(Math.min(now.getTime() + 60_000, kstDay(now).end.getTime() - 1)),
      scheduleLocal: null, publishedAt: null, removedAt: null, registeredBy: 'user_operator',
    });
    const r = await t.http().get('/v1/dashboard/summary').set('Cookie', viewer);
    expect(r.status).toBe(200);
    expect(r.body.counts).toMatchObject({ reviewWaiting: 1, conceptsWaiting: 0, claimCandidates: 0 });
    expect(r.body.counts.blocked + r.body.counts.failed).toBe(1);
    expect(r.body.inProduction).toMatchObject({ PLANNING: 1, REVIEW: 1 });
    expect(r.body.todayPosts).toHaveLength(1);
    expect(r.body.todayPosts[0]).toMatchObject({ projectId: reviewId, platform: 'YOUTUBE', state: 'SCHEDULED' });
    expect(r.body.gpu.status).toBe('disconnected');
    expect(r.body.commission7d).toEqual({ confirmedKrw: null, pendingKrw: null });
    expect(r.body.costs.monthlyCapKrw).toBeNull();
    expect(typeof r.body.costs.committedKrw).toBe('number');
    expect((await t.http().get('/v1/dashboard/summary').set('Cookie', outsider)).body.counts.reviewWaiting).toBe(0);
  });

  it('notifications: list/filter/paging, read, read-all, settings with mandatory kinds', async () => {
    await notify(t.ctx, 'ws_demo', { kind: 'RIGHTS_EXPIRING', severity: 'warning', entityType: 'rights', entityId: 'rights_demo', title: '권리 만료 임박', dedupeKey: 'test:rights' });
    const list = await t.http().get('/v1/notifications?limit=2').set('Cookie', viewer);
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(3);
    expect(list.body.items).toHaveLength(2);
    expect(list.body.nextCursor).toBe('2');
    expect((await t.http().get('/v1/notifications?cursor=2').set('Cookie', viewer)).body.items).toHaveLength(1);
    const review = await t.http().get('/v1/notifications?kind=REVIEW_REQUIRED').set('Cookie', viewer);
    expect(review.body.items).toHaveLength(1);
    expect(review.body.items[0]).toMatchObject({ entityId: reviewId, href: `/review/${reviewId}`, readAt: null });
    expect((await t.http().get('/v1/notifications?kind=NOPE').set('Cookie', viewer)).status).toBe(422);

    const read = await t.http().post(`/v1/notifications/${review.body.items[0].id}/read`).set('Cookie', viewer);
    expect(read.status).toBe(200);
    expect(read.body.readAt).not.toBeNull();
    expect((await t.http().get('/v1/notifications?unread=true').set('Cookie', viewer)).body.total).toBe(2);
    expect((await t.http().post(`/v1/notifications/${review.body.items[0].id}/read`).set('Cookie', outsider)).status).toBe(404);
    const all = await t.http().post('/v1/notifications/read-all').set('Cookie', op);
    expect(all.body.updated).toBe(2);
    expect((await t.http().get('/v1/nav/counts').set('Cookie', op)).body.notifications).toBe(0);

    const s = await t.http().get('/v1/notifications/settings').set('Cookie', viewer);
    expect(s.body.settings.find((x: { kind: string }) => x.kind === 'FAILED')).toEqual({ kind: 'FAILED', enabled: true, mandatory: true });
    expect((await t.http().put('/v1/notifications/settings').set('Cookie', viewer).send({ PRICE_CHANGED: false })).status).toBe(403);
    const bad = await t.http().put('/v1/notifications/settings').set('Cookie', op).send({ settings: [{ kind: 'TOKEN_EXPIRING', enabled: false }] });
    expect(bad.status).toBe(422);
    const ok = await t.http().put('/v1/notifications/settings').set('Cookie', op).send({ settings: [{ kind: 'PRICE_CHANGED', enabled: false }] });
    expect(ok.status).toBe(200);
    expect(ok.body.settings.find((x: { kind: string }) => x.kind === 'PRICE_CHANGED').enabled).toBe(false);
    // Switched-off kinds are not created; mandatory ones always are.
    expect(await notify(t.ctx, 'ws_demo', { kind: 'PRICE_CHANGED', entityType: 'offer', entityId: 'o', title: 'x', dedupeKey: 'test:price' })).toBeUndefined();
    expect(await notify(t.ctx, 'ws_demo', { kind: 'TOKEN_EXPIRING', entityType: 'channel', entityId: 'c', title: 'x', dedupeKey: 'test:token' })).toBeDefined();
  });

  it('GET /v1/costs: per project max/committed/settled + totals; month filter', async () => {
    const r = await t.http().get('/v1/costs').set('Cookie', viewer);
    expect(r.status).toBe(200);
    expect(r.body.projects).toHaveLength(3);
    const row = r.body.projects.find((p: { projectId: string }) => p.projectId === reviewId);
    expect(row.maxCostKrw).toBe(examples.entertainment_dance.maxCostKrw);
    expect(r.body.totals.committedKrw).toBe(r.body.projects.reduce((s: number, p: { committedKrw: number }) => s + p.committedKrw, 0));
    expect(r.body.caps).toEqual({ dailyKrw: null, monthlyKrw: null });
    const month = kstMonth(t.ctx.now());
    expect(r.body.months).toContain(month);
    expect((await t.http().get(`/v1/costs?month=${month}`).set('Cookie', viewer)).body.projects).toHaveLength(3);
    expect((await t.http().get('/v1/costs?month=2000-01').set('Cookie', viewer)).body.projects).toHaveLength(0);
    expect((await t.http().get('/v1/costs?month=bad').set('Cookie', viewer)).status).toBe(422);
  });

  it('POST /v1/projects/:id/cancel: viewer 403, outsider 404, operator cancels with the real state', async () => {
    expect((await t.http().post(`/v1/projects/${draftId}/cancel`).set('Cookie', viewer)).status).toBe(403);
    expect((await t.http().post(`/v1/projects/${draftId}/cancel`).set('Cookie', outsider)).status).toBe(404);
    const r = await t.http().post(`/v1/projects/${draftId}/cancel`).set('Cookie', op);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: draftId, state: 'CANCELED', column: 'DONE' });
    const b = await t.http().get('/v1/board').set('Cookie', owner);
    expect(b.body.columns.flatMap((c: { cards: { id: string }[] }) => c.cards).some((c: { id: string }) => c.id === draftId)).toBe(false);
    expect((await t.http().post(`/v1/projects/${draftId}/cancel`).set('Cookie', op)).status).toBe(409);
  });
});
