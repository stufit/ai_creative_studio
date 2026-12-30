import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256Hex } from '@acs/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEMO_DB as DEMO, DEMO_DB_IDS } from '@acs/persistence';
import { AuthService, PrismaAuthStore } from '../../src/auth/auth.service';
import { flowProduction } from '../../src/platform/catalog/flow-production';
import { PlatformContext } from '../../src/platform/context';
import { prismaPlatformStore } from '../../src/platform/store/platform-store';
import { autoPrepareTopic, groundedClaim } from '../../src/platform/topics/auto-script';
import { claimBriefForExplainer } from '../../src/platform/topics/claim';
import { articlePassages, fetchTopicArticle } from '../../src/platform/topics/script-sources';
import { MlxScriptAngleGenerator } from '../../src/platform/topics/angles';
import { TopicsController } from '../../src/platform/topics/topics.controller';
import { ADMIN_URL, type TestDb, createTestDb, pgRig } from '../../../../tests/pg/helpers';
import { articleFetch, claimOutput, fakeArticle, fakeComplete, readyTopic, seedReadyTopic } from '../platform/topics-automation-fixtures';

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

  it('one explicit automatic Flow approval schedules the bound project after preparation', async () => {
    vi.stubEnv('ACS_TOPIC_DAILY_GENERATIONS', '10');
    vi.stubEnv('ACS_FLOW_BROWSER_ENABLED', 'true');
    vi.stubEnv('ACS_FLOW_ORCA_PAGE', '52281d95-d000-44d6-9750-5126f26fac55');
    const url = 'https://flow.google.com/project/01e20e47-1ddc-48fd-92d7-a053f53d6a01';
    vi.stubEnv('ACS_FLOW_PROJECT_URL', url);
    vi.stubEnv('ACS_FLOW_AUTO_RIGHTS_ID', DEMO_DB_IDS.rights_other);
    const approver = DEMO.outsider;
    const label = '무지개의 빛';
    const { candidate, angle } = await seedReadyTopic(left, approver, label, 30);
    const model = new MlxScriptAngleGenerator('/unused', '/unused');
    const mocks = [
      vi.spyOn(MlxScriptAngleGenerator, 'fromEnv').mockReturnValue(model),
      vi.spyOn(model, 'complete').mockImplementation(fakeComplete),
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(fakeArticle(label))),
      vi.spyOn(flowProduction(left), 'track').mockImplementation(() => {}),
      vi.spyOn(flowProduction(right), 'start').mockResolvedValue({ accepted: true, duplicate: false }),
    ] as const;
    const journal = await mkdtemp(join(tmpdir(), 'acs-flow-approval-test-'));
    vi.stubEnv('ACS_FLOW_JOURNAL_DIR', journal);
    try {
      const controller = new TopicsController(left);
      const approval = await controller.approve(approver, candidate.id, {
        version: candidate.version, angleId: angle.id, voiceProfileId: 'M1', keyframeSource: 'FLOW_BROWSER',
      });
      expect(approval.brief).toMatchObject({ preparing: true, brief: { keyframeSource: 'FLOW_BROWSER' } });
      await vi.waitFor(() => expect(mocks[3]).toHaveBeenCalledExactlyOnceWith(approver, expect.any(String)), { timeout: 15_000 });
      const prepared = await left.store.topicBriefs.get(approver.workspaceId, approval.brief.id);
      expect(prepared).toMatchObject({ handoffState: 'CONSUMED', projectId: mocks[3].mock.calls[0]![1] });
      const project = await left.studio.getProject(approver, prepared!.projectId!);
      expect(project.request).toMatchObject({
        autoPublish: false, executionMode: 'LOCAL_ONLY', durationSec: 30, input: { voiceProfileId: 'M1', keyframeSource: 'MANUAL_UPLOAD' },
      });
      const lookup = vi.spyOn(right.studio, 'getProject').mockResolvedValue({
        ...project, state: 'GENERATING',
        storyboard: {
          schemaVersion: '2.0', title: label, durationMs: 30000,
          scenes: [{ sceneId: 's01', startMs: 0, durationMs: 2000, purpose: 'HOOK', visualDescription: '',
            dialogue: '', imagePrompt: 'scene', videoPrompt: '', characterIds: [], productAssetIds: [], claimIds: [],
            renderStrategy: 'GENERATIVE', onScreenText: '', fictionalDepiction: false, audioStrategy: 'TTS' }],
        },
        plan: { templateVersion: 'test', templateHash: 'test', nodes: [{ key: 'generate', dependsOn: [], when: 'ALWAYS', status: 'WAITING_HUMAN' }] },
      });
      try {
        const binding = { workspaceId: approver.workspaceId, projectId: project.id };
        const folder = join(journal, binding.workspaceId, binding.projectId);
        await mkdir(folder, { recursive: true });
        await writeFile(join(journal, `flow-${sha256Hex(url)}.json`), JSON.stringify(binding));
        await writeFile(join(folder, 'status.json'), JSON.stringify({ state: 'HELD', sceneId: 's01', reason: 'FLOW_UI_CHANGED' }));
        await writeFile(join(folder, 's01.submission.json'), JSON.stringify({ promptHash: sha256Hex('scene'), previous: [] }));
        await flowProduction(right).recoverHeldProduction();
        expect(mocks[4]).not.toHaveBeenCalled();
        await writeFile(join(folder, 's01.result.json'), JSON.stringify({ url: `${url}/edit/01e20e47-1ddc-48fd-92d7-a053f53d6a02` }));
        await flowProduction(right).recoverHeldProduction();
        await flowProduction(right).recoverHeldProduction();
        expect(mocks[4]).toHaveBeenCalledExactlyOnceWith(approver, project.id, { rightsId: DEMO_DB_IDS.rights_other, confirm: true });
      } finally { lookup.mockRestore(); }
    } finally {
      for (const mock of mocks) mock.mockRestore();
      await rm(journal, { recursive: true, force: true });
    }
  });
});
