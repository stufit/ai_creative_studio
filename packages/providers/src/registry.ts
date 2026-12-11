import { readFileSync } from 'node:fs';
import type { Billing, Capability, ExecutionLocation } from '@acs/contracts';
import { CAPABILITIES } from '@acs/contracts';

export interface PriceComponent { unit: string; priceUsd: number | null; option?: string; source?: string; notes?: string }

export interface ModelEntry {
  key: string;
  provider: string;
  endpoint?: string;
  displayName?: string;
  capabilities: Capability[];
  location: ExecutionLocation;
  billing: Billing;
  enabled: boolean;
  verifiedAccountAccess: boolean;
  benchmarkPassed: boolean;
  requiresSmokeTest: boolean;
  requiresLicenseReview: boolean;
  prices: PriceComponent[];
  /** ISO date the price was last confirmed. Paid calls are blocked when older than priceMaxAgeHours. */
  priceCheckedAt: string | null;
  isMock: boolean;
}

export interface ModelRegistry {
  version: string;
  priceMaxAgeHours: number;
  requireFreshQuoteForPaidJob: boolean;
  models: ModelEntry[];
  /** Ordered candidate keys per executable capability. */
  routing: Partial<Record<Capability, string[]>>;
}

/** Providers whose inference runs on this machine (architecture §3). Everything else is an external API. */
const LOCAL_PROVIDERS = new Set(['comfy', 'ollama', 'mlx-audio', 'mlx-whisper']);

/** Composite capabilities in the pricing snapshot are never passed to execution as-is (architecture §8.2). */
const CAPABILITY_MAP: Record<string, Capability[]> = {
  IMAGE_GENERATE_EDIT: ['IMAGE_GENERATE', 'IMAGE_EDIT'],
  SCRIPT_QA: ['SCRIPT', 'QUALITY_CHECK'],
};
const ROUTE_KEY_MAP: Record<string, Capability> = {
  IMAGE: 'IMAGE_GENERATE', QA: 'QUALITY_CHECK', LOCAL_SCRIPT: 'SCRIPT', LOCAL_IMAGE: 'IMAGE_GENERATE',
};

export function normalizeCapability(raw: string): Capability[] {
  if (CAPABILITY_MAP[raw]) return CAPABILITY_MAP[raw];
  if ((CAPABILITIES as readonly string[]).includes(raw)) return [raw as Capability];
  throw new Error(`Unknown capability in model registry: ${raw}`);
}

interface RawRegistry {
  version: string; checkedAt: string; priceMaxAgeHours: number; requireFreshQuoteForPaidJob: boolean;
  models: Array<Record<string, any>>; routingCandidates: Record<string, string[]>;
}

/** Normalize the registry snapshot (model-registry.example.json shape) into executable entries. */
export function normalizeRegistry(raw: RawRegistry, extra: ModelEntry[] = []): ModelRegistry {
  const models: ModelEntry[] = raw.models.map((m) => {
    const local = LOCAL_PROVIDERS.has(m.provider);
    return {
      key: m.key, provider: m.provider, endpoint: m.endpoint, displayName: m.displayName,
      capabilities: normalizeCapability(m.capability),
      location: local ? 'LOCAL' : 'CLOUD',
      billing: local ? 'FREE' : 'PAID',
      enabled: m.enabled === true,
      verifiedAccountAccess: m.verifiedAccountAccess === true,
      benchmarkPassed: m.benchmarkPassed === true,
      requiresSmokeTest: m.requiresSmokeTest !== false,
      requiresLicenseReview: m.requiresLicenseReview !== false,
      prices: m.prices ?? [],
      priceCheckedAt: m.priceCheckedAt ?? raw.checkedAt ?? null,
      isMock: false,
    };
  });
  const keys = new Set<string>();
  for (const m of [...models, ...extra]) {
    if (keys.has(m.key)) throw new Error(`Duplicate model key: ${m.key}`);
    keys.add(m.key);
  }
  const routing: Partial<Record<Capability, string[]>> = {};
  for (const [rawKey, list] of Object.entries(raw.routingCandidates)) {
    const cap = ROUTE_KEY_MAP[rawKey] ?? normalizeCapability(rawKey)[0]!;
    for (const k of list) {
      if (!keys.has(k)) throw new Error(`Routing references unknown model: ${k}`);
      (routing[cap] ??= []).includes(k) || routing[cap]!.push(k);
    }
  }
  // Mock entries are appended after real candidates; they only win because real ones are disabled.
  for (const m of extra) for (const cap of m.capabilities) (routing[cap] ??= []).push(m.key);
  return {
    version: raw.version, priceMaxAgeHours: raw.priceMaxAgeHours,
    requireFreshQuoteForPaidJob: raw.requireFreshQuoteForPaidJob, models: [...models, ...extra], routing,
  };
}

export function loadRegistryFile(path: string, extra: ModelEntry[] = []): ModelRegistry {
  return normalizeRegistry(JSON.parse(readFileSync(path, 'utf8')), extra);
}

export type NotRunnableReason = 'DISABLED' | 'ACCOUNT_UNVERIFIED' | 'QUOTE_REQUIRED' | 'PRICE_STALE' | 'PRICE_UNKNOWN';

/** Why a model may not be executed right now; empty array = runnable. */
export function notRunnableReasons(m: ModelEntry, reg: ModelRegistry, now: Date): NotRunnableReason[] {
  const r: NotRunnableReason[] = [];
  if (!m.enabled) r.push('DISABLED');
  if (m.billing === 'PAID') {
    if (!m.verifiedAccountAccess) r.push('ACCOUNT_UNVERIFIED');
    if (m.prices.length === 0 || m.prices.every((p) => p.priceUsd === null)) r.push('PRICE_UNKNOWN');
    if (m.prices.some((p) => p.unit === 'quote_required')) r.push('QUOTE_REQUIRED');
    if (reg.requireFreshQuoteForPaidJob) {
      const checked = m.priceCheckedAt ? new Date(m.priceCheckedAt).getTime() : NaN;
      if (!(now.getTime() - checked <= reg.priceMaxAgeHours * 3600_000)) r.push('PRICE_STALE');
    }
  }
  return r;
}
