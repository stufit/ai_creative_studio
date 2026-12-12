/**
 * Display helpers. Rule (platform web principle 6): "no data" is null and shows as `—` with a tooltip, never 0.
 * Times are stored in UTC and shown in KST.
 */
export const NULL_TEXT = '—';
const KST = 'Asia/Seoul';

export function num(v: number | null | undefined, opts?: Intl.NumberFormatOptions): string {
  return v === null || v === undefined || Number.isNaN(v) ? NULL_TEXT : new Intl.NumberFormat('ko-KR', opts).format(v);
}
export const krw = (v: number | null | undefined): string => (v === null || v === undefined ? NULL_TEXT : `${num(v)}원`);
export const pct = (v: number | null | undefined, digits = 1): string => (v === null || v === undefined ? NULL_TEXT : `${(v * 100).toFixed(digits)}%`);

export function kst(iso: string | Date | null | undefined, style: 'datetime' | 'date' | 'time' = 'datetime'): string {
  if (!iso) return NULL_TEXT;
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) return NULL_TEXT;
  const o: Intl.DateTimeFormatOptions = style === 'date' ? { dateStyle: 'medium' } : style === 'time' ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' };
  return new Intl.DateTimeFormat('ko-KR', { timeZone: KST, ...o }).format(d);
}
/** `2026-12-12T10:00` in KST for <input type="datetime-local">, and back to UTC ISO. */
export function toKstInput(iso: string | Date | null | undefined): string {
  if (!iso) return '';
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  const k = new Date(d.getTime() + 9 * 3_600_000);
  return k.toISOString().slice(0, 16);
}
export const fromKstInput = (v: string): string | null => (v ? new Date(`${v}:00+09:00`).toISOString() : null);

export function relative(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return NULL_TEXT;
  const s = Math.round((now - new Date(iso).getTime()) / 1000);
  const a = Math.abs(s), suffix = s >= 0 ? '전' : '후';
  if (a < 60) return s >= 0 ? '방금' : '곧';
  if (a < 3600) return `${Math.floor(a / 60)}분 ${suffix}`;
  if (a < 86400) return `${Math.floor(a / 3600)}시간 ${suffix}`;
  return `${Math.floor(a / 86400)}일 ${suffix}`;
}
export const shortId = (id: string | null | undefined): string => (id ? id.replace(/-/g, '').slice(0, 8) : NULL_TEXT);
export const shortHash = (h: string | null | undefined): string => (h ? h.slice(0, 10) : NULL_TEXT);
export function duration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return NULL_TEXT;
  if (sec < 60) return `${Math.round(sec)}초`;
  return `${Math.floor(sec / 60)}분 ${Math.round(sec % 60)}초`;
}
