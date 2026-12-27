import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
import { DEMO } from '@acs/orchestrator';
import { example } from '../../../../tests/e2e/helpers';
import { platformApp } from './helpers';

describe('Flow original registration', () => {
  let t: Awaited<ReturnType<typeof platformApp>>;
  afterAll(async () => { await t?.app.close(); });

  it('sniffs and decodes uploads, checks rights and scene scope, and stores original bytes once', async () => {
    t = await platformApp();
    const [op, viewer] = await Promise.all([t.login('operator@demo.local'), t.login('viewer@demo.local')]);
    const project = await t.studio.createProject(DEMO.operator, example('entertainment_explainer', (request) => { request.input.keyframeSource = 'MANUAL_UPLOAD'; }));
    // Keep this test independent of models. The engine integration test exercises how the real node reaches this state.
    project.state = 'GENERATING';
    project.storyboard = { scenes: [{ sceneId: 's01', purpose: 'HOOK' }, { sceneId: 's02', purpose: 'CTA' }] } as typeof project.storyboard;
    project.scenes.s01 = { sceneId: 's01', generationNo: 0 };
    project.plan = { nodes: [{ key: 'generate', status: 'WAITING_HUMAN' }] } as typeof project.plan;
    const fixture = await sharp({ create: { width: 90, height: 160, channels: 3, background: '#283f70' } }).png().toBuffer();
    const send = (cookie: string, scene: string, bytes: Buffer, patch: Record<string, string> = {}) => t.http()
      .post(`/v1/projects/${project.id}/scenes/${scene}/flow-keyframe?${new URLSearchParams({
        rightsId: 'rights_demo', sourceRef: 'synthetic-fixture', filename: 'scene.png', ...patch,
      })}`)
      .set('Cookie', cookie).set('Content-Type', 'application/octet-stream').send(bytes);
    expect((await send(viewer, 's01', fixture)).status).toBe(403);
    expect((await send(op, 's02', fixture)).status).toBe(404);
    expect((await send(op, 's01', fixture, { rightsId: 'rights_other' })).status).toBe(404);
    expect((await send(op, 's01', Buffer.from('%PDF- fixture'))).status).toBe(422);
    expect((await send(op, 's01', fixture.subarray(0, 24))).status).toBe(422);
    const results = await Promise.all([send(op, 's01', fixture), send(op, 's01', fixture)]);
    expect(results.map((r) => r.status)).toEqual([201, 201]);
    const id = results[0]!.body.assetId;
    expect(results[1]!.body.assetId).toBe(id);
    const asset = await t.http().get(`/v1/assets/${id}`).set('Cookie', op);
    expect(asset.body).toMatchObject({
      kind: 'FLOW_KEYFRAME', mime: 'image/png', rightsId: 'rights_demo', sha256: createHash('sha256').update(fixture).digest('hex'),
      provenance: { source: 'GOOGLE_FLOW', projectId: project.id, sceneId: 's01', sourceRef: 'synthetic-fixture', uploadedBy: DEMO.operator.userId },
    });
    expect((await t.http().get(`/v1/assets/${id}/content`).set('Cookie', op)).body).toEqual(fixture);
    expect([...t.studio.store.assets.values()].filter((a) => a.kind === 'FLOW_KEYFRAME')).toHaveLength(1);
    expect((await send(op, 's01', fixture, { sourceRef: 'different-fixture' })).status).toBe(409);
  });
});
