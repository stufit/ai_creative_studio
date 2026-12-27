import {
  type Billing, type Capability, type CostEstimate, type ExecutionLocation, type GenerateRequest, type GenerationProvider,
  type MoneyMicros, type ProviderArtifact, type ProviderTask, SubmitUnknownError, type TaskState, TransientProviderError,
  hashJson, sha256Hex,
} from '@acs/contracts';
import type { ModelEntry } from '../registry';
import { mockExplainerFill, mockStoryboard } from './mock-scripts';

export interface MockProviderOptions {
  key: string;
  location: ExecutionLocation;
  billing: Billing;
  capabilities: Capability[];
  /** Simulated price. Mock never charges anything; this only exercises budget/authorization logic. */
  usdMicrosPerCall?: number;
  usdMicrosPerSecond?: number;
}

type Failure = 'TRANSIENT' | 'UNKNOWN' | 'FAILED';
const MIME: Partial<Record<Capability, string>> = {
  SCRIPT: 'application/json', QUALITY_CHECK: 'application/json', IMAGE_GENERATE: 'image/png', IMAGE_EDIT: 'image/png',
  TTS: 'audio/wav', STT: 'application/json',
};

/**
 * Deterministic in-process provider. Makes no network calls and produces placeholder bytes,
 * not real media. Supports failure injection for retry / SUBMIT_UNKNOWN / QA scenarios.
 */
export class MockProvider implements GenerationProvider {
  readonly key: string;
  readonly location: ExecutionLocation;
  readonly billing: Billing;
  /** Every accepted or attempted submit, in order. Tests assert on this to prove "no paid call happened". */
  readonly submits: GenerateRequest[] = [];
  private readonly tasks = new Map<string, { req: GenerateRequest; polls: number; state: TaskState }>();
  private readonly failures: { capability?: Capability; kind: Failure }[] = [];
  private readonly blobs = new Map<string, Uint8Array>();
  /** Override QUALITY_CHECK output per scene, e.g. to force a QA failure. */
  qualityOverride?: (req: GenerateRequest) => Record<string, unknown> | undefined;
  /** STT transcript per request (default: an empty transcript). */
  sttOverride?: (req: GenerateRequest) => Record<string, unknown> | undefined;
  private readonly spoken = new Map<string, string>();
  /** Replaces the mock storyboard (e.g. a fill-only draft as a local script model would return it). */
  scriptOverride?: (req: GenerateRequest) => unknown;
  /** Override the explainer judges. scriptOverride never sees them. */
  judgeOverride?: (req: GenerateRequest) => unknown;
  private seq = 0;

  constructor(private readonly opts: MockProviderOptions) {
    this.key = opts.key; this.location = opts.location; this.billing = opts.billing;
  }

  failNext(kind: Failure, capability?: Capability, times = 1): void {
    for (let i = 0; i < times; i++) this.failures.push({ capability, kind });
  }
  submitCount(capability?: Capability): number {
    return this.submits.filter((s) => !capability || s.capability === capability).length;
  }
  readBlob(uri: string): Uint8Array | undefined { return this.blobs.get(uri); }

  async capabilities(): Promise<Capability[]> { return [...this.opts.capabilities]; }

  async estimateCost(req: GenerateRequest): Promise<CostEstimate> {
    const micros = (this.opts.usdMicrosPerCall ?? 0) + (this.opts.usdMicrosPerSecond ?? 0) * (req.durationSec ?? 0);
    return { currency: 'USD', upperBoundMicros: micros, priceVersion: 'mock-1' };
  }

  async submit(req: GenerateRequest): Promise<ProviderTask> {
    if (!this.opts.capabilities.includes(req.capability)) throw new Error(`${this.key} does not support ${req.capability}`);
    this.submits.push(req);
    const idx = this.failures.findIndex((f) => !f.capability || f.capability === req.capability);
    const failure = idx >= 0 ? this.failures.splice(idx, 1)[0]!.kind : undefined;
    if (failure === 'TRANSIENT') throw new TransientProviderError('mock 503');
    if (failure === 'UNKNOWN') throw new SubmitUnknownError('mock timeout after send');
    const externalId = `${this.key}-${++this.seq}`;
    this.tasks.set(externalId, { req, polls: 0, state: failure === 'FAILED' ? 'FAILED' : 'QUEUED' });
    return { externalId, state: 'QUEUED' };
  }

  async status(task: ProviderTask): Promise<TaskState> {
    const t = this.tasks.get(task.externalId);
    if (!t) return 'UNKNOWN';
    if (t.state === 'FAILED' || t.state === 'CANCELED') return t.state;
    t.polls += 1;
    t.state = t.polls >= 2 ? 'SUCCEEDED' : 'RUNNING';
    return t.state;
  }

  async result(task: ProviderTask): Promise<{ artifacts: ProviderArtifact[]; actualCost?: MoneyMicros }> {
    const t = this.tasks.get(task.externalId);
    if (!t || t.state !== 'SUCCEEDED') throw new Error(`result() before success for ${task.externalId}`);
    const { req } = t;
    const est = await this.estimateCost(req);
    const actualCost: MoneyMicros = { currency: 'USD', micros: est.upperBoundMicros };
    const inputHash = hashJson({ c: req.capability, m: req.modelKey, i: req.inputAssetIds, p: req.prompt, o: req.options, s: req.seed, a: req.attemptId });
    let json: unknown;
    const judge = ['factJudge', 'lineJudge', 'lineEvidence', 'spokenReview', 'storyJudge', 'repetitionJudge', 'endingJudge', 'openingDraft', 'openingJudge'].some((key) => req.options[key] !== undefined);
    if (req.capability === 'SCRIPT') json = (judge ? this.judgeOverride?.(req) : this.scriptOverride?.(req)) ?? mockScript(req.options);
    if (req.capability === 'QUALITY_CHECK') json = this.qualityOverride?.(req) ?? { hardFails: [], rubric: defaultRubric(req.options) };
    // STT hears back exactly what this provider's own TTS spoke (by the audio's hash); anything else is silence.
    if (req.capability === 'STT') json = this.sttOverride?.(req) ?? { text: this.spoken.get(req.inputAssetIds[0] ?? '') ?? '' };
    const bytes = new TextEncoder().encode(json ? JSON.stringify(json) : `MOCK-${req.capability}-${inputHash}`);
    if (req.capability === 'TTS' && req.prompt) this.spoken.set(sha256Hex(bytes), req.prompt);
    const uri = `mock://${this.key}/${req.capability}/${inputHash.slice(0, 24)}`;
    this.blobs.set(uri, bytes);
    return {
      actualCost,
      artifacts: [{
        uri, mime: MIME[req.capability] ?? 'video/mp4', sha256: sha256Hex(bytes), bytes: bytes.length, json,
        durationMs: req.durationSec ? Math.round(req.durationSec * 1000) : undefined,
      }],
    };
  }

  async cancel(task: ProviderTask): Promise<void> {
    const t = this.tasks.get(task.externalId);
    if (t && t.state !== 'SUCCEEDED') t.state = 'CANCELED';
  }
}

function defaultRubric(options: Record<string, unknown>): Record<string, number> {
  return options.rubric === 'AD'
    ? { productAccuracy: 5, claimDisclosure: 5, hookStory: 5, mediaQuality: 5, cta: 5 }
    : { motionSimilarity: 4, character: 5, anatomy: 4, temporal: 4, fun: 4 };
}

/** Mock SCRIPT answer: explainer judges (all supported / OK), an explainer fill, or a storyboard. */
function mockScript(o: Record<string, unknown>): unknown {
  if (Array.isArray(o.factJudge)) return { claims: (o.factJudge as string[]).map((id) => ({ id, verdict: 'SUPPORTED' })) };
  if (Array.isArray(o.lineEvidence)) return { claims: (o.lineEvidence as string[]).map((id) => ({ id, verdict: 'SUPPORTED' })) };
  if (Array.isArray(o.lineJudge)) return { lines: (o.lineJudge as string[]).map((id) => ({ id, fact: 'SUPPORTED', grammar: 'OK' })) };
  if (Array.isArray(o.storyJudge)) return { issues: [] };
  if (Array.isArray(o.repetitionJudge)) return { issues: (o.repetitionJudge as string[]).map((id) => ({ id, codes: ['STORY_REPEATED_POINT'] })) };
  if (typeof o.endingJudge === 'string') return { result: 'DOES_NOT_ANSWER' };
  if (typeof o.openingDraft === 'string') return { candidates: [] };
  if (typeof o.openingJudge === 'string') return { verdicts: (o.openingCandidateIds as number[]).map((id) => ({ id, result: 'NO_VISIBLE_CLUE' })) };
  if (Array.isArray(o.spokenReview)) return { lines: (o.spokenReview as string[]).map((id) => ({ id, grammar: 'OK' })) };
  if (Array.isArray(o.explainerBeats)) return mockExplainerFill(o.explainerBeats as any, typeof o.explainerSubject === 'string' ? o.explainerSubject : undefined);
  return mockStoryboard(o as any);
}

const ALL_MEDIA: Capability[] = ['SCRIPT', 'IMAGE_GENERATE', 'IMAGE_EDIT', 'IMAGE_TO_VIDEO', 'MOTION_TRANSFER', 'CHARACTER_REPLACE', 'TTS', 'STT', 'QUALITY_CHECK'];

/** Registry rows for mock models. Injected only when mock providers are explicitly allowed (dev/test). */
export function mockRegistryEntries(now: Date, opts: { includePaidCloud?: boolean } = {}): ModelEntry[] {
  const base = {
    enabled: true, verifiedAccountAccess: true, benchmarkPassed: true, requiresSmokeTest: false,
    requiresLicenseReview: false, priceCheckedAt: now.toISOString(), isMock: true,
  };
  const entries: ModelEntry[] = [
    { ...base, key: 'mock.local', provider: 'mock-local', capabilities: ALL_MEDIA, location: 'LOCAL', billing: 'FREE', prices: [] },
    { ...base, key: 'mock.cloud', provider: 'mock-cloud', capabilities: ALL_MEDIA, location: 'CLOUD', billing: 'FREE', prices: [] },
  ];
  if (opts.includePaidCloud) {
    entries.push({
      ...base, key: 'mock.cloud.paid', provider: 'mock-cloud-paid', capabilities: ALL_MEDIA, location: 'CLOUD', billing: 'PAID',
      prices: [{ unit: 'output_second', priceUsd: 0.1, source: 'mock' }, { unit: 'call', priceUsd: 0.01, source: 'mock' }],
    });
  }
  return entries;
}

export function createMockProviders(opts: { includePaidCloud?: boolean } = {}): Record<string, MockProvider> {
  const p: Record<string, MockProvider> = {
    'mock-local': new MockProvider({ key: 'mock-local', location: 'LOCAL', billing: 'FREE', capabilities: ALL_MEDIA }),
    'mock-cloud': new MockProvider({ key: 'mock-cloud', location: 'CLOUD', billing: 'FREE', capabilities: ALL_MEDIA }),
  };
  if (opts.includePaidCloud) {
    p['mock-cloud-paid'] = new MockProvider({
      key: 'mock-cloud-paid', location: 'CLOUD', billing: 'PAID', capabilities: ALL_MEDIA,
      usdMicrosPerCall: 10_000, usdMicrosPerSecond: 100_000,
    });
  }
  return p;
}
