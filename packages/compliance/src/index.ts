import {
  type DestinationKind, type Format, type Platform, type ProductCategory, type Purpose, type ReviewStatus, type Storyboard,
  hashJson, isCommercial,
} from '@acs/contracts';

export const POLICY_VERSION = 'policy-2026-12-11.1';

// ---------- Rights ----------
export interface RightsRecord {
  id: string; workspaceId: string; status: ReviewStatus; commercialAllowed: boolean;
  /** Owner allowed generative processing of the subject (commerce design §2.4). */
  generativeProcessingAllowed: boolean;
  /** Owner allowed sending the subject to external AI APIs. */
  externalTransferAllowed: boolean;
  allowedPlatforms: Platform[]; expiresAt: string | null; reviewedAt?: string;
}
export function rightsIssues(r: RightsRecord | undefined, need: { commercial: boolean; externalTransfer: boolean; now: Date }): string[] {
  if (!r) return ['RIGHTS_MISSING'];
  const out: string[] = [];
  if (r.status !== 'APPROVED') out.push(`RIGHTS_${r.status}`);
  if (r.expiresAt && new Date(r.expiresAt) <= need.now) out.push('RIGHTS_EXPIRED');
  if (need.commercial && !r.commercialAllowed) out.push('RIGHTS_NOT_COMMERCIAL');
  if (!r.generativeProcessingAllowed) out.push('RIGHTS_NO_GENERATIVE_PROCESSING');
  if (need.externalTransfer && !r.externalTransferAllowed) out.push('RIGHTS_NO_EXTERNAL_TRANSFER');
  return out;
}

/**
 * Platform scope of the rights (user decision 2026-12-13): a render may be approved for, and posted to, a platform only
 * when EVERY rights record the project relies on lists that platform in allowedPlatforms. Missing records are reported
 * by rightsIssues; here they are skipped. One issue per (platform, rights record): `RIGHTS_PLATFORM_NOT_ALLOWED:<platform>:<rightsId>`.
 */
export function platformIssues(records: (RightsRecord | undefined)[], platforms: Platform[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const platform of [...new Set(platforms)]) {
    for (const r of records) {
      if (!r || seen.has(`${platform}:${r.id}`)) continue;
      seen.add(`${platform}:${r.id}`);
      if (!r.allowedPlatforms.includes(platform)) out.push(`RIGHTS_PLATFORM_NOT_ALLOWED:${platform}:${r.id}`);
    }
  }
  return out;
}

// ---------- Claims ----------
export interface ClaimRecord {
  claimId: string; approvedText: string; status: ReviewStatus; expiresAt: string | null;
  /** Variants the evidence covers; null = every variant of the product version. */
  variantIds: string[] | null; productVersionId: string;
}
export function claimIssues(claims: ClaimRecord[], requested: string[], scope: { productVersionId: string; variantId: string; now: Date }): string[] {
  const out: string[] = [];
  for (const id of requested) {
    const c = claims.find((x) => x.claimId === id);
    if (!c) { out.push(`CLAIM_NOT_FOUND:${id}`); continue; }
    if (c.status !== 'APPROVED') out.push(`CLAIM_${c.status}:${id}`);
    if (c.expiresAt && new Date(c.expiresAt) <= scope.now) out.push(`CLAIM_EXPIRED:${id}`);
    if (c.productVersionId !== scope.productVersionId) out.push(`CLAIM_OTHER_PRODUCT_VERSION:${id}`);
    if (c.variantIds && !c.variantIds.includes(scope.variantId)) out.push(`CLAIM_OTHER_SKU:${id}`);
  }
  return out;
}

// ---------- Destination / offer ----------
export interface Destination { id: string; workspaceId: string; kind: DestinationKind; platform: Platform | null; ref: string; verifiedAt: string | null }
export function destinationIssues(d: Destination | undefined): string[] {
  if (!d) return ['DESTINATION_MISSING'];
  const out: string[] = [];
  // Plain URLs in Shorts descriptions/comments are not clickable (commerce design §8).
  if (d.kind === 'DESCRIPTION_URL') out.push('DESTINATION_NOT_CLICKABLE');
  if (!d.verifiedAt) out.push('DESTINATION_UNVERIFIED');
  return out;
}
export interface Offer { id: string; workspaceId: string; productVersionId: string; variantId: string; stockStatus: 'IN_STOCK' | 'OUT_OF_STOCK' | 'UNKNOWN'; validUntil: string | null; priceKrw: number | null }
export function offerIssues(o: Offer | undefined, now: Date): string[] {
  if (!o) return ['OFFER_MISSING'];
  const out: string[] = [];
  if (o.stockStatus !== 'IN_STOCK') out.push(`OFFER_${o.stockStatus}`);
  if (o.validUntil && new Date(o.validUntil) <= now) out.push('OFFER_STALE');
  return out;
}
/** Categories excluded from the initial automated scope (commerce design §5). */
export const isRestrictedCategory = (c: ProductCategory): boolean => c !== 'GENERAL';

// ---------- Disclosures (policy templates, never LLM output) ----------
export interface Disclosure { code: 'AI_GENERATED' | 'AFFILIATE' | 'VIRTUAL_PRESENTER' | 'FICTIONAL_DEPICTION'; text: string; policyVersion: string }
const TEMPLATES: Record<Disclosure['code'], string> = {
  AI_GENERATED: 'AI로 생성·편집된 영상입니다.',
  AFFILIATE: '이 콘텐츠는 제휴 활동의 일환으로, 구매 시 수수료를 받을 수 있습니다.',
  VIRTUAL_PRESENTER: '등장인물은 AI 가상 인물입니다.',
  FICTIONAL_DEPICTION: '일부 장면은 실제 제조 공정이 아닌 가상 연출입니다.',
};
export function requiredDisclosures(p: { purpose: Purpose; format: Format; presenterType?: string; hasGenerativeScenes: boolean; hasFictionalDepiction: boolean; hasSyntheticVoice?: boolean }): Disclosure[] {
  const codes: Disclosure['code'][] = [];
  // A synthetic narration voice counts as AI content even when every picture is a real photo.
  if (p.hasGenerativeScenes || p.hasSyntheticVoice || p.format === 'DANCE') codes.push('AI_GENERATED');
  if (p.purpose === 'AFFILIATE') codes.push('AFFILIATE');
  if (isCommercial(p.purpose) && p.presenterType === 'FICTIONAL_AI') codes.push('VIRTUAL_PRESENTER');
  if (isCommercial(p.purpose) && p.hasFictionalDepiction) codes.push('FICTIONAL_DEPICTION');
  return codes.map((code) => ({ code, text: TEMPLATES[code], policyVersion: POLICY_VERSION }));
}

// ---------- Ad compliance ----------
/** Lexical screen for fake testimonials / expert endorsement. A match is a hard fail pending human review; a miss is not clearance. */
const FAKE_ENDORSEMENT = [/직접\s*(써|사용해|먹어|발라)\s*(봤|보니|본)/, /내돈내산/, /(전문가|의사|약사|피부과)\s*(가|도|들이)?\s*(추천|인증|보증)/, /실제\s*(후기|리뷰)/, /최저가/, /100\s*%\s*(효과|만족)/];

export interface CompositeEvidence { sceneId: string; productAssetId: string; sourceSha256: string }
/** APPROVED_GENERATIVE: one keyframe product check (generated still vs. the registered photo it was edited from). */
export interface GenerativeProductCheck { sceneId: string; shotId: string; productAssetId: string; referenceSha256: string; passed: boolean }
export interface AdComplianceInput {
  storyboard: Storyboard;
  productRenderMode: string;
  /** assetId → sha256 of the registered original. */
  registeredProductAssets: Record<string, string>;
  composites: CompositeEvidence[];
  /** APPROVED_GENERATIVE only: every shot that pictures the product, with its keyframe product check. */
  generativeProductChecks?: GenerativeProductCheck[];
  renderedDisclosureCodes: string[];
  requiredDisclosureCodes: string[];
  approvedClaimTexts: string[];
  ctaDestinationId: string | undefined;
  snapshotDestinationId: string | undefined;
}
export interface AdComplianceReport { policyVersion: string; hardFailCodes: string[]; passed: boolean; requiresHumanReview: true }

/** The generation gate and the final compliance check must protect the same scenes. */
export function adProductGenerationIssues(storyboard: Storyboard, productRenderMode: string): string[] {
  const fails: string[] = [];
  for (const scene of storyboard.scenes) {
    if (scene.renderStrategy !== 'GENERATIVE') continue;
    if (scene.productAssetIds.length && (productRenderMode === 'LOCKED_COMPOSITE' || productRenderMode === 'STATIC_MOTION')) {
      fails.push(`PRODUCT_REGENERATED:${scene.sceneId}`);
    }
    if (productRenderMode === 'STATIC_MOTION') fails.push(`GENERATED_SCENE_IN_STATIC_PROJECT:${scene.sceneId}`);
    if (productRenderMode === 'LOCKED_COMPOSITE' && depictsDevice(scene)) fails.push(`PRODUCT_DEPICTED_GENERATIVE:${scene.sceneId}`);
  }
  return fails;
}

/** Things a generated picture of a product ad must not show: a model would draw a look-alike of the real product. */
const DEVICE_WORDS = /\b(?:camera|camcorder|gimbal|stabili[sz]er|phone|smartphone|device|gadget|product|logo|brand)s?\b|카메라|짐벌|스마트폰|휴대폰|핸드폰|기기|제품|로고/i;
const NEGATED_CLAUSE = /^\s*(?:no|without|not|never|avoid|free of)\b|없(?:이|는|음|다)|금지/i;
/** Shot language ("slow camera pan", "camera push-in") is about the virtual camera, not a device in the picture. */
const CAMERA_MOVE = /\bcamera\s+(?:move(?:ment|s)?|motion|pans?|panning|push(?:es|-in| in)?|pull(?:s|-out| out)?|dolly|tilts?|zooms?|angle|tracks?|tracking|orbits?|work|shake|follows?)\b|\b(?:handheld|static|moving|virtual|slow|steady)\s+camera\b|\b(?:from|toward|towards|at|to|into|facing|past|behind|on|off)\s+(?:the\s+)?camera\b|\bcamera(?:'s)?\s+(?:view|viewpoint|position|height|level)\b|카메라\s*(?:워크|무빙|이동|움직임|앵글)/gi;
/** True when a positive (non-negated) clause of the prompts sent to image/video models names a device or product. */
export function depictsDevice(scene: { imagePrompt: string; videoPrompt: string }): boolean {
  const named = (text: string, words: RegExp) => text.replace(CAMERA_MOVE, ' ').split(/[,.;:\n·]|\band\b|\bwith\b/i)
    .some((clause) => words.test(clause) && !NEGATED_CLAUSE.test(clause));
  // The keyframe decides what is in the picture; in the motion prompt "camera" is the virtual camera ("camera glides forward").
  return named(scene.imagePrompt, DEVICE_WORDS) || named(scene.videoPrompt, DEVICE_WORDS_IN_MOTION);
}
const DEVICE_WORDS_IN_MOTION = /\b(?:camcorder|gimbal|stabili[sz]er|phone|smartphone|device|gadget|product|logo|brand)s?\b|짐벌|스마트폰|휴대폰|핸드폰|기기|제품|로고/i;

/**
 * Performance, specification and superlative wording (commerce design §5): allowed only inside an approved claim's own text.
 * Korean and English; numbers with units, stabilisation, image quality, battery, waterproofing, touch/real-time features.
 */
const PERFORMANCE_TEXT = /흔들림|손\s*떨림|떨림\s*없|안정(?:적|화)|화질|선명|또렷|해상도|화소|\d+\s*(?:[Kk]\b|fps|프레임|축|배\s*줌|mAh|W\b|와트)|배터리|충전|방수|터치|실시간|자동\s*(?:추적|초점)|트래킹|완벽|최고|최상|최초|1위|유일|stabili[sz]|shake|perfect|\bbest\b|\d+\s*k\b/i;

/**
 * Text rules a storyboard can break before anything is generated (deterministic, checked again in adCompliance):
 * on-screen text of a product reveal without an approved claim, fake testimonial / expert endorsement wording, and
 * performance or superlative wording outside approved claim text.
 */
export function adScriptIssues(storyboard: Storyboard, approvedClaimTexts: string[]): string[] {
  const fails: string[] = [];
  for (const s of storyboard.scenes) {
    if (s.claimIds.length === 0 && s.purpose === 'PRODUCT_REVEAL' && s.onScreenText && !approvedClaimTexts.some((t) => s.onScreenText.includes(t))) fails.push(`UNVERIFIED_CLAIM_TEXT:${s.sceneId}`);
    if ([s.dialogue, s.onScreenText].some((text) => FAKE_ENDORSEMENT.some((re) => re.test(text)))) fails.push(`FAKE_ENDORSEMENT:${s.sceneId}`);
    const unapproved = (text: string) => { let rest = text; for (const t of approvedClaimTexts) rest = rest.split(t).join(' '); return PERFORMANCE_TEXT.test(rest); };
    if ([s.dialogue, s.onScreenText].some(unapproved)) fails.push(`UNVERIFIED_PERFORMANCE:${s.sceneId}`);
  }
  return fails;
}

/**
 * Spoken and on-screen text must be in the project language: a small script model sometimes switches script mid-sentence
 * (e.g. Chinese inside a Korean line), which TTS and subtitles would carry into the video. Korean only for now.
 */
export function scriptLanguageIssues(storyboard: Storyboard, language: string): string[] {
  if (!/^ko\b/i.test(language)) return [];
  const foreign = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
  return storyboard.scenes.filter((s) => foreign.test(s.dialogue) || foreign.test(s.onScreenText)).map((s) => `SCRIPT_LANGUAGE_MIXED:${s.sceneId}`);
}

/** Packshot window of commerce design §4 for videos of at least this length; shorter videos only need the CTA packshot last. */
export const PACKSHOT_RULE = { minVideoSec: 20, minMs: 3000, maxMs: 5000 } as const;
/**
 * Commerce design §4: the video ends on the real product (packshot) with the CTA. The last scene must be the CTA, show a
 * registered product asset and not be generated; from 20 s on it lasts 3–5 s.
 */
export function adPackshotIssues(storyboard: Storyboard, durationSec: number, productRenderMode?: string): string[] {
  const last = storyboard.scenes[storyboard.scenes.length - 1];
  if (!last) return ['PACKSHOT_CTA_MISSING'];
  const fails: string[] = [];
  // APPROVED_GENERATIVE draws the product with the image model in every shot, the packshot included; it is bound to the
  // registered photos and passes the keyframe product check instead (generativeProductChecks in adCompliance).
  const generatedPackshotAllowed = productRenderMode === 'APPROVED_GENERATIVE';
  if (last.purpose !== 'CTA' || (last.renderStrategy === 'GENERATIVE' && !generatedPackshotAllowed) || last.productAssetIds.length === 0) fails.push(`PACKSHOT_CTA_MISSING:${last.sceneId}`);
  if (durationSec >= PACKSHOT_RULE.minVideoSec && (last.durationMs < PACKSHOT_RULE.minMs || last.durationMs > PACKSHOT_RULE.maxMs)) fails.push(`PACKSHOT_DURATION:${last.sceneId}`);
  return fails;
}

export function adCompliance(i: AdComplianceInput): AdComplianceReport {
  const fails = new Set([...adProductGenerationIssues(i.storyboard, i.productRenderMode), ...adScriptIssues(i.storyboard, i.approvedClaimTexts),
    ...adPackshotIssues(i.storyboard, i.storyboard.durationMs / 1000, i.productRenderMode)]);
  for (const s of i.storyboard.scenes) {
    const showsProduct = s.productAssetIds.length > 0;
    if (showsProduct && s.renderStrategy !== 'GENERATIVE') {
      for (const a of s.productAssetIds) {
        const ev = i.composites.find((c) => c.sceneId === s.sceneId && c.productAssetId === a);
        // A12: the composited source must be byte-identical to the registered original.
        if (!ev) fails.add(`PRODUCT_EVIDENCE_MISSING:${s.sceneId}`);
        else if (ev.sourceSha256 !== i.registeredProductAssets[a]) fails.add(`PRODUCT_HASH_MISMATCH:${s.sceneId}`);
      }
    }
    if (showsProduct && s.renderStrategy === 'GENERATIVE' && i.productRenderMode === 'APPROVED_GENERATIVE') {
      // Commerce design §4: a generated product shot needs a passed check against the registered original of each photo it uses.
      const checks = (i.generativeProductChecks ?? []).filter((c) => c.sceneId === s.sceneId);
      if (!checks.length) fails.add(`PRODUCT_CHECK_MISSING:${s.sceneId}`);
      for (const c of checks) {
        if (!s.productAssetIds.includes(c.productAssetId) || c.referenceSha256 !== i.registeredProductAssets[c.productAssetId]) fails.add(`PRODUCT_HASH_MISMATCH:${s.sceneId}`);
        if (!c.passed) fails.add(`PRODUCT_CHECK_FAILED:${s.sceneId}`);
      }
    }
  }
  for (const code of i.requiredDisclosureCodes) if (!i.renderedDisclosureCodes.includes(code)) fails.add(`DISCLOSURE_MISSING:${code}`);
  if (!i.ctaDestinationId || i.ctaDestinationId !== i.snapshotDestinationId) fails.add('CTA_DESTINATION_MISMATCH');
  const hardFailCodes = [...fails].sort();
  return { policyVersion: POLICY_VERSION, hardFailCodes, passed: hardFailCodes.length === 0, requiresHumanReview: true };
}

// ---------- Approval binding ----------
export interface ApprovalBinding {
  renderSha256: string; editManifestHash: string; caption: string; ctaDestinationId: string | null;
  channelIds: string[]; snapshotHash: string; disclosureCodes: string[]; policyVersion: string;
}
/** One hash over everything an approval covers (commerce design §5). Any change ⇒ different hash ⇒ approval void. */
export const approvalBindingHash = (b: ApprovalBinding): string =>
  hashJson({ ...b, channelIds: [...b.channelIds].sort(), disclosureCodes: [...b.disclosureCodes].sort() });
