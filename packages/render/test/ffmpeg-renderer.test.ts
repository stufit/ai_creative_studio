import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashJson, sha256Hex, type Scene } from '@acs/contracts';
import sharp from 'sharp';
import { DELIVERY_SPEC, frameToleranceMs, technicalIssues } from '@acs/quality';
import {
  EDIT_TEMPLATE_VERSION, type EditSpec, FfmpegRenderer, type FfmpegRendererOptions, MediaProcessError, type PixelRect, type RenderDiagnostics, RenderError,
  ffmpegAvailable, inspectMedia, isFaststartMp4, probeMedia, rasteriseTextOverlays, resolveRenderUri, runProcess,
} from '../src';

/**
 * Real FFmpeg renders (A26, T14). Fixtures are generated at test time with lavfi; nothing binary is committed.
 * Point FFMPEG_PATH / FFPROBE_PATH at the binaries when they are not on PATH.
 */
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';
const TOOLS = { ffmpegPath: FFMPEG, ffprobePath: FFPROBE };
const HAS_FFMPEG = await ffmpegAvailable(TOOLS);
if (!HAS_FFMPEG) console.warn('[@acs/render] SKIPPING FfmpegRenderer tests: ffmpeg/ffprobe not found (install FFmpeg or set FFMPEG_PATH / FFPROBE_PATH).');

const T = 120_000; // generous: other suites share the CPU
const { width: W, height: H, fps: FPS } = DELIVERY_SPEC;

describe.skipIf(!HAS_FFMPEG)('FfmpegRenderer [requires ffmpeg + ffprobe]', () => {
  let root: string, fx: string, workDir: string;
  const sha: Record<string, string> = {};
  let outSeq = 0;

  const ffmpeg = (args: string[]): Promise<unknown> => runProcess(FFMPEG, ['-v', 'error', '-nostdin', '-y', ...args], { timeoutMs: 60_000 });
  const lavfi = (graph: string, out: string, extra: string[] = []): Promise<unknown> => ffmpeg(['-f', 'lavfi', '-i', graph, ...extra, join(fx, out)]);
  const X264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'acs-render-test-'));
    fx = join(root, 'fixtures');
    workDir = join(root, 'work');
    await mkdir(fx);
    await Promise.all([
      lavfi('testsrc2=s=640x360:r=24:d=2', 'wide.mp4', X264), // landscape, 24 fps → cover + crop, fps conversion
      lavfi('testsrc2=s=360x640:r=60:d=0.5', 'short.mp4', X264), // 60 fps and SHORTER than its slot → last frame held
      lavfi('color=c=0x2060A0:s=400x400', 'still.png', ['-frames:v', '1']), // square still
      lavfi('sine=f=440:r=22050:d=0.5', 'tts.wav', ['-ac', '1']), // mono 22.05 kHz, shorter than its clip
      lavfi('sine=f=330:r=44100:d=4', 'bgm.wav', ['-ac', '2']), // stereo 44.1 kHz soundtrack
    ]);
    await writeFile(join(fx, 'notmedia.mp4'), 'this is not a video\n');
    for (const f of await readdir(fx)) sha[f] = createHash('sha256').update(await readFile(join(fx, f))).digest('hex');
  }, T);
  afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });

  const uriOf = (file: string): string => `fx://${file}`;
  const resolve = async (uri: string): Promise<string> => {
    if (uri === 'asset://bgm-1') return join(fx, 'bgm.wav');
    if (!uri.startsWith('fx://')) throw new Error(`unknown uri ${uri}`);
    return join(fx, uri.slice('fx://'.length));
  };
  const newOutDir = (): string => join(root, `out-${outSeq++}`);
  const renderer = (outDir: string, o: Partial<FfmpegRendererOptions> = {}): FfmpegRenderer =>
    new FfmpegRenderer({ resolve, outDir, workDir, ...TOOLS, encode: { preset: 'ultrafast' }, ...o });
  const files = async (dir: string): Promise<string[]> => (existsSync(dir) ? readdir(dir) : []);

  interface ClipIn { file: string; durationMs: number; text?: string; audio?: string }
  const makeSpec = (clips: ClipIn[], extra: Partial<EditSpec> = {}): EditSpec => {
    let t = 0;
    const out = clips.map((c, z) => {
      const clip = { sceneId: `s${z + 1}`, startMs: t, durationMs: c.durationMs, sourceUri: uriOf(c.file), sourceSha256: sha[c.file] ?? '0'.repeat(64), audioUri: c.audio ? uriOf(c.audio) : undefined, onScreenText: c.text ?? '', zOrder: z };
      t += c.durationMs;
      return clip;
    });
    return { templateVersion: EDIT_TEMPLATE_VERSION, ...DELIVERY_SPEC, durationMs: t, clips: out, disclosures: [], caption: '', cta: null, soundtrack: null, safeZoneProfile: 'shorts-reels-v1', ...extra };
  };
  const expectation = (durationMs: number) => ({ ...DELIVERY_SPEC, durationMs, toleranceMs: frameToleranceMs(FPS) });

  /** Frame `n` as 8-bit grey, `w`×`h`. */
  const greyFrame = async (file: string, n: number, w: number = W, h: number = H): Promise<Buffer> => {
    const raw = join(root, `frame-${randomBytes(4).toString('hex')}.raw`);
    await ffmpeg(['-i', file, '-vf', `select='eq(n,${n})',scale=${w}:${h}`, '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', raw]);
    const buf = await readFile(raw);
    await rm(raw);
    expect(buf.length).toBe(w * h);
    return buf;
  };
  const meanAbsDiff = (a: Buffer, b: Buffer, r: PixelRect = { x: 0, y: 0, width: W, height: H }, stride: number = W): number => {
    let sum = 0;
    for (let y = r.y; y < r.y + r.height; y++) for (let x = r.x; x < r.x + r.width; x++) sum += Math.abs(a[y * stride + x]! - b[y * stride + x]!);
    return sum / (r.width * r.height);
  };
  /** RMS (0..1) of the mixed-down audio between two times. */
  const rms = async (file: string, fromSec: number, toSec: number): Promise<number> => {
    const raw = join(root, `pcm-${randomBytes(4).toString('hex')}.raw`);
    await ffmpeg(['-i', file, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', raw]);
    const buf = await readFile(raw);
    await rm(raw);
    let sum = 0, n = 0;
    for (let i = Math.floor(fromSec * 8000); i < Math.floor(toSec * 8000) && i * 2 + 1 < buf.length; i++, n++) sum += (buf.readInt16LE(i * 2) / 32768) ** 2;
    return Math.sqrt(sum / Math.max(1, n));
  };

  const KOREAN_3S = (): EditSpec => makeSpec(
    [
      { file: 'wide.mp4', durationMs: 1000, text: '촉촉한 수분 크림, 하루 종일 보습', audio: 'tts.wav' },
      { file: 'short.mp4', durationMs: 1000, text: '피부과 테스트 완료' },
      { file: 'still.png', durationMs: 1000, text: '지금 구매하기' },
    ],
    { disclosures: [{ code: 'AD', text: '광고 · 유료 광고 포함' }, { code: 'AI', text: 'AI로 생성된 영상입니다' }], cta: { destinationId: 'dest-1', text: '지금 구매하기' }, soundtrack: { assetId: 'bgm-1', sha256: sha['bgm.wav']! } },
  );

  it('materializes a locked PNG, preserves the unscaled product pixels, and renders it by file hash', async () => {
    const outDir = newOutDir();
    const r = renderer(outDir);
    const png = await sharp({ create: { width: 20, height: 12, channels: 4, background: '#23579ba7' } }).png().toBuffer();
    const scene: Scene = {
      sceneId: 's1', startMs: 0, durationMs: 1000, purpose: 'DEMO', characterIds: [],
      visualDescription: '', dialogue: '', imagePrompt: '', videoPrompt: '', productAssetIds: ['product'],
      claimIds: [], renderStrategy: 'LOCKED_COMPOSITE', onScreenText: '', fictionalDepiction: false, audioStrategy: 'SILENT',
    };
    const c = await r.composite({ scene, productAssetId: 'product', sourceBytes: png, backgroundSha256: null });
    expect(c.manifest.sourceSha256).toBe(sha256Hex(png));
    const renderedPng = await readFile(join(outDir, 'composites', `${c.sha256}.png`));
    expect(sha256Hex(renderedPng)).toBe(c.sha256);
    const product = await sharp(renderedPng).extract({ left: 530, top: 1050, width: 20, height: 12 }).raw().toBuffer();
    expect(product).toEqual(await sharp(png).raw().toBuffer());
    const spec = makeSpec([{ file: 'still.png', durationMs: 1000 }]);
    spec.clips[0] = { ...spec.clips[0]!, sourceUri: c.uri, sourceSha256: c.sha256 };
    const output = await r.render(spec);
    expect(output.probe).toMatchObject({ width: 1080, height: 1920, fps: 30, videoCodec: 'h264', audioCodec: 'aac', decodedOk: true });

    const background = await sharp({ create: { width: 32, height: 56, channels: 3, background: '#b42231' } }).png().toBuffer();
    const opaqueProduct = await sharp({ create: { width: 20, height: 12, channels: 4, background: '#23579b' } }).png().toBuffer();
    // The white right half hides the foreground. The black left half preserves the original product pixels.
    const mask = await sharp(Buffer.from([0, 255]), { raw: { width: 2, height: 1, channels: 1 } }).png().toBuffer();
    const layered = await r.composite({
      scene, productAssetId: 'product', sourceBytes: opaqueProduct, backgroundSha256: sha256Hex(background),
      backgroundBytes: background, occlusionBytes: mask,
    });
    expect(layered.manifest).toMatchObject({ backgroundSha256: sha256Hex(background), occlusionSha256: sha256Hex(mask) });
    const layeredPng = join(outDir, 'composites', `${layered.sha256}.png`);
    const pixels = await sharp(layeredPng).extract({ left: 539, top: 1050, width: 2, height: 1 }).removeAlpha().raw().toBuffer();
    expect([...pixels]).toEqual([0x23, 0x57, 0x9b, 0xb4, 0x22, 0x31]);
    await expect(r.composite({
      scene, productAssetId: 'product', sourceBytes: png, backgroundSha256: '0'.repeat(64), backgroundBytes: background,
    })).rejects.toMatchObject({ code: 'SOURCE_HASH_MISMATCH' });
  }, T);

  it('composites over a generated backdrop by URI, checks its hash and keeps the product pixels', async () => {
    const outDir = newOutDir();
    const r = renderer(outDir);
    const product = await sharp({ create: { width: 20, height: 12, channels: 4, background: '#23579b' } }).png().toBuffer();
    const scene: Scene = {
      sceneId: 's1', startMs: 0, durationMs: 1000, purpose: 'CTA', characterIds: [],
      visualDescription: '', dialogue: '', imagePrompt: '', videoPrompt: '', productAssetIds: ['product'],
      claimIds: [], renderStrategy: 'LOCKED_COMPOSITE', onScreenText: '', fictionalDepiction: false, audioStrategy: 'SILENT',
    };
    const c = await r.composite({ scene, productAssetId: 'product', sourceBytes: product, backgroundSha256: sha['still.png']!, backgroundUri: uriOf('still.png') });
    expect(c.manifest).toMatchObject({ sourceSha256: sha256Hex(product), backgroundSha256: sha['still.png'] });
    const png = join(outDir, 'composites', `${c.sha256}.png`);
    expect(await sharp(png).extract({ left: 530, top: 1050, width: 20, height: 12 }).removeAlpha().raw().toBuffer())
      .toEqual(await sharp(product).removeAlpha().raw().toBuffer());
    const corner = [...await sharp(png).extract({ left: 10, top: 10, width: 1, height: 1 }).removeAlpha().raw().toBuffer()];
    [0x20, 0x60, 0xa0].forEach((v, i) => expect(Math.abs(corner[i]! - v)).toBeLessThanOrEqual(2)); // backdrop colour (lavfi PNG, ±rounding)
    // The contact shadow darkens the backdrop just under the product, never the product itself.
    const under = await sharp(png).extract({ left: 540, top: 1060, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
    expect(under[2]!).toBeLessThan(0xa0);
    await expect(r.composite({ scene, productAssetId: 'product', sourceBytes: product, backgroundSha256: '0'.repeat(64), backgroundUri: uriOf('still.png') }))
      .rejects.toMatchObject({ code: 'SOURCE_HASH_MISMATCH' });
  }, T);

  it('A26 (3 s): 3-scene spec renders to the delivery contract and passes the technical gate', async () => {
    const outDir = newOutDir(), spec = KOREAN_3S();
    const diagnostics: RenderDiagnostics[] = [];
    const r = renderer(outDir, { onDiagnostics: (d) => diagnostics.push(d) });
    const out = await r.render(spec);
    expect(diagnostics).toMatchObject([{ editSpecHash: out.editSpecHash, ffmpegStderr: '' }]); // clean encode: FFmpeg reported nothing

    expect(out.probe).toMatchObject({ width: 1080, height: 1920, fps: 30, videoCodec: 'h264', audioCodec: 'aac', decodedOk: true });
    expect(Math.abs(out.probe.durationMs - 3000)).toBeLessThanOrEqual(frameToleranceMs(FPS));
    expect(technicalIssues(out.probe, expectation(3000))).toEqual([]);

    expect(out.editSpecHash).toBe(hashJson(spec));
    expect(out.uri).toBe(`acs-render://${out.editSpecHash}.mp4`);
    const path = resolveRenderUri(out.uri, outDir);
    expect(path).toBe(r.outputPath(spec));
    const bytes = await readFile(path);
    expect(out.bytes).toBe(bytes.length);
    expect(out.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));

    // Independent re-probe of the published file: stream-level contract.
    const insp = await inspectMedia(path, TOOLS);
    expect(insp.probe).toEqual(out.probe);
    expect(insp.video).toMatchObject({ codec: 'h264', pixFmt: 'yuv420p', avgFrameRate: '30/1', frames: 90 });
    expect(insp.audio).toMatchObject({ codec: 'aac', sampleRate: 48000, channels: 2 });
    expect(await isFaststartMp4(path)).toBe(true);

    // Only the published file remains: no temp output, no work directory.
    expect(await files(outDir)).toEqual([`${out.editSpecHash}.mp4`]);
    expect(await files(workDir)).toEqual([]);
  }, T);

  it('A26 (30 s): 30-second render keeps the contract length', async () => {
    const outDir = newOutDir();
    const spec = makeSpec(
      [{ file: 'wide.mp4', durationMs: 10000, text: '첫 번째 장면', audio: 'tts.wav' }, { file: 'still.png', durationMs: 10000, text: '두 번째 장면' }, { file: 'short.mp4', durationMs: 10000, text: '세 번째 장면' }],
      { disclosures: [{ code: 'AD', text: '광고' }], soundtrack: { assetId: 'bgm-1', sha256: sha['bgm.wav']! } },
    );
    const out = await renderer(outDir).render(spec);
    expect(technicalIssues(out.probe, expectation(30000))).toEqual([]);
    expect(out.probe).toMatchObject({ durationMs: 30000, audioCodec: 'aac', decodedOk: true });
    const insp = await inspectMedia(resolveRenderUri(out.uri, outDir), TOOLS);
    expect(insp.video?.frames).toBe(900);
    expect(Math.abs((insp.audio?.durationMs ?? 0) - 30000)).toBeLessThanOrEqual(frameToleranceMs(FPS));
  }, T);

  it('frame-quantises odd durations without drift (3333 + 3333 + 3334 ms → 300 frames)', async () => {
    const outDir = newOutDir();
    const out = await renderer(outDir).render(makeSpec([{ file: 'still.png', durationMs: 3333 }, { file: 'still.png', durationMs: 3333 }, { file: 'still.png', durationMs: 3334 }]));
    expect(technicalIssues(out.probe, expectation(10000))).toEqual([]);
    expect((await inspectMedia(resolveRenderUri(out.uri, outDir), TOOLS)).video?.frames).toBe(300);
  }, T);

  it('a source shorter than its slot holds its last frame (no loop); the next clip starts on its exact frame', async () => {
    const outDir = newOutDir();
    const out = await renderer(outDir).render(makeSpec([{ file: 'short.mp4', durationMs: 2000 }, { file: 'still.png', durationMs: 1000 }]));
    const path = resolveRenderUri(out.uri, outDir);
    // short.mp4 is 0.5 s → output frames 0..14 play, 15..59 hold the last source frame, 60.. is the still.
    const [first, played, heldA, heldB, next] = await Promise.all([0, 7, 20, 59, 60].map((n) => greyFrame(path, n, 270, 480)));
    const d = (a: Buffer, b: Buffer): number => meanAbsDiff(a, b, { x: 0, y: 0, width: 270, height: 480 }, 270);
    expect(d(heldA!, heldB!)).toBeLessThan(0.5); // frozen
    expect(d(first!, played!)).toBeGreaterThan(1); // the source itself moves
    expect(d(heldB!, first!)).toBeGreaterThan(1); // …and was not restarted
    expect(d(heldB!, next!)).toBeGreaterThan(10); // hard cut to the next clip at frame 60
  }, T);

  it('text overlays are composited inside the safe zone and the disclosure stays for the whole video', async () => {
    const texts = { disclosures: [{ code: 'AD', text: '광고 · 유료 광고 포함' }], cta: { destinationId: 'd', text: '자세히 보기' } };
    const withText = makeSpec([{ file: 'still.png', durationMs: 1000, text: '촉촉한 수분 크림' }, { file: 'still.png', durationMs: 1000, text: '오늘만 특가' }], texts);
    const noText = makeSpec([{ file: 'still.png', durationMs: 1000 }, { file: 'still.png', durationMs: 1000 }]);
    const outDir = newOutDir(), r = renderer(outDir);
    const [a, b] = await Promise.all([r.render(withText), r.render(noText)]);
    expect(a.editSpecHash).not.toBe(b.editSpecHash);
    const pa = resolveRenderUri(a.uri, outDir), pb = resolveRenderUri(b.uri, outDir);

    const overlays = await rasteriseTextOverlays({ width: W, height: H, safeZoneProfile: 'shorts-reels-v1', clipTexts: ['촉촉한 수분 크림', '오늘만 특가'], disclosures: ['광고 · 유료 광고 포함'], cta: '자세히 보기' });
    const find = (kind: string, clipIndex: number | null): PixelRect => {
      const o = overlays.find((x) => x.kind === kind && x.clipIndex === clipIndex);
      if (!o) throw new Error(`no ${kind} overlay for clip ${clipIndex}`);
      return o;
    };
    const disclosure = find('disclosure', null), caption0 = find('caption', 0), caption1 = find('caption', 1), cta = find('cta', 1);
    expect(overlays.some((o) => o.kind === 'cta' && o.clipIndex === 0)).toBe(false);

    const top = { x: 0, y: 0, width: W, height: Math.floor(H * 0.14) };
    const bottom = { x: 0, y: Math.ceil(H * 0.8), width: W, height: H - Math.ceil(H * 0.8) };
    const textFrames = new Map<number, Buffer>();
    for (const [frame, visible] of [[0, [disclosure, caption0]], [29, [disclosure, caption0]], [30, [disclosure, caption1, cta]], [59, [disclosure, caption1, cta]]] as const) {
      const [fa, fb] = await Promise.all([greyFrame(pa, frame), greyFrame(pb, frame)]);
      textFrames.set(frame, fa);
      for (const rect of visible) expect(meanAbsDiff(fa, fb, rect), `frame ${frame}: overlay drawn`).toBeGreaterThan(8);
      expect(meanAbsDiff(fa, fb, top), `frame ${frame}: top UI band untouched`).toBeLessThan(0.5);
      expect(meanAbsDiff(fa, fb, bottom), `frame ${frame}: bottom UI band untouched`).toBeLessThan(0.5);
    }
    // Per-clip text switches exactly on the clip boundary (frame 30), not a frame early or late.
    expect(meanAbsDiff(textFrames.get(0)!, textFrames.get(29)!)).toBeLessThan(0.5);
    expect(meanAbsDiff(textFrames.get(30)!, textFrames.get(59)!)).toBeLessThan(0.5);
    expect(meanAbsDiff(textFrames.get(29)!, textFrames.get(30)!, caption1)).toBeGreaterThan(8);
  }, T);

  it('audio: clip audio sits at its clip start and is padded with silence; soundtrack runs underneath at lower gain', async () => {
    const outDir = newOutDir(), r = renderer(outDir);
    // tts.wav = 0.5 s sine. Clip 1 silent, clip 2 (1.0–2.0 s) has it.
    const voice = await r.render(makeSpec([{ file: 'still.png', durationMs: 1000 }, { file: 'still.png', durationMs: 1000, audio: 'tts.wav' }]));
    const pv = resolveRenderUri(voice.uri, outDir);
    const src = await rms(join(fx, 'tts.wav'), 0.1, 0.4);
    expect(src).toBeGreaterThan(0.05);
    expect(await rms(pv, 0.1, 0.9)).toBeLessThan(0.001); // no audio → real silence, but the stream exists
    const voiced = await rms(pv, 1.1, 1.4);
    expect(voiced).toBeGreaterThan(src * 0.6);
    expect(voiced).toBeLessThan(src * 1.2);
    expect(await rms(pv, 1.6, 1.95)).toBeLessThan(0.001); // audio shorter than the clip → silence, not a loop

    // Soundtrack only: −14 dB by default → ×0.2 of the source level.
    const bed = await r.render(makeSpec([{ file: 'still.png', durationMs: 2000 }], { soundtrack: { assetId: 'bgm-1', sha256: sha['bgm.wav']! } }));
    const ratio = (await rms(resolveRenderUri(bed.uri, outDir), 0.2, 1.2)) / (await rms(join(fx, 'bgm.wav'), 0.2, 1.2));
    expect(ratio).toBeGreaterThan(0.15);
    expect(ratio).toBeLessThan(0.25);
    expect(bed.probe.audioCodec).toBe('aac');
  }, T);

  it('T14: full decode — an intact file is ok, truncated / corrupted / non-media files report decodedOk=false', async () => {
    const outDir = newOutDir();
    const out = await renderer(outDir).render(makeSpec([{ file: 'wide.mp4', durationMs: 2000 }]));
    const good = resolveRenderUri(out.uri, outDir);
    const bytes = await readFile(good);
    expect((await probeMedia(good, TOOLS)).decodedOk).toBe(true);

    // faststart puts moov first, so a truncated file still PROBES fine — only the full decode catches it.
    const truncated = join(root, 'truncated.mp4');
    await writeFile(truncated, bytes.subarray(0, Math.floor(bytes.length * 0.6)));
    const tp = await inspectMedia(truncated, TOOLS);
    expect(tp.probe).toMatchObject({ width: 1080, height: 1920, videoCodec: 'h264', decodedOk: false });
    expect(tp.decodeErrors).not.toBe('');
    expect(technicalIssues(tp.probe, expectation(2000))).toContain('DECODE_FAILED');

    const corrupt = join(root, 'corrupt.mp4');
    const damaged = Buffer.from(bytes);
    damaged.fill(0xff, Math.floor(bytes.length * 0.5), Math.floor(bytes.length * 0.5) + 8192);
    await writeFile(corrupt, damaged);
    expect((await probeMedia(corrupt, TOOLS)).decodedOk).toBe(false);

    const garbage = join(root, 'garbage.mp4');
    await writeFile(garbage, randomBytes(4096));
    expect(await probeMedia(garbage, TOOLS)).toMatchObject({ decodedOk: false, width: 0, height: 0 });

    await expect(probeMedia(join(root, 'does-not-exist.mp4'), TOOLS)).rejects.toThrow(/ENOENT/);
    await expect(probeMedia('relative.mp4', TOOLS)).rejects.toThrow(/absolute/);
  }, T);

  it('missing or unreadable sources fail with a clear error and leave no output behind', async () => {
    const outDir = newOutDir(), r = renderer(outDir);
    const missing = makeSpec([{ file: 'still.png', durationMs: 1000 }, { file: 'nope.mp4', durationMs: 1000 }]);
    const err = await r.render(missing).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RenderError);
    expect((err as RenderError).code).toBe('SOURCE_NOT_FOUND');
    expect((err as RenderError).message).toContain('fx://nope.mp4');
    expect((err as RenderError).message).toContain('s2');

    // Resolver rejects the URI.
    const foreign = makeSpec([{ file: 'still.png', durationMs: 1000 }]);
    foreign.clips[0]!.sourceUri = 'https://example.invalid/x.mp4';
    await expect(r.render(foreign)).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' });

    // Bytes differ from the hash recorded in the spec.
    const tampered = makeSpec([{ file: 'still.png', durationMs: 1000 }]);
    tampered.clips[0]!.sourceSha256 = sha['wide.mp4']!;
    await expect(r.render(tampered)).rejects.toMatchObject({ code: 'SOURCE_HASH_MISMATCH' });
    const wrongBgm = makeSpec([{ file: 'still.png', durationMs: 1000 }], { soundtrack: { assetId: 'bgm-1', sha256: 'f'.repeat(64) } });
    await expect(r.render(wrongBgm)).rejects.toMatchObject({ code: 'SOURCE_HASH_MISMATCH' });

    // File exists, hash matches, but FFmpeg cannot decode it → process error carrying stderr.
    const undecodable = await r.render(makeSpec([{ file: 'notmedia.mp4', durationMs: 1000 }])).catch((e: unknown) => e);
    expect(undecodable).toBeInstanceOf(MediaProcessError);
    expect((undecodable as MediaProcessError).code).toBe('EXIT_NONZERO');
    expect((undecodable as MediaProcessError).stderrTail).not.toBe('');

    expect(await files(outDir)).toEqual([]);
    expect(await files(workDir)).toEqual([]);
  }, T);

  it('paths and text with quotes, semicolons, $() and backticks are data, never shell or FFmpeg syntax', async () => {
    const marker = `acs_render_pwned_${randomBytes(4).toString('hex')}`;
    const evilDir = join(fx, `we ird; $(touch ${marker}) "q" 'x' \`touch ${marker}\` %03d [0:v]`);
    await mkdir(evilDir);
    const evilName = `-i $(touch ${marker});'".mp4`;
    await copyFile(join(fx, 'short.mp4'), join(evilDir, evilName));
    const evilPng = `still %d ; touch ${marker} .png`;
    await copyFile(join(fx, 'still.png'), join(evilDir, evilPng));
    const outDir = newOutDir();
    const r = renderer(outDir, { resolve: async (uri) => (uri === 'evil://video' ? join(evilDir, evilName) : uri === 'evil://still' ? join(evilDir, evilPng) : resolve(uri)) });

    const text = `특가 "50%" '할인'; $(touch ${marker}) \`touch ${marker}\` && touch ${marker} | <b>bold</b> &amp; %{pts} [in]overlay,drawtext=text=x\\`;
    const spec = makeSpec([{ file: 'short.mp4', durationMs: 1000, text }, { file: 'still.png', durationMs: 1000, text }], { disclosures: [{ code: 'AD', text: `광고; $(touch ${marker})` }] });
    spec.clips[0]!.sourceUri = 'evil://video';
    spec.clips[1]!.sourceUri = 'evil://still';
    const out = await r.render(spec);
    expect(technicalIssues(out.probe, expectation(2000))).toEqual([]);

    for (const dir of [process.cwd(), fx, evilDir, outDir, workDir, root, tmpdir()]) expect(existsSync(join(dir, marker)), `${dir}/${marker}`).toBe(false);
    expect(await files(outDir)).toEqual([`${out.editSpecHash}.mp4`]);
  }, T);

  it('the wall-clock timeout kills FFmpeg and leaves nothing behind', async () => {
    const outDir = newOutDir();
    const spec = makeSpec([{ file: 'wide.mp4', durationMs: 10000, text: '오래 걸리는 렌더' }, { file: 'wide.mp4', durationMs: 10000 }, { file: 'wide.mp4', durationMs: 10000 }]);
    const started = Date.now();
    const err = await renderer(outDir, { timeoutMs: 150, encode: { preset: 'veryslow' } }).render(spec).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MediaProcessError);
    expect((err as MediaProcessError).code).toBe('TIMEOUT');
    expect((err as MediaProcessError).signal).toBe('SIGKILL');
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(await files(outDir)).toEqual([]);
    expect(await files(workDir)).toEqual([]);
  }, T);

  it('re-rendering a spec (sequentially and concurrently) is reproducible and never corrupts the published file', async () => {
    const outDir = newOutDir(), r = renderer(outDir), spec = KOREAN_3S();
    const first = await r.render(spec);
    const path = resolveRenderUri(first.uri, outDir);
    const [a, b] = await Promise.all([r.render(spec), r.render(spec)]);
    for (const o of [a, b]) expect(o).toEqual(first); // same uri, sha256, bytes, probe
    expect(await files(outDir)).toEqual([`${first.editSpecHash}.mp4`]);
    expect(createHash('sha256').update(await readFile(path)).digest('hex')).toBe(first.sha256);
    expect((await probeMedia(path, TOOLS)).decodedOk).toBe(true);

    // A failing render of the same spec (timeout) must not touch what is already published.
    await expect(renderer(outDir, { timeoutMs: 1 }).render(spec)).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(createHash('sha256').update(await readFile(path)).digest('hex')).toBe(first.sha256);
    expect(await files(workDir)).toEqual([]);
  }, T);
});
