import { DomainError } from '@acs/contracts';
import type { Readable } from 'node:stream';

/** Upload allow-list. The bytes are sniffed; the declared Content-Type and file name are never trusted. */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAGIC: { mime: string; test: (b: Buffer) => boolean }[] = [
  { mime: 'image/png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/webp', test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  { mime: 'application/pdf', test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
];
export const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp'];

export const sniff = (b: Buffer): string | undefined => MAGIC.find((m) => m.test(b))?.mime;

/** A PNG that can carry transparency: colour type 4 / 6 (alpha channel) or a tRNS chunk. */
export function pngHasAlpha(b: Buffer): boolean {
  if (sniff(b) !== 'image/png' || b.length < 33) return false;
  const colourType = b[25];
  if (colourType === 4 || colourType === 6) return true;
  return b.includes(Buffer.from('tRNS', 'latin1'));
}

/**
 * Read a raw (application/octet-stream) request body with a hard cap. JSON body parsing does not touch this content
 * type, so the stream is still unread here; the cap is enforced while reading, not after.
 */
export async function readRawBody(req: Readable & { headers?: Record<string, unknown>; body?: unknown }, max = MAX_UPLOAD_BYTES): Promise<Buffer> {
  if (Buffer.isBuffer(req.body)) return checkSize(req.body, max);
  // Over the cap: keep draining (without storing) so the client gets a clean 422 rather than a reset connection,
  // but stop reading entirely past 4× the cap.
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const buf = Buffer.isBuffer(c) ? c : Buffer.from(c as string);
    size += buf.length;
    if (size > 4 * max) { req.destroy(); break; }
    if (size <= max) chunks.push(buf);
  }
  if (size > max) throw tooLarge(max);
  return checkSize(Buffer.concat(chunks), max);
}
const tooLarge = (max: number) => new DomainError('VALIDATION', `파일은 ${Math.round(max / 1024 / 1024)}MB 이하여야 합니다`, [{ path: 'file', message: `at most ${max} bytes` }]);
function checkSize(b: Buffer, max: number): Buffer {
  if (!b.length) throw new DomainError('VALIDATION', '빈 파일입니다', [{ path: 'file', message: 'empty file' }]);
  if (b.length > max) throw tooLarge(max);
  return b;
}

export const safeFilename = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 120) : null;
