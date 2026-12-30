#!/usr/bin/env node
/**
 * Fills the (freshly reset) DEMO workspace with a small, readable set of screens for screenshots and demos — through
 * the public API, mock providers only. Run after `pnpm dev:reset --workspace demo --yes` and an API restart:
 *
 *   node scripts/dev-showcase.mjs --base http://127.0.0.1:4100 [--email owner@demo.local] [--password demo1234]
 *
 * Creates: a rights record that allows YouTube/Instagram/TikTok but not 기타, a product on it (photo, approved cutout,
 * approved claim, campaign), manual TikTok and 기타 channels, and three videos — one waiting in review (the 기타
 * channel shows the rights block), one approved and published (YouTube mock + TikTok manual link), one rejected (반려),
 * and a public landing page /l/demo-tumbler.
 * Automated test flows use the separate E2E workspace (e2e-owner@demo.local), never this one.
 */
import { crc32, deflateSync } from 'node:zlib';

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const BASE = arg('base', 'http://127.0.0.1:4100').replace(/\/$/, '');
const EMAIL = arg('email', 'owner@demo.local');
const PASSWORD = arg('password', 'demo1234');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let cookie = '';
async function req(method, path, { body, raw } = {}) {
  const headers = { Accept: 'application/json' };
  if (cookie) headers.Cookie = cookie;
  let payload;
  if (raw) { headers['Content-Type'] = 'application/octet-stream'; payload = raw; }
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(`${BASE}${path}`, { method, headers, body: payload });
  for (const c of res.headers.getSetCookie?.() ?? []) if (c.startsWith('acs_session=')) cookie = c.split(';')[0];
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${data?.reason ?? ''} ${data?.message ?? ''}`);
  return data;
}
const get = (p) => req('GET', p);
const post = (p, body) => req('POST', p, { body });
const enc = encodeURIComponent;

function png(w, h, alpha, seed) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const bpp = alpha ? 4 : 3; const rows = [];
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
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = alpha ? 6 : 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

async function video(pvId, variantId, claimId, campaignId, topic, pick) {
  const g = await post('/v1/concepts', {
    purpose: 'OWN_PRODUCT', format: 'PRODUCT_SHOWCASE', style: 'REALISTIC', executionMode: 'LOCAL_ONLY', durationSec: 15, maxCostKrw: 0,
    topic, input: { productVersionId: pvId, variantId, claimIds: [claimId], campaignId, productRenderMode: 'LOCKED_COMPOSITE' },
  });
  const r = await post(`/v1/concepts/${enc(g.drafts[pick].id)}/select`);
  let state = r.state;
  for (let i = 0; i < 90 && state !== 'REVIEW_REQUIRED' && !/FAILED|BLOCKED|CANCELED/.test(state); i++) { await sleep(1000); state = (await get(`/v1/projects/${enc(r.projectId)}`)).state; }
  if (state !== 'REVIEW_REQUIRED') throw new Error(`${topic}: ${state}`);
  return r.projectId;
}

const me = await post('/v1/auth/login', { email: EMAIL, password: PASSWORD });
console.log(`showcase → ${BASE} as ${me.user?.email}`);
const { brands } = await get('/v1/brands');
const brandVersionId = brands[0].versions.at(-1).id;

const rights = await post('/v1/rights', {
  label: '직접 촬영 제품 사진 (유튜브·인스타·틱톡)', subjectType: 'OWN_PHOTO', commercialAllowed: true, generativeProcessingAllowed: true, externalTransferAllowed: false,
  allowedPlatforms: ['YOUTUBE_SHORTS', 'INSTAGRAM_REELS', 'TIKTOK'], expiresAt: null,
});
await post(`/v1/rights/${enc(rights.id)}/review`, { decision: 'APPROVED' });

const photo = await req('POST', `/v1/assets?${new URLSearchParams({ kind: 'PRODUCT_IMAGE', origin: 'OWN_PHOTO', rightsId: rights.id, filename: 'tumbler-front.png', angle: 'FRONT' })}`, { raw: png(8, 8, false, 17) });
const product = await post('/v1/products', {
  entry: 'OWN_PHOTO', source: 'OWN', name: '스테인리스 텀블러 500ml (데모)', category: 'GENERAL', priceKrw: 25000, brandVersionId, rightsId: rights.id,
  variants: [{ sku: 'TUMBLER-500-BK', color: '블랙', assets: [{ assetId: photo.id, angle: 'FRONT' }] }],
});
const pvId = product.version.id; const variantId = product.version.variants[0].id;
const mask = await req('POST', `/v1/product-assets/${enc(product.version.variants[0].assets[0].id)}/mask`, { raw: png(8, 8, true, 17) });
await post(`/v1/product-assets/${enc(mask.id)}/approve`);
const evidence = await req('POST', `/v1/assets?${new URLSearchParams({ kind: 'EVIDENCE', filename: 'material-report.png' })}`, { raw: png(4, 4, false, 23) });
const claim = await post('/v1/claims', { productVersionId: pvId, variantId: null, text: '스테인리스 304 소재', evidenceAssetId: evidence.id });
await post(`/v1/claims/${enc(claim.id)}/review`, { decision: 'APPROVED' });
const campaign = await post('/v1/campaigns', { productVersionId: pvId, budgetKrw: 0 });

const tiktok = await post('/v1/channels/manual', { platform: 'TIKTOK', displayName: '@demo_tumbler', profileUrl: 'https://www.tiktok.com/@demo_tumbler' });
await post('/v1/channels/manual', { platform: 'OTHER', displayName: '네이버 클립 · 데모', profileUrl: 'https://example.com/demo-clip' });
const { channels } = await get('/v1/channels');
const youtube = channels.find((c) => c.platform === 'YOUTUBE' && c.publishMode === 'API' && c.enabled);

// 1) waiting in review — the 기타 channel is blocked by the rights record
const pending = await video(pvId, variantId, claim.id, campaign.id, '텀블러 보온력 소개', 0);

// 2) approved → YouTube published (mock adapter) + TikTok manual link
const published = await video(pvId, variantId, claim.id, campaign.id, '텀블러 출근길 루틴', 1);
const d = await get(`/v1/review/${enc(published)}`);
const review = await post(`/v1/review/${enc(published)}/complete`, { renderId: d.render.id, reviewVersion: d.reviewVersion, checklist: { watchedToEnd: true } });
const ap = await post(`/v1/review/${enc(published)}/approve`, { renderId: d.render.id, channelIds: [youtube.id, tiktok.id], scheduleAt: { [youtube.id]: new Date(Date.now() + 86_400_000).toISOString() }, reviewId: review.id, grantPublish: true });
await req('PUT', '/v1/platform/settings', { body: { publishing: { adapter: 'mock' } } });
await post(`/v1/posts/${enc(ap.posts.find((p) => p.channelId === youtube.id).id)}/publish-now`);
await post(`/v1/posts/${enc(ap.posts.find((p) => p.channelId === tiktok.id).id)}/manual-link`, { url: 'https://www.tiktok.com/@demo_tumbler/video/7400000000000000001', publishedAt: null });

// 3) rejected in review (반려)
const rejected = await video(pvId, variantId, claim.id, campaign.id, '텀블러 세척 팁', 2);
const r3 = await get(`/v1/review/${enc(rejected)}`);
await post(`/v1/review/${enc(rejected)}/reject`, { renderId: r3.render.id, reason: '자막이 화면 하단 밖으로 잘립니다. 위치를 올려 다시 만들어 주세요.' });

// public landing page (/l/demo-tumbler) with the approved video's card
await req('PUT', '/v1/landing-page', { body: { handle: 'demo-tumbler', title: '데모 추천 상품' } });
await req('PUT', '/v1/platform/settings', { body: { landing: { enabled: true, partnersActivityUrl: 'https://example.test/l/demo-tumbler', partnersActivityRegisteredAt: new Date().toISOString() } } });
for (const l of (await get(`/v1/tracking-links?projectId=${enc(published)}`)).links) {
  await req('PATCH', `/v1/tracking-links/${enc(l.id)}`, { body: { officialUrl: 'https://shop.example.com/products/tumbler-500' } });
}
await get('/v1/landing-page'); // places the approved video's card

console.log(JSON.stringify({ review: pending, published, rejected, rights: rights.id, product: product.productId }));
