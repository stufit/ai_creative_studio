import { createHash, createHmac } from 'node:crypto';
import { DomainError } from '@acs/contracts';
import type { PlatformFlags } from '../flags';
import { isValidSubId } from './subid';

/**
 * Coupang Partners Open API boundary (§11-D1). Everything that would talk to Coupang goes through this interface.
 *
 * As decided: deeplink (POST /v2/providers/affiliate_open_api/apis/openapi/v1/deeplink, body { coupangUrls[], subId }),
 * search / goldbox / best-category take a subId, and reports (click / order / cancel / commission) are split by subId.
 * Reports are not real time, so callers re-sync the last N days and upsert (reports.ts).
 *
 * The endpoint paths, the HMAC signature and every parameter limit below are UNVERIFIED: re-check them against the official
 * guide after the account is connected. Until then the real adapter refuses every call (flags.partners.apiEnabled=false),
 * and development uses the mock, which never touches the network.
 */
export type ReportStatus = 'PENDING' | 'CONFIRMED' | 'REVERSED';
/** One normalised report line (CSV upload or API). Money is whole KRW. null = column absent / unknown. */
export interface ReportRow {
  kind: 'order' | 'click';
  line: number;
  /** YYYY-MM-DD (KST business date of the report). */
  date: string;
  subId: string | null;
  orderId: string | null;
  productId: string | null;
  productName: string | null;
  quantity: number | null;
  gmvKrw: number | null;
  commissionKrw: number | null;
  status: ReportStatus;
  clicks: number | null;
}
export interface DeeplinkResult { originalUrl: string; shortenUrl: string; landingUrl: string }

export interface PartnersAdapter {
  readonly name: 'mock' | 'coupang';
  deeplink(coupangUrls: string[], subId: string): Promise<DeeplinkResult[]>;
  /** Order/cancel/commission lines and click lines for [from, to] (inclusive dates), optionally for some subIds. */
  reports(from: string, to: string, subIds: string[]): Promise<ReportRow[]>;
}

export const DEEPLINK_PATH = '/v2/providers/affiliate_open_api/apis/openapi/v1/deeplink';
const COUPANG_HOSTS = ['www.coupang.com', 'm.coupang.com', 'coupang.com', 'link.coupang.com', 'pages.coupang.com'];

/** Only coupang.com product/link URLs are accepted by the deeplink API (no fetching: the URL is only parsed). */
export function isCoupangUrl(u: string): boolean {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && COUPANG_HOSTS.includes(x.hostname);
  } catch { return false; }
}

function checkDeeplinkInput(coupangUrls: string[], subId: string): void {
  if (!coupangUrls.length || coupangUrls.length > 20) throw new DomainError('VALIDATION', 'coupangUrls: 1-20 URLs', [{ path: 'coupangUrls', message: '1-20 URLs' }]);
  for (const u of coupangUrls) if (!isCoupangUrl(u)) throw new DomainError('VALIDATION', 'coupangUrls: coupang.com https URLs only', [{ path: 'coupangUrls', message: 'coupang.com https URLs only' }]);
  if (!isValidSubId(subId)) throw new DomainError('VALIDATION', 'invalid subId', [{ path: 'subId', message: 'invalid subId' }]);
}

/**
 * In-process mock (development and tests). Deterministic, no network. URLs use the reserved `.invalid` TLD so a mock
 * link can never be mistaken for, or published as, a real Partners link.
 */
export class MockPartnersAdapter implements PartnersAdapter {
  readonly name = 'mock' as const;
  async deeplink(coupangUrls: string[], subId: string): Promise<DeeplinkResult[]> {
    checkDeeplinkInput(coupangUrls, subId);
    return coupangUrls.map((u) => {
      const h = createHash('sha256').update(`${u}|${subId}`).digest('hex').slice(0, 10);
      return { originalUrl: u, shortenUrl: `https://partners-mock.invalid/a/${h}`, landingUrl: `https://partners-mock.invalid/landing/${h}?subId=${subId}` };
    });
  }
  async reports(from: string, to: string, subIds: string[]): Promise<ReportRow[]> {
    const out: ReportRow[] = [];
    let line = 0;
    for (const date of days(from, to)) {
      for (const subId of subIds) {
        const n = parseInt(createHash('sha256').update(`${subId}|${date}`).digest('hex').slice(0, 6), 16);
        out.push({ kind: 'click', line: ++line, date, subId, orderId: null, productId: null, productName: null, quantity: null, gmvKrw: null, commissionKrw: null, status: 'PENDING', clicks: n % 40 });
        if (n % 3 === 0) {
          const gmv = 10_000 + (n % 50) * 1_000;
          // Orders older than 7 days are confirmed, one in five is canceled (enough to exercise every path).
          const old = Date.parse(to) - Date.parse(date) > 7 * 86_400_000;
          out.push({ kind: 'order', line: ++line, date, subId, orderId: `mock-${subId}-${date}`, productId: `mock-p${n % 7}`, productName: null, quantity: 1, gmvKrw: gmv, commissionKrw: Math.round(gmv * 0.03), status: n % 5 === 0 ? 'REVERSED' : old ? 'CONFIRMED' : 'PENDING', clicks: null });
        }
      }
    }
    return out;
  }
}

export interface PartnersCredentials { accessKey: string; secretKey: string }

/**
 * Real Coupang Partners adapter. Present so the boundary is explicit, but it never sends a request in this build:
 * with apiEnabled=false every method throws EXTERNAL_CALL_BLOCKED; with apiEnabled=true it still refuses until the
 * guide has been re-verified and the HTTP call is implemented and reviewed (UNSUPPORTED / PARTNERS_API_UNVERIFIED).
 */
export class CoupangPartnersAdapter implements PartnersAdapter {
  readonly name = 'coupang' as const;
  constructor(private readonly flags: PlatformFlags, private readonly creds?: PartnersCredentials) {}
  private guard(): never {
    if (!this.flags.partners.apiEnabled) throw new DomainError('EXTERNAL_CALL_BLOCKED', 'Partners API is disabled', [], 'PARTNERS_API_DISABLED');
    throw new DomainError('UNSUPPORTED', 'Partners API call not enabled in this build (verify the official guide first)', [], 'PARTNERS_API_UNVERIFIED');
  }
  async deeplink(coupangUrls: string[], subId: string): Promise<DeeplinkResult[]> {
    checkDeeplinkInput(coupangUrls, subId);
    return this.guard();
  }
  async reports(_from: string, _to: string, _subIds: string[]): Promise<ReportRow[]> { return this.guard(); }
  /** The request the deeplink call would send (for review/tests only; not sent). */
  deeplinkRequest(coupangUrls: string[], subId: string, at = new Date()) {
    const body = { coupangUrls, subId };
    return { method: 'POST' as const, path: DEEPLINK_PATH, body, authorization: this.creds ? signRequest(this.creds, 'POST', DEEPLINK_PATH, '', at) : null };
  }
}

/**
 * HMAC header as described in the Partners guide we have seen (UNVERIFIED — re-check format, date layout and message
 * order in the official guide): `CEA algorithm=HmacSHA256, access-key=…, signed-date=yyMMddTHHmmssZ, signature=hex(HMAC(signedDate+method+path+query))`.
 */
export function signRequest(c: PartnersCredentials, method: string, path: string, query: string, at: Date): string {
  const iso = at.toISOString(); // 2026-12-12T01:02:03.000Z
  const signedDate = `${iso.slice(2, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
  const signature = createHmac('sha256', c.secretKey).update(signedDate + method + path + query).digest('hex');
  return `CEA algorithm=HmacSHA256, access-key=${c.accessKey}, signed-date=${signedDate}, signature=${signature}`;
}

/** Adapter for a workspace's flags: real (refuses) when apiEnabled, mock when mockAdapter, otherwise none. */
export function partnersAdapter(flags: PlatformFlags): PartnersAdapter | null {
  if (flags.partners.apiEnabled) return new CoupangPartnersAdapter(flags);
  if (flags.partners.mockAdapter) return new MockPartnersAdapter();
  return null;
}

export function days(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`) && out.length < 400; t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}
