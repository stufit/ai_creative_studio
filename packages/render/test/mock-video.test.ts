import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { MockRenderer, mockVideoWriter, resolveRenderUri } from '@acs/render';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 5000 }); return true; } catch { return false; } })();
const dir = mkdtempSync(join(tmpdir(), 'acs-mockvid-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const spec = (ms: number) => ({ width: 1080, height: 1920, fps: 30, clips: [{ sceneId: 's1', startMs: 0, durationMs: ms, sourceUri: 'mock://a', sourceSha256: 'x', zOrder: 0 }] }) as never;

describe('mock renders', () => {
  it('without a video writer: placeholder output, flagged mock, probe = spec', async () => {
    const r = await new MockRenderer().render(spec(5000));
    expect(r.mock).toBe(true);
    expect(r.uri.startsWith('render://')).toBe(true);
    expect(r.probe.durationMs).toBe(5000);
  });

  it('a failing writer falls back to the placeholder', async () => {
    const r = await new MockRenderer({ video: async () => { throw new Error('boom'); } }).render(spec(5000));
    expect(r.uri.startsWith('render://')).toBe(true);
  });

  it.skipIf(!hasFfmpeg)('with ffmpeg: a playable MP4 of the render duration, hashed, served as acs-render://', async () => {
    const r = await new MockRenderer({ video: mockVideoWriter({ dir }) }).render(spec(3000));
    expect(r.uri).toMatch(/^acs-render:\/\/[0-9a-f]{64}\.mp4$/);
    const path = resolveRenderUri(r.uri, dir);
    const bytes = readFileSync(path);
    expect(r.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(r.bytes).toBe(bytes.length);
    const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path], { timeout: 10_000 }).toString());
    expect(dur).toBeGreaterThan(2.9);
    expect(dur).toBeLessThan(3.2);
    // Reused, not re-encoded.
    const again = await new MockRenderer({ video: mockVideoWriter({ dir }) }).render(spec(3000));
    expect(again.sha256).toBe(r.sha256);
  });
});
