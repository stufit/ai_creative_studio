import type { Actor } from '@acs/orchestrator';
import type { PlatformContext } from '../context';

/**
 * What the wizard (W05) and automation rules (W13) need from the catalog: product versions with their variants,
 * approved claims and campaigns, verified destinations, and rights-cleared character/motion/audio assets for DANCE.
 *
 * Thin adapter on purpose: the catalog feature owns products (/v1/products). Until its service is wired here this
 * reads the Studio's in-memory store, or the PostgreSQL tables in durable mode. Swap `catalogFor` to delegate.
 * Read-only; never calls anything outside the process.
 */
export interface ProductOption {
  productVersionId: string; productId: string; name: string; source: string; brandVersionId: string; rightsRecordId: string;
  /** Rights record approved and commercial use allowed. Unusable products are listed with `blockedReason` (W05 ③ disables them). */
  usable: boolean; blockedReason: string | null;
  variants: { id: string; sku: string }[];
  claims: { id: string; text: string; variantIds: string[] | null }[];
  campaigns: { id: string; purpose: string; status: string }[];
}
export interface AssetOption { id: string; kind: string; rightsRecordId: string | null; usable: boolean }
export interface DestinationOption { id: string; kind: string; verified: boolean }
export interface CreateOptions { products: ProductOption[]; destinations: DestinationOption[]; characters: AssetOption[]; motions: AssetOption[]; audio: AssetOption[] }

export interface CreateCatalog { options(actor: Actor): Promise<CreateOptions> }

const notExpired = (at: string | Date | null | undefined, now: Date) => !at || new Date(at).getTime() > now.getTime();

function memoryCatalog(ctx: PlatformContext): CreateCatalog {
  return {
    async options(actor) {
      const s = ctx.studio.store, w = actor.workspaceId, now = ctx.now();
      const rightsOk = (id: string | null | undefined) => {
        const r = id ? s.rights.get(id) : undefined;
        return !!r && r.workspaceId === w && r.status === 'APPROVED' && notExpired(r.expiresAt, now);
      };
      const products = [...s.productVersions.values()].filter((p) => p.workspaceId === w).map((p): ProductOption => {
        const r = s.rights.get(p.rightsRecordId);
        const ok = rightsOk(p.rightsRecordId) && !!r?.commercialAllowed;
        return {
          productVersionId: p.id, productId: p.productId, name: p.name, source: p.source, brandVersionId: p.brandVersionId, rightsRecordId: p.rightsRecordId,
          usable: ok, blockedReason: ok ? null : 'RIGHTS_NOT_APPROVED',
          variants: p.variants.map((v) => ({ id: v.id, sku: v.sku })),
          claims: s.claims.filter((c) => c.workspaceId === w && c.productVersionId === p.id && c.status === 'APPROVED' && notExpired(c.expiresAt, now))
            .map((c) => ({ id: c.claimId, text: c.approvedText, variantIds: c.variantIds })),
          campaigns: [...s.campaigns.values()].filter((c) => c.workspaceId === w && c.productVersionId === p.id).map((c) => ({ id: c.id, purpose: c.purpose, status: c.status })),
        };
      });
      const assets = [...s.assets.values()].filter((a) => a.workspaceId === w);
      const asset = (kind: string) => assets.filter((a) => a.kind === kind).map((a) => ({ id: a.id, kind: a.kind, rightsRecordId: a.rightsId, usable: rightsOk(a.rightsId) }));
      return {
        products,
        destinations: [...s.destinations.values()].filter((d) => d.workspaceId === w).map((d) => ({ id: d.id, kind: d.kind, verified: !!d.verifiedAt })),
        characters: asset('CHARACTER'), motions: asset('MOTION_VIDEO'), audio: asset('AUDIO'),
      };
    },
  };
}

function prismaCatalog(ctx: PlatformContext): CreateCatalog {
  return {
    async options(actor) {
      const db = ctx.db!, w = actor.workspaceId, now = ctx.now();
      const [versions, destinations, assets] = await Promise.all([
        db.productVersion.findMany({
          where: { workspaceId: w }, orderBy: { createdAt: 'desc' },
          include: { product: true, rights: true, productVariants: true, productClaims: { where: { status: 'APPROVED' } }, campaigns: true },
        }),
        db.destination.findMany({ where: { workspaceId: w }, orderBy: { createdAt: 'asc' } }),
        db.asset.findMany({ where: { workspaceId: w, kind: { in: ['CHARACTER', 'MOTION_VIDEO', 'AUDIO'] } }, include: { rights: true }, orderBy: { createdAt: 'desc' } }),
      ]);
      const products = versions.map((v): ProductOption => {
        const ok = v.rights.permissionStatus === 'APPROVED' && v.rights.commercialAllowed && !v.rights.revokedAt && notExpired(v.rights.expiresAt, now);
        return {
          productVersionId: v.id, productId: v.productId, name: v.name, source: v.product.source, brandVersionId: v.brandVersionId, rightsRecordId: v.rightsId,
          usable: ok, blockedReason: ok ? null : 'RIGHTS_NOT_APPROVED',
          variants: v.productVariants.map((x) => ({ id: x.id, sku: x.sku })),
          claims: v.productClaims.filter((c) => notExpired(c.expiresAt, now)).map((c) => ({ id: c.id, text: c.approvedText, variantIds: c.variantId ? [c.variantId] : null })),
          campaigns: v.campaigns.map((c) => ({ id: c.id, purpose: c.purpose, status: c.status })),
        };
      });
      const asset = (kind: string) => assets.filter((a) => a.kind === kind).map((a) => ({
        id: a.id, kind, rightsRecordId: a.rightsId,
        usable: !!a.rights && a.rights.permissionStatus === 'APPROVED' && !a.rights.revokedAt && notExpired(a.rights.expiresAt, now),
      }));
      return {
        products,
        destinations: destinations.map((d) => ({ id: d.id, kind: d.kind, verified: !!d.verifiedAt })),
        characters: asset('CHARACTER'), motions: asset('MOTION_VIDEO'), audio: asset('AUDIO'),
      };
    },
  };
}

export const catalogFor = (ctx: PlatformContext): CreateCatalog => (ctx.durable && ctx.db ? prismaCatalog(ctx) : memoryCatalog(ctx));
