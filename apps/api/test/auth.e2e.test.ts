import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Studio } from '@acs/orchestrator';
import { AppModule } from '../src/app.module';
import { hashPassword, verifyPassword } from '../src/auth/auth.service';
import { DomainErrorFilter } from '../src/domain-error.filter';
import { createStudio } from '../src/studio.factory';

const examples = JSON.parse(readFileSync(resolve(__dirname, '../../../project.examples.json'), 'utf8'));
const PASSWORD = 'test-pass-1';

describe('P1-AUTH: sessions, roles, customer review links (A07, A22, A29)', () => {
  let app: INestApplication;
  let studio: Studio;
  beforeAll(async () => {
    studio = createStudio({ ACS_ALLOW_MOCK_PROVIDERS: 'true', ACS_SEED_DEMO: 'true' });
    // Header identity explicitly off: this suite proves the session path.
    const mod = await Test.createTestingModule({ imports: [AppModule.forRoot(studio, { devHeaderAuth: false, demoPassword: PASSWORD })] }).compile();
    app = mod.createNestApplication();
    app.useGlobalFilters(new DomainErrorFilter());
    await app.init();
  });
  afterAll(() => app.close());
  const http = () => request(app.getHttpServer());

  async function login(email: string): Promise<string> {
    const res = await http().post('/v1/auth/login').send({ email, password: PASSWORD });
    expect(res.status).toBe(200);
    const cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? [])[0]!;
    expect(cookie).toMatch(/^acs_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+/);
    return cookie.split(';')[0]!;
  }
  async function reviewReady(cookie: string, extraInput: Record<string, unknown> = {}): Promise<string> {
    const created = await http().post('/v1/projects').set('Cookie', cookie).send({ ...examples.own_product, input: { ...examples.own_product.input, ...extraInput } });
    expect(created.status).toBe(201);
    expect((await http().post(`/v1/projects/${created.body.id}/run`).set('Cookie', cookie).set('Idempotency-Key', `k-${created.body.id}`)).status).toBe(202);
    expect((await http().get(`/v1/projects/${created.body.id}`).set('Cookie', cookie)).body.state).toBe('REVIEW_REQUIRED');
    return created.body.id;
  }

  it('hashes passwords with scrypt and a per-user salt', () => {
    const a = hashPassword('pw'), b = hashPassword('pw');
    expect(a).not.toBe(b);
    expect(verifyPassword('pw', a)).toBe(true);
    expect(verifyPassword('nope', a)).toBe(false);
  });

  it('login: wrong password and unknown email look the same; success sets an HttpOnly cookie and /me shows the role', async () => {
    const bad = await http().post('/v1/auth/login').send({ email: 'operator@demo.local', password: 'wrong' });
    const unknown = await http().post('/v1/auth/login').send({ email: 'nobody@demo.local', password: 'wrong' });
    expect([bad.status, unknown.status]).toEqual([401, 401]);
    expect(bad.body).toEqual(unknown.body);
    const cookie = await login('Operator@Demo.local');
    const me = await http().get('/v1/auth/me').set('Cookie', cookie);
    expect(me.body).toMatchObject({ user: { id: 'user_operator', email: 'operator@demo.local' }, workspace: { id: 'ws_demo', role: 'OPERATOR' } });
  });

  it('401 without a session; legacy identity headers are ignored when header auth is off', async () => {
    expect((await http().get('/v1/projects')).status).toBe(401);
    expect((await http().get('/v1/projects').set({ 'x-user-id': 'user_owner', 'x-workspace-id': 'ws_demo' })).status).toBe(401);
    expect((await http().get('/v1/projects').set('Cookie', 'acs_session=forged')).status).toBe(401);
    expect((await http().get('/v1/health')).status).toBe(200); // public
  });

  it('Bearer token works; logout ends the session', async () => {
    const res = await http().post('/v1/auth/login').send({ email: 'viewer@demo.local', password: PASSWORD });
    const bearer = { Authorization: `Bearer ${res.body.token}` };
    expect((await http().get('/v1/projects').set(bearer)).status).toBe(200);
    expect((await http().post('/v1/auth/logout').set(bearer)).status).toBe(204);
    expect((await http().get('/v1/projects').set(bearer)).status).toBe(401);
  });

  it('roles are enforced server-side: VIEWER reads but cannot create, run or issue links; OPERATOR cannot authorize', async () => {
    const viewer = await login('viewer@demo.local');
    const operator = await login('operator@demo.local');
    expect((await http().post('/v1/projects').set('Cookie', viewer).send(examples.own_product)).status).toBe(403);
    const id = await reviewReady(operator);
    expect((await http().get(`/v1/projects/${id}`).set('Cookie', viewer)).status).toBe(200);
    expect((await http().post(`/v1/projects/${id}/run`).set('Cookie', viewer).set('Idempotency-Key', 'v')).status).toBe(403);
    expect((await http().post(`/v1/projects/${id}/client-review-links`).set('Cookie', viewer).send({})).status).toBe(403);
    expect((await http().post(`/v1/projects/${id}/authorizations`).set('Cookie', operator).send({ kind: 'PAID_API_CALL', maxAmountKrw: 1000 })).status).toBe(403);
  });

  it('A07: another workspace cannot see, list or switch into ws_demo', async () => {
    const operator = await login('operator@demo.local');
    const outsider = await login('other@demo.local');
    const id = (await http().post('/v1/projects').set('Cookie', operator).send(examples.entertainment_dance)).body.id;
    expect((await http().get(`/v1/projects/${id}`).set('Cookie', outsider)).status).toBe(404);
    expect((await http().get('/v1/projects').set('Cookie', outsider)).body.projects).toEqual([]);
    expect((await http().post('/v1/auth/workspace').set('Cookie', outsider).send({ workspaceId: 'ws_demo' })).status).toBe(404);
  });

  it('CLIENT_REVIEWER sees only its own client\'s projects and cannot change anything (A29)', async () => {
    const operator = await login('operator@demo.local');
    const client = await login('client@demo.local');
    const mine = await reviewReady(operator, { clientId: 'client_demo' });
    const other = await reviewReady(operator, { clientId: 'client_other' });
    const listed = (await http().get('/v1/projects').set('Cookie', client)).body.projects.map((p: { id: string }) => p.id);
    expect(listed).toContain(mine);
    expect(listed).not.toContain(other);
    expect((await http().get(`/v1/projects/${mine}`).set('Cookie', client)).status).toBe(200);
    const before = studio.store.audit.length;
    expect((await http().get(`/v1/projects/${other}`).set('Cookie', client)).status).toBe(404);
    expect(studio.store.audit.slice(before)).toContainEqual(expect.objectContaining({ actorId: 'user_client', action: 'access.denied', entityId: other }));
    const p = (await http().get(`/v1/projects/${mine}`).set('Cookie', client)).body;
    expect((await http().post(`/v1/projects/${mine}/renders/${p.renderId}/approve`).set('Cookie', client).send({ channelIds: [] })).status).toBe(403);
  });

  it('customer link: token-only access to one project, files outside it are refused and audited (A29), costs never shown', async () => {
    const operator = await login('operator@demo.local');
    const id = await reviewReady(operator);
    const link = await http().post(`/v1/projects/${id}/client-review-links`).set('Cookie', operator).send({ clientLabel: '데모 고객', expiresInHours: 24 });
    expect(link.status).toBe(201);
    expect(link.body.path).toBe(`/review/${link.body.token}`);
    const view = await http().get(`/v1/client-review/${link.body.token}`);
    expect(view.status).toBe(200);
    expect(view.body).toMatchObject({ superseded: false, link: { clientLabel: '데모 고객' }, product: { sku: 'CASE-BROWN' } });
    expect(JSON.stringify(view.body)).not.toMatch(/maxCostKrw|ledger|tokenHash|modelKey|user_operator/);
    // The project's own product original is reachable; another file of the same workspace or of another workspace is not.
    expect((await http().get(`/v1/client-review/${link.body.token}/assets/asset_product_demo/content`)).status).toBe(200);
    const before = studio.store.audit.length;
    expect((await http().get(`/v1/client-review/${link.body.token}/assets/char_demo/content`)).status).toBe(404);
    expect((await http().get(`/v1/client-review/${link.body.token}/assets/char_other/content`)).status).toBe(404);
    expect((await http().get('/v1/client-review/not-a-real-token')).status).toBe(404);
    const denied = studio.store.audit.slice(before).filter((e) => e.action === 'client_review.denied');
    expect(denied.map((e) => (e.data as { reason: string }).reason)).toEqual(['asset_out_of_scope', 'asset_out_of_scope', 'unknown_token']);
    // Session routes stay closed to a link holder.
    expect((await http().get(`/v1/projects/${id}`).set('Authorization', `Bearer ${link.body.token}`)).status).toBe(401);
    // Revoked links stop working.
    expect((await http().delete(`/v1/projects/${id}/client-review-links/${link.body.id}`).set('Cookie', operator)).status).toBe(204);
    expect((await http().get(`/v1/client-review/${link.body.token}`)).status).toBe(404);
  });

  it('customer approval is independent of the admin approval and a re-render needs a new customer decision (A22)', async () => {
    const operator = await login('operator@demo.local');
    const id = await reviewReady(operator);
    const { token } = (await http().post(`/v1/projects/${id}/client-review-links`).set('Cookie', operator).send({})).body;
    expect((await http().post(`/v1/client-review/${token}/decision`).send({ decision: 'APPROVED' })).status).toBe(422); // reviewer name required
    expect((await http().post(`/v1/client-review/${token}/decision`).send({ decision: 'CHANGES_REQUESTED', reviewerName: '김고객' })).status).toBe(422); // feedback required
    const ok = await http().post(`/v1/client-review/${token}/decision`).send({ decision: 'APPROVED', reviewerName: '김고객' });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ decision: 'APPROVED', revisionNo: 1 });
    const project = studio.store.projects.get(id)!;
    // The customer's approval does not approve the render internally.
    expect(project.state).toBe('REVIEW_REQUIRED');
    expect(studio.store.approvals.filter((a) => a.projectId === id && !a.revokedAt).map((a) => a.kind)).toEqual(['CLIENT']);
    // Re-render one generative scene: every approval is voided and the old link is superseded.
    const scene = Object.values(project.scenes).find((s) => !s.composite)!;
    expect((await http().post(`/v1/projects/${id}/scenes/${scene.sceneId}/regenerate`).set('Cookie', operator)).status).toBe(202);
    expect(studio.store.approvals.filter((a) => a.projectId === id && !a.revokedAt)).toEqual([]);
    expect((await http().get(`/v1/client-review/${token}`)).body.superseded).toBe(true);
    const stale = await http().post(`/v1/client-review/${token}/decision`).send({ decision: 'APPROVED', reviewerName: '김고객' });
    expect([stale.status, stale.body.reason]).toEqual([409, 'RENDER_SUPERSEDED']);
    const fresh = (await http().post(`/v1/projects/${id}/client-review-links`).set('Cookie', operator).send({})).body;
    expect((await http().post(`/v1/client-review/${fresh.token}/decision`).send({ decision: 'CHANGES_REQUESTED', reviewerName: '김고객', feedback: '로고 위치 수정' })).status).toBe(201);
    expect(studio.store.audit.filter((e) => e.entityId === id && e.action.startsWith('client_review.')).map((e) => e.action))
      .toEqual(['client_review.link.create', 'client_review.approve', 'client_review.link.create', 'client_review.request_changes']);
  });

  it('rate-limits repeated login failures per account', async () => {
    for (let i = 0; i < 10; i++) await http().post('/v1/auth/login').send({ email: 'owner@demo.local', password: 'x' });
    expect((await http().post('/v1/auth/login').send({ email: 'owner@demo.local', password: PASSWORD })).status).toBe(429);
  });
});
