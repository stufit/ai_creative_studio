import type { CommerceCapability, CommerceProvider } from '@acs/contracts';

/**
 * MANUAL adapter (commerce design §7): operator-entered products, officially generated links and CSV reports.
 * It performs no API call. COUPANG_PARTNERS stays unimplemented until account permissions are verified.
 */
export class ManualCommerceProvider implements CommerceProvider {
  readonly key = 'MANUAL';
  async capabilities(): Promise<CommerceCapability[]> { return ['REPORT_IMPORT']; }
}

export interface MetricWindow { from: string; to: string; scope: string }
const sameWindow = (a: MetricWindow, b: MetricWindow) => a.from === b.from && a.to === b.to && a.scope === b.scope;

/** A21: ratio is null (not 0) when either side is missing, the denominator is 0, or windows/scope differ. */
export function ratio(num: { value: number | null; window: MetricWindow }, den: { value: number | null; window: MetricWindow }): number | null {
  if (num.value === null || den.value === null || den.value === 0) return null;
  if (!sameWindow(num.window, den.window)) return null;
  return num.value / den.value;
}
export const ctr = ratio;
export const cvr = ratio;
