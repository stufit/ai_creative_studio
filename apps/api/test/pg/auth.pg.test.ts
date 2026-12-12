import 'reflect-metadata';
import { createHash } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_DB as DEMO, DEMO_DB_IDS as ID, toDemoDbRequest } from '@acs/persistence';
import { AppModule } from '../../src/app.module';
import { DomainErrorFilter } from '../../src/domain-error.filter';
import { NOW, example } from '../../../../tests/e2e/helpers';
import { ADMIN_URL, type TestDb, createTestDb, pgRig } from '../../../../tests/pg/helpers';

const PASSWORD = 'pg-pass-1';

/** PostgreSQL mode: users, sessions and customer review links survive an API restart (P1-AUTH durable). */
describe.skipIf(!ADMIN_URL)('durable sessions and review links on PostgreSQL', () => {
  let t: TestDb;
  const apps: INestApplication[] = [];
  beforeAll(async () => { t = await createTestDb(); }, 120_000);
  afterAll(async () => { for (const a of apps) await a.close(); await t?.drop(); });

  /** One API "process": its own Prisma client and Studio, the same database. */
  async function boot(): Promise<INestApplication> {
    const r = pgRig(t);
    const mod = await Test.createTestingModule({ imports: [AppModule.forRoot({ studio: r.studio, db: t.client(), blobs: t.blobs }, { devHeaderAuth: false, demoPassword: PASSWORD })] }).compile();
    const app = mod.createNestApplication();
    app.useGlobalFilters(new DomainErrorFilter());
    await app.init();
    apps.push(app);
    return app;
  }
  const login = async (app: INestApplication, email: string) => {
    const res = await request(app.getHttpServer()).post('/v1/auth/login').send({ email, password: PASSWORD });
    expect(res.status).toBe(200);
    return ([] as string[]).concat(res.headers['set-cookie'] ?? [])[0]!.split(';')[0]!;
  };

  it('login works in PostgreSQL mode and the session survives a restart; only the token hash is stored', async () => {
    const a = await boot();
    const cookie = await login(a, 'operator@demo.local');
    const me = await request(a.getHttpServer()).get('/v1/auth/me').set('Cookie', cookie);
    expect(me.status).toBe(200);
    expect(me.body.workspace).toMatchObject({ id: DEMO.workspaceId, role: 'OPERATOR' });
    expect((await request(a.getHttpServer()).get('/v1/projects').set('Cookie', cookie)).status).toBe(200);

    const token = decodeURIComponent(cookie.split('=')[1]!);
    const rows = await t.db.userSession.findMany({ where: { userId: ID.user_operator } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(JSON.stringify(rows)).not.toContain(token);
    const user = await t.db.user.findUniqueOrThrow({ where: { id: ID.user_operator } });
    expect(user.passwordHash).toMatch(/^scrypt\$/);

    const b = await boot(); // restart: a new process with an empty memory
    expect((await request(b.getHttpServer()).get('/v1/auth/me').set('Cookie', cookie)).status).toBe(200);
    expect((await request(b.getHttpServer()).post('/v1/auth/logout').set('Cookie', cookie)).status).toBe(204);
    expect((await request(a.getHttpServer()).get('/v1/auth/me').set('Cookie', cookie)).status).toBe(401);
  });

  it('wrong password and unknown email are both 401; re-seeding keeps an existing password', async () => {
    const a = await boot();
    expect((await request(a.getHttpServer()).post('/v1/auth/login').send({ email: 'owner@demo.local', password: 'nope' })).status).toBe(401);
    expect((await request(a.getHttpServer()).post('/v1/auth/login').send({ email: 'nobody@demo.local', password: PASSWORD })).status).toBe(401);
    const before = (await t.db.user.findUniqueOrThrow({ where: { id: ID.user_owner } })).passwordHash;
    await boot();
    expect((await t.db.user.findUniqueOrThrow({ where: { id: ID.user_owner } })).passwordHash).toBe(before);
  });

  it('customer review link: issued in one process, opened and answered in another, stored as hashes and decisions', async () => {
    const a = await boot();
    const cookie = await login(a, 'operator@demo.local');
    const created = await request(a.getHttpServer()).post('/v1/projects').set('Cookie', cookie).send(toDemoDbRequest(example('own_product')));
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    expect((await request(a.getHttpServer()).post(`/v1/projects/${id}/run`).set('Cookie', cookie).set('Idempotency-Key', 'pg-k1')).status).toBe(202);
    expect((await request(a.getHttpServer()).get(`/v1/projects/${id}`).set('Cookie', cookie)).body.state).toBe('REVIEW_REQUIRED');
    const link = await request(a.getHttpServer()).post(`/v1/projects/${id}/client-review-links`).set('Cookie', cookie).send({ clientLabel: '데모 고객' });
    expect(link.status).toBe(201);
    const row = await t.db.clientReviewLink.findFirstOrThrow({ where: { projectId: id } });
    expect(row.tokenHash).not.toBe(link.body.token);

    const b = await boot();
    const view = await request(b.getHttpServer()).get(`/v1/client-review/${link.body.token}`);
    expect(view.status).toBe(200);
    expect(view.body.superseded).toBe(false);
    const d = await request(b.getHttpServer()).post(`/v1/client-review/${link.body.token}/decision`).send({ decision: 'CHANGES_REQUESTED', reviewerName: '고객', feedback: '로고를 더 크게' });
    expect(d.status).toBe(201);
    expect(await t.db.clientReviewDecision.count({ where: { projectId: id } })).toBe(1);
    expect((await request(b.getHttpServer()).get('/v1/client-review/not-a-token')).status).toBe(404);

    expect((await request(a.getHttpServer()).delete(`/v1/projects/${id}/client-review-links/${link.body.id}`).set('Cookie', cookie)).status).toBe(204);
    expect((await request(b.getHttpServer()).get(`/v1/client-review/${link.body.token}`)).status).toBe(404);
  });

  it('PrismaPersistence.listProjects: workspace-scoped, newest first, runtime fields read back; malformed workspace → []', async () => {
    let tick = 0;
    const r = pgRig(t, { now: () => new Date(NOW.getTime() + 1000 * tick++) });
    const p1 = await r.studio.createProject(DEMO.operator, toDemoDbRequest(example('own_product')));
    await r.studio.runProject(DEMO.operator, p1.id, 'list-1');
    await r.studio.drain();
    const p2 = await r.studio.createProject(DEMO.operator, toDemoDbRequest(example('own_product')));
    const rows = await r.persistence.listProjects(DEMO.workspaceId);
    const ids = rows.map((p) => p.id);
    expect(ids.indexOf(p2.id)).toBeLessThan(ids.indexOf(p1.id));
    const run = rows.find((p) => p.id === p1.id)!;
    expect(run.state).toBe('REVIEW_REQUIRED');
    expect(run.renderId).toMatch(/^[0-9a-f-]{36}$/);
    expect(run.storyboard?.scenes.length).toBeGreaterThan(0);
    expect(run.request.purpose).toBe('OWN_PRODUCT');
    expect(rows.find((p) => p.id === p2.id)!.state).toBe('DRAFT');
    expect(rows.every((p) => p.workspaceId === DEMO.workspaceId)).toBe(true);
    expect(await r.persistence.listProjects(DEMO.outsider.workspaceId)).toEqual([]);
    expect(await r.persistence.listProjects('not-a-uuid')).toEqual([]);
    // Through the Studio: another workspace's member sees none of them; a non-member is told "not found".
    expect(await r.studio.listProjects(DEMO.outsider)).toEqual([]);
    await expect(r.studio.listProjects({ userId: DEMO.outsider.userId, workspaceId: DEMO.workspaceId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
