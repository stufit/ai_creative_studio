import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completeReview } from '../../../../tests/e2e/helpers';
import { DEMO } from '@acs/orchestrator';
import type { PlatformContext } from '../../src/platform/context';
import { localQueue } from '../../src/platform/ops/ops.core';
import { PlatformScheduler, type SchedulerTask, defaultTasks, schedulerFromEnv } from '../../src/platform/scheduler';
import { platformApp } from './helpers';

const examples = JSON.parse(readFileSync(resolve(__dirname, '../../../../project.examples.json'), 'utf8'));
const DANCE = { purpose: 'ENTERTAINMENT', format: 'DANCE', style: 'ANIMATION_3D', executionMode: 'LOCAL_ONLY', durationSec: 20, maxCostKrw: 0, topic: '매일 댄스', input: { characterAssetId: 'char_demo', motionAssetId: 'motion_demo' } };

/** The periodic caller of automation rules, rights expiry, due posts and the local worker heartbeat. */
describe('platform scheduler', () => {
  let t: Awaited<ReturnType<typeof platformApp>>;
  let op: string, owner: string;
  let clock = Date.parse('2026-12-14T00:30:00Z'); // Monday 09:30 KST
  let ctx: PlatformContext;
  beforeAll(async () => {
    t = await platformApp();
    op = await t.login('operator@demo.local');
    owner = await t.login('owner@demo.local');
    ctx = Object.create(t.ctx) as PlatformContext;
    Object.defineProperty(ctx, 'now', { value: () => new Date(clock) });
  });
  afterAll(() => t.app.close());

  it('runs each task at most once per period, isolates failures per workspace, never throws', async () => {
    const calls: string[] = [];
    const tasks: SchedulerTask[] = [
      { name: 'a', everyMs: 60_000, run: async (_c, ws) => { calls.push(`a:${ws}`); if (ws === 'ws_other') throw new Error('boom'); return 1; } },
      { name: 'b', everyMs: 3_600_000, run: async (_c, ws) => { calls.push(`b:${ws}`); } },
    ];
    const logs: string[] = [];
    const s = new PlatformScheduler(ctx, tasks, (m) => logs.push(m));
    const first = await s.tick();
    expect(first.map((r) => r.task)).toEqual(['a', 'b']);
    expect(first[0]!.results.find((r) => r.workspaceId === 'ws_other')).toMatchObject({ ok: false, error: 'boom' });
    expect(first[0]!.results.find((r) => r.workspaceId === 'ws_demo')).toMatchObject({ ok: true, result: 1 });
    expect(logs.some((l) => l.includes('boom'))).toBe(true);
    expect(await s.tick()).toEqual([]); // nothing due
    clock += 61_000;
    expect((await s.tick()).map((r) => r.task)).toEqual(['a']);
    expect(calls.filter((c) => c.startsWith('b:')).length).toBe(first[1]!.workspaces);
  });

  it('automation-rules: an ACTIVE rule whose KST time has come runs once that day', async () => {
    const rule = await t.http().post('/v1/automation-rules').set('Cookie', op).send({
      name: '매일 댄스', ...DANCE, perVideoBudgetKrw: 0, dailyCap: 1, monthlyCap: 30, schedule: { days: [0, 1, 2, 3, 4, 5, 6], time: '09:00' }, publishSlots: [], channelIds: ['ch_youtube'],
    });
    expect(rule.status).toBe(201);
    const s = new PlatformScheduler(ctx, defaultTasks().filter((x) => x.name === 'automation-rules'));
    const r1 = await s.tick();
    const mine = (r1[0]!.results.find((x) => x.workspaceId === 'ws_demo')!.result as { ruleId: string; groups: number }[]).find((x) => x.ruleId === rule.body.id);
    expect(mine).toMatchObject({ groups: 1 });
    clock += 61_000;
    const r2 = await s.tick();
    expect((r2[0]!.results.find((x) => x.workspaceId === 'ws_demo')!.result as { ruleId: string }[]).some((x) => x.ruleId === rule.body.id)).toBe(false);
  });

  it('rights-expiry: a record expiring in 2 days raises one RIGHTS_EXPIRING notification', async () => {
    const r = t.studio.store.rights.get('rights_audio_demo')!;
    const before = r.expiresAt;
    r.expiresAt = new Date(clock + 2 * 86_400_000).toISOString();
    try {
      const s = new PlatformScheduler(ctx, defaultTasks().filter((x) => x.name === 'rights-expiry'));
      await s.tick();
      const n = await t.ctx.store.notifications.find('ws_demo', { kind: 'RIGHTS_EXPIRING', entityId: 'rights_audio_demo' });
      expect(n.length).toBe(1);
      clock += 3_600_001;
      await s.tick();
      expect((await t.ctx.store.notifications.find('ws_demo', { kind: 'RIGHTS_EXPIRING', entityId: 'rights_audio_demo' })).length).toBe(1);
    } finally { r.expiresAt = before; }
  });

  it('due-posts: a scheduled API post past its time is published with the mock adapter only', async () => {
    const p = await t.studio.createProject(DEMO.operator, examples.entertainment_dance);
    await t.studio.runProject(DEMO.operator, p.id, `run-${p.id}`);
    await t.studio.drain();
    const review = await completeReview(t.studio, DEMO.operator, p.id);
    const at = new Date(Date.now() + 3_600_000).toISOString();
    const ok = await t.http().post(`/v1/review/${p.id}/approve`).set('Cookie', owner).send({ renderId: review.renderId, reviewId: review.id, channelIds: ['ch_youtube', 'ch_instagram'], scheduleAt: { ch_youtube: at }, grantPublish: true });
    expect(ok.status).toBe(200);
    const post = ok.body.posts[0];
    await t.ctx.store.posts.update('ws_demo', post.id, { scheduledAtUtc: new Date(clock - 1000) });
    const s = new PlatformScheduler(ctx, defaultTasks().filter((x) => x.name === 'due-posts'));
    await s.tick(); // adapter disabled: stays scheduled
    expect((await t.ctx.store.posts.get('ws_demo', post.id))!.state).toBe('SCHEDULED');
    await t.http().put('/v1/platform/settings').set('Cookie', owner).send({ publishing: { adapter: 'mock' } });
    try {
      clock += 61_000;
      await s.tick();
      expect((await t.ctx.store.posts.get('ws_demo', post.id))!.state).toBe('PUBLISHED');
      const otherPost = ok.body.posts.find((row: { channelId: string }) => row.channelId === 'ch_instagram');
      expect(await t.ctx.store.posts.get('ws_demo', otherPost.id)).toMatchObject({ state: 'SCHEDULED', publishJobId: null });
      expect((await t.studio.getProject(DEMO.operator, p.id)).state).toBe('SCHEDULED');
    } finally { await t.http().put('/v1/platform/settings').set('Cookie', owner).send({ publishing: { adapter: 'disabled' } }); }
  });

  it('worker-heartbeat: a reachable worker shows as connected; an unreachable one is not recorded', async () => {
    let up = true;
    const s = new PlatformScheduler(t.ctx, defaultTasks({ probe: async () => { if (!up) throw new Error('down'); return { device: 'Apple M-test', models: [] }; } }).filter((x) => x.name === 'worker-heartbeat'));
    await s.tick();
    expect((await localQueue(t.ctx, DEMO.owner)).worker).toMatchObject({ status: 'connected', device: 'Apple M-test' });
    up = false;
    const t2 = new PlatformScheduler(t.ctx, defaultTasks({ probe: async () => { throw new Error('down'); } }).filter((x) => x.name === 'worker-heartbeat'));
    const r = await t2.tick();
    expect(r[0]!.results.every((x) => (x.result as { connected: boolean }).connected === false)).toBe(true);
  });

  it('env: ACS_SCHEDULER=false disables it; no local worker URL → no heartbeat task (never contacts a worker)', async () => {
    expect(await schedulerFromEnv(t.ctx, { ACS_SCHEDULER: 'false' })).toBeUndefined();
    const s = await schedulerFromEnv(t.ctx, {});
    expect(s).toBeDefined();
    expect(defaultTasks().map((x) => x.name)).toEqual(['automation-rules', 'rights-expiry', 'due-posts']);
  });
});
