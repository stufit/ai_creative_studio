import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { DomainErrorFilter } from '../src/domain-error.filter';
import { createStudio } from '../src/studio.factory';

const examples = JSON.parse(readFileSync(resolve(__dirname, '../../../project.examples.json'), 'utf8'));
const op = { 'x-user-id': 'user_operator', 'x-workspace-id': 'ws_demo' };
const owner = { 'x-user-id': 'user_owner', 'x-workspace-id': 'ws_demo' };
const outsider = { 'x-user-id': 'user_other', 'x-workspace-id': 'ws_other' };

describe('REST API (NestJS) over the mock studio', () => {
  let app: INestApplication;
  beforeAll(async () => {
    const studio = createStudio({ ACS_ALLOW_MOCK_PROVIDERS: 'true', ACS_SEED_DEMO: 'true' });
    const mod = await Test.createTestingModule({ imports: [AppModule.forRoot(studio)] }).compile();
    app = mod.createNestApplication();
    app.useGlobalFilters(new DomainErrorFilter());
    await app.init();
  });
  afterAll(() => app.close());
  const http = () => request(app.getHttpServer());

  it('422 for contract violations (A02 A03 A05 A06) with field-level issues', async () => {
    const bad = [
      { ...examples.own_product, autoPublish: true },
      { ...examples.entertainment_dance, allowCloudFallback: true },
      { ...examples.entertainment_dance, input: { ...examples.entertainment_dance.input, productId: 'x' } },
      { ...examples.affiliate_ugc, input: { ...examples.affiliate_ugc.input, affiliateLinkId: undefined } },
    ];
    for (const b of bad) {
      const res = await http().post('/v1/projects').set(op).send(b);
      expect(res.status).toBe(422);
      expect(res.body.issues.length).toBeGreaterThan(0);
    }
  });
  it('404 without identity and across workspaces (A07)', async () => {
    expect((await http().post('/v1/projects').send(examples.entertainment_dance)).status).toBe(404);
    const created = await http().post('/v1/projects').set(op).send(examples.entertainment_dance);
    expect(created.status).toBe(201);
    expect((await http().get(`/v1/projects/${created.body.id}`).set(outsider)).status).toBe(404);
  });
  it('ad: create → 202 run → review → approve; publish refused (409) in Phase 1', async () => {
    const created = await http().post('/v1/projects').set(op).send(examples.own_product);
    expect(created.body.state).toBe('DRAFT');
    expect((await http().post(`/v1/projects/${created.body.id}/run`).set(op)).status).toBe(422); // missing Idempotency-Key
    const run = await http().post(`/v1/projects/${created.body.id}/run`).set(op).set('Idempotency-Key', 'r1');
    expect(run.status).toBe(202);
    const p = (await http().get(`/v1/projects/${created.body.id}`).set(op)).body;
    expect(p.state).toBe('REVIEW_REQUIRED');
    expect(p.compliance.passed).toBe(true);
    expect((await http().get(`/v1/projects/${p.id}/costs`).set(op)).body).toMatchObject({ maxCostKrw: 15000, settledKrw: 0 });
    const detail = (await http().get(`/v1/review/${p.id}`).set(op)).body;
    const complete = await http().post(`/v1/review/${p.id}/complete`).set(op)
      .send({ renderId: p.renderId, reviewVersion: detail.reviewVersion, checklist: { watchedToEnd: true } });
    expect(complete.status).toBe(200);
    const approve = await http().post(`/v1/projects/${p.id}/renders/${p.renderId}/approve`).set(owner).send({ channelIds: ['ch_youtube'], reviewId: complete.body.id });
    expect(approve.status).toBe(201);
    const pub = await http().post(`/v1/projects/${p.id}/publish`).set(owner);
    expect([pub.status, pub.body.reason]).toEqual([409, 'PUBLISH_DISABLED']);
    const auth = await http().post(`/v1/projects/${p.id}/authorizations`).set(op).send({ kind: 'PAID_API_CALL', maxAmountKrw: 1000 });
    expect(auth.status).toBe(403); // only OWNER may authorize
  });
  it('dance: LOCAL_ONLY run reaches review', async () => {
    const created = await http().post('/v1/projects').set(op).send(examples.entertainment_dance);
    await http().post(`/v1/projects/${created.body.id}/run`).set(op).set('Idempotency-Key', 'd1');
    const p = (await http().get(`/v1/projects/${created.body.id}`).set(op)).body;
    expect(p.state).toBe('REVIEW_REQUIRED');
    expect(p.nodes.find((n: any) => n.key === 'ad_qa').status).toBe('SKIPPED');
  });
  it('without ACS_ALLOW_MOCK_PROVIDERS nothing can run (A24)', async () => {
    const studio = createStudio({ ACS_SEED_DEMO: 'true' });
    const p = await studio.createProject({ userId: 'user_operator', workspaceId: 'ws_demo' }, examples.entertainment_dance);
    await studio.runProject({ userId: 'user_operator', workspaceId: 'ws_demo' }, p.id, 'k'); await studio.drain();
    expect(p.state).toBe('BLOCKED_UNSUPPORTED');
  });
});
