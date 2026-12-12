import { open, stat } from 'node:fs/promises';
import type { MediaProbe } from '@acs/quality';
import { MediaProcessError, runProcess, safeMediaPath } from './process';

export interface ProbeOptions {
  ffmpegPath?: string;
  ffprobePath?: string;
  /** Wall-clock limit for each of the two passes (ffprobe, full decode). Default 120 s. */
  timeoutMs?: number;
}

/** Everything `probeMedia` learns about a file; `probe` is the part the quality gate consumes. */
export interface MediaInspection {
  probe: MediaProbe;
  formatName: string | null;
  video: { codec: string; width: number; height: number; pixFmt: string | null; avgFrameRate: string; frames: number | null; durationMs: number | null } | null;
  audio: { codec: string; sampleRate: number | null; channels: number | null; durationMs: number | null } | null;
  /** Tail of what the decode pass printed at `-v error`; empty when the whole file decoded cleanly. */
  decodeErrors: string;
}

export const DEFAULT_FFMPEG = 'ffmpeg';
export const DEFAULT_FFPROBE = 'ffprobe';
const DEFAULT_PROBE_TIMEOUT_MS = 120_000;
/** Only local files: a crafted playlist/container must not make FFmpeg open network or other protocols. */
export const INPUT_PROTOCOLS = 'file';

interface FfprobeStream { codec_type?: string; codec_name?: string; width?: number; height?: number; pix_fmt?: string; avg_frame_rate?: string; nb_frames?: string; duration?: string; sample_rate?: string; channels?: number; disposition?: { attached_pic?: number } }
interface FfprobeJson { streams?: FfprobeStream[]; format?: { format_name?: string; duration?: string } }

const secToMs = (s: string | undefined): number | null => {
  const n = Number(s);
  return s !== undefined && Number.isFinite(n) ? Math.round(n * 1000) : null;
};
const intOrNull = (s: string | number | undefined): number | null => {
  const n = Number(s);
  return s !== undefined && Number.isFinite(n) ? Math.trunc(n) : null;
};
/** "30/1" → 30, "30000/1001" → 29.97, "0/0" → 0. */
export function parseFrameRate(rate: string | undefined): number {
  const [n = Number.NaN, d = 1] = (rate ?? '').split('/').map(Number);
  if (!Number.isFinite(n) || !Number.isFinite(d) || d <= 0) return 0;
  return Math.round((n / d) * 1000) / 1000;
}

const UNREADABLE: MediaProbe = { width: 0, height: 0, fps: 0, durationMs: 0, videoCodec: 'unknown', audioCodec: null, decodedOk: false };

/**
 * FFprobe facts plus a FULL decode of every video and audio packet (`ffmpeg -v error -i file -f null -`; A26 / T14).
 *
 * `decodedOk` is false when FFprobe cannot parse the container, when there is no video stream, or when the decode
 * pass exits non-zero or reports anything at error level (truncated `mdat`, corrupt NAL units, ...). A media file
 * that is merely broken therefore yields a probe with `decodedOk: false` instead of an exception; exceptions are
 * reserved for operational failures (file missing, tool not installed, timeout).
 */
export async function inspectMedia(path: string, opts: ProbeOptions = {}): Promise<MediaInspection> {
  const file = safeMediaPath(path);
  const st = await stat(file);
  if (!st.isFile()) throw new Error(`Not a regular file: ${file}`);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;

  const pr = await runProcess(opts.ffprobePath ?? DEFAULT_FFPROBE, [
    '-v', 'error', '-hide_banner', '-protocol_whitelist', INPUT_PROTOCOLS,
    '-show_format', '-show_streams', '-of', 'json', '-i', file,
  ], { timeoutMs, allowNonZeroExit: true });

  let json: FfprobeJson = {};
  if (pr.exitCode === 0) {
    try { json = JSON.parse(pr.stdout) as FfprobeJson; } catch { json = {}; }
  }
  const streams = json.streams ?? [];
  const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const a = streams.find((s) => s.codec_type === 'audio');
  const formatName = json.format?.format_name ?? null;
  if (pr.exitCode !== 0 || !v) {
    return { probe: { ...UNREADABLE, audioCodec: a?.codec_name ?? null }, formatName, video: null, audio: null, decodeErrors: pr.stderrTail || 'no video stream' };
  }

  const video = { codec: v.codec_name ?? 'unknown', width: v.width ?? 0, height: v.height ?? 0, pixFmt: v.pix_fmt ?? null, avgFrameRate: v.avg_frame_rate ?? '0/0', frames: intOrNull(v.nb_frames), durationMs: secToMs(v.duration) };
  const audio = a ? { codec: a.codec_name ?? 'unknown', sampleRate: intOrNull(a.sample_rate), channels: intOrNull(a.channels), durationMs: secToMs(a.duration) } : null;

  const dec = await runProcess(opts.ffmpegPath ?? DEFAULT_FFMPEG, [
    '-v', 'error', '-hide_banner', '-nostdin', '-nostats', '-protocol_whitelist', INPUT_PROTOCOLS,
    '-i', file, '-map', '0:v:0', '-map', '0:a?', '-f', 'null', '-',
  ], { timeoutMs, allowNonZeroExit: true });
  const decodedOk = dec.exitCode === 0 && dec.stderrTail.length === 0;

  return {
    probe: {
      width: video.width, height: video.height, fps: parseFrameRate(video.avgFrameRate),
      // Container duration (longest stream); falls back to the video stream when the container has none.
      durationMs: secToMs(json.format?.duration) ?? video.durationMs ?? 0,
      videoCodec: video.codec, audioCodec: audio?.codec ?? null, decodedOk,
    },
    formatName, video, audio,
    decodeErrors: decodedOk ? '' : dec.stderrTail || `ffmpeg exited with code ${dec.exitCode}`,
  };
}

/** `MediaProbe` for the quality gate: FFprobe facts + full decode. See {@link inspectMedia}. */
export async function probeMedia(path: string, opts: ProbeOptions = {}): Promise<MediaProbe> {
  return (await inspectMedia(path, opts)).probe;
}

/** True when the MP4 `moov` box precedes `mdat` (i.e. `-movflags +faststart` took effect). */
export async function isFaststartMp4(path: string): Promise<boolean> {
  const fh = await open(safeMediaPath(path), 'r');
  try {
    const { size } = await fh.stat();
    const head = Buffer.alloc(16);
    let pos = 0;
    while (pos + 8 <= size) {
      const { bytesRead } = await fh.read(head, 0, 16, pos);
      if (bytesRead < 8) return false;
      let boxSize = head.readUInt32BE(0);
      const type = head.toString('latin1', 4, 8);
      if (type === 'moov') return true;
      if (type === 'mdat') return false;
      if (boxSize === 1) {
        if (bytesRead < 16) return false;
        const big = head.readBigUInt64BE(8);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) return false;
        boxSize = Number(big);
      } else if (boxSize === 0) return false; // box runs to EOF and was not moov
      if (boxSize < 8) return false;
      pos += boxSize;
    }
    return false;
  } finally {
    await fh.close();
  }
}

/** Whether `ffmpeg` and `ffprobe` can be started (used to skip media tests on machines without FFmpeg). */
export async function ffmpegAvailable(opts: Pick<ProbeOptions, 'ffmpegPath' | 'ffprobePath'> = {}): Promise<boolean> {
  try {
    await runProcess(opts.ffmpegPath ?? DEFAULT_FFMPEG, ['-hide_banner', '-version'], { timeoutMs: 10_000 });
    await runProcess(opts.ffprobePath ?? DEFAULT_FFPROBE, ['-hide_banner', '-version'], { timeoutMs: 10_000 });
    return true;
  } catch (e) {
    if (e instanceof MediaProcessError) return false;
    throw e;
  }
}
