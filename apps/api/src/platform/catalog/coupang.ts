/**
 * Coupang URL handling for W06-A (docs/PLATFORM_WEB_DESIGN.md §5.6, §6.2). Everything here is pure string work:
 * the product page is NEVER requested — neither by the server nor by the browser (SSRF / scraping, A17).
 */

export interface CoupangIds { productId: string; itemId: string | null; vendorItemId: string | null; canonicalUrl: string }
export type CoupangParse = { ok: true; ids: CoupangIds } | { ok: false; reason: 'NOT_URL' | 'NOT_COUPANG' | 'SHORT_LINK' | 'NO_PRODUCT_ID'; message: string };

const PRODUCT_HOSTS = new Set(['coupang.com', 'www.coupang.com', 'm.coupang.com']);
/** Partners short-link hosts: an official affiliate link, but the product ID cannot be read without following it. */
export const PARTNERS_LINK_HOSTS = ['link.coupang.com', 'coupa.ng'];
const DIGITS = /^\d{1,20}$/;

export function parseCoupangUrl(input: string): CoupangParse {
  let u: URL;
  try { u = new URL(input.trim()); } catch { return { ok: false, reason: 'NOT_URL', message: '쿠팡 상품 URL 형식이 아닙니다' }; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, reason: 'NOT_URL', message: '쿠팡 상품 URL 형식이 아닙니다' };
  const host = u.hostname.toLowerCase();
  if (PARTNERS_LINK_HOSTS.includes(host)) {
    return { ok: false, reason: 'SHORT_LINK', message: '단축 링크로는 상품 ID를 알 수 없습니다. 쿠팡 상품 페이지 주소를 붙여 넣으세요 (링크는 따라가지 않습니다)' };
  }
  if (!PRODUCT_HOSTS.has(host)) return { ok: false, reason: 'NOT_COUPANG', message: '쿠팡 상품 URL 형식이 아닙니다' };
  const m = /^\/(?:vp|vm)\/products\/(\d{1,20})\/?$/.exec(u.pathname);
  if (!m) return { ok: false, reason: 'NO_PRODUCT_ID', message: '쿠팡 상품 URL 형식이 아닙니다 (상품 ID 없음)' };
  const q = (k: string) => { const v = u.searchParams.get(k); return v && DIGITS.test(v) ? v : null; };
  const productId = m[1]!, itemId = q('itemId'), vendorItemId = q('vendorItemId');
  const canonical = new URL(`https://www.coupang.com/vp/products/${productId}`);
  if (itemId) canonical.searchParams.set('itemId', itemId);
  if (vendorItemId) canonical.searchParams.set('vendorItemId', vendorItemId);
  return { ok: true, ids: { productId, itemId, vendorItemId, canonicalUrl: canonical.toString() } };
}

/** The official link a person created in Partners (short link). Shape check only; it is not followed. */
export function isPartnersLink(input: string): boolean {
  try {
    const u = new URL(input.trim());
    return u.protocol === 'https:' && PARTNERS_LINK_HOSTS.includes(u.hostname.toLowerCase()) && u.pathname.length > 1;
  } catch { return false; }
}

// ------------------------------------------------------------------ claim candidates (§5.6-A3, §8.4)
export const RISK_TAGS = ['COMPATIBILITY', 'WATERPROOF', 'EFFICACY', 'DURABILITY', 'LOWEST_PRICE', 'DISCOUNT', 'PERFORMANCE', 'MATERIAL', 'HEALTH', 'CERTIFICATION'] as const;
export type RiskTag = (typeof RISK_TAGS)[number];
const RISK_RULES: [RiskTag, RegExp][] = [
  ['COMPATIBILITY', /호환|모든\s*기종|아이폰|갤럭시|compatible/i],
  ['WATERPROOF', /방수|생활\s*방수|IP\s?\d{2}|waterproof/i],
  ['EFFICACY', /효과|개선|완화|치료|예방|미백|주름/],
  ['DURABILITY', /내구|튼튼|오래\s*가|파손|충격|평생/],
  ['LOWEST_PRICE', /최저가|가장\s*싼|최저\s*가격/],
  ['DISCOUNT', /할인|\d+\s*%|세일|특가/],
  // Device specs: wattage/capacity, resolution, frame rate, battery or charge time, stabiliser axes, sensor size, zoom.
  ['PERFORMANCE', /고속|\d+\s*(?:W|와트|mAh)\b|초고속|성능|\d+\s*[KkPp]\b|해상도|화소|\d+\s*(?:fps|프레임)|배터리|충전|사용\s*시간|\d+\s*축|인치\s*센서|\d+\s*배\s*줌/i],
  ['MATERIAL', /소재|재질|가죽|실리콘|면\s*100|스테인리스|원목/],
  ['HEALTH', /건강|의학|효능|면역|다이어트/],
  ['CERTIFICATION', /인증|KC|특허|1위|최초/],
];
/** Tags that can never become an approved claim through this screen ("기본 차단"). */
export const BLOCKED_TAGS: RiskTag[] = ['LOWEST_PRICE'];

export const riskTags = (text: string): RiskTag[] => RISK_RULES.filter(([, re]) => re.test(text)).map(([t]) => t);

/** Split pasted copy into sentences (period, !, ?, line breaks, bullets). Empty / very short fragments are dropped. */
export function splitSentences(text: string, max = 50): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/\r/g, '').split(/(?<=[.!?。])\s+|\n+|[•▶■◆★]\s*/)) {
    const s = raw.trim().replace(/\s+/g, ' ').replace(/[.。]+$/, '');
    if (s.length >= 2 && !out.includes(s)) out.push(s.slice(0, 300));
    if (out.length >= max) break;
  }
  return out;
}
