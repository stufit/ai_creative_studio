import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_DB as DEMO } from '@acs/persistence';
import { prismaPlatformStore } from '../../src/platform/store/platform-store';
import { collectYouTubeTopics } from '../../src/platform/topics/collect';
import { fakeYouTube } from '../platform/topics-fixtures';
import { ADMIN_URL, type TestDb, createTestDb } from '../../../../tests/pg/helpers';

/** Trend topic tables on PostgreSQL (migration 20261214000000_trend_topics): uniques, immutable decisions, frozen briefs. */
describe.skipIf(!ADMIN_URL)('trend topics on PostgreSQL', () => {
  let t: TestDb;
  beforeAll(async () => { t = await createTestDb(); }, 120_000);
  afterAll(async () => { await t?.drop(); });

  it('a collection run writes runs, observations, candidates and members; a second run in the same hour reuses them', async () => {
    const s = prismaPlatformStore(t.db);
    const deps = { store: s, now: () => new Date() };
    const opts = { apiKey: 'k', trigger: 'MANUAL' as const, fetchImpl: fakeYouTube().fetch, categoryCharts: ['15', '25'], popularPages: 1, maxValidations: 0 };
    const a = await collectYouTubeTopics(deps, DEMO.workspaceId, opts);
    const b = await collectYouTubeTopics(deps, DEMO.workspaceId, opts);
    expect(b.unitsSpentToday).toBe(a.unitsSpent + b.unitsSpent);
    const obs = await s.trendObservations.count(DEMO.workspaceId);
    expect(obs).toBe(a.videos); // unique (source, key, hour bucket)
    const cands = await s.topicCandidates.find(DEMO.workspaceId);
    expect(cands.length).toBe(a.clusters);
    expect(cands.find((c) => c.label === '카피바라')).toMatchObject({ gateState: 'PASS', version: 2 });
  });

  it('topic_decisions refuses UPDATE and DELETE; a brief is frozen except its hand-off fields', async () => {
    const s = prismaPlatformStore(t.db);
    const c = (await s.topicCandidates.find(DEMO.workspaceId, { gateState: 'PASS' }))[0]!;
    const angle = await s.topicAngles.insert({ workspaceId: DEMO.workspaceId, candidateId: c.id, position: 1, format: 'NARRATED_EXPLAINER', durationSec: 25, title: 't', hook: 'h', beatsJson: ['1', '2', '3', '4', '5'], shortability: 'ONE_FACT', forbiddenTerms: [], checkCodes: [], modelRef: 'test', state: 'DRAFT' });
    const d = await s.topicDecisions.insert({ workspaceId: DEMO.workspaceId, candidateId: c.id, angleId: angle.id, actorId: 'u', action: 'APPROVE', reasonCode: null, note: null, policyVersion: 'p' });
    await expect(t.db.$executeRawUnsafe(`UPDATE topic_decisions SET reason_code = 'X' WHERE id = '${d.id}'`)).rejects.toThrow(/not allowed/);
    await expect(t.db.$executeRawUnsafe(`DELETE FROM topic_decisions WHERE id = '${d.id}'`)).rejects.toThrow(/not allowed/);
    const b = await s.topicBriefs.insert({ workspaceId: DEMO.workspaceId, candidateId: c.id, angleId: angle.id, decisionId: d.id, schema: 'topic-brief/v1', briefJson: { a: 1 }, briefHash: 'h1', consumer: 'X', handoffState: 'WAITING_FORMAT', projectId: null, consumedAt: null, automationIssue: null });
    await expect(s.topicBriefs.insert({ ...b, id: undefined } as never)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(t.db.$executeRawUnsafe(`UPDATE topic_briefs SET brief_hash = 'h2' WHERE id = '${b.id}'`)).rejects.toThrow(/frozen/);
    const moved = await s.topicBriefs.update(DEMO.workspaceId, b.id, { handoffState: 'READY_FOR_FORMAT' });
    expect(moved.handoffState).toBe('READY_FOR_FORMAT');
  });
});
