import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '@acs/contracts';
import { DEMO, EXPLAINER, flowKeyframeScenes } from '@acs/orchestrator';
import { rig } from '../../../../tests/e2e/helpers';
import { FlowBrowser, flowProjectUrl } from '../../src/platform/catalog/flow-browser';
import { autoPrepareTopic } from '../../src/platform/topics/auto-script';
import { platformApp } from './helpers';
import { articleFetch, fakeComplete, readyTopic } from './topics-automation-fixtures';

const project = 'https://flow.google.com/project/b90366a0-89fa-4428-ad6d-22beee565d65';
const image = `${project}/edit/5bcf954c-fc53-464a-9927-a0432a252071`;
const composer = [
  '- button "설정 트리거" [ref=e1]',
  '- textbox "무엇을 만들고 싶으신가요?" [ref=e2]',
  '- button "생성 시작" [ref=e3]',
].join('\n');
const settings = [
  '- radio "이미지" [checked=true, ref=e8]',
  '- radio "1K" [checked=true, ref=e9]',
  '- radio "x1" [checked=true, ref=e10]',
  '- button "가로세로 비율: 9:16" [ref=e11]',
  '- StaticText "🍌 Nano Banana 3"',
  '- link "0 크레딧" [ref=e12]',
].join('\n');
const freeDefault = settings.replace('- radio "1K" [checked=true, ref=e9]\n', '')
  .replace('- StaticText "🍌 Nano Banana 3"', [
    '- button "모델 제품군 선택" [ref=e13]',
    '  - StaticText "🍌 Nano Banana 3"',
    '- article "2K로 디테일까지 확인하세요" [ref=e14]',
    '  - button "업그레이드" [ref=e15]',
    '- StaticText "유료 요금제에서 사용 가능"',
  ].join('\n'))
  .replace('- link "0 크레딧" [ref=e12]', '- StaticText "생성 시 "\n- link "0 크레딧" [ref=e12]\n- StaticText "이 사용됩니다"');

describe('Orca Flow browser UI', () => {
  it('pins the tab URL and verifies free image settings and the displayed prompt before yielding a submit control', async () => {
    const ui = vi.fn()
      .mockResolvedValueOnce({ snapshot: composer })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ snapshot: composer + '\n' + settings })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ snapshot: composer })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ result: '1' })
      .mockResolvedValueOnce({ snapshot: composer });
    const flow = new FlowBrowser(ui, project);
    const prompt = 'A vertical rainbow over green hills.';
    expect(await flow.ready(prompt)).toEqual({ ref: 'e3', resolution: '1K' });
    expect(ui.mock.calls.every(([, url]) => url === project)).toBe(true);
    expect(ui).toHaveBeenCalledWith(['fill', '--element', 'e2', '--value', prompt], project);
    expect(ui).not.toHaveBeenCalledWith(['click', '--element', 'e3'], project);
    await flow.submit('e3');
    expect(ui).toHaveBeenLastCalledWith(['click', '--element', 'e3'], project);
  });

  it('accepts the visible free generation cost while recording the unlisted resolution', async () => {
    const ui = vi.fn().mockResolvedValueOnce({ snapshot: composer + '\n' + freeDefault }).mockResolvedValueOnce({})
      .mockResolvedValueOnce({ snapshot: composer }).mockResolvedValueOnce({}).mockResolvedValueOnce({ result: '1' })
      .mockResolvedValueOnce({ snapshot: composer });
    expect(await new FlowBrowser(ui, project).ready('scene')).toEqual({ ref: 'e3', resolution: 'UNSPECIFIED' });
    expect(ui).not.toHaveBeenCalledWith(['click', '--element', 'e15'], project);
    expect(ui).not.toHaveBeenCalledWith(['click', '--element', 'e3'], project);
  });

  it.each([
    freeDefault.replace('0 크레딧', '2 크레딧'),
    freeDefault.replace('- StaticText "생성 시 "\n', ''),
    freeDefault.replace('- link "0 크레딧" [ref=e12]', '- link "크레딧 확인" [ref=e12]'),
    freeDefault + '\n- link "1 크레딧" [ref=e16]',
    freeDefault.replace('이미지" [checked=true', '동영상" [checked=true'),
    freeDefault.replace('Nano Banana 3', 'Nano Banana Pro'),
  ])('holds non-free, ambiguous, or incorrect default settings', async (snapshot) => {
    const ui = vi.fn().mockResolvedValue({ snapshot: composer + '\n' + snapshot });
    await expect(new FlowBrowser(ui, project).ready('scene')).rejects.toThrow('FLOW_');
    expect(ui).toHaveBeenCalledExactlyOnceWith(['snapshot'], project);
  });

  it.each(['1K 원본 크기(1K)', '원본 크기'])('downloads the %s original without selecting an upgrade', async (label) => {
    const ui = vi.fn().mockResolvedValueOnce({ url: image }).mockResolvedValueOnce({
      snapshot: `- button "미디어 다운로드" [ref=e5]\n- menuitem "${label}" [ref=e6]\n- menuitem "2K" [ref=e7]`,
    }).mockResolvedValueOnce({});
    await new FlowBrowser(ui, project).download(image, '/tmp/flow-test');
    expect(ui).toHaveBeenLastCalledWith(['download', '--selector', 'e6', '--path', '/tmp/flow-test'], image);
  });

  it.each([
    ['1 크레딧', '0 크레딧'], ['2K', '1K'], ['16:9', '9:16'], ['Nano Banana 2.1', 'Nano Banana 3'], ['x2', 'x1'],
  ])('holds when Flow displays %s', async (value, expected) => {
    const ui = vi.fn().mockResolvedValue({ snapshot: composer + '\n' + settings.replace(expected, value) });
    await expect(new FlowBrowser(ui, project).ready('scene')).rejects.toThrow('FLOW_');
    expect(ui.mock.calls.flat(2)).not.toContain('fill');
  });

  it('holds for quota, safety, or login prompts before filling any input', async () => {
    for (const [snapshot, code] of [['일일 한도에 도달했습니다', 'FLOW_LIMIT'], ['안전 필터', 'FLOW_SAFETY'], ['본인 인증', 'FLOW_AUTH_REQUIRED']]) {
      const ui = vi.fn().mockResolvedValue({ snapshot });
      await expect(new FlowBrowser(ui, project).ready('scene')).rejects.toThrow(code);
      expect(ui).toHaveBeenCalledOnce();
    }
  });

  it('reads a completed image only when the detail URL and the visible history match', async () => {
    const ui = vi.fn().mockResolvedValueOnce({}).mockResolvedValueOnce({ url: image }).mockResolvedValueOnce({
      snapshot: '- region "기록"\n  - StaticText "shot"\n- paragraph',
    });
    expect(await new FlowBrowser(ui, project).openImage('title', 'shot')).toEqual(image);
    expect(flowProjectUrl(project)).toBe(true);
    expect(flowProjectUrl(image)).toBe(false);
    expect(flowProjectUrl(project + '?redirect=1')).toBe(false);
  });

  it('verifies an exact recorded URL using its history rather than other prompt text on the page', async () => {
    const ui = vi.fn().mockResolvedValueOnce({ url: project }).mockResolvedValueOnce({}).mockResolvedValueOnce({
      snapshot: '- region "History"\n  - StaticText "different shot"\n- paragraph\n  - StaticText "shot"',
    });
    await expect(new FlowBrowser(ui, project).verifyImage(image, 'shot')).rejects.toThrow('FLOW_PROMPT_MISMATCH');
    expect(ui).toHaveBeenCalledWith(['goto', '--url', image], project);
  });

  it('reconciles an uncertain click, preserves each original, and resumes the queued real app path with mock models', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'acs-flow-test-'));
    vi.stubEnv('ACS_FLOW_BROWSER_ENABLED', 'true');
    vi.stubEnv('ACS_FLOW_ORCA_PAGE', 'e8226708-30b3-486c-9717-ecb147955804');
    vi.stubEnv('ACS_FLOW_PROJECT_URL', project);
    vi.stubEnv('ACS_FLOW_JOURNAL_DIR', tmp);
    const execution = rig();
    const mock = execution.registry.models.find((model) => model.key === 'mock.local')!;
    for (const key of Object.values(EXPLAINER.profiles)) execution.registry.models.push({ ...mock, key });
    const t = await platformApp({}, execution.studio);
    try {
      const op = await t.login('operator@demo.local');
      const viewer = await t.login('viewer@demo.local');
      const frozen = await readyTopic(t.ctx, DEMO.operator, '무지개', { durationSec: 30, voiceProfileId: 'M1', keyframeSource: 'MANUAL_UPLOAD' });
      const brief = await autoPrepareTopic(t.ctx, DEMO.operator, frozen.id, { complete: fakeComplete, fetchImpl: articleFetch });
      const p = await t.studio.getProject(DEMO.operator, brief.projectId!);
      expect(p.request).toMatchObject({ durationSec: 30, autoPublish: false, input: { keyframeSource: 'MANUAL_UPLOAD', voiceProfileId: 'M1' } });
      const scenes = flowKeyframeScenes(p);
      expect(scenes, p.stateReasons.join(' · ')).toHaveLength(6);
      const promptIds = new Map(scenes.map((scene, index) => [scene.imagePrompt, `${project}/edit/5bcf954c-fc53-464a-9927-a0432a25207${index}`]));
      const results = new Set<string>();
      let activePrompt = '';
      const ready = vi.spyOn(FlowBrowser.prototype, 'ready').mockImplementation(async (prompt) => {
        activePrompt = prompt;
        return { ref: 'e3', resolution: 'UNSPECIFIED' };
      });
      const submitClick = vi.spyOn(FlowBrowser.prototype, 'submit').mockImplementation(async () => {
        results.add(activePrompt);
        if (results.size === 1) throw new Error('Browser disconnected after click');
      });
      vi.spyOn(FlowBrowser.prototype, 'gallery').mockImplementation(async () => [...results]);
      vi.spyOn(FlowBrowser.prototype, 'openImage').mockImplementation(async (_title, prompt) => promptIds.get(prompt)!);
      const bytes = await sharp({ create: { width: 90, height: 160, channels: 3, background: '#4784a0' } }).png().toBuffer();
      vi.spyOn(FlowBrowser.prototype, 'download').mockImplementation(async (_source, path) => { await writeFile(path, bytes); });
      vi.spyOn(FlowBrowser.prototype, 'openGallery').mockResolvedValue();
      const path = `/v1/projects/${p.id}/flow-browser`;
      const start = (cookie: string) => t.http().post(path).set('Cookie', cookie).send({ rightsId: 'rights_demo', confirm: true });
      expect((await start(viewer)).status).toBe(403);
      expect((await start(op)).status).toBe(202);
      await vi.waitFor(async () => {
        expect((await t.http().get(path).set('Cookie', op)).body.status.state).toBe('HELD');
      });
      expect((await start(op)).status).toBe(202);
      await vi.waitFor(async () => {
        expect((await t.http().get(path).set('Cookie', op)).body.status.state).toBe('COMPLETE');
      }, { timeout: 5000 });
      const completed = await t.studio.getProject(DEMO.operator, p.id);
      expect(completed.state).toBe('REVIEW_REQUIRED');
      expect(completed.renderId).toBeTruthy();
      expect(ready).toHaveBeenCalledTimes(6);
      expect(submitClick).toHaveBeenCalledTimes(6);
      for (const scene of scenes) {
        expect(completed.scenes[scene.sceneId]?.flowKeyframe?.sourceRef).toBe(promptIds.get(scene.imagePrompt));
      }

      vi.stubEnv('ACS_FLOW_PROJECT_URL', 'https://flow.google.com/project/01120377-54b1-4878-9d74-0a757b833690');
      vi.stubEnv('ACS_FLOW_REUSE_PROJECT_ID', completed.id);
      const second = await t.studio.createProject(DEMO.operator, completed.request);
      await t.studio.runProject(DEMO.operator, second.id, 'reuse-flow');
      await t.studio.drain();
      const reusePath = `/v1/projects/${second.id}/flow-browser`;
      expect((await t.http().post(reusePath).set('Cookie', op).send({ rightsId: 'rights_demo', confirm: true })).status).toBe(202);
      await vi.waitFor(async () => {
        expect((await t.http().get(reusePath).set('Cookie', op)).body.status?.state).toBe('COMPLETE');
      });
      const reused = await t.studio.getProject(DEMO.operator, second.id);
      expect(reused.state).toBe('REVIEW_REQUIRED');
      expect(submitClick).toHaveBeenCalledTimes(6);
      for (const scene of scenes) {
        expect(reused.scenes[scene.sceneId]?.flowKeyframe).toEqual({
          ...completed.scenes[scene.sceneId]?.flowKeyframe, reusedFromProjectId: completed.id,
        });
      }
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      await t.app.close();
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('preserves an unknown earlier submission, registers a later known original, and never submits in recovery mode', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'acs-flow-recovery-'));
    vi.stubEnv('ACS_FLOW_BROWSER_ENABLED', 'true');
    vi.stubEnv('ACS_FLOW_RECONCILE_ONLY', 'true');
    vi.stubEnv('ACS_FLOW_ORCA_PAGE', 'e8226708-30b3-486c-9717-ecb147955804');
    vi.stubEnv('ACS_FLOW_PROJECT_URL', project);
    vi.stubEnv('ACS_FLOW_JOURNAL_DIR', tmp);
    const execution = rig();
    const mock = execution.registry.models.find((model) => model.key === 'mock.local')!;
    for (const key of Object.values(EXPLAINER.profiles)) execution.registry.models.push({ ...mock, key });
    const t = await platformApp({}, execution.studio);
    try {
      const op = await t.login('operator@demo.local');
      const frozen = await readyTopic(t.ctx, DEMO.operator, '무지개', { durationSec: 30, keyframeSource: 'MANUAL_UPLOAD' });
      const brief = await autoPrepareTopic(t.ctx, DEMO.operator, frozen.id, { complete: fakeComplete, fetchImpl: articleFetch });
      const p = await t.studio.getProject(DEMO.operator, brief.projectId!);
      const [unknown, known] = flowKeyframeScenes(p);
      const dir = join(tmp, p.workspaceId, p.id);
      await mkdir(dir, { recursive: true });
      for (const scene of [unknown!, known!]) {
        await writeFile(join(dir, `${scene.sceneId}.submission.json`), JSON.stringify({ promptHash: sha256Hex(scene.imagePrompt), previous: [] }));
      }
      const bytes = await sharp({ create: { width: 90, height: 160, channels: 3, background: '#4784a0' } }).png().toBuffer();
      const source = { url: image, sha256: sha256Hex(bytes) };
      await writeFile(join(dir, `${known!.sceneId}.result.json`), JSON.stringify(source));
      await writeFile(join(dir, `${known!.sceneId}.original`), bytes);
      vi.spyOn(FlowBrowser.prototype, 'openGallery').mockResolvedValue();
      vi.spyOn(FlowBrowser.prototype, 'gallery').mockResolvedValue([]);
      const verify = vi.spyOn(FlowBrowser.prototype, 'verifyImage').mockResolvedValue();
      const submit = vi.spyOn(FlowBrowser.prototype, 'submit').mockRejectedValue(new Error('Unexpected submit'));
      const download = vi.spyOn(FlowBrowser.prototype, 'download').mockRejectedValue(new Error('Unexpected download'));
      const path = `/v1/projects/${p.id}/flow-browser`;
      expect((await t.http().post(path).set('Cookie', op).send({ rightsId: 'rights_demo', confirm: true })).status).toBe(202);
      await vi.waitFor(async () => {
        expect((await t.http().get(path).set('Cookie', op)).body.status).toEqual({
          state: 'HELD', sceneId: unknown!.sceneId, reason: 'FLOW_RESULT_UNKNOWN',
        });
      });
      const after = await t.studio.getProject(DEMO.operator, p.id);
      expect(after.scenes[unknown!.sceneId]?.flowKeyframe).toBeUndefined();
      expect(after.scenes[known!.sceneId]?.flowKeyframe).toMatchObject({ sourceRef: image, sha256: source.sha256 });
      expect(JSON.parse(await readFile(join(dir, `${unknown!.sceneId}.submission.json`), 'utf8')).promptHash).toBe(sha256Hex(unknown!.imagePrompt));
      expect(verify).toHaveBeenCalledExactlyOnceWith(image, known!.imagePrompt);
      expect(submit).not.toHaveBeenCalled();
      expect(download).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      await t.app.close();
      await rm(tmp, { recursive: true, force: true });
    }
  });

});
