import { z } from 'zod';
import { AUDIO_STRATEGIES, DURATION_SEC, RENDER_STRATEGIES, SCENE_PURPOSES } from './enums';
import { DomainError, type Issue } from './errors';
import { zodIssues } from './project';

const id = z.string().min(1).max(128);
const uniq = (a: string[]) => new Set(a).size === a.length;

export const OPTICS_DIAGRAMS = ['WATER_DROP_RAY_V1', 'WATER_DROP_DISPERSION_V1'] as const;
export type OpticsDiagram = (typeof OPTICS_DIAGRAMS)[number];

export const sceneSchema = z.object({
  sceneId: z.string().min(1),
  startMs: z.number().int().min(0),
  durationMs: z.number().int().min(1000).max(10000),
  purpose: z.enum(SCENE_PURPOSES),
  characterIds: z.array(z.string()),
  visualDescription: z.string(),
  dialogue: z.string(),
  imagePrompt: z.string(),
  videoPrompt: z.string(),
  opticsDiagram: z.enum(OPTICS_DIAGRAMS).optional(),
  camera: z.string().optional(),
  motion: z.string().optional(),
  productAssetIds: z.array(id).refine(uniq, 'items must be unique'),
  claimIds: z.array(id).refine(uniq, 'items must be unique'),
  renderStrategy: z.enum(RENDER_STRATEGIES),
  onScreenText: z.string(),
  fictionalDepiction: z.boolean(),
  audioStrategy: z.enum(AUDIO_STRATEGIES),
}).strict();

export const storyboardSchema = z.object({
  schemaVersion: z.literal('2.0'),
  title: z.string().min(1),
  durationMs: z.number().int().min(DURATION_SEC.min * 1000).max(DURATION_SEC.max * 1000),
  scenes: z.array(sceneSchema).min(1).max(20),
}).strict();

export type Scene = z.infer<typeof sceneSchema>;
export type Storyboard = z.infer<typeof storyboardSchema>;

export interface StoryboardContext {
  durationSec: number;
  /** claim IDs the project is allowed to use (project.input.claimIds). */
  allowedClaimIds: readonly string[];
  /** product asset IDs registered for the frozen product version/variant. */
  allowedProductAssetIds: readonly string[];
}

/**
 * Application-level checks the JSON Schema cannot express (architecture §8.1, A25):
 * contiguous timeline, duplicate IDs, total length, claim/asset scope.
 */
export function storyboardIssues(sb: Storyboard, ctx: StoryboardContext): Issue[] {
  const issues: Issue[] = [];
  const seen = new Set<string>();
  let t = 0;
  sb.scenes.forEach((s, i) => {
    const p = `scenes.${i}`;
    if (seen.has(s.sceneId)) issues.push({ path: `${p}.sceneId`, message: `duplicate sceneId ${s.sceneId}` });
    seen.add(s.sceneId);
    if (s.startMs !== t) issues.push({ path: `${p}.startMs`, message: `expected ${t}, got ${s.startMs} (timeline must be contiguous)` });
    t = s.startMs + s.durationMs;
    for (const c of s.claimIds) if (!ctx.allowedClaimIds.includes(c)) issues.push({ path: `${p}.claimIds`, message: `claim ${c} is outside the project scope` });
    for (const a of s.productAssetIds) if (!ctx.allowedProductAssetIds.includes(a)) issues.push({ path: `${p}.productAssetIds`, message: `asset ${a} is not a registered asset of the frozen product version` });
  });
  if (t !== sb.durationMs) issues.push({ path: 'durationMs', message: `scene durations sum to ${t}, storyboard says ${sb.durationMs}` });
  if (sb.durationMs !== ctx.durationSec * 1000) issues.push({ path: 'durationMs', message: `storyboard ${sb.durationMs}ms != project ${ctx.durationSec}s` });
  return issues;
}

export function parseStoryboard(raw: unknown, ctx: StoryboardContext): Storyboard {
  const r = storyboardSchema.safeParse(raw);
  if (!r.success) throw new DomainError('VALIDATION', 'Invalid storyboard', zodIssues(r.error));
  const issues = storyboardIssues(r.data, ctx);
  if (issues.length) throw new DomainError('VALIDATION', 'Storyboard failed semantic validation', issues);
  return r.data;
}
