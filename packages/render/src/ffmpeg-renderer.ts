import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, isAbsolute, join, resolve as resolvePath, sep } from 'node:path';
import { hashJson, sha256Hex } from '@acs/contracts';
import sharp from 'sharp';
import { opticsDiagram } from './optics';
import { DELIVERY_SPEC, frameToleranceMs, technicalIssues } from '@acs/quality';
import { RenderError } from './errors';
import { DEFAULT_FFMPEG, DEFAULT_FFPROBE, INPUT_PROTOCOLS, inspectMedia, isFaststartMp4 } from './probe';
import { runProcess, safeMediaPath } from './process';
import { DEFAULT_FONT_FAMILY, type FontOptions, rasteriseTextOverlays } from './text';
import { type BeatLine, beatFinalArgs, beatSegmentArgs, decodeWavMono48k, encodeWavStereo16, frameExtractArgs, mixBeatAudio, validateBeat, wordTimings, writeBeatFrames } from './beat';
import { type CompositeInput, type CompositeOutput, type EditClip, type EditSpec, type RenderOutput, type Renderer, lockedComposite } from './index';

const COMPOSITE_URI_SCHEME = 'acs-composite://';
export const RENDER_URI_SCHEME = 'acs-render://';
/** Delivery audio: AAC, 48 kHz, stereo (architecture §11.1). */
export const DELIVERY_AUDIO = { codec: 'aac', sampleRate: 48_000, channels: 2 } as const;
/** URI handed to `resolve` for the soundtrack when no `resolveSoundtrack` is configured: `asset://<assetId>`. */
export const soundtrackUri = (assetId: string): string => `asset://${assetId}`;

export interface EncodeOptions {
  /** libx264 preset. Default `medium`; tests use `ultrafast`. */
  preset?: string;
  /** libx264 constant rate factor. Default 20. */
  crf?: number;
  /** AAC bitrate. Default 192 kbit/s. */
  audioBitrateKbps?: number;
  /** Caps encoder and filter threads (CPU limit). Default: FFmpeg decides. */
  threads?: number;
}

export interface FfmpegRendererOptions {
  /**
   * Maps a URI from the edit spec (clip `sourceUri`, clip `audioUri`, and — unless `resolveSoundtrack` is given —
   * `asset://<assetId>` for the soundtrack) to an ABSOLUTE path of a local file. Must reject URIs it does not own.
   */
  resolve: (uri: string) => Promise<string>;
  /** Optional dedicated resolver for `spec.soundtrack`. The file's sha256 is always checked against the spec. */
  resolveSoundtrack?: (soundtrack: { assetId: string; sha256: string }) => Promise<string>;
  /** Finished renders are published here as `<editSpecHash>.mp4`. */
  outDir: string;
  /** Parent of the per-render temp directory (default: the OS temp dir). The per-render directory is always removed. */
  workDir?: string;
  ffmpegPath?: string;
  ffprobePath?: string;
  /** Wall-clock limit of the encode. Default 10 min. FFmpeg is SIGKILLed when it is exceeded. */
  timeoutMs?: number;
  /** Wall-clock limit of each validation pass (ffprobe, full decode). Default 2 min. */
  probeTimeoutMs?: number;
  fonts?: FontOptions;
  encode?: EncodeOptions;
  /** Gain of the soundtrack under the per-clip audio. Default −14 dB. */
  soundtrackGainDb?: number;
  /** Check every clip source against `clip.sourceSha256` before rendering. Default true. */
  verifySourceHashes?: boolean;
  /**
   * Called after a successful render. `ffmpegStderr` is what FFmpeg printed at error level while still exiting 0
   * (e.g. a source with a damaged tail, whose last good frame was then held) — log it; it is empty for a clean encode.
   */
  onDiagnostics?: (d: RenderDiagnostics) => void;
}
export interface RenderDiagnostics { editSpecHash: string; ffmpegStderr: string; encodeMs: number; totalMs: number }

// ───────────────────────────── timeline ─────────────────────────────

export interface TimelineClip { clip: EditClip; startFrame: number; frames: number }
export interface Timeline { clips: TimelineClip[]; totalFrames: number; totalMs: number }

/**
 * Order the clips (`startMs`, then `zOrder`) and quantise them to frames. Frame boundaries are derived from the
 * cumulative millisecond positions, so rounding never accumulates: the total is always round(totalMs × fps / 1000).
 * The timeline must be contiguous from 0 (the storyboard contract); gaps and overlaps are rejected, not guessed at.
 */
export function planTimeline(spec: EditSpec): Timeline {
  const bad = (m: string): never => { throw new RenderError('INVALID_SPEC', m); };
  const posInt = (n: number): boolean => Number.isInteger(n) && n > 0;
  if (!posInt(spec.width) || !posInt(spec.height) || spec.width % 2 || spec.height % 2 || spec.width > 8192 || spec.height > 8192) bad(`Unsupported frame size ${spec.width}x${spec.height}`);
  if (!posInt(spec.fps) || spec.fps > 120) bad(`Unsupported frame rate ${spec.fps}`);
  if (!spec.clips.length) bad('Edit spec has no clips');

  const ordered = [...spec.clips].sort((a, b) => a.startMs - b.startMs || a.zOrder - b.zOrder);
  const toFrame = (ms: number): number => Math.round((ms * spec.fps) / 1000);
  const clips: TimelineClip[] = [];
  let t = 0;
  for (const clip of ordered) {
    if (!posInt(clip.durationMs)) bad(`Clip ${clip.sceneId}: durationMs must be a positive integer`);
    if (clip.startMs !== t) bad(`Clip ${clip.sceneId}: startMs ${clip.startMs}, expected ${t} (timeline must be contiguous)`);
    const startFrame = toFrame(t), frames = toFrame(t + clip.durationMs) - startFrame;
    if (frames < 1) bad(`Clip ${clip.sceneId}: shorter than one frame`);
    clips.push({ clip, startFrame, frames });
    t += clip.durationMs;
  }
  if (spec.durationMs !== t) bad(`durationMs ${spec.durationMs} does not equal the sum of clip durations ${t}`);
  return { clips, totalFrames: toFrame(t), totalMs: t };
}

// ───────────────────────────── FFmpeg argv ─────────────────────────────

export interface FfmpegPlan {
  width: number; height: number; fps: number; totalFrames: number;
  clips: { videoPath: string; audioPath?: string; startFrame: number; frames: number }[];
  soundtrackPath?: string;
  /** PNG overlays; `clipIndex: null` = whole video. */
  overlays: { path: string; x: number; y: number; clipIndex: number | null }[];
  outputPath: string;
  encode?: EncodeOptions;
  soundtrackGainDb?: number;
}

const DEFAULT_SOUNDTRACK_GAIN_DB = -14;
const SOUNDTRACK_FADE_OUT_SEC = 0.5;
const sec = (n: number): string => n.toFixed(6);

/**
 * The complete FFmpeg argv for one render (a single process, one filter graph). Pure: no I/O.
 *
 * Video, per clip:  fps → scale-to-cover → centre crop → hold last frame (`tpad=stop_mode=clone`) → cut to the exact
 * frame count. A still image is a one-frame source, so it takes the same path as a video that is shorter than its
 * slot: the last frame is HELD, sources are never looped. Colours are normalised to BT.709 limited range.
 * Audio: a silent 48 kHz stereo bed of exactly the timeline length, each clip's audio trimmed to its slot and delayed
 * to its start, the soundtrack underneath at reduced gain; mixed without normalisation and peak-limited at −1 dBFS.
 *
 * No user text and no path appears inside the filter graph: files are `-i` arguments, text is pre-rasterised PNG.
 */
export function buildFfmpegArgs(p: FfmpegPlan): string[] {
  const { width: W, height: H, fps } = p;
  const SR = DELIVERY_AUDIO.sampleRate;
  const samples = (frames: number): number => Math.round((frames * SR) / fps);
  const enc = { preset: p.encode?.preset ?? 'medium', crf: p.encode?.crf ?? 20, audioBitrateKbps: p.encode?.audioBitrateKbps ?? 192, threads: p.encode?.threads };

  const inputs: string[] = [];
  let inputCount = 0;
  const addInput = (path: string, limitSec?: number): number => {
    inputs.push('-protocol_whitelist', INPUT_PROTOCOLS, ...(limitSec === undefined ? [] : ['-t', sec(limitSec)]), '-i', safeMediaPath(path));
    return inputCount++;
  };
  // Input order: clip videos, clip audios, soundtrack, overlays. `-t` stops decoding of sources longer than their slot.
  const videoIn = p.clips.map((c) => addInput(c.videoPath, c.frames / fps + 1));
  const audioIn = p.clips.map((c) => (c.audioPath ? addInput(c.audioPath, c.frames / fps + 0.1) : null));
  const soundtrackIn = p.soundtrackPath ? addInput(p.soundtrackPath, p.totalFrames / fps + 0.1) : null;
  const overlayIn = p.overlays.map((o) => addInput(o.path));

  const graph: string[] = [];
  const overlayChain = (from: string, indexes: number[], prefix: string, to: string): void => {
    let cur = from;
    indexes.forEach((oi, k) => {
      const o = p.overlays[oi]!;
      const next = k === indexes.length - 1 ? to : `${prefix}o${k}`;
      graph.push(`[${cur}][${overlayIn[oi]}:v:0]overlay=x=${o.x}:y=${o.y}:eof_action=repeat[${next}]`);
      cur = next;
    });
  };

  p.clips.forEach((c, i) => {
    const mine = p.overlays.flatMap((o, oi) => (o.clipIndex === i ? [oi] : []));
    const base = mine.length ? `c${i}` : `v${i}`;
    graph.push(
      `[${videoIn[i]}:v:0]fps=${fps},scale=${W}:${H}:force_original_aspect_ratio=increase:out_color_matrix=bt709:out_range=tv,crop=${W}:${H},setsar=1,format=yuv420p,` +
      `tpad=stop_mode=clone:stop_duration=${sec(c.frames / fps)},trim=end_frame=${c.frames},setpts=PTS-STARTPTS[${base}]`,
    );
    if (mine.length) overlayChain(base, mine, `c${i}`, `v${i}`);
  });
  const global = p.overlays.flatMap((o, oi) => (o.clipIndex === null ? [oi] : []));
  graph.push(`${p.clips.map((_, i) => `[v${i}]`).join('')}concat=n=${p.clips.length}:v=1:a=0[${global.length ? 'vcat' : 'vall'}]`);
  if (global.length) overlayChain('vcat', global, 'g', 'vall');
  graph.push(`[vall]setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv[vout]`);

  const stereo = `aresample=${SR},aformat=sample_fmts=fltp:channel_layouts=stereo`;
  const total = samples(p.totalFrames);
  const mix = ['asil'];
  graph.push(`anullsrc=r=${SR}:cl=stereo,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=end_sample=${total}[asil]`);
  p.clips.forEach((c, i) => {
    const ai = audioIn[i];
    if (ai === null || ai === undefined) return;
    graph.push(`[${ai}:a:0]${stereo},atrim=end_sample=${samples(c.frames)},asetpts=PTS-STARTPTS,adelay=delays=${samples(c.startFrame)}S:all=1[a${i}]`);
    mix.push(`a${i}`);
  });
  if (soundtrackIn !== null) {
    const totalSec = p.totalFrames / fps, fade = Math.min(SOUNDTRACK_FADE_OUT_SEC, totalSec / 2);
    graph.push(`[${soundtrackIn}:a:0]${stereo},atrim=end_sample=${total},asetpts=PTS-STARTPTS,volume=volume=${(p.soundtrackGainDb ?? DEFAULT_SOUNDTRACK_GAIN_DB).toFixed(2)}dB,afade=t=out:st=${sec(totalSec - fade)}:d=${sec(fade)}[abgm]`);
    mix.push('abgm');
  }
  graph.push(mix.length === 1
    ? `[asil]anull[aout]`
    : `${mix.map((l) => `[${l}]`).join('')}amix=inputs=${mix.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.891:level=false,aformat=sample_fmts=fltp:channel_layouts=stereo[aout]`);

  return [
    '-hide_banner', '-nostdin', '-nostats', '-loglevel', 'error', '-y',
    ...inputs,
    '-filter_complex', graph.join(';'),
    ...(enc.threads ? ['-filter_complex_threads', String(enc.threads)] : []),
    '-map', '[vout]', '-map', '[aout]',
    '-c:v', 'libx264', '-preset', enc.preset, '-crf', String(enc.crf), '-pix_fmt', 'yuv420p',
    '-r', String(fps), '-fps_mode', 'cfr', '-g', String(fps * 2), '-frames:v', String(p.totalFrames),
    ...(enc.threads ? ['-threads', String(enc.threads)] : []),
    '-c:a', 'aac', '-b:a', `${enc.audioBitrateKbps}k`, '-ar', String(SR), '-ac', String(DELIVERY_AUDIO.channels),
    // Reproducible container: no encoder banner, no creation time, no inherited metadata.
    '-map_metadata', '-1', '-map_chapters', '-1', '-fflags', '+bitexact', '-flags:v', '+bitexact', '-flags:a', '+bitexact',
    '-movflags', '+faststart', '-f', 'mp4', safeMediaPath(p.outputPath),
  ];
}

// ───────────────────────────── render URIs ─────────────────────────────

const HASH_RE = /^[0-9a-f]{64}$/;

export function renderUri(editSpecHash: string): string {
  if (!HASH_RE.test(editSpecHash)) throw new RenderError('INVALID_URI', 'editSpecHash must be 64 lowercase hex characters');
  return `${RENDER_URI_SCHEME}${editSpecHash}.mp4`;
}

/** `acs-render://<editSpecHash>.mp4` → absolute path under `outDir`. Anything else (other scheme, separators, `..`) is refused. */
/** Blurred dark ellipse centred under the product's bottom edge (SVG, rendered by sharp). */
function contactShadow(width: number, height: number, left: number, bottom: number, productWidth: number): Buffer {
  const cx = left + productWidth / 2, cy = Math.min(height - 1, bottom - 6), rx = Math.max(8, productWidth * 0.42), ry = Math.max(4, productWidth * 0.06);
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><filter id="b"><feGaussianBlur stdDeviation="${(ry * 0.8).toFixed(1)}"/></filter></defs>`
    + `<ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" fill="#000" fill-opacity="0.38" filter="url(#b)"/></svg>`);
}

export function resolveRenderUri(uri: string, outDir: string): string {
  const name = typeof uri === 'string' && uri.startsWith(RENDER_URI_SCHEME) ? uri.slice(RENDER_URI_SCHEME.length) : '';
  if (!name.endsWith('.mp4') || !HASH_RE.test(name.slice(0, -4))) throw new RenderError('INVALID_URI', `Not a render URI: ${JSON.stringify(uri)}`);
  const root = resolvePath(outDir), path = resolvePath(root, name);
  if (!path.startsWith(root + sep)) throw new RenderError('INVALID_URI', `Render URI escapes the output directory: ${JSON.stringify(uri)}`);
  return path;
}

// ───────────────────────────── renderer ─────────────────────────────

/** Extensions kept on staged inputs so FFmpeg picks the usual demuxer; anything else is staged without one (content probing). */
const STAGED_EXT = /^\.(mp4|mov|m4v|webm|mkv|png|jpg|jpeg|webp|wav|mp3|m4a|aac|flac|ogg|opus)$/;

function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(path).on('data', (c) => h.update(c)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}
const errno = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | null)?.code;

/**
 * Real renderer: one FFmpeg process per edit spec, producing the delivery MP4
 * (H.264 yuv420p + AAC 48 kHz stereo, CFR, faststart) and validating it (ffprobe + full decode) before publishing.
 *
 * Isolation: every render gets its own temp directory. Inputs are staged there as symlinks with generated names, so
 * FFmpeg never sees a caller-controlled file name (no option injection, no image-sequence patterns, no protocols).
 * The output is written there too and moved into `outDir` with an atomic rename only after validation, so a failed
 * render leaves nothing behind and re-rendering a spec never exposes a partial file under the published name.
 */
export class FfmpegRenderer implements Renderer {
  private readonly outDir: string;

  constructor(private readonly o: FfmpegRendererOptions) {
    this.outDir = resolvePath(o.outDir);
  }

  /** Absolute path a spec's render is (or will be) published at. */
  outputPath(spec: EditSpec): string {
    return resolveRenderUri(renderUri(hashJson(spec)), this.outDir);
  }

  async composite(input: CompositeInput): Promise<CompositeOutput> {
    const output = lockedComposite(input);
    const { strategy, transform: { x, y, scale, rotationDeg } } = output.manifest;
    if (strategy !== 'LOCKED_COMPOSITE' && strategy !== 'STATIC_MOTION') {
      throw new RenderError('INVALID_SPEC', `A PNG composite cannot materialize ${strategy}`);
    }
    if (![x, y, scale, rotationDeg].every(Number.isFinite) || scale <= 0 || scale > 1) {
      throw new RenderError('INVALID_SPEC', 'Unsupported composite transform');
    }
    const product = sharp(input.sourceBytes);
    if ((await product.metadata()).format !== 'png') throw new RenderError('INVALID_SPEC', 'Locked composite requires a PNG product asset');
    const { width, height } = DELIVERY_SPEC;
    let backgroundBytes: Uint8Array | undefined = input.backgroundBytes;
    if (!backgroundBytes && input.backgroundUri) {
      const path = await this.locate(() => this.o.resolve(input.backgroundUri!), 'composite background', input.backgroundUri);
      backgroundBytes = await readFile(path);
    }
    if ((backgroundBytes ? sha256Hex(backgroundBytes) : null) !== input.backgroundSha256) {
      throw new RenderError('SOURCE_HASH_MISMATCH', 'Composite background bytes differ from the registered hash');
    }
    let mask: Buffer | undefined;
    if (input.occlusionBytes) {
      const source = sharp(input.occlusionBytes);
      if ((await source.metadata()).format !== 'png') throw new RenderError('INVALID_SPEC', 'Composite occlusion mask must be a PNG');
      mask = await source.removeAlpha().greyscale().resize(width, height, { fit: 'fill', kernel: 'nearest' }).raw({ depth: 'uchar' }).toBuffer();
    }
    const rotated = await product.resize({
      width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), fit: 'inside',
      withoutEnlargement: true, kernel: 'nearest',
    }).png().toBuffer();
    const foreground = rotationDeg === 0 ? rotated : await sharp(rotated).rotate(rotationDeg, { background: '#00000000' }).png().toBuffer();
    const { data, info } = await sharp(foreground).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const left = Math.round(x * width - info.width / 2), top = Math.round(y * height - info.height / 2);
    if (left < 0 || top < 0 || left + info.width > width || top + info.height > height) {
      throw new RenderError('INVALID_SPEC', 'Composite product would extend outside the frame');
    }
    // Copy RGBA directly so the transparent canvas does not premultiply the product's pixels.
    const canvas = Buffer.alloc(width * height * 4);
    const rowBytes = info.width * 4;
    for (let row = 0; row < info.height; row += 1) {
      const canvasStart = (top + row) * width + left;
      data.copy(canvas, canvasStart * 4, row * rowBytes, (row + 1) * rowBytes);
      if (!mask) continue;
      for (let column = 0; column < info.width; column += 1) {
        const offset = canvasStart + column;
        const alpha = offset * 4 + 3;
        canvas[alpha] = Math.round(canvas[alpha]! * (255 - mask[offset]!) / 255);
      }
    }
    const layer = { width, height, channels: 4 as const };
    let composition = sharp(canvas, { raw: layer });
    if (backgroundBytes) {
      const background = sharp(backgroundBytes);
      const { format } = await background.metadata();
      if (format !== 'png' && format !== 'jpeg' && format !== 'webp') {
        throw new RenderError('INVALID_SPEC', 'Composite background must be PNG, JPEG or WebP');
      }
      // A generated backdrop gets a separate soft contact shadow under the product; the product pixels are copied unchanged.
      const shadow = input.backgroundUri && !input.backgroundBytes ? [{ input: contactShadow(width, height, left, top + info.height, info.width) }] : [];
      composition = background.rotate().resize(width, height, { fit: 'cover' }).composite([...shadow, { input: canvas, raw: layer }]);
    }
    const image = await composition.png().toBuffer();
    const sha256 = sha256Hex(image);
    const dir = join(this.outDir, 'composites'), name = `${sha256}.png`;
    await mkdir(dir, { recursive: true });
    const temporary = join(dir, `.${name}-${randomBytes(8).toString('hex')}`);
    try {
      await writeFile(temporary, image, { flag: 'wx' });
      await rename(temporary, join(dir, name));
    } finally {
      await rm(temporary, { force: true });
    }
    return { ...output, sha256, uri: COMPOSITE_URI_SCHEME + name };
  }

  private resolveClip(uri: string): Promise<string> {
    if (!uri.startsWith(COMPOSITE_URI_SCHEME)) return this.o.resolve(uri);
    const name = uri.slice(COMPOSITE_URI_SCHEME.length);
    if (!name.endsWith('.png') || !HASH_RE.test(name.slice(0, -4))) throw new RenderError('INVALID_URI', 'Invalid composite URI');
    return Promise.resolve(join(this.outDir, 'composites', name));
  }

  async render(spec: EditSpec, soundtrackBytes?: Uint8Array): Promise<RenderOutput> {
    const started = Date.now();
    const timeline = planTimeline(spec);
    const editSpecHash = hashJson(spec);
    const uri = renderUri(editSpecHash);
    const finalPath = resolveRenderUri(uri, this.outDir);
    const tools = { ffmpegPath: this.o.ffmpegPath ?? DEFAULT_FFMPEG, ffprobePath: this.o.ffprobePath ?? DEFAULT_FFPROBE };

    const workParent = resolvePath(this.o.workDir ?? tmpdir());
    await mkdir(workParent, { recursive: true });
    const work = await mkdtemp(join(workParent, 'acs-render-'));
    try {
      if (spec.beat) {
        const { tmpOut, stderr } = await this.renderBeat(spec, timeline.totalFrames, work, tools.ffmpegPath);
        return await this.validateAndPublish({ spec, tmpOut, totalMs: timeline.totalMs, totalFrames: timeline.totalFrames, editSpecHash, uri, finalPath, tools, stderr, encodeMs: Date.now() - started, started });
      }
      // 1. Resolve, verify and stage every input.
      const hashes = new Map<string, Promise<string>>();
      const hashOf = (path: string): Promise<string> => {
        let h = hashes.get(path);
        if (!h) hashes.set(path, (h = sha256File(path)));
        return h;
      };
      const clips: FfmpegPlan['clips'] = [];
      for (const [i, tc] of timeline.clips.entries()) {
        const what = `clip ${tc.clip.sceneId}`;
        const video = await this.locate(() => this.resolveClip(tc.clip.sourceUri), `${what} source`, tc.clip.sourceUri);
        if (this.o.verifySourceHashes ?? true) await this.verify(video, tc.clip.sourceSha256, hashOf, `${what} source`, tc.clip.sourceUri);
        const audioUri = tc.clip.audioUri || undefined;
        const audio = audioUri ? await this.locate(() => this.o.resolve(audioUri), `${what} audio`, audioUri) : undefined;
        if (audio && audioUri && tc.clip.audioSha256 && (this.o.verifySourceHashes ?? true)) {
          await this.verify(audio, tc.clip.audioSha256, hashOf, `${what} audio`, audioUri);
        }
        clips.push({
          videoPath: await this.stage(video, work, `clip-${i}`),
          audioPath: audio ? await this.stage(audio, work, `audio-${i}`) : undefined,
          startFrame: tc.startFrame, frames: tc.frames,
        });
      }
      let soundtrackPath: string | undefined;
      if (spec.soundtrack) {
        const st = spec.soundtrack, stUri = soundtrackUri(st.assetId);
        if (soundtrackBytes?.length) {
          soundtrackPath = join(work, 'soundtrack');
          await writeFile(soundtrackPath, soundtrackBytes);
          await this.verify(soundtrackPath, st.sha256, hashOf, 'soundtrack', stUri);
        } else {
          const file = await this.locate(() => (this.o.resolveSoundtrack ? this.o.resolveSoundtrack(st) : this.o.resolve(stUri)), 'soundtrack', stUri);
          await this.verify(file, st.sha256, hashOf, 'soundtrack', stUri);
          soundtrackPath = await this.stage(file, work, 'soundtrack');
        }
      }

      // 2. Rasterise text to PNG overlays.
      const overlays = await rasteriseTextOverlays({
        width: spec.width, height: spec.height, safeZoneProfile: spec.safeZoneProfile,
        clipTexts: timeline.clips.map((c) => c.clip.onScreenText ?? ''),
        disclosures: spec.disclosures.map((d) => d.text ?? ''), cta: spec.cta?.text ?? null, fonts: this.o.fonts,
      });
      const overlayPlan: FfmpegPlan['overlays'] = [];
      for (const [i, ov] of overlays.entries()) {
        const path = join(work, `overlay-${i}.png`);
        await writeFile(path, ov.png);
        overlayPlan.push({ path, x: ov.x, y: ov.y, clipIndex: ov.clipIndex });
      }

      // 3. Encode into the work directory.
      const tmpOut = join(work, 'out.mp4');
      const args = buildFfmpegArgs({
        width: spec.width, height: spec.height, fps: spec.fps, totalFrames: timeline.totalFrames,
        clips, soundtrackPath, overlays: overlayPlan, outputPath: tmpOut, encode: this.o.encode, soundtrackGainDb: this.o.soundtrackGainDb,
      });
      const encode = await runProcess(tools.ffmpegPath, args, { timeoutMs: this.o.timeoutMs ?? 600_000, cwd: work });

      return await this.validateAndPublish({ spec, tmpOut, totalMs: timeline.totalMs, totalFrames: timeline.totalFrames, editSpecHash, uri, finalPath, tools, stderr: encode.stderrTail, encodeMs: encode.elapsedMs, started });
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  /** Steps 4–5: validate what was actually produced (ffprobe + full decode + delivery contract), then publish atomically. */
  private async validateAndPublish(o: {
    spec: EditSpec; tmpOut: string; totalMs: number; totalFrames: number; editSpecHash: string; uri: string; finalPath: string;
    tools: { ffmpegPath: string; ffprobePath: string }; stderr: string; encodeMs: number; started: number;
  }): Promise<RenderOutput> {
    const { spec, tmpOut } = o;
    const insp = await inspectMedia(tmpOut, { ...o.tools, timeoutMs: this.o.probeTimeoutMs });
    const issues = technicalIssues(insp.probe, { width: spec.width, height: spec.height, fps: spec.fps, durationMs: o.totalMs, toleranceMs: frameToleranceMs(spec.fps) });
    if (insp.video && insp.video.pixFmt !== 'yuv420p') issues.push(`PIX_FMT_${insp.video.pixFmt}`);
    if (insp.video && insp.video.frames !== null && insp.video.frames !== o.totalFrames) issues.push(`FRAMES_${insp.video.frames}_expected_${o.totalFrames}`);
    if (insp.probe.audioCodec !== DELIVERY_AUDIO.codec) issues.push(`AUDIO_CODEC_${insp.probe.audioCodec}`);
    if (insp.audio && insp.audio.sampleRate !== DELIVERY_AUDIO.sampleRate) issues.push(`AUDIO_SAMPLE_RATE_${insp.audio.sampleRate}`);
    if (insp.audio && insp.audio.channels !== DELIVERY_AUDIO.channels) issues.push(`AUDIO_CHANNELS_${insp.audio.channels}`);
    if (!(await isFaststartMp4(tmpOut))) issues.push('NOT_FASTSTART');
    if (issues.length) throw new RenderError('OUTPUT_INVALID', `Rendered file violates the delivery contract${insp.decodeErrors ? `: ${insp.decodeErrors.slice(-2000)}` : ''}`, issues);
    const sha256 = await sha256File(tmpOut);
    const bytes = (await stat(tmpOut)).size;
    await mkdir(this.outDir, { recursive: true });
    await this.publish(tmpOut, o.finalPath, o.editSpecHash);
    this.o.onDiagnostics?.({ editSpecHash: o.editSpecHash, ffmpegStderr: o.stderr, encodeMs: o.encodeMs, totalMs: Date.now() - o.started });
    return { sha256, uri: o.uri, bytes, probe: insp.probe, editSpecHash: o.editSpecHash };
  }

  /**
   * Beat edit (spec.beat): every shot and narration file is resolved and checked against its sha256 like a clip, each shot
   * becomes an upscaled segment, the segments are joined, and one last pass lays the text frames and the mix over them.
   */
  private async renderBeat(spec: EditSpec, totalFrames: number, work: string, ffmpeg: string): Promise<{ tmpOut: string; stderr: string }> {
    const beat = spec.beat!;
    validateBeat(beat, spec.durationMs);
    const verify = this.o.verifySourceHashes ?? true;
    const hashes = new Map<string, Promise<string>>();
    const hashOf = (path: string): Promise<string> => { let h = hashes.get(path); if (!h) hashes.set(path, (h = sha256File(path))); return h; };
    const timeout = this.o.timeoutMs ?? 600_000;
    const toFrame = (ms: number): number => Math.round((ms * spec.fps) / 1000);
    const segments: string[] = [];
    let stderr = '';
    for (const [i, shot] of beat.shots.entries()) {
      const what = `shot ${shot.shotId}`;
      let staged: string;
      if (shot.opticsDiagram) {
        const source = opticsDiagram(shot.opticsDiagram);
        if (source.issues.length || source.sha256 !== shot.sourceSha256 || source.uri !== shot.sourceUri) {
          throw new RenderError('INVALID_SPEC', `${what} optics source failed validation`);
        }
        staged = join(work, `shot-${i}-optics.png`);
        await sharp(Buffer.from(source.svg)).png().toFile(staged);
      } else {
        const source = await this.locate(() => this.resolveClip(shot.sourceUri), `${what} source`, shot.sourceUri);
        if (verify) await this.verify(source, shot.sourceSha256, hashOf, `${what} source`, shot.sourceUri);
        staged = await this.stage(source, work, `shot-${i}`);
      }
      if (shot.kind === 'frame') {
        const still = join(work, `shot-${i}-frame.png`);
        await runProcess(ffmpeg, frameExtractArgs(staged, shot.frameIndex!, still), { timeoutMs: timeout, cwd: work });
        staged = still;
      }
      const frames = toFrame(shot.startMs + shot.durationMs) - toFrame(shot.startMs);
      const out = join(work, `seg-${String(i).padStart(3, '0')}.mp4`);
      const r = await runProcess(ffmpeg, beatSegmentArgs({ shot, sourcePath: staged, outPath: out, width: spec.width, height: spec.height, fps: spec.fps, frames, threads: this.o.encode?.threads }), { timeoutMs: timeout, cwd: work });
      stderr += r.stderrTail;
      segments.push(out);
    }
    const list = join(work, 'segments.txt');
    await writeFile(list, segments.map((p) => `file '${p}'\n`).join(''));
    const base = join(work, 'base.mp4');
    await runProcess(ffmpeg, ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-protocol_whitelist', 'file', '-i', list, '-c', 'copy', base], { timeoutMs: timeout, cwd: work });

    const voices: { line: BeatLine; audio: Float32Array }[] = [];
    for (const line of beat.lines) {
      const what = `line ${line.sceneId} audio`;
      const path = await this.locate(() => this.o.resolve(line.audioUri), what, line.audioUri);
      if (verify) await this.verify(path, line.audioSha256, hashOf, what, line.audioUri);
      voices.push({ line, audio: decodeWavMono48k(await readFile(path)) });
    }
    const totalSec = totalFrames / spec.fps;
    const [L, R] = mixBeatAudio(beat, totalSec, voices);
    const mix = join(work, 'mix.wav');
    await writeFile(mix, encodeWavStereo16(L, R));

    const framesDir = join(work, 'frames');
    await mkdir(framesDir);
    const fonts = this.o.fonts ?? {};
    await writeBeatFrames({
      dir: framesDir, width: spec.width, height: spec.height, fps: spec.fps, totalFrames, words: wordTimings(voices),
      disclosures: spec.disclosures.map((d) => d.text), tags: beat.tags,
      cta: beat.ctaAtMs !== null && (spec.cta?.text || beat.ctaText) ? { text: spec.cta?.text || beat.ctaText!, atMs: beat.ctaAtMs } : null,
      fonts: { family: fonts.family ?? (fonts.fontFile ? 'Noto Sans KR' : DEFAULT_FONT_FAMILY), fontFile: fonts.fontFile },
    });
    const tmpOut = join(work, 'out.mp4');
    const enc = this.o.encode;
    const r = await runProcess(ffmpeg, beatFinalArgs({
      basePath: base, framesPattern: join(framesDir, '%05d.png'), mixPath: mix, outPath: tmpOut, fps: spec.fps, totalFrames,
      preset: enc?.preset ?? 'slow', crf: enc?.crf ?? 17, audioBitrateKbps: enc?.audioBitrateKbps ?? 192, threads: enc?.threads,
    }), { timeoutMs: timeout, cwd: work });
    return { tmpOut, stderr: stderr + r.stderrTail };
  }

  private async locate(resolve: () => Promise<string>, what: string, uri: string): Promise<string> {
    let path: string;
    try {
      path = await resolve();
    } catch (e) {
      throw new RenderError('SOURCE_NOT_FOUND', `${what} (${uri}) could not be resolved: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (typeof path !== 'string' || !isAbsolute(path)) throw new RenderError('SOURCE_NOT_FOUND', `${what} (${uri}): resolver must return an absolute file path`);
    const st = await stat(path).catch(() => null);
    if (!st?.isFile()) throw new RenderError('SOURCE_NOT_FOUND', `${what} (${uri}) does not exist or is not a regular file`);
    return path;
  }

  private async verify(path: string, expected: string, hashOf: (p: string) => Promise<string>, what: string, uri: string): Promise<void> {
    const actual = await hashOf(path);
    if (actual !== String(expected).toLowerCase()) throw new RenderError('SOURCE_HASH_MISMATCH', `${what} (${uri}) has sha256 ${actual}, the edit spec expects ${expected}`);
  }

  /** Give the input a generated name inside the work directory (symlink; copy where symlinks are not permitted). */
  private async stage(source: string, work: string, name: string): Promise<string> {
    const ext = extname(source).toLowerCase();
    const staged = join(work, STAGED_EXT.test(ext) ? `${name}${ext}` : name);
    try {
      await symlink(source, staged);
    } catch (e) {
      if (errno(e) !== 'EPERM' && errno(e) !== 'ENOSYS') throw e;
      await copyFile(source, staged);
    }
    return staged;
  }

  /** rename() is atomic within a file system; across file systems copy next to the target first, then rename. */
  private async publish(tmpOut: string, finalPath: string, editSpecHash: string): Promise<void> {
    try {
      await rename(tmpOut, finalPath);
    } catch (e) {
      if (errno(e) !== 'EXDEV') throw e;
      const part = join(this.outDir, `.${editSpecHash}.${randomBytes(6).toString('hex')}.part`);
      try {
        await copyFile(tmpOut, part);
        await rename(part, finalPath);
      } finally {
        await rm(part, { force: true });
      }
    }
  }
}
