import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DELIVERY_SPEC } from '@acs/quality';
import {
  BEAT_EDIT_VERSION, type BeatEdit, EDIT_TEMPLATE_VERSION, type EditSpec, FfmpegRenderer, RenderError, beatSegmentArgs, decodeWavMono48k,
  encodeWavStereo16, ffmpegAvailable, inspectMedia, mixBeatAudio, opticsDiagram, runProcess, synthMusic, validateBeat, wordTimings,
} from '../src';

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';
const TOOLS = { ffmpegPath: FFMPEG, ffprobePath: FFPROBE };
const HAS_FFMPEG = await ffmpegAvailable(TOOLS);

const beat = (o: Partial<BeatEdit> = {}): BeatEdit => ({
  version: BEAT_EDIT_VERSION, bpm: 120, upscale: 'lanczos2x-cas',
  shots: [
    { shotId: 'a', sceneId: 's1', startMs: 0, durationMs: 1000, kind: 'clip', sourceUri: 'fx://clip.mp4', sourceSha256: '0'.repeat(64), zoom: 'push', grade: 'NATURAL', stretch: 1.2 },
    { shotId: 'b', sceneId: 's1', startMs: 1000, durationMs: 500, kind: 'still', sourceUri: 'fx://still.png', sourceSha256: '0'.repeat(64), zoom: 'punch', grade: 'NATURAL' },
    { shotId: 'c', sceneId: 's2', startMs: 1500, durationMs: 500, kind: 'frame', sourceUri: 'fx://clip.mp4', sourceSha256: '0'.repeat(64), frameIndex: 10, zoom: 'pull', grade: 'HERO' },
  ],
  lines: [{ sceneId: 's1', atMs: 0, audioUri: 'fx://line.wav', audioSha256: '0'.repeat(64), caption: '잠깐, 얘 방금 나 쳐다봤어?', highlight: ['쳐다봤어'], captionEndMs: 1500 }],
  sfx: [{ atMs: 900, sound: 'tak', gain: 0.5 }, { atMs: 1450, sound: 'whoosh', gain: 0.3 }],
  music: { preset: 'lofi-up-sting-120', seed: 3, gain: 0.32 },
  tags: [{ startMs: 1500, endMs: 2000, y: 1250, lines: ['상품 이름', '승인 문구'] }],
  ctaAtMs: 1600,
  ...o,
});

describe('beat edit (pure parts)', () => {
  it('validates the grid, enums and timing', () => {
    expect(() => validateBeat(beat(), 2000)).not.toThrow();
    expect(() => validateBeat(beat(), 2500)).toThrow(RenderError);
    const gap = beat(); gap.shots[1]!.startMs = 1100;
    expect(() => validateBeat(gap, 2000)).toThrow(/expected 1000/);
    const grade = beat(); (grade.shots[0] as any).grade = 'eq=brightness=1';
    expect(() => validateBeat(grade, 2000)).toThrow(/zoom\/grade/);
  });

  it('puts no text into the filter graph and upscales 2x with a cover crop', () => {
    const args = beatSegmentArgs({ shot: beat().shots[0]!, sourcePath: '/w/shot-0.mp4', outPath: '/w/seg-000.mp4', width: 1080, height: 1920, fps: 30, frames: 30 });
    const vf = args[args.indexOf('-vf') + 1]!;
    expect(vf).toContain('scale=2160:3840:force_original_aspect_ratio=increase:flags=lanczos,crop=2160:3840');
    expect(vf).toContain('setpts=1.2000*(PTS-STARTPTS)');
    expect(vf).toContain('cas=strength=0.45');
  });

  it('synthesizes the same music for the same seed', () => {
    const [a] = synthMusic(2, 3), [b] = synthMusic(2, 3), [c] = synthMusic(2, 4);
    expect(createHash('sha256').update(Buffer.from(a.buffer)).digest('hex')).toBe(createHash('sha256').update(Buffer.from(b.buffer)).digest('hex'));
    expect(Buffer.from(a.buffer).equals(Buffer.from(c.buffer))).toBe(false);
  });

  it('times words across the speech span by syllables and ducks the music under the voice', () => {
    const sr = 48_000, audio = new Float32Array(sr);
    for (let i = 4800; i < 43200; i++) audio[i] = 0.3 * Math.sin(i / 10);
    const words = wordTimings([{ line: beat().lines[0]!, audio }]);
    expect(words.map((w) => w.w)).toEqual(['잠깐,', '얘', '방금', '나', '쳐다봤어?']);
    expect(words[0]!.t).toBeCloseTo(0.1, 1);
    expect(words.find((w) => w.hl)?.w).toBe('쳐다봤어?');
    const [L] = mixBeatAudio(beat(), 2, [{ line: beat().lines[0]!, audio }]);
    expect(L.length).toBe(2 * sr);
    const wav = encodeWavStereo16(L, L);
    expect(decodeWavMono48k(wav).length).toBe(2 * sr);
  });
});

describe.skipIf(!HAS_FFMPEG)('beat edit render [requires ffmpeg]', () => {
  let root: string, fx: string;
  const sha: Record<string, string> = {};
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'acs-beat-test-'));
    fx = join(root, 'fx');
    await mkdir(fx);
    const ff = (args: string[]) => runProcess(FFMPEG, ['-v', 'error', '-nostdin', '-y', ...args], { timeoutMs: 60_000 });
    await ff(['-f', 'lavfi', '-i', 'testsrc2=s=352x640:r=24:d=2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', join(fx, 'clip.mp4')]);
    await ff(['-f', 'lavfi', '-i', 'color=c=0x2060A0:s=352x640', '-frames:v', '1', join(fx, 'still.png')]);
    await ff(['-f', 'lavfi', '-i', 'sine=f=440:r=44100:d=1.2', '-ac', '1', join(fx, 'line.wav')]);
    for (const f of await readdir(fx)) sha[f] = createHash('sha256').update(await readFile(join(fx, f))).digest('hex');
  }, 120_000);
  afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });

  it('renders a delivery MP4 from shots, a line, music, SFX, captions, tag and CTA', async () => {
    const b = beat();
    for (const s of b.shots) s.sourceSha256 = sha[s.sourceUri.slice(5)]!;
    b.lines[0]!.audioSha256 = sha['line.wav']!;
    const spec: EditSpec = {
      templateVersion: EDIT_TEMPLATE_VERSION, ...DELIVERY_SPEC, durationMs: 2000,
      clips: [
        { sceneId: 's1', startMs: 0, durationMs: 1500, sourceUri: 'fx://clip.mp4', sourceSha256: sha['clip.mp4']!, onScreenText: '', zOrder: 0 },
        { sceneId: 's2', startMs: 1500, durationMs: 500, sourceUri: 'fx://clip.mp4', sourceSha256: sha['clip.mp4']!, onScreenText: '', zOrder: 1 },
      ],
      disclosures: [{ code: 'AI_GENERATED', text: 'AI로 생성·편집된 영상입니다.' }], caption: '', cta: { destinationId: 'd', text: '자세한 정보는 프로필에서' },
      soundtrack: null, safeZoneProfile: 'shorts-reels-v1', beat: b,
    };
    const outDir = join(root, 'out');
    const r = new FfmpegRenderer({ resolve: async (uri) => join(fx, uri.slice(5)), outDir, workDir: join(root, 'work'), ...TOOLS, encode: { preset: 'ultrafast' } });
    const out = await r.render(spec);
    expect(out.probe).toMatchObject({ width: 1080, height: 1920, fps: 30, videoCodec: 'h264', audioCodec: 'aac', decodedOk: true });
    expect(Math.abs(out.probe.durationMs - 2000)).toBeLessThanOrEqual(34);
    const insp = await inspectMedia(join(outDir, `${out.editSpecHash}.mp4`), TOOLS);
    expect(insp.video?.frames).toBe(60);
  }, 180_000);

  it('renders optical diagrams without an external asset lookup and refuses a mismatched diagram hash', async () => {
    const kind = 'WATER_DROP_RAY_V1';
    const source = opticsDiagram(kind);
    const b = beat({
      shots: [{ shotId: 'rays', sceneId: 's1', startMs: 0, durationMs: 1000, kind: 'still',
        opticsDiagram: kind, sourceUri: source.uri, sourceSha256: source.sha256, zoom: 'none', grade: 'NATURAL' }],
      tags: [], sfx: [], ctaAtMs: null,
    });
    b.lines[0]!.audioSha256 = sha['line.wav']!;
    b.lines[0]!.captionEndMs = 1000;
    const spec: EditSpec = {
      templateVersion: EDIT_TEMPLATE_VERSION, ...DELIVERY_SPEC, durationMs: 1000,
      clips: [{ sceneId: 's1', startMs: 0, durationMs: 1000, sourceUri: source.uri, sourceSha256: source.sha256, onScreenText: '', zOrder: 0 }],
      disclosures: [], caption: '', cta: null, soundtrack: null, safeZoneProfile: 'shorts-reels-v1', beat: b,
    };
    const r = new FfmpegRenderer({
      resolve: async (uri) => {
        if (uri !== 'fx://line.wav') throw new Error('Only the narration should require an asset lookup');
        return join(fx, 'line.wav');
      },
      outDir: join(root, 'optics'), workDir: join(root, 'work'), ...TOOLS,
    });
    expect((await r.render(spec)).probe).toMatchObject({ width: 1080, height: 1920, fps: 30, decodedOk: true });
    b.shots[0]!.sourceSha256 = 'f'.repeat(64);
    await expect(r.render(spec)).rejects.toMatchObject({ code: 'INVALID_SPEC' });
  }, 60_000);

  it('refuses a shot whose source hash differs', async () => {
    const b = beat();
    for (const s of b.shots) s.sourceSha256 = sha[s.sourceUri.slice(5)]!;
    b.shots[1]!.sourceSha256 = 'f'.repeat(64);
    const spec: EditSpec = {
      templateVersion: EDIT_TEMPLATE_VERSION, ...DELIVERY_SPEC, durationMs: 2000,
      clips: [{ sceneId: 's1', startMs: 0, durationMs: 2000, sourceUri: 'fx://clip.mp4', sourceSha256: sha['clip.mp4']!, onScreenText: '', zOrder: 0 }],
      disclosures: [], caption: '', cta: null, soundtrack: null, safeZoneProfile: 'shorts-reels-v1', beat: b,
    };
    const r = new FfmpegRenderer({ resolve: async (uri) => join(fx, uri.slice(5)), outDir: join(root, 'out2'), workDir: join(root, 'work'), ...TOOLS });
    await expect(r.render(spec)).rejects.toMatchObject({ code: 'SOURCE_HASH_MISMATCH' });
  }, 60_000);
});
