import { randomUUID } from 'node:crypto';
import { koreanNarrationVoice, DomainError } from '@acs/contracts';
import type { PrismaClient } from '@acs/db';
import type { Actor } from '@acs/orchestrator';
import { OPERATORS, type PlatformContext, READERS, fail, oneOf, str } from '../context';
import { type PlatformStore, prismaPlatformStore, type TopicAngle, type TopicBrief, type TopicCandidate } from '../store/platform-store';
import { BRIEF_CONSUMER, buildBrief, briefHash, explainerFormatReady, type TopicBriefV1 } from './brief';
import { blocklistOf, type CollectOptions, collectTopics, collectYouTubeTopics, generateTopicAngles, kstDay, unitsSpentOn } from './collect';
import { CATEGORIES, DAILY, DISMISS_REASONS, POLICY_VERSION, PUBLIC_POLICY_VERSION, SOURCE_YOUTUBE, type TopicCategory, WEIGHTS_VERSION, YOUTUBE_BUDGET } from './policy';
import { scoreTopic, type PublicMetrics } from './score';
import { gate2 } from './gates';
import { SOURCE_GOOGLE, SOURCE_WIKIPEDIA } from './public-sources';
import { quotaDay } from './youtube';
import type { AngleGenerator } from './angles';
import { lockTopicWorkspace, withMemoryTopicLock } from './topic-lock';

/**
 * W17 topic inbox (docs/PLATFORM_WEB_DESIGN.md §5.16, ADR-0014 §10). Reads are for members; approve and dismiss for
 * OWNER/OPERATOR; the abstracted path, blocking and classifying a held candidate for OWNER only.
 */
const OPEN_GATES = ['PASS', 'ABSTRACT_ONLY'] as const;
const OWNER_ONLY = ['OWNER'] as const;
const TABS = ['today', 'hold', 'rejected', 'past'] as const;

export function candidateView(c: TopicCandidate, angles: TopicAngle[] = []) {
  const ev = Array.isArray(c.evidenceJson) ? (c.evidenceJson as Record<string, unknown>[]) : [];
  return {
    id: c.id, day: c.day, label: c.label, keywords: c.keywords, category: c.category, path: c.path, gateState: c.gateState, gateCodes: c.gateCodes,
    policyVersion: c.policyVersion, score: c.score, scoreBreakdown: c.scoreJson, state: c.state, sourceKeys: c.sourceKeys,
    firstSeenAt: c.firstSeenAt.toISOString(), lastSeenAt: c.lastSeenAt.toISOString(), expiresAt: c.expiresAt.toISOString(), version: c.version,
    forbiddenTerms: c.forbiddenTerms, validation: c.validationJson ?? null,
    // Links only; the server never opens them.
    evidence: ev.map((e) => ({
      sourceKey: e.sourceKey ?? SOURCE_YOUTUBE, url: e.url, title: e.title ?? null, channelTitle: e.channelTitle ?? null,
      views: e.views ?? null, publishedAt: e.publishedAt ?? null, metricDate: e.metricDate ?? null,
      signal: e.signal ?? null, signalUnit: e.signalUnit ?? null, relatedLinks: e.relatedLinks ?? [],
    })),
    angles: angles.sort((a, b) => a.position - b.position).map((a) => ({
      id: a.id, position: a.position, format: a.format, durationSec: a.durationSec, title: a.title, hook: a.hook, beats: a.beatsJson, shortability: a.shortability,
      state: a.state, checkCodes: a.checkCodes, modelRef: a.modelRef,
    })),
  };
}

async function approvalsOn(store: PlatformStore, workspaceId: string, day: string): Promise<number> {
  return (await store.topicDecisions.find(workspaceId, { action: 'APPROVE' })).filter((d) => kstDay(d.createdAt) === day).length;
}

export async function listTopics(ctx: PlatformContext, actor: Actor, q: { date?: string; tab?: string }) {
  await ctx.requireRole(actor, READERS);
  const ws = actor.workspaceId, now = ctx.now(), today = kstDay(now);
  const day = q.date && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? q.date : today;
  const tab = q.tab ? oneOf(q.tab, TABS, 'tab') : 'today';
  const all = await ctx.store.topicCandidates.find(ws, { day });
  const current = all.filter((c) => c.state === 'APPROVED' || (c.state !== 'EXPIRED' && c.expiresAt > now));
  const approvals = await approvalsOn(ctx.store, ws, today);
  const lastRuns = (await Promise.all([SOURCE_YOUTUBE, SOURCE_WIKIPEDIA, SOURCE_GOOGLE].map(async (sourceKey) =>
    (await ctx.store.trendRuns.find(ws, { sourceKey }, { orderBy: 'startedAt', desc: true, limit: 1 }))[0]))).filter((r) => !!r).map(runView);
  const lastRun = lastRuns.find((r) => r.sourceKey === SOURCE_YOUTUBE) ?? null;
  const meta = {
    day, tab, policyVersion: lastRuns.some((r) => r.sourceKey !== SOURCE_YOUTUBE) ? PUBLIC_POLICY_VERSION : POLICY_VERSION, weightsVersion: WEIGHTS_VERSION, limits: DAILY, approvalsToday: approvals,
    formatReady: explainerFormatReady(), formatKey: BRIEF_CONSUMER,
    lastRun, lastRuns,
    totals: Object.fromEntries(['PASS', 'ABSTRACT_ONLY', 'HOLD', 'REJECTED', 'NOISE'].map((g) => [g, (g === 'PASS' || g === 'ABSTRACT_ONLY' || g === 'HOLD' ? current : all).filter((c) => c.gateState === g).length])),
  };
  if (tab === 'rejected') {
    const byCode: Record<string, number> = {};
    for (const c of all.filter((x) => x.gateState === 'REJECTED' || x.gateState === 'NOISE')) for (const code of c.gateCodes) byCode[code] = (byCode[code] ?? 0) + 1;
    // Labels only for non-adult items (ADR-0014 §10); adult items are counted, never shown.
    const items = all.filter((x) => x.gateState === 'REJECTED' && !x.gateCodes.includes('ADULT')).sort((a, b) => a.label.localeCompare(b.label)).slice(0, 200)
      .map((c) => ({ id: c.id, label: c.label, codes: c.gateCodes, sourceKeys: c.sourceKeys }));
    return { ...meta, byCode, items };
  }
  let rows: TopicCandidate[];
  if (tab === 'today') {
    rows = current.filter((c) => (OPEN_GATES as readonly string[]).includes(c.gateState) && ['READY', 'ANGLES_PENDING', 'APPROVED'].includes(c.state))
      .sort((a, b) => (b.score ?? -1e9) - (a.score ?? -1e9)).slice(0, DAILY.inbox);
  } else if (tab === 'hold') {
    rows = current.filter((c) => c.gateState === 'HOLD' && c.state !== 'DISMISSED').sort((a, b) => (b.signalStrength ?? -1) - (a.signalStrength ?? -1)).slice(0, 50);
  } else {
    rows = (await ctx.store.topicCandidates.find(ws, { state: ['APPROVED', 'DISMISSED', 'EXPIRED'] }, { orderBy: 'updatedAt', desc: true, limit: 50 }));
  }
  const angles = rows.length ? await ctx.store.topicAngles.find(ws, { candidateId: rows.map((r) => r.id) }) : [];
  return { ...meta, items: rows.map((c) => candidateView(c, angles.filter((a) => a.candidateId === c.id))) };
}

export async function getTopic(ctx: PlatformContext, actor: Actor, id: string) {
  await ctx.requireRole(actor, READERS);
  const c = await ctx.store.topicCandidates.get(actor.workspaceId, id);
  if (!c || c.gateCodes.includes('ADULT')) throw new DomainError('NOT_FOUND', 'Not found');
  const [angles, decisions, brief] = await Promise.all([
    ctx.store.topicAngles.find(actor.workspaceId, { candidateId: id }),
    ctx.store.topicDecisions.find(actor.workspaceId, { candidateId: id }),
    ctx.store.topicBriefs.findOne(actor.workspaceId, { candidateId: id }),
  ]);
  return {
    ...candidateView(c, angles),
    decisions: decisions.map((d) => ({ id: d.id, action: d.action, reasonCode: d.reasonCode, actorId: d.actorId, policyVersion: d.policyVersion, createdAt: d.createdAt.toISOString() })),
    brief: brief ? briefView(brief) : null,
  };
}

/** Runs `fn` with a store bound to one PostgreSQL transaction (in memory: the plain store). */
async function inTx<T>(ctx: PlatformContext, fn: (store: PlatformStore) => Promise<T>): Promise<T> {
  if (!ctx.db) return fn(ctx.store);
  return (ctx.db as PrismaClient).$transaction((tx) => fn(prismaPlatformStore(tx as PrismaClient)));
}

const loadOpen = async (store: PlatformStore, ws: string, id: string, version: unknown, now: Date): Promise<TopicCandidate> => {
  const c = await store.topicCandidates.get(ws, id);
  if (!c || c.gateCodes.includes('ADULT')) throw new DomainError('NOT_FOUND', 'Not found');
  if (version !== undefined && version !== null && Number(version) !== c.version) throw new DomainError('CONFLICT', 'The candidate changed; reload', [], 'VERSION_CONFLICT');
  if (c.state === 'EXPIRED' || c.expiresAt.getTime() <= now.getTime()) throw new DomainError('INVALID_TRANSITION', '48시간이 지나 만료된 주제입니다.', [], 'EXPIRED');
  if (c.state === 'APPROVED' || c.state === 'DISMISSED') throw new DomainError('INVALID_TRANSITION', `이미 처리된 주제입니다 (${c.state}).`, [], 'ALREADY_DECIDED');
  return c;
};

/**
 * Approve one angle (ADR-0014 §10): daily approval cap, the abstracted path needs OWNER and an explicit confirmation,
 * then the brief is frozen (hash) with its hand-off record, the decision is recorded and the candidate is APPROVED.
 * The brief row's unique(candidate) makes two concurrent approvals produce one brief; the loser gets 409.
 */
export async function approveTopic(ctx: PlatformContext, actor: Actor, id: string, body: unknown) {
  const role = await ctx.requireRole(actor, OPERATORS);
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const angleId = str(b.angleId, 'angleId', 64);
  const rawVoice = b.voiceProfileId;
  const voice = typeof rawVoice === 'string' ? koreanNarrationVoice(rawVoice) : undefined;
  if (rawVoice !== undefined && !voice) fail('voiceProfileId', '지원하는 한국어 내레이션 음성을 선택하세요.');
  const keyframeSource = b.keyframeSource === undefined ? undefined : oneOf(b.keyframeSource, ['LOCAL_FLUX', 'MANUAL_UPLOAD', 'FLOW_BROWSER'] as const, 'keyframeSource');
  const ws = actor.workspaceId, now = ctx.now();
  const approve = async (store: PlatformStore) => {
    if (keyframeSource && Number.isSafeInteger(b.version)) {
      const current = await store.topicCandidates.get(ws, id);
      if (current?.state === 'APPROVED' && current.version === Number(b.version) + 1) {
        const prior = await store.topicBriefs.findOne(ws, { candidateId: id });
        const frozen = prior?.briefJson as unknown as TopicBriefV1 | undefined;
        if (prior && prior.angleId === angleId && frozen?.keyframeSource === keyframeSource && frozen.voiceProfileId === voice?.id) {
          return { candidateId: id, decisionId: prior.decisionId, brief: briefView(prior) };
        }
      }
    }
    const c = await loadOpen(store, ws, id, b.version, now);
    if (keyframeSource === 'FLOW_BROWSER' && c.path !== 'DIRECT') fail('keyframeSource', '직접 경로만 자동 Flow로 제작할 수 있습니다.');
    if (c.gateState !== 'PASS' && c.gateState !== 'ABSTRACT_ONLY') throw new DomainError('INVALID_TRANSITION', '게이트를 통과하지 않은 주제는 승인할 수 없습니다.', [], 'GATE');
    if (c.state !== 'READY') throw new DomainError('INVALID_TRANSITION', '각도가 준비되지 않았습니다.', [], 'ANGLES_PENDING');
    if (c.path === 'ABSTRACTED') {
      if (role !== 'OWNER') throw new DomainError('FORBIDDEN', '"주제만" 경로는 소유자만 승인할 수 있습니다.');
      if (b.confirmAbstract !== true) fail('confirmAbstract', '이름·얼굴·로고·화면을 쓰지 않는다는 확인이 필요합니다.');
    }
    const angle = await store.topicAngles.get(ws, angleId);
    if (!angle || angle.candidateId !== c.id || angle.state !== 'DRAFT') fail('angleId', 'not an approvable angle of this candidate');
    const checkCodes = gate2({ title: angle!.title, hook: angle!.hook, hints: angle!.beatsJson as string[] }, c.forbiddenTerms, await blocklistOf(store, ws));
    if (checkCodes.length) throw new DomainError('INVALID_TRANSITION', '각도가 현재 안전 검사를 통과하지 못했습니다.', [], 'GATE');
    if ((await approvalsOn(store, ws, kstDay(now))) >= DAILY.approvals) throw new DomainError('BUDGET', `오늘 승인 상한(${DAILY.approvals}개)에 도달했습니다.`, [], 'DAILY_APPROVAL_CAP');

    const decisionId = randomUUID();
    const brief = buildBrief({
      candidateId: c.id, angleId: angle!.id, policyVersion: c.policyVersion, category: c.category as TopicCategory, path: c.path ?? 'DIRECT',
      title: angle!.title, hook: angle!.hook, hints: angle!.beatsJson as string[], forbiddenTerms: c.forbiddenTerms,
      durationSec: angle!.durationSec, voiceProfileId: voice?.id, keyframeSource,
      sources: [...new Set((c.evidenceJson as { url: string }[]).map((e) => e.url))],
    });
    let row: TopicBrief;
    try {
      row = await store.topicBriefs.insert({
        workspaceId: ws, candidateId: c.id, angleId: angle!.id, decisionId, schema: brief.schema, briefJson: brief as never, briefHash: briefHash(brief),
        consumer: BRIEF_CONSUMER, handoffState: explainerFormatReady() ? 'READY_FOR_FORMAT' : 'WAITING_FORMAT', projectId: null, consumedAt: null, automationIssue: null,
      });
    } catch (e) {
      if (e instanceof DomainError && e.reason === 'DUPLICATE') throw new DomainError('CONFLICT', '이미 승인된 주제입니다.', [], 'ALREADY_DECIDED');
      throw e;
    }
    await store.topicDecisions.insert({ id: decisionId, workspaceId: ws, candidateId: c.id, angleId: angle!.id, actorId: actor.userId, action: 'APPROVE', reasonCode: null, note: null, policyVersion: c.policyVersion });
    await store.topicAngles.update(ws, angle!.id, { state: 'SELECTED' });
    await store.topicCandidates.update(ws, c.id, { state: 'APPROVED', version: c.version + 1 }, { version: c.version });
    return { candidateId: c.id, decisionId, brief: briefView(row) };
  };
  if (!ctx.db) return withMemoryTopicLock(ws, () => approve(ctx.store));
  return ctx.db.$transaction(async (tx) => {
    await lockTopicWorkspace(tx, ws);
    return approve(prismaPlatformStore(tx as PrismaClient));
  });
}

export async function dismissTopic(ctx: PlatformContext, actor: Actor, id: string, body: unknown) {
  await ctx.requireRole(actor, OPERATORS);
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const reasonCode = oneOf(b.reasonCode, DISMISS_REASONS, 'reasonCode');
  const note = str(b.note, 'note', 300, false) || null;
  const ws = actor.workspaceId;
  return inTx(ctx, async (store) => {
    const c = await loadOpen(store, ws, id, b.version, ctx.now());
    await store.topicDecisions.insert({ workspaceId: ws, candidateId: c.id, angleId: null, actorId: actor.userId, action: 'DISMISS', reasonCode, note, policyVersion: c.policyVersion });
    return candidateView(await store.topicCandidates.update(ws, c.id, { state: 'DISMISSED', version: c.version + 1 }));
  });
}

/** OWNER: dismiss and add a blocklist entry (a term, default the first keyword, or the candidate's category). */
export async function blockTopic(ctx: PlatformContext, actor: Actor, id: string, body: unknown) {
  await ctx.requireRole(actor, [...OWNER_ONLY]);
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const kind = oneOf(b.kind ?? 'TERM', ['TERM', 'CATEGORY'] as const, 'kind');
  const reason = str(b.reason, 'reason', 200, false) || null;
  const ws = actor.workspaceId;
  return inTx(ctx, async (store) => {
    const c = await store.topicCandidates.get(ws, id);
    if (!c) throw new DomainError('NOT_FOUND', 'Not found');
    const value = kind === 'CATEGORY' ? (c.category ?? fail('kind', 'the candidate has no category')) : str(b.value ?? c.keywords[0], 'value', 60);
    if (!(await store.topicBlocklist.findOne(ws, { kind, value }))) await store.topicBlocklist.insert({ workspaceId: ws, kind, value, reason, createdBy: actor.userId });
    await store.topicDecisions.insert({ workspaceId: ws, candidateId: c.id, angleId: null, actorId: actor.userId, action: 'BLOCK', reasonCode: kind, note: reason, policyVersion: c.policyVersion });
    const next = c.state === 'APPROVED' ? c : await store.topicCandidates.update(ws, c.id, { state: 'DISMISSED', version: c.version + 1 });
    return { blocked: { kind, value }, candidate: candidateView(next) };
  });
}

/** OWNER: put a HOLD candidate into an allowlisted category; it then waits for angles like a passed one. */
export async function classifyHeldTopic(ctx: PlatformContext, actor: Actor, id: string, body: unknown) {
  await ctx.requireRole(actor, [...OWNER_ONLY]);
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const category = oneOf(b.category, CATEGORIES, 'category');
  const ws = actor.workspaceId;
  return inTx(ctx, async (store) => {
    const c = await loadOpen(store, ws, id, b.version, ctx.now());
    if (c.gateState !== 'HOLD') throw new DomainError('INVALID_TRANSITION', '보류 상태의 주제만 카테고리를 지정할 수 있습니다.', [], 'NOT_HOLD');
    await store.topicDecisions.insert({ workspaceId: ws, candidateId: c.id, angleId: null, actorId: actor.userId, action: 'CLASSIFY', reasonCode: category, note: null, policyVersion: c.policyVersion });
    const s0 = c.scoreJson as Record<string, unknown>;
    const s = scoreTopic({ publicMetrics: s0.publicMetrics as PublicMetrics | undefined, medianViewsPerHour: (s0.medianViewsPerHour as number) ?? null, views: (s0.views as number) ?? null, validationViews: null, sources: c.sourceKeys.length, category, path: 'DIRECT', shortability: null, novelty: (s0.novelty as number) ?? 1 });
    return candidateView(await store.topicCandidates.update(ws, c.id, {
      category, path: 'DIRECT', gateState: 'PASS', gateCodes: [...c.gateCodes.filter((x) => x !== 'UNCLASSIFIED'), 'OWNER_CLASSIFIED'],
      state: 'ANGLES_PENDING', score: s.score, scoreJson: { ...s0, ...s } as never, version: c.version + 1,
    }));
  });
}

export function briefView(b: TopicBrief) {
  return {
    id: b.id, candidateId: b.candidateId, angleId: b.angleId, decisionId: b.decisionId, schema: b.schema, brief: b.briefJson as unknown as TopicBriefV1,
    briefHash: b.briefHash, consumer: b.consumer, handoffState: b.handoffState, projectId: b.projectId, consumedAt: b.consumedAt?.toISOString() ?? null,
    automationIssue: b.automationIssue, createdAt: b.createdAt.toISOString(),
  };
}

/**
 * Hand-off for the NARRATED_EXPLAINER format (TT-09): approved briefs waiting for the format. The generation cap
 * (DAILY.generations) is applied when a brief is claimed, not here.
 */
export async function listBriefs(ctx: PlatformContext, actor: Actor, q: { state?: string }) {
  await ctx.requireRole(actor, READERS);
  const where = q.state ? { handoffState: oneOf(q.state, ['WAITING_FORMAT', 'READY_FOR_FORMAT', 'CONSUMED'] as const, 'state') } : {};
  return { formatReady: explainerFormatReady(), consumer: BRIEF_CONSUMER, briefs: (await ctx.store.topicBriefs.find(actor.workspaceId, where, { orderBy: 'createdAt', desc: true, limit: 100 })).map(briefView) };
}

const runView = (r: Awaited<ReturnType<PlatformStore['trendRuns']['find']>>[number]) => ({
  sourceKey: r.sourceKey, id: r.id, trigger: r.trigger, state: r.state, startedAt: r.startedAt.toISOString(),
  finishedAt: r.finishedAt?.toISOString() ?? null, unitsSpent: r.unitsSpent, counts: r.countsJson, errorCode: r.errorCode,
});

/** Source status for Settings > trend sources (key state only, never the value). */
export async function trendSources(ctx: PlatformContext, actor: Actor, env: NodeJS.ProcessEnv = process.env) {
  await ctx.requireRole(actor, READERS);
  const ws = actor.workspaceId, qDay = quotaDay(ctx.now());
  const configured = !!env.ACS_YOUTUBE_TREND_API_KEY;
  const schedule = { enabled: env.ACS_TREND_COLLECT === 'on', cron: env.ACS_TREND_COLLECT_CRON ?? null };
  const sources = await Promise.all([SOURCE_YOUTUBE, SOURCE_WIKIPEDIA, SOURCE_GOOGLE].map(async (key) => {
    const youtube = key === SOURCE_YOUTUBE;
    const runs = await ctx.store.trendRuns.find(ws, { sourceKey: key }, { orderBy: 'startedAt', desc: true, limit: 10 });
    return {
      key, role: youtube ? 'DISCOVER+VALIDATE' : 'DISCOVER', keyRequired: youtube, keyConfigured: youtube ? configured : null,
      enabled: !youtube || configured,
      quota: youtube ? { day: qDay, dailyUnits: YOUTUBE_BUDGET.dailyUnits, spentToday: await unitsSpentOn(ctx.store, ws, qDay) } : null,
      schedule, runs: runs.map(runView),
    };
  }));
  return { sources };
}

/** The old YouTube-specific route still requires a key. The shared route runs both public sources with or without it. */
export async function collectNow(ctx: PlatformContext, actor: Actor, o: {
  env?: NodeJS.ProcessEnv; angles?: AngleGenerator; fetchImpl?: CollectOptions['fetchImpl']; youtubeOnly?: boolean;
} = {}) {
  await ctx.requireRole(actor, [...OWNER_ONLY]);
  const key = (o.env ?? process.env).ACS_YOUTUBE_TREND_API_KEY;
  if (o.youtubeOnly && !key) throw new DomainError('DEPENDENCY', 'YouTube 키가 설정되지 않았습니다 (YOUTUBE_DATA 소스 꺼짐).', [], 'SOURCE_DISABLED');
  const deps = { store: ctx.store, now: ctx.now };
  const options = { trigger: 'MANUAL' as const, fetchImpl: o.fetchImpl };
  const summary = o.youtubeOnly && key
    ? await collectYouTubeTopics(deps, actor.workspaceId, { ...options, apiKey: key })
    : await collectTopics(deps, actor.workspaceId, { ...options, apiKey: key });
  const angles = o.angles ? await generateTopicAngles(deps, actor.workspaceId, o.angles) : null;
  return { ...summary, angles };
}
