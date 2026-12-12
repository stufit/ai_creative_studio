import { TransientProviderError } from '@acs/contracts';

export interface LocalWorkerErrorInfo {
  /** Stable worker error code (`INVALID_ASSET`, `IDEMPOTENCY_CONFLICT`, …) or an adapter code when no body was available. */
  code: string;
  /** HTTP status, or 0 when the error was raised before/without a response. */
  status: number;
  retryable?: boolean;
  correlationId?: string;
  /** Seconds from `Retry-After`, when the worker sent one. */
  retryAfterSec?: number;
}

/**
 * Non-retryable failure: a contract error reported by the worker (422 codes, 409, 401/403/404) or a request the adapter
 * refused to send. The orchestrator must not retry the same request; it may route to another model.
 */
export class LocalWorkerError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryable: boolean;
  readonly correlationId?: string;
  readonly retryAfterSec?: number;
  constructor(message: string, info: LocalWorkerErrorInfo) {
    super(message);
    this.name = 'LocalWorkerError';
    this.code = info.code; this.status = info.status; this.retryable = info.retryable ?? false;
    this.correlationId = info.correlationId; this.retryAfterSec = info.retryAfterSec;
  }
}

/** 429 / 503 / other 5xx / worker unreachable before anything was sent. `instanceof TransientProviderError` holds. */
export class LocalWorkerTransientError extends TransientProviderError {
  readonly code: string;
  readonly status: number;
  readonly retryable = true;
  readonly correlationId?: string;
  readonly retryAfterSec?: number;
  constructor(message: string, info: LocalWorkerErrorInfo) {
    super(message);
    this.code = info.code; this.status = info.status;
    this.correlationId = info.correlationId; this.retryAfterSec = info.retryAfterSec;
  }
}
