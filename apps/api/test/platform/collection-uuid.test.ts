import { describe, expect, it } from 'vitest';
import { PrismaCollection, uuidColumns } from '../../src/platform/store/collection';

/**
 * E2E regression (durable mode): GET /v1/review/<non-uuid> and GET /v1/tracking-links?projectId=<non-uuid> were 500 in
 * PostgreSQL mode because the equality filter reached a @db.Uuid column ("invalid input syntax for type uuid"). A filter
 * value that is not a UUID on a UUID column matches nothing; it must never reach the database.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WS = '11111111-1111-4111-8111-111111111111';
const P = '22222222-2222-4222-8222-222222222222';

function fakeDelegate(uuidCols: Set<string>) {
  const calls: unknown[] = [];
  const check = (a: { where?: Record<string, unknown> }) => {
    for (const [k, v] of Object.entries(a.where ?? {})) {
      if (!uuidCols.has(k) || v === null) continue;
      const vals = typeof v === 'object' && v && 'in' in v ? (v as { in: unknown[] }).in : [v];
      for (const x of vals) if (x !== null && !UUID.test(String(x))) throw new Error(`invalid input syntax for type uuid: "${x}"`);
    }
    calls.push(a);
  };
  return {
    calls,
    findFirst: async (a: never) => { check(a); return null; },
    findMany: async (a: never) => { check(a); return []; },
    count: async (a: never) => { check(a); return 0; },
    create: async () => ({}), updateMany: async () => ({ count: 0 }), deleteMany: async () => ({ count: 0 }),
  };
}

describe('PrismaCollection uuid filters', () => {
  it('reads the @db.Uuid columns from the Prisma DMMF', () => {
    const cols = uuidColumns('scene_feedback');
    expect(cols.has('projectId')).toBe(true);
    expect(cols.has('sceneId')).toBe(false);
    expect(uuidColumns('tracking_links').has('projectId')).toBe(true);
    expect(uuidColumns('tracking_links').has('subId')).toBe(false);
  });

  it('a non-uuid value on a uuid column matches nothing instead of reaching PostgreSQL', async () => {
    for (const table of ['scene_feedback', 'tracking_links', 'posts']) {
      const d = fakeDelegate(uuidColumns(table));
      const c = new PrismaCollection({ name: table }, d);
      await expect(c.find(WS, { projectId: 'does-not-exist' } as never)).resolves.toEqual([]);
      await expect(c.count(WS, { projectId: 'does-not-exist' } as never)).resolves.toBe(0);
      await expect(c.findOne(WS, { projectId: 'ch_youtube' } as never)).resolves.toBeUndefined();
      expect(d.calls).toHaveLength(0);
      // a valid uuid still queries; a list keeps only its uuid members
      await c.find(WS, { projectId: P } as never);
      await c.find(WS, { projectId: ['bad', P] } as never);
      expect(d.calls).toHaveLength(2);
      expect((d.calls[1] as { where: { projectId: { in: string[] } } }).where.projectId.in).toEqual([P]);
    }
  });

  it('non-uuid columns are untouched (text equality)', async () => {
    const d = fakeDelegate(uuidColumns('tracking_links'));
    const c = new PrismaCollection({ name: 'tracking_links' }, d);
    await c.find(WS, { subId: 'yt_abc_profile', status: 'ACTIVE' } as never);
    expect(d.calls).toHaveLength(1);
  });
});
