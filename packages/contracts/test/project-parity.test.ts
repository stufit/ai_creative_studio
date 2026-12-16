import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { productVersionSchema, projectRequestSchema, storyboardIssues, storyboardSchema } from '../src';

const root = resolve(__dirname, '../../..');
const read = (n: string) => JSON.parse(readFileSync(resolve(root, n), 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const jsonProject = ajv.compile(read('project.schema.json'));
const examples = read('project.examples.json') as Record<string, any>;
const clone = <T,>(x: T): T => structuredClone(x);

/** Each mutation must be judged identically by the design JSON Schema and the runtime Zod contract. */
const mutations: [string, string, (x: any) => void, boolean][] = [
  ['A02 affiliate without link', 'affiliate_ugc', (x) => delete x.input.affiliateLinkId, false],
  ['A02 affiliate without offer', 'affiliate_ugc', (x) => delete x.input.offerSnapshotId, false],
  ['A03 entertainment with product field', 'entertainment_drama', (x) => (x.input.productId = 'p'), false],
  ['A03 entertainment with destination', 'entertainment_dance', (x) => (x.input.destinationId = 'd'), false],
  ['A03 entertainment with CONVERSIONS goal', 'entertainment_dance', (x) => (x.optimizationGoal = 'CONVERSIONS'), false],
  ['A04 dance without motion asset', 'entertainment_dance', (x) => delete x.input.motionAssetId, false],
  ['A04 dance without rights', 'entertainment_dance', (x) => delete x.input.rightsRecordId, false],
  ['A04 dance without character', 'client_dance', (x) => delete x.input.characterAssetId, false],
  ['A05 LOCAL_ONLY with fallback', 'entertainment_dance', (x) => (x.allowCloudFallback = true), false],
  ['A05 CLOUD_ONLY with fallback', 'own_product', (x) => { x.executionMode = 'CLOUD_ONLY'; x.allowCloudFallback = true; }, false],
  ['HYBRID with fallback is allowed', 'own_product', (x) => (x.allowCloudFallback = true), true],
  ['A06 autoPublish true', 'own_product', (x) => (x.autoPublish = true), false],
  ['client ad without clientId', 'client_dance', (x) => delete x.input.clientId, false],
  ['own product with affiliate link', 'own_product', (x) => (x.input.affiliateLinkId = 'l'), false],
  ['commercial without productVersionId', 'own_product', (x) => delete x.input.productVersionId, false],
  ['commercial without claimIds', 'own_product', (x) => delete x.input.claimIds, false],
  ['UGC without presenter', 'affiliate_ugc', (x) => delete x.input.presenterType, false],
  ['v1.1 engine field', 'own_product', (x) => (x.engine = 'STORY'), false],
  ['unknown input field', 'own_product', (x) => (x.input.graph = {}), false],
  ['duration 4', 'own_product', (x) => (x.durationSec = 4), false],
  ['duration 61', 'own_product', (x) => (x.durationSec = 61), false],
  ['v2.1 duration 5 and 60', 'own_product', (x) => (x.durationSec = 5), true],
  ['v2.1 duration 60', 'entertainment_dance', (x) => (x.durationSec = 60), true],
  ['v2.1 audioAssetId on dance', 'entertainment_dance', (x) => (x.input.audioAssetId = 'a'), true],
  ['v2.1 STATIC_MOTION product mode', 'own_product', (x) => (x.input.productRenderMode = 'STATIC_MOTION'), true],
  ['commercial with composite layers', 'own_product', (x) => {
    x.input.compositeBackgroundAssetId = 'background';
    x.input.compositeOcclusionAssetId = 'mask';
  }, true],
  ['entertainment with composite background', 'entertainment_dance', (x) => (x.input.compositeBackgroundAssetId = 'background'), false],
  ['entertainment with composite mask', 'entertainment_dance', (x) => (x.input.compositeOcclusionAssetId = 'mask'), false],
  ['STATIC_MOTION on entertainment', 'entertainment_dance', (x) => (x.input.productRenderMode = 'STATIC_MOTION'), false],
  ['ad recipe on a product ad', 'own_product', (x) => { x.input.productRenderMode = 'APPROVED_GENERATIVE'; x.input.adRecipeId = 'osmo-pocket4-concept1'; }, true],
  ['voice on a recipe ad', 'own_product', (x) => { x.input.productRenderMode = 'APPROVED_GENERATIVE'; x.input.adRecipeId = 'osmo-pocket4-concept1'; x.input.voiceProfileId = 'F4'; }, true],
  ['empty voice', 'own_product', (x) => (x.input.voiceProfileId = ''), false],
  ['ad recipe on entertainment', 'entertainment_dance', (x) => (x.input.adRecipeId = 'osmo-pocket4-concept1'), false],
  ['manual Flow on a local explainer', 'entertainment_explainer', (x) => { x.input.keyframeSource = 'MANUAL_UPLOAD'; }, true],
  ['manual Flow on a hybrid explainer', 'entertainment_explainer', (x) => { x.input.keyframeSource = 'MANUAL_UPLOAD'; x.executionMode = 'HYBRID'; }, false],
  ['manual Flow on a dance', 'entertainment_dance', (x) => { x.input.keyframeSource = 'MANUAL_UPLOAD'; }, false],
  ['WHAT_IF explainer without a brief', 'entertainment_explainer', (x) => delete x.input.topicBrief, false],
  ['brief on a dance', 'entertainment_dance', (x) => (x.input.topicBrief = clone(examples.entertainment_explainer.input.topicBrief)), false],
  ['brief with an unknown category', 'entertainment_explainer', (x) => (x.input.topicBrief.category = 'POLITICS'), false],
  ['brief with five beats', 'entertainment_explainer', (x) => (x.input.topicBrief.beats = x.input.topicBrief.beats.slice(0, 5)), false],
  ['brief with nine beats', 'entertainment_explainer', (x) => (x.input.topicBrief.beats = [...x.input.topicBrief.beats, x.input.topicBrief.beats[1], x.input.topicBrief.beats[2]]), true],
  ['brief with an http source', 'entertainment_explainer', (x) => (x.input.topicBrief.factCheckSources[0].url = 'http://example.org/a'), false],
  ['brief without sources', 'entertainment_explainer', (x) => (x.input.topicBrief.factCheckSources = []), false],
  ['brief hook over 40 characters', 'entertainment_explainer', (x) => (x.input.topicBrief.hook = '가'.repeat(41)), false],
  ['brief beat with an extra field', 'entertainment_explainer', (x) => (x.input.topicBrief.beats[0].prompt = 'x'), false],
  ['brief source ref 9', 'entertainment_explainer', (x) => (x.input.topicBrief.beats[1].sourceRefs = [9]), false],
  ['voice on an explainer', 'entertainment_explainer', (x) => (x.input.voiceProfileId = 'M1'), true],
  ['schemaVersion 3.0', 'own_product', (x) => (x.schemaVersion = '3.0'), false],
  ['duplicate claim ids', 'own_product', (x) => (x.input.claimIds = ['a', 'a']), false],
  ['variantCount 11', 'own_product', (x) => (x.variantCount = 11), false],
  ['negative budget', 'own_product', (x) => (x.maxCostKrw = -1), false],
  ['aspect 16:9', 'own_product', (x) => (x.aspectRatio = '16:9'), false],
  ['missing input', 'own_product', (x) => delete x.input, false],
];

describe('project contract parity (JSON Schema ↔ Zod)', () => {
  it.each(Object.keys(examples))('A01 example %s passes both', (name) => {
    expect(jsonProject(examples[name])).toBe(true);
    expect(projectRequestSchema.safeParse(examples[name]).success).toBe(true);
  });
  it.each(mutations)('%s', (_n, base, mutate, expected) => {
    const x = clone(examples[base]);
    mutate(x);
    expect(jsonProject(x), 'json schema').toBe(expected);
    expect(projectRequestSchema.safeParse(x).success, 'zod').toBe(expected);
  });
});

describe('storyboard + product contracts', () => {
  const script = read('script.example.json');
  const ctx = { durationSec: 30, allowedClaimIds: ['claim_material_demo'], allowedProductAssetIds: ['asset_product_demo'] };
  it('examples pass JSON Schema and Zod', () => {
    expect(ajv.compile(read('script.schema.json'))(script)).toBe(true);
    expect(ajv.compile(read('product.schema.json'))(read('product.example.json'))).toBe(true);
    expect(storyboardSchema.safeParse(script).success).toBe(true);
    expect(productVersionSchema.safeParse(read('product.example.json')).success).toBe(true);
    expect(storyboardIssues(storyboardSchema.parse(script), ctx)).toEqual([]);
  });
  it('A25 rejects time-sum, gap, duplicate id, out-of-scope claim/asset', () => {
    const bad = clone(script);
    bad.scenes[1].sceneId = 's1';
    bad.scenes[2].startMs += 500;
    bad.scenes[3].claimIds = ['claim_other'];
    bad.scenes[4].productAssetIds = ['asset_other'];
    bad.scenes[4].durationMs = 4000;
    const msgs = storyboardIssues(storyboardSchema.parse(bad), ctx).map((i) => i.message).join('|');
    expect(msgs).toMatch(/duplicate sceneId/);
    expect(msgs).toMatch(/contiguous/);
    expect(msgs).toMatch(/outside the project scope/);
    expect(msgs).toMatch(/not a registered asset/);
    expect(msgs).toMatch(/sum to/);
  });
  it('rejects storyboard whose length differs from the project', () => {
    expect(storyboardIssues(storyboardSchema.parse(script), { ...ctx, durationSec: 20 })).toHaveLength(1);
  });
});
