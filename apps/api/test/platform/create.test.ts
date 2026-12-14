import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { platformApp } from './helpers';

const EXAMPLES = JSON.parse(readFileSync(join(__dirname, '../../../../project.examples.json'), 'utf8')) as Record<string, { input: { topicBrief: Record<string, unknown> } }>;
const BRIEF = EXAMPLES.entertainment_explainer!.input.topicBrief;
const EXPLAINER = { purpose: 'ENTERTAINMENT', format: 'WHAT_IF', style: 'ANIMATION_2D', executionMode: 'LOCAL_ONLY', maxCostKrw: 0, input: { topicBrief: BRIEF } };

const PRODUCT = { purpose: 'OWN_PRODUCT', format: 'PRODUCT_SHOWCASE', style: 'CINEMATIC', executionMode: 'LOCAL_ONLY', durationSec: 30, maxCostKrw: 3000, topic: '가죽 이어폰 케이스 소개', input: { productVersionId: 'pv_demo', productRenderMode: 'LOCKED_COMPOSITE' } };
const DANCE = { purpose: 'ENTERTAINMENT', format: 'DANCE', style: 'ANIMATION_3D', executionMode: 'LOCAL_ONLY', durationSec: 20, maxCostKrw: 0, topic: '주간 댄스 쇼츠', input: { characterAssetId: 'char_demo', motionAssetId: 'motion_demo' } };
const RULE = { name: '주 3회 댄스 쇼츠', ...DANCE, perVideoBudgetKrw: 0, dailyCap: 2, monthlyCap: 30, schedule: { days: [1, 3, 5], time: '09:00' }, publishSlots: [{ platform: 'YOUTUBE_SHORTS', time: '19:00' }], channelIds: ['ch_youtube', 'ch_instagram'] };

describe('platform create: concepts (W05) and automation rules (W13)', () => {
  let t: Awaited<ReturnType<typeof platformApp>>;
  let op: string, owner: string, viewer: string;
  beforeAll(async () => {
    t = await platformApp();
    [op, owner, viewer] = await Promise.all([t.login('operator@demo.local'), t.login('owner@demo.local'), t.login('viewer@demo.local')]);
  });
  afterAll(() => t.app.close());

  const runs = (projectId: string) => t.studio.store.audit.filter((e) => e.action === 'project.run' && e.entityId === projectId).length;
  const concepts = async (body: object) => {
    const r = await t.http().post('/v1/concepts').set('Cookie', op).send(body);
    expect(r.status).toBe(201);
    return r.body as { groupId: string; drafts: { id: string; position: number; state: string; groupId: string; estimate: { conceptCostKrw: number; videoCostKrw: number | null }; script: { scenes: { product: boolean; locked: boolean }[] } }[] };
  };

  it('options list the demo product and dance assets', async () => {
    const r = await t.http().get('/v1/concepts/options').set('Cookie', viewer);
    expect(r.status).toBe(200);
    expect(r.body.products[0]).toMatchObject({ productVersionId: 'pv_demo', usable: true, claims: [{ id: 'claim_material_demo' }] });
    expect(r.body.characters.map((a: { id: string }) => a.id)).toContain('char_demo');
  });

  it('POST /v1/concepts makes 3 drafts in one group, without a project or budget', async () => {
    const before = (await t.studio.listProjects({ userId: 'user_operator', workspaceId: 'ws_demo' })).length;
    const g = await concepts(PRODUCT);
    expect(g.drafts.map((d) => d.position)).toEqual([1, 2, 3]);
    expect(new Set(g.drafts.map((d) => d.groupId))).toEqual(new Set([g.groupId]));
    expect(g.drafts.every((d) => d.state === 'DRAFT' && d.estimate.conceptCostKrw === 0 && d.estimate.videoCostKrw === 0)).toBe(true);
    expect(g.drafts[0]!.script.scenes.some((s) => s.product && s.locked)).toBe(true);
    expect((await t.studio.listProjects({ userId: 'user_operator', workspaceId: 'ws_demo' })).length).toBe(before);
    const list = await t.http().get(`/v1/concepts?groupId=${g.groupId}`).set('Cookie', viewer);
    expect(list.status).toBe(200);
    expect(list.body.drafts).toHaveLength(3);
    // Same answers → same concepts (mock planner is deterministic).
    const again = await concepts(PRODUCT);
    expect(again.drafts.map((d) => d.script)).toEqual(g.drafts.map((d) => d.script));
  });

  it('select creates the project and runs it once; repeat and double click return the same project; the rest are archived', async () => {
    const g = await concepts(PRODUCT);
    const [a, b] = g.drafts;
    const s1 = await t.http().post(`/v1/concepts/${a!.id}/select`).set('Cookie', op);
    expect(s1.status).toBe(200);
    const projectId = s1.body.projectId as string;
    expect(s1.body.duplicate).toBe(false);
    expect(runs(projectId)).toBe(1);
    const costs = await t.studio.costs({ userId: 'user_operator', workspaceId: 'ws_demo' }, projectId);
    const p = await t.studio.getProject({ userId: 'user_operator', workspaceId: 'ws_demo' }, projectId);
    expect(p).toMatchObject({ conceptDraftId: a!.id, request: { variantCount: 1, autoPublish: false } });
    expect(p.title).toBeTruthy();

    const s2 = await t.http().post(`/v1/concepts/${a!.id}/select`).set('Cookie', op);
    expect(s2.status).toBe(200);
    expect(s2.body).toMatchObject({ projectId, duplicate: true });
    expect(runs(projectId)).toBe(1);
    expect(await t.studio.costs({ userId: 'user_operator', workspaceId: 'ws_demo' }, projectId)).toEqual(costs);

    const other = await t.http().post(`/v1/concepts/${b!.id}/select`).set('Cookie', op);
    expect(other.status).toBe(409);
    expect(other.body.reason).toBe('GROUP_ALREADY_SELECTED');
    const states = (await t.http().get(`/v1/concepts?groupId=${g.groupId}`).set('Cookie', op)).body.drafts.map((d: { state: string }) => d.state);
    expect(states).toEqual(['SELECTED', 'ARCHIVED', 'ARCHIVED']);

    // Concurrent double click on a fresh group: one project, one run.
    const g2 = await concepts(DANCE);
    const [x, y] = await Promise.all([1, 2].map(() => t.http().post(`/v1/concepts/${g2.drafts[1]!.id}/select`).set('Cookie', op)));
    expect(x!.status).toBe(200);
    expect(y!.status).toBe(200);
    expect(x!.body.projectId).toBe(y!.body.projectId);
    expect(runs(x!.body.projectId)).toBe(1);
  });

  it('unsupported purpose × format and unapproved claims are refused (422)', async () => {
    for (const combo of [{ purpose: 'AFFILIATE', format: 'UGC' }, { purpose: 'ENTERTAINMENT', format: 'DRAMA' }, { purpose: 'CLIENT_AD', format: 'DANCE' }]) {
      const r = await t.http().post('/v1/concepts').set('Cookie', op).send({ ...DANCE, ...combo });
      expect(r.status).toBe(422);
      expect(r.body.reason).toBe('UNSUPPORTED_COMBINATION');
    }
    const claim = await t.http().post('/v1/concepts').set('Cookie', op).send({ ...PRODUCT, input: { ...PRODUCT.input, claimIds: ['not_a_claim'] } });
    expect(claim.status).toBe(422);
    expect(claim.body.issues[0].path).toBe('input.claimIds');
    const rule = await t.http().post('/v1/automation-rules').set('Cookie', op).send({ ...RULE, format: 'DRAMA' });
    expect(rule.status).toBe(422);
  });

  it('APPROVED_GENERATIVE needs an ad recipe; the recipe fixes the length, offers its voices and sets a fictional presenter', async () => {
    const gen = { ...PRODUCT, input: { ...PRODUCT.input, productRenderMode: 'APPROVED_GENERATIVE' } };
    const none = await t.http().post('/v1/concepts').set('Cookie', op).send(gen);
    expect(none.status).toBe(422);
    expect(none.body.issues.map((i: { path: string }) => i.path)).toContain('input.adRecipeId');
    const wrong = await t.http().post('/v1/concepts').set('Cookie', op)
      .send({ ...gen, durationSec: 20, input: { ...gen.input, adRecipeId: 'osmo-pocket4-concept1', voiceProfileId: 'X9' } });
    expect(wrong.status).toBe(422);
    expect(wrong.body.issues.map((i: { path: string }) => i.path)).toEqual(expect.arrayContaining(['durationSec', 'input.voiceProfileId']));
    const locked = await t.http().post('/v1/concepts').set('Cookie', op).send({ ...PRODUCT, input: { ...PRODUCT.input, adRecipeId: 'osmo-pocket4-concept1' } });
    expect(locked.status).toBe(422);
    const g = await concepts({ ...gen, input: { ...gen.input, adRecipeId: 'osmo-pocket4-concept1', voiceProfileId: 'M1' } });
    const d = g.drafts[0]! as unknown as { script: { scenes: { product: boolean; locked: boolean }[] }; request: { adRecipeId: string; voiceProfileId: string } };
    expect(d.script.scenes).toHaveLength(14);
    expect(d.script.scenes.every((x) => x.product && !x.locked)).toBe(true);
    expect(d.request).toMatchObject({ adRecipeId: 'osmo-pocket4-concept1', voiceProfileId: 'M1', productRenderMode: 'APPROVED_GENERATIVE' });
  });

  it('WHAT_IF is made from a topic brief: 25 s and voice F4 by default, one fixed concept of the brief, brief problems refused', async () => {
    const g = await concepts(EXPLAINER);
    const d = g.drafts[0]! as unknown as { script: { title: string; hook: string; scenes: { purpose: string; product: boolean; toSec: number }[]; notes: string[] }; request: { durationSec: number; voiceProfileId: string; topic: string; topicBrief: { title: string } } };
    expect(d.request).toMatchObject({ durationSec: 25, voiceProfileId: 'F4', topic: BRIEF.title, topicBrief: { title: BRIEF.title } });
    expect(d.script).toMatchObject({ title: BRIEF.title, hook: BRIEF.hook });
    expect(d.script.scenes.map((x) => x.purpose)).toEqual(['HOOK', 'SETUP', 'SETUP', 'SETUP', 'SETUP', 'TWIST', 'ENDING', 'CTA']);
    expect(d.script.scenes.at(-1)!.toSec).toBe(25);
    expect(d.script.scenes.every((x) => !x.product)).toBe(true);
    expect(g.drafts.map((x) => x.script)).toEqual([d.script, d.script, d.script]);
    const selected = await t.http().post(`/v1/concepts/${g.drafts[0]!.id}/select`).set('Cookie', op);
    expect(selected.status).toBe(200);
    const p = await t.studio.getProject({ userId: 'user_operator', workspaceId: 'ws_demo' }, selected.body.projectId);
    expect(p.request.input.topicBrief).toEqual(BRIEF);

    const refused = async (body: object) => {
      const r = await t.http().post('/v1/concepts').set('Cookie', op).send(body);
      expect(r.status).toBe(422);
      return (r.body.issues as { path: string; message: string }[]);
    };
    expect((await refused({ ...EXPLAINER, input: {} }))[0]!.path).toMatch(/^input\.topicBrief/);
    expect(await refused({ ...EXPLAINER, durationSec: 40 })).toEqual(expect.arrayContaining([{ path: 'input.topicBrief', message: 'BRIEF_DURATION:40' }]));
    expect(await refused({ ...EXPLAINER, input: { topicBrief: BRIEF, voiceProfileId: 'X9' } })).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'input.voiceProfileId' })]));
    const beats = BRIEF.beats as { purpose: string; sourceRefs?: number[] }[];
    const unsourced = { ...BRIEF, beats: beats.map((b, i) => (i === 1 ? { ...b, sourceRefs: undefined } : b)) };
    expect(await refused({ ...EXPLAINER, input: { topicBrief: unsourced } })).toEqual(expect.arrayContaining([{ path: 'input.topicBrief', message: 'BRIEF_FACT_WITHOUT_SOURCE:2' }]));
    const http = { ...BRIEF, factCheckSources: [{ url: 'http://example.com/a', title: 'x' }] };
    expect((await refused({ ...EXPLAINER, input: { topicBrief: http } }))[0]!.path).toMatch(/^input\.topicBrief\.factCheckSources/);
  });

  it('viewer reads but cannot create, select or change rules (403); anonymous is 401', async () => {
    const g = await concepts(DANCE);
    expect((await t.http().post('/v1/concepts').set('Cookie', viewer).send(DANCE)).status).toBe(403);
    expect((await t.http().post(`/v1/concepts/${g.drafts[0]!.id}/select`).set('Cookie', viewer)).status).toBe(403);
    expect((await t.http().post('/v1/automation-rules').set('Cookie', viewer).send(RULE)).status).toBe(403);
    expect((await t.http().get('/v1/automation-rules').set('Cookie', viewer)).status).toBe(200);
    expect((await t.http().get(`/v1/concepts/${g.drafts[0]!.id}`).set('Cookie', viewer)).status).toBe(200);
    expect((await t.http().get('/v1/concepts')).status).toBe(401);
  });

  it('daily cap 1..10 is validated and enforced by "run now"', async () => {
    for (const dailyCap of [0, 11]) expect((await t.http().post('/v1/automation-rules').set('Cookie', op).send({ ...RULE, dailyCap })).status).toBe(422);
    const c = await t.http().post('/v1/automation-rules').set('Cookie', op).send(RULE);
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ status: 'ACTIVE', dailyCap: 2, schedule: { days: [1, 3, 5], time: '09:00' } });
    const run = await t.http().post(`/v1/automation-rules/${c.body.id}/run`).set('Cookie', op).send({ count: 5 });
    expect(run.status).toBe(200);
    expect(run.body.groups).toHaveLength(2);
    expect(run.body.rule.usage).toEqual({ today: 2, month: 2 });
    const over = await t.http().post(`/v1/automation-rules/${c.body.id}/run`).set('Cookie', op).send({});
    expect(over.status).toBe(429);
    expect(over.body.reason).toBe('DAILY_CAP');
    const drafts = await t.http().get(`/v1/concepts?automationRuleId=${c.body.id}`).set('Cookie', op);
    expect(drafts.body.drafts).toHaveLength(6);
    // Pause/resume and edit with version guard.
    expect((await t.http().post(`/v1/automation-rules/${c.body.id}/pause`).set('Cookie', op)).body.status).toBe('PAUSED');
    expect((await t.http().post(`/v1/automation-rules/${c.body.id}/run`).set('Cookie', op)).status).toBe(409);
    expect((await t.http().post(`/v1/automation-rules/${c.body.id}/resume`).set('Cookie', op)).body.status).toBe('ACTIVE');
    const cur = (await t.http().get(`/v1/automation-rules/${c.body.id}`).set('Cookie', op)).body;
    expect((await t.http().put(`/v1/automation-rules/${c.body.id}`).set('Cookie', op).send({ dailyCap: 3, version: cur.version - 1 })).status).toBe(409);
    const put = await t.http().put(`/v1/automation-rules/${c.body.id}`).set('Cookie', op).send({ dailyCap: 3, version: cur.version });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ dailyCap: 3, version: cur.version + 1, topic: DANCE.topic });
    expect((await t.http().post(`/v1/automation-rules/${c.body.id}/run`).set('Cookie', op).send({})).body.groups).toHaveLength(1);
  });

  it('a rule never schedules posts, even after its concept is selected', async () => {
    const postsBefore = await t.ctx.store.posts.count('ws_demo');
    const c = await t.http().post('/v1/automation-rules').set('Cookie', op).send({ ...RULE, name: '게시 없음 확인' });
    const run = await t.http().post(`/v1/automation-rules/${c.body.id}/run`).set('Cookie', op).send({});
    const draft = run.body.groups[0].drafts[0];
    expect(draft.automationRuleId).toBe(c.body.id);
    const sel = await t.http().post(`/v1/concepts/${draft.id}/select`).set('Cookie', op);
    expect(sel.status).toBe(200);
    const p = await t.studio.getProject({ userId: 'user_operator', workspaceId: 'ws_demo' }, sel.body.projectId);
    expect(p.automationRuleId).toBe(c.body.id);
    expect(['SCHEDULED', 'PUBLISHING', 'PUBLISHED', 'APPROVED']).not.toContain(p.state);
    expect(await t.ctx.store.posts.count('ws_demo')).toBe(postsBefore);
  });

  it('a paid-model rule waits for the OWNER and grants no authorization', async () => {
    const auths = t.studio.store.authorizations.length;
    const c = await t.http().post('/v1/automation-rules').set('Cookie', op).send({ ...RULE, name: '클라우드 규칙', executionMode: 'HYBRID', perVideoBudgetKrw: 5000 });
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ state: 'PAUSED', status: 'PENDING_AUTHORIZATION', paidModels: true });
    const run = await t.http().post(`/v1/automation-rules/${c.body.id}/run`).set('Cookie', op);
    expect(run.status).toBe(409);
    expect(run.body.reason).toBe('PENDING_AUTHORIZATION');
    expect((await t.http().post(`/v1/automation-rules/${c.body.id}/resume`).set('Cookie', op)).status).toBe(403);
    const ok = await t.http().post(`/v1/automation-rules/${c.body.id}/resume`).set('Cookie', owner);
    expect(ok.body.status).toBe('ACTIVE');
    expect(t.studio.store.authorizations.length).toBe(auths);
  });
});
