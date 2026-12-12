/**
 * Provider Adapter contract (architecture §8.2, ADR-0005).
 * Every AI model — local or cloud, free or paid — is reached only through GenerationProvider.
 */
export const CAPABILITIES = ['MOTION_TRANSFER', 'CHARACTER_REPLACE', 'IMAGE_TO_VIDEO', 'IMAGE_GENERATE', 'IMAGE_EDIT',
  'SCRIPT', 'TTS', 'STT', 'QUALITY_CHECK', 'PERFORMANCE_TRANSFER', 'AUDIO_DRIVEN_LIPSYNC', 'VIDEO_EDIT',
  'TEXT_TO_VIDEO', 'AUDIO_TO_VIDEO'] as const;
export type Capability = (typeof CAPABILITIES)[number];

export type TaskState = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN' | 'CANCELED';

/** Where inference runs. LOCAL_ONLY projects may only use LOCAL providers. */
export type ExecutionLocation = 'LOCAL' | 'CLOUD';
/** FREE = no external charge (local compute or mock). PAID requires an admin authorization. */
export type Billing = 'FREE' | 'PAID';

/** Money is always integer micro-units of a currency (1 USD = 1_000_000 micros) so sub-cent prices stay exact. */
export interface MoneyMicros { currency: 'USD' | 'KRW'; micros: number }

export interface GenerateRequest {
  jobId: string;
  attemptId: string;
  workspaceId: string;
  capability: Capability;
  modelKey: string;
  inputAssetIds: string[];
  prompt?: string;
  durationSec?: number;
  width?: number;
  height?: number;
  seed?: number;
  /** Validated per-model options. Never an arbitrary graph or command (architecture §8.2). */
  options: Record<string, unknown>;
}

export interface ProviderTask { externalId: string; state: TaskState }

export interface ProviderArtifact {
  uri: string;
  mime: string;
  sha256?: string;
  bytes?: number;
  durationMs?: number;
  /** Structured payload for non-media capabilities (SCRIPT, QUALITY_CHECK). */
  json?: unknown;
}

export interface CostEstimate { currency: 'USD' | 'KRW'; upperBoundMicros: number; priceVersion: string }

export interface GenerationProvider {
  /** Provider key; matches model registry `provider`. */
  readonly key: string;
  readonly location: ExecutionLocation;
  readonly billing: Billing;
  capabilities(): Promise<Capability[]>;
  estimateCost(req: GenerateRequest): Promise<CostEstimate>;
  submit(req: GenerateRequest): Promise<ProviderTask>;
  status(task: ProviderTask): Promise<TaskState>;
  result(task: ProviderTask): Promise<{ artifacts: ProviderArtifact[]; actualCost?: MoneyMicros }>;
  cancel?(task: ProviderTask): Promise<void>;
}

/** Thrown by submit() when it is unknown whether the provider accepted the job (architecture §7.1). */
export class SubmitUnknownError extends Error {
  constructor(message = 'Submission outcome unknown; do not resubmit automatically') {
    super(message);
    this.name = 'SubmitUnknownError';
  }
}
/** Transient failure that may be retried with backoff (429/5xx/network before acceptance). */
export class TransientProviderError extends Error {
  constructor(message: string) { super(message); this.name = 'TransientProviderError'; }
}

/** Commerce adapter (commerce design §7). MANUAL is the only implementation in Phase 1. */
export type CommerceCapability = 'PRODUCT_LOOKUP' | 'LINK_CREATE' | 'OFFER_REFRESH' | 'REPORT_IMPORT' | 'REPORT_FETCH';
export interface CommerceProvider {
  key: string;
  capabilities(accountId: string): Promise<CommerceCapability[]>;
  getProduct?(input: { accountId: string; externalProductId: string }): Promise<unknown>;
  createLink?(input: { accountId: string; externalProductId: string; attributionKey?: string }): Promise<unknown>;
  refreshOffer?(input: { accountId: string; externalProductId: string }): Promise<unknown>;
  getReport?(input: { accountId: string; from: string; to: string; cursor?: string }): Promise<unknown>;
}
