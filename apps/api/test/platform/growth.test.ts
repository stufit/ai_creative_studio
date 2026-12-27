import { completeReview } from '../../../../tests/e2e/helpers';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO } from '@acs/orchestrator';
import { postViews7d } from '../../src/platform/growth/metrics';
import { CoupangPartnersAdapter, MockPartnersAdapter, signRequest } from '../../src/platform/growth/partners';
import { growthRepo } from '../../src/platform/growth/repo';
import { SUBID_MAX, isValidSubId, makeSubId, parseSubId, subIdIssues, uniqueSubId } from '../../src/platform/growth/subid';
import { DEFAULT_FLAGS, mergeFlags } from '../../src/platform/flags';
import { platformApp } from './helpers';

const examples = JSON.parse(readFileSync(resolve(__dirname, '../../../../project.examples.json'), 'utf8'));
type T = Awaited<ReturnType<typeof platformApp>>;

/** An approved own-product video bound to YouTube + Instagram, and the approval event review would emit. */
async function approvedVideo(t: T) {
  const p = await t.studio.createProject(DEMO.operator, examples.own_product);
  await t.studio.runProject(DEMO.operator, p.id, `run-${p.id}`);
  await t.studio.drain();
  const cur = await t.studio.getProject(DEMO.operator, p.id);
  expect(cur.state).toBe('REVIEW_REQUIRED');
  const approval = await t.studio.approveRender(DEMO.owner, p.id, { reviewId: (await completeReview(t.studio, DEMO.owner, p.id)).id, renderId: cur.renderId!, channelIds: ['ch_youtube', 'ch_instagram'] });
  const event = { actor: DEMO.owner, projectId: p.id, renderId: cur.renderId!, approvalId: approval.id, channelIds: ['ch_youtube', 'ch_instagram'] };
  return { projectId: p.id, approval, event };
}

const noRedirect = (res: { status: number; headers: Record<string, unknown> }) => {
  expect(res.status < 300 || res.status >= 400).toBe(true);
  expect(res.headers.location).toBeUndefined();
  expect(res.headers['set-cookie']).toBeUndefined();
};

describe('growth: subId rules', () => {
  it('format `{yt|ig|tt|ot}_{8-char video key}_{placement}`, [A-Za-z0-9_] only, short', async () => {
    const pid = 'ABC12345-6789-4def-8abc-0123456789ab';
    expect(makeSubId(pid, 'YOUTUBE', 'desc')).toBe('yt_abc12345_desc');
    expect(makeSubId(pid, 'INSTAGRAM', 'profile')).toBe('ig_abc12345_profile');
    expect(parseSubId('tt_abc12345_pin')).toEqual({ platform: 'TIKTOK', videoKey: 'abc12345', placement: 'pin' });
    for (const bad of ['', 'yt-abc', 'yt_abc 1', 'yt_abc_가', 'a'.repeat(SUBID_MAX + 1), 'yt_abc;drop']) expect(isValidSubId(bad)).toBe(false);
    expect(subIdIssues('yt_abc12345_desc')).toEqual([]);
    expect(() => makeSubId(pid, 'YOUTUBE', 'Bad-Placement')).toThrow();
    // Another video with the same 8-char prefix: the key grows instead of sharing a subId.
    const other = 'abc12345-ffff-4fff-8fff-ffffffffffff';
    const taken = async (s: string) => (s === 'yt_abc12345_profile' ? { projectId: other } : undefined);
    expect(await uniqueSubId(taken, pid, 'YOUTUBE', 'profile')).toBe('yt_abc1234567_profile');
    expect(await uniqueSubId(taken, other, 'YOUTUBE', 'profile')).toBe('yt_abc12345_profile');
  });
});

describe('growth: partners adapter', () => {
  it('real adapter refuses while the API flag is off (and still refuses when on, until verified); mock is offline and deterministic', async () => {
    const off = new CoupangPartnersAdapter(DEFAULT_FLAGS);
    await expect(off.deeplink(['https://www.coupang.com/vp/products/1'], 'yt_abc12345_desc')).rejects.toMatchObject({ code: 'EXTERNAL_CALL_BLOCKED', reason: 'PARTNERS_API_DISABLED' });
    await expect(off.reports('2026-12-01', '2026-12-02', [])).rejects.toMatchObject({ reason: 'PARTNERS_API_DISABLED' });
    const on = new CoupangPartnersAdapter(mergeFlags(DEFAULT_FLAGS, { partners: { apiEnabled: true } }), { accessKey: 'ak', secretKey: 'sk' });
    await expect(on.deeplink(['https://www.coupang.com/vp/products/1'], 'yt_abc12345_desc')).rejects.toMatchObject({ reason: 'PARTNERS_API_UNVERIFIED' });
    expect(on.deeplinkRequest(['https://www.coupang.com/vp/products/1'], 'yt_abc12345_desc', new Date('2026-12-12T01:02:03Z'))).toMatchObject({
      method: 'POST', path: '/v2/providers/affiliate_open_api/apis/openapi/v1/deeplink', body: { coupangUrls: ['https://www.coupang.com/vp/products/1'], subId: 'yt_abc12345_desc' },
    });
    expect(signRequest({ accessKey: 'ak', secretKey: 'sk' }, 'POST', '/p', '', new Date('2026-12-12T01:02:03Z'))).toMatch(/^CEA algorithm=HmacSHA256, access-key=ak, signed-date=261212T010203Z, signature=[0-9a-f]{64}$/);
    const mock = new MockPartnersAdapter();
    const [a] = await mock.deeplink(['https://www.coupang.com/vp/products/1'], 'yt_abc12345_desc');
    expect(a!.shortenUrl).toMatch(/^https:\/\/partners-mock\.invalid\//);
    await expect(mock.deeplink(['https://evil.example/x'], 'yt_abc12345_desc')).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await mock.reports('2026-12-01', '2026-12-03', ['yt_a_profile'])).toEqual(await mock.reports('2026-12-01', '2026-12-03', ['yt_a_profile']));
  });
});

describe('growth: tracking links, landing, beacon, reports', () => {
  let t: T;
  let owner: string, op: string, viewer: string;
  let video: Awaited<ReturnType<typeof approvedVideo>>;
  beforeAll(async () => {
    t = await platformApp();
    [owner, op, viewer] = await Promise.all([t.login('owner@demo.local'), t.login('operator@demo.local'), t.login('viewer@demo.local')]);
    video = await approvedVideo(t);
  });
  afterAll(() => t.app.close());

  const links = async () => (await t.http().get(`/v1/tracking-links?projectId=${video.projectId}`).set('Cookie', op)).body.links as { id: string; subId: string; platform: string; placement: string; status: string; officialUrl: string | null }[];

  it('approval.granted issues one link per platform × placement, idempotently; entertainment videos get none', async () => {
    await t.ctx.events.emit('approval.granted', video.event);
    await t.ctx.events.emit('approval.granted', video.event); // duplicate delivery
    const l = await links();
    expect(l.map((x) => `${x.platform}/${x.placement}`).sort()).toEqual(['INSTAGRAM/profile', 'YOUTUBE/desc', 'YOUTUBE/profile']);
    const key = video.projectId.replace(/-/g, '').toLowerCase().slice(0, 8);
    expect(l.map((x) => x.subId).sort()).toEqual([`ig_${key}_profile`, `yt_${key}_desc`, `yt_${key}_profile`]);
    expect(l.every((x) => x.status === 'ACTIVE' && x.officialUrl === null)).toBe(true);
    expect(await t.ctx.store.trackingLinks.count('ws_demo')).toBe(3);

    const ent = await t.studio.createProject(DEMO.operator, examples.entertainment_dance);
    await t.ctx.events.emit('approval.granted', { ...video.event, projectId: ent.id, approvalId: video.approval.id });
    expect(await t.ctx.store.trackingLinks.count('ws_demo', { projectId: ent.id })).toBe(0);
  });

  it('approval.revoked disables the links; a new approval re-activates the same subIds', async () => {
    const before = (await links()).map((x) => x.subId).sort();
    await t.ctx.events.emit('approval.revoked', { actor: DEMO.owner, projectId: video.projectId, reason: 'CAPTION_CHANGED' });
    expect((await links()).every((x) => x.status === 'DISABLED')).toBe(true);
    // An approval id the Studio does not know (or a voided one) issues nothing.
    await t.ctx.events.emit('approval.granted', { ...video.event, approvalId: '00000000-0000-4000-8000-000000000001' });
    expect((await links()).every((x) => x.status === 'DISABLED')).toBe(true);
    // A valid approval (here: the same one delivered again, as after a re-approval) re-activates the same links.
    await t.ctx.events.emit('approval.granted', video.event);
    const after = await links();
    expect(after.map((x) => x.subId).sort()).toEqual(before);
    expect(after.every((x) => x.status === 'ACTIVE')).toBe(true);
    expect(after.length).toBe(3);
  });

  it('roles: viewer reads, cannot edit; operator sets the official link (https only)', async () => {
    const [l] = await links();
    expect((await t.http().get('/v1/tracking-links').set('Cookie', viewer)).status).toBe(200);
    expect((await t.http().patch(`/v1/tracking-links/${l!.id}`).set('Cookie', viewer).send({ officialUrl: 'https://link.coupang.com/a/x' })).status).toBe(403);
    expect((await t.http().patch(`/v1/tracking-links/${l!.id}`).set('Cookie', op).send({ officialUrl: 'javascript:alert(1)' })).status).toBe(422);
    expect((await t.http().get('/v1/tracking-links')).status).toBe(401);
  });

  it('landing: 404 unless registered as a Partners activity page (D2); cards only link on click, with disclosures; never a redirect', async () => {
    const put = await t.http().put('/v1/landing-page').set('Cookie', op).send({ handle: 'demo-picks', title: '데모 추천' });
    expect(put.status).toBe(200);
    expect(put.body.public).toBe(false);
    expect(put.body.blockers).toEqual(['LANDING_DISABLED', 'ACTIVITY_URL_MISSING', 'ACTIVITY_REGISTRATION_UNCHECKED']);
    const r1 = await t.http().get('/v1/public/landing/demo-picks');
    expect(r1.status).toBe(404); noRedirect(r1);
    await t.http().put('/v1/platform/settings').set('Cookie', owner).send({ landing: { enabled: true, partnersActivityUrl: 'https://studio.example.invalid/l/demo-picks' } });
    const r2 = await t.http().get('/v1/public/landing/demo-picks');
    expect(r2.status).toBe(404); noRedirect(r2);
    await t.http().put('/v1/platform/settings').set('Cookie', owner).send({ landing: { partnersActivityRegisteredAt: '2026-12-12T00:00:00Z' } });
    const r3 = await t.http().get('/v1/public/landing/demo-picks?src=yt');
    expect(r3.status).toBe(200); noRedirect(r3);
    expect(r3.body.disclosure).toContain('쿠팡 파트너스');
    expect(r3.body.cards).toEqual([]); // no official link yet → no dead card

    const yt = (await links()).find((x) => x.platform === 'YOUTUBE' && x.placement === 'profile')!;
    const ig = (await links()).find((x) => x.platform === 'INSTAGRAM')!;
    await t.http().patch(`/v1/tracking-links/${yt.id}`).set('Cookie', op).send({ officialUrl: 'https://link.coupang.com/a/ytlink' }).expect(200);
    await t.http().patch(`/v1/tracking-links/${ig.id}`).set('Cookie', op).send({ officialUrl: 'https://link.coupang.com/a/iglink' }).expect(200);
    const yv = await t.http().get('/v1/public/landing/demo-picks?src=yt');
    const iv = await t.http().get('/v1/public/landing/demo-picks?src=ig');
    expect(yv.body.cards).toHaveLength(1);
    expect(yv.body.cards[0]).toMatchObject({ href: 'https://link.coupang.com/a/ytlink', host: 'link.coupang.com', available: true });
    expect(yv.body.cards[0].disclosure).toBeTruthy();
    expect(iv.body.cards[0].href).toBe('https://link.coupang.com/a/iglink');
    noRedirect(yv);

    // Sold out → shown as not purchasable, no link.
    await t.http().patch(`/v1/tracking-links/${yt.id}`).set('Cookie', op).send({ status: 'SOLD_OUT' }).expect(200);
    const so = await t.http().get('/v1/public/landing/demo-picks?src=yt');
    expect(so.body.cards[0]).toMatchObject({ href: null, available: false, unavailableReason: '품절' });
    await t.http().patch(`/v1/tracking-links/${yt.id}`).set('Cookie', op).send({ status: 'ACTIVE' }).expect(200);

    // Hidden by the operator → off the public page.
    await t.http().put('/v1/landing-page/cards').set('Cookie', op).send({ cards: [{ projectId: video.projectId, visible: false, hiddenReason: '테스트' }] }).expect(200);
    expect((await t.http().get('/v1/public/landing/demo-picks')).body.cards).toEqual([]);
    await t.http().put('/v1/landing-page/cards').set('Cookie', op).send({ cards: [{ projectId: video.projectId, visible: true }] }).expect(200);
    expect((await t.http().get('/v1/public/landing/unknown-handle')).status).toBe(404);
  });

  it('beacon: click stores no IP / UA / cookie, dwell needs consent, retries are idempotent, never a redirect', async () => {
    const card = (await t.http().get('/v1/public/landing/demo-picks?src=yt')).body.cards[0];
    const click = await t.http().post('/v1/public/landing/demo-picks/events').set('X-Forwarded-For', '203.0.113.9').set('User-Agent', 'probe-agent')
      .send({ type: 'click', eventId: 'evt-00000001', itemId: card.id, src: 'yt', consent: false });
    expect(click.status).toBe(202); noRedirect(click);
    expect(click.body).toEqual({ recorded: true });
    const again = await t.http().post('/v1/public/landing/demo-picks/events').send({ type: 'click', eventId: 'evt-00000001', itemId: card.id, src: 'yt', consent: false });
    expect(again.body).toEqual({ recorded: false });
    const noConsent = await t.http().post('/v1/public/landing/demo-picks/events').send({ type: 'dwell', eventId: 'evt-00000002', consent: false, dwellMs: 15000 });
    expect(noConsent.status).toBe(422); noRedirect(noConsent);
    expect((await t.http().post('/v1/public/landing/demo-picks/events').send({ type: 'dwell', eventId: 'evt-00000003', consent: true, dwellMs: 15000 })).status).toBe(202);
    expect((await t.http().post('/v1/public/landing/demo-picks/events').send({ type: 'click', eventId: 'evt-00000004', itemId: 'nope' })).status).toBe(422);

    const rows = await growthRepo(t.ctx).clicks('ws_demo');
    expect(rows).toHaveLength(2);
    const stored = JSON.stringify(rows);
    expect(stored).not.toContain('203.0.113.9');
    expect(stored).not.toContain('probe-agent');
    for (const r of rows) expect(Object.keys(r).sort()).toEqual(['attributionMethod', 'consentScope', 'createdAt', 'eventId', 'id', 'landingPageId', 'occurredAt', 'srcPlatform', 'trackingLinkId', 'workspaceId']);
    expect(rows.find((r) => r.eventId === 'evt-00000001')).toMatchObject({ attributionMethod: 'LANDING_CLICK', consentScope: 'NONE', srcPlatform: 'yt' });
    expect(rows.find((r) => r.eventId === 'evt-00000003')).toMatchObject({ attributionMethod: 'DWELL:10to30s', consentScope: 'ANALYTICS', trackingLinkId: null });
  });

  it('metrics are null (not 0) before any data', async () => {
    const s = await t.http().get('/v1/performance/summary').set('Cookie', viewer);
    expect(s.status).toBe(200);
    expect(s.body.kpi).toMatchObject({ views: null, partnerClicks: null, purchases: null, pendingKrw: null, confirmedKrw: null, contributionKrw: null, ctr: null });
    expect(s.body.kpi.landingClicks).toBe(1); // the landing is live and recorded one click
    const v = await t.http().get('/v1/performance/videos').set('Cookie', viewer);
    const row = v.body.rows.find((r: { projectId: string }) => r.projectId === video.projectId);
    expect(row.platforms.find((p: { platform: string }) => p.platform === 'YOUTUBE')).toMatchObject({ views7d: null, purchases: null, pendingKrw: null, attribution: 'SUBID' });
    expect(v.body.accountTotal).toMatchObject({ purchases: null, pendingKrw: null });
    expect(await postViews7d(t.ctx, 'ws_demo', ['00000000-0000-4000-8000-00000000abcd'])).toEqual({ '00000000-0000-4000-8000-00000000abcd': null });
  });

  it('manual post metrics (source MANUAL) feed views 7d', async () => {
    const post = await t.ctx.store.posts.insert({
      workspaceId: 'ws_demo', projectId: video.projectId, renderId: null, channelId: 'ch_youtube', platform: 'YOUTUBE', kind: 'MANUAL_SYSTEM', publishJobId: null, approvalId: video.approval.id,
      url: 'https://youtube.com/shorts/demo', externalPostId: null, state: 'PUBLISHED', stateReason: null, scheduledAtUtc: null, scheduleLocal: null, publishedAt: new Date(Date.now() - 86_400_000),
      removedAt: null, registeredBy: 'user_operator',
    });
    expect((await t.http().post(`/v1/performance/posts/${post.id}/metrics`).set('Cookie', viewer).send({ views: 10 })).status).toBe(403);
    expect((await t.http().post(`/v1/performance/posts/${post.id}/metrics`).set('Cookie', op).send({ views: -1 })).status).toBe(422);
    const m = await t.http().post(`/v1/performance/posts/${post.id}/metrics`).set('Cookie', op).send({ views: 1234 });
    expect(m.status).toBe(201);
    expect(m.body).toMatchObject({ views: 1234, likes: null, source: 'MANUAL' });
    expect(await postViews7d(t.ctx, 'ws_demo', [post.id])).toEqual({ [post.id]: 1234 });
    expect((await t.http().get('/v1/performance/summary').set('Cookie', op)).body.kpi.views).toBe(1234);
  });

  const today = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
  const csv = (lines: string[]) => ['날짜,주문번호,상품ID,subId,수량,구매액,수수료,상태', ...lines].join('\n');

  it('CSV dry run shows matched / unmatched lines and writes nothing; commit writes; re-upload adds nothing', async () => {
    const [yt] = (await links()).filter((x) => x.platform === 'YOUTUBE' && x.placement === 'profile');
    const d = today();
    const file = csv([`${d},O-1,P-1,${yt!.subId},1,"30,000",900,주문`, `${d},O-2,P-1,${yt!.subId},1,20000,600,주문`, `${d},O-3,P-2,zz_unknown_x,1,10000,300,주문`, 'not-a-date,O-4,P-3,,1,1,1,주문']);
    const dry = await t.http().post('/v1/performance/report-imports').set('Cookie', op).send({ csv: file });
    expect(dry.status).toBe(200);
    expect(dry.body.dryRun).toBe(true);
    expect(dry.body.counts).toMatchObject({ new: 3, matched: 2, unmatched: 1, errors: 1, unchanged: 0 });
    expect(dry.body.totals.pendingKrw).toBe(1800);
    expect(dry.body.lines.find((l: { line: number }) => l.line === 4)).toMatchObject({ matched: false, attributionLevel: 'ACCOUNT' });
    expect(await growthRepo(t.ctx).revenue('ws_demo')).toHaveLength(0);
    expect((await t.http().post('/v1/performance/report-imports').set('Cookie', viewer).send({ csv: file, dryRun: false })).status).toBe(403);

    const commit = await t.http().post('/v1/performance/report-imports').set('Cookie', op).send({ csv: file, dryRun: false });
    expect(commit.body).toMatchObject({ dryRun: false, appended: 3 });
    expect(commit.body.importId).toBeTruthy();
    expect(await growthRepo(t.ctx).revenue('ws_demo')).toHaveLength(3);

    const again = await t.http().post('/v1/performance/report-imports').set('Cookie', op).send({ csv: file, dryRun: false });
    expect(again.body.counts).toMatchObject({ new: 0, unchanged: 3 });
    expect(again.body.appended).toBe(0);
    expect(again.body.importId).toBe(commit.body.importId);
    expect(await growthRepo(t.ctx).revenue('ws_demo')).toHaveLength(3);

    const s = (await t.http().get('/v1/performance/summary').set('Cookie', op)).body.kpi;
    expect(s).toMatchObject({ purchases: 3, pendingKrw: 1800, confirmedKrw: 0, canceled: 0 });
    const v = (await t.http().get('/v1/performance/videos').set('Cookie', op)).body;
    expect(v.rows.find((r: { projectId: string }) => r.projectId === video.projectId).platforms.find((p: { platform: string }) => p.platform === 'YOUTUBE'))
      .toMatchObject({ purchases: 2, pendingKrw: 1500 });
    expect(v.accountTotal).toMatchObject({ purchases: 1, pendingKrw: 300 });
  });

  it('re-sync with corrections appends deltas only; a cancel is an adjustment event; status never moves back', async () => {
    const [yt] = (await links()).filter((x) => x.platform === 'YOUTUBE' && x.placement === 'profile');
    const d = today();
    // O-1 confirmed, O-2 amount corrected 600 → 500, O-3 unchanged.
    const resync = csv([`${d},O-1,P-1,${yt!.subId},1,30000,900,확정`, `${d},O-2,P-1,${yt!.subId},1,20000,500,주문`, `${d},O-3,P-2,zz_unknown_x,1,10000,300,주문`]);
    const r = await t.http().post('/v1/performance/report-imports').set('Cookie', op).send({ csv: resync, dryRun: false });
    expect(r.body.counts).toMatchObject({ new: 0, revised: 2, unchanged: 1 });
    const ev = await growthRepo(t.ctx).revenue('ws_demo');
    const o1 = ev.filter((e) => e.externalEventId.startsWith('ord|O-1|')).sort((a, b) => a.revision - b.revision);
    expect(o1.map((e) => [e.type, e.status, e.amountMinor])).toEqual([['ORDER', 'PENDING', 900], ['ADJUSTMENT', 'PENDING', -900], ['ADJUSTMENT', 'CONFIRMED', 900]]);
    const o2 = ev.filter((e) => e.externalEventId.startsWith('ord|O-2|')).sort((a, b) => a.revision - b.revision);
    expect(o2.map((e) => [e.type, e.status, e.amountMinor])).toEqual([['ORDER', 'PENDING', 600], ['ADJUSTMENT', 'PENDING', -100]]);

    // Cancel O-2 (cancel report, different date).
    const cancel = ['date,orderId,productId,subId,commission,status', `${d},O-2,P-1,${yt!.subId},-500,cancel`].join('\n');
    const c = await t.http().post('/v1/performance/report-imports').set('Cookie', op).send({ csv: cancel, dryRun: false });
    expect(c.body.counts).toMatchObject({ canceled: 1 });
    const o2b = (await growthRepo(t.ctx).revenue('ws_demo')).filter((e) => e.externalEventId.startsWith('ord|O-2|')).sort((a, b) => a.revision - b.revision);
    expect(o2b.slice(2).map((e) => [e.type, e.status, e.amountMinor])).toEqual([['CANCEL_ADJUSTMENT', 'PENDING', -500], ['CANCEL_ADJUSTMENT', 'REVERSED', 500]]);
    // Re-syncing the old order line must not un-cancel it.
    const back = await t.http().post('/v1/performance/report-imports').set('Cookie', op).send({ csv: resync, dryRun: false });
    expect(back.body.appended).toBe(0);
    // Append-only: earlier events are untouched.
    expect((await growthRepo(t.ctx).revenue('ws_demo')).filter((e) => e.externalEventId.startsWith('ord|O-2|'))).toHaveLength(4);
    const s = (await t.http().get('/v1/performance/summary').set('Cookie', op)).body.kpi;
    expect(s).toMatchObject({ purchases: 2, pendingKrw: 300, confirmedKrw: 900, reversedKrw: 500, canceled: 1 });
  });

  it('click report CSV upserts per subId per day; partners sync is refused while the API is off and idempotent with the mock', async () => {
    const [yt] = (await links()).filter((x) => x.platform === 'YOUTUBE' && x.placement === 'profile');
    const d = today();
    const clicks = (n: number) => ['날짜,subId,클릭수', `${d},${yt!.subId},${n}`].join('\n');
    await t.http().post('/v1/performance/report-imports').set('Cookie', op).send({ csv: clicks(10), dryRun: false }).expect(200);
    const second = await t.http().post('/v1/performance/report-imports').set('Cookie', op).send({ csv: clicks(12), dryRun: false });
    expect(second.body.counts).toMatchObject({ revised: 1 });
    expect((await t.http().get('/v1/performance/summary').set('Cookie', op)).body.kpi.partnerClicks).toBe(12);

    const off = await t.http().post('/v1/performance/partners-sync').set('Cookie', op).send({ days: 7 });
    expect([off.status, off.body.reason]).toEqual([409, 'PARTNERS_API_DISABLED']);
    await t.http().put('/v1/platform/settings').set('Cookie', owner).send({ partners: { mockAdapter: true } }).expect(200);
    const s1 = await t.http().post('/v1/performance/partners-sync').set('Cookie', op).send({ days: 14 });
    expect(s1.status).toBe(200);
    expect(s1.body.source).toBe('PARTNERS_MOCK');
    const n1 = (await growthRepo(t.ctx).revenue('ws_demo')).length;
    const s2 = await t.http().post('/v1/performance/partners-sync').set('Cookie', op).send({ days: 14 });
    expect(s2.body.appended).toBe(0);
    expect((await growthRepo(t.ctx).revenue('ws_demo')).length).toBe(n1);

    const dl = await t.http().post(`/v1/tracking-links/${yt!.id}/deeplink`).set('Cookie', op).send({ productUrl: 'https://www.coupang.com/vp/products/123' });
    expect(dl.status).toBe(200);
    expect(dl.body).toMatchObject({ adapter: 'mock' });
    expect(dl.body.officialUrl).toMatch(/^https:\/\/partners-mock\.invalid\//);
  });
});
