import { resolve } from 'node:path';
import { InMemoryStore, Studio, type JobQueue, seedDemo } from '@acs/orchestrator';
import { createMockProviders, loadRegistryFile, mockRegistryEntries } from '@acs/providers';
import { loadTemplateFile } from '@acs/workflows';

export const STUDIO = Symbol('STUDIO');
const ROOT = resolve(__dirname, '../../..');

/**
 * Phase-1 wiring: registry snapshot + mock providers only, in-memory store, no publisher.
 * ACS_ALLOW_PAID_PROVIDERS is read but no paid adapter is registered, so it cannot enable a paid call yet.
 */
export function createStudio(env: NodeJS.ProcessEnv = process.env, queue?: JobQueue): Studio {
  const now = () => new Date();
  const allowMock = env.ACS_ALLOW_MOCK_PROVIDERS === 'true';
  const registry = loadRegistryFile(env.ACS_MODEL_REGISTRY ?? resolve(ROOT, 'model-registry.example.json'), allowMock ? mockRegistryEntries(now()) : []);
  const store = new InMemoryStore();
  if (env.ACS_SEED_DEMO === 'true') seedDemo(store, now());
  return new Studio({
    registry, providers: allowMock ? createMockProviders() : {}, store, queue, now,
    template: loadTemplateFile(env.ACS_WORKFLOW_TEMPLATE ?? resolve(ROOT, 'workflow-template.example.json')),
    paidProvidersEnabled: env.ACS_ALLOW_PAID_PROVIDERS === 'true',
  });
}
