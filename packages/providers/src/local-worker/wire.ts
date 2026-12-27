/**
 * Wire types of the Local Inference Worker (`services/local-inference/PROTOCOL.md` §2, `local-worker.schema.json`).
 * These mirror the JSON on the wire; nothing here is an internal domain type.
 */
import { CAPABILITIES, type Capability } from '@acs/contracts';

/** `capability` enum of `jobRequest` in local-worker.schema.json. */
export const WIRE_CAPABILITIES = [
  'AUDIO_DRIVEN_LIPSYNC', 'AUDIO_TO_VIDEO', 'BACKGROUND_PRESERVATION', 'CHARACTER_ANIMATION', 'CHARACTER_REPLACEMENT',
  'EMOTIONAL_TTS', 'FACE_EXPRESSION_TRANSFER', 'FIXED_VOICE', 'IMAGE_EDIT', 'IMAGE_GENERATE', 'IMAGE_TO_VIDEO',
  'MOTION_TRANSFER', 'MULTILINGUAL_TTS', 'PERFORMANCE_TRANSFER', 'POSE_CONDITIONING', 'QUALITY_CHECK', 'SCRIPT', 'STT',
  'TEXT_TO_VIDEO', 'TTS', 'VIDEO_EDIT', 'VOICE_CLONE', 'VOICE_DESIGN',
] as const;
export type WireCapability = (typeof WIRE_CAPABILITIES)[number];

const INTERNAL_TO_WIRE: Partial<Record<Capability, WireCapability>> = { CHARACTER_REPLACE: 'CHARACTER_REPLACEMENT' };
const WIRE_TO_INTERNAL: Partial<Record<WireCapability, Capability>> = { CHARACTER_REPLACEMENT: 'CHARACTER_REPLACE' };

export const isWireCapability = (v: unknown): v is WireCapability =>
  typeof v === 'string' && (WIRE_CAPABILITIES as readonly string[]).includes(v);

/**
 * Internal (or already-wire) capability name → wire name. Legacy `CHARACTER_REPLACE` becomes `CHARACTER_REPLACEMENT`.
 * Returns undefined for a name the wire schema does not know.
 */
export function toWireCapability(capability: string): WireCapability | undefined {
  const mapped = INTERNAL_TO_WIRE[capability as Capability] ?? capability;
  return isWireCapability(mapped) ? mapped : undefined;
}

/** Wire capability name → internal `Capability`, or undefined when the internal union has no such capability. */
export function fromWireCapability(capability: string): Capability | undefined {
  const mapped = WIRE_TO_INTERNAL[capability as WireCapability] ?? capability;
  return (CAPABILITIES as readonly string[]).includes(mapped) ? (mapped as Capability) : undefined;
}

export type WorkerSmokeStatus = 'NOT_RUN' | 'PASS' | 'FAIL';

export interface WorkerSupportedOutput {
  width?: number | null; height?: number | null; fps?: number | null;
  minDurationMs?: number | null; maxDurationMs?: number | null;
}

/** `Model` of PROTOCOL.md §2: one installed execution profile. */
export interface WorkerModel {
  profileKey: string;
  profileRevision: string;
  executionBackend: string;
  capabilities: string[];
  inputRoles: Record<string, string[]>;
  supportedOutputs: WorkerSupportedOutput[];
  modelDigest: string | null;
  smokeStatus: WorkerSmokeStatus;
  voiceProfileIds?: string[];
  voiceSettingsDigest?: string;
  enabled: boolean;
}

export type WorkerExecutionMode = 'LOCAL_ONLY' | 'HYBRID';

export interface WorkerJobInput { role: string; assetId: string; sha256: string }
export interface WorkerJobOutput { width?: number; height?: number; fps?: number; durationMs?: number }
/** The only keys the schema allows under `parameters`. */
export interface WorkerJobParameters {
  prompt?: string; negativePrompt?: string; language?: string; voiceProfileId?: string; motionCaption?: string; sampleEndMs?: number; seed?: number; requiredMarks?: string[]; forbiddenText?: string[];
}

/** `jobRequest` of local-worker.schema.json. */
export interface WorkerJobRequest {
  attemptId: string;
  idempotencyKey: string;
  profileKey: string;
  profileRevision: string;
  capability: WireCapability;
  requiredCapabilities: WireCapability[];
  executionMode: WorkerExecutionMode;
  manifestSha256: string;
  inputs: WorkerJobInput[];
  output: WorkerJobOutput;
  parameters: WorkerJobParameters;
}

export type WorkerJobState = 'QUEUED' | 'LOADING' | 'RUNNING' | 'CANCEL_REQUESTED' | 'CANCELLED' | 'SUCCEEDED' | 'FAILED' | 'SUBMIT_UNKNOWN';

export interface WorkerArtifact {
  role: string;
  /** `jobs/<workerJobId>/<role>.<ext>`, relative to the artifact directory. */
  objectKey: string;
  sha256: string;
  contentType: string;
  bytes: number;
}
export interface WorkerJobError { code: string; retryable: boolean; message: string }

/** `jobStatus` of local-worker.schema.json. */
export interface WorkerJobStatus {
  workerJobId: string;
  attemptId: string;
  status: WorkerJobState;
  progress: number;
  artifacts: WorkerArtifact[];
  error: WorkerJobError | null;
}

export interface WorkerReadiness {
  ready: boolean;
  protocolVersion: string;
  status: 'READY' | 'BUSY' | 'DRAINING' | 'UNHEALTHY';
  draining: boolean;
  slots: { max: number; busy: number; queued: number };
  checks: { assetPaths: boolean; disk: boolean; memory: boolean; metal: boolean };
  reasons: string[];
}

/** `resources` of local-worker.schema.json. */
export interface WorkerResources {
  unifiedMemoryBytes: number;
  processResidentBytes: number | null;
  mlxPeakBytes: number | null;
  swapBytes: number | null;
  memoryPressure: 'NORMAL' | 'WARN' | 'CRITICAL' | 'UNKNOWN';
  availableDiskBytes: number | null;
}

/** `worker` of local-worker.schema.json. */
export interface WorkerInfo {
  workerId: string;
  workerVersion: string;
  protocolVersion: string;
  platform: string;
  architecture: string;
  hardwareProfileId: string;
  device: string;
  executionBackends: string[];
  maxConcurrency: number;
  status: 'STARTING' | 'READY' | 'BUSY' | 'DRAINING' | 'UNHEALTHY' | 'OFFLINE';
  heartbeatAt: string;
  installedProfileKeys: string[];
  resources: WorkerResources;
}

/** `Metrics` of PROTOCOL.md §2 (extension route). Unknown values are null. */
export interface WorkerJobMetrics {
  queuedAt: string | null; startedAt: string | null; finishedAt: string | null;
  loadSec: number | null; inferenceSec: number | null;
  maxRssBytes: number | null; mlxPeakBytes: number | null; swapStartBytes: number | null; swapMaxBytes: number | null;
  memoryPressureMax: string | null;
  runner: Record<string, unknown> | null;
}

/** Error body of every non-2xx response. */
export interface WorkerErrorBody { error: { code: string; retryable: boolean; message: string; correlationId?: string } }

/** Asset IDs and worker job IDs (PROTOCOL.md §1). Anything else never reaches the filesystem or a URL path. */
export const SAFE_ID = /^[A-Za-z0-9_-]+$/;
export const SHA256_HEX = /^[0-9a-f]{64}$/;
/** `objectKey` pattern of `jobStatus.artifacts[]`. */
export const OBJECT_KEY = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)+$/;
