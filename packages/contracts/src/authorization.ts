/**
 * Admin authorization (ADR-0006). No paid API call, no local→cloud switch and no public SNS publish
 * may execute without a matching, unexpired, unrevoked authorization granted by an OWNER.
 */
export const AUTHORIZATION_KINDS = ['PAID_API_CALL', 'EXTERNAL_FALLBACK', 'PUBLIC_PUBLISH'] as const;
export type AuthorizationKind = (typeof AUTHORIZATION_KINDS)[number];

export interface AdminAuthorization {
  id: string;
  workspaceId: string;
  projectId: string;
  kind: AuthorizationKind;
  /** Upper bound in KRW for PAID_API_CALL (cumulative over the project). */
  maxAmountKrw?: number;
  /** For PUBLIC_PUBLISH: the approval binding hash this authorization is tied to. */
  bindingHash?: string;
  /** Identifies the exact decision even if a later approval produces the same binding hash. */
  approvalId?: string;
  approvedBy: string;
  approvedAt: string;
  expiresAt?: string;
  revokedAt?: string;
}

export function activeAuthorization(
  list: readonly AdminAuthorization[], kind: AuthorizationKind, projectId: string, now: Date,
): AdminAuthorization | undefined {
  return list.find((a) => a.kind === kind && a.projectId === projectId && !a.revokedAt
    && (!a.expiresAt || new Date(a.expiresAt) > now));
}
