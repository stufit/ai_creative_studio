import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryCollection } from '../../src/platform/store/collection';
import { DEFAULT_FLAGS, landingPublic, mergeFlags } from '../../src/platform/flags';
import { platformApp } from './helpers';

describe('platform foundation: store, flags, support matrix', () => {
  let t: Awaited<ReturnType<typeof platformApp>>;
  let app: INestApplication;
  beforeAll(async () => { t = await platformApp(); app = t.app; });
  afterAll(() => app.close());

  it('memory collection: workspace scope, equality/in filters, ordering, unique keys', async () => {
    const c = new MemoryCollection<{ id: string; workspaceId: string; key: string; n: number; createdAt: Date }>({ name: 't', unique: [['workspaceId', 'key']] });
    await c.insert({ workspaceId: 'w1', key: 'a', n: 2 });
    await c.insert({ workspaceId: 'w1', key: 'b', n: 1 });
    await c.insert({ workspaceId: 'w2', key: 'a', n: 3 });
    expect((await c.find('w1', {}, { orderBy: 'n' })).map((r) => r.key)).toEqual(['b', 'a']);
    expect((await c.find('w1', { key: ['a', 'x'] })).map((r) => r.n)).toEqual([2]);
    await expect(c.insert({ workspaceId: 'w1', key: 'a', n: 9 })).rejects.toMatchObject({ code: 'CONFLICT', reason: 'DUPLICATE' });
    const other = (await c.find('w2'))[0]!;
    expect(await c.get('w1', other.id)).toBeUndefined();
    await expect(c.update('w1', other.id, { n: 0 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('flags: D1 subId attribution on, Partners API off, landing public only once registered (D2), clientAd fixed off', () => {
    expect(DEFAULT_FLAGS.partners).toMatchObject({ apiEnabled: false, subIdAttribution: true });
    expect(landingPublic(DEFAULT_FLAGS)).toBe(false);
    const wanted = mergeFlags(DEFAULT_FLAGS, { landing: { enabled: true } });
    expect(landingPublic(wanted)).toBe(false);
    expect(landingPublic(mergeFlags(wanted, { landing: { enabled: true, partnersActivityUrl: 'https://example.invalid/l/demo', partnersActivityRegisteredAt: '2026-12-12T00:00:00Z' } }))).toBe(true);
    expect(mergeFlags(DEFAULT_FLAGS, { clientAd: true }).clientAd).toBe(false);
  });

  it('GET /v1/support-matrix lists only runnable combinations; settings change is OWNER-only', async () => {
    const op = await t.login('operator@demo.local');
    const m = await t.http().get('/v1/support-matrix').set('Cookie', op);
    expect(m.status).toBe(200);
    expect(m.body.combos).toEqual(expect.arrayContaining([{ purpose: 'OWN_PRODUCT', format: 'PRODUCT_SHOWCASE' }, { purpose: 'ENTERTAINMENT', format: 'DANCE' }]));
    expect(m.body.combos.some((c: { purpose: string }) => c.purpose === 'CLIENT_AD' || c.purpose === 'AFFILIATE')).toBe(false);
    expect(m.body.productRenderModes).toEqual(['LOCKED_COMPOSITE', 'STATIC_MOTION', 'APPROVED_GENERATIVE']);
    // APPROVED_GENERATIVE is offered only through a code-defined ad recipe, with its TTS voices.
    expect(m.body.adRecipes).toEqual([expect.objectContaining({
      id: 'osmo-pocket4-concept1', durationSec: 30, productViews: ['BACK', 'THREE_QUARTER', 'SIDE', 'FRONT'], tts: 'supertonic3.ko', defaultVoice: 'F4',
      claimTexts: ['본체 앞면의 화면', '짐벌에 달린 카메라'],
    })]);
    expect(m.body.features).toMatchObject({ clientAd: false, partnersApi: false, landingPublic: false });
    expect((await t.http().put('/v1/platform/settings').set('Cookie', op).send({ landing: { enabled: true } })).status).toBe(403);
    const owner = await t.login('owner@demo.local');
    const put = await t.http().put('/v1/platform/settings').set('Cookie', owner).send({ landing: { enabled: true }, clientAd: true });
    expect(put.status).toBe(200);
    expect(put.body.flags.landing.enabled).toBe(true);
    expect(put.body.flags.clientAd).toBe(false);
    expect(put.body.effective.landingPublic).toBe(false);
    expect((await t.http().get('/v1/support-matrix')).status).toBe(401);
  });
});
