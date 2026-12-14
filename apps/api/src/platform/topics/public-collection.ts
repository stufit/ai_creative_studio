import { createHash } from 'node:crypto';
import { DomainError } from '@acs/contracts';
import type { PlatformStore, TrendObservation } from '../store/platform-store';
import { googleSnapshot, RSS_FRESH_MS, SOURCE_GOOGLE, SOURCE_WIKIPEDIA, wikipediaSnapshot, type DiscoveryEvidence, type PublicCall, type PublicSignal, type PublicSourceKey } from './public-sources';
import { SourceError, type FetchLike } from './source-http';
import { PUBLIC_POLICY_VERSION } from './policy';

export type ObservedSignal = PublicSignal & { observation: TrendObservation };
export interface PublicRunSummary {
  sourceKey: PublicSourceKey;
  runId: string;
  observations: number;
  skipped: number;
  metricDate: string | null;
  errorCode: string | null;
  calls: PublicCall[];
}

export async function rememberObservation(store: PlatformStore, row: Parameters<PlatformStore['trendObservations']['insert']>[0]): Promise<TrendObservation> {
  try { return await store.trendObservations.insert(row); }
  catch (e) {
    if (!(e instanceof DomainError && e.reason === 'DUPLICATE')) throw e;
    const current = await store.trendObservations.findOne(row.workspaceId, {
      sourceKey: row.sourceKey, externalKey: row.externalKey, observedBucket: row.observedBucket,
    });
    if (!current) throw e;
    return current;
  }
}

export async function collectPublicSource(
  store: PlatformStore, workspaceId: string, sourceKey: PublicSourceKey, now: Date,
  clock: () => Date, trigger: string, hourBucket: string, fetchImpl?: FetchLike,
): Promise<{ summary: PublicRunSummary; signals: ObservedSignal[] }> {
  const run = await store.trendRuns.insert({
    workspaceId, sourceKey, trigger, state: 'RUNNING', policyVersion: PUBLIC_POLICY_VERSION, quotaDay: now.toISOString().slice(0, 10),
    unitsSpent: 0, callsJson: [], countsJson: {}, errorCode: null, startedAt: now, finishedAt: null,
  });
  const calls: PublicCall[] = [];
  const fetchSnapshot = sourceKey === SOURCE_WIKIPEDIA ? wikipediaSnapshot : googleSnapshot;
  const snapshot = await fetchSnapshot(now, fetchImpl, calls).catch((e: unknown) => {
    if (!(e instanceof SourceError)) throw e;
    return { signals: [], skipped: 0, metricDate: null, errorCode: e.code };
  });
  // Only an earlier observation of the same Google trend occurrence can yield bucket growth.
  const earlier = new Map<string, TrendObservation>();
  if (sourceKey === SOURCE_GOOGLE && snapshot.signals.length) {
    const keys = snapshot.signals.map((s) => s.externalKey);
    const rows = await store.trendObservations.find(workspaceId, { sourceKey, externalKey: keys }, { orderBy: 'observedAt', desc: true });
    for (const row of rows) {
      if (row.observedBucket >= hourBucket || now.getTime() - row.observedAt.getTime() >= RSS_FRESH_MS) continue;
      if (!earlier.has(row.externalKey)) earlier.set(row.externalKey, row);
    }
  }
  const existingWiki = sourceKey === SOURCE_WIKIPEDIA && snapshot.metricDate
    ? await store.trendObservations.find(workspaceId, { sourceKey, observedBucket: snapshot.metricDate }) : [];
  const wikiByKey = new Map(existingWiki.map((r) => [r.externalKey, r]));
  const signals: ObservedSignal[] = [];
  for (const s of snapshot.signals) {
    const wiki = sourceKey === SOURCE_WIKIPEDIA;
    const observation = wikiByKey.get(s.externalKey) ?? await rememberObservation(store, {
      workspaceId, sourceKey, runId: run.id, externalKey: s.externalKey, region: wiki ? 'GLOBAL' : 'KR', language: wiki ? 'ko' : null,
      signal: s.signal, signalUnit: s.signalUnit, observedBucket: wiki ? s.evidence.metricDate : hourBucket, observedAt: now,
      evidenceJson: s.evidence as never, payloadHash: createHash('sha256').update(JSON.stringify([s.signal, s.evidence])).digest('hex'),
    });
    // For the same bucket, the observation stays append-only. Score and trace the stored sample.
    const evidence = observation.evidenceJson as unknown as DiscoveryEvidence;
    let ratio = s.velocityRatio;
    if (!wiki) {
      if (now.getTime() - Date.parse(evidence.metricDate) >= RSS_FRESH_MS) continue;
      const before = earlier.get(s.externalKey);
      ratio = before?.signal && (before.evidenceJson as unknown as DiscoveryEvidence).metricDate === evidence.metricDate
        ? observation.signal! / before.signal : null;
    }
    signals.push({ ...s, signal: observation.signal!, evidence, observation, velocityRatio: ratio });
  }
  const { skipped, metricDate, errorCode } = snapshot;
  const counts = { observations: signals.length, skipped, metricDate };
  await store.trendRuns.update(workspaceId, run.id, {
    state: errorCode ? (signals.length || errorCode === 'NO_FRESH_ITEMS' ? 'PARTIAL' : 'FAILED') : 'SUCCEEDED',
    countsJson: counts, callsJson: calls as never, errorCode, finishedAt: clock(),
  });
  return { summary: { sourceKey, runId: run.id, ...counts, errorCode, calls }, signals };
}
