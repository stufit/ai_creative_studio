import { describe, expect, it } from 'vitest';
import { DELIVERY_SPEC } from '@acs/quality';
import {
  EDIT_TEMPLATE_VERSION, type EditSpec, type FfmpegPlan, MediaProcessError, MockRenderer, RenderError, SAFE_ZONES,
  buildFfmpegArgs, escapePangoText, parseFrameRate, planTimeline, rasteriseTextOverlays, renderUri, resolveRenderUri, runProcess, safeMediaPath, safeZoneRect,
} from '../src';

/** No FFmpeg needed here: timeline maths, argv construction, URI/path guards, process runner (driven with `node`), text layout. */

const spec = (durations: number[], extra: Partial<EditSpec> = {}): EditSpec => {
  let t = 0;
  const clips = durations.map((d, z) => {
    const c = { sceneId: `s${z + 1}`, startMs: t, durationMs: d, sourceUri: `fx://${z}`, sourceSha256: 'a'.repeat(64), onScreenText: '', zOrder: z };
    t += d;
    return c;
  });
  return { templateVersion: EDIT_TEMPLATE_VERSION, ...DELIVERY_SPEC, durationMs: t, clips, disclosures: [], caption: '', cta: null, soundtrack: null, safeZoneProfile: 'shorts-reels-v1', ...extra };
};
const code = (fn: () => unknown): string => {
  try { fn(); } catch (e) { if (e instanceof RenderError) return e.code; throw e; }
  return 'NO_ERROR';
};

describe('planTimeline', () => {
  it('orders clips by startMs and quantises to frames without accumulating rounding', () => {
    const s = spec([3333, 3333, 3334]);
    s.clips.reverse();
    const t = planTimeline(s);
    expect(t.clips.map((c) => c.clip.sceneId)).toEqual(['s1', 's2', 's3']);
    expect(t.clips.map((c) => [c.startFrame, c.frames])).toEqual([[0, 100], [100, 100], [200, 100]]);
    expect(t).toMatchObject({ totalFrames: 300, totalMs: 10000 });
    expect(planTimeline(spec([1000, 2000])).clips.map((c) => c.frames)).toEqual([30, 60]);
  });
  it('rejects timelines it would have to guess at', () => {
    expect(code(() => planTimeline(spec([])))).toBe('INVALID_SPEC');
    const gap = spec([1000, 1000]); gap.clips[1]!.startMs = 1500;
    expect(code(() => planTimeline(gap))).toBe('INVALID_SPEC');
    const overlap = spec([1000, 1000]); overlap.clips[1]!.startMs = 500;
    expect(code(() => planTimeline(overlap))).toBe('INVALID_SPEC');
    expect(code(() => planTimeline(spec([1000], { durationMs: 2000 })))).toBe('INVALID_SPEC');
    expect(code(() => planTimeline(spec([1000], { width: 1081 })))).toBe('INVALID_SPEC');
    expect(code(() => planTimeline(spec([1000], { fps: 29.97 })))).toBe('INVALID_SPEC');
    expect(code(() => planTimeline(spec([0])))).toBe('INVALID_SPEC');
  });
});

describe('buildFfmpegArgs', () => {
  const plan: FfmpegPlan = {
    width: 1080, height: 1920, fps: 30, totalFrames: 90,
    clips: [{ videoPath: '/w/clip-0.mp4', audioPath: '/w/audio-0.wav', startFrame: 0, frames: 30 }, { videoPath: '/w/clip-1.png', startFrame: 30, frames: 60 }],
    soundtrackPath: '/w/soundtrack.wav',
    overlays: [{ path: '/w/overlay-0.png', x: 130, y: 270, clipIndex: null }, { path: '/w/overlay-1.png', x: 200, y: 1400, clipIndex: 1 }],
    outputPath: '/w/out.mp4',
  };
  it('builds one non-interactive FFmpeg invocation with the delivery encoding', () => {
    const a = buildFfmpegArgs(plan);
    expect(a.slice(0, 6)).toEqual(['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'error', '-y']);
    expect(a.filter((x) => x === '-i')).toHaveLength(6);
    expect(a.filter((x) => x === '-protocol_whitelist')).toHaveLength(6); // every input is restricted to local files
    const has = (...seq: string[]): boolean => a.some((_, i) => seq.every((s, k) => a[i + k] === s));
    for (const seq of [['-c:v', 'libx264'], ['-pix_fmt', 'yuv420p'], ['-r', '30'], ['-fps_mode', 'cfr'], ['-frames:v', '90'], ['-c:a', 'aac'], ['-ar', '48000'], ['-ac', '2'], ['-movflags', '+faststart'], ['-f', 'mp4', '/w/out.mp4'], ['-preset', 'medium'], ['-crf', '20']]) expect(has(...seq), seq.join(' ')).toBe(true);
    expect(a.at(-1)).toBe('/w/out.mp4');

    const graph = a[a.indexOf('-filter_complex') + 1]!;
    expect(graph).toContain('[0:v:0]fps=30,scale=1080:1920:force_original_aspect_ratio=increase');
    expect(graph).toContain('crop=1080:1920');
    expect(graph).toContain('tpad=stop_mode=clone'); // hold the last frame, never loop
    expect(graph).toContain('trim=end_frame=30');
    expect(graph).toContain('trim=end_frame=60');
    expect(graph).toContain('concat=n=2:v=1:a=0');
    expect(graph).toContain('overlay=x=200:y=1400'); // clip overlay
    expect(graph).toContain('overlay=x=130:y=270'); // whole-video overlay
    expect(graph).toContain('anullsrc=r=48000:cl=stereo'); // audio stream always exists
    expect(graph).toContain('atrim=end_sample=144000'); // 90 frames of audio
    expect(graph).toContain('adelay=delays=0S');
    expect(graph).toContain('volume=volume=-14.00dB');
    expect(graph).toContain('amix=inputs=3');
    expect(graph).not.toMatch(/drawtext|subtitles/); // must work on FFmpeg builds without libfreetype/libass
    expect(graph).not.toContain('/w/'); // no path inside the filter graph
  });
  it('silence only when there is no audio at all; preset/threads are options', () => {
    const a = buildFfmpegArgs({ ...plan, clips: [{ videoPath: '/w/clip-0.mp4', startFrame: 0, frames: 90 }], soundtrackPath: undefined, overlays: [], encode: { preset: 'ultrafast', crf: 28, threads: 2 } });
    const graph = a[a.indexOf('-filter_complex') + 1]!;
    expect(graph).toContain('[asil]anull[aout]');
    expect(graph).not.toContain('amix');
    expect(a.join(' ')).toContain('-preset ultrafast -crf 28');
    expect(a.join(' ')).toContain('-threads 2');
  });
  it('refuses paths that FFmpeg could read as an option or a protocol', () => {
    for (const bad of ['-i', '-y.mp4', 'relative.mp4', 'concat:/a|/b', 'http://example.invalid/x.mp4', '']) {
      expect(() => buildFfmpegArgs({ ...plan, clips: [{ videoPath: bad, startFrame: 0, frames: 90 }] }), bad).toThrow(TypeError);
      expect(() => safeMediaPath(bad), bad).toThrow(TypeError);
    }
    expect(() => safeMediaPath('/a/b\0c')).toThrow(TypeError);
    expect(safeMediaPath('/tmp/x/../-dash;$(id).mp4')).toBe('/tmp/-dash;$(id).mp4');
  });
});

describe('render URIs', () => {
  const hash = 'ab'.repeat(32);
  it('round-trips acs-render://<hash>.mp4 to a path under outDir', () => {
    expect(renderUri(hash)).toBe(`acs-render://${hash}.mp4`);
    expect(resolveRenderUri(renderUri(hash), '/var/renders')).toBe(`/var/renders/${hash}.mp4`);
    expect(resolveRenderUri(renderUri(hash), '/var/renders/')).toBe(`/var/renders/${hash}.mp4`);
  });
  it('refuses path escape and foreign URIs (T13)', () => {
    for (const bad of [`acs-render://../${hash}.mp4`, `acs-render://../../etc/passwd`, `acs-render:///etc/passwd`, `acs-render://${hash}.mp4/../../x`, `acs-render://sub/${hash}.mp4`, `acs-render://${hash.toUpperCase()}.mp4`, `acs-render://${hash}.mov`, `render://${hash}.mp4`, `file:///var/renders/${hash}.mp4`, `/var/renders/${hash}.mp4`, `acs-render://${hash}.mp4\0`, '']) {
      expect(code(() => resolveRenderUri(bad, '/var/renders')), bad).toBe('INVALID_URI');
    }
    expect(code(() => renderUri('../x'))).toBe('INVALID_URI');
  });
});

describe('runProcess', () => {
  const node = process.execPath;
  it('passes arguments verbatim — no shell ever interprets them', async () => {
    const evil = ['$(echo pwned)', '`id`', 'a; echo b', '"quoted" \'single\'', '&& exit 7 |', '$HOME', '한글 텍스트', '*'];
    const r = await runProcess(node, ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', ...evil], { timeoutMs: 20_000 });
    expect(JSON.parse(r.stdout)).toEqual(evil);
  });
  it('gives the child a minimal environment (no application secrets)', async () => {
    process.env.ACS_RENDER_TEST_SECRET = 'do-not-leak';
    try {
      const r = await runProcess(node, ['-e', 'process.stdout.write(String(process.env.ACS_RENDER_TEST_SECRET))'], { timeoutMs: 20_000 });
      expect(r.stdout).toBe('undefined');
    } finally {
      delete process.env.ACS_RENDER_TEST_SECRET;
    }
  });
  it('kills on timeout', async () => {
    const started = Date.now();
    const err = await runProcess(node, ['-e', 'setInterval(() => {}, 1000)'], { timeoutMs: 200 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MediaProcessError);
    expect(err).toMatchObject({ code: 'TIMEOUT', signal: 'SIGKILL' });
    expect(Date.now() - started).toBeLessThan(10_000);
  });
  it('reports non-zero exits with a bounded stderr tail', async () => {
    const err = await runProcess(node, ['-e', 'process.stderr.write("x".repeat(200000) + "\\nTHE-END"); process.exitCode = 3'], { timeoutMs: 20_000, stderrTailBytes: 1024 }).catch((e: unknown) => e) as MediaProcessError;
    expect(err).toBeInstanceOf(MediaProcessError);
    expect(err).toMatchObject({ code: 'EXIT_NONZERO', exitCode: 3 });
    expect(err.stderrTail.length).toBeLessThanOrEqual(1024);
    expect(err.stderrTail.endsWith('THE-END')).toBe(true);
    expect(err.message).toContain('THE-END');
  });
  it('caps stdout and reports a missing executable', async () => {
    await expect(runProcess(node, ['-e', 'process.stdout.write("y".repeat(1 << 20)); setInterval(() => {}, 1000)'], { timeoutMs: 20_000, maxStdoutBytes: 1024 })).rejects.toMatchObject({ code: 'OUTPUT_LIMIT' });
    await expect(runProcess('/nonexistent/acs-ffmpeg', ['-version'], { timeoutMs: 5_000 })).rejects.toMatchObject({ code: 'SPAWN_FAILED' });
    expect(() => runProcess(node, ['a\0b'], { timeoutMs: 1000 })).toThrow(TypeError);
  });
});

describe('text overlays', () => {
  const { width: W, height: H } = DELIVERY_SPEC;
  const zone = safeZoneRect('shorts-reels-v1', W, H);
  const base = { width: W, height: H, safeZoneProfile: 'shorts-reels-v1' } as const;
  const inside = (r: { x: number; y: number; width: number; height: number }): boolean =>
    r.x >= zone.x && r.y >= zone.y && r.x + r.width <= zone.x + zone.width && r.y + r.height <= zone.y + zone.height;

  it('safe zone: top 14 % and bottom 20 % of Shorts/Reels are never drawable', () => {
    expect(SAFE_ZONES['shorts-reels-v1']).toMatchObject({ top: 0.14, bottom: 0.2 });
    expect(zone.y).toBeGreaterThanOrEqual(H * 0.14);
    expect(zone.y + zone.height).toBeLessThanOrEqual(H * 0.8);
    expect(zone.x).toBeGreaterThan(0);
    expect(zone.x + zone.width).toBeLessThan(W);
    expect(code(() => safeZoneRect('tiktok-v9', W, H))).toBe('INVALID_SPEC');
  });
  it('escapes markup and drops control characters', () => {
    expect(escapePangoText('<b>a</b> & "b"\r\nc\td\u0000\u001b')).toBe('&lt;b&gt;a&lt;/b&gt; &amp; "b"\nc d');
  });
  it('lays out disclosure, captions and CTA inside the safe zone without overlap', async () => {
    const o = await rasteriseTextOverlays({ ...base, clipTexts: ['촉촉한 수분 크림, 하루 종일 보습', '', '지금 구매하기'], disclosures: ['광고 · 유료 광고 포함', 'AI로 생성된 영상입니다'], cta: '지금 구매하기' });
    expect(o.map((x) => [x.kind, x.clipIndex])).toEqual([['disclosure', null], ['caption', 0], ['cta', 2]]); // CTA scene text is not drawn twice
    for (const x of o) {
      expect(inside(x), `${x.kind} inside safe zone`).toBe(true);
      expect(x.x % 2 + x.y % 2 + x.width % 2 + x.height % 2).toBe(0);
      expect(x.png.subarray(1, 4).toString('latin1')).toBe('PNG');
      expect(x.png.readUInt32BE(16)).toBe(x.width);
      expect(x.png.readUInt32BE(20)).toBe(x.height);
    }
    const [disclosure, caption] = o;
    expect(disclosure!.y).toBe(zone.y);
    expect(caption!.y + caption!.height).toBe(zone.y + zone.height);
    expect(disclosure!.y + disclosure!.height).toBeLessThan(caption!.y);
  });
  it('shows the CTA under the caption of the last clip when no clip carries the CTA text', async () => {
    const o = await rasteriseTextOverlays({ ...base, clipTexts: ['첫 장면', '마지막 장면'], disclosures: [], cta: '자세히 보기' });
    expect(o.map((x) => [x.kind, x.clipIndex])).toEqual([['caption', 0], ['cta', 1], ['caption', 1]]);
    const cta = o[1]!, last = o[2]!;
    expect(last.y + last.height).toBeLessThan(cta.y);
    expect(await rasteriseTextOverlays({ ...base, clipTexts: ['', '  '], disclosures: [' '], cta: '' })).toEqual([]);
  });
  it('wraps and shrinks long text; refuses text that cannot be legible inside the safe zone', async () => {
    const long = '수분 가득한 크림으로 하루 종일 촉촉하게, 민감한 피부에도 순하게 사용할 수 있어요. '.repeat(3);
    const [caption] = await rasteriseTextOverlays({ ...base, clipTexts: [long], disclosures: [], cta: null });
    expect(inside(caption!)).toBe(true);
    expect(caption!.height).toBeGreaterThan(200); // several lines
    await expect(rasteriseTextOverlays({ ...base, clipTexts: ['가나다라마바사 '.repeat(200)], disclosures: [], cta: null })).rejects.toMatchObject({ code: 'TEXT_OVERFLOW' });
    await expect(rasteriseTextOverlays({ ...base, clipTexts: ['a'], disclosures: ['법적 고지 '.repeat(100)], cta: null })).rejects.toMatchObject({ code: 'TEXT_OVERFLOW' });
  });
});

describe('existing API is intact', () => {
  it('MockRenderer still returns a spec-derived probe; parseFrameRate handles ffprobe rationals', async () => {
    const out = await new MockRenderer().render(spec([1000, 2000]));
    expect(out.probe).toMatchObject({ width: 1080, height: 1920, fps: 30, durationMs: 3000, decodedOk: true });
    expect(out.uri.startsWith('render://')).toBe(true);
    expect([parseFrameRate('30/1'), parseFrameRate('30000/1001'), parseFrameRate('0/0'), parseFrameRate(undefined), parseFrameRate('25')]).toEqual([30, 29.97, 0, 0, 25]);
  });
});
