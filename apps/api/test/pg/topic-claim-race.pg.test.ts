import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEMO_DB as DEMO } from '@acs/persistence';
import { AuthService, PrismaAuthStore } from '../../src/auth/auth.service';
import { PlatformContext } from '../../src/platform/context';
import { prismaPlatformStore } from '../../src/platform/store/platform-store';
import { autoPrepareTopic, groundedClaim } from '../../src/platform/topics/auto-script';
import { claimBriefForExplainer } from '../../src/platform/topics/claim';
import { articlePassages, fetchTopicArticle } from '../../src/platform/topics/script-sources';
import { ADMIN_URL, type TestDb, createTestDb, pgRig } from '../../../../tests/pg/helpers';
import { articleFetch, claimOutput, fakeComplete, readyTopic } from '../platform/topics-automation-fixtures';

describe.skipIf(!ADMIN_URL)('inbox claims across PostgreSQL API processes', () => {
  let t: TestDb;
  let left: PlatformContext, right: PlatformContext;
  const actor = DEMO.operator;

  beforeAll(async () => {
    t = await createTestDb();
    const context = () => {
      const db = t.client();
      const { studio } = pgRig(t, { queue: { enqueue: async () => {} } });
      return new PlatformContext(studio, prismaPlatformStore(db), new AuthService(studio, Date.now, new PrismaAuthStore(db)), db, t.blobs);
    };
    [left, right] = [context(), context()];
  }, 120_000);
  afterAll(async () => { vi.unstubAllEnvs(); await t?.drop(); });

  it('commits one project, one run, and one outbox event when manual claim races automatic preparation', async () => {
    const row = await readyTopic(left, actor);
    const article = await fetchTopicArticle('무지개', left.now, articleFetch);
    const manual = groundedClaim(row.brief, article, articlePassages(article), claimOutput);
    manual.sources = manual.sources.map(({ url, title, excerpt }) => ({ url, title, excerpt }));
    const [automatic, explicit] = await Promise.allSettled([
      autoPrepareTopic(left, actor, row.id, { complete: fakeComplete, fetchImpl: articleFetch }),
      claimBriefForExplainer(right, actor, row.id, manual),
    ]);
    expect(automatic).toMatchObject({ status: 'fulfilled', value: { handoffState: 'CONSUMED' } });
    if (explicit.status === 'rejected') expect(explicit.reason).toMatchObject({ reason: 'ALREADY_CONSUMED' });
    const bound = await left.store.topicBriefs.get(actor.workspaceId, row.id);
    expect(bound).toMatchObject({ handoffState: 'CONSUMED', automationIssue: null, briefHash: row.briefHash });
    expect(await t.db.project.count()).toBe(1);
    expect(await t.db.conceptDraft.count()).toBe(1);
    expect(await t.db.idempotencyKey.count()).toBe(1);
    expect(await t.db.outboxEvent.count({ where: { topic: 'project.advance' } })).toBe(1);
    expect(await t.db.costLedger.count()).toBe(0);
    await expect(claimBriefForExplainer(left, actor, row.id, manual)).rejects.toMatchObject({ reason: 'ALREADY_CONSUMED' });
    expect((await left.studio.getProject(actor, bound!.projectId!)).request.input.topicBrief?.inboxBriefHash).toBe(row.briefHash);
  });

  it('serializes claims for different briefs at the daily cap and reopens a slot after a pre-media failure', async () => {
    vi.stubEnv('ACS_TOPIC_DAILY_GENERATIONS', '2');
    const rows = await Promise.all([readyTopic(left, actor, '빛의 굴절'), readyTopic(right, actor, '빛의 반사')]);
    const article = await fetchTopicArticle('무지개', left.now, articleFetch);
    const body = groundedClaim(rows[0]!.brief, article, articlePassages(article), claimOutput);
    body.sources = body.sources.map(({ url, title, excerpt }) => ({ url, title, excerpt }));
    const race = await Promise.allSettled(rows.map((row, i) => claimBriefForExplainer(i ? right : left, actor, row.id, body)));
    expect(race.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const refused = race.findIndex((x) => x.status === 'rejected');
    expect(race[refused]).toMatchObject({ status: 'rejected', reason: { reason: 'DAILY_GENERATION_CAP' } });
    expect(await t.db.project.count()).toBe(2);
    expect(await t.db.idempotencyKey.count()).toBe(2);
    expect(await t.db.conceptDraft.count()).toBe(2);
    const stopped = await t.db.project.findFirstOrThrow();
    await t.db.project.update({ where: { id: stopped.id }, data: { state: 'FAILED' } });
    await expect(claimBriefForExplainer(right, actor, rows[refused]!.id, body)).resolves.toMatchObject({ handoffState: 'CONSUMED' });
    expect(await t.db.project.count()).toBe(3);
  });
});
