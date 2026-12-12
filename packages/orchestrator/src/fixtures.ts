import { sha256Hex } from '@acs/contracts';
import type { Actor, Asset, InMemoryStore } from './domain';

/**
 * Fictional demo data for tests and local development ONLY. IDs match project.examples.json.
 * Statuses here (e.g. an APPROVED claim) are test fixtures, not real approvals of a real product.
 */
export const DEMO = {
  workspaceId: 'ws_demo',
  owner: { userId: 'user_owner', workspaceId: 'ws_demo' } as Actor,
  operator: { userId: 'user_operator', workspaceId: 'ws_demo' } as Actor,
  viewer: { userId: 'user_viewer', workspaceId: 'ws_demo' } as Actor,
  /** Customer reviewer of the fictional client 'client_demo' (sees only that client's projects). */
  clientReviewer: { userId: 'user_client', workspaceId: 'ws_demo' } as Actor,
  outsider: { userId: 'user_other', workspaceId: 'ws_other' } as Actor,
};

function asset(workspaceId: string, id: string, kind: Asset['kind'], mime: string, rightsId: string): Asset {
  const bytes = new TextEncoder().encode(`FIXTURE-${workspaceId}-${id}`);
  return { id, workspaceId, kind, mime, bytes, sha256: sha256Hex(bytes), rightsId };
}

export function seedDemo(s: InMemoryStore, now: Date): void {
  const w = DEMO.workspaceId, at = now.toISOString();
  s.members.push({ ...DEMO.owner, role: 'OWNER' }, { ...DEMO.operator, role: 'OPERATOR' }, { ...DEMO.viewer, role: 'VIEWER' }, { ...DEMO.outsider, role: 'OWNER' }, { ...DEMO.clientReviewer, role: 'CLIENT_REVIEWER', clientId: 'client_demo' });
  s.rights.set('rights_demo', { id: 'rights_demo', workspaceId: w, status: 'APPROVED', commercialAllowed: true, generativeProcessingAllowed: true, externalTransferAllowed: true, allowedPlatforms: ['YOUTUBE_SHORTS', 'INSTAGRAM_REELS', 'TIKTOK', 'OTHER'], expiresAt: null });
  s.rights.set('rights_audio_demo', { id: 'rights_audio_demo', workspaceId: w, status: 'APPROVED', commercialAllowed: true, generativeProcessingAllowed: true, externalTransferAllowed: true, allowedPlatforms: ['YOUTUBE_SHORTS', 'INSTAGRAM_REELS', 'TIKTOK', 'OTHER'], expiresAt: null });
  for (const a of [asset(w, 'asset_product_demo', 'PRODUCT_IMAGE', 'image/png', 'rights_demo'), asset(w, 'char_demo', 'CHARACTER', 'image/png', 'rights_demo'), asset(w, 'motion_demo', 'MOTION_VIDEO', 'video/mp4', 'rights_demo'), asset(w, 'evidence_demo', 'EVIDENCE', 'application/pdf', 'rights_demo'), asset(w, 'audio_demo', 'AUDIO', 'audio/wav', 'rights_audio_demo')]) s.assets.set(a.id, a);
  s.brandVersions.set('bv_demo', { id: 'bv_demo', workspaceId: w, brandId: 'brand_demo', versionNo: 1, name: '데모 브랜드 (가상)' });
  s.productVersions.set('pv_demo', { id: 'pv_demo', workspaceId: w, productId: 'product_demo', source: 'OWN', name: '가죽 이어폰 케이스 (가상 fixture)', category: 'GENERAL', brandVersionId: 'bv_demo', rightsRecordId: 'rights_demo', variants: [{ id: 'brown_demo', sku: 'CASE-BROWN', assetIds: ['asset_product_demo'] }], attributes: { material: '가죽', color: '갈색' } });
  s.claims.push({ workspaceId: w, claimId: 'claim_material_demo', approvedText: '가죽 케이스', status: 'APPROVED', expiresAt: null, variantIds: ['brown_demo'], productVersionId: 'pv_demo' });
  s.campaigns.set('camp_demo', { id: 'camp_demo', workspaceId: w, productVersionId: 'pv_demo', brandVersionId: 'bv_demo', purpose: 'OWN_PRODUCT', clientId: null, budgetKrw: 100000, status: 'ACTIVE' });
  s.destinations.set('dest_demo', { id: 'dest_demo', workspaceId: w, kind: 'PROFILE', platform: null, ref: 'profile-link-demo', verifiedAt: at });
  s.channels.set('ch_youtube', { id: 'ch_youtube', workspaceId: w, platform: 'YOUTUBE_SHORTS', enabled: true });
  s.channels.set('ch_instagram', { id: 'ch_instagram', workspaceId: w, platform: 'INSTAGRAM_REELS', enabled: true });
  // A second tenant, to prove isolation.
  s.rights.set('rights_other', { id: 'rights_other', workspaceId: 'ws_other', status: 'APPROVED', commercialAllowed: true, generativeProcessingAllowed: true, externalTransferAllowed: true, allowedPlatforms: [], expiresAt: null });
  s.assets.set('char_other', asset('ws_other', 'char_other', 'CHARACTER', 'image/png', 'rights_other'));
}
