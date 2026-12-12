import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_DB as DEMO } from '@acs/persistence';
import { prismaPlatformStore } from '../../src/platform/store/platform-store';
import { ADMIN_URL, type TestDb, createTestDb } from '../../../../tests/pg/helpers';

/** The PostgreSQL collection behaves like the in-memory one (scope, filters, unique → CONFLICT, CHECKs hold). */
describe.skipIf(!ADMIN_URL)('platform store on PostgreSQL', () => {
  let t: TestDb;
  beforeAll(async () => { t = await createTestDb(); }, 120_000);
  afterAll(async () => { await t?.drop(); });

  it('notifications: dedupe key is unique per workspace; other workspaces see nothing', async () => {
    const s = prismaPlatformStore(t.db);
    const row = { workspaceId: DEMO.workspaceId, kind: 'REVIEW_REQUIRED', severity: 'info', entityType: 'project', entityId: 'x', title: 't', body: '', href: null, dedupeKey: 'k1', readAt: null };
    const n = await s.notifications.insert(row);
    await expect(s.notifications.insert(row)).rejects.toMatchObject({ code: 'CONFLICT', reason: 'DUPLICATE' });
    expect((await s.notifications.find(DEMO.workspaceId, { kind: ['REVIEW_REQUIRED', 'FAILED'] })).map((x) => x.id)).toEqual([n.id]);
    expect(await s.notifications.get(DEMO.outsider.workspaceId, n.id)).toBeUndefined();
    expect(await s.notifications.find('not-a-uuid')).toEqual([]);
    const read = await s.notifications.update(DEMO.workspaceId, n.id, { readAt: new Date('2026-12-12T00:00:00Z') });
    expect(read.readAt?.toISOString()).toBe('2026-12-12T00:00:00.000Z');
    expect(await s.notifications.count(DEMO.workspaceId, { readAt: null })).toBe(0);
  });

  it('one settings row per workspace', async () => {
    const s = prismaPlatformStore(t.db);
    await s.platformSettings.insert({ workspaceId: DEMO.workspaceId, flagsJson: { landing: { enabled: false } } });
    await expect(s.platformSettings.insert({ workspaceId: DEMO.workspaceId, flagsJson: {} })).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
