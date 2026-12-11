import { z } from 'zod';
import { PRODUCT_CATEGORIES, PRODUCT_SOURCES, REVIEW_STATUSES } from './enums';

const id = z.string().min(1).max(128);

export const productClaimSchema = z.object({
  claimId: id,
  approvedText: z.string().min(1),
  evidenceAssetId: id,
  status: z.enum(REVIEW_STATUSES),
  expiresAt: z.string().datetime({ offset: true }).nullable(),
  scope: z.string().min(1),
}).strict();

/** Immutable product version request (product.schema.json). */
export const productVersionSchema = z.object({
  productId: id,
  versionId: id,
  source: z.enum(PRODUCT_SOURCES),
  name: z.string().min(1),
  brandVersionId: id,
  category: z.enum(PRODUCT_CATEGORIES),
  rightsRecordId: id,
  variantId: id,
  attributes: z.record(z.string()),
  assetIds: z.array(id).min(1).refine((a) => new Set(a).size === a.length, 'items must be unique'),
  claims: z.array(productClaimSchema),
}).strict();

export type ProductVersionRequest = z.infer<typeof productVersionSchema>;
export type ProductClaim = z.infer<typeof productClaimSchema>;
