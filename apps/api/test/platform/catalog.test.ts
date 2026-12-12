import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { platformApp } from './helpers';
import { parseCoupangUrl, riskTags, splitSentences } from '../../src/platform/catalog/coupang';
import { pngHasAlpha } from '../../src/platform/catalog/upload';

/** Minimal PNG header: signature + IHDR with the given colour type (6 = RGBA, 2 = RGB). Enough for sniffing. */
const png = (colourType = 2, extra = 'x') => {
  const b = Buffer.alloc(40 + extra.length);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(64, 16); b.writeUInt32BE(64, 20); b[24] = 8; b[25] = colourType;
  b.write(extra, 40, 'latin1');
  return b;
};
const pdf = () => Buffer.from('%PDF-1.4 test evidence (fixture)');

describe('catalog: products, assets, rights, claims (W06/W07, P1-WEB-09/10/11)', () => {
  let t: Awaited<ReturnType<typeof platformApp>>;
  let app: INestApplication;
  let owner: string, op: string, viewer: string;
  beforeAll(async () => {
    t = await platformApp(); app = t.app;
    [owner, op, viewer] = await Promise.all([t.login('owner@demo.local'), t.login('operator@demo.local'), t.login('viewer@demo.local')]);
  });
  afterAll(() => app.close());

  const upload = (cookie: string, query: Record<string, string>, body: Buffer) =>
    t.http().post(`/v1/assets?${new URLSearchParams(query)}`).set('Cookie', cookie).set('Content-Type', 'application/octet-stream').send(body);
  const approvedRights = async (label: string, extra: Record<string, unknown> = {}) => {
    const r = await t.http().post('/v1/rights').set('Cookie', op).send({ label, subjectType: 'OWN_PHOTO', commercialAllowed: true, generativeProcessingAllowed: true, allowedPlatforms: ['YOUTUBE_SHORTS'], ...extra });
    expect(r.status).toBe(201);
    expect(r.body.status).toBe('PENDING');
    const rev = await t.http().post(`/v1/rights/${r.body.id}/review`).set('Cookie', owner).send({ decision: 'APPROVED' });
    expect(rev.status).toBe(200);
    return r.body.id as string;
  };

  it('parses Coupang URLs locally and never makes a network request (A17); short links and other hosts are refused', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      const ok = await t.http().post('/v1/commerce/coupang/parse-url').set('Cookie', op)
        .send({ url: 'https://www.coupang.com/vp/products/1234567890?itemId=9876&vendorItemId=5555&q=abc' });
      expect(ok.status).toBe(200);
      expect(ok.body).toMatchObject({ productId: '1234567890', itemId: '9876', vendorItemId: '5555', infoSource: 'MANUAL', requested: false, existingProductId: null });
      expect(ok.body.partnersApi).toMatchObject({ enabled: false, reason: 'ACCOUNT_NOT_VERIFIED', subIdAttribution: true });
      const mobile = await t.http().post('/v1/commerce/coupang/parse-url').set('Cookie', op).send({ url: 'https://m.coupang.com/vm/products/42' });
      expect(mobile.body).toMatchObject({ productId: '42', itemId: null });
      for (const [url, reason] of [['https://link.coupang.com/a/abc123', 'SHORT_LINK'], ['https://evil.example/vp/products/1', 'NOT_COUPANG'], ['https://www.coupang.com/np/search?q=x', 'NO_PRODUCT_ID'], ['not a url', 'NOT_URL']]) {
        const r = await t.http().post('/v1/commerce/coupang/parse-url').set('Cookie', op).send({ url });
        expect(r.status, url).toBe(422);
        expect(r.body.reason).toBe(reason);
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally { fetchSpy.mockRestore(); }
    expect(parseCoupangUrl('https://coupang.com.evil.example/vp/products/1').ok).toBe(false);
  });

  it('Coupang URL product: manual info source, Partners API path refused (D1), official link checked, duplicates lead to a new version', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const url = 'https://www.coupang.com/vp/products/777000111?itemId=12&vendorItemId=34';
    const base = { entry: 'COUPANG_URL', url, name: '무선 충전 거치대 15W', priceKrw: 29900, brandVersionId: 'bv_demo', rightsId: 'rights_demo', category: 'GENERAL' };
    try {
      const api = await t.http().post('/v1/products').set('Cookie', op).send({ ...base, infoSource: 'PARTNERS_API' });
      expect(api.status).toBe(409);
      expect(api.body.reason).toBe('PARTNERS_API_DISABLED');
      expect((await t.http().post('/v1/products').set('Cookie', op).send({ ...base, officialLink: 'https://www.coupang.com/vp/products/1' })).status).toBe(422);
      const res = await t.http().post('/v1/products').set('Cookie', op).send({ ...base, officialLink: 'https://link.coupang.com/a/bcDe12', claimText: '고속 15W 충전 지원. 갤럭시·아이폰 모두 호환.\n국내 최저가!' });
      expect(res.status).toBe(201);
      expect(res.body.version).toMatchObject({ versionNo: 1, infoSource: 'MANUAL', attributes: { entry: 'COUPANG_URL', coupangProductId: '777000111', coupangItemId: '12', coupangVendorItemId: '34', priceKrw: '29900', officialLink: 'https://link.coupang.com/a/bcDe12', affiliateDisclosureRequired: 'true' } });
      expect(res.body.version.attributes.priceCheckedAt).toBeTruthy();
      expect(res.body.version.variants[0].sku).toBe('34');
      expect(res.body.candidates.map((c: { text: string }) => c.text)).toEqual(['고속 15W 충전 지원', '갤럭시·아이폰 모두 호환', '국내 최저가!']);
      const dup = await t.http().post('/v1/products').set('Cookie', op).send(base);
      expect(dup.status).toBe(409);
      expect(dup.body.reason).toBe('PRODUCT_EXISTS');
      const parsed = await t.http().post('/v1/commerce/coupang/parse-url').set('Cookie', op).send({ url });
      expect(parsed.body.existingProductId).toBe(res.body.productId);
      const v2 = await t.http().post(`/v1/products/${res.body.productId}/versions`).set('Cookie', op).send({ ...base, priceKrw: 27900 });
      expect(v2.status).toBe(201);
      expect(v2.body.version.versionNo).toBe(2);
      const detail = await t.http().get(`/v1/products/${res.body.productId}`).set('Cookie', viewer);
      expect(detail.status).toBe(200);
      expect(detail.body.versions.map((v: { versionNo: number }) => v.versionNo)).toEqual([2, 1]);
      expect(detail.body.source).toBe('AFFILIATE');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally { fetchSpy.mockRestore(); }
  });

  it('provider reference images are display-only: never a composite input, never masked, never referenced by a project', async () => {
    const up = await upload(op, { kind: 'PRODUCT_IMAGE', origin: 'PROVIDER_REFERENCE', filename: 'coupang-thumb.png' }, png());
    expect(up.status).toBe(201);
    expect(up.body).toMatchObject({ origin: 'PROVIDER_REFERENCE', rightsId: null, mime: 'image/png' });
    const ref = up.body.id as string;
    expect(t.studio.store.assets.has(ref)).toBe(false);
    const p = await t.http().post('/v1/products').set('Cookie', op).send({
      entry: 'COUPANG_URL', url: 'https://www.coupang.com/vp/products/5550001', name: '참고 이미지 상품', brandVersionId: 'bv_demo', rightsId: 'rights_demo',
      variants: [{ sku: 'REF-1', assets: [{ assetId: ref, angle: 'FRONT' }] }],
    });
    expect(p.status).toBe(201);
    const v = p.body.version.variants[0];
    expect(v.assets[0]).toMatchObject({ origin: 'PROVIDER_REFERENCE', compositeInput: false });
    expect(v.compositeInputAssetIds).toEqual([]);
    expect(t.studio.store.productVersions.get(p.body.version.id)!.variants[0]!.assetIds).toEqual([]);
    const mask = await t.http().post(`/v1/product-assets/${v.assets[0].id}/mask`).set('Cookie', op).set('Content-Type', 'application/octet-stream').send(png(6));
    expect(mask.status).toBe(422);
    expect(mask.body.reason).toBe('PROVIDER_REFERENCE_NOT_INPUT');
    // The Studio cannot see it at all: used as a composite background, the rights gate blocks the run.
    const proj = await t.http().post('/v1/projects').set('Cookie', op).send({
      schemaVersion: '2.1', purpose: 'OWN_PRODUCT', format: 'PRODUCT_SHOWCASE', style: 'CINEMATIC', executionMode: 'LOCAL_ONLY', durationSec: 20, aspectRatio: '9:16', language: 'ko-KR',
      maxCostKrw: 15000, allowCloudFallback: false, autoPublish: false, optimizationGoal: 'CONVERSIONS', variantCount: 1,
      input: { topic: 'x', productId: 'product_demo', productVersionId: 'pv_demo', variantId: 'brown_demo', brandVersionId: 'bv_demo', campaignId: 'camp_demo', claimIds: ['claim_material_demo'], rightsRecordId: 'rights_demo', destinationId: 'dest_demo', productRenderMode: 'LOCKED_COMPOSITE', compositeBackgroundAssetId: ref },
    });
    expect(proj.status).toBe(201);
    await t.studio.runProject({ userId: 'user_operator', workspaceId: 'ws_demo' }, proj.body.id, 'provider-ref-run');
    await t.studio.drain();
    const blocked = await t.studio.getProject({ userId: 'user_operator', workspaceId: 'ws_demo' }, proj.body.id);
    expect(blocked.state).toBe('BLOCKED_RIGHTS');
    expect(blocked.stateReasons).toContain(`ASSET_MISSING:${ref}`);
    // Nor evidence for a claim.
    const claim = await t.http().post('/v1/claims').set('Cookie', op).send({ productVersionId: p.body.version.id, text: '테스트', evidenceAssetId: ref });
    expect(claim.status).toBe(422);
  });

  it('own photo: angle upload → mask → derived cutout pending → human approval → the only composite input; usable by createProject (OWN_PRODUCT × PRODUCT_SHOWCASE)', async () => {
    const rightsId = await approvedRights('직접 촬영 (본인)');
    const orig = await upload(op, { kind: 'PRODUCT_IMAGE', origin: 'OWN_PHOTO', rightsId, angle: 'FRONT' }, png(2, 'front'));
    expect(orig.status).toBe(201);
    const brand = await t.http().post('/v1/brands').set('Cookie', op).send({ name: '테스트 브랜드', restrictions: ['최고', '유일'] });
    expect(brand.status).toBe(201);
    const bv = brand.body.versions[0].id as string;
    const p = await t.http().post('/v1/products').set('Cookie', op).send({
      entry: 'OWN_PHOTO', source: 'OWN', name: '원목 펜꽂이', category: 'GENERAL', brandVersionId: bv, rightsId, forbiddenPhrases: ['친환경'],
      attributes: { material: '원목' }, variants: [{ sku: 'PEN-OAK', color: '오크', assets: [{ assetId: orig.body.id, angle: 'FRONT' }] }],
    });
    expect(p.status).toBe(201);
    const pv = p.body.version;
    const original = pv.variants[0].assets[0];
    expect(original).toMatchObject({ origin: 'OWN_PHOTO', compositeInput: false, parentAssetId: null });
    expect(pv.variants[0].compositeInputAssetIds).toEqual([]);

    const noAlpha = await t.http().post(`/v1/product-assets/${original.id}/mask`).set('Cookie', op).set('Content-Type', 'application/octet-stream').send(png(2));
    expect(noAlpha.status).toBe(422);
    expect((await t.http().post(`/v1/product-assets/${original.id}/mask`).set('Cookie', viewer).set('Content-Type', 'application/octet-stream').send(png(6))).status).toBe(403);
    const derived = await t.http().post(`/v1/product-assets/${original.id}/mask`).set('Cookie', op).set('Content-Type', 'application/octet-stream').send(png(6, 'cutout'));
    expect(derived.status).toBe(201);
    expect(derived.body).toMatchObject({ parentAssetId: orig.body.id, derivation: 'MASK_CUTOUT', approvedAt: null, compositeInput: false, origin: 'OWN_PHOTO' });
    expect(t.studio.store.productVersions.get(pv.id)!.variants[0]!.assetIds).toEqual([]);
    expect((await t.http().post(`/v1/product-assets/${original.id}/approve`).set('Cookie', op)).status).toBe(422);
    const ok = await t.http().post(`/v1/product-assets/${derived.body.id}/approve`).set('Cookie', op);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ compositeInput: true });
    expect(ok.body.approvedAt).toBeTruthy();
    expect((await t.http().post(`/v1/product-assets/${derived.body.id}/approve`).set('Cookie', op)).status).toBe(409);
    expect(t.studio.store.productVersions.get(pv.id)!.variants[0]!.assetIds).toEqual([derived.body.assetId]);
    const after = await t.http().get(`/v1/product-versions/${pv.id}`).set('Cookie', viewer);
    expect(after.body.variants[0].compositeInputAssetIds).toEqual([derived.body.assetId]);

    const camp = await t.http().post('/v1/campaigns').set('Cookie', op).send({ productVersionId: pv.id, budgetKrw: 50000 });
    expect(camp.status).toBe(201);
    expect(camp.body).toMatchObject({ purpose: 'OWN_PRODUCT', status: 'ACTIVE', brandVersionId: bv });
    const project = await t.studio.createProject({ userId: 'user_operator', workspaceId: 'ws_demo' }, {
      schemaVersion: '2.1', purpose: 'OWN_PRODUCT', format: 'PRODUCT_SHOWCASE', style: 'CINEMATIC', executionMode: 'LOCAL_ONLY', durationSec: 20, aspectRatio: '9:16', language: 'ko-KR',
      maxCostKrw: 15000, allowCloudFallback: false, autoPublish: false, optimizationGoal: 'CONVERSIONS', variantCount: 1,
      input: { topic: '원목 펜꽂이 제품 소개', productId: pv.productId, productVersionId: pv.id, variantId: pv.variants[0].id, brandVersionId: bv, campaignId: camp.body.id, claimIds: [], rightsRecordId: rightsId, destinationId: 'dest_demo', productRenderMode: 'STATIC_MOTION' },
    });
    expect(project.state).toBe('DRAFT');
    await t.studio.runProject({ userId: 'user_operator', workspaceId: 'ws_demo' }, project.id, 'catalog-test-run');
    await t.studio.drain();
    const ran = await t.studio.getProject({ userId: 'user_operator', workspaceId: 'ws_demo' }, project.id);
    expect(ran.stateReasons.join(',')).not.toMatch(/RIGHTS|ASSET_MISSING|MISMATCH|VARIANT/);
    expect(ran.state).toBe('REVIEW_REQUIRED');
  });

  it('claims need evidence and a human approval; AI output or provider images are not evidence', async () => {
    const noEv = await t.http().post('/v1/claims').set('Cookie', op).send({ productVersionId: 'pv_demo', text: '방수 IPX7' });
    expect(noEv.status).toBe(422);
    const ev = await upload(op, { kind: 'EVIDENCE', filename: 'test-report.pdf' }, pdf());
    expect(ev.status).toBe(201);
    expect(ev.body.mime).toBe('application/pdf');
    expect((await t.http().post('/v1/claims').set('Cookie', op).send({ productVersionId: 'pv_demo', text: '방수', evidenceAssetId: 'char_demo' })).status).toBe(422);
    const c = await t.http().post('/v1/claims').set('Cookie', op).send({ productVersionId: 'pv_demo', variantId: 'brown_demo', text: '생활 방수 (IPX4 시험성적서)', evidenceAssetId: ev.body.id });
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ status: 'PENDING', evidenceAssetId: ev.body.id, variantId: 'brown_demo' });
    expect(t.studio.store.claims.find((x) => x.claimId === c.body.id)?.status).toBe('PENDING');
    expect((await t.http().post(`/v1/claims/${c.body.id}/review`).set('Cookie', viewer).send({ decision: 'APPROVED' })).status).toBe(403);
    const ok = await t.http().post(`/v1/claims/${c.body.id}/review`).set('Cookie', op).send({ decision: 'APPROVED', approvedText: '생활 방수(IPX4)' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: 'APPROVED', approvedText: '생활 방수(IPX4)' });
    expect(ok.body.reviewedAt).toBeTruthy();
    const list = await t.http().get('/v1/claims?status=APPROVED').set('Cookie', viewer);
    expect(list.body.claims.some((x: { id: string }) => x.id === c.body.id)).toBe(true);
  });

  it('claim candidates stay untrusted: never in claims or product data, promotion needs evidence + final text, the claim waits for approval', async () => {
    const res = await t.http().post('/v1/products/product_demo/claim-candidates').set('Cookie', op)
      .send({ source: 'PROVIDER_PAGE_COPY', text: '미끄럼 방지 실리콘 패드. 국내 최저가! 1년 써도 튼튼합니다.' });
    expect(res.status).toBe(201);
    const cands = res.body.candidates as { id: string; text: string; untrusted: boolean; riskTags: string[]; blocked: boolean; state: string }[];
    expect(cands.map((c) => c.text)).toEqual(['미끄럼 방지 실리콘 패드', '국내 최저가!', '1년 써도 튼튼합니다']);
    expect(cands.every((c) => c.untrusted && c.state === 'CANDIDATE')).toBe(true);
    const lowest = cands[1]!, material = cands[0]!;
    expect(lowest).toMatchObject({ blocked: true, riskTags: ['LOWEST_PRICE'] });
    expect(material.riskTags).toContain('MATERIAL');
    // Nothing the generator reads contains candidate text.
    const pv = t.studio.store.productVersions.get('pv_demo')!;
    expect(JSON.stringify([pv, t.studio.store.claims])).not.toContain('미끄럼');

    expect((await t.http().post(`/v1/claim-candidates/${material.id}/promote`).set('Cookie', op).send({ approvedText: '실리콘 패드' })).status).toBe(422);
    const ev = await upload(op, { kind: 'EVIDENCE' }, pdf());
    expect((await t.http().post(`/v1/claim-candidates/${material.id}/promote`).set('Cookie', op).send({ evidenceAssetId: ev.body.id })).status).toBe(422);
    expect((await t.http().post(`/v1/claim-candidates/${material.id}/promote`).set('Cookie', viewer).send({ evidenceAssetId: ev.body.id, approvedText: '실리콘 패드' })).status).toBe(403);
    expect((await t.http().post(`/v1/claim-candidates/${lowest.id}/promote`).set('Cookie', op).send({ evidenceAssetId: ev.body.id, approvedText: '최저가' })).status).toBe(422);
    const prom = await t.http().post(`/v1/claim-candidates/${material.id}/promote`).set('Cookie', op).send({ evidenceAssetId: ev.body.id, approvedText: '바닥면 실리콘 패드' });
    expect(prom.status).toBe(201);
    expect(prom.body.claim).toMatchObject({ status: 'PENDING', approvedText: '바닥면 실리콘 패드', evidenceSource: `CANDIDATE:${material.id}` });
    expect(prom.body.candidate).toMatchObject({ state: 'PROMOTED', promotedClaimId: prom.body.claim.id });
    // Not approved by promotion alone: the Studio still sees PENDING.
    expect(t.studio.store.claims.find((x) => x.claimId === prom.body.claim.id)?.status).toBe('PENDING');
    expect((await t.http().post(`/v1/claim-candidates/${material.id}/promote`).set('Cookie', op).send({ evidenceAssetId: ev.body.id, approvedText: 'x' })).status).toBe(409);
    expect((await t.http().post(`/v1/claim-candidates/${lowest.id}/dismiss`).set('Cookie', op)).body.state).toBe('DISMISSED');
    const open = await t.http().get('/v1/claim-candidates?state=CANDIDATE').set('Cookie', viewer);
    expect(open.body.candidates.map((c: { text: string }) => c.text)).toContain('1년 써도 튼튼합니다');
    expect(open.body.candidates.some((c: { id: string }) => c.id === material.id)).toBe(false);
  });

  it('uploads: bytes are sniffed, 8 MB cap, product images need an image and (except provider references) a rights record', async () => {
    expect((await upload(op, { kind: 'PRODUCT_IMAGE', origin: 'OWN_PHOTO', rightsId: 'rights_demo' }, Buffer.from('GIF89a not allowed'))).status).toBe(422);
    expect((await upload(op, { kind: 'PRODUCT_IMAGE', origin: 'OWN_PHOTO', rightsId: 'rights_demo' }, pdf())).status).toBe(422);
    expect((await upload(op, { kind: 'PRODUCT_IMAGE', origin: 'OWN_PHOTO' }, png())).status).toBe(404);
    expect((await upload(op, { kind: 'PRODUCT_IMAGE', origin: 'OWN_PHOTO', rightsId: 'rights_other' }, png())).status).toBe(404);
    const big = Buffer.concat([png(), Buffer.alloc(8 * 1024 * 1024)]);
    expect((await upload(op, { kind: 'PRODUCT_IMAGE', origin: 'LICENSED', rightsId: 'rights_demo' }, big)).status).toBe(422);
    const ok = await upload(op, { kind: 'PRODUCT_IMAGE', origin: 'LICENSED', rightsId: 'rights_demo', filename: '../../etc/passwd.png' }, png());
    expect(ok.status).toBe(201);
    expect(ok.body.filename).not.toContain('/');
    const content = await t.http().get(`/v1/assets/${ok.body.id}/content`).set('Cookie', viewer);
    expect(content.status).toBe(200);
    expect(content.headers['content-type']).toBe('image/png');
    expect(content.headers['x-content-type-options']).toBe('nosniff');
    expect((await t.http().get('/v1/assets/char_other/content').set('Cookie', viewer)).status).toBe(404);
  });

  it('roles: viewers read, operators write, only the OWNER reviews rights and registers commerce accounts; anonymous is 401', async () => {
    expect((await t.http().get('/v1/products').set('Cookie', viewer)).status).toBe(200);
    expect((await t.http().get('/v1/products')).status).toBe(401);
    expect((await t.http().post('/v1/products').set('Cookie', viewer).send({ name: 'x' })).status).toBe(403);
    expect((await t.http().post('/v1/brands').set('Cookie', viewer).send({ name: 'x' })).status).toBe(403);
    expect((await t.http().post('/v1/rights').set('Cookie', viewer).send({ label: 'x' })).status).toBe(403);
    const r = await t.http().post('/v1/rights').set('Cookie', op).send({ label: '라이선스 사진' });
    expect(r.body).toMatchObject({ status: 'PENDING', externalTransferAllowed: false, generativeProcessingAllowed: false });
    expect((await t.http().post(`/v1/rights/${r.body.id}/review`).set('Cookie', op).send({ decision: 'APPROVED' })).status).toBe(403);
    expect((await t.http().post('/v1/commerce/accounts').set('Cookie', op).send({ accountRef: 'AF1234567' })).status).toBe(403);
    const acc = await t.http().post('/v1/commerce/accounts').set('Cookie', owner).send({ accountRef: 'AF1234567' });
    expect(acc.status).toBe(201);
    expect(acc.body.status).toBe('UNVERIFIED');
    const status = await t.http().get('/v1/commerce/account').set('Cookie', viewer);
    expect(status.body).toMatchObject({ partners: { apiEnabled: false, subIdAttribution: true, verifiedAt: null }, partnersApi: { enabled: false } });
    expect(status.body.accounts).toHaveLength(1);
    expect((await t.http().get('/v1/products/product_demo').set('Cookie', viewer)).body.versions[0].variants[0].compositeInputAssetIds).toEqual(['asset_product_demo']);
    expect((await t.http().get('/v1/products/does-not-exist').set('Cookie', viewer)).status).toBe(404);
  });

  it('rights expiring within 14 days notify RIGHTS_EXPIRING once (mandatory kind)', async () => {
    const soon = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const r = await t.http().post('/v1/rights').set('Cookie', op).send({ label: '모델 초상권 (단기)', subjectType: 'LICENSED_IMAGE', expiresAt: soon });
    expect(r.body.expiry).toBe('D3');
    await t.http().get('/v1/rights').set('Cookie', viewer);
    await t.http().get('/v1/rights').set('Cookie', viewer);
    const n = await t.ctx.store.notifications.find('ws_demo', { kind: 'RIGHTS_EXPIRING', entityId: r.body.id });
    expect(n).toHaveLength(1);
    expect(n[0]!.href).toBe('/settings/rights');
  });

  it('helpers: sentence split keeps "갤럭시·아이폰", risk tags, alpha detection', () => {
    expect(splitSentences('A 문장입니다. B 문장!\n• C 항목')).toEqual(['A 문장입니다', 'B 문장!', 'C 항목']);
    expect(riskTags('갤럭시·아이폰 모두 호환')).toContain('COMPATIBILITY');
    expect(riskTags('생활 방수 IPX4')).toContain('WATERPROOF');
    for (const spec of ['4K 영상을 촬영', '3축 기계식 짐벌', '한 번 충전으로 오래', '120fps 슬로모션', '1인치 센서']) expect(riskTags(spec), spec).toContain('PERFORMANCE');
    expect(riskTags('한 손에 쥐는 크기')).toEqual([]);
    expect(pngHasAlpha(png(6))).toBe(true);
    expect(pngHasAlpha(png(2))).toBe(false);
  });
});
