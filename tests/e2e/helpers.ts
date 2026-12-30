import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEMO, InMemoryStore, type Publisher, Studio, type StudioOptions, seedDemo } from '@acs/orchestrator';
import { type MockProvider, type ModelRegistry, createMockProviders, loadRegistryFile, mockRegistryEntries } from '@acs/providers';
import { loadTemplateFile } from '@acs/workflows';

export const ROOT = resolve(__dirname, '../..');
export const NOW = new Date('2026-12-11T09:00:00Z');
const examples = JSON.parse(readFileSync(resolve(ROOT, 'project.examples.json'), 'utf8'));
/** Deep copy of a design example, optionally patched. */
export const example = (name: string, patch: (x: any) => void = () => {}): any => { const x = structuredClone(examples[name]); patch(x); return x; };

export class RecordingPublisher implements Publisher {
  calls: { channelId: string; idempotencyKey: string }[] = [];
  failChannels = new Set<string>();
  async publish(i: { channelId: string; idempotencyKey: string }) {
    this.calls.push({ channelId: i.channelId, idempotencyKey: i.idempotencyKey });
    if (this.failChannels.has(i.channelId)) throw new Error('mock platform 500');
    return { externalPostId: `post-${i.channelId}-${this.calls.length}` };
  }
}

export interface Rig { registry: ModelRegistry; studio: Studio; store: InMemoryStore; providers: Record<string, MockProvider>; publisher: RecordingPublisher; submits: () => number }

/** Studio wired exactly like production, except: mock providers, mock renderer, in-memory store/queue. */
export function rig(o: { paidCloud?: boolean; paidEnabled?: boolean; onlyRealRegistry?: boolean; withPublisher?: boolean; renderer?: StudioOptions['renderer']; compositeBackgrounds?: StudioOptions['compositeBackgrounds'] } = {}): Rig {
  const store = new InMemoryStore();
  seedDemo(store, NOW);
  const providers = createMockProviders({ includePaidCloud: o.paidCloud });
  const registry = loadRegistryFile(resolve(ROOT, 'model-registry.example.json'), o.onlyRealRegistry ? [] : mockRegistryEntries(NOW, { includePaidCloud: o.paidCloud }));
  const publisher = new RecordingPublisher();
  const studio = new Studio({
    registry, providers, template: loadTemplateFile(resolve(ROOT, 'workflow-template.example.json')), store, now: () => NOW,
    paidProvidersEnabled: o.paidEnabled ?? false, publisher: o.withPublisher ? publisher : undefined,
    renderer: o.renderer, compositeBackgrounds: o.compositeBackgrounds,
  });
  return { registry, studio, store, providers, publisher, submits: () => Object.values(providers).reduce((n, p) => n + p.submitCount(), 0) };
}

export async function createAndRun(r: Rig, request: unknown, key = 'k1') {
  const p = await r.studio.createProject(DEMO.operator, request);
  await r.studio.runProject(DEMO.operator, p.id, key);
  await r.studio.drain();
  return p;
}
export const nodeStatus = (p: { plan?: { nodes: { key: string; status: string }[] } }) => Object.fromEntries(p.plan!.nodes.map((n) => [n.key, n.status]));
export { DEMO };
export const disableModel = (r: Rig, key: string) => { r.registry.models.find((m) => m.key === key)!.enabled = false; };

/** Record a separate human-review decision in tests that exercise publication. */
export async function completeReview(studio: Studio, actor: import('@acs/orchestrator').Actor, projectId: string) {
  const { render, reviewVersion } = await studio.inspect(actor, projectId);
  return studio.completeReview(actor, projectId, { renderId: render!.id, reviewVersion: reviewVersion!, watchedToEnd: true, factChecked: true });
}
