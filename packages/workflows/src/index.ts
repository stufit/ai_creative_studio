import { readFileSync } from 'node:fs';
import { type Format, type ProjectRequest, type Purpose, type Storyboard, hashJson, isCommercial } from '@acs/contracts';

export type NodeCondition = 'ALWAYS' | 'COMMERCIAL' | 'IF_AUDIO' | 'IF_GENERATIVE' | 'IF_DANCE' | 'IF_COMPOSITE' | 'IF_PUBLISH';
export interface TemplateNode { key: string; dependsOn: string[]; when: NodeCondition }
export interface WorkflowTemplate { version: string; nodes: TemplateNode[]; hash: string }

const CONDITIONS: NodeCondition[] = ['ALWAYS', 'COMMERCIAL', 'IF_AUDIO', 'IF_GENERATIVE', 'IF_DANCE', 'IF_COMPOSITE', 'IF_PUBLISH'];

/** Load and validate the DAG manifest: unique keys, known conditions, dependencies declared earlier (acyclic). */
export function parseTemplate(raw: { version: string; nodes: TemplateNode[] }): WorkflowTemplate {
  const seen = new Set<string>();
  for (const n of raw.nodes) {
    if (seen.has(n.key)) throw new Error(`Duplicate DAG node ${n.key}`);
    if (!CONDITIONS.includes(n.when)) throw new Error(`Unknown condition ${n.when} on ${n.key}`);
    for (const d of n.dependsOn) if (!seen.has(d)) throw new Error(`Node ${n.key} depends on undeclared node ${d}`);
    seen.add(n.key);
  }
  return { version: raw.version, nodes: raw.nodes, hash: hashJson(raw.nodes) };
}
export const loadTemplateFile = (path: string): WorkflowTemplate => parseTemplate(JSON.parse(readFileSync(path, 'utf8')));

/**
 * Purpose × format combinations that have an approved, implemented template (ADR-0003).
 * Anything else is schema-valid but ends in BLOCKED_UNSUPPORTED before any model call.
 */
export const SUPPORT_MATRIX: ReadonlyArray<{ purpose: Purpose; format: Format }> = [
  { purpose: 'OWN_PRODUCT', format: 'PRODUCT_SHOWCASE' },
  { purpose: 'OWN_PRODUCT', format: 'MINIATURE' },
  { purpose: 'ENTERTAINMENT', format: 'DANCE' },
  // Narrated explainer (variant NARRATED_EXPLAINER, project.input.topicBrief): ADR-0014 §8, TT-09.
  { purpose: 'ENTERTAINMENT', format: 'WHAT_IF' },
];
export const isSupported = (purpose: Purpose, format: Format): boolean =>
  SUPPORT_MATRIX.some((s) => s.purpose === purpose && s.format === format);

export type NodeStatus = 'PENDING' | 'RUNNING' | 'DONE' | 'SKIPPED' | 'FAILED' | 'WAITING_HUMAN' | 'DEFERRED';
export interface PlanNode extends TemplateNode { status: NodeStatus; detail?: string }
export interface ExecutionPlan { templateVersion: string; templateHash: string; nodes: PlanNode[] }

/** Nodes that belong to the separate, explicitly approved publish request — never to a generation run. */
const PUBLISH_NODES = new Set(['preflight', 'publish', 'analytics']);

export function compilePlan(template: WorkflowTemplate, project: ProjectRequest): ExecutionPlan {
  const nodes: PlanNode[] = template.nodes.map((n) => {
    if (n.when === 'IF_PUBLISH' || PUBLISH_NODES.has(n.key)) return { ...n, status: 'DEFERRED', detail: 'requires approved publish request' };
    if (n.when === 'COMMERCIAL' && !isCommercial(project.purpose)) return { ...n, status: 'SKIPPED', detail: 'not a commercial project' };
    if (n.when === 'IF_DANCE' && project.format !== 'DANCE') return { ...n, status: 'SKIPPED', detail: 'format is not DANCE' };
    return { ...n, status: 'PENDING' };
  });
  return { templateVersion: template.version, templateHash: template.hash, nodes };
}

/** Storyboard-dependent conditions, resolved once the frozen storyboard exists. */
export function conditionHolds(when: NodeCondition, project: ProjectRequest, sb: Storyboard | undefined): boolean {
  switch (when) {
    case 'ALWAYS': return true;
    case 'COMMERCIAL': return isCommercial(project.purpose);
    case 'IF_DANCE': return project.format === 'DANCE';
    case 'IF_PUBLISH': return false;
    case 'IF_AUDIO': return !!sb?.scenes.some((s) => s.audioStrategy === 'TTS');
    case 'IF_GENERATIVE': return project.format !== 'DANCE' && !!sb?.scenes.some((s) => s.renderStrategy === 'GENERATIVE');
    case 'IF_COMPOSITE': return !!sb?.scenes.some((s) => s.renderStrategy !== 'GENERATIVE');
  }
}

/** Next runnable node: PENDING with every dependency DONE or SKIPPED. */
export function nextNode(plan: ExecutionPlan): PlanNode | undefined {
  const st = new Map(plan.nodes.map((n) => [n.key, n.status]));
  return plan.nodes.find((n) => n.status === 'PENDING' && n.dependsOn.every((d) => st.get(d) === 'DONE' || st.get(d) === 'SKIPPED'));
}
