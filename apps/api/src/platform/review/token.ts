import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { DomainError } from '@acs/contracts';

/**
 * Scene feedback preview token (HF-06). Stateless and signed: it binds workspace, project, author, scenes, the project
 * version and current render the preview was computed for, the SHA-256 of the exact text and the estimate, and it
 * expires after 10 minutes. Single use is enforced on commit through scene_feedback.preview_token_hash.
 *
 * The key comes from ACS_REVIEW_TOKEN_SECRET (set it when more than one API process serves the same database);
 * without it a random per-process key is used, so tokens do not survive a restart — the user just previews again.
 */
const SECRET = process.env.ACS_REVIEW_TOKEN_SECRET ? Buffer.from(process.env.ACS_REVIEW_TOKEN_SECRET) : randomBytes(32);

export interface PreviewClaims {
  ws: string; pid: string; uid: string; sid: string; sids: string[]; ver: number; rid: string | null;
  th: string; est: number | null; sec: number | null; exp: number; n: string;
}

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
export const textHash = (text: string): string => sha256(text.trim());
const sign = (body: string): string => createHmac('sha256', SECRET).update(body).digest('base64url');

export function issuePreviewToken(c: Omit<PreviewClaims, 'n'>): string {
  const body = Buffer.from(JSON.stringify({ ...c, n: randomBytes(8).toString('base64url') })).toString('base64url');
  return `${body}.${sign(body)}`;
}

const invalid = () => new DomainError('CONFLICT', '미리보기 토큰이 올바르지 않습니다. 다시 미리보기 하세요.', [], 'PREVIEW_TOKEN_INVALID');

/** Signature first, then expiry. Binding checks (project, scene, author, text, version) are the caller's. */
export function verifyPreviewToken(token: unknown, now: Date): PreviewClaims {
  if (typeof token !== 'string' || token.length > 4096) throw invalid();
  const [body, mac] = token.split('.');
  if (!body || !mac) throw invalid();
  const want = Buffer.from(sign(body)), got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) throw invalid();
  let c: PreviewClaims;
  try { c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as PreviewClaims; } catch { throw invalid(); }
  if (typeof c.exp !== 'number' || c.exp <= now.getTime()) throw new DomainError('CONFLICT', '미리보기가 만료되었습니다(10분). 다시 미리보기 하세요.', [], 'PREVIEW_TOKEN_EXPIRED');
  return c;
}
