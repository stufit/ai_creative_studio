import { describe, expect, it } from 'vitest';
import { mockStoryboard } from '@acs/providers';
import { type AdComplianceInput, adCompliance, approvalBindingHash, claimIssues, destinationIssues, offerIssues, requiredDisclosures, rightsIssues } from '../src';

const now = new Date('2026-12-11T00:00:00Z');
const rights = { id: 'r', workspaceId: 'w', status: 'APPROVED' as const, commercialAllowed: true, generativeProcessingAllowed: true, externalTransferAllowed: false, allowedPlatforms: [], expiresAt: null };

describe('rights / claims / destination gates', () => {
  it('T09 rights: pending, expired, non-commercial, no external transfer', () => {
    expect(rightsIssues(rights, { commercial: true, externalTransfer: false, now })).toEqual([]);
    expect(rightsIssues(undefined, { commercial: false, externalTransfer: false, now })).toEqual(['RIGHTS_MISSING']);
    expect(rightsIssues({ ...rights, status: 'PENDING' }, { commercial: false, externalTransfer: false, now })).toEqual(['RIGHTS_PENDING']);
    expect(rightsIssues({ ...rights, expiresAt: '2026-12-01T00:00:00Z' }, { commercial: false, externalTransfer: false, now })).toEqual(['RIGHTS_EXPIRED']);
    expect(rightsIssues({ ...rights, commercialAllowed: false }, { commercial: true, externalTransfer: false, now })).toEqual(['RIGHTS_NOT_COMMERCIAL']);
    expect(rightsIssues(rights, { commercial: true, externalTransfer: true, now })).toEqual(['RIGHTS_NO_EXTERNAL_TRANSFER']);
  });
  it('A08 claims: pending, expired, other SKU, other version, unknown', () => {
    const c = { claimId: 'c', approvedText: '가죽', status: 'APPROVED' as const, expiresAt: null, variantIds: ['brown'], productVersionId: 'pv' };
    const scope = { productVersionId: 'pv', variantId: 'brown', now };
    expect(claimIssues([c], ['c'], scope)).toEqual([]);
    expect(claimIssues([{ ...c, status: 'PENDING' }], ['c'], scope)).toEqual(['CLAIM_PENDING:c']);
    expect(claimIssues([{ ...c, expiresAt: '2026-01-01T00:00:00Z' }], ['c'], scope)).toEqual(['CLAIM_EXPIRED:c']);
    expect(claimIssues([c], ['c'], { ...scope, variantId: 'black' })).toEqual(['CLAIM_OTHER_SKU:c']);
    expect(claimIssues([c], ['c'], { ...scope, productVersionId: 'pv2' })).toEqual(['CLAIM_OTHER_PRODUCT_VERSION:c']);
    expect(claimIssues([c], ['zz'], scope)).toEqual(['CLAIM_NOT_FOUND:zz']);
  });
  it('A14/A15 destination and offer', () => {
    const d = { id: 'd', workspaceId: 'w', kind: 'PROFILE' as const, platform: null, ref: 'x', verifiedAt: now.toISOString() };
    expect(destinationIssues(d)).toEqual([]);
    expect(destinationIssues({ ...d, kind: 'DESCRIPTION_URL' })).toEqual(['DESTINATION_NOT_CLICKABLE']);
    expect(destinationIssues({ ...d, verifiedAt: null })).toEqual(['DESTINATION_UNVERIFIED']);
    const o = { id: 'o', workspaceId: 'w', productVersionId: 'pv', variantId: 'v', stockStatus: 'IN_STOCK' as const, validUntil: null, priceKrw: 1 };
    expect(offerIssues(o, now)).toEqual([]);
    expect(offerIssues({ ...o, stockStatus: 'OUT_OF_STOCK' }, now)).toEqual(['OFFER_OUT_OF_STOCK']);
    expect(offerIssues({ ...o, stockStatus: 'UNKNOWN' }, now)).toEqual(['OFFER_UNKNOWN']);
  });
});

describe('ad compliance hard fails', () => {
  const opts = { format: 'MINIATURE' as const, durationSec: 30, topic: 't', commercial: true, productAssetIds: ['pa'], claims: [{ claimId: 'c', approvedText: '가죽 케이스' }] };
  const base = (over: Partial<AdComplianceInput> = {}, sbOver = {}): AdComplianceInput => ({
    storyboard: mockStoryboard({ ...opts, ...sbOver }), productRenderMode: 'LOCKED_COMPOSITE', registeredProductAssets: { pa: 'HASH' },
    composites: [{ sceneId: 's4', productAssetId: 'pa', sourceSha256: 'HASH' }, { sceneId: 's5', productAssetId: 'pa', sourceSha256: 'HASH' }],
    renderedDisclosureCodes: ['AI_GENERATED', 'FICTIONAL_DEPICTION'], requiredDisclosureCodes: ['AI_GENERATED', 'FICTIONAL_DEPICTION'],
    approvedClaimTexts: ['가죽 케이스'], ctaDestinationId: 'd', snapshotDestinationId: 'd', ...over,
  });
  it('clean ad passes but still requires human review', () => {
    expect(adCompliance(base())).toMatchObject({ passed: true, hardFailCodes: [], requiresHumanReview: true });
  });
  it('A10 fake testimonial / expert endorsement', () => {
    for (const line of ['제가 직접 써봤는데 최고예요', '피부과 전문가도 추천', '내돈내산 후기']) {
      expect(adCompliance(base({}, { injectDialogue: line })).hardFailCodes).toContain('FAKE_ENDORSEMENT:s1');
    }
  });
  it('A11 product area regenerated under LOCKED_COMPOSITE', () => {
    expect(adCompliance(base({}, { generativeProductScene: true })).hardFailCodes).toContain('PRODUCT_REGENERATED:s4');
  });
  it('A12 composite source hash differs from the registered original', () => {
    const r = adCompliance(base({ composites: [{ sceneId: 's4', productAssetId: 'pa', sourceSha256: 'OTHER' }] }));
    expect(r.hardFailCodes).toEqual(expect.arrayContaining(['PRODUCT_HASH_MISMATCH:s4', 'PRODUCT_EVIDENCE_MISSING:s5']));
  });
  it('A13 missing disclosure; CTA mismatch', () => {
    expect(adCompliance(base({ renderedDisclosureCodes: ['AI_GENERATED'] })).hardFailCodes).toEqual(['DISCLOSURE_MISSING:FICTIONAL_DEPICTION']);
    expect(adCompliance(base({ ctaDestinationId: 'other' })).hardFailCodes).toEqual(['CTA_DESTINATION_MISMATCH']);
  });
  it('disclosure set depends on purpose, presenter and content', () => {
    const codes = (p: Parameters<typeof requiredDisclosures>[0]) => requiredDisclosures(p).map((d) => d.code);
    expect(codes({ purpose: 'AFFILIATE', format: 'UGC', presenterType: 'FICTIONAL_AI', hasGenerativeScenes: true, hasFictionalDepiction: false })).toEqual(['AI_GENERATED', 'AFFILIATE', 'VIRTUAL_PRESENTER']);
    expect(codes({ purpose: 'ENTERTAINMENT', format: 'DANCE', hasGenerativeScenes: true, hasFictionalDepiction: true })).toEqual(['AI_GENERATED']);
  });
});

describe('approval binding', () => {
  const b = { renderSha256: 'r', editManifestHash: 'e', caption: 'c', ctaDestinationId: 'd', channelIds: ['b', 'a'], snapshotHash: 's', disclosureCodes: ['X'], policyVersion: 'p' };
  it('A09 any bound field change produces a different hash; order does not', () => {
    const h = approvalBindingHash(b);
    expect(approvalBindingHash({ ...b, channelIds: ['a', 'b'] })).toBe(h);
    for (const k of ['renderSha256', 'editManifestHash', 'caption', 'ctaDestinationId', 'snapshotHash', 'policyVersion'] as const) {
      expect(approvalBindingHash({ ...b, [k]: 'changed' }), k).not.toBe(h);
    }
    expect(approvalBindingHash({ ...b, channelIds: ['a'] })).not.toBe(h);
  });
});
