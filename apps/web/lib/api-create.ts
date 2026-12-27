import { apiFetch } from './api';

/** Typed client for the "create" feature: W05 wizard (concepts) and W13 automation rules. */

export interface SupportMatrix {
  combos: { purpose: string; format: string }[];
  purposes: { purpose: string; formats: string[] }[];
  styles: string[];
  executionModes: string[];
  productRenderModes: string[];
  /** Code-defined ad recipes; APPROVED_GENERATIVE is offered only through one. */
  adRecipes?: AdRecipeOption[];
  durationSec: { min: number; max: number };
  conceptCount: number;
  features: { affiliateVideos: boolean; clientAd: boolean; [k: string]: unknown };
}

export interface AdRecipeOption {
  id: string; title: string; durationSec: number; language: string; productViews: string[]; claimTexts: string[];
  tts: string; voices: string[]; defaultVoice: string; sampleText?: string;
}

export interface ProductOption {
  productVersionId: string; productId: string; name: string; source: string; brandVersionId: string; rightsRecordId: string;
  usable: boolean; blockedReason: string | null;
  variants: { id: string; sku: string }[];
  claims: { id: string; text: string; variantIds: string[] | null }[];
  campaigns: { id: string; purpose: string; status: string }[];
}
export interface AssetOption { id: string; kind: string; rightsRecordId: string | null; usable: boolean }
export interface CreateOptions {
  products: ProductOption[]; destinations: { id: string; kind: string; verified: boolean }[];
  characters: AssetOption[]; motions: AssetOption[]; audio: AssetOption[];
  channels: { id: string; platform: string; displayName: string | null; enabled: boolean }[];
}

/** What the wizard sends; the server fills the rest of the v2.1 project request. */
export interface ConceptRequest {
  purpose: string; format: string; style: string; executionMode: string; durationSec: number; maxCostKrw: number; topic: string;
  optimizationGoal?: string; allowCloudFallback?: boolean;
  input: {
    productVersionId?: string; variantId?: string; claimIds?: string[]; campaignId?: string; destinationId?: string; productRenderMode?: string;
    adRecipeId?: string; voiceProfileId?: string; presenterType?: string;
    characterAssetId?: string; motionAssetId?: string; motionOperation?: string; audioAssetId?: string;
    /** ENTERTAINMENT × WHAT_IF: the script brief `topic-brief/v1` (validated by the server). */
    topicBrief?: Record<string, unknown>;
    keyframeSource?: 'LOCAL_FLUX' | 'MANUAL_UPLOAD';
  };
}

export interface ConceptScene { fromSec: number; toSec: number; label: string; purpose: string; product: boolean; locked: boolean; claimIds: string[] }
export interface Concept {
  id: string; groupId: string; position: number; purpose: string; format: string; style: string; state: 'DRAFT' | 'SELECTED' | 'ARCHIVED';
  selectedProjectId: string | null; automationRuleId: string | null; productVersionId: string | null; campaignId: string | null;
  script: { title: string; angle: string; hook: string; scenes: ConceptScene[]; notes: string[] };
  estimate: { conceptCostKrw: number; budgetReservedAtConcept: boolean; videoCostKrw: number | null; minutes: number; productScenes: number; maxCostKrw: number; executionMode: string };
  modelRef: string;
  request: { executionMode: string; durationSec: number; maxCostKrw: number; productRenderMode: string | null; topic: string; adRecipeId?: string | null; voiceProfileId?: string | null; topicBrief?: Record<string, unknown> | null; keyframeSource?: 'LOCAL_FLUX' | 'MANUAL_UPLOAD' | null };
  createdBy: string; createdAt: string; updatedAt: string;
}
export interface SelectResult { projectId: string; conceptDraftId: string; duplicate: boolean; state: string }

export type RuleStatus = 'ACTIVE' | 'PAUSED' | 'PENDING_AUTHORIZATION';
export interface PublishSlot { platform: string; time: string }
export interface AutomationRule {
  id: string; name: string; seriesId: string | null; purpose: string; format: string; style: string; executionMode: string;
  topic: string; durationSec: number; input: ConceptRequest['input'];
  schedule: { days: number[]; time: string; timezone: string }; dailyCap: number; monthlyCap: number; perVideoBudgetKrw: number;
  publishSlots: PublishSlot[]; channelIds: string[]; state: 'ACTIVE' | 'PAUSED'; status: RuleStatus; paidModels: boolean; version: number;
  lastRunAt: string | null; usage: { today: number; month: number } | null; createdBy: string; createdAt: string; updatedAt: string;
}
export interface RuleInput {
  name: string; purpose: string; format: string; style: string; executionMode: string; durationSec: number; topic: string; input: ConceptRequest['input'];
  perVideoBudgetKrw: number; dailyCap: number; monthlyCap: number; schedule: { days: number[]; time: string }; publishSlots: PublishSlot[]; channelIds: string[];
  version?: number;
}

const enc = encodeURIComponent;
export const createApi = {
  supportMatrix: (signal?: AbortSignal) => apiFetch<SupportMatrix>('/v1/support-matrix', { signal }),
  /** Products, destinations and dance assets. Thin source: switch to the catalog's /v1/products when it lands. */
  options: (signal?: AbortSignal) => apiFetch<CreateOptions>('/v1/concepts/options', { signal }),
  generate: (req: ConceptRequest) => apiFetch<{ groupId: string; drafts: Concept[] }>('/v1/concepts', { method: 'POST', body: req }),
  group: (groupId: string, signal?: AbortSignal) => apiFetch<{ drafts: Concept[] }>(`/v1/concepts?groupId=${enc(groupId)}`, { signal }),
  concepts: (q: { automationRuleId?: string; state?: string } = {}, signal?: AbortSignal) =>
    apiFetch<{ drafts: Concept[] }>(`/v1/concepts?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]).toString()}`, { signal }),
  select: (id: string) => apiFetch<SelectResult>(`/v1/concepts/${enc(id)}/select`, { method: 'POST' }),
  rules: {
    list: (signal?: AbortSignal) => apiFetch<{ rules: AutomationRule[] }>('/v1/automation-rules', { signal }),
    create: (r: RuleInput) => apiFetch<AutomationRule>('/v1/automation-rules', { method: 'POST', body: r }),
    update: (id: string, r: Partial<RuleInput>) => apiFetch<AutomationRule>(`/v1/automation-rules/${enc(id)}`, { method: 'PATCH', body: r }),
    pause: (id: string) => apiFetch<AutomationRule>(`/v1/automation-rules/${enc(id)}/pause`, { method: 'POST' }),
    resume: (id: string) => apiFetch<AutomationRule>(`/v1/automation-rules/${enc(id)}/resume`, { method: 'POST' }),
    run: (id: string, count = 1) => apiFetch<{ rule: AutomationRule; groups: { groupId: string; drafts: Concept[] }[] }>(`/v1/automation-rules/${enc(id)}/run`, { method: 'POST', body: { count } }),
  },
};

export const DAY_LABEL = ['일', '월', '화', '수', '목', '금', '토'];
export const RULE_STATUS_LABEL: Record<RuleStatus, string> = { ACTIVE: '활성', PAUSED: '일시정지', PENDING_AUTHORIZATION: '소유자 확인 대기' };
