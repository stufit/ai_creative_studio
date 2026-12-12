/**
 * Workspace feature settings (platform_settings.flags_json). Defaults follow docs/PLATFORM_WEB_DESIGN.md §11 as decided:
 *  D1 (confirmed): Coupang Partners deeplinks and reports carry a subId, so every video × platform × placement gets its own
 *      subId and revenue is attributed per video. The real Partners API stays OFF until the account and the official guide
 *      (endpoint, HMAC signature, parameter limits) are verified; until then links are entered manually and reports are
 *      uploaded as CSV (or produced by the mock adapter).
 *  D2 (conditionally allowed): our own landing page may be the profile link, but it is only public once its domain/URL is
 *      registered as a Partners activity page and a person recorded when that was checked. No auto redirect, no cloaking.
 *  Customer ads (CLIENT_AD) are out of scope: clientAd is fixed false.
 */
export interface PlatformFlags {
  partners: {
    /** Real Partners Open API calls (product lookup, deeplink, reports). Off until the account is verified. */
    apiEnabled: boolean;
    /** Use the in-process mock Partners adapter (development only; never calls coupang.com). */
    mockAdapter: boolean;
    /** D1: issue a subId per video × platform × placement and attribute reports by subId. */
    subIdAttribution: boolean;
    /** When the operator last checked the Partners guide/account (ISO). */
    verifiedAt: string | null;
  };
  landing: {
    /** Operator wants the landing page public. Effective only with partnersActivityRegisteredAt (D2). */
    enabled: boolean;
    /** Landing domain/URL registered as a Partners activity page, and when a person checked it (ISO). */
    partnersActivityUrl: string | null;
    partnersActivityRegisteredAt: string | null;
  };
  publishing: {
    /** API publishing adapter: 'disabled' (default), 'mock' (development), 'live' (needs OAuth review; not implemented). */
    adapter: 'disabled' | 'mock' | 'live';
  };
  /** Background removal model registered and validated (W06-B). Until then only manual mask upload is offered. */
  segmentationModel: boolean;
  /** Customer ads (B2B) are follow-up scope; the UI renders placeholders only. */
  clientAd: false;
}

export const DEFAULT_FLAGS: PlatformFlags = {
  partners: { apiEnabled: false, mockAdapter: false, subIdAttribution: true, verifiedAt: null },
  landing: { enabled: false, partnersActivityUrl: null, partnersActivityRegisteredAt: null },
  publishing: { adapter: 'disabled' },
  segmentationModel: false,
  clientAd: false,
};

/** Deep-merge a stored or patched object over the defaults; unknown keys are dropped. */
export function mergeFlags(base: PlatformFlags, patch: unknown): PlatformFlags {
  const p = (patch && typeof patch === 'object' ? patch : {}) as Record<string, Record<string, unknown> | unknown>;
  const pick = <T extends object>(b: T, x: unknown): T => {
    if (!x || typeof x !== 'object') return b;
    const out = { ...b } as Record<string, unknown>;
    for (const k of Object.keys(b)) if (k in (x as object)) out[k] = (x as Record<string, unknown>)[k];
    return out as T;
  };
  return {
    partners: pick(base.partners, p.partners),
    landing: pick(base.landing, p.landing),
    publishing: pick(base.publishing, p.publishing),
    segmentationModel: typeof p.segmentationModel === 'boolean' ? p.segmentationModel : base.segmentationModel,
    clientAd: false,
  };
}

/** D2: the landing page is public only when wanted AND registered as a Partners activity page. */
export const landingPublic = (f: PlatformFlags): boolean => f.landing.enabled && !!f.landing.partnersActivityUrl && !!f.landing.partnersActivityRegisteredAt;
