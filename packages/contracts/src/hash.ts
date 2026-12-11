import { createHash } from 'node:crypto';

/** Deterministic JSON: object keys sorted, undefined dropped. Used for every snapshot/binding hash. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}
function sortValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortValue);
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) {
      const child = (v as Record<string, unknown>)[k];
      if (child !== undefined) out[k] = sortValue(child);
    }
    return out;
  }
  return v;
}
export const sha256Hex = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');
export const hashJson = (value: unknown): string => sha256Hex(canonicalJson(value));
