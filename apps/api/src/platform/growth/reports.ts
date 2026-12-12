import { createHash } from 'node:crypto';
import { DomainError } from '@acs/contracts';
import type { PlatformContext } from '../context';
import type { TrackingLink } from '../store/platform-store';
import type { ReportRow, ReportStatus } from './partners';
import { type AttributionLevel, type RevenueAfter, type RevenueProvenance, type RevenueRow, growthRepo } from './repo';

/**
 * Partners report import (§5.12, §6.5, A19/A20). Reports are not real time and get corrected later, so the same lines
 * arrive again (CSV re-upload, re-sync of the last N days). Rules:
 *  - each line has a stable report key (order id + product + subId; lines without an order id fall back to date + product
 *    + subId + occurrence); status and amounts are NOT part of the key;
 *  - revenue_events is append-only: a key's current value per status (PENDING / CONFIRMED / REVERSED) is the sum of its
 *    events; a re-sync appends only the deltas — none when nothing changed (no double counting), an ADJUSTMENT when an
 *    amount or status changed, a CANCEL_ADJUSTMENT moving the amount to REVERSED when it was canceled;
 *  - a line's subId matching an issued tracking link → attributionLevel TRACKING_LINK (per video × platform);
 *    otherwise ACCOUNT (shown only as an account/campaign total, never guessed onto a video).
 *  - click lines (per subId per day) are upserted into analytics_snapshots (kind PARTNERS_CLICKS).
 */
export const SCHEMA_VERSION = 'partners-csv-v1';
const STATUSES: ReportStatus[] = ['PENDING', 'CONFIRMED', 'REVERSED'];
const RANK: Record<ReportStatus, number> = { PENDING: 0, CONFIRMED: 1, REVERSED: 2 };

// ------------------------------------------------------------------ CSV

const HEADERS: Record<string, string[]> = {
  date: ['date', '날짜', '일자', '주문일', '주문일자', '주문일시', '클릭일', '취소일'],
  orderId: ['orderid', 'order_id', '주문번호', '주문id'],
  productId: ['productid', 'product_id', '상품id', '상품번호'],
  productName: ['productname', 'product_name', '상품명'],
  subId: ['subid', 'sub_id', '서브id', '채널id', '채널아이디', 'trackingcode', '트래킹코드'],
  quantity: ['quantity', 'qty', '수량', '구매수량', '주문수량'],
  gmv: ['gmv', 'amount', '구매액', '판매액', '주문금액', '결제금액'],
  commission: ['commission', '수수료', '예상수수료', '커미션'],
  status: ['status', 'type', '상태', '구분', '주문상태'],
  clicks: ['clicks', 'click', '클릭', '클릭수'],
};
const norm = (h: string) => h.replace(/^﻿/, '').trim().toLowerCase().replace(/[\s()]/g, '');

export function splitCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

const money = (v: string | undefined): number | null => {
  if (v === undefined) return null;
  const s = v.replace(/[,원\s₩]/g, '');
  if (s === '' || s === '-') return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n) : NaN;
};
function statusOf(v: string | undefined, commission: number | null): ReportStatus | null {
  const s = (v ?? '').trim().toLowerCase();
  if (!s) return commission !== null && commission < 0 ? 'REVERSED' : 'PENDING';
  if (/cancel|취소|반품|refund|환불|reverse/.test(s)) return 'REVERSED';
  if (/confirm|확정|정산|settled/.test(s)) return 'CONFIRMED';
  if (/order|주문|pending|예정|미확정|구매|purchase/.test(s)) return 'PENDING';
  if (/click|클릭/.test(s)) return 'PENDING';
  return null;
}
function dateOf(v: string | undefined): string | null {
  const s = (v ?? '').trim();
  const m = /^(\d{4})[-./]?(\d{2})[-./]?(\d{2})/.exec(s);
  if (!m) return null;
  const d = `${m[1]}-${m[2]}-${m[3]}`;
  return Number.isNaN(Date.parse(`${d}T00:00:00Z`)) ? null : d;
}

export interface CsvParse { rows: ReportRow[]; errors: { line: number; message: string }[]; kind: 'order' | 'click' }

export function parseReportCsv(text: string): CsvParse {
  const all = splitCsv(text);
  if (all.length < 2) throw new DomainError('VALIDATION', 'CSV has no data lines', [{ path: 'csv', message: '헤더와 데이터 줄이 필요합니다' }]);
  const header = all[0]!.map(norm);
  const col: Record<string, number> = {};
  for (const [k, names] of Object.entries(HEADERS)) { const i = header.findIndex((h) => names.includes(h)); if (i >= 0) col[k] = i; }
  if (col.date === undefined) throw new DomainError('VALIDATION', 'CSV needs a date column', [{ path: 'csv', message: '날짜 열이 없습니다' }]);
  const kind: 'order' | 'click' = col.commission !== undefined ? 'order' : col.clicks !== undefined ? 'click' : (() => {
    throw new DomainError('VALIDATION', 'CSV needs a commission or clicks column', [{ path: 'csv', message: '수수료 또는 클릭 열이 없습니다' }]);
  })();
  const rows: ReportRow[] = [], errors: CsvParse['errors'] = [];
  all.slice(1).forEach((cells, idx) => {
    const line = idx + 2;
    const get = (k: string) => (col[k] === undefined ? undefined : cells[col[k]!]?.trim());
    const date = dateOf(get('date'));
    if (!date) { errors.push({ line, message: '날짜를 읽을 수 없습니다' }); return; }
    const sub = get('subId') || null;
    if (kind === 'click') {
      const clicks = money(get('clicks'));
      if (clicks === null || Number.isNaN(clicks) || clicks < 0) { errors.push({ line, message: '클릭 수를 읽을 수 없습니다' }); return; }
      rows.push({ kind, line, date, subId: sub, orderId: null, productId: null, productName: null, quantity: null, gmvKrw: null, commissionKrw: null, status: 'PENDING', clicks });
      return;
    }
    const commission = money(get('commission'));
    if (commission === null || Number.isNaN(commission)) { errors.push({ line, message: '수수료를 읽을 수 없습니다' }); return; }
    const status = statusOf(get('status'), commission);
    if (!status) { errors.push({ line, message: `알 수 없는 상태: ${get('status')}` }); return; }
    const qty = money(get('quantity')), gmv = money(get('gmv'));
    rows.push({
      kind, line, date, subId: sub, orderId: get('orderId') || null, productId: get('productId') || null, productName: get('productName') || null,
      quantity: qty === null || Number.isNaN(qty) ? null : qty, gmvKrw: gmv === null || Number.isNaN(gmv) ? null : Math.abs(gmv),
      commissionKrw: Math.abs(commission), status, clicks: null,
    });
  });
  return { rows, errors, kind };
}

// ------------------------------------------------------------------ upsert engine

export type LineOutcome = 'NEW' | 'UNCHANGED' | 'REVISED' | 'CANCELED' | 'ERROR';
export interface LineResult {
  line: number; kind: 'order' | 'click'; date: string; subId: string | null; key: string | null; outcome: LineOutcome; message?: string;
  matched: boolean; trackingLinkId: string | null; projectId: string | null; platform: string | null; attributionLevel: AttributionLevel | null;
  status: ReportStatus | null; commissionKrw: number | null; clicks: number | null;
}
export interface ImportResult {
  dryRun: boolean; source: RevenueProvenance['source']; fileHash: string | null; importId: string | null; kind: 'order' | 'click' | 'mixed';
  period: { from: string | null; to: string | null };
  counts: { lines: number; new: number; unchanged: number; revised: number; canceled: number; matched: number; unmatched: number; errors: number };
  /** Sums of the lines as reported (not of the deltas). */
  totals: { pendingKrw: number; confirmedKrw: number; reversedKrw: number; clicks: number };
  /** Events that were (dry run: would be) appended. */
  appended: number;
  lines: LineResult[];
}

type Pending = Omit<RevenueRow, 'id' | 'createdAt'>;

export async function importReport(ctx: PlatformContext, ws: string, input: {
  rows: ReportRow[]; errors?: { line: number; message: string }[]; dryRun: boolean; source: RevenueProvenance['source'];
  fileHash?: string | null; actorId?: string | null; kind: ImportResult['kind'];
}): Promise<ImportResult> {
  const repo = growthRepo(ctx);
  const flags = await ctx.flags(ws);
  const links = await ctx.store.trackingLinks.find(ws);
  const bySub = new Map(links.filter((l) => l.subId).map((l) => [l.subId!, l]));
  const accountId = await repo.partnersAccount(ws);

  // Keys for this batch (occurrence counter for lines without an order id).
  const seen = new Map<string, number>();
  const keyed = input.rows.map((r) => {
    if (r.kind === 'click') return { r, key: `clk|${r.date}|${r.subId ?? '-'}` };
    let base: string;
    if (r.orderId) base = `ord|${r.orderId}|${r.productId ?? '-'}|${r.subId ?? '-'}`;
    else base = `${r.status === 'REVERSED' ? 'cxl' : 'ord'}|${r.date}|${r.productId ?? '-'}|${r.subId ?? '-'}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { r, key: r.orderId ? base : `${base}|#${n}` };
  });

  const orderKeys = keyed.filter((k) => k.r.kind === 'order').map((k) => k.key);
  const existing = orderKeys.length ? await repo.revenue(ws, [...new Set(orderKeys)]) : [];
  const events = new Map<string, Pending[]>();
  for (const e of existing.sort((a, b) => a.revision - b.revision)) events.set(e.externalEventId, [...(events.get(e.externalEventId) ?? []), e]);
  const clickSnaps = keyed.some((k) => k.r.kind === 'click') ? await repo.snapshots(ws, { partnersClicks: true }) : [];
  const clickByKey = new Map(clickSnaps.map((s) => [String(s.metrics.key), s]));

  const appended: Pending[] = [];
  const clickWrites: { key: string; r: ReportRow; link: TrackingLink | undefined; existingId: string | null }[] = [];
  const lines: LineResult[] = [];
  const totals = { pendingKrw: 0, confirmedKrw: 0, reversedKrw: 0, clicks: 0 };

  for (const { r, key } of keyed) {
    const link = flags.partners.subIdAttribution && r.subId ? bySub.get(r.subId) : undefined;
    const level: AttributionLevel = link ? 'TRACKING_LINK' : 'ACCOUNT';
    const base: LineResult = {
      line: r.line, kind: r.kind, date: r.date, subId: r.subId, key, outcome: 'NEW', matched: !!link, trackingLinkId: link?.id ?? null, projectId: link?.projectId ?? null,
      platform: link?.platform ?? null, attributionLevel: level, status: r.kind === 'order' ? r.status : null, commissionKrw: r.commissionKrw, clicks: r.clicks,
    };
    if (r.kind === 'click') {
      totals.clicks += r.clicks ?? 0;
      const prev = clickByKey.get(key);
      if (prev && Number(prev.metrics.clicks) === r.clicks) { lines.push({ ...base, outcome: 'UNCHANGED' }); continue; }
      clickWrites.push({ key, r, link, existingId: prev?.id ?? null });
      clickByKey.set(key, { ...(prev ?? { id: '', workspaceId: ws, postId: null, sampledAt: new Date(), source: 'API', createdAt: new Date() }), metrics: { key, clicks: r.clicks } } as never);
      lines.push({ ...base, outcome: prev ? 'REVISED' : 'NEW' });
      continue;
    }
    const amount = r.commissionKrw ?? 0;
    if (r.status === 'PENDING') totals.pendingKrw += amount; else if (r.status === 'CONFIRMED') totals.confirmedKrw += amount; else totals.reversedKrw += amount;

    const hist = events.get(key) ?? [];
    const fresh = hist.length === 0;
    const net = Object.fromEntries(STATUSES.map((s) => [s, hist.filter((e) => e.status === s).reduce((a, e) => a + e.amountMinor, 0)])) as Record<ReportStatus, number>;
    const last = hist[hist.length - 1]?.provenance.after;
    // Status only moves forward (PENDING → CONFIRMED → REVERSED): an older report line re-synced later never un-cancels
    // or un-confirms a key.
    if (last && RANK[r.status] < RANK[last.status]) { lines.push({ ...base, outcome: 'UNCHANGED', message: '이후 상태가 이미 반영됨' }); continue; }
    // Desired net per status after this line.
    const want: Record<ReportStatus, number> = { PENDING: 0, CONFIRMED: 0, REVERSED: 0 };
    if (r.status === 'REVERSED') {
      if (fresh && !r.orderId) { want.PENDING = -amount; want.REVERSED = amount; } // a cancel line that cannot be matched to its order line
      else want.REVERSED = amount || net.PENDING + net.CONFIRMED + net.REVERSED;
    } else want[r.status] = amount;
    const after: RevenueAfter = { status: r.status, commissionKrw: amount, gmvKrw: r.gmvKrw, quantity: r.quantity };
    const deltas = STATUSES.map((s) => ({ s, d: want[s] - net[s] })).filter((x) => x.d !== 0);
    const metaChanged = !!last && (last.gmvKrw !== after.gmvKrw || last.quantity !== after.quantity || last.status !== after.status);
    if (!fresh && !deltas.length && !metaChanged) { lines.push({ ...base, outcome: 'UNCHANGED' }); continue; }
    const cancel = r.status === 'REVERSED';
    const reason: RevenueProvenance['reason'] = fresh && !cancel ? 'NEW' : cancel ? 'CANCEL' : 'CORRECTION';
    const type: RevenueRow['type'] = fresh && !cancel ? 'ORDER' : cancel ? 'CANCEL_ADJUSTMENT' : 'ADJUSTMENT';
    let rev = hist.length ? Math.max(...hist.map((e) => e.revision)) : 0;
    const toWrite = deltas.length ? deltas : [{ s: r.status, d: 0 }];
    // Negative deltas first so a status move reads as "leave PENDING, enter CONFIRMED".
    toWrite.sort((a, b) => a.d - b.d);
    for (const { s, d } of toWrite) {
      const ev: Pending = {
        workspaceId: ws, accountId, externalEventId: key, revision: ++rev, type, amountMinor: d, currency: 'KRW', eventDate: new Date(`${r.date}T00:00:00+09:00`), status: s,
        provenance: { source: input.source, line: r.line, date: r.date, subId: r.subId, orderId: r.orderId, productId: r.productId, after, reason },
        reportImportId: null, trackingLinkId: link?.id ?? null, attributionLevel: level,
      };
      appended.push(ev);
      hist.push(ev);
    }
    events.set(key, hist);
    lines.push({ ...base, outcome: cancel ? 'CANCELED' : fresh ? 'NEW' : 'REVISED' });
  }
  for (const e of input.errors ?? []) lines.push({ line: e.line, kind: input.kind === 'click' ? 'click' : 'order', date: '', subId: null, key: null, outcome: 'ERROR', message: e.message, matched: false, trackingLinkId: null, projectId: null, platform: null, attributionLevel: null, status: null, commissionKrw: null, clicks: null });
  lines.sort((a, b) => a.line - b.line);

  const dates = input.rows.map((r) => r.date).sort();
  const result: ImportResult = {
    dryRun: input.dryRun, source: input.source, fileHash: input.fileHash ?? null, importId: null, kind: input.kind,
    period: { from: dates[0] ?? null, to: dates[dates.length - 1] ?? null },
    counts: {
      lines: lines.length, new: lines.filter((l) => l.outcome === 'NEW').length, unchanged: lines.filter((l) => l.outcome === 'UNCHANGED').length,
      revised: lines.filter((l) => l.outcome === 'REVISED').length, canceled: lines.filter((l) => l.outcome === 'CANCELED').length,
      matched: lines.filter((l) => l.outcome !== 'ERROR' && l.matched).length, unmatched: lines.filter((l) => l.outcome !== 'ERROR' && !l.matched).length,
      errors: lines.filter((l) => l.outcome === 'ERROR').length,
    },
    totals, appended: appended.length + clickWrites.length, lines,
  };
  if (input.dryRun) return result;

  // Commit: one import record per file (a re-upload of the same file reuses it), then the deltas.
  if (input.source === 'CSV' && input.fileHash) {
    const prior = (await repo.imports(ws)).find((i) => i.fileHash === input.fileHash && i.accountId === accountId);
    const imp = prior ?? await repo.addImport({
      workspaceId: ws, accountId, fileHash: input.fileHash, schemaVersion: SCHEMA_VERSION, status: 'COMMITTED', importedAt: ctx.now(), importedById: input.actorId ?? null,
      periodStart: new Date(`${result.period.from ?? ctx.now().toISOString().slice(0, 10)}T00:00:00+09:00`), periodEnd: new Date(`${result.period.to ?? ctx.now().toISOString().slice(0, 10)}T00:00:00+09:00`),
    });
    result.importId = imp.id;
    for (const e of appended) e.reportImportId = imp.id;
  }
  await repo.appendRevenue(appended);
  for (const w of clickWrites) {
    const metrics = { kind: 'PARTNERS_CLICKS', key: w.key, subId: w.r.subId, date: w.r.date, clicks: w.r.clicks, trackingLinkId: w.link?.id ?? null, source: input.source, updatedAt: ctx.now().toISOString() };
    if (w.existingId) await repo.updateSnapshot(ws, w.existingId, metrics);
    else await repo.addSnapshot({ workspaceId: ws, postId: null, sampledAt: new Date(`${w.r.date}T00:00:00+09:00`), source: input.source === 'CSV' ? 'MANUAL' : 'API', metrics });
  }
  return result;
}

export const fileHash = (text: string): string => createHash('sha256').update(text.replace(/\r\n/g, '\n').trim()).digest('hex');

// ------------------------------------------------------------------ aggregation helpers

export interface KeyState { key: string; net: Record<ReportStatus, number>; after: RevenueAfter; trackingLinkId: string | null; level: AttributionLevel; date: string }
/** Current state of every report key (sum of its append-only events). */
export function keyStates(events: RevenueRow[]): KeyState[] {
  const by = new Map<string, RevenueRow[]>();
  for (const e of events) by.set(e.externalEventId, [...(by.get(e.externalEventId) ?? []), e]);
  return [...by.entries()].map(([key, evs]) => {
    evs.sort((a, b) => a.revision - b.revision);
    const net = Object.fromEntries(STATUSES.map((s) => [s, evs.filter((e) => e.status === s).reduce((a, e) => a + e.amountMinor, 0)])) as Record<ReportStatus, number>;
    const last = evs[evs.length - 1]!;
    return { key, net, after: last.provenance.after, trackingLinkId: last.trackingLinkId, level: last.attributionLevel, date: last.provenance.date };
  });
}
