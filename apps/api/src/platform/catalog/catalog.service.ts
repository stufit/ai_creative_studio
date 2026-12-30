import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { Prisma } from '@acs/db';
import { sha256Hex, DomainError, PLATFORMS, PRODUCT_CATEGORIES, type ProductCategory } from '@acs/contracts';
import { FLOW_IMAGE_MODEL, InMemoryQueue, type Actor } from '@acs/orchestrator';
import { isUuid } from '@acs/persistence';
import { OPERATORS, type PlatformContext, READERS, fail, oneOf, optDate, str } from '../context';
import { notify } from '../notifications/notify';
import type { ClaimCandidate } from '../store/platform-store';
import {
  type AssetOrigin, type AssetView, type CatalogRepo, type ClaimView, type NewProductVersion, type ProductVersionView, type RightsView, catalogRepo,
} from './catalog.repo';
import { BLOCKED_TAGS, PARTNERS_LINK_HOSTS, isPartnersLink, parseCoupangUrl, riskTags, splitSentences } from './coupang';
import { IMAGE_MIMES, pngHasAlpha, safeFilename, sniff } from './upload';

/**
 * Catalog feature (docs/PLATFORM_WEB_DESIGN.md §2.2, §5.6 W06, §5.7 W07, §6.2, §8.4; P1-WEB-09/10/11).
 * Rules enforced here, not only in the UI:
 *  - a Coupang URL is parsed locally; no request leaves the server (A17). The Partners API path stays off (D1).
 *  - provider reference images are display-only: never a composite input, never masked, never evidence.
 *  - an own photo becomes a composite input only as a derived cutout a person approved (approvedAt).
 *  - claim candidates are untrusted text: they are stored apart from claims and never reach a prompt; a claim needs
 *    evidence, and only a human review makes it APPROVED.
 * Reads: OWNER/OPERATOR/VIEWER. Writes: OWNER/OPERATOR. Rights review and commerce accounts: OWNER.
 */
export const ANGLES = ['FRONT', 'LEFT', 'RIGHT', 'BACK', 'THREE_QUARTER', 'DETAIL', 'PACKAGE', 'IN_USE'] as const;
export const RIGHTS_SUBJECTS = ['OWN_PHOTO', 'LICENSED_IMAGE', 'PRODUCT', 'CHARACTER', 'AUDIO', 'OTHER'] as const;
const UPLOAD_KINDS = ['PRODUCT_IMAGE', 'EVIDENCE'] as const;
const DAY = 86_400_000;

export type Expiry = 'EXPIRED' | 'D3' | 'D14' | null;
export const expiryOf = (expiresAt: string | null, now: Date): Expiry => {
  if (!expiresAt) return null;
  const left = new Date(expiresAt).getTime() - now.getTime();
  return left <= 0 ? 'EXPIRED' : left <= 3 * DAY ? 'D3' : left <= 14 * DAY ? 'D14' : null;
};
const strList = (v: unknown, path: string, maxItems = 30, maxLen = 100): string[] => {
  if (v === undefined || v === null || v === '') return [];
  const arr = Array.isArray(v) ? v : typeof v === 'string' ? v.split('\n') : fail(path, 'list of strings');
  return arr.map((x) => (typeof x === 'string' ? x.trim().slice(0, maxLen) : '')).filter(Boolean).slice(0, maxItems);
};
const bool = (v: unknown) => v === true || v === 'true';

export class CatalogService {
  constructor(private readonly ctx: PlatformContext) {}
  private get repo(): CatalogRepo { return catalogRepo(this.ctx); }
  private now() { return this.ctx.now(); }

  // ================================================================ rights (settings > 캐릭터·음성·권리)
  async listRights(a: Actor) {
    await this.ctx.requireRole(a, READERS);
    const rights = await this.repo.listRights(a.workspaceId);
    await this.notifyRightsExpiry(a.workspaceId, rights);
    const now = this.now();
    return { rights: rights.map((r) => ({ ...r, expiry: expiryOf(r.expiresAt, now) })) };
  }
  async createRights(a: Actor, b: Record<string, unknown>) {
    await this.ctx.requireRole(a, OPERATORS);
    const platforms = Array.isArray(b.allowedPlatforms) ? b.allowedPlatforms.map((p, i) => oneOf(p, PLATFORMS, `allowedPlatforms.${i}`)) : [];
    const r = await this.repo.createRights(a.workspaceId, {
      label: str(b.label, 'label', 120), subjectType: oneOf(b.subjectType ?? 'OTHER', RIGHTS_SUBJECTS, 'subjectType'),
      commercialAllowed: bool(b.commercialAllowed), generativeProcessingAllowed: bool(b.generativeProcessingAllowed),
      // Default off (W06-B4): sending a subject to an external API needs an explicit tick.
      externalTransferAllowed: bool(b.externalTransferAllowed), allowedPlatforms: [...new Set(platforms)], expiresAt: optDate(b.expiresAt, 'expiresAt'),
    });
    return { ...r, expiry: expiryOf(r.expiresAt, this.now()) };
  }
  /** A person (OWNER) confirms the rights holder's permission. A new record always starts PENDING. */
  async reviewRights(a: Actor, id: string, b: Record<string, unknown>) {
    await this.ctx.requireRole(a, ['OWNER']);
    const decision = oneOf(b.decision, ['APPROVED', 'REJECTED'] as const, 'decision');
    const r = await this.repo.reviewRights(a.workspaceId, id, decision, a.userId, this.now());
    return { ...r, expiry: expiryOf(r.expiresAt, this.now()) };
  }
  /** RIGHTS_EXPIRING (mandatory kind) 14 and 3 days before, and on expiry; one notification per record × step. */
  async notifyRightsExpiry(ws: string, rights?: RightsView[]): Promise<number> {
    const now = this.now();
    let n = 0;
    for (const r of rights ?? await this.repo.listRights(ws)) {
      const e = expiryOf(r.expiresAt, now);
      if (!e || r.status === 'REJECTED') continue;
      const title = e === 'EXPIRED' ? `권리 만료: ${r.label}` : `권리 만료 ${e === 'D3' ? '3일' : '14일'} 이내: ${r.label}`;
      const made = await notify(this.ctx, ws, {
        kind: 'RIGHTS_EXPIRING', severity: e === 'D14' ? 'warning' : 'danger', entityType: 'rights_record', entityId: r.id, title,
        body: '이 권리를 쓰는 에셋·상품은 만료 후 생성·게시가 차단됩니다. 갱신하거나 새 권리 기록을 등록하세요.', href: '/settings/rights',
        dedupeKey: `rights-expiring:${r.id}:${r.expiresAt}:${e}`,
      });
      if (made) n++;
    }
    return n;
  }

  // ================================================================ assets
  /** Raw upload. kind/origin/rightsId come from the query; bytes are sniffed (PNG/JPEG/WebP; PDF for evidence), ≤ 8 MB. */
  async uploadAsset(a: Actor, q: Record<string, unknown>, bytes: Buffer): Promise<AssetView> {
    await this.ctx.requireRole(a, OPERATORS);
    const kind = oneOf(q.kind ?? 'PRODUCT_IMAGE', UPLOAD_KINDS, 'kind');
    const mime = sniff(bytes) ?? fail('file', 'unsupported file type (PNG, JPEG, WebP, PDF)');
    let origin: AssetOrigin | null = null, rightsId: string | null = null;
    if (kind === 'PRODUCT_IMAGE') {
      if (!IMAGE_MIMES.includes(mime)) fail('file', 'product images must be PNG, JPEG or WebP');
      origin = oneOf(q.origin, ['OWN_PHOTO', 'LICENSED', 'PROVIDER_REFERENCE'] as const, 'origin');
      // A provider image carries no processing rights (COMM §2-4): it is stored without a rights record, for display only.
      if (origin !== 'PROVIDER_REFERENCE') rightsId = await this.needRights(a, q.rightsId, 'rightsId');
    } else if (q.rightsId) {
      rightsId = await this.needRights(a, q.rightsId, 'rightsId');
    }
    return this.repo.createAsset(a.workspaceId, {
      kind, origin, mime, bytes, rightsId, filename: safeFilename(q.filename),
      provenance: { source: 'UPLOAD', uploadedBy: a.userId, ...(q.angle ? { angle: oneOf(q.angle, ANGLES, 'angle') } : {}) },
    }, this.now());
  }
  async uploadFlowKeyframe(a: Actor, projectId: string, sceneId: string, q: Record<string, unknown>, bytes: Buffer, acquisition?: 'ORCA_WEB') {
    await this.ctx.requireRole(a, OPERATORS);
    const mime = sniff(bytes) ?? fail('file', 'PNG, JPEG, WebP 이미지가 필요합니다.');
    if (!IMAGE_MIMES.includes(mime)) fail('file', 'PNG, JPEG, WebP 이미지가 필요합니다.');
    const sourceRef = str(q.sourceRef, 'sourceRef', 500);
    if (!/^[A-Za-z0-9_-]{6,128}$/.test(sourceRef)) {
      const url = URL.parse(sourceRef);
      if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
        !(url.hostname === 'flow.google.com' || (url.hostname === 'labs.google' && url.pathname.startsWith('/fx/')))) {
        fail('sourceRef', 'Google Flow의 생성 URL 또는 원본 이미지 ID가 필요합니다.');
      }
    }
    try {
      const image = sharp(bytes, { limitInputPixels: 24_000_000, failOn: 'warning' });
      const info = await image.metadata();
      const { width, height } = info.autoOrient;
      if ((info.pages ?? 1) !== 1 || Math.abs(width / height / (9 / 16) - 1) > 0.03) throw new Error('Aspect ratio');
      await image.raw().toBuffer();
    } catch {
      fail('file', '읽을 수 있는 9:16 세로 이미지 한 장이 필요합니다.');
    }
    const rightsId = str(q.rightsId, 'rightsId', 128);
    const previousAssetId = q.previousAssetId ? str(q.previousAssetId, 'previousAssetId', 128) : null;
    const filename = safeFilename(q.filename);
    const keyframe = { assetId: randomUUID(), sha256: sha256Hex(bytes), mime, rightsId, sourceRef, filename };
    const registered = await this.ctx.studio.registerFlowKeyframe(a, projectId, sceneId, keyframe, previousAssetId, async (tx) => {
      await this.repo.createAsset(a.workspaceId, {
        kind: 'FLOW_KEYFRAME', origin: null, mime, bytes, rightsId, filename,
        provenance: { source: 'GOOGLE_FLOW', model: FLOW_IMAGE_MODEL, sourceRef, uploadedBy: a.userId, projectId, sceneId, ...(acquisition && { acquisition }) },
      }, this.now(), { id: keyframe.assetId, tx: tx as Prisma.TransactionClient | undefined });
    });
    if (this.ctx.studio.queue instanceof InMemoryQueue) await this.ctx.studio.drain();
    return registered;
  }
  async assetContent(a: Actor, id: string) {
    await this.ctx.requireRole(a, READERS);
    const out = await this.repo.assetBytes(a.workspaceId, id);
    if (!out) throw new DomainError('NOT_FOUND', 'Not found');
    return out;
  }
  async getAsset(a: Actor, id: string) {
    await this.ctx.requireRole(a, READERS);
    return (await this.repo.getAsset(a.workspaceId, id)) ?? this.notFound();
  }
  private notFound(path?: string): never {
    throw new DomainError('NOT_FOUND', 'Referenced resource not found', path ? [{ path, message: 'not found' }] : []);
  }
  private async needRights(a: Actor, id: unknown, path: string): Promise<string> {
    const r = typeof id === 'string' && id ? await this.repo.getRights(a.workspaceId, id) : undefined;
    return r ? r.id : this.notFound(path);
  }

  // ================================================================ brands
  async listBrands(a: Actor) {
    await this.ctx.requireRole(a, READERS);
    return { brands: await this.repo.listBrands(a.workspaceId) };
  }
  async createBrand(a: Actor, b: Record<string, unknown>) {
    await this.ctx.requireRole(a, OPERATORS);
    return this.repo.createBrand(a.workspaceId, str(b.name, 'name', 120), str(b.tone, 'tone', 300, false) || null, strList(b.restrictions, 'restrictions'), this.now());
  }
  async createBrandVersion(a: Actor, brandId: string, b: Record<string, unknown>) {
    await this.ctx.requireRole(a, OPERATORS);
    return this.repo.createBrandVersion(a.workspaceId, brandId, str(b.tone, 'tone', 300, false) || null, strList(b.restrictions, 'restrictions'), this.now());
  }

  // ================================================================ commerce (W06-A, settings > 커머스 계정)
  /** Local parse only. Returns the IDs, whether the product already exists, and why the Partners API path is off. */
  async parseUrl(a: Actor, b: Record<string, unknown>) {
    await this.ctx.requireRole(a, OPERATORS);
    const parsed = parseCoupangUrl(str(b.url, 'url', 2000));
    if (!parsed.ok) throw new DomainError('VALIDATION', parsed.message, [{ path: 'url', message: parsed.message }], parsed.reason);
    const existing = await this.repo.findProductByExternalId(a.workspaceId, 'AFFILIATE', parsed.ids.productId);
    return { ...parsed.ids, existingProductId: existing?.id ?? null, existingProductName: existing?.name ?? null, partnersApi: await this.partnersApi(a.workspaceId), infoSource: 'MANUAL' as const, requested: false };
  }
  private async partnersApi(ws: string) {
    const f = await this.ctx.flags(ws);
    // D1: real Partners API calls stay off until the account and the official guide are verified. Even when the flag is
    // on, no adapter is wired in this build, so lookups are never performed: product data is entered by a person.
    const reason = !f.partners.verifiedAt ? 'ACCOUNT_NOT_VERIFIED' : !f.partners.apiEnabled ? 'API_DISABLED' : 'ADAPTER_NOT_AVAILABLE';
    return { enabled: false, flagEnabled: f.partners.apiEnabled, reason, verifiedAt: f.partners.verifiedAt, subIdAttribution: f.partners.subIdAttribution };
  }
  async commerceStatus(a: Actor) {
    await this.ctx.requireRole(a, READERS);
    const f = await this.ctx.flags(a.workspaceId);
    return {
      partners: { ...f.partners }, partnersApi: await this.partnersApi(a.workspaceId),
      accounts: await this.repo.listCommerceAccounts(a.workspaceId), officialLinkHosts: PARTNERS_LINK_HOSTS,
    };
  }
  async createCommerceAccount(a: Actor, b: Record<string, unknown>) {
    await this.ctx.requireRole(a, ['OWNER']);
    return this.repo.createCommerceAccount(a.workspaceId, { provider: 'COUPANG_PARTNERS', accountRef: str(b.accountRef, 'accountRef', 120) }, this.now());
  }

  // ================================================================ products
  async listProducts(a: Actor) {
    await this.ctx.requireRole(a, READERS);
    const products = await this.repo.listProducts(a.workspaceId);
    return {
      products: products.map((p) => {
        const v = p.versions[0];
        const assets = v?.variants.flatMap((x) => x.assets) ?? [];
        return {
          id: p.id, source: p.source, externalId: p.externalId, name: p.name, createdAt: p.createdAt, versionCount: p.versions.length,
          latest: v ? { id: v.id, versionNo: v.versionNo, category: v.category, infoSource: v.infoSource, createdAt: v.createdAt, priceKrw: v.attributes.priceKrw ?? null, entry: v.attributes.entry ?? null } : null,
          imageCount: assets.filter((x) => !x.parentAssetId).length,
          compositeInputCount: assets.filter((x) => x.compositeInput).length,
          pendingDerivativeCount: assets.filter((x) => x.parentAssetId && !x.approvedAt).length,
          autoProductionEligible: v?.category === 'GENERAL',
        };
      }).sort((x, y) => (y.createdAt ?? '').localeCompare(x.createdAt ?? '') || x.name.localeCompare(y.name)),
    };
  }
  async getProduct(a: Actor, id: string) {
    await this.ctx.requireRole(a, READERS);
    const p = await this.repo.getProduct(a.workspaceId, id);
    if (!p) throw new DomainError('NOT_FOUND', 'Product not found');
    const pvIds = new Set(p.versions.map((v) => v.id));
    const claims = (await this.repo.listClaims(a.workspaceId)).filter((c) => pvIds.has(c.productVersionId));
    const candidates = await this.ctx.store.claimCandidates.find(a.workspaceId, { productVersionId: [...pvIds] }, { orderBy: 'createdAt' });
    return { ...p, claims, candidates: candidates.map(candidateView), autoProductionEligible: p.versions[0]?.category === 'GENERAL', partnersApi: await this.partnersApi(a.workspaceId) };
  }
  async getVersion(a: Actor, id: string) {
    await this.ctx.requireRole(a, READERS);
    return (await this.repo.getVersion(a.workspaceId, id)) ?? this.notFound();
  }
  async createProduct(a: Actor, b: Record<string, unknown>) {
    await this.ctx.requireRole(a, OPERATORS);
    return this.saveVersion(a, b, undefined);
  }
  async createProductVersion(a: Actor, productId: string, b: Record<string, unknown>) {
    await this.ctx.requireRole(a, OPERATORS);
    if (!(await this.repo.getProduct(a.workspaceId, productId))) throw new DomainError('NOT_FOUND', 'Product not found');
    return this.saveVersion(a, b, productId);
  }
  /** Versions are immutable: every save is a new product_version (W06-B5). */
  private async saveVersion(a: Actor, b: Record<string, unknown>, productId: string | undefined) {
    const ws = a.workspaceId, now = this.now();
    const entry = oneOf(b.entry ?? 'OWN_PHOTO', ['COUPANG_URL', 'OWN_PHOTO'] as const, 'entry');
    const infoSource = oneOf(b.infoSource ?? 'MANUAL', ['MANUAL', 'PARTNERS_API'] as const, 'infoSource');
    if (infoSource === 'PARTNERS_API') {
      // Only data actually returned by the official API may be labelled PARTNERS_API; that path is off (D1).
      throw new DomainError('CONFLICT', '파트너스 공식 API가 연결되지 않았습니다. 수동 입력으로 저장하세요', [{ path: 'infoSource', message: 'Partners API disabled' }], 'PARTNERS_API_DISABLED');
    }
    const attributes: Record<string, string> = {};
    if (b.attributes && typeof b.attributes === 'object' && !Array.isArray(b.attributes)) {
      for (const [k, v] of Object.entries(b.attributes as Record<string, unknown>).slice(0, 30)) {
        if ((typeof v === 'string' || typeof v === 'number') && k.trim()) attributes[k.trim().slice(0, 60)] = String(v).slice(0, 300);
      }
    }
    attributes.entry = entry;
    let source: 'OWN' | 'AFFILIATE';
    let externalId: string | null = null;
    if (entry === 'COUPANG_URL') {
      source = 'AFFILIATE';
      const parsed = parseCoupangUrl(str(b.url, 'url', 2000));
      if (!parsed.ok) throw new DomainError('VALIDATION', parsed.message, [{ path: 'url', message: parsed.message }], parsed.reason);
      externalId = parsed.ids.productId;
      Object.assign(attributes, { coupangProductId: parsed.ids.productId, coupangUrl: parsed.ids.canonicalUrl },
        parsed.ids.itemId ? { coupangItemId: parsed.ids.itemId } : {}, parsed.ids.vendorItemId ? { coupangVendorItemId: parsed.ids.vendorItemId } : {});
    } else {
      // Own photo of our product, or of an affiliate product we bought (source AFFILIATE, image OWN_PHOTO: §2.2 example).
      source = oneOf(b.source ?? 'OWN', ['OWN', 'AFFILIATE'] as const, 'source');
    }
    if (b.priceKrw !== undefined && b.priceKrw !== null && b.priceKrw !== '') {
      const price = Number(b.priceKrw);
      if (!Number.isInteger(price) || price < 0 || price > 1e10) fail('priceKrw', 'non-negative integer KRW');
      attributes.priceKrw = String(price);
      attributes.priceCheckedAt = now.toISOString(); // manual price: the time a person entered it
    }
    const link = str(b.officialLink, 'officialLink', 500, false);
    if (link) {
      if (!isPartnersLink(link)) fail('officialLink', `파트너스에서 만든 공식 링크(${PARTNERS_LINK_HOSTS.join(', ')})만 입력할 수 있습니다`);
      attributes.officialLink = link;
    }
    if (source === 'AFFILIATE') attributes.affiliateDisclosureRequired = 'true';
    const forbidden = strList(b.forbiddenPhrases, 'forbiddenPhrases');
    if (forbidden.length) attributes.forbiddenPhrases = forbidden.join('\n');

    if (productId) {
      const p = (await this.repo.getProduct(ws, productId))!;
      if (p.source !== source) fail('source', `this product is ${p.source}`);
      if (entry === 'COUPANG_URL' && p.externalId && p.externalId !== externalId) fail('url', '다른 쿠팡 상품의 URL입니다');
    } else if (externalId) {
      const dup = await this.repo.findProductByExternalId(ws, 'AFFILIATE', externalId);
      if (dup) throw new DomainError('CONFLICT', `같은 쿠팡 상품이 이미 있습니다: ${dup.name}. 새 버전으로 저장하세요`, [{ path: 'url', message: dup.id }], 'PRODUCT_EXISTS');
    }

    const brand = typeof b.brandVersionId === 'string' ? await this.repo.getBrandVersion(ws, b.brandVersionId) : undefined;
    if (!brand) this.notFound('brandVersionId');
    const rightsId = await this.needRights(a, b.rightsId, 'rightsId');
    const category = oneOf(b.category ?? 'GENERAL', PRODUCT_CATEGORIES, 'category') as ProductCategory;

    const rawVariants = Array.isArray(b.variants) && b.variants.length ? b.variants as Record<string, unknown>[]
      : entry === 'COUPANG_URL' ? [{ sku: attributes.coupangVendorItemId ?? attributes.coupangItemId ?? `CP-${externalId}` }] : fail('variants', 'at least one SKU');
    if (rawVariants.length > 20) fail('variants', 'at most 20');
    const skus = new Set<string>();
    const variants: NewProductVersion['variants'] = [];
    for (const [i, v] of rawVariants.entries()) {
      const sku = str(v?.sku, `variants.${i}.sku`, 64);
      if (skus.has(sku)) fail(`variants.${i}.sku`, 'duplicate SKU');
      skus.add(sku);
      const assets: NewProductVersion['variants'][number]['assets'] = [];
      const seen = new Set<string>();
      for (const [j, x] of (Array.isArray(v.assets) ? v.assets as Record<string, unknown>[] : []).entries()) {
        const path = `variants.${i}.assets.${j}`;
        const asset = typeof x?.assetId === 'string' ? await this.repo.getAsset(ws, x.assetId) : undefined;
        if (!asset) this.notFound(`${path}.assetId`);
        if (asset!.kind !== 'PRODUCT_IMAGE' || !asset!.origin) fail(`${path}.assetId`, 'must be a product image');
        if (seen.has(asset!.id)) fail(`${path}.assetId`, 'duplicate');
        seen.add(asset!.id);
        assets.push({ assetId: asset!.id, angle: oneOf(x.angle ?? 'FRONT', ANGLES, `${path}.angle`), type: asset!.origin === 'PROVIDER_REFERENCE' ? 'REFERENCE' : 'PHOTO', origin: asset!.origin!, rightsId: asset!.rightsId });
      }
      variants.push({ sku, color: str(v.color, `variants.${i}.color`, 40, false) || null, assets });
    }

    const version = await this.repo.createProductVersion(ws, {
      productId, product: productId ? undefined : { source, externalId }, name: str(b.name, 'name', 120), category, infoSource, attributes,
      brandVersionId: brand!.id, rightsId, variants,
    }, now);
    const candidates = typeof b.claimText === 'string' && b.claimText.trim()
      ? await this.addCandidates(a, version, b.claimText, entry === 'COUPANG_URL' ? 'PROVIDER_PAGE_COPY' : 'USER', null) : [];
    return { productId: version.productId, version, candidates: candidates.map(candidateView), autoProductionEligible: category === 'GENERAL' };
  }

  // ---------------------------------------------------------------- mask → derived cutout → approval (W06-B3)
  /** The uploaded file is the cutout (transparent PNG). It becomes a new asset + product_asset, pending approval. */
  async uploadMask(a: Actor, productAssetId: string, bytes: Buffer) {
    await this.ctx.requireRole(a, OPERATORS);
    const ws = a.workspaceId;
    const pa = await this.repo.getProductAsset(ws, productAssetId);
    if (!pa) throw new DomainError('NOT_FOUND', 'Not found');
    if (pa.origin === 'PROVIDER_REFERENCE') {
      throw new DomainError('VALIDATION', '공급자 이미지는 생성·합성 입력으로 쓸 수 없습니다 (가공권 미확인)', [{ path: 'productAssetId', message: 'PROVIDER_REFERENCE is display-only' }], 'PROVIDER_REFERENCE_NOT_INPUT');
    }
    if (pa.parentAssetId) fail('productAssetId', 'already a derived asset; upload the mask on the original photo');
    if (!pngHasAlpha(bytes)) fail('file', '투명 배경 PNG(알파 채널)만 올릴 수 있습니다');
    const parent = await this.repo.getAsset(ws, pa.assetId);
    const asset = await this.repo.createAsset(ws, {
      kind: 'PRODUCT_IMAGE', origin: pa.origin, mime: 'image/png', bytes, rightsId: pa.rightsId ?? parent?.rightsId ?? null, filename: `cutout-${pa.angle.toLowerCase()}.png`,
      provenance: { source: 'UPLOAD', uploadedBy: a.userId, derivation: 'MASK_CUTOUT', parentAssetId: pa.assetId, parentSha256: parent?.sha256 ?? null },
    }, this.now());
    return this.repo.addProductAsset(ws, {
      variantId: pa.variantId, assetId: asset.id, angle: pa.angle, type: 'CUTOUT', origin: pa.origin, parentAssetId: pa.assetId, derivation: 'MASK_CUTOUT', rightsId: asset.rightsId,
    }, this.now());
  }
  /** A person approves the derived cutout; from then on it is a LOCKED_COMPOSITE input (compositeInput rule). */
  async approveDerivative(a: Actor, productAssetId: string) {
    await this.ctx.requireRole(a, OPERATORS);
    const pa = await this.repo.getProductAsset(a.workspaceId, productAssetId);
    if (!pa) throw new DomainError('NOT_FOUND', 'Not found');
    if (!pa.parentAssetId || !pa.derivation) fail('productAssetId', '원본 사진은 승인 대상이 아닙니다. 마스크로 만든 파생 에셋을 승인하세요');
    if (pa.origin === 'PROVIDER_REFERENCE') fail('productAssetId', 'PROVIDER_REFERENCE is display-only');
    if (pa.approvedAt) throw new DomainError('CONFLICT', 'Already approved', [], 'ALREADY_APPROVED');
    return this.repo.approveProductAsset(a.workspaceId, productAssetId, this.now());
  }

  // ================================================================ claims (W07)
  async listClaims(a: Actor, q: { status?: string; productVersionId?: string }) {
    await this.ctx.requireRole(a, READERS);
    const ws = a.workspaceId;
    let claims = await this.repo.listClaims(ws);
    await this.notifyClaimExpiry(ws, claims);
    if (q.status) claims = claims.filter((c) => c.status === q.status);
    if (q.productVersionId) claims = claims.filter((c) => c.productVersionId === q.productVersionId);
    const names = await this.versionNames(ws);
    const now = this.now();
    return { claims: claims.map((c) => ({ ...c, product: names.get(c.productVersionId) ?? null, expiry: expiryOf(c.expiresAt, now) })) };
  }
  private async versionNames(ws: string) {
    const m = new Map<string, { productId: string; name: string; versionNo: number; variants: { id: string; sku: string }[] }>();
    for (const p of await this.repo.listProducts(ws)) for (const v of p.versions) m.set(v.id, { productId: p.id, name: v.name, versionNo: v.versionNo, variants: v.variants.map((x) => ({ id: x.id, sku: x.sku })) });
    return m;
  }
  async createClaim(a: Actor, b: Record<string, unknown>) {
    await this.ctx.requireRole(a, OPERATORS);
    return this.newClaim(a, b, null);
  }
  private async newClaim(a: Actor, b: Record<string, unknown>, fromCandidate: ClaimCandidate | null): Promise<ClaimView> {
    const ws = a.workspaceId;
    const pv = await this.repo.getVersion(ws, fromCandidate?.productVersionId ?? String(b.productVersionId ?? ''));
    if (!pv) this.notFound('productVersionId');
    const variantId = (b.variantId ?? fromCandidate?.variantId ?? null) as string | null;
    if (variantId && !pv!.variants.some((v) => v.id === variantId)) fail('variantId', 'not a variant of this product version');
    const evidence = await this.evidence(a, b.evidenceAssetId);
    return this.repo.createClaim(ws, {
      productVersionId: pv!.id, variantId, text: str(b.approvedText ?? b.text, 'approvedText', 300), locale: str(b.locale ?? 'ko-KR', 'locale', 10),
      evidenceAssetId: evidence.id, evidenceSource: fromCandidate ? `CANDIDATE:${fromCandidate.id}` : (str(b.evidenceSource, 'evidenceSource', 200, false) || 'UPLOAD'),
      expiresAt: optDate(b.expiresAt, 'expiresAt'),
    }, this.now());
  }
  /** Evidence is a file a person uploaded (document, photo, measurement). A generated asset or a provider image is refused. */
  private async evidence(a: Actor, id: unknown): Promise<AssetView> {
    if (typeof id !== 'string' || !id) fail('evidenceAssetId', '증빙 파일이 필요합니다');
    const ev = await this.repo.getAsset(a.workspaceId, id as string);
    if (!ev) this.notFound('evidenceAssetId');
    // Only files a person uploaded (or the demo fixtures) — never a generated output, whatever its kind says.
    const uploaded = ev!.provenance.source === 'UPLOAD' || (ev!.kind === 'EVIDENCE' && ['fixture', 'demo-fixture'].includes(String(ev!.provenance.source)));
    if (!uploaded || !['EVIDENCE', 'PRODUCT_IMAGE'].includes(ev!.kind) || ev!.origin === 'PROVIDER_REFERENCE') {
      fail('evidenceAssetId', 'AI 생성물이나 공급자 이미지는 증빙이 될 수 없습니다');
    }
    return ev!;
  }
  /** Only a person approves. A claim without (still existing) evidence cannot be approved. */
  async reviewClaim(a: Actor, id: string, b: Record<string, unknown>) {
    await this.ctx.requireRole(a, OPERATORS);
    const c = await this.repo.getClaim(a.workspaceId, id);
    if (!c) throw new DomainError('NOT_FOUND', 'Claim not found');
    const decision = oneOf(b.decision, ['APPROVED', 'REJECTED'] as const, 'decision');
    if (decision === 'APPROVED') {
      if (!c.evidenceAssetId) fail('decision', '증빙이 없는 주장은 승인할 수 없습니다');
      await this.evidence(a, c.evidenceAssetId);
    }
    const text = str(b.approvedText, 'approvedText', 300, false) || null;
    return this.repo.reviewClaim(a.workspaceId, id, decision, text, a.userId, this.now());
  }
  private async notifyClaimExpiry(ws: string, claims: ClaimView[]) {
    const now = this.now();
    for (const c of claims) {
      const e = expiryOf(c.expiresAt, now);
      if (!e || c.status !== 'APPROVED') continue;
      await notify(this.ctx, ws, {
        kind: 'CLAIM_EXPIRING', severity: e === 'D14' ? 'info' : 'warning', entityType: 'product_claim', entityId: c.id,
        title: e === 'EXPIRED' ? `주장 만료: ${c.approvedText}` : `주장 만료 임박: ${c.approvedText}`, href: '/claims', dedupeKey: `claim-expiring:${c.id}:${c.expiresAt}:${e}`,
      });
    }
  }

  // ---------------------------------------------------------------- claim candidates (untrusted, §8.4)
  async createCandidates(a: Actor, productId: string, b: Record<string, unknown>) {
    await this.ctx.requireRole(a, OPERATORS);
    const p = await this.repo.getProduct(a.workspaceId, productId);
    if (!p) throw new DomainError('NOT_FOUND', 'Product not found');
    const pv = b.productVersionId ? p.versions.find((v) => v.id === b.productVersionId) : p.versions[0];
    if (!pv) this.notFound('productVersionId');
    const variantId = typeof b.variantId === 'string' && b.variantId ? b.variantId : null;
    if (variantId && !pv!.variants.some((v) => v.id === variantId)) fail('variantId', 'not a variant of this product version');
    const source = oneOf(b.source ?? 'USER', ['PROVIDER_PAGE_COPY', 'USER'] as const, 'source');
    return { candidates: (await this.addCandidates(a, pv!, str(b.text, 'text', 10_000), source, variantId)).map(candidateView) };
  }
  private async addCandidates(a: Actor, pv: ProductVersionView, text: string, source: 'PROVIDER_PAGE_COPY' | 'USER', variantId: string | null) {
    const existing = new Set((await this.ctx.store.claimCandidates.find(a.workspaceId, { productVersionId: pv.id })).map((c) => c.text));
    const out: ClaimCandidate[] = [];
    for (const s of splitSentences(text)) {
      if (existing.has(s)) continue;
      out.push(await this.ctx.store.claimCandidates.insert({
        workspaceId: a.workspaceId, productVersionId: pv.id, variantId, text: s, source, untrusted: true, riskTags: riskTags(s), state: 'CANDIDATE', promotedClaimId: null, createdBy: a.userId,
      }));
    }
    return out;
  }
  async listCandidates(a: Actor, q: { state?: string; productVersionId?: string }) {
    await this.ctx.requireRole(a, READERS);
    const where: Partial<Record<keyof ClaimCandidate, unknown>> = {};
    if (q.state) where.state = oneOf(q.state, ['CANDIDATE', 'PROMOTED', 'DISMISSED'] as const, 'state');
    if (q.productVersionId) {
      if (this.ctx.db && !isUuid(q.productVersionId)) return { candidates: [] };
      where.productVersionId = q.productVersionId;
    }
    const rows = await this.ctx.store.claimCandidates.find(a.workspaceId, where as never, { orderBy: 'createdAt', desc: true });
    const names = await this.versionNames(a.workspaceId);
    return { candidates: rows.map((c) => ({ ...candidateView(c), product: names.get(c.productVersionId) ?? null })) };
  }
  /**
   * Candidate → claim. Needs evidence and a human-written final text; the claim starts PENDING and is usable only after a
   * person approves it (POST /claims/:id/review). Blocked risk tags (lowest price) are never promoted.
   */
  async promoteCandidate(a: Actor, id: string, b: Record<string, unknown>) {
    await this.ctx.requireRole(a, OPERATORS);
    const c = await this.ctx.store.claimCandidates.get(a.workspaceId, id);
    if (!c) throw new DomainError('NOT_FOUND', 'Not found');
    if (c.state !== 'CANDIDATE') throw new DomainError('CONFLICT', 'Candidate already handled', [], 'CANDIDATE_CLOSED');
    const blocked = c.riskTags.filter((t) => (BLOCKED_TAGS as string[]).includes(t));
    if (blocked.length) fail('id', `기본 차단 분류(${blocked.join(', ')})는 주장으로 승인할 수 없습니다`);
    if (typeof b.approvedText !== 'string' || !b.approvedText.trim()) fail('approvedText', '사람이 확인한 최종 문구가 필요합니다');
    const claim = await this.newClaim(a, b, c);
    const updated = await this.ctx.store.claimCandidates.update(a.workspaceId, c.id, { state: 'PROMOTED', promotedClaimId: claim.id });
    return { claim, candidate: candidateView(updated) };
  }
  async dismissCandidate(a: Actor, id: string) {
    await this.ctx.requireRole(a, OPERATORS);
    const c = await this.ctx.store.claimCandidates.get(a.workspaceId, id);
    if (!c) throw new DomainError('NOT_FOUND', 'Not found');
    if (c.state !== 'CANDIDATE') throw new DomainError('CONFLICT', 'Candidate already handled', [], 'CANDIDATE_CLOSED');
    return candidateView(await this.ctx.store.claimCandidates.update(a.workspaceId, id, { state: 'DISMISSED' }));
  }

  // ================================================================ campaigns (so a new product can feed the wizard)
  async listCampaigns(a: Actor) {
    await this.ctx.requireRole(a, READERS);
    return { campaigns: await this.repo.listCampaigns(a.workspaceId) };
  }
  async createCampaign(a: Actor, b: Record<string, unknown>) {
    await this.ctx.requireRole(a, OPERATORS);
    const ws = a.workspaceId;
    const pv = typeof b.productVersionId === 'string' ? await this.repo.getVersion(ws, b.productVersionId) : undefined;
    if (!pv) this.notFound('productVersionId');
    const product = (await this.repo.getProduct(ws, pv!.productId))!;
    if (product.source === 'CLIENT') fail('productVersionId', 'client ads are follow-up scope');
    const budget = Number(b.budgetKrw ?? 0);
    if (!Number.isInteger(budget) || budget < 0) fail('budgetKrw', 'non-negative integer KRW');
    return this.repo.createCampaign(ws, {
      name: str(b.name, 'name', 120, false) || `${pv!.name} 캠페인`, purpose: product.source === 'AFFILIATE' ? 'AFFILIATE' : 'OWN_PRODUCT',
      productVersionId: pv!.id, brandVersionId: pv!.brandVersionId, budgetKrw: budget,
    }, this.now());
  }
}

export function candidateView(c: ClaimCandidate) {
  return {
    id: c.id, productVersionId: c.productVersionId, variantId: c.variantId, text: c.text, source: c.source, untrusted: c.untrusted, riskTags: c.riskTags,
    blocked: c.riskTags.some((t) => (BLOCKED_TAGS as string[]).includes(t)), state: c.state, promotedClaimId: c.promotedClaimId, createdAt: c.createdAt.toISOString(),
  };
}
