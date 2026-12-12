import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { renderUri, resolveRenderUri } from './ffmpeg-renderer';
import type { MockVideoWriter } from './index';
import { DEFAULT_FFMPEG } from './probe';
import { runProcess } from './process';

export interface MockVideoOptions {
  /** Where the stand-in files live; served like FfmpegRenderer output (`acs-render://<editSpecHash>.mp4`). */
  dir: string;
  ffmpegPath?: string;
  /** Picture size of the stand-in (small on purpose; the probe of a mock render still reports the spec). Default 360×640. */
  width?: number;
  height?: number;
  timeoutMs?: number;
}

/**
 * Playable stand-in for mock renders: a test pattern (with FFmpeg's running timer) of exactly the render's duration,
 * encoded once per edit spec and reused afterwards. CPU only, one thread, low resolution, no audio — a review-player
 * aid, never a deliverable. Any failure (no FFmpeg, encode error) yields undefined and the caller keeps the
 * non-file placeholder.
 */
export function mockVideoWriter(o: MockVideoOptions): MockVideoWriter {
  const w = o.width ?? 360, h = o.height ?? 640;
  return async ({ editSpecHash, durationMs, fps }) => {
    const uri = renderUri(editSpecHash);
    const path = resolveRenderUri(uri, o.dir);
    const existing = await readFile(path).catch(() => undefined);
    if (existing?.length) return { uri, sha256: createHash('sha256').update(existing).digest('hex'), bytes: existing.length };
    await mkdir(o.dir, { recursive: true });
    const tmp = join(o.dir, `.${editSpecHash}.${randomBytes(4).toString('hex')}.tmp.mp4`);
    const seconds = (Math.max(1000, durationMs) / 1000).toFixed(3);
    const rate = Math.min(30, Math.max(1, Math.round(fps || 30)));
    try {
      await runProcess(o.ffmpegPath ?? DEFAULT_FFMPEG, [
        '-hide_banner', '-nostdin', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=${rate}:duration=${seconds}`,
        '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'stillimage', '-pix_fmt', 'yuv420p', '-threads', '1',
        '-movflags', '+faststart', '-map_metadata', '-1', '-fflags', '+bitexact', '-flags:v', '+bitexact', tmp,
      ], { timeoutMs: o.timeoutMs ?? 60_000 });
      await rename(tmp, path);
      const bytes = await readFile(path);
      return { uri, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
    } catch {
      await rm(tmp, { force: true }).catch(() => undefined);
      return undefined;
    }
  };
}
