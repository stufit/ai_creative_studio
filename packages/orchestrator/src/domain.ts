import type { AdminAuthorization, Platform, ProductCategory, ProjectRequest, ProjectState, Role, Storyboard } from '@acs/contracts';
import type { AdComplianceReport, ClaimRecord, Destination, Disclosure, Offer, RightsRecord } from '@acs/compliance';
import type { RouteDecision } from '@acs/providers';
import type { SceneVisualIssue } from '@acs/quality';
import type { CompositeManifest, EditSpec, RenderOutput } from '@acs/render';
import type { ExecutionPlan } from '@acs/workflows';
import type { FactVerdict, GrammarVerdict } from './explainer/facts';

export interface Actor { userId: string; workspaceId: string }
/** clientId scopes a CLIENT_REVIEWER to one client's projects (commerce design §6, A29). */
export interface Member { userId: string; workspaceId: string; role: Role; clientId?: string }
export interface Asset { id: string; workspaceId: string; kind: 'PRODUCT_IMAGE' | 'CHARACTER' | 'MOTION_VIDEO' | 'EVIDENCE' | 'AUDIO' | 'FLOW_KEYFRAME'; mime: string; sha256: string; bytes: Uint8Array; rightsId: string }
/**
 * A registered original product photo (own photo or licensed image, never a provider reference image or a derivative) and
 * the angle it was registered with. Used only as the edit source of APPROVED_GENERATIVE ad recipes; composites keep
 * using variant.assetIds (approved cutouts / licensed images).
 */
export interface ProductReferenceImage { assetId: string; angle: string }
export interface ProductVersion {
  id: string; workspaceId: string; productId: string; source: 'OWN' | 'CLIENT' | 'AFFILIATE'; name: string; category: ProductCategory;
  brandVersionId: string; rightsRecordId: string; variants: { id: string; sku: string; assetIds: string[]; referenceImages?: ProductReferenceImage[] }[]; attributes: Record<string, string>;
}
export interface BrandVersion { id: string; workspaceId: string; brandId: string; versionNo: number; name: string }
export interface Campaign { id: string; workspaceId: string; productVersionId: string; brandVersionId: string; purpose: string; clientId: string | null; budgetKrw: number; status: 'ACTIVE' | 'PAUSED' | 'ENDED' }
/** TIKTOK/OTHER are manual platforms: a person uploads the approved file and registers the link (platform web §2.3). */
export type ChannelPlatform = Platform;
export interface Channel { id: string; workspaceId: string; platform: ChannelPlatform; enabled: boolean; publishMode?: 'API' | 'MANUAL'; displayName?: string }
export type RenderCause = 'INITIAL' | 'AUTO_REGEN' | 'HUMAN_FEEDBACK' | 'CAPTION';
/** Library metadata of a project (platform web §8.1). EXTERNAL = a video made elsewhere, recorded only; it never runs. */
export interface ProjectMeta {
  origin?: 'SYSTEM' | 'EXTERNAL'; title?: string; conceptDraftId?: string; automationRuleId?: string; archivedAt?: string;
  external?: { url?: string; thumbnailUrl?: string; publishedAt?: string; note?: string };
}

export interface MediaRef { uri: string; sha256: string; modelKey?: string; jobId?: string }
export interface FlowKeyframe {
  assetId: string; sha256: string; mime: string; rightsId: string; sourceRef: string; filename: string | null; reusedFromProjectId?: string;
}
export interface SceneState {
  flowKeyframe?: FlowKeyframe;
  sceneId: string; generationNo: number; keyframe?: MediaRef; media?: MediaRef; audio?: MediaRef; composite?: CompositeManifest;
  /** Generated product-free backdrop of a LOCKED_COMPOSITE scene (the product itself is always the registered original). */
  background?: MediaRef;
  qa?: { passed: boolean; score: number | null; hardFails: string[] };
  /**
   * Human scene feedback (docs/HUMAN_SCENE_FEEDBACK.md HF-03): the reviewer's own words for the NEXT generation of this
   * scene only, passed to the provider in the separate `human_direction` option slot (never merged into the prompt).
   * Cleared when the automatic QA retry resets the scene (HF-10: never re-injected into the automatic loop).
   */
  humanDirection?: string;
  qaRetryIssues?: SceneVisualIssue[];
  /** Recipe ads: per-shot media of this scene (keyframe, product check of the keyframe, clip, clip QA). */
  shots?: Record<string, RecipeShotState>;
  /** Recipe ads: the TTS round trip of this scene's line (STT of the take; only the error rate is kept, never the text). */
  lineCheck?: { seed: number; cer: number; passed: boolean };
  /** Explainers: length of the accepted narration take (from the STT round trip), used to re-time the scenes. */
  takeMs?: number;
  /** Explainers: the deterministic keyframe check of the scene's keyframe (brand / forbidden text). */
  keyframeCheck?: { seed?: number; passed: boolean; codes: string[]; modelKey?: string; subjectModelKey?: string };
  /** Explainers: profile of the last deterministic check that answered for this scene. */
  checkModelKey?: string;
  /** Model of the last picture subject check (vision QA). */
  subjectModelKey?: string;
  /**
   * Explainers: the clip of this beat failed its check after the project's retry batch, so the beat shows its keyframe
   * with a Ken Burns move instead. Kept as a record (codes of the last clip, its hash) and shown on the review screen.
   */
  fallback?: { kind: 'KEN_BURNS'; codes: string[]; clipSha256: string; generationNo: number };
}
export interface RecipeShotState {
  keyframe?: MediaRef;
  keyframeCheck?: { seed: number; passed: boolean; codes: string[]; referenceAssetId: string; referenceSha256: string; modelKey?: string };
  media?: MediaRef;
  /** modelKey: the deterministic check that gated; hookStory: Qwen's logged note (never a gate, null when unavailable). */
  qa?: { passed: boolean; score: number | null; hardFails: string[]; modelKey?: string; hookStory?: number | null };
}
export interface ExplainerLineCheck {
  seed: number;
  modelKey: string;
  lines: { sceneId: string; fact: FactVerdict; grammar: GrammarVerdict; discarded?: true }[];
}
export interface ProjectRecord {
  id: string; workspaceId: string; createdBy: string; request: ProjectRequest; state: ProjectState; stateReasons: string[]; version: number;
  plan?: ExecutionPlan; snapshot?: unknown; snapshotHash?: string; storyboard?: Storyboard; scenes: Record<string, SceneState>;
  disclosures: Disclosure[]; caption: string; renderId?: string; completedReview?: CompletedReview; approvedRenderId?: string; compliance?: AdComplianceReport;
  finalQa?: { technical: string[]; score: number | null; passed: boolean }; routeAudit: RouteDecision[]; qaRetries: number;
  /** Raw SCRIPT output awaiting validation by the storyboard node. */
  draftScript?: unknown;
  /** Narrated explainers: hash of the brief and the script attempts (seed + failure codes only, never model text). */
  explainer?: {
    flowCompletedVersions?: number[];
    /** Node selected by an explicit operator resume, kept while the normal gates run again. */
    resumeNode?: string;
    briefHash?: string; script?: { seed: number; codes: string[] }[];
    /** Claim judge before the script (null verdicts: the gate could not run because a beat has no excerpt). */
    factCheck?: { ran: boolean; modelKey?: string; claims: { sceneId: string; verdict: string | null }[] };
    /** Line judge per script answer: per line its fact and grammar verdicts. */
    lineChecks?: ExplainerLineCheck[];
    /** The displayed and spoken opener is on the storyboard; this records only the selection outcome. */
    opening?: 'APPROVED' | 'ACCEPTED' | 'LENGTH' | 'FORM' | 'REJECTED' | 'CHECK_UNAVAILABLE';
    /** Style codes (copied hint, repeated shot) still on lines after the one repair: used as they are, shown on review. */
    styleNotes?: string[];
  };
  /** Why the next render is made (set by regenerate / feedback / caption; consumed by the render node). */
  nextRenderCause?: RenderCause;
  createdAt: string; updatedAt: string;
}
export interface ProjectRecord extends ProjectMeta {}
export type AttemptState = 'SUBMITTING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'SUBMIT_UNKNOWN' | 'NOT_ACCEPTED';
export interface GenerationAttempt {
  id: string; jobId: string; attemptNo: number; modelKey: string; provider: string; location: 'LOCAL' | 'CLOUD'; externalId?: string; state: AttemptState; reservedKrw: number; error?: string;
  /** When the provider accepted the task. The poll deadline counts from here, also after a resume in another process. */
  submittedAt?: string;
}
export interface GenerationJob { id: string; workspaceId: string; projectId: string; sceneId: string | null; nodeKey: string; capability: string; logicalKey: string; inputHash: string; state: 'PENDING' | 'SUCCEEDED' | 'FAILED'; artifact?: { uri: string; sha256: string; json?: unknown; durationMs?: number; modelKey: string } }
export interface LedgerEntry { eventKey: string; workspaceId: string; projectId: string; attemptId: string | null; type: 'RESERVE' | 'SETTLE' | 'RELEASE'; amountKrw: number; providerMicrosUsd: number | null; fxUsdKrw: number; at: string }
export interface RenderRecord { id: string; projectId: string; version: number; output: RenderOutput; editSpec: EditSpec; cause?: RenderCause; parentRenderId?: string; createdAt?: string }
export interface CompletedReview { id: string; renderId: string; reviewVersion: string; bindingHash: string; reviewerId: string; completedAt: string }
export interface Approval { id: string; projectId: string; renderId: string; kind: 'ADMIN' | 'CLIENT'; reviewerId: string; bindingHash: string; channelIds: string[]; approvedAt: string; revokedAt?: string; revokeReason?: string }
export interface PublishJob { id: string; projectId: string; renderId: string; channelId: string; approvalId: string; authorizationId: string; bindingHash: string; publishedAt?: string; idempotencyKey: string; state: 'PENDING' | 'PUBLISHED' | 'FAILED' | 'UNKNOWN'; externalPostId?: string; error?: string }
/**
 * Customer review link (commerce design §5, §10). Only the SHA-256 of the token is kept; the token itself is shown once.
 * The link is bound to one render: a re-render supersedes it and needs a new link and a new customer decision (A22).
 */
export interface ClientReviewLink {
  id: string; workspaceId: string; projectId: string; renderId: string; tokenHash: string; clientLabel: string;
  createdBy: string; createdAt: string; expiresAt: string; revokedAt?: string;
}
export interface ClientReviewDecision {
  id: string; workspaceId: string; projectId: string; renderId: string; linkId: string; revisionNo: number;
  decision: 'APPROVED' | 'CHANGES_REQUESTED'; reviewerName: string; feedback: string; bindingHash: string; approvalId?: string; at: string;
}
export interface AuditEvent { workspaceId: string; actorId: string; action: string; entityId: string; at: string; data?: unknown }
export interface OutboxEvent { id: string; type: 'project.advance'; workspaceId: string; projectId: string; publishedAt?: string }

/**
 * Phase-1 persistence: process-local maps behind the same shapes as packages/db (ADR-0008).
 * Workspace isolation is enforced by scoped(): a row from another workspace is indistinguishable from a missing row.
 */
export class InMemoryStore {
  members: Member[] = [];
  rights = new Map<string, RightsRecord>();
  assets = new Map<string, Asset>();
  productVersions = new Map<string, ProductVersion>();
  brandVersions = new Map<string, BrandVersion>();
  claims: (ClaimRecord & { workspaceId: string })[] = [];
  campaigns = new Map<string, Campaign>();
  destinations = new Map<string, Destination>();
  offers = new Map<string, Offer>();
  channels = new Map<string, Channel>();
  projects = new Map<string, ProjectRecord>();
  jobs = new Map<string, GenerationJob>();
  attempts: GenerationAttempt[] = [];
  ledger: LedgerEntry[] = [];
  renders = new Map<string, RenderRecord>();
  approvals: Approval[] = [];
  authorizations: AdminAuthorization[] = [];
  publishJobs: PublishJob[] = [];
  audit: AuditEvent[] = [];
  outbox: OutboxEvent[] = [];
  idempotency = new Map<string, string>();
  clientReviewLinks: ClientReviewLink[] = [];
  clientReviews: ClientReviewDecision[] = [];

  scoped<T extends { workspaceId: string }>(map: Map<string, T>, workspaceId: string, id: string | undefined): T | undefined {
    const row = id === undefined ? undefined : map.get(id);
    return row && row.workspaceId === workspaceId ? row : undefined;
  }
  role(actor: Actor): Role | undefined {
    return this.member(actor)?.role;
  }
  member(actor: Actor): Member | undefined {
    return this.members.find((m) => m.userId === actor.userId && m.workspaceId === actor.workspaceId);
  }
}
