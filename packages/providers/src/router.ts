import type { Capability, ExecutionMode } from '@acs/contracts';
import { type ModelEntry, type ModelRegistry, notRunnableReasons } from './registry';

export interface RouteRequest {
  capability: Capability;
  executionMode: ExecutionMode;
  allowCloudFallback: boolean;
  /** Models that already failed for this job; a FALLBACK route excludes them. */
  failedModelKeys?: string[];
  /**
   * Only this model may be selected (a recipe that was tuned on one model, e.g. LTX 2.5 Q8 at 704×1280). Every other
   * candidate is excluded with NOT_PINNED; if the pinned model cannot run, nothing is selected (no silent substitute).
   */
  pinnedModelKey?: string;
  now: Date;
}
export interface CandidateDecision { key: string; accepted: boolean; reason: string }
export interface RouteDecision {
  capability: Capability;
  selected?: ModelEntry;
  /** True when a HYBRID project is routed to a CLOUD model, for any reason. Needs EXTERNAL_FALLBACK authorization. */
  isExternalFallback: boolean;
  /** Full audit trail: every candidate with the reason it was accepted or excluded (architecture §8.2). */
  considered: CandidateDecision[];
  registryVersion: string;
}

/**
 * Filter order: mode → capability → runnable (enabled / account / fresh price) → preference.
 * Rights and policy gates run before routing; budget is enforced at reservation time.
 * HYBRID prefers LOCAL. Any CLOUD model in HYBRID — after a local failure or because no local model exists —
 * is an external switch: it needs allowCloudFallback=true and an admin EXTERNAL_FALLBACK authorization (ADR-0003).
 */
export function route(reg: ModelRegistry, req: RouteRequest): RouteDecision {
  const failed = new Set(req.failedModelKeys ?? []);
  const order = reg.routing[req.capability] ?? [];
  const candidates = [
    ...order.map((k) => reg.models.find((m) => m.key === k)!),
    ...reg.models.filter((m) => m.capabilities.includes(req.capability) && !order.includes(m.key)),
  ];
  const considered: CandidateDecision[] = [];
  const accepted: ModelEntry[] = [];
  for (const m of candidates) {
    const reject = (reason: string) => considered.push({ key: m.key, accepted: false, reason });
    if (!m.capabilities.includes(req.capability)) { reject('CAPABILITY_MISMATCH'); continue; }
    if (req.pinnedModelKey && m.key !== req.pinnedModelKey) { reject('NOT_PINNED'); continue; }
    if (failed.has(m.key)) { reject('ALREADY_FAILED'); continue; }
    if (req.executionMode === 'LOCAL_ONLY' && m.location !== 'LOCAL') { reject('MODE_LOCAL_ONLY'); continue; }
    if (req.executionMode === 'CLOUD_ONLY' && m.location !== 'CLOUD') { reject('MODE_CLOUD_ONLY'); continue; }
    if (req.executionMode === 'HYBRID' && m.location === 'CLOUD' && !req.allowCloudFallback) { reject('CLOUD_FALLBACK_NOT_ALLOWED'); continue; }
    const why = notRunnableReasons(m, reg, req.now);
    if (why.length) { reject(why.join('+')); continue; }
    accepted.push(m);
  }
  if (req.executionMode === 'HYBRID') accepted.sort((a, b) => Number(a.location === 'CLOUD') - Number(b.location === 'CLOUD'));
  const selected = accepted[0];
  accepted.forEach((m, i) => considered.push({ key: m.key, accepted: i === 0, reason: i === 0 ? 'SELECTED' : 'LOWER_PREFERENCE' }));
  return {
    capability: req.capability, selected, considered, registryVersion: reg.version,
    isExternalFallback: !!selected && selected.location === 'CLOUD' && req.executionMode === 'HYBRID',
  };
}
