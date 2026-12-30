/** Response shapes of apps/api (keep in sync with apps/api/src/views.ts and the auth controller). */

export type Role = 'OWNER' | 'OPERATOR' | 'CLIENT_REVIEWER' | 'VIEWER';

export interface Me {
  user: { id: string; email: string | null; displayName: string };
  workspace: { id: string; role: Role | null; clientId: string | null };
  workspaces: { workspaceId: string; role: Role; clientId: string | null }[];
}

export interface Health { status: string; phase?: number; store?: string; paidProviders?: boolean; publishing?: boolean }

export interface ProjectSummary {
  id: string; state: string; stateReasons: string[]; version: number; purpose: string; format: string; style: string;
  executionMode: string; durationSec: number; maxCostKrw: number; topic: string; title: string | null; clientId: string | null;
  renderId: string | null; approvedRenderId: string | null; createdAt: string; updatedAt: string;
}

export interface FlowKeyframeRegistration {
  assetId: string; sha256: string; mime: string; rightsId: string; sourceRef: string; filename: string | null; reusedFromProjectId?: string;
}
export interface FlowKeyframeProgress { waiting: boolean; registered: number; total: number }
export interface FlowKeyframeScene {
  sceneId: string; imagePrompt: string; registration: FlowKeyframeRegistration | null;
  check: { passed: boolean; codes: string[] } | null;
}
export interface ProjectDetail {
  flowKeyframes?: { model: string; progress: FlowKeyframeProgress | null; scenes: FlowKeyframeScene[] } | null;
  id: string; state: string; stateReasons: string[]; version: number; purpose: string; format: string; executionMode: string;
  renderId: string | null; approvedRenderId: string | null;
  nodes: { key: string; status: string; detail?: string }[];
  scenes: { sceneId: string; generationNo: number; qa: { passed: boolean; score: number | null; hardFails: string[] } | null; model: string | null }[];
  disclosures: { code: string; text: string; policyVersion: string }[];
  compliance: { policyVersion: string; hardFailCodes: string[]; passed: boolean } | null;
  finalQa: { technical: string[]; score: number | null; passed: boolean } | null;
  summary: ProjectSummary;
  request: Record<string, unknown> & { input?: { voiceProfileId?: string; topicBrief?: { inboxBriefId?: string } } };
  caption: string;
  storyboard: {
    title: string; durationMs: number;
    scenes: { sceneId: string; startMs: number; durationMs: number; purpose: string; renderStrategy: string; visualDescription: string; dialogue: string; onScreenText: string; fictionalDepiction: boolean; claimIds: string[]; productAssetIds: string[] }[];
  } | null;
}

export interface ProjectCosts { maxCostKrw: number; committedKrw: number; settledKrw: number; entries: number }

export interface ClientReviewLinkCreated { id: string; token: string; path: string; renderId: string; clientLabel: string; expiresAt: string }

export interface ClientReviewView {
  link: { clientLabel: string; expiresAt: string; renderId: string };
  superseded: boolean;
  project: { title: string; purpose: string; format: string; durationSec: number; state: string; caption: string };
  render: { sha256: string; probe: unknown; mock: boolean } | null;
  product: { name: string; sku: string | null; attributes: Record<string, string>; assets: { assetId: string; mime: string; sha256: string }[] } | null;
  brand: { name: string } | null;
  claims: { text: string; status: string }[];
  disclosures: { code: string; text: string }[];
  destination: { kind: string; verified: boolean } | null;
  compliance: { passed: boolean; hardFailCodes: string[] } | null;
  scenes: {
    sceneId: string; purpose: string; renderStrategy: string; startMs: number; durationMs: number; visualDescription: string; onScreenText: string;
    fictionalDepiction: boolean; original: { assetId: string; mime: string; sha256: string } | null;
    composite: { sourceMatchesOriginal: boolean; sourceSha256: string } | null; resultMock: boolean | null;
  }[];
  decisions: { revisionNo: number; decision: 'APPROVED' | 'CHANGES_REQUESTED'; reviewerName: string; feedback: string; at: string; current: boolean }[];
}

export interface ApiIssue { path: string; message: string }
