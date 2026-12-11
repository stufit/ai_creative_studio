import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { projectRequestSchema } from '@acs/contracts';
import { compilePlan, isSupported, loadTemplateFile, nextNode, parseTemplate } from '../src';

const root = resolve(__dirname, '../../..');
const tpl = loadTemplateFile(resolve(root, 'workflow-template.example.json'));
const ex = JSON.parse(readFileSync(resolve(root, 'project.examples.json'), 'utf8'));
const status = (p: ReturnType<typeof compilePlan>) => Object.fromEntries(p.nodes.map((n) => [n.key, n.status]));

describe('DAG compiler', () => {
  it('loads the 19-node design manifest', () => expect(tpl.nodes).toHaveLength(19));
  it('rejects duplicate nodes, forward dependencies and unknown conditions', () => {
    expect(() => parseTemplate({ version: '1', nodes: [{ key: 'a', dependsOn: [], when: 'ALWAYS' }, { key: 'a', dependsOn: [], when: 'ALWAYS' }] })).toThrow(/Duplicate/);
    expect(() => parseTemplate({ version: '1', nodes: [{ key: 'a', dependsOn: ['b'], when: 'ALWAYS' }] })).toThrow(/undeclared/);
    expect(() => parseTemplate({ version: '1', nodes: [{ key: 'a', dependsOn: [], when: 'SOMETIMES' as any }] })).toThrow(/Unknown condition/);
  });
  it('A23 entertainment skips only the commercial nodes', () => {
    const s = status(compilePlan(tpl, projectRequestSchema.parse(ex.entertainment_dance)));
    expect(s).toMatchObject({ product_snapshot: 'SKIPPED', claims: 'SKIPPED', ad_qa: 'SKIPPED', motion: 'PENDING', render: 'PENDING', approval: 'PENDING' });
  });
  it('ads keep commercial nodes and skip motion', () => {
    const s = status(compilePlan(tpl, projectRequestSchema.parse(ex.own_product)));
    expect(s).toMatchObject({ product_snapshot: 'PENDING', claims: 'PENDING', ad_qa: 'PENDING', motion: 'SKIPPED' });
  });
  it('publish nodes are never part of a generation run', () => {
    for (const name of Object.keys(ex)) {
      const s = status(compilePlan(tpl, projectRequestSchema.parse(ex[name])));
      expect([s.preflight, s.publish, s.analytics]).toEqual(['DEFERRED', 'DEFERRED', 'DEFERRED']);
    }
  });
  it('walks nodes in dependency order', () => {
    const plan = compilePlan(tpl, projectRequestSchema.parse(ex.entertainment_dance));
    const order: string[] = [];
    for (let n = nextNode(plan); n; n = nextNode(plan)) { order.push(n.key); n.status = 'DONE'; }
    expect(order).toEqual(['validate', 'rights', 'plan', 'storyboard', 'assets', 'audio', 'generate', 'motion', 'composite', 'scene_qa', 'render', 'final_qa', 'approval']);
  });
  it('A01 support matrix: schema-valid combos without a template are unsupported', () => {
    expect(isSupported('OWN_PRODUCT', 'MINIATURE')).toBe(true);
    expect(isSupported('ENTERTAINMENT', 'DANCE')).toBe(true);
    expect(isSupported('CLIENT_AD', 'DANCE')).toBe(false);
    expect(isSupported('AFFILIATE', 'UGC')).toBe(false);
    expect(isSupported('ENTERTAINMENT', 'DRAMA')).toBe(false);
  });
});
