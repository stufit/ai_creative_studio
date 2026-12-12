import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_DB as DEMO, toDemoDbRequest } from '@acs/persistence';
import { AuthService, PrismaAuthStore } from '../../src/auth/auth.service';
import { PlatformContext } from '../../src/platform/context';
import { prismaPlatformStore } from '../../src/platform/store/platform-store';
import { ADMIN_URL, type TestDb, createTestDb, pgRig } from '../../../../tests/pg/helpers';

const examples = JSON.parse(readFileSync(resolve(__dirname, '../../../../project.examples.json'), 'utf8'));

/**
 * PlatformContext.transaction on PostgreSQL: Studio changes made inside it and the staged platform rows commit in ONE
 * database transaction — a failing platform write leaves the project untouched, and vice versa.
 */
describe.skipIf(!ADMIN_URL)('platform + Studio writes in one transaction (PostgreSQL)', () => {
  let t: TestDb;
  let ctx: PlatformContext;
  let projectId: string;
  const note = (dedupeKey: string) => ({
    workspaceId: DEMO.workspaceId, kind: 'REVIEW_REQUIRED', severity: 'info', entityType: 'project', entityId: projectId, title: 't', body: '', href: null, dedupeKey, readAt: null,
  });
  const title = async () => (await t.db.project.findUnique({ where: { id: projectId }, select: { title: true } }))?.title ?? null;
  const notes = () => t.db.notification.count({ where: { workspaceId: DEMO.workspaceId, entityId: projectId } });

  beforeAll(async () => {
    t = await createTestDb();
    const r = pgRig(t);
    const db = t.client();
    ctx = new PlatformContext(r.studio, prismaPlatformStore(db), new AuthService(r.studio, Date.now, new PrismaAuthStore(db)), db, t.blobs);
    projectId = (await r.studio.createProject(DEMO.operator, toDemoDbRequest(examples.entertainment_dance))).id;
  }, 120_000);
  afterAll(async () => { await t?.drop(); });

  it('success: the Studio change and the staged rows are both committed; staged events are delivered after commit', async () => {
    const seen: string[] = [];
    ctx.events.on('post.changed', (e) => { seen.push(e.postId); });
    await ctx.transaction({ workspaceId: DEMO.workspaceId, projectId }, async (stage) => {
      await ctx.studio.updateProjectMeta(DEMO.operator, projectId, { title: 'A' });
      stage(async (tx) => {
        await tx.store.notifications.insert(note('tx-1'));
        await tx.events.emit('post.changed', { actor: null, workspaceId: DEMO.workspaceId, postId: 'p1', projectId, state: 'X' });
        expect(seen).toEqual([]); // not before the commit
      });
    });
    expect(await title()).toBe('A');
    expect(await notes()).toBe(1);
    expect(seen).toEqual(['p1']);
  });

  it('a failing platform write rolls the Studio change back', async () => {
    await expect(ctx.transaction({ workspaceId: DEMO.workspaceId, projectId }, async (stage) => {
      await ctx.studio.updateProjectMeta(DEMO.operator, projectId, { title: 'B' });
      stage(async (tx) => {
        await tx.store.notifications.insert(note('tx-2')); // written, then undone with the rest
        await tx.store.notifications.insert(note('tx-1')); // duplicate dedupe key → CONFLICT
      });
    })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await title()).toBe('A');
    expect(await notes()).toBe(1);
  });

  it('a Studio refusal after a Studio change commits neither the change nor the staged rows', async () => {
    await expect(ctx.transaction({ workspaceId: DEMO.workspaceId, projectId }, async (stage) => {
      await ctx.studio.updateProjectMeta(DEMO.operator, projectId, { title: 'C' });
      stage(async (tx) => { await tx.store.notifications.insert(note('tx-3')); });
      await ctx.studio.setScheduled(DEMO.operator, projectId, true); // DRAFT project: no approval → refused
    })).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
    expect(await title()).toBe('A');
    expect(await notes()).toBe(1);
  });

  it('only operations on the transaction project may join it', async () => {
    const other = (await ctx.studio.createProject(DEMO.operator, toDemoDbRequest(examples.entertainment_dance))).id;
    await expect(ctx.transaction({ workspaceId: DEMO.workspaceId, projectId }, async () => {
      await ctx.studio.updateProjectMeta(DEMO.operator, other, { title: 'X' });
    })).rejects.toThrow(/cannot include an operation/);
  });
});
