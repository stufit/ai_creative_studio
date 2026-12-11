export type ErrorCode =
  | 'VALIDATION' | 'NOT_FOUND' | 'FORBIDDEN' | 'CONFLICT' | 'BUDGET' | 'DEPENDENCY'
  | 'EXTERNAL_CALL_BLOCKED' | 'APPROVAL_REQUIRED' | 'UNSUPPORTED' | 'INVALID_TRANSITION';

const HTTP: Record<ErrorCode, number> = {
  VALIDATION: 422, NOT_FOUND: 404, FORBIDDEN: 403, CONFLICT: 409, BUDGET: 429, DEPENDENCY: 503,
  EXTERNAL_CALL_BLOCKED: 409, APPROVAL_REQUIRED: 409, UNSUPPORTED: 422, INVALID_TRANSITION: 409,
};

export interface Issue { path: string; message: string }

export class DomainError extends Error {
  readonly httpStatus: number;
  constructor(readonly code: ErrorCode, message: string, readonly issues: Issue[] = [], readonly reason?: string) {
    super(message);
    this.name = 'DomainError';
    this.httpStatus = HTTP[code];
  }
}
export const isDomainError = (e: unknown): e is DomainError => e instanceof DomainError;
