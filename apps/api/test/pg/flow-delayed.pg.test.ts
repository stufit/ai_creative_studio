import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { expect, it, vi } from 'vitest';
import { sha256Hex } from '@acs/contracts';
import { DEMO_DB, DEMO_DB_IDS } from '@acs/persistence';
import { ADMIN_URL, createTestDb, pgRig } from '../../../../tests/pg/helpers';
import { AuthService, PrismaAuthStore } from '../../src/auth/auth.service';
import { FlowBrowser } from '../../src/platform/catalog/flow-browser';
import { FLOW_LOOKUP_INTERVAL_MS, FlowProduction } from '../../src/platform/catalog/flow-production';
import { PlatformContext } from '../../src/platform/context';
import { prismaPlatformStore } from '../../src/platform/store/platform-store';
import { autoPrepareTopic } from '../../src/platform/topics/auto-script';
import { approveTopic } from '../../src/platform/topics/topics.service';
import { articleFetch, fakeComplete, seedReadyTopic } from '../platform/topics-automation-fixtures';

const url = 'https://flow.google.com/project/e32c611f-477e-4fd3-9aa3-cd211db60798';
const firstImage = `${url}/edit/b07a418b-0d77-4d30-9a8d-d02a133dbf4e`;
const secondImage = `${url}/edit/ae6b64a2-d38d-41b2-be12-eaf77a75d981`;

it.skipIf(!ADMIN_URL).each(['late result', 'no result', 'ambiguous results'] as const)(
  'reconciles %s without issuing a new request across API instances', async (result) => {
    const journal = await mkdtemp(join(tmpdir(), 'acs-flow-delayed-test-'));
    const t = await createTestDb();
    try {
      const actor = DEMO_DB.operator;
      const rightsId = DEMO_DB_IDS.rights_demo;
      const makeContext = () => {
        const db = t.client();
        const { studio } = pgRig(t, { queue: { enqueue: async () => {} } });
        return new PlatformContext(studio, prismaPlatformStore(db), new AuthService(studio, Date.now, new PrismaAuthStore(db)), db, t.blobs);
      };
      const left = makeContext(), right = makeContext();
      const env = {
        ACS_FLOW_BROWSER_ENABLED: 'true', ACS_FLOW_ORCA_PAGE: '51941940-3680-4358-b006-ef5f45f1b6fe', ACS_FLOW_PROJECT_URL: url,
        ACS_FLOW_JOURNAL_DIR: journal, ACS_FLOW_AUTO_RIGHTS_ID: rightsId,
      };
      const flow = new FlowProduction(left, env);
      const restarted = () => new FlowProduction(right, env);
      const { candidate, angle } = await seedReadyTopic(left, actor, '무지개', 30);
      const approval = await approveTopic(left, actor, candidate.id, {
        angleId: angle.id, version: candidate.version, keyframeSource: 'FLOW_BROWSER',
      });
      const brief = await autoPrepareTopic(left, actor, approval.brief.id, { complete: fakeComplete, fetchImpl: articleFetch });
      const id = brief.projectId!;
      const dir = join(journal, actor.workspaceId, id);
      const prompt = 'A rainbow over an empty field.';
      const scene = { sceneId: 's01', purpose: 'HOOK', imagePrompt: prompt };
      const other = { sceneId: 's02', purpose: 'DETAIL', imagePrompt: 'A separate unsubmitted scene.' };
      await t.db.project.update({ where: { id }, data: { state: 'GENERATING', runtimeJson: {
        storyboard: { scenes: result === 'late result' ? [scene] : [scene, other] },
        scenes: { s01: { sceneId: 's01' }, s02: { sceneId: 's02' } }, plan: { nodes: [{ key: 'generate', status: 'WAITING_HUMAN' }] },
      } } });
      await mkdir(dir, { recursive: true });
      await writeFile(join(journal, `flow-${sha256Hex(url)}.json`), JSON.stringify({ workspaceId: actor.workspaceId, projectId: id }));
      await writeFile(join(dir, 'project.json'), JSON.stringify({ url }));
      await writeFile(join(dir, 'status.json'), JSON.stringify(result === 'late result'
        ? { state: 'RUNNING', sceneId: 's01' }
        : { state: 'HELD', sceneId: 's01', reason: 'FLOW_RESULT_UNKNOWN' }));
      const submissionPath = join(dir, 's01.submission.json');
      await writeFile(submissionPath, JSON.stringify({ previous: ['old tile'], promptHash: sha256Hex(prompt) }));
      const submittedAt = Date.now() - 185_000;
      await utimes(submissionPath, submittedAt / 1000, submittedAt / 1000);
      const clock = vi.spyOn(Date, 'now');
      const snapshotTime = Date.now();
      clock.mockReturnValue(snapshotTime);
      const ready = vi.spyOn(FlowBrowser.prototype, 'ready').mockRejectedValue(new Error('Unexpected prompt'));
      const submit = vi.spyOn(FlowBrowser.prototype, 'submit').mockRejectedValue(new Error('Unexpected submit'));
      vi.spyOn(FlowBrowser.prototype, 'openGallery').mockResolvedValue();
      const gallery = vi.spyOn(FlowBrowser.prototype, 'gallery').mockResolvedValue(['old tile']);
      const open = vi.spyOn(FlowBrowser.prototype, 'openImage').mockImplementation(async (tile) => tile === 'late match' ? firstImage : secondImage);
      const bytes = await sharp({ create: { width: 90, height: 160, channels: 3, background: '#4784a0' } }).png().toBuffer();
      const download = vi.spyOn(FlowBrowser.prototype, 'download').mockImplementation(async (_source, path) => { await writeFile(path, bytes); });
      const flowAssets = () => t.db.asset.count({ where: { workspaceId: actor.workspaceId, kind: 'FLOW_KEYFRAME' } });
      const advanceEvents = () => t.db.outboxEvent.count({ where: { topic: 'project.advance', payload: { path: ['projectId'], equals: id } } });
      const startingEvents = await advanceEvents();

      let entered!: () => void;
      let release!: () => void;
      const reading = new Promise<void>((resolve) => { entered = resolve; });
      const finishReading = new Promise<void>((resolve) => { release = resolve; });
      gallery.mockImplementationOnce(async () => { entered(); await finishReading; return ['old tile']; });
      const firstLookup = flow.reconcileDelayedResults();
      try {
        await Promise.race([reading, firstLookup]);
        expect(gallery).toHaveBeenCalledTimes(1);
        const otherApi = restarted();
        await otherApi.reconcileDelayedResults();
        expect(await otherApi.start(actor, id, { rightsId, confirm: true })).toEqual({ accepted: true, duplicate: true });
      } finally {
        release();
        await firstLookup;
      }
      expect(gallery).toHaveBeenCalledTimes(1);
      expect(await flow.status(actor, id)).toMatchObject({ status: {
        state: 'HELD', reason: 'FLOW_RESULT_UNKNOWN', lookupAfter: snapshotTime + FLOW_LOOKUP_INTERVAL_MS,
      } });
      await restarted().reconcileDelayedResults();
      expect(gallery).toHaveBeenCalledTimes(1);
      clock.mockReturnValue(snapshotTime + FLOW_LOOKUP_INTERVAL_MS);
      if (result === 'late result') gallery.mockResolvedValue(['old tile', 'late match']);
      if (result === 'ambiguous results') gallery.mockResolvedValue(['old tile', 'late match', 'another match']);
      await Promise.all([restarted().reconcileDelayedResults(), flow.reconcileDelayedResults()]);

      if (result === 'no result') clock.mockReturnValue(submittedAt + 600_001);
      await restarted().reconcileDelayedResults();
      expect(gallery).toHaveBeenCalledTimes(2);
      expect(ready).not.toHaveBeenCalled();
      expect(submit).not.toHaveBeenCalled();
      if (result === 'late result') {
        expect(open).toHaveBeenCalledExactlyOnceWith('late match', prompt);
        expect(download).toHaveBeenCalledExactlyOnceWith(firstImage, expect.any(String));
        expect(await flowAssets()).toBe(1);
        expect(await advanceEvents()).toBe(startingEvents + 1);
        expect(await flow.status(actor, id)).toMatchObject({ status: { state: 'COMPLETE' } });
        expect((await right.studio.getProject(actor, id)).scenes.s01?.flowKeyframe).toMatchObject({ sourceRef: firstImage, sha256: sha256Hex(bytes) });
      } else {
        expect(download).not.toHaveBeenCalled();
        expect(await flowAssets()).toBe(0);
        expect(await advanceEvents()).toBe(startingEvents);
        expect(await flow.status(actor, id)).toMatchObject({ status: { state: 'HELD',
          reason: result === 'no result' ? 'FLOW_RESULT_WINDOW_EXPIRED' : 'FLOW_RESULT_AMBIGUOUS' } });
      }
    } finally {
      vi.restoreAllMocks();
      await rm(journal, { recursive: true, force: true });
      await t.drop();
    }
  }, 30_000,
);
