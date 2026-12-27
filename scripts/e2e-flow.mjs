#!/usr/bin/env node
/**
 * End-to-end platform-web flow, driven through the API exactly as the web screens call it (apps/web/lib/api-*.ts).
 *   node scripts/e2e-flow.mjs --base http://127.0.0.1:4100 [--email e2e-owner@demo.local] [--password demo1234]
 * Mock providers only; every created id/handle/url is unique per run, so it can be re-run against a persistent DB.
 * Prints one line per step (✓/✗/–) and exits 1 when any step failed.
 */
import { deflateSync } from 'node:zlib';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', 'http://127.0.0.1:4100').replace(/\/$/, '');
const EMAIL = arg('email', 'e2e-owner@demo.local');
const PASSWORD = arg('password', 'demo1234');
const UNTIL = arg('until', null); // stop after the step whose name starts with this prefix (e.g. --until 3.3)
let stopped = false;
const RUN = Date.now().toString(36);
const RUN_NUM = String(Date.now()).slice(-9);

// ------------------------------------------------------------------ http
let cookie = '';
class HttpError extends Error {
  constructor(status, data) { super(`${status} ${data?.code ?? ''} ${data?.reason ?? ''} ${data?.message ?? ''} ${data?.issues ? JSON.stringify(data.issues).slice(0, 200) : ''}`.replace(/\s+/g, ' ').trim()); this.status = status; this.data = data; }
}
async function req(method, path, { body, raw, auth = true, expect } = {}) {
  const headers = { Accept: 'application/json' };
  if (auth && cookie) headers.Cookie = cookie;
  let payload;
  if (raw) { headers['Content-Type'] = 'application/octet-stream'; payload = raw; }
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(`${BASE}${path}`, { method, headers, body: payload, redirect: 'manual' });
  const sc = res.headers.getSetCookie?.() ?? [];
  for (const c of sc) if (c.startsWith('acs_session=')) cookie = c.split(';')[0];
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { message: text.slice(0, 200) }; }
  if (expect !== undefined) {
    if (res.status !== expect) throw new HttpError(res.status, { ...(data ?? {}), message: `expected ${expect}: ${data?.message ?? ''}` });
    return { status: res.status, data };
  }
  if (!res.ok) throw new HttpError(res.status, data);
  return { status: res.status, data };
}
const get = (p, o) => req('GET', p, o).then((r) => r.data);
const post = (p, body, o) => req('POST', p, { ...o, body }).then((r) => r.data);
const put = (p, body) => req('PUT', p, { body }).then((r) => r.data);
const enc = encodeURIComponent;

// ------------------------------------------------------------------ steps
const results = [];
const S = {}; // shared state between steps
async function step(name, needs, fn) {
  if (stopped) return;
  const missing = needs.filter((k) => S[k] === undefined || S[k] === null);
  if (missing.length) { results.push({ name, ok: null }); console.log(`– ${name} (skipped: needs ${missing.join(', ')})`); return; }
  const t = Date.now();
  try {
    const note = await fn();
    results.push({ name, ok: true });
    console.log(`✓ ${name}${note ? ` — ${note}` : ''} (${Date.now() - t}ms)`);
  } catch (e) {
    results.push({ name, ok: false, err: e.message });
    console.log(`✗ ${name} — ${e.status ?? 'ERR'} ${e.message}`.slice(0, 400));
  }
  if (UNTIL && name.startsWith(UNTIL)) { stopped = true; console.log(`(stopped after ${name}; ids: ${JSON.stringify({ projectId: S.projectId, ownProductId: S.ownProductId })})`); }
}
const assert = (c, m) => { if (!c) throw new Error(m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ tiny PNGs
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** w×h PNG, colour type 2 (RGB) or 6 (RGBA). `seed` varies the pixels so every run uploads new bytes. */
function png(w, h, alpha, seed) {
  const bpp = alpha ? 4 : 3;
  const rows = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * bpp);
    for (let x = 0; x < w; x++) {
      const o = 1 + x * bpp;
      row[o] = (x * 40 + seed) & 0xff; row[o + 1] = (y * 40 + seed * 7) & 0xff; row[o + 2] = (seed * 13) & 0xff;
      if (alpha) row[o + 3] = (x + y) % 2 ? 0 : 255;
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = alpha ? 6 : 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
const seed = Date.now() % 251;

// ------------------------------------------------------------------ flow
async function main() {
  console.log(`e2e-flow against ${BASE} (run ${RUN})`);

  // 1. login
  await step('1 login', [], async () => {
    const me = await post('/v1/auth/login', { email: EMAIL, password: PASSWORD });
    assert(cookie, 'no session cookie');
    S.me = me;
    return `${me.user?.email ?? EMAIL} ws=${me.workspace?.id ?? me.workspaceId ?? '?'}`;
  });

  // 2. catalog
  await step('2.0 brands (pick brand version)', ['me'], async () => {
    let { brands } = await get('/v1/brands');
    if (!brands.length || !brands[0].versions?.length) brands = [await post('/v1/brands', { name: `E2E 브랜드 ${RUN}`, tone: '담백하게' })];
    S.brandVersionId = brands[0].versions.at(-1).id;
    return `brandVersion=${S.brandVersionId}`;
  });
  await step('2.1 rights record + approve', ['me'], async () => {
    const r = await post('/v1/rights', {
      label: `E2E 직접 촬영 ${RUN}`, subjectType: 'OWN_PHOTO', commercialAllowed: true, generativeProcessingAllowed: true, externalTransferAllowed: false,
      allowedPlatforms: ['YOUTUBE_SHORTS', 'INSTAGRAM_REELS', 'TIKTOK'], expiresAt: null,
    });
    const a = await post(`/v1/rights/${enc(r.id)}/review`, { decision: 'APPROVED' });
    assert(a.status === 'APPROVED', `status ${a.status}`);
    S.rightsId = r.id;
    return r.id;
  });
  await step('2.2a coupang parse-url', ['me'], async () => {
    S.coupangUrl = `https://www.coupang.com/vp/products/${RUN_NUM}?itemId=${RUN_NUM}1&vendorItemId=${RUN_NUM}2&q=x`;
    const p = await post('/v1/commerce/coupang/parse-url', { url: S.coupangUrl });
    assert(p.productId === RUN_NUM && p.requested === false && p.infoSource === 'MANUAL', JSON.stringify(p));
    return `productId=${p.productId} partnersApi=${p.partnersApi?.reason}`;
  });
  await step('2.2b create product from coupang URL (manual info)', ['brandVersionId', 'rightsId', 'coupangUrl'], async () => {
    const r = await post('/v1/products', {
      entry: 'COUPANG_URL', url: S.coupangUrl, name: `E2E 쿠팡 상품 ${RUN}`, category: 'GENERAL', priceKrw: 19900, officialLink: `https://link.coupang.com/a/e2e${RUN}`,
      brandVersionId: S.brandVersionId, rightsId: S.rightsId, claimText: '가볍고 튼튼합니다. 최저가 보장! 방수 기능이 있습니다.',
    });
    assert(r.version?.variants?.length === 1, 'variants');
    S.coupangProductId = r.productId;
    return `product=${r.productId} candidates=${r.candidates.length}`;
  });
  await step('2.2c duplicate coupang product → 409', ['coupangProductId'], async () => {
    await req('POST', '/v1/products', { expect: 409, body: { entry: 'COUPANG_URL', url: S.coupangUrl, name: 'dup', category: 'GENERAL', brandVersionId: S.brandVersionId, rightsId: S.rightsId } });
  });
  await step('2.3 upload own photo (PNG)', ['rightsId'], async () => {
    const q = new URLSearchParams({ kind: 'PRODUCT_IMAGE', origin: 'OWN_PHOTO', rightsId: S.rightsId, filename: `front-${RUN}.png`, angle: 'FRONT' });
    const a = await req('POST', `/v1/assets?${q}`, { raw: png(8, 8, false, seed) }).then((r) => r.data);
    assert(a.mime === 'image/png', a.mime);
    S.photoAssetId = a.id;
    return a.id;
  });
  await step('2.4 create own-photo product', ['photoAssetId', 'brandVersionId'], async () => {
    const r = await post('/v1/products', {
      entry: 'OWN_PHOTO', source: 'OWN', name: `E2E 자사 텀블러 ${RUN}`, category: 'GENERAL', priceKrw: 25000, brandVersionId: S.brandVersionId, rightsId: S.rightsId,
      variants: [{ sku: `SKU-${RUN}`, color: '블랙', assets: [{ assetId: S.photoAssetId, angle: 'FRONT' }] }],
    });
    S.ownProductId = r.productId; S.ownPvId = r.version.id; S.ownVariantId = r.version.variants[0].id;
    S.ownProductAssetId = r.version.variants[0].assets[0]?.id;
    assert(S.ownProductAssetId, 'no product asset');
    return `pv=${S.ownPvId} pa=${S.ownProductAssetId}`;
  });
  await step('2.5 upload cutout mask (transparent PNG)', ['ownProductAssetId'], async () => {
    const pa = await req('POST', `/v1/product-assets/${enc(S.ownProductAssetId)}/mask`, { raw: png(8, 8, true, seed) }).then((r) => r.data);
    assert(pa.type === 'CUTOUT' && !pa.approvedAt, JSON.stringify(pa));
    S.cutoutId = pa.id;
    return pa.id;
  });
  await step('2.6 approve cutout', ['cutoutId'], async () => {
    const pa = await post(`/v1/product-assets/${enc(S.cutoutId)}/approve`);
    assert(pa.approvedAt && pa.compositeInput, JSON.stringify(pa));
    const d = await get(`/v1/products/${enc(S.ownProductId)}`);
    const inputs = d.versions[0].variants[0].compositeInputAssetIds;
    assert(inputs?.length === 1, `compositeInputAssetIds=${JSON.stringify(inputs)}`);
  });
  await step('2.7 evidence upload + claim + approve', ['ownPvId'], async () => {
    const ev = await req('POST', `/v1/assets?${new URLSearchParams({ kind: 'EVIDENCE', filename: `test-report-${RUN}.png` })}`, { raw: png(4, 4, false, seed + 3) }).then((r) => r.data);
    const c = await post('/v1/claims', { productVersionId: S.ownPvId, variantId: null, text: '스테인리스 304 소재', evidenceAssetId: ev.id });
    assert(c.status === 'PENDING', c.status);
    const ok = await post(`/v1/claims/${enc(c.id)}/review`, { decision: 'APPROVED' });
    assert(ok.status === 'APPROVED', ok.status);
    S.claimId = c.id;
    return c.id;
  });
  await step('2.8 campaign for own product', ['ownPvId'], async () => {
    const c = await post('/v1/campaigns', { productVersionId: S.ownPvId, budgetKrw: 0 });
    assert(c.purpose === 'OWN_PRODUCT', c.purpose);
    S.campaignId = c.id;
    return c.id;
  });
  await step('2.9 product list/detail', ['ownProductId'], async () => {
    const { products } = await get('/v1/products');
    const p = products.find((x) => x.id === S.ownProductId);
    assert(p && p.compositeInputCount === 1, `summary ${JSON.stringify(p)}`);
    const d = await get(`/v1/products/${enc(S.ownProductId)}`);
    assert(d.claims.some((c) => c.id === S.claimId), 'claim missing from detail');
  });

  // 3. new video
  await step('3.1 concepts/options', ['ownPvId'], async () => {
    const o = await get('/v1/concepts/options');
    const p = o.products.find((x) => x.productVersionId === S.ownPvId);
    assert(p, 'own product not in options');
    assert(p.usable, `not usable: ${p.blockedReason}`);
    assert(p.claims.some((c) => c.id === S.claimId), 'approved claim not in options');
    assert(p.campaigns.some((c) => c.id === S.campaignId), 'campaign not in options');
    assert(o.destinations.some((d) => d.verified), `no verified destination (${o.destinations.length})`);
    S.options = o;
    return `products=${o.products.length} destinations=${o.destinations.length}`;
  });
  await step('3.2 POST /v1/concepts', ['ownPvId'], async () => {
    const g = await post('/v1/concepts', {
      purpose: 'OWN_PRODUCT', format: 'PRODUCT_SHOWCASE', style: 'REALISTIC', executionMode: 'LOCAL_ONLY', durationSec: 15, maxCostKrw: 0,
      topic: `E2E 텀블러 소개 ${RUN}`, input: { productVersionId: S.ownPvId, variantId: S.ownVariantId, claimIds: [S.claimId], campaignId: S.campaignId, productRenderMode: 'LOCKED_COMPOSITE' },
    });
    assert(g.drafts.length === 3, `drafts=${g.drafts.length}`);
    S.conceptId = g.drafts[0].id;
    return `group=${g.groupId}`;
  });
  await step('3.3 select concept → project', ['conceptId'], async () => {
    const r = await post(`/v1/concepts/${enc(S.conceptId)}/select`);
    S.projectId = r.projectId;
    let state = r.state;
    for (let i = 0; i < 60 && state !== 'REVIEW_REQUIRED' && !/FAILED|BLOCKED|CANCELED/.test(state); i++) {
      await sleep(1000);
      state = (await get(`/v1/projects/${enc(r.projectId)}`)).state;
    }
    S.projectState = state;
    assert(state === 'REVIEW_REQUIRED', `project state ${state}`);
    const again = await post(`/v1/concepts/${enc(S.conceptId)}/select`);
    assert(again.projectId === r.projectId && again.duplicate, 'select not idempotent');
    return `project=${r.projectId} state=${state}`;
  });

  // 4. board
  await step('4 board / dashboard / nav counts / local queue', ['me'], async () => {
    const b = await get('/v1/board');
    await get('/v1/dashboard/summary');
    const n = await get('/v1/nav/counts');
    await get('/v1/workers/local/queue');
    const all = JSON.stringify(b);
    if (S.projectId) assert(all.includes(S.projectId), 'project not on board');
    return `nav=${JSON.stringify(n).slice(0, 80)}`;
  });

  // 5. review
  await step('5.1 review list + detail', ['projectId'], async () => {
    const l = await get('/v1/review');
    assert(l.items.some((x) => x.id === S.projectId), 'project not in review list');
    const d = await get(`/v1/review/${enc(S.projectId)}`);
    assert(d.render?.id, 'no render');
    S.render1 = d.render.id;
    S.feedbackScene = d.scenes.find((s) => !s.locked)?.sceneId;
    assert(S.feedbackScene, `no unlocked scene (${d.scenes.map((s) => `${s.sceneId}:${s.renderStrategy}`).join(',')})`);
    return `render=${d.render.id} v${d.render.version} scenes=${d.scenes.length} blockers=${d.approvable.blockers.join(',') || '-'}`;
  });
  await step('5.2 scene feedback preview + commit', ['feedbackScene', 'render1'], async () => {
    const text = '배경을 조금 더 밝게 하고 카메라가 천천히 다가가도록 해 주세요.';
    const pv = await post(`/v1/review/${enc(S.projectId)}/scenes/${enc(S.feedbackScene)}/feedback/preview`, { text, adjacentSceneIds: [] });
    assert(pv.token, 'no token');
    const c = await post(`/v1/review/${enc(S.projectId)}/scenes/${enc(S.feedbackScene)}/feedback/commit`, { token: pv.token, text });
    let d;
    for (let i = 0; i < 60; i++) {
      d = await get(`/v1/review/${enc(S.projectId)}`);
      if (d.project.state === 'REVIEW_REQUIRED' && d.render?.id && d.render.id !== S.render1) break;
      await sleep(1000);
    }
    assert(d.project.state === 'REVIEW_REQUIRED', `state ${d.project.state}`);
    assert(d.render.id !== S.render1, 'render did not change');
    const fb = d.feedback.find((f) => f.id === c.feedback.id);
    assert(fb?.state === 'DONE' && fb.resultRenderId === d.render.id, `feedback ${JSON.stringify(fb)}`);
    S.render2 = d.render.id;
    return `estimate=${pv.estimateKrw} commit.state=${c.state} new render v${d.render.version}`;
  });
  await step('5.3 add manual TikTok channel', ['me'], async () => {
    const ch = await post('/v1/channels/manual', { platform: 'TIKTOK', displayName: `E2E 틱톡 ${RUN}`, profileUrl: `https://www.tiktok.com/@e2e${RUN}` });
    assert(ch.publishMode === 'MANUAL', ch.publishMode);
    S.tiktokId = ch.id;
    const { channels } = await get('/v1/channels');
    S.youtubeId = channels.find((c) => c.id === 'ch_youtube')?.id ?? channels.find((c) => c.platform === 'YOUTUBE' && c.publishMode === 'API' && c.enabled)?.id;
    assert(S.youtubeId, `no API YouTube channel (${channels.map((c) => `${c.id}:${c.platform}:${c.publishMode}`).join(',')})`);
    return `tiktok=${ch.id} youtube=${S.youtubeId}`;
  });
  await step('5.4 approve with both channels + schedule', ['projectId', 'tiktokId', 'youtubeId'], async () => {
    const d = await get(`/v1/review/${enc(S.projectId)}`);
    const renderId = d.render.id;
    const at = new Date(Date.now() + 86_400_000).toISOString();
    const review = await post(`/v1/review/${enc(S.projectId)}/complete`, { renderId, reviewVersion: d.reviewVersion, checklist: { watchedToEnd: true } });
    const only = await get(`/v1/review/${enc(S.projectId)}`);
    assert(only.completedReview?.id === review.id && !only.approval && !only.publishAuthorized && only.posts.length === 0, 'unexpected publication activity after review');
    const r = await post(`/v1/review/${enc(S.projectId)}/approve`, {
      renderId, channelIds: [S.youtubeId, S.tiktokId], scheduleAt: { [S.youtubeId]: at }, reviewId: review.id, grantPublish: true,
    });
    S.approvedRender = renderId;
    S.ytPost = r.posts.find((p) => p.channelId === S.youtubeId)?.id;
    S.ttPost = r.posts.find((p) => p.channelId === S.tiktokId)?.id;
    assert(S.ytPost && S.ttPost, `posts ${JSON.stringify(r.posts)}`);
    assert(r.posts.find((p) => p.id === S.ytPost).state === 'SCHEDULED', 'yt not scheduled');
    assert(r.posts.find((p) => p.id === S.ttPost).state === 'MANUAL_PENDING', 'tt not manual pending');
    return `state=${r.state} auth=${r.authorizationId ? 'yes' : 'no'}`;
  });

  // 6. publish
  await step('6.1 posts list', ['ytPost'], async () => {
    const r = await get(`/v1/posts?projectId=${enc(S.projectId)}`);
    assert(r.posts.some((p) => p.id === S.ytPost) && r.posts.some((p) => p.id === S.ttPost), 'posts missing');
    const all = await get('/v1/posts');
    for (const tab of ['SCHEDULED', 'PUBLISHED', 'PROBLEM', 'MANUAL', 'CLOSED']) await get(`/v1/posts?tab=${tab}`);
    return `adapter=${all.adapter} counts=${JSON.stringify(all.counts)}`;
  });
  await step('6.2 publishing adapter → mock', ['me'], async () => {
    const r = await put('/v1/platform/settings', { publishing: { adapter: 'mock' } });
    assert(r.flags.publishing.adapter === 'mock', 'adapter not set');
  });
  await step('6.3 publish-now YouTube → PUBLISHED', ['ytPost'], async () => {
    const r = await post(`/v1/posts/${enc(S.ytPost)}/publish-now`);
    const p = r.posts.find((x) => x.id === S.ytPost);
    assert(p?.state === 'PUBLISHED', `post ${p?.state} ${p?.stateReason}`);
    return `projectState=${r.projectState} url=${p.url}`;
  });
  await step('6.4 manual link TikTok → PUBLISHED', ['ttPost'], async () => {
    const url = `https://www.tiktok.com/@demo/video/123${RUN_NUM}`;
    const p = await post(`/v1/posts/${enc(S.ttPost)}/manual-link`, { url, publishedAt: null });
    assert(p.state === 'PUBLISHED', p.state);
    return url;
  });
  await step('6.5 external video', ['me'], async () => {
    const r = await post('/v1/external-videos', { title: `E2E 외부 영상 ${RUN}`, platform: 'YOUTUBE', url: `https://www.youtube.com/shorts/e2e${RUN}`, purpose: 'ENTERTAINMENT' });
    assert(r.project?.id && r.post?.state === 'PUBLISHED', JSON.stringify(r).slice(0, 200));
    S.externalProjectId = r.project.id;
  });
  await step('6.6 download: bound channel OK, other channel 403', ['approvedRender', 'tiktokId'], async () => {
    const ok = await get(`/v1/library/${enc(S.projectId)}/renders/${enc(S.approvedRender)}/download?channelId=${enc(S.tiktokId)}`);
    assert(ok.sha256 && ok.channel?.id === S.tiktokId, JSON.stringify(ok).slice(0, 200));
    const { channels } = await get('/v1/channels');
    const other = channels.find((c) => c.id !== S.tiktokId && c.id !== S.youtubeId);
    assert(other, 'no other channel');
    await req('GET', `/v1/library/${enc(S.projectId)}/renders/${enc(S.approvedRender)}/download?channelId=${enc(other.id)}`, { expect: 403 });
    if (S.render1 && S.render1 !== S.approvedRender) {
      await req('GET', `/v1/library/${enc(S.projectId)}/renders/${enc(S.render1)}/download?channelId=${enc(S.tiktokId)}`, { expect: 403 });
    }
  });

  // 7. growth
  await step('7.1 tracking links issued on approval', ['projectId'], async () => {
    const r = await get(`/v1/tracking-links?projectId=${enc(S.projectId)}`);
    const mine = r.links.filter((l) => l.projectId === S.projectId);
    assert(mine.length >= 2, `links=${mine.length}`);
    assert(mine.every((l) => l.subId && !l.subIdIssues.length), 'bad subId');
    const yt = mine.find((l) => l.platform === 'YOUTUBE' && l.placement === 'profile') ?? mine[0];
    S.subId = yt.subId;
    // The operator pastes the official Partners link for the profile placement (tracking screen) so a landing card can go live.
    const u = await req('PATCH', `/v1/tracking-links/${enc(yt.id)}`, { body: { officialUrl: `https://link.coupang.com/a/e2e${RUN}` } }).then((r) => r.data);
    assert(u.officialUrl, 'officialUrl not saved');
    return mine.map((l) => l.subId).join(',');
  });
  await step('7.2 landing: 404 until registered, then 200', ['me'], async () => {
    await put('/v1/platform/settings', { landing: { enabled: false } });
    S.handle = `e2e-${RUN}`;
    const l = await put('/v1/landing-page', { handle: S.handle, title: `E2E 랜딩 ${RUN}` });
    assert(l.page?.handle === S.handle, 'handle');
    await req('GET', `/v1/public/landing/${S.handle}`, { auth: false, expect: 404 });
    await put('/v1/platform/settings', { landing: { enabled: true, partnersActivityUrl: null, partnersActivityRegisteredAt: null } });
    await req('GET', `/v1/public/landing/${S.handle}`, { auth: false, expect: 404 });
    await put('/v1/platform/settings', { landing: { enabled: true, partnersActivityUrl: `https://example.test/l/${S.handle}`, partnersActivityRegisteredAt: new Date().toISOString() } });
    const pub = await req('GET', `/v1/public/landing/${S.handle}?src=yt`, { auth: false, expect: 200 }).then((r) => r.data);
    S.cardId = pub.cards.find((c) => c.available)?.id ?? pub.cards[0]?.id ?? null;
    assert(S.cardId || !S.projectId, `no public card for the approved video (cards=${pub.cards.length})`);
    return `cards=${pub.cards.length}`;
  });
  await step('7.3 landing beacon', ['handle'], async () => {
    if (S.cardId) {
      const r = await req('POST', `/v1/public/landing/${S.handle}/events`, { auth: false, expect: 202, body: { type: 'click', eventId: `e2e-${RUN}-click`, itemId: S.cardId, src: 'yt', consent: false } }).then((x) => x.data);
      assert(r.recorded === true, JSON.stringify(r));
    }
    const d = await req('POST', `/v1/public/landing/${S.handle}/events`, { auth: false, expect: 202, body: { type: 'dwell', eventId: `e2e-${RUN}-dwell`, src: 'yt', consent: true, dwellMs: 12000 } }).then((x) => x.data);
    assert(d.recorded === true, JSON.stringify(d));
    return S.cardId ? 'click+dwell' : 'dwell only (no card)';
  });
  await step('7.4 report import dry-run + commit', ['subId'], async () => {
    const day = new Date().toISOString().slice(0, 10);
    const csv = `date,orderId,productId,productName,subId,quantity,gmv,commission,status\n${day},E2E-${RUN}-1,${RUN_NUM},E2E 텀블러,${S.subId},1,25000,750,주문\n${day},E2E-${RUN}-2,${RUN_NUM},E2E 텀블러,unknown_sub_${RUN},1,10000,300,주문\n`;
    const dry = await post('/v1/performance/report-imports', { csv, dryRun: true });
    assert(dry.dryRun && dry.counts.lines === 2 && dry.counts.matched === 1 && dry.importId === null, `dry ${JSON.stringify(dry.counts)} appended=${dry.appended}`);
    const commit = await post('/v1/performance/report-imports', { csv, dryRun: false });
    assert(!commit.dryRun && commit.importId && commit.appended >= 2, `commit ${JSON.stringify(commit.counts)} appended=${commit.appended}`);
    const again = await post('/v1/performance/report-imports', { csv, dryRun: false });
    assert(again.counts.unchanged === 2 && again.appended === 0, `re-import ${JSON.stringify(again.counts)} appended=${again.appended}`);
    return `matched=${commit.counts.matched} pending=${commit.totals.pendingKrw}`;
  });
  await step('7.5 performance summary + videos', ['projectId'], async () => {
    const s = await get('/v1/performance/summary');
    const v = await get('/v1/performance/videos');
    await get('/v1/performance/report-imports');
    const row = v.rows.find((r) => r.projectId === S.projectId);
    assert(row, 'project not in performance videos');
    const yt = row.platforms.find((c) => c.platform === 'YOUTUBE');
    assert(yt?.pendingKrw === 750, `yt pendingKrw=${yt?.pendingKrw}`);
    return `kpi.pendingKrw=${s.kpi.pendingKrw}`;
  });
  await step('7.6 manual metric + library views', ['ytPost'], async () => {
    const before = await get(`/v1/library/${enc(S.projectId)}`);
    const m = await post(`/v1/performance/posts/${enc(S.ytPost)}/metrics`, { views: 1234, likes: 56 });
    assert(m.views === 1234, JSON.stringify(m));
    const lib = await get('/v1/library');
    const item = lib.items.find((x) => x.id === S.projectId);
    assert(item, 'project not in library');
    const d = await get(`/v1/library/${enc(S.projectId)}`);
    const p = d.posts.find((x) => x.id === S.ytPost);
    assert(p?.views7d === 1234, `post views7d=${p?.views7d} (before ${before.posts.find((x) => x.id === S.ytPost)?.views7d})`);
    assert(item.views7d !== null, 'library item views7d null');
    return `library views7d=${item.views7d} detail views7d=${d.video.views7d}`;
  });

  // 8. every list endpoint once
  const lists = [
    '/v1/notifications', '/v1/notifications/settings', '/v1/costs', '/v1/claims', '/v1/claims?status=APPROVED', '/v1/claim-candidates', '/v1/brands', '/v1/rights',
    '/v1/commerce/account', '/v1/channels', '/v1/automation-rules', '/v1/platform/settings', '/v1/support-matrix', '/v1/campaigns', '/v1/products', '/v1/concepts',
    '/v1/library?archived=include', '/v1/landing-page', '/v1/tracking-links', '/v1/review', '/v1/posts?tab=CLOSED',
  ];
  for (const path of lists) await step(`8 GET ${path}`, ['me'], async () => { await get(path); });
  if (S.externalProjectId) await step('8 GET external video detail', ['externalProjectId'], async () => { await get(`/v1/library/${enc(S.externalProjectId)}`); });

  // 9. other screen actions (secondary buttons of the same screens)
  await step('9.1 asset + product-version + concept group reads', ['ownPvId', 'photoAssetId'], async () => {
    await get(`/v1/assets/${enc(S.photoAssetId)}`);
    const c = await req('GET', `/v1/assets/${enc(S.photoAssetId)}/content`);
    assert(c.status === 200, 'content');
    await get(`/v1/product-versions/${enc(S.ownPvId)}`);
    await get(`/v1/claims?productVersionId=${enc(S.ownPvId)}`);
    await get(`/v1/claim-candidates?productVersionId=${enc(S.ownPvId)}&state=CANDIDATE`);
    if (S.conceptId) { const d = await get(`/v1/concepts/${enc(S.conceptId)}`); await get(`/v1/concepts?groupId=${enc(d.groupId)}`); }
  });
  await step('9.2 product new version + candidates promote/dismiss', ['coupangProductId'], async () => {
    const d = await get(`/v1/products/${enc(S.coupangProductId)}`);
    const v = await post(`/v1/products/${enc(S.coupangProductId)}/versions`, {
      entry: 'COUPANG_URL', url: S.coupangUrl, name: `E2E 쿠팡 상품 v2 ${RUN}`, category: 'GENERAL', priceKrw: 18900, brandVersionId: S.brandVersionId, rightsId: S.rightsId,
    });
    assert(v.version.versionNo === 2, `versionNo=${v.version.versionNo}`);
    const cands = d.candidates.filter((c) => c.state === 'CANDIDATE');
    const blocked = cands.find((c) => c.blocked), ok = cands.find((c) => !c.blocked);
    if (blocked) await req('POST', `/v1/claim-candidates/${enc(blocked.id)}/promote`, { expect: 422, body: { evidenceAssetId: S.photoAssetId, approvedText: 'x' } });
    if (ok) {
      const ev = await req('POST', `/v1/assets?${new URLSearchParams({ kind: 'EVIDENCE' })}`, { raw: png(4, 4, false, seed + 5) }).then((r) => r.data);
      const r = await post(`/v1/claim-candidates/${enc(ok.id)}/promote`, { evidenceAssetId: ev.id, approvedText: '무게 350g' });
      assert(r.claim.status === 'PENDING' && r.candidate.state === 'PROMOTED', JSON.stringify(r).slice(0, 200));
    }
    const rest = cands.filter((c) => c !== ok && c !== blocked)[0] ?? blocked;
    if (rest) await post(`/v1/claim-candidates/${enc(rest.id)}/dismiss`);
    await post(`/v1/products/${enc(S.coupangProductId)}/claim-candidates`, { text: '여행용으로 좋습니다.', source: 'USER' });
    return `candidates=${cands.length}`;
  });
  await step('9.3 brand create + version, commerce account', ['me'], async () => {
    const b = await post('/v1/brands', { name: `E2E 브랜드 ${RUN}`, tone: '친근하게', restrictions: ['과장 금지'] });
    const v = await post(`/v1/brands/${enc(b.id)}/versions`, { tone: '차분하게', restrictions: [] });
    assert(v.versionNo === 2, `versionNo ${v.versionNo}`);
    await post('/v1/commerce/accounts', { accountRef: `AF${RUN}` });
    const c = await get('/v1/commerce/account');
    assert(c.accounts.some((a) => a.accountRef === `AF${RUN}`), 'account missing');
  });
  await step('9.4 review feedback list + caption read', ['projectId'], async () => {
    const f = await get(`/v1/review/${enc(S.projectId)}/feedback`);
    assert(f.items.length >= 1, 'no feedback');
  });
  await step('9.5 tracking link issue / deeplink(off) / deactivate', ['projectId'], async () => {
    const l = await post('/v1/tracking-links', { projectId: S.projectId, platform: 'INSTAGRAM', placement: 'pin' });
    assert(l.subId, 'no subId');
    // Partners API is off (D1) and the mock adapter too: the deeplink button is refused with 409, never a 5xx.
    const dl = await req('POST', `/v1/tracking-links/${enc(l.id)}/deeplink`, { body: { productUrl: S.coupangUrl } }).catch((e) => ({ status: e.status, data: e.data }));
    assert(dl.status === 409, `deeplink ${dl.status}`);
    const d = await post(`/v1/tracking-links/${enc(l.id)}/deactivate`);
    assert(d.status === 'DISABLED', d.status);
  });
  await step('9.6 landing cards reorder/hide', ['handle', 'projectId'], async () => {
    const l = await put('/v1/landing-page/cards', { cards: [{ projectId: S.projectId, visible: true }] });
    assert(l.cards.some((c) => c.projectId === S.projectId), 'card missing');
  });
  await step('9.7 partners mock sync', ['me'], async () => {
    await put('/v1/platform/settings', { partners: { mockAdapter: true } });
    const r = await post('/v1/performance/partners-sync', { days: 7, dryRun: true });
    await put('/v1/platform/settings', { partners: { mockAdapter: false } });
    return `lines=${r.counts?.lines}`;
  });
  await step('9.8 notifications read + settings', ['me'], async () => {
    const n = await get('/v1/notifications');
    const first = (n.items ?? n.notifications ?? [])[0];
    if (first) await post(`/v1/notifications/${enc(first.id)}/read`);
    await post('/v1/notifications/read-all');
    const st = await get('/v1/notifications/settings');
    await put('/v1/notifications/settings', st.settings ? { settings: st.settings } : st);
  });
  await step('9.9 channels: connect(mock) / patch / link policy / verify / test-upload / disconnect', ['me'], async () => {
    const ch = await post('/v1/channels/connect', { platform: 'INSTAGRAM', displayName: `E2E IG ${RUN}`, profileUrl: `https://www.instagram.com/e2e${RUN}` });
    await req('PATCH', `/v1/channels/${enc(ch.id)}`, { body: { displayName: `E2E IG2 ${RUN}` } });
    await put(`/v1/channels/${enc(ch.id)}/link-policy`, { profileLinkOnly: true, noRedirectOrCloaking: true, disclosureShown: true, note: 'e2e' });
    await post(`/v1/channels/${enc(ch.id)}/profile-link/verify`, {});
    const t = await post(`/v1/channels/${enc(ch.id)}/test-upload`);
    assert(t.externalTestId, 'no test id');
    const d = await post(`/v1/channels/${enc(ch.id)}/disconnect`);
    assert(d.enabled === false, 'still enabled');
  });
  await step('9.10 automation rule create / pause / resume / run', ['ownPvId', 'youtubeId'], async () => {
    const r = await post('/v1/automation-rules', {
      name: `E2E 규칙 ${RUN}`, purpose: 'OWN_PRODUCT', format: 'PRODUCT_SHOWCASE', style: 'REALISTIC', executionMode: 'LOCAL_ONLY', durationSec: 15, topic: `E2E 시리즈 ${RUN}`,
      input: { productVersionId: S.ownPvId, campaignId: S.campaignId }, perVideoBudgetKrw: 0, dailyCap: 1, monthlyCap: 10,
      schedule: { days: [1, 3, 5], time: '09:00' }, publishSlots: [{ platform: 'YOUTUBE_SHORTS', time: '18:00' }], channelIds: [S.youtubeId],
    });
    await get(`/v1/automation-rules/${enc(r.id)}`);
    await post(`/v1/automation-rules/${enc(r.id)}/pause`);
    const u = await req('PATCH', `/v1/automation-rules/${enc(r.id)}`, { body: { name: `E2E 규칙2 ${RUN}`, version: (await get(`/v1/automation-rules/${enc(r.id)}`)).version } }).then((x) => x.data);
    await post(`/v1/automation-rules/${enc(r.id)}/resume`);
    const run = await post(`/v1/automation-rules/${enc(r.id)}/run`, { count: 1 });
    assert(run.groups?.[0]?.drafts?.length === 3, 'run produced no drafts');
    return `status=${u.status}`;
  });
  await step('9.11 manual post + remove + project cancel', ['projectId', 'tiktokId', 'approvedRender', 'ttPost'], async () => {
    const r = await post(`/v1/posts/${enc(S.ttPost)}/remove`);
    assert(r.state === 'REMOVED', r.state);
    const m = await post('/v1/posts/manual', { projectId: S.projectId, renderId: S.approvedRender, channelId: S.tiktokId, url: `https://www.tiktok.com/@demo/video/456${RUN_NUM}` });
    assert(m.state === 'PUBLISHED', m.state);
  });
  await step('9.12 library patch (archive/unarchive)', ['externalProjectId'], async () => {
    const a = await req('PATCH', `/v1/library/${enc(S.externalProjectId)}`, { body: { archived: true } }).then((x) => x.data);
    assert(a.archived === true, 'not archived');
    await req('PATCH', `/v1/library/${enc(S.externalProjectId)}`, { body: { archived: false, title: `E2E 외부 영상(수정) ${RUN}` } });
    await get('/v1/library?archived=only');
  });

  // 9.13 second video: approve → reschedule → caption change voids approval/posts/links → cancel project
  await step('9.13a second video to review', ['ownPvId'], async () => {
    const g = await post('/v1/concepts', {
      purpose: 'OWN_PRODUCT', format: 'PRODUCT_SHOWCASE', style: 'CINEMATIC', executionMode: 'LOCAL_ONLY', durationSec: 10, maxCostKrw: 0,
      topic: `E2E 두 번째 ${RUN}`, input: { productVersionId: S.ownPvId, productRenderMode: 'STATIC_MOTION' },
    });
    const r = await post(`/v1/concepts/${enc(g.drafts[2].id)}/select`);
    let state = r.state;
    for (let i = 0; i < 60 && state !== 'REVIEW_REQUIRED' && !/FAILED|BLOCKED|CANCELED/.test(state); i++) { await sleep(1000); state = (await get(`/v1/projects/${enc(r.projectId)}`)).state; }
    assert(state === 'REVIEW_REQUIRED', `state ${state}`);
    S.p2 = r.projectId;
    // the other drafts of the group are archived: selecting one is 409
    await req('POST', `/v1/concepts/${enc(g.drafts[0].id)}/select`, { expect: 409 });
  });
  await step('9.13b approve (YouTube scheduled) + reschedule', ['p2', 'youtubeId'], async () => {
    const d = await get(`/v1/review/${enc(S.p2)}`);
    const review = await post(`/v1/review/${enc(S.p2)}/complete`, { renderId: d.render.id, reviewVersion: d.reviewVersion, checklist: { watchedToEnd: true } });
    const r = await post(`/v1/review/${enc(S.p2)}/approve`, { renderId: d.render.id, channelIds: [S.youtubeId], scheduleAt: { [S.youtubeId]: new Date(Date.now() + 2 * 86_400_000).toISOString() }, reviewId: review.id });
    S.p2Post = r.posts[0].id;
    const at = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const p = await req('PATCH', `/v1/posts/${enc(S.p2Post)}/schedule`, { body: { scheduledAt: at } }).then((x) => x.data);
    assert(p.scheduledAtUtc && Math.abs(Date.parse(p.scheduledAtUtc) - Date.parse(at)) < 1000, `scheduledAtUtc ${p.scheduledAtUtc}`);
    const links = await get(`/v1/tracking-links?projectId=${enc(S.p2)}`);
    assert(links.links.some((l) => l.status === 'ACTIVE'), 'no active links after approval');
  });
  await step('9.13c caption change voids approval, posts, links', ['p2Post'], async () => {
    const c = await req('PATCH', `/v1/review/${enc(S.p2)}/caption`, { body: { caption: `수정된 캡션 ${RUN} #광고` } }).then((x) => x.data);
    assert(c.approvalRevoked && c.canceledPosts === 1, JSON.stringify(c));
    const d = await get(`/v1/review/${enc(S.p2)}`);
    assert(!d.approval && d.project.state === 'REVIEW_REQUIRED', `approval ${!!d.approval} state ${d.project.state}`);
    const posts = await get(`/v1/posts?projectId=${enc(S.p2)}`);
    assert(posts.posts.find((p) => p.id === S.p2Post)?.state === 'CANCELED', 'post not canceled');
    const links = await get(`/v1/tracking-links?projectId=${enc(S.p2)}`);
    assert(links.links.every((l) => l.status === 'DISABLED'), `links ${links.links.map((l) => l.status)}`);
  });
  // 2026-12-13: a channel whose platform a rights record does not allow (E2E rights: YT/IG/TikTok, not 기타) is a hard block.
  await step('9.13e platform not allowed by rights → approve 409', ['p2', 'rightsId'], async () => {
    const ch = await post('/v1/channels/manual', { platform: 'OTHER', displayName: `E2E 기타 ${RUN}`, profileUrl: `https://example.com/e2e${RUN}` });
    S.otherId = ch.id;
    const d = await get(`/v1/review/${enc(S.p2)}`);
    const c = d.channels.find((x) => x.id === ch.id);
    assert(c && c.rightsAllowed === false && c.blockedBy.some((b) => b.rightsId === S.rightsId), `channel ${JSON.stringify(c)}`);
    const review = await post(`/v1/review/${enc(S.p2)}/complete`, { renderId: d.render.id, reviewVersion: d.reviewVersion, checklist: { watchedToEnd: true } });
    const r = await req('POST', `/v1/review/${enc(S.p2)}/approve`, { expect: 409, body: { renderId: d.render.id, channelIds: [ch.id], reviewId: review.id } });
    assert(r.data.reason === 'RIGHTS_PLATFORM_NOT_ALLOWED', `reason ${r.data.reason}`);
    await req('PATCH', `/v1/channels/${enc(ch.id)}`, { body: { enabled: false } }).catch(() => undefined);
    return `blockedBy=${c.blockedBy.length}`;
  });
  await step('9.13f reject (반려) needs a reason → FAILED/REVIEW_REJECTED', ['p2'], async () => {
    const d = await get(`/v1/review/${enc(S.p2)}`);
    await req('POST', `/v1/review/${enc(S.p2)}/reject`, { expect: 422, body: { renderId: d.render.id, reason: '' } });
    const r = await post(`/v1/review/${enc(S.p2)}/reject`, { renderId: d.render.id, reason: `E2E 반려 ${RUN}` });
    assert(r.state === 'FAILED' && r.stateReasons?.[0] === 'REVIEW_REJECTED', JSON.stringify(r));
    await req('POST', `/v1/review/${enc(S.p2)}/approve`, { expect: 409, body: { renderId: d.render.id, channelIds: [S.youtubeId], checklist: { watchedToEnd: true } } });
    return r.state;
  });
  await step('9.13d cancel project + board', ['p2'], async () => {
    const c = await post(`/v1/projects/${enc(S.p2)}/cancel`);
    assert(['CANCELED', 'CANCEL_REQUESTED'].includes(c.state), c.state);
    await get('/v1/board');
    await get('/v1/costs');
  });

  // 10. unknown / malformed ids must be 404 (or 422), never 500
  const badIds = ['does-not-exist', '00000000-0000-4000-8000-000000000000'];
  const idPaths = (x) => [
    ['GET', `/v1/products/${x}`], ['GET', `/v1/product-versions/${x}`], ['GET', `/v1/assets/${x}`], ['GET', `/v1/concepts/${x}`], ['POST', `/v1/concepts/${x}/select`],
    ['GET', `/v1/review/${x}`], ['GET', `/v1/library/${x}`], ['POST', `/v1/posts/${x}/cancel`], ['POST', `/v1/posts/${x}/publish-now`], ['GET', `/v1/automation-rules/${x}`],
    ['POST', `/v1/rights/${x}/review`, { decision: 'APPROVED' }], ['POST', `/v1/claims/${x}/review`, { decision: 'APPROVED' }], ['POST', `/v1/product-assets/${x}/approve`],
    ['POST', `/v1/claim-candidates/${x}/dismiss`], ['PATCH', `/v1/tracking-links/${x}`, { status: 'DISABLED' }], ['POST', `/v1/performance/posts/${x}/metrics`, { views: 1 }],
    ['POST', `/v1/notifications/${x}/read`], ['POST', `/v1/channels/${x}/disconnect`], ['POST', `/v1/projects/${x}/cancel`], ['GET', `/v1/tracking-links?projectId=${x}`],
    ['GET', `/v1/posts?projectId=${x}`], ['GET', `/v1/claims?productVersionId=${x}`], ['GET', `/v1/public/landing/${x}`],
  ];
  for (const x of badIds) {
    await step(`10 malformed/unknown id "${x.slice(0, 12)}" → no 5xx`, ['me'], async () => {
      const fails = [];
      for (const [m, p, body] of idPaths(x)) {
        const r = await req(m, p, { body: body ?? (m === 'GET' ? undefined : {}) }).catch((e) => ({ status: e.status, data: e.data }));
        if (r.status >= 500) fails.push(`${m} ${p.replace(x, ':id')} → ${r.status}`);
      }
      assert(!fails.length, fails.join('; '));
    });
  }

  // 11. VIEWER: every screen readable, every write refused (403), never 5xx
  await step('11 viewer reads 200 / writes 403', ['me'], async () => {
    const ownerCookie = cookie;
    cookie = '';
    try {
      const login = await req('POST', '/v1/auth/login', { body: { email: arg('viewer', 'e2e-viewer@demo.local'), password: PASSWORD } }).catch((e) => ({ status: e.status }));
      if (login.status !== 200) return `skipped: viewer login ${login.status}`;
      const fails = [];
      for (const p of ['/v1/board', '/v1/review', '/v1/posts', '/v1/library', '/v1/products', '/v1/claims', '/v1/tracking-links', '/v1/performance/summary', '/v1/performance/videos', '/v1/channels', '/v1/notifications', '/v1/costs', '/v1/concepts/options', '/v1/automation-rules', '/v1/rights', '/v1/brands', '/v1/commerce/account', ...(S.projectId ? [`/v1/review/${S.projectId}`, `/v1/library/${S.projectId}`] : [])]) {
        const r = await req('GET', p).catch((e) => ({ status: e.status }));
        if (r.status !== 200) fails.push(`GET ${p} → ${r.status}`);
      }
      const writes = [
        ['POST', '/v1/products', { entry: 'OWN_PHOTO', name: 'x' }], ['POST', '/v1/concepts', {}], ['PUT', '/v1/platform/settings', { publishing: { adapter: 'mock' } }],
        ['POST', '/v1/channels/manual', { platform: 'TIKTOK', displayName: 'x' }], ['POST', '/v1/performance/report-imports', { csv: 'a', dryRun: true }],
        ...(S.projectId ? [['POST', `/v1/review/${S.projectId}/approve`, {}], ['POST', `/v1/projects/${S.projectId}/cancel`, {}]] : []),
        ...(S.ytPost ? [['POST', `/v1/posts/${S.ytPost}/remove`, {}]] : []),
      ];
      for (const [m, p, body] of writes) {
        const r = await req(m, p, { body }).catch((e) => ({ status: e.status }));
        if (r.status !== 403) fails.push(`${m} ${p} → ${r.status}`);
      }
      assert(!fails.length, fails.join('; '));
    } finally { cookie = ownerCookie; }
  });

  // restore the adapter so manual testing starts from defaults
  await put('/v1/platform/settings', { publishing: { adapter: 'disabled' } }).catch(() => {});

  const ok = results.filter((r) => r.ok === true).length, bad = results.filter((r) => r.ok === false).length, skip = results.filter((r) => r.ok === null).length;
  console.log(`\n${ok} passed, ${bad} failed, ${skip} skipped (${results.length} steps)`);
  process.exit(bad ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
