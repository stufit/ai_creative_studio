import { API_BASE, ApiError, apiFetch } from './api';
import type { ApiIssue, FlowKeyframeRegistration } from './types';

/** Catalog API client (products, assets, rights, brands, claims, candidates, commerce). Server: apps/api/src/platform/catalog. */
export type AssetOrigin = 'OWN_PHOTO' | 'LICENSED' | 'PROVIDER_REFERENCE';
export type ReviewStatus = 'APPROVED' | 'PENDING' | 'REJECTED' | 'EXPIRED';
export type Expiry = 'EXPIRED' | 'D3' | 'D14' | null;
export const ANGLES = ['FRONT', 'LEFT', 'RIGHT', 'BACK', 'THREE_QUARTER', 'DETAIL', 'PACKAGE', 'IN_USE'] as const;
export type Angle = (typeof ANGLES)[number];

export interface Rights {
  id: string; label: string; subjectType: string; status: ReviewStatus; commercialAllowed: boolean; generativeProcessingAllowed: boolean;
  externalTransferAllowed: boolean; allowedPlatforms: string[]; expiresAt: string | null; reviewedAt: string | null; createdAt: string | null; expiry: Expiry;
}
export interface Asset { id: string; kind: string; origin: AssetOrigin | null; mime: string; sha256: string; size: number; rightsId: string | null; filename: string | null; createdAt: string | null }
export interface BrandVersion { id: string; brandId: string; versionNo: number; name: string; tone: string | null; restrictions: string[]; createdAt: string | null }
export interface Brand { id: string; name: string; versions: BrandVersion[] }
export interface ProductAsset {
  id: string; variantId: string; assetId: string; angle: string; type: string; origin: AssetOrigin; parentAssetId: string | null; derivation: string | null;
  approvedAt: string | null; rightsId: string | null; compositeInput: boolean; mime: string | null; sha256: string | null; size: number | null; createdAt: string | null;
}
export interface Variant { id: string; sku: string; color: string | null; assets: ProductAsset[]; compositeInputAssetIds: string[] }
export interface ProductVersion {
  id: string; productId: string; versionNo: number; name: string; category: string; infoSource: 'MANUAL' | 'PARTNERS_API'; attributes: Record<string, string>;
  brandVersionId: string; rightsId: string; createdAt: string | null; variants: Variant[];
}
export interface ProductSummary {
  id: string; source: 'OWN' | 'AFFILIATE' | 'CLIENT'; externalId: string | null; name: string; createdAt: string | null; versionCount: number;
  latest: { id: string; versionNo: number; category: string; infoSource: string; createdAt: string | null; priceKrw: string | null; entry: string | null } | null;
  imageCount: number; compositeInputCount: number; pendingDerivativeCount: number; autoProductionEligible: boolean;
}
export interface PartnersApiState { enabled: false; flagEnabled: boolean; reason: 'ACCOUNT_NOT_VERIFIED' | 'API_DISABLED' | 'ADAPTER_NOT_AVAILABLE'; verifiedAt: string | null; subIdAttribution: boolean }
export interface Claim {
  id: string; productVersionId: string; variantId: string | null; approvedText: string; locale: string; status: ReviewStatus; expiresAt: string | null;
  evidenceAssetId: string | null; evidenceSource: string | null; reviewedAt: string | null; reviewerId: string | null; createdAt: string | null;
}
export interface ProductRef { productId: string; name: string; versionNo: number; variants: { id: string; sku: string }[] }
export interface Candidate {
  id: string; productVersionId: string; variantId: string | null; text: string; source: 'PROVIDER_PAGE_COPY' | 'USER' | 'PROVIDER_API'; untrusted: boolean;
  riskTags: string[]; blocked: boolean; state: 'CANDIDATE' | 'PROMOTED' | 'DISMISSED'; promotedClaimId: string | null; createdAt: string;
}
export interface ProductDetail {
  id: string; source: 'OWN' | 'AFFILIATE' | 'CLIENT'; externalId: string | null; name: string; createdAt: string | null; versions: ProductVersion[];
  claims: Claim[]; candidates: Candidate[]; autoProductionEligible: boolean; partnersApi: PartnersApiState;
}
export interface ParsedUrl {
  productId: string; itemId: string | null; vendorItemId: string | null; canonicalUrl: string; existingProductId: string | null; existingProductName: string | null;
  partnersApi: PartnersApiState; infoSource: 'MANUAL'; requested: false;
}
export interface CommerceStatus {
  partners: { apiEnabled: boolean; mockAdapter: boolean; subIdAttribution: boolean; verifiedAt: string | null };
  partnersApi: PartnersApiState; accounts: { id: string; provider: string; accountRef: string; status: string; permissions: string[]; createdAt: string | null }[];
  officialLinkHosts: string[];
}
export interface Campaign { id: string; name: string; purpose: string; productVersionId: string; brandVersionId: string; budgetKrw: number; status: string; createdAt: string | null }
export interface ProductInput {
  entry: 'COUPANG_URL' | 'OWN_PHOTO'; url?: string; source?: 'OWN' | 'AFFILIATE'; name: string; category: string; priceKrw?: number | null; officialLink?: string;
  brandVersionId: string; rightsId: string; forbiddenPhrases?: string[]; attributes?: Record<string, string>; claimText?: string;
  variants?: { sku: string; color?: string; assets: { assetId: string; angle: string }[] }[];
}

const enc = encodeURIComponent;
const PUT = 'PUT' as const;

/** Raw upload (application/octet-stream). The server sniffs the bytes; ≤ 8 MB. */
async function upload<T>(path: string, file: Blob): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { method: 'POST', body: file, credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/octet-stream', Accept: 'application/json' } });
  } catch { throw new ApiError(0, 'NETWORK', '서버에 연결하지 못했습니다.'); }
  const data = await res.json().catch(() => null) as Record<string, unknown> | null;
  if (!res.ok) throw new ApiError(res.status, String(data?.code ?? `HTTP_${res.status}`), String(data?.message ?? res.statusText), (data?.issues as ApiIssue[]) ?? [], (data?.reason as string) ?? null);
  return data as T;
}
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

export const catalogApi = {
  rights: (signal?: AbortSignal) => apiFetch<{ rights: Rights[] }>('/v1/rights', { signal }),
  createRights: (b: Partial<Omit<Rights, 'id' | 'status' | 'expiry'>>) => apiFetch<Rights>('/v1/rights', { method: 'POST', body: b }),
  reviewRights: (id: string, decision: 'APPROVED' | 'REJECTED') => apiFetch<Rights>(`/v1/rights/${enc(id)}/review`, { method: 'POST', body: { decision } }),

  uploadAsset: (file: Blob, q: { kind: 'PRODUCT_IMAGE' | 'EVIDENCE'; origin?: AssetOrigin; rightsId?: string; filename?: string; angle?: string }) => {
    const p = new URLSearchParams(Object.entries(q).filter(([, v]) => !!v) as [string, string][]);
    return upload<Asset>(`/v1/assets?${p}`, file);
  },
  uploadFlowKeyframe: (id: string, sceneId: string, file: File, sourceRef: string, rightsId: string, previousAssetId?: string) => {
    const q = new URLSearchParams({ sourceRef, rightsId, filename: file.name });
    if (previousAssetId) q.set('previousAssetId', previousAssetId);
    return upload<FlowKeyframeRegistration>(`/v1/projects/${enc(id)}/scenes/${enc(sceneId)}/flow-keyframe?${q}`, file);
  },
  flowBrowser: (id: string, signal?: AbortSignal) => apiFetch<{
    enabled: boolean;
    status: { state: 'RUNNING' | 'HELD' | 'COMPLETE'; sceneId?: string; reason?: string; lookupAfter?: number } | null;
  }>(`/v1/projects/${enc(id)}/flow-browser`, { signal }),
  startFlowBrowser: (id: string, rightsId: string) => apiFetch<{ accepted: boolean; duplicate: boolean }>(
    `/v1/projects/${enc(id)}/flow-browser`, { method: 'POST', body: { rightsId, confirm: true } }),
  assetUrl: (id: string) => `${API_BASE}/v1/assets/${enc(id)}/content`,

  brands: (signal?: AbortSignal) => apiFetch<{ brands: Brand[] }>('/v1/brands', { signal }),
  createBrand: (b: { name: string; tone?: string; restrictions?: string[] }) => apiFetch<Brand>('/v1/brands', { method: 'POST', body: b }),
  createBrandVersion: (id: string, b: { tone?: string; restrictions?: string[] }) => apiFetch<BrandVersion>(`/v1/brands/${enc(id)}/versions`, { method: 'POST', body: b }),

  parseUrl: (url: string) => apiFetch<ParsedUrl>('/v1/commerce/coupang/parse-url', { method: 'POST', body: { url } }),
  commerce: (signal?: AbortSignal) => apiFetch<CommerceStatus>('/v1/commerce/account', { signal }),
  createCommerceAccount: (accountRef: string) => apiFetch<CommerceStatus['accounts'][number]>('/v1/commerce/accounts', { method: 'POST', body: { accountRef } }),
  /** Partners flags live in platform settings (OWNER). */
  putPartners: (partners: Partial<CommerceStatus['partners']>) => apiFetch<unknown>('/v1/platform/settings', { method: PUT, body: { partners } }),

  products: (signal?: AbortSignal) => apiFetch<{ products: ProductSummary[] }>('/v1/products', { signal }),
  product: (id: string, signal?: AbortSignal) => apiFetch<ProductDetail>(`/v1/products/${enc(id)}`, { signal }),
  createProduct: (b: ProductInput) => apiFetch<{ productId: string; version: ProductVersion; candidates: Candidate[] }>('/v1/products', { method: 'POST', body: b }),
  createVersion: (id: string, b: ProductInput) => apiFetch<{ productId: string; version: ProductVersion; candidates: Candidate[] }>(`/v1/products/${enc(id)}/versions`, { method: 'POST', body: b }),
  addCandidates: (productId: string, b: { productVersionId?: string; text: string; source: 'PROVIDER_PAGE_COPY' | 'USER' }) =>
    apiFetch<{ candidates: Candidate[] }>(`/v1/products/${enc(productId)}/claim-candidates`, { method: 'POST', body: b }),
  uploadMask: (productAssetId: string, file: Blob) => upload<ProductAsset>(`/v1/product-assets/${enc(productAssetId)}/mask`, file),
  approveDerivative: (productAssetId: string) => apiFetch<ProductAsset>(`/v1/product-assets/${enc(productAssetId)}/approve`, { method: 'POST' }),

  claims: (q: { status?: string } = {}, signal?: AbortSignal) =>
    apiFetch<{ claims: (Claim & { product: ProductRef | null; expiry: Expiry })[] }>(`/v1/claims${q.status ? `?status=${enc(q.status)}` : ''}`, { signal }),
  createClaim: (b: { productVersionId: string; variantId?: string | null; text: string; evidenceAssetId: string; expiresAt?: string | null }) => apiFetch<Claim>('/v1/claims', { method: 'POST', body: b }),
  reviewClaim: (id: string, b: { decision: 'APPROVED' | 'REJECTED'; approvedText?: string }) => apiFetch<Claim>(`/v1/claims/${enc(id)}/review`, { method: 'POST', body: b }),
  candidates: (q: { state?: string } = {}, signal?: AbortSignal) =>
    apiFetch<{ candidates: (Candidate & { product: ProductRef | null })[] }>(`/v1/claim-candidates${q.state ? `?state=${enc(q.state)}` : ''}`, { signal }),
  promote: (id: string, b: { evidenceAssetId: string; approvedText: string; variantId?: string | null; expiresAt?: string | null }) =>
    apiFetch<{ claim: Claim; candidate: Candidate }>(`/v1/claim-candidates/${enc(id)}/promote`, { method: 'POST', body: b }),
  dismiss: (id: string) => apiFetch<Candidate>(`/v1/claim-candidates/${enc(id)}/dismiss`, { method: 'POST' }),

  campaigns: (signal?: AbortSignal) => apiFetch<{ campaigns: Campaign[] }>('/v1/campaigns', { signal }),
  createCampaign: (b: { productVersionId: string; name?: string; budgetKrw: number }) => apiFetch<Campaign>('/v1/campaigns', { method: 'POST', body: b }),
};

// ------------------------------------------------------------------ labels used only by catalog screens
export const ANGLE_LABEL: Record<string, string> = { FRONT: '정면', LEFT: '좌측', RIGHT: '우측', BACK: '후면', THREE_QUARTER: '3/4 측면', DETAIL: '디테일', PACKAGE: '패키지', IN_USE: '사용 장면' };
export const CATEGORY_LABEL: Record<string, string> = { GENERAL: '일반', COSMETIC: '화장품', FOOD: '식품', HEALTH: '건강', OTHER_RESTRICTED: '기타 제한' };
export const INFO_SOURCE_LABEL: Record<string, string> = { MANUAL: '수동 입력', PARTNERS_API: '파트너스 API' };
export const REVIEW_LABEL: Record<string, string> = { APPROVED: '승인', PENDING: '검토 대기', REJECTED: '거부', EXPIRED: '만료' };
export const RISK_LABEL: Record<string, string> = {
  COMPATIBILITY: '호환성', WATERPROOF: '방수', EFFICACY: '효과', DURABILITY: '내구성', LOWEST_PRICE: '최저가', DISCOUNT: '할인', PERFORMANCE: '성능',
  MATERIAL: '재질', HEALTH: '건강', CERTIFICATION: '인증·순위',
};
export const CANDIDATE_SOURCE_LABEL: Record<string, string> = { PROVIDER_PAGE_COPY: '쿠팡 상세 복사', USER: '사용자 입력', PROVIDER_API: '공급자 API' };
export const SUBJECT_LABEL: Record<string, string> = { OWN_PHOTO: '직접 촬영', LICENSED_IMAGE: '라이선스 이미지', PRODUCT: '상품', CHARACTER: '캐릭터', AUDIO: '음원·음성', OTHER: '기타', FIXTURE: '데모 데이터', DEMO_FIXTURE: '데모 데이터' };
export const EXPIRY_LABEL: Record<string, string> = { EXPIRED: '만료됨', D3: '3일 이내 만료', D14: '14일 이내 만료' };
export const PARTNERS_REASON_LABEL: Record<string, string> = {
  ACCOUNT_NOT_VERIFIED: '파트너스 계정·공식 가이드 확인 전 (D1)', API_DISABLED: '계정 확인됨, API 스위치 꺼짐', ADAPTER_NOT_AVAILABLE: '공식 API 어댑터 미연결',
};
export const reviewTone = (s: string) => (s === 'APPROVED' ? 'success' : s === 'PENDING' ? 'warning' : s === 'REJECTED' || s === 'EXPIRED' ? 'danger' : 'neutral') as 'success' | 'warning' | 'danger' | 'neutral';
