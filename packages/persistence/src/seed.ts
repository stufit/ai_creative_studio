import { createHash } from 'node:crypto';
import { sha256Hex } from '@acs/contracts';
import type { Prisma, PrismaClient } from '@acs/db';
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
  'ws_e2e', 'user_e2e_owner', 'user_e2e_viewer',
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

/** Ids of one workspace's fixture set. The demo set keeps its historical ids; another set prefixes every name. */
type FixtureName = (typeof NAMES)[number];
const fixtureIds = (prefix: string) => (n: FixtureName): string => (prefix ? demoId(`${prefix}${n}`) : I[n]);

/** Reference data of one workspace (rights, assets, brand, product, claim, campaign, destination, channels). */
async function seedReference(tx: Prisma.TransactionClient, id: (n: FixtureName) => string, w: string, wsName: string, owner: string, now: Date, files: { key: string; bytes: Uint8Array }[]): Promise<void> {
  const asset = (name: FixtureName, kind: string, mime: string, rightsId: string) => {
    const bytes = new TextEncoder().encode(`FIXTURE-${wsName}-${name}`);
    const key = `fixtures/${wsName}/${name}`;
    files.push({ key, bytes });
    return { id: id(name), workspaceId: w, key, kind, mime, sha256: sha256Hex(bytes), bytes: BigInt(bytes.length), provenanceJson: { source: 'demo-fixture' }, finalizedAt: now, rightsId };
  };
  const rights = (rid: string, platforms: string[]) => ({
    id: rid, workspaceId: w, subjectType: 'DEMO_FIXTURE', permissionStatus: 'APPROVED' as const, allowedPlatforms: platforms, commercialAllowed: true,
    generativeTransformAllowed: true, externalTransferAllowed: true, reviewedAt: now,
  });
  const all = ['YOUTUBE_SHORTS', 'INSTAGRAM_REELS', 'TIKTOK', 'OTHER'];
  await tx.rightsRecord.createMany({ data: [rights(id('rights_demo'), all), rights(id('rights_audio_demo'), all)] });
  await tx.asset.createMany({ data: [
    asset('asset_product_demo', 'PRODUCT_IMAGE', 'image/png', id('rights_demo')), asset('char_demo', 'CHARACTER', 'image/png', id('rights_demo')),
    asset('motion_demo', 'MOTION_VIDEO', 'video/mp4', id('rights_demo')), asset('evidence_demo', 'EVIDENCE', 'application/pdf', id('rights_demo')),
    asset('audio_demo', 'AUDIO', 'audio/wav', id('rights_audio_demo')),
  ] });
  await tx.brand.create({ data: { id: id('brand_demo'), workspaceId: w, name: '데모 브랜드 (가상)' } });
  await tx.brandVersion.create({ data: { id: id('bv_demo'), workspaceId: w, brandId: id('brand_demo'), versionNo: 1, colorsJson: {}, fontJson: {}, restrictionsJson: {} } });
  await tx.product.create({ data: { id: id('product_demo'), workspaceId: w, source: 'OWN', name: '가죽 이어폰 케이스 (가상 fixture)' } });
  await tx.productVersion.create({ data: { id: id('pv_demo'), workspaceId: w, productId: id('product_demo'), versionNo: 1, category: 'GENERAL', name: '가죽 이어폰 케이스 (가상 fixture)', attributesJson: { material: '가죽', color: '갈색' }, brandVersionId: id('bv_demo'), rightsId: id('rights_demo') } });
  await tx.productVariant.create({ data: { id: id('brown_demo'), workspaceId: w, productVersionId: id('pv_demo'), sku: 'CASE-BROWN', color: '갈색' } });
  await tx.productAsset.create({ data: { workspaceId: w, variantId: id('brown_demo'), assetId: id('asset_product_demo'), angle: 'FRONT', type: 'PACKSHOT', transformationScope: 'LOCKED_COMPOSITE_ONLY', rightsId: id('rights_demo') } });
  await tx.productClaim.create({ data: { id: id('claim_material_demo'), workspaceId: w, productVersionId: id('pv_demo'), variantId: id('brown_demo'), approvedText: '가죽 케이스', locale: 'ko-KR', status: 'APPROVED', evidenceAssetId: id('evidence_demo'), reviewerId: owner, reviewedAt: now } });
  await tx.campaign.create({ data: { id: id('camp_demo'), workspaceId: w, name: '데모 캠페인 (가상)', purpose: 'OWN_PRODUCT', goal: 'CONVERSIONS', budgetKrw: 100000, status: 'ACTIVE', productVersionId: id('pv_demo'), brandVersionId: id('bv_demo') } });
  await tx.destination.create({ data: { id: id('dest_demo'), workspaceId: w, kind: 'PROFILE', externalRef: 'profile-link-demo', verifiedAt: now, policyVersion: 'demo-fixture' } });
  await tx.channel.createMany({ data: [
    { id: id('ch_youtube'), workspaceId: w, platform: 'YOUTUBE', externalChannelId: `${wsName}-youtube`, enabled: true },
    { id: id('ch_instagram'), workspaceId: w, platform: 'INSTAGRAM', externalChannelId: `${wsName}-instagram`, enabled: true },
  ] });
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
  const otherBytes = new TextEncoder().encode('FIXTURE-ws_other-char_other');
  files.push({ key: 'fixtures/ws_other/char_other', bytes: otherBytes });
  await db.$transaction(async (tx) => {
    await tx.user.createMany({ data: (['user_owner', 'user_operator', 'user_viewer', 'user_other'] as const).map((n) => ({ id: I[n], email: `${n}@demo.invalid`, displayName: n })), skipDuplicates: true });
    await tx.workspace.createMany({ data: [{ id: w, name: '데모 워크스페이스 (가상)', ownerId: I.user_owner }, { id: o, name: 'Other tenant (fixture)', ownerId: I.user_other }] });
    await tx.membership.createMany({ data: [
      { workspaceId: w, userId: I.user_owner, role: 'OWNER' }, { workspaceId: w, userId: I.user_operator, role: 'OPERATOR' },
      { workspaceId: w, userId: I.user_viewer, role: 'VIEWER' }, { workspaceId: o, userId: I.user_other, role: 'OWNER' },
    ] });
    await tx.rightsRecord.create({ data: { id: I.rights_other, workspaceId: o, subjectType: 'DEMO_FIXTURE', permissionStatus: 'APPROVED', allowedPlatforms: [], commercialAllowed: true, generativeTransformAllowed: true, externalTransferAllowed: true, reviewedAt: now } });
    await tx.asset.create({ data: { id: I.char_other, workspaceId: o, key: 'fixtures/ws_other/char_other', kind: 'CHARACTER', mime: 'image/png', sha256: sha256Hex(otherBytes), bytes: BigInt(otherBytes.length), provenanceJson: { source: 'demo-fixture' }, finalizedAt: now, rightsId: I.rights_other } });
    await seedReference(tx, fixtureIds(''), w, 'ws_demo', I.user_owner, now, files);
  });
  for (const f of files) await blobs.write(f.key, f.bytes);
  return true;
}

/**
 * Development only: a separate workspace for the automated flows (scripts/e2e-flow.mjs, scripts/ui-flow.mjs), so their
 * test channels, products and videos never land in the demo workspace the screenshots and people use. Same fictional
 * reference data under its own ids. Accounts: e2e-owner@demo.local (OWNER), e2e-viewer@demo.local (VIEWER).
 * Idempotent; `scripts/dev-reset-workspace.ts --workspace e2e` empties it and seeds it again.
 */
export async function seedTestWorkspace(db: PrismaClient, blobs: LocalAssetStore, now: Date = new Date()): Promise<boolean> {
  if (await db.workspace.findUnique({ where: { id: I.ws_e2e }, select: { id: true } })) return false;
  const files: { key: string; bytes: Uint8Array }[] = [];
  await db.$transaction(async (tx) => {
    await tx.user.createMany({ data: (['user_e2e_owner', 'user_e2e_viewer'] as const).map((n) => ({ id: I[n], email: `${n}@demo.invalid`, displayName: n })), skipDuplicates: true });
    await tx.workspace.create({ data: { id: I.ws_e2e, name: 'E2E 테스트 워크스페이스 (자동 흐름 전용)', ownerId: I.user_e2e_owner } });
    await tx.membership.createMany({ data: [{ workspaceId: I.ws_e2e, userId: I.user_e2e_owner, role: 'OWNER' }, { workspaceId: I.ws_e2e, userId: I.user_e2e_viewer, role: 'VIEWER' }] });
    await seedReference(tx, fixtureIds('e2e:'), I.ws_e2e, 'ws_e2e', I.user_e2e_owner, now, files);
  });
  for (const f of files) await blobs.write(f.key, f.bytes);
  return true;
}
