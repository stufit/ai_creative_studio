import { OPTICS_DIAGRAMS, type OpticsDiagram } from '@acs/contracts';
import { symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RenderError } from './errors';
import { INPUT_PROTOCOLS } from './probe';
import { runProcess, safeMediaPath } from './process';
import { escapePangoText } from './text';

/**
 * Beat-grid edit (`EditSpec.beat`): the timeline of a recipe ad is a list of shots cut on a musical grid (120 BPM, 0.5 s),
 * independent of the storyboard scenes, which stay the narration units. Per shot the source is upscaled (Lanczos 2×),
 * framed (cover crop), moved (zoom curve), sharpened (CAS) and graded; narration is placed on the grid with word-level
 * kinetic captions; music and sound effects are synthesized here from a seed (no samples, no third-party audio); the mix
 * ducks the music under the voice and is loudness-normalised.
 *
 * Every choice in the spec is an enum or a number: no free text reaches an FFmpeg filter graph. Caption, tag and CTA text
 * is rasterised to PNG frames (Pango via sharp), like every other text in this renderer.
 */
export const BEAT_EDIT_VERSION = 'beat-edit-1';
export const BEAT_ZOOMS = ['none', 'push', 'pushfast', 'punch', 'pull'] as const;
export const BEAT_GRADES = ['NATURAL', 'HERO'] as const;
export const BEAT_SFX = ['servo', 'click', 'whoosh', 'tak', 'ding', 'boing', 'shutter', 'pop'] as const;
export const BEAT_MUSIC = ['lofi-up-sting-120'] as const;

export interface BeatShot {
  shotId: string; sceneId: string; startMs: number; durationMs: number;
  /** clip: a video; still: an image; frame: one frame (`frameIndex`) of a video, held. */
  kind: 'clip' | 'still' | 'frame';
  sourceUri: string; sourceSha256: string;
  opticsDiagram?: OpticsDiagram;
  /** Clip only: start inside the source and slow-down factor (>1 slows the clip so a clean early part fills the slot). */
  inMs?: number; stretch?: number;
  frameIndex?: number;
  zoom: (typeof BEAT_ZOOMS)[number];
  grade: (typeof BEAT_GRADES)[number];
}
export interface BeatLine {
  sceneId: string; atMs: number; audioUri: string; audioSha256: string;
  /** Shown word by word while the line is spoken (split on spaces); words in `highlight` are coloured. */
  caption: string; highlight: string[];
  /** The caption stays until here. */
  captionEndMs: number;
}
export interface BeatTag { startMs: number; endMs: number; y: number; lines: string[] }
export interface BeatEdit {
  version: typeof BEAT_EDIT_VERSION;
  bpm: number;
  shots: BeatShot[];
  lines: BeatLine[];
  sfx: { atMs: number; sound: (typeof BEAT_SFX)[number]; gain: number }[];
  music: { preset: (typeof BEAT_MUSIC)[number]; seed: number; gain: number };
  /** Product name / approved claim titles. */
  tags: BeatTag[];
  /** The CTA button (text from `EditSpec.cta`) appears at this time and stays to the end. */
  ctaAtMs: number | null;
  /**
   * CTA button text for an edit without a commercial CTA destination (narrated explainers: a fixed follow line). Ignored
   * when `EditSpec.cta` is set. Fixed policy text, never model output.
   */
  ctaText?: string;
  /** Upscale method; the only one is Lanczos 2× + contrast-adaptive sharpening. */
  upscale: 'lanczos2x-cas';
}

/** Throws INVALID_SPEC for anything a beat edit cannot render. */
export function validateBeat(beat: BeatEdit, durationMs: number): void {
  const bad = (m: string): never => { throw new RenderError('INVALID_SPEC', `beat: ${m}`); };
  if (beat.version !== BEAT_EDIT_VERSION) bad(`unknown version ${String(beat.version)}`);
  if (beat.upscale !== 'lanczos2x-cas') bad('unknown upscale');
  if (!BEAT_MUSIC.includes(beat.music.preset) || !Number.isInteger(beat.music.seed) || !(beat.music.gain >= 0 && beat.music.gain <= 1)) bad('invalid music');
  let t = 0;
  for (const s of beat.shots) {
    if (s.startMs !== t) bad(`shot ${s.shotId} starts at ${s.startMs}, expected ${t}`);
    if (!Number.isInteger(s.durationMs) || s.durationMs < 100) bad(`shot ${s.shotId} duration`);
    if (!BEAT_ZOOMS.includes(s.zoom) || !BEAT_GRADES.includes(s.grade)) bad(`shot ${s.shotId} zoom/grade`);
    if (s.opticsDiagram !== undefined && (!OPTICS_DIAGRAMS.includes(s.opticsDiagram) || s.kind !== 'still' || s.zoom !== 'none')) bad(`shot ${s.shotId} optics`);
    if (!['clip', 'still', 'frame'].includes(s.kind)) bad(`shot ${s.shotId} kind`);
    if (s.stretch !== undefined && !(s.stretch >= 0.5 && s.stretch <= 3)) bad(`shot ${s.shotId} stretch`);
    if (s.inMs !== undefined && !(s.inMs >= 0)) bad(`shot ${s.shotId} inMs`);
    if (s.kind === 'frame' && !(Number.isInteger(s.frameIndex) && s.frameIndex! >= 0)) bad(`shot ${s.shotId} frameIndex`);
    t += s.durationMs;
  }
  if (t !== durationMs) bad(`shots last ${t} ms, the video ${durationMs} ms`);
  for (const l of beat.lines) if (!(l.atMs >= 0 && l.atMs < durationMs && l.captionEndMs > l.atMs)) bad(`line ${l.sceneId} timing`);
  if (beat.ctaText !== undefined && !(typeof beat.ctaText === 'string' && beat.ctaText.length >= 1 && beat.ctaText.length <= 40)) bad('ctaText');
  for (const e of beat.sfx) if (!BEAT_SFX.includes(e.sound) || !(e.atMs >= 0 && e.atMs < durationMs) || !(e.gain >= 0 && e.gain <= 1)) bad('invalid sfx');
}

// ───────────────────────────── audio synthesis ─────────────────────────────

export const BEAT_SR = 48_000;

/** mulberry32: small seeded PRNG so the music of a spec is reproducible. */
function prng(seed: number): { uniform: () => number; normal: () => number } {
  let a = seed >>> 0;
  const uniform = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = (): number => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
  return { uniform, normal };
}
const hz = (m: number): number => 440 * 2 ** ((m - 69) / 12);
const env = (k: number, a: number, d: number, s = 0): number => Math.min(1, k / a) * (s + (1 - s) * Math.exp(-k / d));

function lowpass(x: Float32Array, a: number): Float32Array {
  const y = new Float32Array(x.length);
  let acc = 0;
  for (let i = 0; i < x.length; i++) { acc += a * (x[i]! - acc); y[i] = acc; }
  return y;
}
function tone(seconds: number, f: (k: number, i: number) => number): Float32Array {
  const n = Math.round(seconds * BEAT_SR), out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = f(i / BEAT_SR, i);
  return out;
}
/** Phase-accumulating sine for a time-varying frequency. */
function sweep(seconds: number, freq: (k: number) => number, amp: (k: number) => number, square = false): Float32Array {
  const n = Math.round(seconds * BEAT_SR), out = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const k = i / BEAT_SR;
    ph += (2 * Math.PI * freq(k)) / BEAT_SR;
    out[i] = (square ? Math.sign(Math.sin(ph)) : Math.sin(ph)) * amp(k);
  }
  return out;
}

export function synthSfx(name: (typeof BEAT_SFX)[number], seed = 7): Float32Array {
  const r = prng(seed);
  const click = (): Float32Array => tone(0.06, (k) => Math.sin(2 * Math.PI * 2200 * k) * Math.exp(-k * 120) + r.normal() * Math.exp(-k * 300) * 0.5);
  switch (name) {
    case 'servo': {
      const a = sweep(0.45, (k) => 170 + (90 * k) / 0.45, () => 0.3, true), b = sweep(0.45, (k) => 3 * (170 + (90 * k) / 0.45), () => 0.2);
      const x = lowpass(a.map((v, i) => v + b[i]!), 0.2);
      return x.map((v, i) => { const k = i / BEAT_SR; return v * Math.min(1, k / 0.03) * Math.min(1, (0.45 - k) / 0.05); });
    }
    case 'click': return click();
    case 'whoosh': {
      const n = Math.round(0.4 * BEAT_SR), out = new Float32Array(n);
      let acc = 0;
      for (let i = 0; i < n; i++) {
        const k = i / BEAT_SR, a = 0.02 + 0.3 * Math.sin((Math.PI * k) / 0.4) ** 2;
        acc += a * (r.normal() - acc);
        out[i] = acc * Math.sin((Math.PI * k) / 0.4);
      }
      return out;
    }
    case 'tak': return tone(0.15, (k) => Math.sin(2 * Math.PI * (120 + 200 * Math.exp(-k * 60)) * k) * Math.exp(-k * 35) + r.normal() * Math.exp(-k * 200) * 0.3);
    case 'ding': return tone(0.9, (k) => Math.sin(2 * Math.PI * 1318 * k) * Math.exp(-k * 4) + (k > 0.12 ? Math.sin(2 * Math.PI * 1760 * k) * Math.exp(-(k - 0.12) * 4) : 0));
    case 'boing': return sweep(0.5, (k) => 300 + 250 * Math.sin(2 * Math.PI * 9 * k) * Math.exp(-k * 5), (k) => Math.exp(-k * 5));
    case 'shutter': {
      const c = click(), gap = Math.round(0.09 * BEAT_SR), out = new Float32Array(c.length * 2 + gap);
      out.set(c, 0); out.set(c.map((v) => v * 0.8), c.length + gap);
      return out;
    }
    case 'pop': return tone(0.12, (k) => Math.sin(2 * Math.PI * (600 * Math.exp(-k * 25) + 200) * k) * Math.exp(-k * 30));
  }
}
const normalise = (x: Float32Array, peak: number): Float32Array => {
  let m = 1e-9;
  for (const v of x) m = Math.max(m, Math.abs(v));
  return x.map((v) => (v / m) * peak);
};

/**
 * Procedural score `lofi-up-sting-120` (120 BPM, a bar = 2 s): lo-fi chords and a soft kick until 7.5 s, an upbeat
 * four-on-the-floor section to 22.5 s, filtered lo-fi to 25 s, then a sting from 25 s with a hit at 27.5 s and a fade.
 * Returns [left, right] at 48 kHz.
 */
export function synthMusic(totalSec: number, seed: number): [Float32Array, Float32Array] {
  const r = prng(seed), N = Math.round(totalSec * BEAT_SR);
  const L = new Float32Array(N), R = new Float32Array(N);
  const add = (x: Float32Array, start: number, gain = 1, pan = 0): void => {
    const i = Math.round(start * BEAT_SR);
    for (let j = 0; j < x.length && i + j < N; j++) { L[i + j]! += x[j]! * gain * (1 - pan); R[i + j]! += x[j]! * gain * (1 + pan); }
  };
  const rhodes = (m: number, dur: number): Float32Array => {
    const f = hz(m);
    return tone(dur, (k) => (Math.sin(2 * Math.PI * f * k + 0.8 * Math.exp(-k * 6) * Math.sin(2 * Math.PI * f * k)) + 0.25 * Math.sin(4 * Math.PI * f * k)) * env(k, 0.01, 1.2) * (1 + 0.15 * Math.sin(2 * Math.PI * 5 * k)));
  };
  const kick = (soft = false): Float32Array => sweep(0.35, (k) => 50 + 90 * Math.exp(-k * 30), (k) => Math.exp(-k * (soft ? 9 : 7)) * (soft ? 0.6 : 1));
  const diff = (x: Float32Array): Float32Array => x.map((v, i) => v - (i ? x[i - 1]! : 0));
  const clap = (): Float32Array => diff(tone(0.2, (k) => r.normal() * env(k, 0.002, 0.06))).map((v) => v * 0.6);
  const hat = (open = false): Float32Array => diff(diff(tone(open ? 0.12 : 0.04, () => r.normal()))).map((v, i) => v * env(i / BEAT_SR, 0.001, open ? 0.05 : 0.012) * 0.25);
  const bass = (m: number, dur: number): Float32Array => { const f = hz(m); return tone(dur, (k) => (Math.sin(2 * Math.PI * f * k) + 0.3 * Math.sin(4 * Math.PI * f * k)) * env(k, 0.005, 0.25, 0.5)); };
  const CH = [[53, 57, 60, 64], [52, 55, 59, 62], [50, 53, 57, 60], [48, 52, 55, 59]], BASS = [41, 40, 38, 36], B = 0.5;
  const lofiAt = (t: number): boolean => t < 7.5 || (t >= 22.5 && t < 25);
  for (let bar = 0; bar * 2 < Math.min(totalSec, 30); bar++) {
    const t0 = bar * 2, ch = CH[bar % 4]!;
    const section = lofiAt(t0) ? 'lofi' : t0 < 22.5 ? 'up' : 'end';
    if (section !== 'end') for (const m of ch) add(rhodes(m + (section === 'up' ? 12 : 0), 2), t0, 0.1, r.uniform() * 0.6 - 0.3);
    for (let b = 0; b < 4; b++) {
      const tb = t0 + b * B;
      if (tb >= 25) break;
      if (lofiAt(tb)) {
        if (b === 0 || b === 2) add(kick(true), tb, 0.5);
        if (b === 1 || b === 3) add(hat(), tb + 0.25, 0.4);
      } else {
        add(kick(), tb, 0.9);
        if (b === 1 || b === 3) add(clap(), tb, 0.6);
        add(hat(), tb + 0.25, 0.7); add(hat(), tb, 0.35);
        if (b === 3) add(hat(true), tb + 0.25, 0.4);
        add(bass(BASS[bar % 4]! + (b === 2 ? 12 : 0), 0.45), tb, 0.45);
      }
    }
  }
  if (totalSec > 25) {
    for (const m of [48, 55, 59, 62, 64, 67]) add(rhodes(m + 12, 5), 25, 0.13, r.uniform() * 0.8 - 0.4);
    add(kick(), 25, 1);
    if (totalSec > 27.5) { add(kick(), 27.5, 0.8); for (const m of [36, 43]) add(bass(m, 2.5), 27.5, 0.5); }
  }
  for (const ch of [L, R]) {
    for (let i = 0; i < N; i++) ch[i]! += (r.uniform() > 0.9993 ? r.normal() * 0.3 : 0) + r.normal() * 0.004;
    const dark = lowpass(ch, 0.08);
    for (let i = 0; i < N; i++) {
      const t = i / BEAT_SR;
      if (lofiAt(t)) ch[i] = dark[i]! * 1.6;
      ch[i]! *= Math.min(1, Math.max(0, (totalSec - t) / 1.2));
    }
  }
  let m = 1e-9;
  for (let i = 0; i < N; i++) m = Math.max(m, Math.abs(L[i]!), Math.abs(R[i]!));
  for (let i = 0; i < N; i++) { L[i] = (L[i]! / m) * 0.89; R[i] = (R[i]! / m) * 0.89; }
  return [L, R];
}

/** PCM WAV (8/16/24/32-bit int or 32-bit float, any channel count) → mono float at 48 kHz (linear resampling). */
export function decodeWavMono48k(buf: Buffer): Float32Array {
  const bad = (m: string): never => { throw new RenderError('INVALID_SPEC', `voice WAV: ${m}`); };
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') bad('not a RIFF/WAVE file');
  let off = 12, fmt: { format: number; channels: number; rate: number; bits: number } | null = null, data: Buffer | null = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4), size = buf.readUInt32LE(off + 4), body = buf.subarray(off + 8, Math.min(buf.length, off + 8 + size));
    if (id === 'fmt ') fmt = { format: body.readUInt16LE(0), channels: body.readUInt16LE(2), rate: body.readUInt32LE(4), bits: body.readUInt16LE(14) };
    if (id === 'data') data = body;
    off += 8 + size + (size % 2);
  }
  if (!fmt || !data) return bad('missing fmt or data chunk');
  const { format, channels, rate, bits } = fmt;
  const bytes = bits / 8, frames = Math.floor(data.length / (bytes * channels));
  if (!channels || !rate || ![8, 16, 24, 32].includes(bits)) bad('unsupported sample format');
  const read = (o: number): number => {
    if (format === 3 && bits === 32) return data!.readFloatLE(o);
    if (bits === 8) return (data!.readUInt8(o) - 128) / 128;
    if (bits === 16) return data!.readInt16LE(o) / 32768;
    if (bits === 24) return data!.readIntLE(o, 3) / 8388608;
    return data!.readInt32LE(o) / 2147483648;
  };
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let c = 0; c < channels; c++) s += read((i * channels + c) * bytes);
    mono[i] = s / channels;
  }
  if (rate === BEAT_SR) return mono;
  const n = Math.floor((frames * BEAT_SR) / rate), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = (i * rate) / BEAT_SR, k = Math.floor(p), f = p - k;
    out[i] = (mono[k] ?? 0) * (1 - f) + (mono[k + 1] ?? mono[k] ?? 0) * f;
  }
  return out;
}

function movingAbsMean(x: Float32Array, win: number): Float32Array {
  const out = new Float32Array(x.length), half = Math.floor(win / 2);
  const prefix = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) prefix[i + 1] = prefix[i]! + Math.abs(x[i]!);
  for (let i = 0; i < x.length; i++) {
    const a = Math.max(0, i - half), b = Math.min(x.length, i - half + win);
    out[i] = (prefix[b]! - prefix[a]!) / win;
  }
  return out;
}

export interface WordTiming { t: number; w: string; end: number; hl: boolean }

/** Words of each line, timed across the line's speech span by syllable count (Hangul syllables and alphanumerics). */
export function wordTimings(lines: { line: BeatLine; audio: Float32Array }[]): WordTiming[] {
  const out: WordTiming[] = [];
  for (const { line, audio } of lines) {
    const env = movingAbsMean(audio, 480);
    let s0 = -1, s1 = -1;
    for (let i = 0; i < env.length; i++) if (env[i]! > 0.01) { if (s0 < 0) s0 = i; s1 = i; }
    const start = s0 < 0 ? 0 : s0 / BEAT_SR, end = s0 < 0 ? audio.length / BEAT_SR : s1 / BEAT_SR;
    const toks = line.caption.split(/\s+/).filter(Boolean);
    const syl = toks.map((tk) => Math.max(1, [...tk].filter((ch) => (ch >= '가' && ch <= '힣') || /[\p{L}\p{N}]/u.test(ch)).length));
    const total = syl.reduce((a, b) => a + b, 0) || 1;
    const hl = new Set(line.highlight.map((h) => h.replace(/[?!.,…~]/g, '')));
    let acc = 0;
    toks.forEach((tk, i) => {
      out.push({ t: line.atMs / 1000 + start + ((end - start) * acc) / total, w: tk, end: line.captionEndMs / 1000, hl: hl.has(tk.replace(/[?!.,…~]/g, '')) });
      acc += syl[i]!;
    });
  }
  return out;
}

/** Voice + SFX + ducked music → stereo float32 at 48 kHz, peak 0.9 (loudness is normalised by FFmpeg afterwards). */
export function mixBeatAudio(beat: BeatEdit, totalSec: number, voices: { line: BeatLine; audio: Float32Array }[]): [Float32Array, Float32Array] {
  const N = Math.round(totalSec * BEAT_SR);
  const voice = new Float32Array(N), sfx = new Float32Array(N);
  const place = (dst: Float32Array, x: Float32Array, at: number, gain: number): void => {
    const i = Math.round(at * BEAT_SR);
    for (let j = 0; j < x.length && i + j < N; j++) dst[i + j]! += x[j]! * gain;
  };
  for (const v of voices) place(voice, v.audio, v.line.atMs / 1000, 1);
  for (const e of beat.sfx) place(sfx, normalise(synthSfx(e.sound), 0.89), e.atMs / 1000, e.gain);
  const [mL, mR] = synthMusic(totalSec, beat.music.seed);
  const venv = movingAbsMean(voice, 4800);
  const L = new Float32Array(N), R = new Float32Array(N);
  let peak = 1e-6;
  for (let i = 0; i < N; i++) {
    const duck = 1 - 0.6 * Math.min(1, Math.max(0, venv[i]! / 0.04));
    const common = voice[i]! + sfx[i]! * 0.8;
    L[i] = common + (mL[i] ?? 0) * beat.music.gain * duck;
    R[i] = common + (mR[i] ?? 0) * beat.music.gain * duck;
    peak = Math.max(peak, Math.abs(L[i]!), Math.abs(R[i]!));
  }
  for (let i = 0; i < N; i++) { L[i] = (L[i]! / peak) * 0.9; R[i] = (R[i]! / peak) * 0.9; }
  return [L, R];
}

export function encodeWavStereo16(L: Float32Array, R: Float32Array): Buffer {
  const n = L.length, buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0, 'ascii'); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii'); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(BEAT_SR, 24); buf.writeUInt32LE(BEAT_SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii'); buf.writeUInt32LE(n * 4, 40);
  const s16 = (v: number): number => Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
  for (let i = 0; i < n; i++) { buf.writeInt16LE(s16(L[i]!), 44 + i * 4); buf.writeInt16LE(s16(R[i]!), 46 + i * 4); }
  return buf;
}

// ───────────────────────────── video segments ─────────────────────────────

const GRADE_FILTER: Record<BeatShot['grade'], string> = {
  NATURAL: 'eq=contrast=1.03:saturation=1.05',
  HERO: 'eq=brightness=0.035:contrast=1.10:saturation=1.05:gamma=1.08,vignette=PI/5',
};
/** Zoom curves over a shot (`on` = output frame index): slow push, fast push, punch-in that settles, slow pull-out. */
function zoomExpr(zoom: BeatShot['zoom'], frames: number): string {
  switch (zoom) {
    case 'none': return '1';
    case 'push': return `1+0.06*on/${frames}`;
    case 'pushfast': return `1+0.12*on/${frames}`;
    case 'punch': return 'if(lt(on,4),1.18-0.015*on,1.12)';
    case 'pull': return `1.10-0.08*on/${frames}`;
  }
}

/** FFmpeg argv for one shot segment: the source at 2× (Lanczos, cover crop), zoompan back to W×H, CAS, grade. */
export function beatSegmentArgs(o: { shot: BeatShot; sourcePath: string; outPath: string; width: number; height: number; fps: number; frames: number; threads?: number }): string[] {
  const { shot, width: W, height: H, fps, frames } = o;
  const dur = frames / fps;
  const stretch = shot.stretch ?? 1;
  const input = shot.kind === 'clip'
    ? ['-protocol_whitelist', INPUT_PROTOCOLS, '-i', safeMediaPath(o.sourcePath)]
    : ['-protocol_whitelist', INPUT_PROTOCOLS, '-loop', '1', '-t', (dur + 0.2).toFixed(3), '-i', safeMediaPath(o.sourcePath)];
  const pre = shot.kind === 'clip'
    ? `trim=start=${((shot.inMs ?? 0) / 1000).toFixed(3)}:duration=${(dur / stretch + 0.2).toFixed(3)},setpts=${stretch.toFixed(4)}*(PTS-STARTPTS),fps=${fps},`
    : `fps=${fps},`;
  const vf = shot.opticsDiagram ? `fps=${fps},scale=${W}:${H}:flags=lanczos,setsar=1,format=yuv420p` : `${pre}scale=${2 * W}:${2 * H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${2 * W}:${2 * H},setsar=1,`
    + `zoompan=z='${zoomExpr(shot.zoom, frames)}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=${fps},`
    + `cas=strength=0.45,${GRADE_FILTER[shot.grade]},tpad=stop_mode=clone:stop_duration=${dur.toFixed(3)},format=yuv420p`;
  return ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'error', '-y', ...input, '-vf', vf, '-frames:v', String(frames), '-an',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '14', '-r', String(fps), ...(o.threads ? ['-threads', String(o.threads)] : []),
    '-map_metadata', '-1', '-fflags', '+bitexact', '-flags:v', '+bitexact', safeMediaPath(o.outPath)];
}

/** One frame of a video as PNG (`kind: 'frame'` shots). */
export function frameExtractArgs(sourcePath: string, frameIndex: number, outPath: string): string[] {
  return ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'error', '-y', '-protocol_whitelist', INPUT_PROTOCOLS, '-i', safeMediaPath(sourcePath),
    '-vf', `select=eq(n\\,${frameIndex})`, '-frames:v', '1', '-map_metadata', '-1', safeMediaPath(outPath)];
}

// ───────────────────────────── text frames ─────────────────────────────

type Sharp = typeof import('sharp').default;
let sharpModule: Promise<Sharp> | undefined;
const loadSharp = (): Promise<Sharp> => (sharpModule ??= import('sharp').then((m) => m.default ?? (m as unknown as Sharp)));

interface Sprite { png: Buffer; width: number; height: number }
export interface BeatFonts { family: string; fontFile?: string }

/** Text with an outline (stroke) as an RGBA PNG; `opacity` scales the alpha. Text is data (escaped Pango markup). */
async function textSprite(text: string, px: number, weight: string, color: string, stroke: number, fonts: BeatFonts, opacity = 1): Promise<Sprite> {
  const sharp = await loadSharp();
  const { data, info } = await sharp({
    text: { text: `<span foreground="${color}">${escapePangoText(text)}</span>`, font: `${fonts.family} ${weight} ${px}`, ...(fonts.fontFile ? { fontfile: fonts.fontFile } : {}), dpi: 72, rgba: true },
  }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const pad = stroke + 2, w = info.width + 2 * pad, h = info.height + 2 * pad;
  const glyph = Buffer.alloc(w * h * 4);
  for (let y = 0; y < info.height; y++) data.copy(glyph, ((y + pad) * w + pad) * 4, y * info.width * 4, (y + 1) * info.width * 4);
  let layers: { input: Buffer; raw: { width: number; height: number; channels: 4 } }[] = [{ input: glyph, raw: { width: w, height: h, channels: 4 } }];
  if (stroke > 0) {
    const alpha = Buffer.alloc(w * h);
    for (let i = 0; i < w * h; i++) alpha[i] = glyph[i * 4 + 3]!;
    const spread = await sharp(alpha, { raw: { width: w, height: h, channels: 1 } }).blur(Math.max(0.3, stroke / 2)).raw().toBuffer();
    const outline = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i++) outline[i * 4 + 3] = Math.min(255, spread[i]! * 4);
    layers = [{ input: outline, raw: { width: w, height: h, channels: 4 } }, ...layers];
  }
  let out = await sharp({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(layers).raw().toBuffer();
  if (opacity < 1) { out = Buffer.from(out); for (let i = 3; i < out.length; i += 4) out[i] = Math.round(out[i]! * opacity); }
  const png = await sharp(out, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
  return { png, width: w, height: h };
}

/** Rounded pill with optional text, as an RGBA PNG (SVG for the shape, Pango for the text). */
async function pillSprite(text: string, px: number, weight: string, textColor: string, fill: string, padX: number, height: number, fonts: BeatFonts, scale = 1, opacity = 1, fillOpacity = 0.96): Promise<Sprite> {
  const sharp = await loadSharp();
  const label = await textSprite(text, px, weight, textColor, 0, fonts, opacity);
  const w = Math.max(label.width + 2, Math.round((label.width + 2 * padX) * scale)), h = Math.max(height, label.height + 2);
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect x="0" y="0" width="${w}" height="${h}" rx="${Math.min(h / 2, 55)}" fill="${fill}" fill-opacity="${(fillOpacity * opacity).toFixed(3)}"/></svg>`);
  const png = await sharp(svg).composite([{ input: label.png, left: Math.round((w - label.width) / 2), top: Math.round((h - label.height) / 2) }]).png().toBuffer();
  return { png, width: w, height: h };
}

/**
 * The overlay frames of a beat edit (PNG per output frame, transparent): disclosures (always on, top), kinetic words
 * (each pops in with a short overshoot), tags (fade in), CTA (scales in). Identical frames are written once and linked.
 */
export async function writeBeatFrames(o: {
  dir: string; width: number; height: number; fps: number; totalFrames: number; words: WordTiming[];
  disclosures: string[]; tags: BeatTag[]; cta: { text: string; atMs: number } | null; fonts: BeatFonts;
}): Promise<void> {
  const sharp = await loadSharp();
  const { width: W, height: H, fps } = o;
  const sprites = new Map<string, Promise<Sprite>>();
  const sprite = (key: string, make: () => Promise<Sprite>): Promise<Sprite> => { let s = sprites.get(key); if (!s) sprites.set(key, (s = make())); return s; };
  const CAP = 78, CAP_STROKE = 7, LINE_H = 104, SPACE = Math.round(CAP * 0.28);
  const word = (w: WordTiming, px: number) => sprite(`w|${w.w}|${px}|${w.hl}`, () => textSprite(w.w, px, 'Black', w.hl ? '#FFE23C' : '#FFFFFF', CAP_STROKE, o.fonts));
  // Disclosure pills, fixed.
  const discl: { id: string; s: Sprite; left: number; top: number }[] = [];
  let y = 62;
  for (const text of o.disclosures) {
    const s = await pillSprite(text, 30, 'SemiBold', '#FFFFFF', '#000000', 18, 50, o.fonts, 1, 1, 0.6);
    discl.push({ id: `d${discl.length}`, s, left: Math.round((W - s.width) / 2), top: y });
    y += 56;
  }
  const written = new Map<string, string>();
  for (let fi = 0; fi < o.totalFrames; fi++) {
    const t = fi / fps;
    const layers: { id: string; s: Sprite; left: number; top: number }[] = [...discl];
    const cur = o.words.filter((w) => w.t <= t && t < w.end);
    if (cur.length) {
      const base = await Promise.all(cur.map((w) => word(w, CAP)));
      const rows: number[][] = [];
      let row: number[] = [], width = 0;
      cur.forEach((_, i) => {
        const ww = base[i]!.width + SPACE;
        if (width + ww > W - 140 && row.length) { rows.push(row); row = []; width = 0; }
        row.push(i); width += ww;
      });
      rows.push(row);
      const ybase = Math.round(H * 0.66);
      for (const [li, r] of rows.entries()) {
        const lw = r.reduce((n, i) => n + base[i]!.width + SPACE, -SPACE);
        let x = (W - lw) / 2;
        const yy = ybase + li * LINE_H;
        for (const i of r) {
          const w = cur[i]!, age = t - w.t;
          const sc = age < 0.25 ? 1 + 0.35 * Math.exp(-age * 18) : 1;
          const px = sc > 1.01 ? Math.round(CAP * sc) : CAP;
          const s = px === CAP ? base[i]! : await word(w, px);
          layers.push({ id: `w|${w.w}|${px}|${w.hl}`, s, left: Math.round(x + (base[i]!.width - s.width) / 2), top: Math.round(yy + (base[i]!.height - s.height) / 2) });
          x += base[i]!.width + SPACE;
        }
      }
    }
    for (const tag of o.tags) {
      if (!(tag.startMs / 1000 <= t && t < tag.endMs / 1000)) continue;
      const a = Math.round(Math.min(1, (t - tag.startMs / 1000) / 0.2) * 10) / 10;
      for (const [k, line] of tag.lines.entries()) {
        const id = `t|${line}|${k}|${a}`;
        const s = await sprite(id, () => textSprite(line, k === 0 ? 54 : 40, k === 0 ? 'Black' : 'Bold', '#FFFFFF', 4, o.fonts, a));
        layers.push({ id, s, left: Math.round((W - s.width) / 2), top: tag.y + k * 76 });
      }
    }
    if (o.cta && o.cta.atMs / 1000 <= t) {
      const sc = Math.round(Math.min(1, (t - o.cta.atMs / 1000) / 0.18) * 10) / 10;
      const s = await sprite(`c|${sc}`, () => pillSprite(o.cta!.text, 46, 'ExtraBold', '#111111', '#FFFFFF', 55, 110, o.fonts, 0.8 + 0.2 * sc, Math.max(0.05, sc)));
      layers.push({ id: `c|${sc}`, s, left: Math.round((W - s.width) / 2), top: Math.round(H * 0.8) });
    }
    const key = layers.map((l) => `${l.id}@${l.left},${l.top}`).join('|');
    const name = join(o.dir, `${String(fi).padStart(5, '0')}.png`);
    const same = written.get(key);
    if (same) { await symlink(same, name); continue; }
    const png = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite(layers.map((l) => ({ input: l.s.png, left: l.left, top: l.top }))).png({ compressionLevel: 1 }).toBuffer();
    await writeFile(name, png);
    written.set(key, name);
  }
}

/** Final pass: concatenated segments + overlay frames + mixed audio → delivery MP4 (loudness −14 LUFS, true peak −1.5 dB). */
export function beatFinalArgs(o: { basePath: string; framesPattern: string; mixPath: string; outPath: string; fps: number; totalFrames: number; preset: string; crf: number; audioBitrateKbps: number; threads?: number }): string[] {
  return ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'error', '-y',
    '-protocol_whitelist', INPUT_PROTOCOLS, '-i', safeMediaPath(o.basePath),
    '-framerate', String(o.fps), '-start_number', '0', '-i', safeMediaPath(o.framesPattern),
    '-protocol_whitelist', INPUT_PROTOCOLS, '-i', safeMediaPath(o.mixPath),
    '-filter_complex', '[0:v][1:v]overlay=0:0:format=auto,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv[v];'
      + `[2:a]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=${BEAT_SR},alimiter=limit=0.84:level=false,aformat=sample_fmts=fltp:channel_layouts=stereo[a]`,
    '-map', '[v]', '-map', '[a]', '-frames:v', String(o.totalFrames), '-t', (o.totalFrames / o.fps).toFixed(6),
    '-c:v', 'libx264', '-profile:v', 'high', '-preset', o.preset, '-crf', String(o.crf), '-pix_fmt', 'yuv420p', '-r', String(o.fps), '-fps_mode', 'cfr', '-g', String(o.fps * 2),
    ...(o.threads ? ['-threads', String(o.threads)] : []),
    '-c:a', 'aac', '-b:a', `${o.audioBitrateKbps}k`, '-ar', String(BEAT_SR), '-ac', '2',
    '-map_metadata', '-1', '-map_chapters', '-1', '-fflags', '+bitexact', '-flags:v', '+bitexact', '-flags:a', '+bitexact',
    '-movflags', '+faststart', '-f', 'mp4', safeMediaPath(o.outPath)];
}

export async function runFfmpeg(ffmpeg: string, args: string[], timeoutMs: number, cwd: string): Promise<string> {
  return (await runProcess(ffmpeg, args, { timeoutMs, cwd })).stderrTail;
}
