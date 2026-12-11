import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type AdminAuthorization, storyboardIssues, storyboardSchema } from '@acs/contracts';
import { assertExternalCallAllowed, createMockProviders, loadRegistryFile, mockRegistryEntries, mockStoryboard, notRunnableReasons, route, usdMicrosToKrw } from '../src';

const REGISTRY = resolve(__dirname, '../../../model-registry.example.json');
const now = new Date('2026-12-11T09:00:00Z');
const real = loadRegistryFile(REGISTRY);
const withMock = loadRegistryFile(REGISTRY, mockRegistryEntries(now, { includePaidCloud: true }));

describe('model registry', () => {
  it('loads the 49-model snapshot with every real model disabled', () => {
    expect(real.models).toHaveLength(49);
    expect(real.models.every((m) => !m.enabled)).toBe(true);
  });
  it('splits composite capabilities and classifies local vs cloud', () => {
    const by = (k: string) => real.models.find((m) => m.key === k)!;
    expect(by('nb3').capabilities).toEqual(['IMAGE_GENERATE', 'IMAGE_EDIT']);
    expect(by('gemini38.flash').capabilities).toEqual(['SCRIPT', 'QUALITY_CHECK']);
    expect(by('wan22.move')).toMatchObject({ location: 'LOCAL', billing: 'FREE' });
    expect(by('kling.v3.std')).toMatchObject({ location: 'CLOUD', billing: 'PAID' });
    expect(real.routing.QUALITY_CHECK).toContain('gemini38.flash');
    expect(real.routing.SCRIPT).toEqual(expect.arrayContaining(['gpt62.sol', 'qwen35.9b']));
  });
  it('A24 routes nothing while only the real (disabled) registry is present', () => {
    for (const capability of ['SCRIPT', 'MOTION_TRANSFER', 'IMAGE_TO_VIDEO', 'TTS'] as const) {
      const d = route(real, { capability, executionMode: 'HYBRID', allowCloudFallback: true, now });
      expect(d.selected).toBeUndefined();
      expect(d.considered.length).toBeGreaterThan(0);
      expect(d.considered.every((c) => !c.accepted && c.reason.includes('DISABLED'))).toBe(true);
    }
  });
  it('blocks an enabled paid model whose price is stale, unknown or quote-only', () => {
    const kling = { ...real.models.find((m) => m.key === 'kling.v3.std')!, enabled: true, verifiedAccountAccess: true };
    expect(notRunnableReasons(kling, real, now)).toEqual([]);
    expect(notRunnableReasons(kling, real, new Date('2026-12-13T00:00:00Z'))).toEqual(['PRICE_STALE']);
    const wan = { ...real.models.find((m) => m.key === 'wan.replace')!, enabled: true, verifiedAccountAccess: true };
    expect(notRunnableReasons(wan, real, now)).toEqual(expect.arrayContaining(['PRICE_UNKNOWN', 'QUOTE_REQUIRED']));
  });
});

describe('router', () => {
  it('T01 LOCAL_ONLY only ever selects a local model', () => {
    const d = route(withMock, { capability: 'MOTION_TRANSFER', executionMode: 'LOCAL_ONLY', allowCloudFallback: false, now });
    expect(d.selected?.key).toBe('mock.local');
    expect(d.considered.find((c) => c.key === 'mock.cloud')?.reason).toBe('MODE_LOCAL_ONLY');
  });
  it('CLOUD_ONLY selects cloud; HYBRID prefers local', () => {
    expect(route(withMock, { capability: 'SCRIPT', executionMode: 'CLOUD_ONLY', allowCloudFallback: false, now }).selected?.location).toBe('CLOUD');
    expect(route(withMock, { capability: 'SCRIPT', executionMode: 'HYBRID', allowCloudFallback: false, now }).selected?.key).toBe('mock.local');
  });
  it('HYBRID local failure does not move to cloud unless fallback was allowed', () => {
    const base = { capability: 'IMAGE_TO_VIDEO' as const, executionMode: 'HYBRID' as const, failedModelKeys: ['mock.local'], now };
    const no = route(withMock, { ...base, allowCloudFallback: false });
    expect(no.selected).toBeUndefined();
    expect(no.considered.filter((c) => c.reason === 'CLOUD_FALLBACK_NOT_ALLOWED').length).toBeGreaterThan(0);
    const yes = route(withMock, { ...base, allowCloudFallback: true });
    expect(yes.selected?.location).toBe('CLOUD');
    expect(yes.isExternalFallback).toBe(true);
  });
});

describe('router: HYBRID never reaches cloud silently', () => {
  it('no local model for the capability → still blocked unless fallback allowed; then flagged as external', () => {
    const reg = loadRegistryFile(REGISTRY, mockRegistryEntries(now));
    reg.models.find((m) => m.key === 'mock.local')!.enabled = false;
    const base = { capability: 'TTS' as const, executionMode: 'HYBRID' as const, now };
    const no = route(reg, { ...base, allowCloudFallback: false });
    expect(no.selected).toBeUndefined();
    expect(no.considered.find((c) => c.key === 'mock.cloud')?.reason).toBe('CLOUD_FALLBACK_NOT_ALLOWED');
    const yes = route(reg, { ...base, allowCloudFallback: true });
    expect([yes.selected?.key, yes.isExternalFallback]).toEqual(['mock.cloud', true]);
    // CLOUD_ONLY is an explicit choice, not a fallback.
    expect(route(reg, { ...base, executionMode: 'CLOUD_ONLY', allowCloudFallback: false }).isExternalFallback).toBe(false);
  });
});

describe('external call guard (ADR-0006)', () => {
  const paid = withMock.models.find((m) => m.key === 'mock.cloud.paid')!;
  const local = withMock.models.find((m) => m.key === 'mock.local')!;
  const auth = (over: Partial<AdminAuthorization>): AdminAuthorization => ({
    id: 'auth1', workspaceId: 'w', projectId: 'p', kind: 'PAID_API_CALL', maxAmountKrw: 1000, approvedBy: 'owner', approvedAt: now.toISOString(), ...over,
  });
  const ctx = { projectId: 'p', executionMode: 'HYBRID' as const, model: paid, isExternalFallback: false, estimateKrw: 400, committedPaidKrw: 0, authorizations: [] as AdminAuthorization[], paidProvidersEnabled: true, now };

  it('free local calls need no authorization', () => {
    expect(assertExternalCallAllowed({ ...ctx, model: local })).toEqual([]);
  });
  it('paid call without admin authorization is refused', () => {
    expect(() => assertExternalCallAllowed(ctx)).toThrow(/PAID_API_CALL authorization/);
  });
  it('paid call is refused when the deployment switch is off, even with authorization', () => {
    expect(() => assertExternalCallAllowed({ ...ctx, authorizations: [auth({})], paidProvidersEnabled: false })).toThrow(/disabled/);
  });
  it('authorization for another project, revoked, expired or too small does not count', () => {
    for (const a of [auth({ projectId: 'other' }), auth({ revokedAt: now.toISOString() }), auth({ expiresAt: '2026-12-10T00:00:00Z' }), auth({ maxAmountKrw: 399 })]) {
      expect(() => assertExternalCallAllowed({ ...ctx, authorizations: [a] })).toThrow();
    }
    expect(() => assertExternalCallAllowed({ ...ctx, authorizations: [auth({})], committedPaidKrw: 700 })).toThrow(/exceeded/);
    expect(assertExternalCallAllowed({ ...ctx, authorizations: [auth({})] })).toEqual(['auth1']);
  });
  it('LOCAL_ONLY never reaches a cloud model; fallback needs its own authorization', () => {
    expect(() => assertExternalCallAllowed({ ...ctx, executionMode: 'LOCAL_ONLY', authorizations: [auth({})] })).toThrow(/LOCAL_ONLY/);
    expect(() => assertExternalCallAllowed({ ...ctx, isExternalFallback: true, authorizations: [auth({})] })).toThrow(/EXTERNAL_FALLBACK/);
    expect(assertExternalCallAllowed({ ...ctx, isExternalFallback: true, authorizations: [auth({}), auth({ id: 'auth2', kind: 'EXTERNAL_FALLBACK' })] })).toEqual(['auth2', 'auth1']);
  });
  it('rounds KRW conversion up', () => {
    expect(usdMicrosToKrw(126_000, { usdKrw: 1450, capturedAt: '', source: 'fixed' })).toBe(183);
    expect(usdMicrosToKrw(1, { usdKrw: 1450, capturedAt: '', source: 'fixed' })).toBe(1);
  });
});

describe('mock provider', () => {
  it('runs submit → poll → result deterministically and never needs a network', async () => {
    const p = createMockProviders()['mock-local']!;
    const req = { jobId: 'j', attemptId: 'a', workspaceId: 'w', capability: 'IMAGE_TO_VIDEO' as const, modelKey: 'mock.local', inputAssetIds: ['x'], durationSec: 5, options: {} };
    const task = await p.submit(req);
    expect(await p.status(task)).toBe('RUNNING');
    expect(await p.status(task)).toBe('SUCCEEDED');
    const a = (await p.result(task)).artifacts[0]!;
    const b = (await p.result(task)).artifacts[0]!;
    expect(a.sha256).toBe(b.sha256);
    expect(a.durationMs).toBe(5000);
    expect((await p.estimateCost(req)).upperBoundMicros).toBe(0);
  });
  it.each([5, 7, 14, 20, 27, 30, 40, 55, 60])('mock storyboards are contract-valid for ads, static ads and dance at %ds', (durationSec) => {
    for (const [format, staticOnly] of [['MINIATURE', false], ['PRODUCT_SHOWCASE', true], ['DANCE', false]] as const) {
      const sb = storyboardSchema.parse(mockStoryboard({ format, staticOnly, durationSec, topic: 't', commercial: format !== 'DANCE', productAssetIds: ['pa'], claims: [{ claimId: 'c', approvedText: '가죽' }] }));
      expect(storyboardIssues(sb, { durationSec, allowedClaimIds: ['c'], allowedProductAssetIds: ['pa'] })).toEqual([]);
    }
  });
});
