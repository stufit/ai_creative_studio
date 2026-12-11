import { type AdminAuthorization, DomainError, type ExecutionMode, activeAuthorization } from '@acs/contracts';
import type { ModelEntry } from './registry';

export interface ExternalCallContext {
  projectId: string;
  executionMode: ExecutionMode;
  model: ModelEntry;
  isExternalFallback: boolean;
  /** Upper-bound cost of this call in KRW. */
  estimateKrw: number;
  /** KRW already reserved or settled for paid calls in this project. */
  committedPaidKrw: number;
  authorizations: readonly AdminAuthorization[];
  /** Deployment-level kill switch (ACS_ALLOW_PAID_PROVIDERS). */
  paidProvidersEnabled: boolean;
  now: Date;
}

/**
 * The single choke point in front of provider.submit() (ADR-0006).
 * Throws DomainError(EXTERNAL_CALL_BLOCKED | APPROVAL_REQUIRED); returns the authorization IDs relied upon.
 */
export function assertExternalCallAllowed(c: ExternalCallContext): string[] {
  const used: string[] = [];
  if (c.model.location === 'CLOUD' && c.executionMode === 'LOCAL_ONLY') {
    throw new DomainError('EXTERNAL_CALL_BLOCKED', `LOCAL_ONLY project cannot call cloud model ${c.model.key}`, [], 'LOCAL_ONLY');
  }
  if (c.isExternalFallback) {
    const a = activeAuthorization(c.authorizations, 'EXTERNAL_FALLBACK', c.projectId, c.now);
    if (!a) throw new DomainError('APPROVAL_REQUIRED', `Switching to cloud model ${c.model.key} requires admin EXTERNAL_FALLBACK authorization`, [], 'EXTERNAL_FALLBACK');
    used.push(a.id);
  }
  if (c.model.billing === 'PAID') {
    if (!c.paidProvidersEnabled) {
      throw new DomainError('EXTERNAL_CALL_BLOCKED', 'Paid providers are disabled for this deployment', [], 'PAID_DISABLED');
    }
    const a = activeAuthorization(c.authorizations, 'PAID_API_CALL', c.projectId, c.now);
    if (!a) throw new DomainError('APPROVAL_REQUIRED', `Paid call to ${c.model.key} requires admin PAID_API_CALL authorization`, [], 'PAID_API_CALL');
    if (a.maxAmountKrw === undefined || c.committedPaidKrw + c.estimateKrw > a.maxAmountKrw) {
      throw new DomainError('APPROVAL_REQUIRED', `Authorized paid amount ${a.maxAmountKrw ?? 0} KRW would be exceeded (${c.committedPaidKrw}+${c.estimateKrw})`, [], 'PAID_API_CALL_AMOUNT');
    }
    used.push(a.id);
  }
  return used;
}

export interface FxSnapshot { usdKrw: number; capturedAt: string; source: string }
/** Convert a USD micro amount to KRW, rounding up so reservations never under-count. */
export const usdMicrosToKrw = (micros: number, fx: FxSnapshot): number => Math.ceil((micros * fx.usdKrw) / 1_000_000);
