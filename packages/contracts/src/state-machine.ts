import { DomainError } from './errors';

/** Project state machine (architecture §10.1 + ADR-0007 additions: FINAL_QA, PARTIALLY_PUBLISHED). */
export const PROJECT_STATES = [
  'DRAFT', 'VALIDATING', 'READY', 'GENERATING', 'QUALITY_CHECK', 'RENDERING', 'FINAL_QA', 'AD_COMPLIANCE',
  'REVIEW_REQUIRED', 'APPROVED', 'SCHEDULED', 'PUBLISHING', 'PUBLISHED', 'PARTIALLY_PUBLISHED',
  'BLOCKED_RIGHTS', 'BLOCKED_POLICY', 'BLOCKED_BUDGET', 'BLOCKED_CLAIM', 'BLOCKED_OFFER', 'BLOCKED_DESTINATION',
  'BLOCKED_UNSUPPORTED', 'FAILED', 'CANCEL_REQUESTED', 'CANCELED', 'SUBMIT_UNKNOWN', 'PUBLISH_UNKNOWN', 'RECONCILING',
] as const;
export type ProjectState = (typeof PROJECT_STATES)[number];
export type BlockedState = Extract<ProjectState, `BLOCKED_${string}`>;

const BLOCKED: ProjectState[] = ['BLOCKED_RIGHTS', 'BLOCKED_POLICY', 'BLOCKED_BUDGET', 'BLOCKED_CLAIM', 'BLOCKED_OFFER', 'BLOCKED_DESTINATION', 'BLOCKED_UNSUPPORTED'];
const RUN_FAIL: ProjectState[] = [...BLOCKED, 'FAILED', 'CANCEL_REQUESTED'];

const T: Record<ProjectState, ProjectState[]> = {
  DRAFT: ['VALIDATING', 'CANCELED'],
  VALIDATING: ['READY', ...BLOCKED, 'FAILED'],
  READY: ['GENERATING', ...RUN_FAIL],
  GENERATING: ['QUALITY_CHECK', 'SUBMIT_UNKNOWN', ...RUN_FAIL],
  QUALITY_CHECK: ['RENDERING', 'GENERATING', ...RUN_FAIL],
  RENDERING: ['FINAL_QA', ...RUN_FAIL],
  FINAL_QA: ['AD_COMPLIANCE', 'REVIEW_REQUIRED', ...RUN_FAIL],
  AD_COMPLIANCE: ['REVIEW_REQUIRED', ...RUN_FAIL],
  // Regeneration or any bound-input change sends an approved project back for review.
  REVIEW_REQUIRED: ['APPROVED', 'GENERATING', ...BLOCKED, 'FAILED', 'CANCELED'],
  APPROVED: ['SCHEDULED', 'REVIEW_REQUIRED', 'GENERATING', ...BLOCKED, 'CANCELED'],
  SCHEDULED: ['PUBLISHING', 'REVIEW_REQUIRED', 'APPROVED', ...BLOCKED, 'CANCELED'],
  PUBLISHING: ['SCHEDULED', 'PUBLISHED', 'PARTIALLY_PUBLISHED', 'PUBLISH_UNKNOWN', 'FAILED'],
  PUBLISHED: [],
  PARTIALLY_PUBLISHED: ['PUBLISHING', 'PUBLISHED'],
  // Blocked projects can be re-validated after the operator fixes the cause.
  BLOCKED_RIGHTS: ['VALIDATING', 'CANCELED'], BLOCKED_POLICY: ['VALIDATING', 'CANCELED'], BLOCKED_BUDGET: ['VALIDATING', 'CANCELED'],
  BLOCKED_CLAIM: ['VALIDATING', 'CANCELED'], BLOCKED_OFFER: ['VALIDATING', 'CANCELED'], BLOCKED_DESTINATION: ['VALIDATING', 'CANCELED'],
  BLOCKED_UNSUPPORTED: ['VALIDATING', 'CANCELED'],
  FAILED: ['VALIDATING', 'CANCELED'],
  CANCEL_REQUESTED: ['CANCELED', 'QUALITY_CHECK', 'REVIEW_REQUIRED'],
  CANCELED: [],
  SUBMIT_UNKNOWN: ['RECONCILING'],
  PUBLISH_UNKNOWN: ['RECONCILING'],
  RECONCILING: ['GENERATING', 'QUALITY_CHECK', 'PUBLISHED', 'PARTIALLY_PUBLISHED', 'FAILED'],
};

export const canTransition = (from: ProjectState, to: ProjectState): boolean => T[from].includes(to);
export function assertTransition(from: ProjectState, to: ProjectState): void {
  if (!canTransition(from, to)) throw new DomainError('INVALID_TRANSITION', `Illegal project transition ${from} -> ${to}`);
}
export const isBlocked = (s: ProjectState): s is BlockedState => s.startsWith('BLOCKED_');
export const isTerminal = (s: ProjectState): boolean => T[s].length === 0;
