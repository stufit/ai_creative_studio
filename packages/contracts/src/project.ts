import { z } from 'zod';
import {
  DURATION_SEC, EXECUTION_MODES, FORMATS, MOTION_OPERATIONS, OPTIMIZATION_GOALS, PRESENTER_TYPES,
  PRODUCT_RENDER_MODES, PURPOSES, STYLES, isCommercial,
} from './enums';
import { DomainError, type Issue } from './errors';
import { topicBriefSchema } from './topic-brief';

const id = z.string().min(1).max(128);

export const projectInputSchema = z.object({
  topic: z.string().min(1).max(2000),
  seriesId: id.optional(),
  characterIds: z.array(id).refine(unique, 'items must be unique').optional(),
  characterAssetId: id.optional(),
  motionAssetId: id.optional(),
  motionOperation: z.enum(MOTION_OPERATIONS).optional(),
  /** v2.1: licensed soundtrack. Checked by the rights gate like any other input asset. */
  audioAssetId: id.optional(),
  compositeBackgroundAssetId: id.optional(),
  compositeOcclusionAssetId: id.optional(),
  rightsRecordId: id.optional(),
  productId: id.optional(),
  productVersionId: id.optional(),
  variantId: id.optional(),
  brandVersionId: id.optional(),
  campaignId: id.optional(),
  claimIds: z.array(id).refine(unique, 'items must be unique').optional(),
  offerSnapshotId: id.optional(),
  affiliateLinkId: id.optional(),
  clientId: id.optional(),
  destinationId: id.optional(),
  presenterType: z.enum(PRESENTER_TYPES).optional(),
  productRenderMode: z.enum(PRODUCT_RENDER_MODES).optional(),
  /** v2.1: a code-defined ad recipe (fixed shots, lines and edit) for APPROVED_GENERATIVE ads; see packages/orchestrator/src/recipes. */
  adRecipeId: id.optional(),
  /** v2.1: narration voice of the TTS profile (e.g. a Supertonic voice style "F4"); used by recipe ads. */
  voiceProfileId: id.optional(),
  /** v2.1: script brief (topic-brief/v1) of an ENTERTAINMENT × WHAT_IF narrated explainer; required for, and only for, WHAT_IF. */
  topicBrief: topicBriefSchema.optional(),
  keyframeSource: z.enum(['LOCAL_FLUX', 'MANUAL_UPLOAD']).optional(),
}).strict();

function unique(a: string[]): boolean { return new Set(a).size === a.length; }

const COMMERCIAL_REQUIRED = ['productId', 'productVersionId', 'variantId', 'brandVersionId', 'campaignId',
  'claimIds', 'rightsRecordId', 'destinationId', 'productRenderMode'] as const;
const ENTERTAINMENT_FORBIDDEN = ['productId', 'productVersionId', 'variantId', 'brandVersionId', 'campaignId',
  'claimIds', 'offerSnapshotId', 'affiliateLinkId', 'clientId', 'destinationId', 'productRenderMode',
  'compositeBackgroundAssetId', 'compositeOcclusionAssetId', 'adRecipeId'] as const;

/**
 * v2.x project creation contract (2.1 adds audioAssetId, STATIC_MOTION, 5–60s). Mirrors project.schema.json including its allOf conditionals;
 * parity is enforced by packages/contracts/test/project-parity.test.ts.
 */
export const projectRequestSchema = z.object({
  schemaVersion: z.enum(['2.0', '2.1']),
  purpose: z.enum(PURPOSES),
  format: z.enum(FORMATS),
  style: z.enum(STYLES),
  executionMode: z.enum(EXECUTION_MODES),
  durationSec: z.number().int().min(DURATION_SEC.min).max(DURATION_SEC.max),
  aspectRatio: z.literal('9:16'),
  language: z.string().min(2),
  maxCostKrw: z.number().int().min(0),
  allowCloudFallback: z.boolean(),
  autoPublish: z.literal(false),
  optimizationGoal: z.enum(OPTIMIZATION_GOALS),
  variantCount: z.number().int().min(1).max(10),
  input: projectInputSchema,
}).strict().superRefine((p, ctx) => {
  const need = (field: string, why: string) => {
    if ((p.input as Record<string, unknown>)[field] === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['input', field], message: `required when ${why}` });
    }
  };
  const forbid = (field: string, why: string) => {
    if ((p.input as Record<string, unknown>)[field] !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['input', field], message: `not allowed when ${why}` });
    }
  };
  if (isCommercial(p.purpose)) COMMERCIAL_REQUIRED.forEach((f) => need(f, `purpose=${p.purpose}`));
  if (p.purpose === 'AFFILIATE') { need('offerSnapshotId', 'purpose=AFFILIATE'); need('affiliateLinkId', 'purpose=AFFILIATE'); }
  else forbid('affiliateLinkId', `purpose=${p.purpose}`);
  if (p.purpose === 'CLIENT_AD') need('clientId', 'purpose=CLIENT_AD');
  if (p.format === 'DANCE') ['characterAssetId', 'motionAssetId', 'motionOperation', 'rightsRecordId'].forEach((f) => need(f, 'format=DANCE'));
  if (p.format === 'UGC') need('presenterType', 'format=UGC');
  if (p.format === 'WHAT_IF') need('topicBrief', 'format=WHAT_IF');
  else forbid('topicBrief', `format=${p.format}`);
  if (p.format !== 'WHAT_IF' || p.purpose !== 'ENTERTAINMENT') forbid('keyframeSource', 'outside narrated explainers');
  if (p.input.keyframeSource === 'MANUAL_UPLOAD' && p.executionMode !== 'LOCAL_ONLY') {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['executionMode'], message: 'Flow uploads require LOCAL_ONLY' });
  }
  if (p.executionMode !== 'HYBRID' && p.allowCloudFallback) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['allowCloudFallback'], message: `must be false when executionMode=${p.executionMode}` });
  }
  if (p.purpose === 'ENTERTAINMENT') {
    ENTERTAINMENT_FORBIDDEN.forEach((f) => forbid(f, 'purpose=ENTERTAINMENT'));
    if (p.optimizationGoal !== 'RETENTION' && p.optimizationGoal !== 'REACH') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['optimizationGoal'], message: 'ENTERTAINMENT allows RETENTION or REACH only' });
    }
  }
});

export type ProjectRequest = z.infer<typeof projectRequestSchema>;
export type ProjectInput = z.infer<typeof projectInputSchema>;

export function zodIssues(error: z.ZodError): Issue[] {
  return error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
}

/** Parse or throw DomainError(VALIDATION → HTTP 422). */
export function parseProjectRequest(raw: unknown): ProjectRequest {
  const r = projectRequestSchema.safeParse(raw);
  if (!r.success) throw new DomainError('VALIDATION', 'Invalid project request', zodIssues(r.error));
  return r.data;
}
