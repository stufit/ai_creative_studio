import { createHash } from 'node:crypto';
import { sha256Hex } from '@acs/contracts';
import type { PrismaClient } from '@acs/db';
import type { Actor } from '@acs/orchestrator';
import type { LocalAssetStore } from './asset-store';

/**
 * Deterministic UUID for a fixture name, so the design examples (which use readable IDs like "pv_demo")
 * can be mapped onto the UUID primary keys of the database.
 */
export function demoId(name: string): string {
  const h = createHash('sha256').update(`acs-demo:${name}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const NAMES = [
  'ws_demo', 'ws_other', 'user_owner', 'user_operator', 'user_viewer', 'user_other', 'rights_demo', 'rights_audio_demo', 'rights_other',
  'asset_product_demo', 'char_demo', 'motion_demo', 'evidence_demo', 'audio_demo', 'char_other', 'brand_demo', 'bv_demo', 'product_demo',
  'pv_demo', 'brown_demo', 'claim_material_demo', 'camp_demo', 'dest_demo', 'ch_youtube', 'ch_instagram',
] as const;
export const DEMO_DB_IDS = Object.fromEntries(NAMES.map((n) => [n, demoId(n)])) as Record<(typeof NAMES)[number], string>;

const I = DEMO_DB_IDS;
export const DEMO_DB = {
  workspaceId: I.ws_demo,
  owner: { userId: I.user_owner, workspaceId: I.ws_demo } as Actor,
  operator: { userId: I.user_operator, workspaceId: I.ws_demo } as Actor,
  viewer: { userId: I.user_viewer, workspaceId: I.ws_demo } as Actor,
  outsider: { userId: I.user_other, workspaceId: I.ws_other } as Actor,
};

/** Rewrite the readable fixture IDs inside a design example into their database UUIDs. */
export function toDemoDbRequest<T>(request: T): T {
  const map = I as Record<string, string>;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return map[v] ?? v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const out = walk(request) as { input?: Record<string, unknown> } & T;
  return out;
}

/**
 * Fictional demo data for tests and local development ONLY (same content as the in-memory fixtures).
 * Statuses such as an APPROVED claim are fixtures, not real approvals of a real product.
 * Idempotent: does nothing when the demo workspace already exists.
 */
export async function seedDemoDatabase(db: PrismaClient, blobs: LocalAssetStore, now: Date = new Date()): Promise<boolean> {
  if (await db.workspace.findUnique({ where: { id: I.ws_demo }, select: { id: true } })) return false;
  const w = I.ws_demo, o = I.ws_other;
  const files: { key: string; bytes: Uint8Array }[] = [];
  const asset = (workspaceId: string, wsName: string, name: keyof typeof I, kind: string, mime: string, rightsId: string) => {
    const bytes = new TextEncoder().encode(`FIXTURE-${wsName}-${name}`);
    const key = `fixtures/${wsName}/${name}`;
    files.push({ key, bytes });
    return { id: I[name], workspaceId, key, kind, mime, sha256: sha256Hex(bytes), bytes: BigInt(bytes.length), provenanceJson: { source: 'demo-fixture' }, finalizedAt: now, rightsId };
  };
  const rights = (id: string, workspaceId: string, platforms: string[]) => ({
    id, workspaceId, subjectType: 'DEMO_FIXTURE', permissionStatus: 'APPROVED' as const, allowedPlatforms: platforms, commercialAllowed: true,
    generativeTransformAllowed: true, externalTransferAllowed: true, reviewedAt: now,
  });
  const all = ['YOUTUBE_SHORTS', 'INSTAGRAM_REELS', 'TIKTOK', 'OTHER'];
  const assets = [
    asset(w, 'ws_demo', 'asset_product_demo', 'PRODUCT_IMAGE', 'image/png', I.rights_demo), asset(w, 'ws_demo', 'char_demo', 'CHARACTER', 'image/png', I.rights_demo),
    asset(w, 'ws_demo', 'motion_demo', 'MOTION_VIDEO', 'video/mp4', I.rights_demo), asset(w, 'ws_demo', 'evidence_demo', 'EVIDENCE', 'application/pdf', I.rights_demo),
    asset(w, 'ws_demo', 'audio_demo', 'AUDIO', 'audio/wav', I.rights_audio_demo), asset(o, 'ws_other', 'char_other', 'CHARACTER', 'image/png', I.rights_other),
  ];
  for (const f of files) await blobs.write(f.key, f.bytes);

  await db.$transaction(async (tx) => {
    await tx.user.createMany({ data: (['user_owner', 'user_operator', 'user_viewer', 'user_other'] as const).map((n) => ({ id: I[n], email: `${n}@demo.invalid`, displayName: n })) });
    await tx.workspace.createMany({ data: [{ id: w, name: '데모 워크스페이스 (가상)', ownerId: I.user_owner }, { id: o, name: 'Other tenant (fixture)', ownerId: I.user_other }] });
    await tx.membership.createMany({ data: [
      { workspaceId: w, userId: I.user_owner, role: 'OWNER' }, { workspaceId: w, userId: I.user_operator, role: 'OPERATOR' },
      { workspaceId: w, userId: I.user_viewer, role: 'VIEWER' }, { workspaceId: o, userId: I.user_other, role: 'OWNER' },
    ] });
    await tx.rightsRecord.createMany({ data: [rights(I.rights_demo, w, all), rights(I.rights_audio_demo, w, all), rights(I.rights_other, o, [])] });
    await tx.asset.createMany({ data: assets });
    await tx.brand.create({ data: { id: I.brand_demo, workspaceId: w, name: '데모 브랜드 (가상)' } });
    await tx.brandVersion.create({ data: { id: I.bv_demo, workspaceId: w, brandId: I.brand_demo, versionNo: 1, colorsJson: {}, fontJson: {}, restrictionsJson: {} } });
    await tx.product.create({ data: { id: I.product_demo, workspaceId: w, source: 'OWN', name: '가죽 이어폰 케이스 (가상 fixture)' } });
    await tx.productVersion.create({ data: { id: I.pv_demo, workspaceId: w, productId: I.product_demo, versionNo: 1, category: 'GENERAL', name: '가죽 이어폰 케이스 (가상 fixture)', attributesJson: { material: '가죽', color: '갈색' }, brandVersionId: I.bv_demo, rightsId: I.rights_demo } });
    await tx.productVariant.create({ data: { id: I.brown_demo, workspaceId: w, productVersionId: I.pv_demo, sku: 'CASE-BROWN', color: '갈색' } });
    await tx.productAsset.create({ data: { workspaceId: w, variantId: I.brown_demo, assetId: I.asset_product_demo, angle: 'FRONT', type: 'PACKSHOT', transformationScope: 'LOCKED_COMPOSITE_ONLY', rightsId: I.rights_demo } });
    await tx.productClaim.create({ data: { id: I.claim_material_demo, workspaceId: w, productVersionId: I.pv_demo, variantId: I.brown_demo, approvedText: '가죽 케이스', locale: 'ko-KR', status: 'APPROVED', evidenceAssetId: I.evidence_demo, reviewerId: I.user_owner, reviewedAt: now } });
    await tx.campaign.create({ data: { id: I.camp_demo, workspaceId: w, name: '데모 캠페인 (가상)', purpose: 'OWN_PRODUCT', goal: 'CONVERSIONS', budgetKrw: 100000, status: 'ACTIVE', productVersionId: I.pv_demo, brandVersionId: I.bv_demo } });
    await tx.destination.create({ data: { id: I.dest_demo, workspaceId: w, kind: 'PROFILE', externalRef: 'profile-link-demo', verifiedAt: now, policyVersion: 'demo-fixture' } });
    await tx.channel.createMany({ data: [
      { id: I.ch_youtube, workspaceId: w, platform: 'YOUTUBE', externalChannelId: 'demo-youtube', enabled: true },
      { id: I.ch_instagram, workspaceId: w, platform: 'INSTAGRAM', externalChannelId: 'demo-instagram', enabled: true },
    ] });
  });
  return true;
}
