import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@acs/db';
import {
  BRIEF_LIMITS, type BriefSubject, DomainError, type Issue, TOPIC_BRIEF_SCHEMA, type TopicBrief as ExplainerBrief, briefBeatSchema, briefSubjectSchema, factCheckSourceSchema, topicBriefSchema,
} from '@acs/contracts';
import { type Actor, EXPLAINER, InMemoryQueue, SUBJECTS, briefIssues } from '@acs/orchestrator';
import { OPERATORS, type PlatformContext } from '../context';
import { buildRequest, CONCEPT_MODEL_REF, mockConcept, runKeyFor } from '../create/concepts.core';
import { type PlatformStore, prismaPlatformStore, type TopicBrief as BriefRow } from '../store/platform-store';
import { type TopicBriefV1, briefHash, explainerFormatReady } from './brief';
import { blocklistOf, kstDay } from './collect';
import { dailyGenerations } from './policy';
import { gate2 } from './gates';
import { lockTopicWorkspace, withMemoryTopicLock } from './topic-lock';

/**
 * Hand-off of an approved inbox brief to the NARRATED_EXPLAINER format (TT-09, docs/TREND_TOPICS_YOUTUBE.md).
 *
 * The inbox brief is frozen (body and hash) and was written by a small local model: its angle can be wrong. Claiming it
 * takes the excerpts and supported beats from a person or from automated source preparation and builds the explainer brief (topic-brief/v1 of
 * @acs/contracts) that points back at the inbox brief by id and hash. The explainer's checks then decide:
 *  - the deterministic source gate here (briefIssues: every factual beat cites an excerpt that carries its numbers and
 *    superlatives) refuses the claim with 422 FACT_SOURCES_INSUFFICIENT — nothing is created, the brief stays waiting;
 *  - the local claim judge runs first in the project (before any script or picture) and stops it for a person when a
 *    claim is not supported by its excerpts (BLOCKED_POLICY FACT_REVIEW_REQUIRED).
 * A passing claim creates the concept and the project through the same path as the create wizard (one fixed concept,
 * selected at once), starts it, and records the brief as CONSUMED with the project id. At most dailyGenerations() (DAILY.generations unless ACS_TOPIC_DAILY_GENERATIONS) per
 * KST day; claims whose project stopped before any picture or clip job do not count (countsTowardCap).
 */
/** Capabilities that make a picture or a clip: once any job of these started, the claim spent media generation. */
export const MEDIA_CAPABILITIES: readonly string[] = ['IMAGE_GENERATE', 'IMAGE_EDIT', 'IMAGE_TO_VIDEO', 'MOTION_TRANSFER'];

/**
 * Does a claimed brief count toward the daily generation cap? Owner decision (2026-12-14): a project that FAILED or is
 * BLOCKED_* before any keyframe or clip job was started does not count (the script, judges, TTS and STT are not media
 * generation here). Everything else counts: running projects (they may still reach media), projects that reached a
 * picture or clip job in any state, canceled projects, and briefs whose project cannot be read. A blocked project
 * that is resumed and reaches media counts again at the next claim, since this is decided at claim time.
 */
export function countsTowardCap(i: { project: { state: string }; jobs: readonly { capability: string }[] }): boolean {
  const stopped = i.project.state === 'FAILED' || i.project.state.startsWith('BLOCKED_');
  return !stopped || i.jobs.some((j) => MEDIA_CAPABILITIES.includes(j.capability));
}
export interface ClaimBody {
  title?: string; hook?: string; beats?: ExplainerBrief['beats']; sources: ExplainerBrief['factCheckSources']; subject?: BriefSubject;
  durationSec?: number; voiceProfileId?: string;
}
const KEYS = ['title', 'hook', 'beats', 'sources', 'subject', 'durationSec', 'voiceProfileId'];

/** Shape check of a claim body with the brief's own schemas (content rules are the explainer's briefIssues). */
function parseClaim(raw: unknown, automatic: boolean): ClaimBody {
  const b = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const issues: Issue[] = Object.keys(b).filter((k) => !KEYS.includes(k)).map((k) => ({ path: k, message: 'unknown field' }));
  const zodIssues = (path: string, r: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) => {
    if (!r.success) for (const i of r.error!.issues) issues.push({ path: [path, ...i.path.map(String)].join('.'), message: i.message });
  };
  const str = (k: string, max: number) => {
    const v = b[k];
    if (v !== undefined && (typeof v !== 'string' || !v.trim() || [...v].length > max)) issues.push({ path: k, message: `1–${max} characters` });
  };
  str('title', BRIEF_LIMITS.title); str('hook', BRIEF_LIMITS.hook);
  if (!Array.isArray(b.sources) || !b.sources.length || b.sources.length > BRIEF_LIMITS.sources) issues.push({ path: 'sources', message: `1–${BRIEF_LIMITS.sources} sources` });
  else b.sources.forEach((x, n) => {
    zodIssues(`sources.${n}`, factCheckSourceSchema.safeParse(x));
    if (!automatic && x && typeof x === 'object' && 'provenance' in x) {
      issues.push({ path: `sources.${n}.provenance`, message: 'reserved for retrieved sources' });
    }
  });
  if (b.beats !== undefined) {
    if (!Array.isArray(b.beats) || b.beats.length > 9) issues.push({ path: 'beats', message: 'at most 9 beats' });
    else b.beats.forEach((x, n) => zodIssues(`beats.${n}`, briefBeatSchema.safeParse(x)));
  }
  if (b.subject !== undefined) zodIssues('subject', briefSubjectSchema.safeParse(b.subject));
  const d = b.durationSec;
  if (d !== undefined && (typeof d !== 'number' || !Number.isInteger(d) || d < EXPLAINER.durationSec.min || d > EXPLAINER.durationSec.max)) issues.push({ path: 'durationSec', message: `integer ${EXPLAINER.durationSec.min}..${EXPLAINER.durationSec.max}` });
  str('voiceProfileId', 8);
  if (issues.length) throw new DomainError('VALIDATION', 'Invalid claim', issues);
  return b as unknown as ClaimBody;
}

/** Korean label → subject (the inbox labels its candidates in Korean). */
export function subjectFor(label: string): { ko: string; en: string } | undefined {
  const k = label.split('·').map((x) => x.trim());
  for (const [en, s] of Object.entries(SUBJECTS)) if (k.includes(s.ko)) return { ko: s.ko, en };
  return undefined;
}

/** The inbox brief's beats as explainer beats (5 slots: hook, context, detail, reversal, payoff; no sources yet). */
export function inboxBeats(b: TopicBriefV1): ExplainerBrief['beats'] {
  return b.beats.map((x) => ({ purpose: x.purpose as never, intent: x.intent as never, hint: [...x.hint].slice(0, BRIEF_LIMITS.hint).join('') }));
}

/** Explainer brief of a claim: the inbox brief's frame (category, path, forbidden terms, ids) and the person's content. */
export function explainerBriefOf(row: BriefRow, body: ClaimBody, label: string): ExplainerBrief {
  const b = row.briefJson as unknown as TopicBriefV1;
  const angle = [...b.title].slice(0, BRIEF_LIMITS.angle).join('');
  const subject = body.subject ?? (b.category === 'NATURE_ANIMAL' ? subjectFor(label) : undefined);
  return {
    schema: TOPIC_BRIEF_SCHEMA, variant: 'NARRATED_EXPLAINER', category: b.category, path: b.path,
    title: body.title ?? [...b.title].slice(0, BRIEF_LIMITS.title).join(''), hook: body.hook ?? [...b.hook].slice(0, BRIEF_LIMITS.hook).join(''), angle,
    beats: body.beats ?? inboxBeats(b), forbiddenTerms: b.forbiddenTerms.slice(0, BRIEF_LIMITS.terms).map((t) => [...t].slice(0, BRIEF_LIMITS.term).join('')),
    factCheckSources: body.sources, topicCandidateId: b.topicCandidateId, angleId: b.angleId, policyVersion: b.policyVersion,
    inboxBriefId: row.id, inboxBriefHash: row.briefHash, ...(subject && { subject }),
  };
}

const isFactIssue = (m: string) => /^(FACT_SOURCE:|BRIEF_SUBJECT_REQUIRED|BRIEF_FACT_WITHOUT_SOURCE|BRIEF_SOURCE_REF)/.test(m);
export { isFactIssue };

async function checkClaimSlot(ctx: PlatformContext, actor: Actor, id: string, now: Date, store: PlatformStore, tx?: Pick<PrismaClient, 'project' | 'generationJob'>) {
  const ws = actor.workspaceId;
  const row = await store.topicBriefs.get(ws, id);
  if (!row) throw new DomainError('NOT_FOUND', 'Not found');
  if (row.handoffState === 'CONSUMED') throw new DomainError('CONFLICT', 'Brief already consumed', [], 'ALREADY_CONSUMED');
  const today = (await store.topicBriefs.find(ws, { handoffState: 'CONSUMED' })).filter((x) => x.consumedAt && kstDay(x.consumedAt) === kstDay(now));
  let counted = 0;
  for (const x of today) {
    if (x.projectId && tx) {
      const project = await tx.project.findFirst({ where: { id: x.projectId, workspaceId: ws }, select: { state: true } });
      const jobs = project && await tx.generationJob.findMany({ where: { projectId: x.projectId, workspaceId: ws }, select: { capability: true } });
      if (project && jobs && !countsTowardCap({ project, jobs })) continue;
    } else if (x.projectId) {
      const snapshot = await ctx.studio.inspect(actor, x.projectId).catch(() => undefined);
      if (snapshot && !countsTowardCap(snapshot)) continue;
    }
    counted++;
  }
  const cap = dailyGenerations();
  if (counted >= cap) throw new DomainError('BUDGET', `오늘 생성 상한(${cap}편)에 도달했습니다.`, [], 'DAILY_GENERATION_CAP');
}

export async function claimBriefForExplainer(ctx: PlatformContext, actor: Actor, id: string, raw: unknown, automatic = false) {
  await ctx.requireRole(actor, OPERATORS);
  if (!explainerFormatReady()) throw new DomainError('UNSUPPORTED', 'NARRATED_EXPLAINER 형식이 아직 열리지 않았습니다.', [], 'FORMAT_NOT_READY');
  const body = parseClaim(raw, automatic);
  const ws = actor.workspaceId;
  const row = await ctx.store.topicBriefs.get(ws, id);
  if (!row) throw new DomainError('NOT_FOUND', 'Not found');
  if (row.handoffState === 'CONSUMED') throw new DomainError('CONFLICT', 'Brief already consumed', [], 'ALREADY_CONSUMED');
  const frozen = row.briefJson as unknown as TopicBriefV1;
  if (briefHash(frozen) !== row.briefHash) throw new DomainError('CONFLICT', '승인 브리프 해시가 일치하지 않습니다.', [], 'BRIEF_HASH_MISMATCH');
  if (automatic && frozen.path !== 'DIRECT') throw new DomainError('INVALID_TRANSITION', '주제만 경로의 출처는 직접 입력해야 합니다.', [], 'ABSTRACTED_MANUAL');
  const candidate = await ctx.store.topicCandidates.get(ws, row.candidateId);
  const brief = explainerBriefOf(row, body, candidate?.label ?? '');
  const durationSec = body.durationSec ?? EXPLAINER.durationSec.default;
  // Every problem at once (shape and content), so the person sees what the sources must still back.
  const shape = topicBriefSchema.safeParse(brief);
  const problems: Issue[] = [
    ...(shape.success ? [] : shape.error.issues.map((i) => ({ path: ['topicBrief', ...i.path.map(String)].join('.'), message: i.message }))),
    ...brief.factCheckSources.flatMap((source, index) => {
      const host = URL.parse(source.url)?.hostname;
      return host === 'trends.google.com' || host === 'wikimedia.org'
        ? [{ path: `topicBrief.factCheckSources.${index}.url`, message: 'FACT_SOURCE:DISCOVERY_METRICS' }]
        : [];
    }),
    ...briefIssues(brief, { durationSec, language: 'ko-KR' }).map((code) => ({ path: 'topicBrief', message: code })),
  ];
  if (problems.length) {
    const fact = problems.some((i) => isFactIssue(i.message));
    throw new DomainError('VALIDATION', fact ? '출처 발췌가 각 비트의 주장을 뒷받침하지 않습니다.' : '브리프를 만들 수 없습니다.', problems, fact ? 'FACT_SOURCES_INSUFFICIENT' : 'BRIEF_INVALID');
  }

  const verifyPolicy = async (store: PlatformStore) => {
    if (!automatic) return;
    const block = await blocklistOf(store, ws);
    const codes = gate2({ title: brief.title, hook: brief.hook, hints: brief.beats.map((b) => b.hint) }, frozen.forbiddenTerms, block);
    if (codes.length || block.categories.includes(brief.category)) throw new DomainError('VALIDATION', '자동 준비 결과가 주제 정책을 통과하지 못했습니다.', [], 'GATE');
  };
  const { request } = await buildRequest(ctx, actor, {
    purpose: 'ENTERTAINMENT', format: 'WHAT_IF', style: 'ANIMATION_2D', executionMode: 'LOCAL_ONLY', durationSec,
    input: { topicBrief: brief, keyframeSource: frozen.keyframeSource === 'FLOW_BROWSER' ? 'MANUAL_UPLOAD' : frozen.keyframeSource,
      voiceProfileId: body.voiceProfileId ?? frozen.voiceProfileId ?? EXPLAINER.voice.voiceProfileId },
  });
  const { script, estimate } = mockConcept(request, 1, []);
  const projectId = randomUUID(), conceptDraftId = randomUUID();
  const commit = () => ctx.studio.transaction({ workspaceId: ws, projectId }, async (stage) => {
    let consumedAt = ctx.now();
    if (!ctx.db) {
      await checkClaimSlot(ctx, actor, id, consumedAt, ctx.store);
      await verifyPolicy(ctx.store);
    }
    await ctx.studio.createProject(actor, request, projectId);
    await ctx.studio.updateProjectMeta(actor, projectId, { conceptDraftId, title: script.title });
    await ctx.studio.runProject(actor, projectId, runKeyFor(conceptDraftId));
    stage(async (rawTx) => {
      const tx = rawTx as PrismaClient | undefined;
      const store = tx ? prismaPlatformStore(tx) : ctx.store;
      if (tx) {
        await lockTopicWorkspace(tx, ws);
        consumedAt = ctx.now();
        try {
          await checkClaimSlot(ctx, actor, id, consumedAt, store, tx);
          await verifyPolicy(store);
        } catch (error) {
          if (!(error instanceof DomainError)) throw error;
          // The project and its create/run audit belong to the same aborted claim.
          throw new Error('Topic claim rolled back', { cause: error });
        }
      }
      await store.conceptDrafts.insert({
        id: conceptDraftId, workspaceId: ws, groupId: randomUUID(), position: 1, purpose: request.purpose, format: request.format,
        style: request.style, campaignId: null, productVersionId: null, automationRuleId: null, keyframeAssetId: null,
        requestJson: request as never, scriptJson: script as never, estimateJson: estimate as never, modelRef: CONCEPT_MODEL_REF,
        state: 'SELECTED', selectedProjectId: projectId, createdBy: actor.userId,
      });
      await store.topicBriefs.update(ws, id, { handoffState: 'CONSUMED', projectId, consumedAt, automationIssue: null }, { handoffState: row.handoffState, briefHash: row.briefHash });
    });
  });
  try {
    if (ctx.db) await commit(); else await withMemoryTopicLock(ws, commit);
  } catch (error) {
    if (error instanceof Error && error.cause instanceof DomainError) throw error.cause;
    throw error;
  }
  if (ctx.studio.queue instanceof InMemoryQueue) await ctx.studio.drain();
  await ctx.events.emit('project.created', { actor, projectId, conceptDraftId });
  const project = await ctx.studio.getProject(actor, projectId);
  return { projectId, conceptDraftId, state: project.state, briefId: id, handoffState: 'CONSUMED' as const, explainerBrief: brief };
}
