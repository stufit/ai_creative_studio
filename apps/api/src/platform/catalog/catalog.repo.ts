import { createHash, randomUUID } from 'node:crypto';
import { DomainError, type Platform, type ProductCategory } from '@acs/contracts';
import { Prisma, type PrismaClient } from '@acs/db';
import type { Asset, InMemoryStore } from '@acs/orchestrator';
import { type AssetBlobStore, compositeInput, referenceImages } from '@acs/persistence';
import type { PlatformContext } from '../context';

/**
 * Catalog storage (docs/PLATFORM_WEB_DESIGN.md §2.2, §5.6, §5.7, §8.1). Two implementations with one shape:
 *  - memory: writes the Studio's InMemoryStore (rights, assets, productVersions, brandVersions, claims, campaigns) so
 *    the Studio sees new rows at once, plus side metadata the runtime shapes do not carry (origin, versionNo, ...).
 *  - prisma: writes the tables PrismaPersistence.loadReference reads (products, product_versions, product_variants,
 *    product_assets, rights_records, assets, brands, brand_versions, product_claims, campaigns, commerce_accounts).
 * Both apply the same composite-input rule (compositeInput): a provider reference image never becomes an input, an own
 * photo only as its approved derived cutout. In memory, the runtime variant.assetIds holds composite inputs only,
 * exactly as loadReference builds it from the database.
 */
export type AssetOrigin = 'OWN_PHOTO' | 'LICENSED' | 'PROVIDER_REFERENCE';
export const ASSET_ORIGINS: AssetOrigin[] = ['OWN_PHOTO', 'LICENSED', 'PROVIDER_REFERENCE'];
export type AssetKind = Asset['kind'];
export type InfoSource = 'PARTNERS_API' | 'MANUAL';
export type ReviewStatus = 'APPROVED' | 'PENDING' | 'REJECTED' | 'EXPIRED';

export interface RightsView {
  id: string; label: string; subjectType: string; status: ReviewStatus; commercialAllowed: boolean; generativeProcessingAllowed: boolean;
  externalTransferAllowed: boolean; allowedPlatforms: string[]; expiresAt: string | null; reviewedAt: string | null; createdAt: string | null;
}
export interface AssetView {
  id: string; kind: AssetKind; origin: AssetOrigin | null; mime: string; sha256: string; size: number; rightsId: string | null;
  filename: string | null; provenance: Record<string, unknown>; createdAt: string | null;
}
export interface BrandVersionView { id: string; brandId: string; versionNo: number; name: string; tone: string | null; restrictions: string[]; createdAt: string | null }
export interface BrandView { id: string; name: string; versions: BrandVersionView[] }
export interface ProductAssetView {
  id: string; variantId: string; assetId: string; angle: string; type: string; origin: AssetOrigin; parentAssetId: string | null; derivation: string | null;
  approvedAt: string | null; rightsId: string | null; compositeInput: boolean; mime: string | null; sha256: string | null; size: number | null; createdAt: string | null;
}
export interface VariantView { id: string; sku: string; color: string | null; assets: ProductAssetView[]; compositeInputAssetIds: string[] }
export interface ProductVersionView {
  id: string; productId: string; versionNo: number; name: string; category: ProductCategory; infoSource: InfoSource; attributes: Record<string, string>;
  brandVersionId: string; rightsId: string; createdAt: string | null; variants: VariantView[];
}
export interface ProductRow { id: string; source: 'OWN' | 'CLIENT' | 'AFFILIATE'; externalId: string | null; name: string; createdAt: string | null }
export interface ClaimView {
  id: string; productVersionId: string; variantId: string | null; approvedText: string; locale: string; status: ReviewStatus; expiresAt: string | null;
  evidenceAssetId: string | null; evidenceSource: string | null; reviewedAt: string | null; reviewerId: string | null; createdAt: string | null;
}
export interface CampaignView { id: string; name: string; purpose: string; productVersionId: string; brandVersionId: string; budgetKrw: number; status: string; createdAt: string | null }
export interface CommerceAccountView { id: string; provider: string; accountRef: string; status: string; permissions: string[]; createdAt: string | null }

export interface NewRights {
  label: string; subjectType: string; commercialAllowed: boolean; generativeProcessingAllowed: boolean; externalTransferAllowed: boolean;
  allowedPlatforms: string[]; expiresAt: Date | null;
}
export interface NewAsset { kind: AssetKind; origin: AssetOrigin | null; mime: string; bytes: Buffer; rightsId: string | null; filename: string | null; provenance: Record<string, unknown> }
export interface NewProductAsset { variantId: string; assetId: string; angle: string; type: string; origin: AssetOrigin; parentAssetId: string | null; derivation: string | null; rightsId: string | null }
export interface NewProductVersion {
  /** Existing product (new version) or a new product row. */
  productId?: string; product?: { source: 'OWN' | 'AFFILIATE'; externalId: string | null };
  name: string; category: ProductCategory; infoSource: InfoSource; attributes: Record<string, string>; brandVersionId: string; rightsId: string;
  variants: { sku: string; color: string | null; assets: Omit<NewProductAsset, 'variantId' | 'parentAssetId' | 'derivation'>[] }[];
}
export interface NewClaim { productVersionId: string; variantId: string | null; text: string; locale: string; evidenceAssetId: string; evidenceSource: string | null; expiresAt: Date | null }

export interface CatalogRepo {
  listRights(ws: string): Promise<RightsView[]>;
  getRights(ws: string, id: string): Promise<RightsView | undefined>;
  createRights(ws: string, r: NewRights): Promise<RightsView>;
  reviewRights(ws: string, id: string, status: 'APPROVED' | 'REJECTED', reviewerId: string, at: Date): Promise<RightsView>;

  createAsset(ws: string, a: NewAsset, at: Date, registration?: { id: string; tx?: Prisma.TransactionClient }): Promise<AssetView>;
  getAsset(ws: string, id: string): Promise<AssetView | undefined>;
  assetBytes(ws: string, id: string): Promise<{ mime: string; bytes: Uint8Array } | undefined>;

  listBrands(ws: string): Promise<BrandView[]>;
  getBrandVersion(ws: string, id: string): Promise<BrandVersionView | undefined>;
  createBrand(ws: string, name: string, tone: string | null, restrictions: string[], at: Date): Promise<BrandView>;
  createBrandVersion(ws: string, brandId: string, tone: string | null, restrictions: string[], at: Date): Promise<BrandVersionView>;

  listProducts(ws: string): Promise<(ProductRow & { versions: ProductVersionView[] })[]>;
  getProduct(ws: string, id: string): Promise<(ProductRow & { versions: ProductVersionView[] }) | undefined>;
  findProductByExternalId(ws: string, source: string, externalId: string): Promise<ProductRow | undefined>;
  getVersion(ws: string, id: string): Promise<ProductVersionView | undefined>;
  createProductVersion(ws: string, v: NewProductVersion, at: Date): Promise<ProductVersionView>;
  getProductAsset(ws: string, id: string): Promise<(ProductAssetView & { productVersionId: string }) | undefined>;
  addProductAsset(ws: string, pa: NewProductAsset, at: Date): Promise<ProductAssetView>;
  approveProductAsset(ws: string, id: string, at: Date): Promise<ProductAssetView>;

  listClaims(ws: string): Promise<ClaimView[]>;
  getClaim(ws: string, id: string): Promise<ClaimView | undefined>;
  createClaim(ws: string, c: NewClaim, at: Date): Promise<ClaimView>;
  reviewClaim(ws: string, id: string, status: 'APPROVED' | 'REJECTED', text: string | null, reviewerId: string, at: Date): Promise<ClaimView>;

  listCampaigns(ws: string): Promise<CampaignView[]>;
  createCampaign(ws: string, c: { name: string; purpose: 'OWN_PRODUCT' | 'AFFILIATE'; productVersionId: string; brandVersionId: string; budgetKrw: number }, at: Date): Promise<CampaignView>;

  listCommerceAccounts(ws: string): Promise<CommerceAccountView[]>;
  createCommerceAccount(ws: string, a: { provider: string; accountRef: string }, at: Date): Promise<CommerceAccountView>;
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const notFound = (what = 'Not found') => new DomainError('NOT_FOUND', what);
const toVariant = (id: string, sku: string, color: string | null, assets: ProductAssetView[]): VariantView => ({
  id, sku, color, assets, compositeInputAssetIds: assets.filter((a) => a.compositeInput).map((a) => a.assetId).sort(),
});
const isInput = (origin: string, approvedAt: string | null) => compositeInput({ origin, approvedAt: approvedAt ? new Date(approvedAt) : null });

export function catalogRepo(ctx: PlatformContext): CatalogRepo {
  return ctx.db ? new PrismaCatalogRepo(ctx.db, ctx.blobs) : new MemoryCatalogRepo(ctx.studio.store);
}

// =================================================================== memory
interface Side {
  rights: Map<string, { label: string; subjectType: string; reviewedAt: string | null; createdAt: string }>;
  assets: Map<string, { origin: AssetOrigin | null; filename: string | null; provenance: Record<string, unknown>; createdAt: string; size: number }>;
  /** Provider reference images are kept OUT of the Studio's asset map: nothing the Studio can reference (display only). */
  providerRefs: Map<string, { workspaceId: string; mime: string; bytes: Uint8Array; sha256: string }>;
  brands: Map<string, { workspaceId: string; name: string }>;
  brandVersions: Map<string, { tone: string | null; restrictions: string[]; createdAt: string }>;
  products: Map<string, ProductRow & { workspaceId: string }>;
  versions: Map<string, { versionNo: number; infoSource: InfoSource; createdAt: string; colors: Record<string, string | null> }>;
  productAssets: Map<string, ProductAssetView & { workspaceId: string; productVersionId: string }>;
  claims: Map<string, { locale: string; evidenceAssetId: string | null; evidenceSource: string | null; reviewedAt: string | null; reviewerId: string | null; createdAt: string }>;
  campaigns: Map<string, { name: string; createdAt: string }>;
  commerceAccounts: Map<string, CommerceAccountView & { workspaceId: string }>;
}
const SIDES = new WeakMap<InMemoryStore, Side>();
function side(s: InMemoryStore): Side {
  let x = SIDES.get(s);
  if (!x) {
    x = {
      rights: new Map(), assets: new Map(), providerRefs: new Map(), brands: new Map(), brandVersions: new Map(), products: new Map(),
      versions: new Map(), productAssets: new Map(), claims: new Map(), campaigns: new Map(), commerceAccounts: new Map(),
    };
    SIDES.set(s, x);
  }
  return x;
}

export class MemoryCatalogRepo implements CatalogRepo {
  private readonly x: Side;
  constructor(private readonly s: InMemoryStore) { this.x = side(s); }
  private mine<T extends { workspaceId: string }>(m: Map<string, T> | T[], ws: string): T[] { return [...m.values()].filter((r) => r.workspaceId === ws); }

  // ---------------------------------------------------------------- rights
  private rightsView(id: string): RightsView {
    const r = this.s.rights.get(id)!, m = this.x.rights.get(id);
    return {
      id, label: m?.label ?? id, subjectType: m?.subjectType ?? 'FIXTURE', status: r.status as ReviewStatus, commercialAllowed: r.commercialAllowed,
      generativeProcessingAllowed: r.generativeProcessingAllowed, externalTransferAllowed: r.externalTransferAllowed, allowedPlatforms: [...r.allowedPlatforms],
      expiresAt: r.expiresAt, reviewedAt: m?.reviewedAt ?? null, createdAt: m?.createdAt ?? null,
    };
  }
  async listRights(ws: string) { return this.mine(this.s.rights, ws).map((r) => this.rightsView(r.id)); }
  async getRights(ws: string, id: string) { return this.s.scoped(this.s.rights, ws, id) ? this.rightsView(id) : undefined; }
  async createRights(ws: string, r: NewRights) {
    const id = randomUUID();
    this.s.rights.set(id, {
      id, workspaceId: ws, status: 'PENDING', commercialAllowed: r.commercialAllowed, generativeProcessingAllowed: r.generativeProcessingAllowed,
      externalTransferAllowed: r.externalTransferAllowed, allowedPlatforms: r.allowedPlatforms as Platform[], expiresAt: iso(r.expiresAt),
    });
    this.x.rights.set(id, { label: r.label, subjectType: r.subjectType, reviewedAt: null, createdAt: new Date().toISOString() });
    return this.rightsView(id);
  }
  async reviewRights(ws: string, id: string, status: 'APPROVED' | 'REJECTED', _reviewerId: string, at: Date) {
    const r = this.s.scoped(this.s.rights, ws, id);
    if (!r) throw notFound();
    r.status = status;
    r.reviewedAt = at.toISOString();
    const m = this.x.rights.get(id) ?? { label: id, subjectType: 'FIXTURE', reviewedAt: null, createdAt: at.toISOString() };
    this.x.rights.set(id, { ...m, reviewedAt: r.reviewedAt });
    return this.rightsView(id);
  }

  // ---------------------------------------------------------------- assets
  async createAsset(ws: string, a: NewAsset, at: Date, registration?: { id: string; tx?: Prisma.TransactionClient }) {
    const id = registration?.id ?? randomUUID(), bytes = new Uint8Array(a.bytes), sha256 = sha(bytes);
    if (a.origin === 'PROVIDER_REFERENCE') this.x.providerRefs.set(id, { workspaceId: ws, mime: a.mime, bytes, sha256 });
    else this.s.assets.set(id, { id, workspaceId: ws, kind: a.kind, mime: a.mime, sha256, bytes, rightsId: a.rightsId ?? '' });
    this.x.assets.set(id, { origin: a.origin, filename: a.filename, provenance: a.provenance, createdAt: at.toISOString(), size: bytes.length });
    return (await this.getAsset(ws, id))!;
  }
  async getAsset(ws: string, id: string): Promise<AssetView | undefined> {
    const m = this.x.assets.get(id);
    const ref = this.x.providerRefs.get(id);
    if (ref && ref.workspaceId === ws) {
      return { id, kind: 'PRODUCT_IMAGE', origin: 'PROVIDER_REFERENCE', mime: ref.mime, sha256: ref.sha256, size: ref.bytes.length, rightsId: null, filename: m?.filename ?? null, provenance: m?.provenance ?? {}, createdAt: m?.createdAt ?? null };
    }
    const a = this.s.scoped(this.s.assets, ws, id);
    if (!a) return undefined;
    return {
      id, kind: a.kind, origin: m?.origin ?? (a.kind === 'PRODUCT_IMAGE' ? 'LICENSED' : null), mime: a.mime, sha256: a.sha256, size: m?.size ?? a.bytes.length,
      rightsId: a.rightsId || null, filename: m?.filename ?? null, provenance: m?.provenance ?? { source: 'fixture' }, createdAt: m?.createdAt ?? null,
    };
  }
  async assetBytes(ws: string, id: string) {
    const ref = this.x.providerRefs.get(id);
    if (ref) return ref.workspaceId === ws ? { mime: ref.mime, bytes: ref.bytes } : undefined;
    const a = this.s.scoped(this.s.assets, ws, id);
    return a ? { mime: a.mime, bytes: a.bytes } : undefined;
  }

  // ---------------------------------------------------------------- brands
  private brandVersionView(id: string): BrandVersionView {
    const v = this.s.brandVersions.get(id)!, m = this.x.brandVersions.get(id);
    return { id, brandId: v.brandId, versionNo: v.versionNo, name: this.x.brands.get(v.brandId)?.name ?? v.name, tone: m?.tone ?? null, restrictions: m?.restrictions ?? [], createdAt: m?.createdAt ?? null };
  }
  async listBrands(ws: string) {
    const byBrand = new Map<string, BrandVersionView[]>();
    for (const v of this.mine(this.s.brandVersions, ws)) byBrand.set(v.brandId, [...(byBrand.get(v.brandId) ?? []), this.brandVersionView(v.id)]);
    return [...byBrand].map(([id, versions]) => ({ id, name: versions[0]!.name, versions: versions.sort((a, b) => b.versionNo - a.versionNo) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  async getBrandVersion(ws: string, id: string) { return this.s.scoped(this.s.brandVersions, ws, id) ? this.brandVersionView(id) : undefined; }
  async createBrand(ws: string, name: string, tone: string | null, restrictions: string[], at: Date) {
    if ((await this.listBrands(ws)).some((b) => b.name === name)) throw new DomainError('CONFLICT', '같은 이름의 브랜드가 있습니다', [{ path: 'name', message: 'duplicate' }], 'DUPLICATE');
    const brandId = randomUUID();
    this.x.brands.set(brandId, { workspaceId: ws, name });
    await this.addBrandVersion(ws, brandId, name, 1, tone, restrictions, at);
    return (await this.listBrands(ws)).find((b) => b.id === brandId)!;
  }
  async createBrandVersion(ws: string, brandId: string, tone: string | null, restrictions: string[], at: Date) {
    const prior = this.mine(this.s.brandVersions, ws).filter((v) => v.brandId === brandId);
    if (!prior.length) throw notFound('Brand not found');
    return this.addBrandVersion(ws, brandId, prior[0]!.name, Math.max(...prior.map((v) => v.versionNo)) + 1, tone, restrictions, at);
  }
  private async addBrandVersion(ws: string, brandId: string, name: string, versionNo: number, tone: string | null, restrictions: string[], at: Date) {
    const id = randomUUID();
    this.s.brandVersions.set(id, { id, workspaceId: ws, brandId, versionNo, name });
    this.x.brandVersions.set(id, { tone, restrictions, createdAt: at.toISOString() });
    return this.brandVersionView(id);
  }

  // ---------------------------------------------------------------- products
  private paView(pa: ProductAssetView): ProductAssetView {
    const a = this.s.assets.get(pa.assetId) ?? this.x.providerRefs.get(pa.assetId);
    return { ...pa, compositeInput: isInput(pa.origin, pa.approvedAt), mime: a?.mime ?? null, sha256: a?.sha256 ?? null, size: a?.bytes.length ?? null };
  }
  private versionView(id: string): ProductVersionView {
    const pv = this.s.productVersions.get(id)!, m = this.x.versions.get(id);
    const pas = [...this.x.productAssets.values()].filter((p) => p.productVersionId === id);
    return {
      id, productId: pv.productId, versionNo: m?.versionNo ?? 1, name: pv.name, category: pv.category, infoSource: m?.infoSource ?? 'MANUAL',
      attributes: { ...pv.attributes }, brandVersionId: pv.brandVersionId, rightsId: pv.rightsRecordId, createdAt: m?.createdAt ?? null,
      variants: pv.variants.map((v) => {
        const rows = pas.filter((p) => p.variantId === v.id);
        // Fixture variants have no product_assets rows: their assets are registered LICENSED images (as the database seed).
        const legacy = v.assetIds.filter((aid) => !rows.some((r) => r.assetId === aid)).map((aid): ProductAssetView => ({
          id: `${v.id}:${aid}`, variantId: v.id, assetId: aid, angle: 'FRONT', type: 'PACKSHOT', origin: 'LICENSED', parentAssetId: null, derivation: null,
          approvedAt: null, rightsId: this.s.assets.get(aid)?.rightsId || null, compositeInput: true, mime: null, sha256: null, size: null, createdAt: null,
        }));
        return toVariant(v.id, v.sku, m?.colors[v.id] ?? null, [...legacy, ...rows].map(({ ...r }) => this.paView(r)));
      }),
    };
  }
  private productRow(ws: string, productId: string): ProductRow | undefined {
    const p = this.x.products.get(productId);
    if (p) return p.workspaceId === ws ? { id: p.id, source: p.source, externalId: p.externalId, name: p.name, createdAt: p.createdAt } : undefined;
    const pvs = this.mine(this.s.productVersions, ws).filter((v) => v.productId === productId);
    if (!pvs.length) return undefined;
    const latest = pvs.map((v) => this.versionView(v.id)).sort((a, b) => b.versionNo - a.versionNo)[0]!;
    return { id: productId, source: pvs[0]!.source, externalId: null, name: latest.name, createdAt: null };
  }
  async listProducts(ws: string) {
    const ids = new Set(this.mine(this.s.productVersions, ws).map((v) => v.productId));
    return [...ids].map((id) => this.withVersions(ws, id)!);
  }
  private withVersions(ws: string, id: string) {
    const row = this.productRow(ws, id);
    if (!row) return undefined;
    const versions = this.mine(this.s.productVersions, ws).filter((v) => v.productId === id).map((v) => this.versionView(v.id)).sort((a, b) => b.versionNo - a.versionNo);
    return { ...row, name: versions[0]?.name ?? row.name, versions };
  }
  async getProduct(ws: string, id: string) { return this.withVersions(ws, id); }
  async findProductByExternalId(ws: string, source: string, externalId: string) {
    const p = [...this.x.products.values()].find((r) => r.workspaceId === ws && r.source === source && r.externalId === externalId);
    return p ? this.productRow(ws, p.id) : undefined;
  }
  async getVersion(ws: string, id: string) { return this.s.scoped(this.s.productVersions, ws, id) ? this.versionView(id) : undefined; }
  async createProductVersion(ws: string, v: NewProductVersion, at: Date) {
    let productId = v.productId, source: ProductRow['source'];
    if (productId) {
      const row = this.productRow(ws, productId);
      if (!row) throw notFound('Product not found');
      source = row.source;
    } else {
      productId = randomUUID(); source = v.product!.source;
      this.x.products.set(productId, { id: productId, workspaceId: ws, source, externalId: v.product!.externalId, name: v.name, createdAt: at.toISOString() });
    }
    const prior = this.mine(this.s.productVersions, ws).filter((x) => x.productId === productId).map((x) => this.x.versions.get(x.id)?.versionNo ?? 1);
    const id = randomUUID(), colors: Record<string, string | null> = {};
    const variants = v.variants.map((vv) => {
      const vid = randomUUID();
      colors[vid] = vv.color;
      for (const a of vv.assets) {
        const paId = randomUUID();
        this.x.productAssets.set(paId, { ...a, id: paId, workspaceId: ws, productVersionId: id, variantId: vid, parentAssetId: null, derivation: null, approvedAt: null, compositeInput: false, mime: null, sha256: null, size: null, createdAt: at.toISOString() });
      }
      // Composite inputs only (same rule as PrismaPersistence.loadReference).
      return { id: vid, sku: vv.sku, assetIds: vv.assets.filter((a) => isInput(a.origin, null)).map((a) => a.assetId).sort(), referenceImages: referenceImages(vv.assets.map((a) => ({ ...a, parentAssetId: null }))) };
    });
    this.s.productVersions.set(id, {
      id, workspaceId: ws, productId, source, name: v.name, category: v.category, brandVersionId: v.brandVersionId, rightsRecordId: v.rightsId,
      variants, attributes: { ...v.attributes },
    });
    this.x.versions.set(id, { versionNo: prior.length ? Math.max(...prior) + 1 : 1, infoSource: v.infoSource, createdAt: at.toISOString(), colors });
    const p = this.x.products.get(productId);
    if (p) p.name = v.name;
    return this.versionView(id);
  }
  async getProductAsset(ws: string, id: string) {
    const pa = this.x.productAssets.get(id);
    if (!pa || pa.workspaceId !== ws) return undefined;
    const { workspaceId: _w, ...rest } = pa;
    return { ...this.paView(rest), productVersionId: pa.productVersionId };
  }
  async addProductAsset(ws: string, pa: NewProductAsset, at: Date) {
    const pv = this.mine(this.s.productVersions, ws).find((v) => v.variants.some((x) => x.id === pa.variantId));
    if (!pv) throw notFound('Variant not found');
    if ([...this.x.productAssets.values()].some((r) => r.variantId === pa.variantId && r.assetId === pa.assetId)) throw new DomainError('CONFLICT', 'Asset already attached', [], 'DUPLICATE');
    const id = randomUUID();
    const row = { ...pa, id, workspaceId: ws, productVersionId: pv.id, approvedAt: null, compositeInput: false, mime: null, sha256: null, size: null, createdAt: at.toISOString() };
    this.x.productAssets.set(id, row);
    const variant = pv.variants.find((v) => v.id === pa.variantId)!;
    variant.referenceImages = referenceImages([...(variant.referenceImages ?? []).map((r) => ({ ...r, origin: 'OWN_PHOTO', parentAssetId: null })), pa]);
    return (await this.getProductAsset(ws, id))!;
  }
  async approveProductAsset(ws: string, id: string, at: Date) {
    const pa = this.x.productAssets.get(id);
    if (!pa || pa.workspaceId !== ws) throw notFound();
    pa.approvedAt = at.toISOString();
    const pv = this.s.productVersions.get(pa.productVersionId)!;
    const variant = pv.variants.find((v) => v.id === pa.variantId)!;
    if (isInput(pa.origin, pa.approvedAt) && !variant.assetIds.includes(pa.assetId)) variant.assetIds = [...variant.assetIds, pa.assetId].sort();
    return (await this.getProductAsset(ws, id))!;
  }

  // ---------------------------------------------------------------- claims
  private claimView(c: InMemoryStore['claims'][number]): ClaimView {
    const m = this.x.claims.get(c.claimId);
    return {
      id: c.claimId, productVersionId: c.productVersionId, variantId: c.variantIds?.[0] ?? null, approvedText: c.approvedText, locale: m?.locale ?? 'ko-KR',
      status: c.status as ReviewStatus, expiresAt: c.expiresAt, evidenceAssetId: m?.evidenceAssetId ?? null, evidenceSource: m?.evidenceSource ?? null,
      reviewedAt: m?.reviewedAt ?? null, reviewerId: m?.reviewerId ?? null, createdAt: m?.createdAt ?? null,
    };
  }
  async listClaims(ws: string) { return this.s.claims.filter((c) => c.workspaceId === ws).map((c) => this.claimView(c)); }
  async getClaim(ws: string, id: string) { const c = this.s.claims.find((x) => x.workspaceId === ws && x.claimId === id); return c ? this.claimView(c) : undefined; }
  async createClaim(ws: string, c: NewClaim, at: Date) {
    const claimId = randomUUID();
    const row = { workspaceId: ws, claimId, productVersionId: c.productVersionId, variantIds: c.variantId ? [c.variantId] : null, approvedText: c.text, status: 'PENDING' as const, expiresAt: iso(c.expiresAt) };
    this.s.claims.push(row);
    this.x.claims.set(claimId, { locale: c.locale, evidenceAssetId: c.evidenceAssetId, evidenceSource: c.evidenceSource, reviewedAt: null, reviewerId: null, createdAt: at.toISOString() });
    return this.claimView(row);
  }
  async reviewClaim(ws: string, id: string, status: 'APPROVED' | 'REJECTED', text: string | null, reviewerId: string, at: Date) {
    const c = this.s.claims.find((x) => x.workspaceId === ws && x.claimId === id);
    if (!c) throw notFound('Claim not found');
    c.status = status;
    if (text) c.approvedText = text;
    const m = this.x.claims.get(id)!;
    this.x.claims.set(id, { ...m, reviewedAt: at.toISOString(), reviewerId });
    return this.claimView(c);
  }

  // ---------------------------------------------------------------- campaigns, commerce accounts
  async listCampaigns(ws: string) {
    return this.mine(this.s.campaigns, ws).map((c) => ({
      id: c.id, name: this.x.campaigns.get(c.id)?.name ?? c.id, purpose: c.purpose, productVersionId: c.productVersionId, brandVersionId: c.brandVersionId,
      budgetKrw: c.budgetKrw, status: c.status, createdAt: this.x.campaigns.get(c.id)?.createdAt ?? null,
    }));
  }
  async createCampaign(ws: string, c: { name: string; purpose: 'OWN_PRODUCT' | 'AFFILIATE'; productVersionId: string; brandVersionId: string; budgetKrw: number }, at: Date) {
    const id = randomUUID();
    this.s.campaigns.set(id, { id, workspaceId: ws, productVersionId: c.productVersionId, brandVersionId: c.brandVersionId, purpose: c.purpose, clientId: null, budgetKrw: c.budgetKrw, status: 'ACTIVE' });
    this.x.campaigns.set(id, { name: c.name, createdAt: at.toISOString() });
    return (await this.listCampaigns(ws)).find((x) => x.id === id)!;
  }
  async listCommerceAccounts(ws: string) { return this.mine(this.x.commerceAccounts, ws).map(({ workspaceId: _w, ...a }) => a); }
  async createCommerceAccount(ws: string, a: { provider: string; accountRef: string }, at: Date) {
    if (this.mine(this.x.commerceAccounts, ws).some((r) => r.provider === a.provider && r.accountRef === a.accountRef)) throw new DomainError('CONFLICT', '이미 등록된 계정입니다', [], 'DUPLICATE');
    const row = { id: randomUUID(), workspaceId: ws, provider: a.provider, accountRef: a.accountRef, status: 'UNVERIFIED', permissions: [], createdAt: at.toISOString() };
    this.x.commerceAccounts.set(row.id, row);
    const { workspaceId: _w, ...view } = row;
    return view;
  }
}

// =================================================================== PostgreSQL
type Tx = Prisma.TransactionClient;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Non-UUID ids can never match a row; asking PostgreSQL would be a 500 (invalid input syntax for uuid). */
const ok = (...ids: (string | null | undefined)[]) => ids.every((i) => i === null || i === undefined || UUID.test(i));
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
type PaRow = { id: string; variantId: string; assetId: string; angle: string; type: string; origin: AssetOrigin; parentAssetId: string | null; derivation: string | null; approvedAt: Date | null; rightsId: string | null; createdAt: Date; asset?: { mime: string; sha256: string; bytes: bigint } | null };
const paFromRow = (r: PaRow): ProductAssetView => ({
  id: r.id, variantId: r.variantId, assetId: r.assetId, angle: r.angle, type: r.type, origin: r.origin, parentAssetId: r.parentAssetId, derivation: r.derivation,
  approvedAt: iso(r.approvedAt), rightsId: r.rightsId, compositeInput: compositeInput(r), mime: r.asset?.mime ?? null, sha256: r.asset?.sha256 ?? null,
  size: r.asset ? Number(r.asset.bytes) : null, createdAt: iso(r.createdAt),
});
const VERSION_INCLUDE = { productVariants: { include: { productAssets: { include: { asset: { select: { mime: true, sha256: true, bytes: true } } } } } } } as const;

export class PrismaCatalogRepo implements CatalogRepo {
  constructor(private readonly db: PrismaClient, private readonly blobs?: AssetBlobStore) {}

  private rightsFromRow(r: Prisma.RightsRecordGetPayload<object>): RightsView {
    return {
      id: r.id, label: r.subjectRef ?? r.subjectType, subjectType: r.subjectType, status: r.revokedAt ? 'REJECTED' : r.permissionStatus,
      commercialAllowed: r.commercialAllowed, generativeProcessingAllowed: r.generativeTransformAllowed, externalTransferAllowed: r.externalTransferAllowed,
      allowedPlatforms: r.allowedPlatforms, expiresAt: iso(r.expiresAt), reviewedAt: iso(r.reviewedAt), createdAt: iso(r.createdAt),
    };
  }
  async listRights(ws: string) { return (await this.db.rightsRecord.findMany({ where: { workspaceId: ws }, orderBy: { createdAt: 'desc' } })).map((r) => this.rightsFromRow(r)); }
  async getRights(ws: string, id: string) {
    if (!ok(id)) return undefined;
    const r = await this.db.rightsRecord.findFirst({ where: { workspaceId: ws, id } });
    return r ? this.rightsFromRow(r) : undefined;
  }
  async createRights(ws: string, r: NewRights) {
    return this.rightsFromRow(await this.db.rightsRecord.create({ data: {
      workspaceId: ws, subjectType: r.subjectType, subjectRef: r.label, permissionStatus: 'PENDING', allowedPlatforms: r.allowedPlatforms,
      commercialAllowed: r.commercialAllowed, generativeTransformAllowed: r.generativeProcessingAllowed, externalTransferAllowed: r.externalTransferAllowed, expiresAt: r.expiresAt,
    } }));
  }
  async reviewRights(ws: string, id: string, status: 'APPROVED' | 'REJECTED', reviewerId: string, at: Date) {
    if (!(await this.getRights(ws, id))) throw notFound();
    return this.rightsFromRow(await this.db.rightsRecord.update({ where: { id }, data: { permissionStatus: status, reviewedAt: at, reviewerId: ok(reviewerId) ? reviewerId : null } }));
  }

  private assetFromRow(a: Prisma.AssetGetPayload<object>): AssetView {
    const prov = (a.provenanceJson ?? {}) as Record<string, unknown>;
    const origin = typeof prov.origin === 'string' && (ASSET_ORIGINS as string[]).includes(prov.origin) ? prov.origin as AssetOrigin : a.kind === 'PRODUCT_IMAGE' ? 'LICENSED' : null;
    return {
      id: a.id, kind: (a.kind ?? 'UNKNOWN') as AssetKind, origin, mime: a.mime, sha256: a.sha256, size: Number(a.bytes), rightsId: a.rightsId,
      filename: typeof prov.filename === 'string' ? prov.filename : null, provenance: prov, createdAt: iso(a.createdAt),
    };
  }
  async createAsset(ws: string, a: NewAsset, at: Date, registration?: { id: string; tx?: Prisma.TransactionClient }) {
    const writer = this.blobs as (AssetBlobStore & { write?: (key: string, b: Uint8Array) => Promise<void> }) | undefined;
    if (!writer?.write) throw new DomainError('UNSUPPORTED', 'Asset storage is not writable in this deployment');
    const id = registration?.id ?? randomUUID(), bytes = new Uint8Array(a.bytes), key = `uploads/${ws}/${id}`;
    await writer.write(key, bytes);
    const row = await (registration?.tx ?? this.db).asset.create({ data: {
      id, workspaceId: ws, key, kind: a.kind, mime: a.mime, sha256: sha(bytes), bytes: BigInt(bytes.length),
      provenanceJson: json({ ...a.provenance, origin: a.origin, filename: a.filename }), finalizedAt: at,
      // A provider reference carries no rights: the Studio's rights gate refuses it anywhere it could be an input.
      rightsId: a.origin === 'PROVIDER_REFERENCE' ? null : a.rightsId,
    } });
    return this.assetFromRow(row);
  }
  async getAsset(ws: string, id: string) {
    if (!ok(id)) return undefined;
    const a = await this.db.asset.findFirst({ where: { workspaceId: ws, id } });
    return a ? this.assetFromRow(a) : undefined;
  }
  async assetBytes(ws: string, id: string) {
    if (!ok(id)) return undefined;
    const a = await this.db.asset.findFirst({ where: { workspaceId: ws, id } });
    const bytes = a && await this.blobs?.read(a.key);
    return a && bytes ? { mime: a.mime, bytes } : undefined;
  }

  private bvFromRow(v: Prisma.BrandVersionGetPayload<object>, name: string): BrandVersionView {
    const r = (v.restrictionsJson ?? {}) as { phrases?: unknown };
    const t = (v.toneJson ?? {}) as { text?: unknown };
    return {
      id: v.id, brandId: v.brandId, versionNo: v.versionNo, name, tone: typeof t.text === 'string' ? t.text : null,
      restrictions: Array.isArray(r.phrases) ? r.phrases.filter((x): x is string => typeof x === 'string') : [], createdAt: iso(v.createdAt),
    };
  }
  async listBrands(ws: string) {
    const rows = await this.db.brand.findMany({ where: { workspaceId: ws }, include: { brandVersions: { orderBy: { versionNo: 'desc' } } }, orderBy: { name: 'asc' } });
    return rows.map((b) => ({ id: b.id, name: b.name, versions: b.brandVersions.map((v) => this.bvFromRow(v, b.name)) }));
  }
  async getBrandVersion(ws: string, id: string) {
    if (!ok(id)) return undefined;
    const v = await this.db.brandVersion.findFirst({ where: { workspaceId: ws, id }, include: { brand: true } });
    return v ? this.bvFromRow(v, v.brand.name) : undefined;
  }
  async createBrand(ws: string, name: string, tone: string | null, restrictions: string[], at: Date) {
    if (await this.db.brand.findFirst({ where: { workspaceId: ws, name } })) throw new DomainError('CONFLICT', '같은 이름의 브랜드가 있습니다', [{ path: 'name', message: 'duplicate' }], 'DUPLICATE');
    const b = await this.db.$transaction(async (tx) => {
      const brand = await tx.brand.create({ data: { workspaceId: ws, name, createdAt: at } });
      await tx.brandVersion.create({ data: { workspaceId: ws, brandId: brand.id, versionNo: 1, colorsJson: {}, fontJson: {}, toneJson: tone ? { text: tone } : Prisma.JsonNull, restrictionsJson: { phrases: restrictions }, createdAt: at } });
      return brand;
    });
    return (await this.listBrands(ws)).find((x) => x.id === b.id)!;
  }
  async createBrandVersion(ws: string, brandId: string, tone: string | null, restrictions: string[], at: Date) {
    if (!ok(brandId)) throw notFound('Brand not found');
    const brand = await this.db.brand.findFirst({ where: { workspaceId: ws, id: brandId }, include: { brandVersions: { orderBy: { versionNo: 'desc' }, take: 1 } } });
    if (!brand) throw notFound('Brand not found');
    const v = await this.db.brandVersion.create({ data: {
      workspaceId: ws, brandId, versionNo: (brand.brandVersions[0]?.versionNo ?? 0) + 1, colorsJson: {}, fontJson: {},
      toneJson: tone ? { text: tone } : Prisma.JsonNull, restrictionsJson: { phrases: restrictions }, createdAt: at,
    } });
    return this.bvFromRow(v, brand.name);
  }

  private pvFromRow(pv: Prisma.ProductVersionGetPayload<{ include: typeof VERSION_INCLUDE }>): ProductVersionView {
    return {
      id: pv.id, productId: pv.productId, versionNo: pv.versionNo, name: pv.name, category: pv.category, infoSource: pv.infoSource,
      attributes: (pv.attributesJson ?? {}) as Record<string, string>, brandVersionId: pv.brandVersionId, rightsId: pv.rightsId, createdAt: iso(pv.createdAt),
      variants: [...pv.productVariants].sort((a, b) => a.sku.localeCompare(b.sku)).map((v) => toVariant(v.id, v.sku, v.color, v.productAssets.map((pa) => paFromRow(pa as PaRow)))),
    };
  }
  private productFromRow(p: Prisma.ProductGetPayload<{ include: { productVersions: { include: typeof VERSION_INCLUDE } } }>) {
    const versions = p.productVersions.map((v) => this.pvFromRow(v)).sort((a, b) => b.versionNo - a.versionNo);
    return { id: p.id, source: p.source, externalId: p.externalId, name: versions[0]?.name ?? p.name, createdAt: iso(p.createdAt), versions };
  }
  async listProducts(ws: string) {
    const rows = await this.db.product.findMany({ where: { workspaceId: ws }, include: { productVersions: { include: VERSION_INCLUDE } }, orderBy: { createdAt: 'desc' } });
    return rows.map((p) => this.productFromRow(p));
  }
  async getProduct(ws: string, id: string) {
    if (!ok(id)) return undefined;
    const p = await this.db.product.findFirst({ where: { workspaceId: ws, id }, include: { productVersions: { include: VERSION_INCLUDE } } });
    return p ? this.productFromRow(p) : undefined;
  }
  async findProductByExternalId(ws: string, source: string, externalId: string) {
    const p = await this.db.product.findFirst({ where: { workspaceId: ws, source: source as 'OWN', externalId } });
    return p ? { id: p.id, source: p.source, externalId: p.externalId, name: p.name, createdAt: iso(p.createdAt) } : undefined;
  }
  async getVersion(ws: string, id: string) {
    if (!ok(id)) return undefined;
    const pv = await this.db.productVersion.findFirst({ where: { workspaceId: ws, id }, include: VERSION_INCLUDE });
    return pv ? this.pvFromRow(pv) : undefined;
  }
  async createProductVersion(ws: string, v: NewProductVersion, at: Date) {
    if (v.productId && !ok(v.productId)) throw notFound('Product not found');
    const id = await this.db.$transaction(async (tx: Tx) => {
      let productId = v.productId;
      if (productId) {
        if (!(await tx.product.findFirst({ where: { workspaceId: ws, id: productId } }))) throw notFound('Product not found');
        await tx.product.update({ where: { id: productId }, data: { name: v.name } });
      } else {
        productId = (await tx.product.create({ data: { workspaceId: ws, source: v.product!.source, externalId: v.product!.externalId, name: v.name, createdAt: at } })).id;
      }
      const last = await tx.productVersion.findFirst({ where: { workspaceId: ws, productId }, orderBy: { versionNo: 'desc' } });
      const pv = await tx.productVersion.create({ data: {
        workspaceId: ws, productId, versionNo: (last?.versionNo ?? 0) + 1, category: v.category, name: v.name, attributesJson: v.attributes,
        infoSource: v.infoSource, brandVersionId: v.brandVersionId, rightsId: v.rightsId, createdAt: at,
      } });
      for (const vv of v.variants) {
        const variant = await tx.productVariant.create({ data: { workspaceId: ws, productVersionId: pv.id, sku: vv.sku, color: vv.color, createdAt: at } });
        for (const a of vv.assets) {
          await tx.productAsset.create({ data: {
            workspaceId: ws, variantId: variant.id, assetId: a.assetId, angle: a.angle, type: a.type, origin: a.origin, rightsId: a.rightsId,
            transformationScope: a.origin === 'PROVIDER_REFERENCE' ? 'DISPLAY_ONLY' : 'LOCKED_COMPOSITE_ONLY', createdAt: at,
          } });
        }
      }
      return pv.id;
    });
    return (await this.getVersion(ws, id))!;
  }
  async getProductAsset(ws: string, id: string) {
    if (!ok(id)) return undefined;
    const r = await this.db.productAsset.findFirst({ where: { workspaceId: ws, id }, include: { asset: { select: { mime: true, sha256: true, bytes: true } }, variant: { select: { productVersionId: true } } } });
    return r ? { ...paFromRow(r as PaRow), productVersionId: r.variant.productVersionId } : undefined;
  }
  async addProductAsset(ws: string, pa: NewProductAsset, at: Date) {
    if (!ok(pa.variantId) || !(await this.db.productVariant.findFirst({ where: { workspaceId: ws, id: pa.variantId } }))) throw notFound('Variant not found');
    const r = await this.db.productAsset.create({ data: {
      workspaceId: ws, variantId: pa.variantId, assetId: pa.assetId, angle: pa.angle, type: pa.type, origin: pa.origin, parentAssetId: pa.parentAssetId,
      derivation: pa.derivation, rightsId: pa.rightsId, transformationScope: 'LOCKED_COMPOSITE_ONLY', createdAt: at,
    } });
    return (await this.getProductAsset(ws, r.id))!;
  }
  async approveProductAsset(ws: string, id: string, at: Date) {
    if (!(await this.getProductAsset(ws, id))) throw notFound();
    await this.db.productAsset.update({ where: { id }, data: { approvedAt: at } });
    return (await this.getProductAsset(ws, id))!;
  }

  private claimFromRow(c: Prisma.ProductClaimGetPayload<object>): ClaimView {
    return {
      id: c.id, productVersionId: c.productVersionId, variantId: c.variantId, approvedText: c.approvedText, locale: c.locale, status: c.status,
      expiresAt: iso(c.expiresAt), evidenceAssetId: c.evidenceAssetId, evidenceSource: c.evidenceSource, reviewedAt: iso(c.reviewedAt), reviewerId: c.reviewerId, createdAt: iso(c.createdAt),
    };
  }
  async listClaims(ws: string) { return (await this.db.productClaim.findMany({ where: { workspaceId: ws }, orderBy: { createdAt: 'desc' } })).map((c) => this.claimFromRow(c)); }
  async getClaim(ws: string, id: string) {
    if (!ok(id)) return undefined;
    const c = await this.db.productClaim.findFirst({ where: { workspaceId: ws, id } });
    return c ? this.claimFromRow(c) : undefined;
  }
  async createClaim(ws: string, c: NewClaim, at: Date) {
    return this.claimFromRow(await this.db.productClaim.create({ data: {
      workspaceId: ws, productVersionId: c.productVersionId, variantId: c.variantId, approvedText: c.text, locale: c.locale, status: 'PENDING',
      evidenceAssetId: c.evidenceAssetId, evidenceSource: c.evidenceSource, expiresAt: c.expiresAt, createdAt: at,
    } }));
  }
  async reviewClaim(ws: string, id: string, status: 'APPROVED' | 'REJECTED', text: string | null, reviewerId: string, at: Date) {
    if (!(await this.getClaim(ws, id))) throw notFound('Claim not found');
    return this.claimFromRow(await this.db.productClaim.update({ where: { id }, data: { status, reviewedAt: at, reviewerId: ok(reviewerId) ? reviewerId : null, ...(text ? { approvedText: text } : {}) } }));
  }

  async listCampaigns(ws: string) {
    return (await this.db.campaign.findMany({ where: { workspaceId: ws }, orderBy: { createdAt: 'desc' } })).map((c) => ({
      id: c.id, name: c.name, purpose: c.purpose, productVersionId: c.productVersionId, brandVersionId: c.brandVersionId, budgetKrw: c.budgetKrw, status: c.status, createdAt: iso(c.createdAt),
    }));
  }
  async createCampaign(ws: string, c: { name: string; purpose: 'OWN_PRODUCT' | 'AFFILIATE'; productVersionId: string; brandVersionId: string; budgetKrw: number }, at: Date) {
    const r = await this.db.campaign.create({ data: { workspaceId: ws, name: c.name, purpose: c.purpose, budgetKrw: c.budgetKrw, goal: 'CONVERSIONS', status: 'ACTIVE', productVersionId: c.productVersionId, brandVersionId: c.brandVersionId, createdAt: at } });
    return { id: r.id, name: r.name, purpose: r.purpose, productVersionId: r.productVersionId, brandVersionId: r.brandVersionId, budgetKrw: r.budgetKrw, status: r.status, createdAt: iso(r.createdAt) };
  }

  async listCommerceAccounts(ws: string) {
    return (await this.db.commerceAccount.findMany({ where: { workspaceId: ws }, orderBy: { createdAt: 'asc' } }))
      .map((a) => ({ id: a.id, provider: a.provider, accountRef: a.accountRef, status: a.status, permissions: a.permissions, createdAt: iso(a.createdAt) }));
  }
  async createCommerceAccount(ws: string, a: { provider: string; accountRef: string }, at: Date) {
    if (await this.db.commerceAccount.findFirst({ where: { workspaceId: ws, provider: a.provider, accountRef: a.accountRef } })) throw new DomainError('CONFLICT', '이미 등록된 계정입니다', [], 'DUPLICATE');
    const r = await this.db.commerceAccount.create({ data: { workspaceId: ws, provider: a.provider, accountRef: a.accountRef, permissions: [], status: 'UNVERIFIED', createdAt: at } });
    return { id: r.id, provider: r.provider, accountRef: r.accountRef, status: r.status, permissions: r.permissions, createdAt: iso(r.createdAt) };
  }
}
