import { createHash } from 'node:crypto';
import { DomainError } from '@acs/contracts';
import type { PlatformStore, TopicCandidate, TrendObservation } from '../store/platform-store';
import { ANGLE_FORMAT, type AngleGenerator, generateAngles } from './angles';
import { clusterVideos, type Cluster } from './cluster';
import { type Blocklist, gate1, gate2, termHits } from './gates';
import { CANDIDATE_TTL_MS, DAILY, POLICY_VERSION, REJECT_LEXICON, SOURCE_YOUTUBE, type TopicCategory, YOUTUBE_BUDGET, YOUTUBE_CATEGORY_CHARTS } from './policy';
import { median, scoreTopic } from './score';
import { type FetchLike, QuotaBudget, type YtVideo, YouTubeClient, YouTubeError, quotaDay } from './youtube';

/**
 * One collection run for one workspace (ADR-0014 §1, server side): discover with YouTube charts, store observations,
 * cluster, gate 1, preliminary score, validate the top candidates with search.list, final score, store candidates.
 * Every call is logged with its units on the trend_runs row. A failure in one call does not stop the others.
 */
export interface TopicDeps { store: PlatformStore; now: () => Date }
export interface CollectOptions {
  apiKey: string;
  trigger: 'MANUAL' | 'SCHEDULED' | 'CLI';
  fetchImpl?: FetchLike;
  maxValidations?: number;
  popularPages?: number;
  categoryCharts?: readonly string[];
  dailyUnits?: number;
}
export interface RunSummary {
  runId: string;
  day: string;
  quotaDay: string;
  unitsSpent: number;
  unitsSpentToday: number;
  calls: { endpoint: string; detail: string; units: number; ok: boolean; reason?: string }[];
  videos: number;
  clusters: number;
  byGate: Record<string, number>;
  byCode: Record<string, number>;
  validated: number;
  usable: number;
  errorCode: string | null;
}

/** KST calendar day (YYYY-MM-DD) and hour bucket. */
export const kstDay = (at: Date): string => new Date(at.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
export const kstHourBucket = (at: Date): string => new Date(at.getTime() + 9 * 3600_000).toISOString().slice(0, 13);

const viewsPerHour = (v: YtVideo, now: Date): number | null => {
  const t = Date.parse(v.publishedAt);
  if (v.views === null || Number.isNaN(t)) return null;
  return v.views / Math.max(1, (now.getTime() - t) / 3600_000);
};
const videoUrl = (id: string) => `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
const inc = (m: Record<string, number>, k: string, n = 1) => { m[k] = (m[k] ?? 0) + n; };

export async function blocklistOf(store: PlatformStore, workspaceId: string): Promise<Blocklist> {
  const rows = await store.topicBlocklist.find(workspaceId);
  return { terms: rows.filter((r) => r.kind === 'TERM').map((r) => r.value), categories: rows.filter((r) => r.kind === 'CATEGORY').map((r) => r.value) };
}

/** Units already spent today (Pacific day) by earlier runs of this workspace. */
export async function unitsSpentOn(store: PlatformStore, workspaceId: string, day: string): Promise<number> {
  return (await store.trendRuns.find(workspaceId, { sourceKey: SOURCE_YOUTUBE, quotaDay: day })).reduce((n, r) => n + r.unitsSpent, 0);
}

/** Novelty (ADR-0014 §6): same cluster approved in the last 30 days → 0; three or more approvals in the category → 0.5. */
async function noveltyOf(store: PlatformStore, workspaceId: string, now: Date): Promise<(key: string, category: TopicCategory | null) => number> {
  const since = now.getTime() - 30 * 86400_000;
  const approved = (await store.topicCandidates.find(workspaceId, { state: 'APPROVED' })).filter((c) => c.updatedAt.getTime() >= since);
  const keys = new Set(approved.map((c) => c.clusterKey));
  const perCat = new Map<string, number>();
  for (const c of approved) if (c.category) perCat.set(c.category, (perCat.get(c.category) ?? 0) + 1);
  return (key, category) => (keys.has(key) ? 0 : category && (perCat.get(category) ?? 0) >= 3 ? 0.5 : 1);
}

interface Built { cluster: Cluster; members: YtVideo[]; gate: ReturnType<typeof gate1>; vph: number | null; views: number; validation: Validation | null }
interface Validation { query: string; results: number; views: number; medianViewsPerHour: number | null; rejectCodes: string[]; videoIds: string[] }

export async function collectYouTubeTopics(deps: TopicDeps, workspaceId: string, o: CollectOptions): Promise<RunSummary> {
  const { store } = deps;
  const now = deps.now();
  const day = kstDay(now), qday = quotaDay(now);
  const spentBefore = await unitsSpentOn(store, workspaceId, qday);
  const budget = new QuotaBudget(o.dailyUnits ?? YOUTUBE_BUDGET.dailyUnits, spentBefore);
  const run = await store.trendRuns.insert({
    workspaceId, sourceKey: SOURCE_YOUTUBE, trigger: o.trigger, state: 'RUNNING', policyVersion: POLICY_VERSION, quotaDay: qday,
    unitsSpent: 0, callsJson: [] as never, countsJson: {} as never, errorCode: null, startedAt: now, finishedAt: null,
  });
  let errorCode: string | null = null;
  const yt = new YouTubeClient(o.apiKey, budget, o.fetchImpl);

  // 1. Discover: overall chart (music and games since 2025-07) and the per-category charts.
  const videos = new Map<string, YtVideo>();
  const add = (vs: YtVideo[]) => { for (const v of vs) { const cur = videos.get(v.id); if (cur) cur.seenOn = [...new Set([...cur.seenOn, ...v.seenOn])]; else videos.set(v.id, v); } };
  const charts: (string | undefined)[] = [undefined, ...(o.categoryCharts ?? YOUTUBE_CATEGORY_CHARTS)];
  for (const categoryId of charts) {
    try { add(await yt.mostPopular({ categoryId, pages: categoryId ? 1 : (o.popularPages ?? YOUTUBE_BUDGET.popularPages) })); } catch (e) {
      if (!(e instanceof YouTubeError)) throw e;
      if (e.code === 'QUOTA_BUDGET' || e.code === 'QUOTA_EXCEEDED') { errorCode = e.code; break; }
      if (e.code !== 'NOT_FOUND') errorCode = errorCode ?? e.code;
    }
  }

  // 2. Observations (append-only per hour bucket; a re-run in the same hour reuses the row).
  const bucket = kstHourBucket(now);
  const obsByVideo = new Map<string, TrendObservation>();
  for (const v of videos.values()) {
    const vph = viewsPerHour(v, now);
    const evidence = { title: v.title, channelTitle: v.channelTitle, categoryId: v.categoryId, publishedAt: v.publishedAt, url: videoUrl(v.id), seenOn: v.seenOn, viewsPerHour: vph === null ? null : Math.round(vph), durationSec: v.durationSec };
    const row = {
      workspaceId, runId: run.id, sourceKey: SOURCE_YOUTUBE, externalKey: v.id, region: 'KR', language: null, signal: v.views, signalUnit: 'VIEWS',
      observedBucket: bucket, observedAt: now, evidenceJson: evidence as never, payloadHash: createHash('sha256').update(JSON.stringify(evidence)).digest('hex'),
    };
    try { obsByVideo.set(v.id, await store.trendObservations.insert(row)); } catch (e) {
      if (!(e instanceof DomainError && e.reason === 'DUPLICATE')) throw e;
      const cur = await store.trendObservations.findOne(workspaceId, { sourceKey: SOURCE_YOUTUBE, externalKey: v.id, observedBucket: bucket });
      if (cur) obsByVideo.set(v.id, cur);
    }
  }

  // 3. Cluster and gate 1.
  const block = await blocklistOf(store, workspaceId);
  const novelty = await noveltyOf(store, workspaceId, now);
  const all = [...videos.values()];
  const built: Built[] = clusterVideos(all).map((cluster) => {
    const members = cluster.videoIds.map((id) => videos.get(id)!).filter(Boolean);
    const gate = gate1({ keywords: cluster.keywords, members: members.map((m) => ({ title: m.title, categoryId: m.categoryId, channelTitle: m.channelTitle })) }, block);
    const vphs = members.map((m) => viewsPerHour(m, now)).filter((x): x is number => x !== null);
    return { cluster, members, gate, vph: median(vphs), views: members.reduce((n, m) => n + (m.views ?? 0), 0), validation: null };
  });
  const prelim = (b: Built) => scoreTopic({ medianViewsPerHour: b.vph, views: b.views, validationViews: b.validation?.views ?? null, sources: 1, category: b.gate.category, path: b.gate.path, shortability: null, novelty: novelty(b.cluster.key, b.gate.category) });

  // 4. Validate the best gated candidates with search.list (100 units each), while the budget allows.
  const open = built.filter((b) => b.gate.state === 'PASS' || b.gate.state === 'ABSTRACT_ONLY').sort((a, b) => prelim(b).score - prelim(a).score);
  let validated = 0;
  const after = new Date(now.getTime() - 48 * 3600_000);
  for (const b of open.slice(0, o.maxValidations ?? YOUTUBE_BUDGET.maxValidations)) {
    if (errorCode === 'QUOTA_EXCEEDED') break;
    // Only the allowlisted anchor words are searched: unknown words may be names.
    const query = (b.gate.anchors.length ? b.gate.anchors : b.cluster.keywords).slice(0, 2).join(' ');
    try {
      const res = await yt.validate(query, after);
      const need = Math.max(1, Math.ceil(res.length / 2));
      const rejectCodes = Object.entries(REJECT_LEXICON).filter(([, terms]) => res.filter((v) => termHits(v.title, terms).length).length >= need).map(([c]) => c);
      b.validation = {
        query, results: res.length, views: res.reduce((n, v) => n + (v.views ?? 0), 0),
        medianViewsPerHour: median(res.map((v) => viewsPerHour(v, now)).filter((x): x is number => x !== null)), rejectCodes, videoIds: res.slice(0, 5).map((v) => v.id),
      };
      validated++;
      // What people post about this keyword right now is gated too: a keyword that is mostly incident news is rejected.
      if (res.length >= 3 && rejectCodes.length) b.gate = { ...b.gate, state: 'REJECTED', codes: [...rejectCodes, 'VALIDATION'], path: null };
    } catch (e) {
      if (!(e instanceof YouTubeError)) throw e;
      if (e.code === 'QUOTA_BUDGET' || e.code === 'QUOTA_EXCEEDED') { errorCode = errorCode ?? e.code; break; }
    }
  }

  // 5. Store candidates (one per cluster per KST day; a second run the same day refreshes signals).
  const byGate: Record<string, number> = {}, byCode: Record<string, number> = {};
  for (const b of built) {
    inc(byGate, b.gate.state);
    for (const c of b.gate.codes) inc(byCode, c);
    const s = prelim(b);
    const evidence = [...b.members].sort((x, y) => (y.views ?? 0) - (x.views ?? 0)).slice(0, 3)
      .map((m) => ({ url: videoUrl(m.id), title: m.title, channelTitle: m.channelTitle, views: m.views, publishedAt: m.publishedAt, categoryId: m.categoryId }));
    const isOpen = b.gate.state === 'PASS' || b.gate.state === 'ABSTRACT_ONLY';
    const fields = {
      // Label = the allowlisted anchor words when there are any; the other keywords are kept for the record and forbidden.
      label: (b.gate.anchors.length ? b.gate.anchors : b.cluster.keywords).join(' · '), keywords: b.cluster.keywords, category: b.gate.category, path: b.gate.path,
      gateState: b.gate.state, gateCodes: b.gate.codes, policyVersion: POLICY_VERSION, lastSeenAt: now,
      signalStrength: s.strength, velocity: s.velocity, sourceKeys: [SOURCE_YOUTUBE], score: isOpen ? s.score : null,
      scoreJson: { ...s, medianViewsPerHour: b.vph === null ? null : Math.round(b.vph), views: b.views, members: b.members.length, velocityUnit: 'VIEWS_PER_HOUR_PROXY' } as never,
      evidenceJson: evidence as never, validationJson: (b.validation as never) ?? null, forbiddenTerms: b.gate.forbiddenTerms,
    };
    let cand = await store.topicCandidates.findOne(workspaceId, { clusterKey: b.cluster.key, day });
    if (cand) {
      const keepState = cand.state === 'APPROVED' || cand.state === 'DISMISSED' || cand.state === 'READY';
      cand = await store.topicCandidates.update(workspaceId, cand.id, { ...fields, state: keepState ? cand.state : isOpen ? 'ANGLES_PENDING' : 'NEW', version: cand.version + 1 });
    } else {
      cand = await store.topicCandidates.insert({
        workspaceId, day, clusterKey: b.cluster.key, firstSeenAt: now, ...fields, state: isOpen ? 'ANGLES_PENDING' : 'NEW',
        expiresAt: new Date(now.getTime() + CANDIDATE_TTL_MS), version: 1,
      });
    }
    const have = new Set((await store.topicCandidateMembers.find(workspaceId, { candidateId: cand.id })).map((x) => x.externalKey));
    for (const m of b.members) {
      if (have.has(m.id)) continue;
      const obs = obsByVideo.get(m.id);
      try { await store.topicCandidateMembers.insert({ workspaceId, candidateId: cand.id, observationId: obs?.id ?? null, externalKey: m.id }); } catch (e) {
        if (!(e instanceof DomainError && e.reason === 'DUPLICATE')) throw e;
      }
    }
  }

  await expireCandidates(deps, workspaceId);
  await purgeYouTubeData(deps, workspaceId);
  const usable = (byGate.PASS ?? 0) + (byGate.ABSTRACT_ONLY ?? 0);
  const calls = budget.calls.map(({ endpoint, detail, units, ok, reason }) => ({ endpoint, detail, units, ok, ...(reason ? { reason } : {}) }));
  const counts = { videos: videos.size, clusters: built.length, byGate, byCode, validated, usable };
  await store.trendRuns.update(workspaceId, run.id, {
    state: errorCode ? (videos.size ? 'PARTIAL' : 'FAILED') : 'SUCCEEDED', unitsSpent: budget.spent, callsJson: calls as never, countsJson: counts as never,
    errorCode, finishedAt: deps.now(),
  });
  return { runId: run.id, day, quotaDay: qday, unitsSpent: budget.spent, unitsSpentToday: spentBefore + budget.spent, calls, ...counts, errorCode };
}

/**
 * Angles for today's best open candidates (ADR-0014 §7). Gate 2 checks each angle; a failing angle keeps only its codes.
 * Candidates whose output stays invalid after one retry keep ANGLES_PENDING (no server template).
 */
export async function generateTopicAngles(deps: TopicDeps, workspaceId: string, gen: AngleGenerator, o: { day?: string; limit?: number } = {}): Promise<{ candidates: number; ready: number; failed: number; rejectedAngles: number }> {
  const { store } = deps;
  const day = o.day ?? kstDay(deps.now());
  const block = await blocklistOf(store, workspaceId);
  const pending = (await store.topicCandidates.find(workspaceId, { day, state: 'ANGLES_PENDING', gateState: ['PASS', 'ABSTRACT_ONLY'] }))
    .sort((a, b) => (b.score ?? -1e9) - (a.score ?? -1e9)).slice(0, o.limit ?? DAILY.inbox);
  let ready = 0, failed = 0, rejectedAngles = 0;
  for (const c of pending) {
    // The model sees only the anchor words (allowlisted terms), never the forbidden ones as topic words.
    const keywords = c.keywords.filter((k) => !c.forbiddenTerms.includes(k));
    const res = await generateAngles(gen, { keywords: keywords.length ? keywords : [String(c.category)], category: c.category as TopicCategory, path: c.path ?? 'DIRECT', format: ANGLE_FORMAT.variant, durationSec: ANGLE_FORMAT.durationSec,
      // Channel names never go into a prompt; gate 2 checks them on the output. Only keyword-derived terms are listed.
      forbiddenTerms: c.forbiddenTerms.filter((t) => c.keywords.includes(t)) });
    if (!res.ok) {
      failed++;
      await store.topicCandidates.update(workspaceId, c.id, { scoreJson: { ...(c.scoreJson as object), angleError: res.code } as never });
      continue;
    }
    const existing = await store.topicAngles.find(workspaceId, { candidateId: c.id });
    let pos = existing.length, best: string | null = null, kept = 0;
    for (const a of res.angles) {
      const codes = gate2({ title: a.title, hook: a.hook, hints: a.hints }, c.forbiddenTerms, block);
      if (codes.length) rejectedAngles++; else kept++;
      if (!codes.length && (!best || (a.shortability !== 'TOO_BROAD' && best === 'TOO_BROAD'))) best = a.shortability;
      await store.topicAngles.insert({
        workspaceId, candidateId: c.id, position: ++pos, format: ANGLE_FORMAT.variant, durationSec: ANGLE_FORMAT.durationSec, title: a.title, hook: a.hook,
        beatsJson: a.hints as never, shortability: a.shortability, forbiddenTerms: c.forbiddenTerms, checkCodes: codes, modelRef: gen.modelRef,
        state: codes.length ? 'REJECTED_BY_CHECK' : 'DRAFT',
      });
    }
    const s0 = c.scoreJson as Record<string, unknown>;
    const s = scoreTopic({
      medianViewsPerHour: (s0.medianViewsPerHour as number | null) ?? null, views: (s0.views as number | null) ?? null, validationViews: ((c.validationJson as { views?: number } | null)?.views) ?? null,
      sources: c.sourceKeys.length, category: c.category as TopicCategory, path: c.path, shortability: best, novelty: (s0.novelty as number) ?? 1,
    });
    if (kept) ready++;
    await store.topicCandidates.update(workspaceId, c.id, kept
      ? { state: 'READY', score: s.score, scoreJson: { ...s0, ...s } as never, version: c.version + 1 }
      // All angles failed gate 2: the candidate goes to the hold tab (ADR-0014 §12).
      : { gateState: 'HOLD', gateCodes: [...c.gateCodes, 'ANGLES_REJECTED'], version: c.version + 1 });
  }
  return { candidates: pending.length, ready, failed, rejectedAngles };
}

/** Unapproved candidates older than 48 hours → EXPIRED. */
export async function expireCandidates(deps: TopicDeps, workspaceId: string): Promise<number> {
  const now = deps.now().getTime();
  let n = 0;
  for (const c of await deps.store.topicCandidates.find(workspaceId, { state: ['NEW', 'ANGLES_PENDING', 'READY'] })) {
    if (c.expiresAt.getTime() <= now) { await deps.store.topicCandidates.update(workspaceId, c.id, { state: 'EXPIRED', version: c.version + 1 }); n++; }
  }
  return n;
}

/**
 * YouTube API data retention (developer policies; ADR-0014 §3): observations are deleted after 30 days, and video titles
 * and channel names in evidence are cleared after 7 days (links and counts stay until the 30-day delete).
 */
export async function purgeYouTubeData(deps: TopicDeps, workspaceId: string): Promise<{ deleted: number; cleared: number }> {
  const now = deps.now().getTime();
  let deleted = 0, cleared = 0;
  for (const o of await deps.store.trendObservations.find(workspaceId, { sourceKey: SOURCE_YOUTUBE })) {
    const age = now - o.observedAt.getTime();
    if (age > 30 * 86400_000) {
      for (const m of await deps.store.topicCandidateMembers.find(workspaceId, { observationId: o.id })) await deps.store.topicCandidateMembers.update(workspaceId, m.id, { observationId: null });
      await deps.store.trendObservations.delete(workspaceId, o.id); deleted++;
    } else if (age > 7 * 86400_000) {
      const ev = o.evidenceJson as { title?: string | null; channelTitle?: string | null };
      if (ev?.title || ev?.channelTitle) { await deps.store.trendObservations.update(workspaceId, o.id, { evidenceJson: { ...ev, title: null, channelTitle: null } as never }); cleared++; }
    }
  }
  for (const c of await deps.store.topicCandidates.find(workspaceId)) {
    const age = now - c.firstSeenAt.getTime();
    const ev = c.evidenceJson as { title?: string | null; channelTitle?: string | null }[];
    if (age > 30 * 86400_000 && Array.isArray(ev) && ev.length) { await deps.store.topicCandidates.update(workspaceId, c.id, { evidenceJson: [] as never }); cleared++; } else if (age > 7 * 86400_000 && Array.isArray(ev) && ev.some((e) => e.title || e.channelTitle)) {
      await deps.store.topicCandidates.update(workspaceId, c.id, { evidenceJson: ev.map((e) => ({ ...e, title: null, channelTitle: null })) as never }); cleared++;
    }
  }
  return { deleted, cleared };
}

export type { TopicCandidate };
