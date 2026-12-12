import type { Capability } from '@acs/contracts';
import type { ModelEntry, ModelRegistry } from '../registry';
import { LOCAL_WORKER_PROVIDER_KEY } from './provider';
import { type WorkerModel, fromWireCapability } from './wire';

export interface LocalWorkerRegistryOptions {
  /** Profile keys that may run although their smoke test has not passed (`ACS_LOCAL_PROFILE_ALLOWLIST`). */
  allowList?: Iterable<string>;
  now?: Date;
}

/**
 * Worker inventory → registry rows (provider `local-worker`, LOCAL / FREE). The row key is the worker's `profileKey`.
 * A row is `enabled` only when the worker reports the profile enabled AND (its smoke test passed OR it is allow-listed).
 * Wire capabilities the internal union does not know are dropped; a profile left with none produces no row.
 */
export function localWorkerRegistryEntries(models: readonly WorkerModel[], opts: LocalWorkerRegistryOptions = {}): ModelEntry[] {
  const allow = new Set(opts.allowList ?? []);
  const checkedAt = (opts.now ?? new Date()).toISOString();
  const entries: ModelEntry[] = [];
  for (const m of models) {
    const capabilities = [...new Set(m.capabilities.map(fromWireCapability).filter((c): c is Capability => !!c))];
    if (capabilities.length === 0) continue;
    const passed = m.smokeStatus === 'PASS';
    entries.push({
      key: m.profileKey, provider: LOCAL_WORKER_PROVIDER_KEY, endpoint: m.executionBackend,
      displayName: `${m.profileKey} @ ${m.profileRevision}`,
      capabilities, location: 'LOCAL', billing: 'FREE',
      enabled: m.enabled === true && (passed || allow.has(m.profileKey)),
      verifiedAccountAccess: true, benchmarkPassed: passed, requiresSmokeTest: !passed, requiresLicenseReview: true,
      prices: [], priceCheckedAt: checkedAt, isMock: false,
    });
  }
  return entries;
}

/**
 * Add local-worker rows to a registry and route to them ahead of mock entries: for each capability the key is inserted
 * before the first mock candidate (after the real ones), so a mock only runs when no local profile is runnable.
 *
 * A key that already exists as a non-mock LOCAL row (the static snapshot's placeholder for the same on-device model,
 * e.g. `whisper.local`) is replaced by the installed profile and keeps its routing position. A key that belongs to a
 * cloud or mock row is never shadowed: that throws. Returns a new registry.
 */
export function withLocalWorkerEntries(registry: ModelRegistry, entries: readonly ModelEntry[]): ModelRegistry {
  const models = [...registry.models];
  const byKey = new Map(models.map((m) => [m.key, m]));
  const added = new Set<string>();
  for (const e of entries) {
    const existing = byKey.get(e.key);
    if (existing && (added.has(e.key) || existing.location !== 'LOCAL' || existing.isMock)) throw new Error(`Duplicate model key: ${e.key}`);
    if (existing) models[models.indexOf(existing)] = e; else models.push(e);
    byKey.set(e.key, e);
    added.add(e.key);
  }
  const routing: ModelRegistry['routing'] = {};
  for (const [cap, keys] of Object.entries(registry.routing)) {
    // A replaced row stays only where the installed profile really offers the capability.
    routing[cap as Capability] = (keys ?? []).filter((k) => !added.has(k) || byKey.get(k)!.capabilities.includes(cap as Capability));
  }
  for (const e of entries) {
    for (const cap of e.capabilities) {
      const list = (routing[cap] ??= []);
      if (list.includes(e.key)) continue;
      const firstMock = list.findIndex((k) => byKey.get(k)?.isMock);
      list.splice(firstMock < 0 ? list.length : firstMock, 0, e.key);
    }
  }
  return { ...registry, models, routing };
}
