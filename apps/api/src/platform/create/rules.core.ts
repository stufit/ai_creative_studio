import { DomainError, EXECUTION_MODES, FORMATS, PURPOSES, type ProjectRequest, STYLES } from '@acs/contracts';
import type { Actor } from '@acs/orchestrator';
import { isUuid } from '@acs/persistence';
import { OPERATORS, type PlatformContext, READERS, fail, oneOf, str } from '../context';
import { workspaceChannels } from '../posts/posts.core';
import type { AutomationRule } from '../store/platform-store';
import { type ConceptView, buildRequest, generateConcepts } from './concepts.core';

/**
 * Series & automation rules (W13, platform web §5.13). A rule only plans: each run creates one group of concept drafts
 * (3 concepts, local/mock, no budget). A person picks the concept, reviews and approves; only then may the publish
 * feature place the approved video in the rule's publish slots. Rules never create posts, never select a concept,
 * and never grant PAID_API_CALL.
 *
 * Rules that may use paid (cloud) models start on hold (state PAUSED, hold PAID_AUTHORIZATION): only the OWNER can
 * resume them, acknowledging that every project they lead to still waits in BLOCKED_POLICY for its own authorization.
 */
export const DAILY_CAP = { min: 1, max: 10 } as const;
export const MONTHLY_CAP = { min: 1, max: 300 } as const;
const SLOT_PLATFORMS = ['YOUTUBE_SHORTS', 'INSTAGRAM_REELS', 'TIKTOK', 'OTHER'] as const;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface RuleSchedule { days: number[]; time: string; timezone: 'Asia/Seoul'; hold?: 'PAID_AUTHORIZATION' | null }
export interface PublishSlot { platform: (typeof SLOT_PLATFORMS)[number]; time: string }
export type RuleStatus = 'ACTIVE' | 'PAUSED' | 'PENDING_AUTHORIZATION';

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const int = (v: unknown, path: string, min: number, max: number): number =>
  (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : fail(path, `integer ${min}..${max}`));
const paid = (mode: string) => mode !== 'LOCAL_ONLY';

/** Start of the KST calendar day / month containing `d`, as an instant. */
export function kstDayStart(d: Date): Date {
  const k = new Date(d.getTime() + 9 * 3600_000);
  return new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate()) - 9 * 3600_000);
}
export function kstMonthStart(d: Date): Date {
  const k = new Date(d.getTime() + 9 * 3600_000);
  return new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), 1) - 9 * 3600_000);
}

export function ruleView(r: AutomationRule, usage?: { today: number; month: number }) {
  const schedule = r.scheduleJson as unknown as RuleSchedule;
  const request = r.requestJson as unknown as ProjectRequest;
  const status: RuleStatus = r.state === 'ACTIVE' ? 'ACTIVE' : schedule.hold === 'PAID_AUTHORIZATION' ? 'PENDING_AUTHORIZATION' : 'PAUSED';
  return {
    id: r.id, name: r.name, seriesId: r.seriesId, purpose: r.purpose, format: r.format, style: r.style, executionMode: r.executionMode,
    topic: request.input.topic, durationSec: request.durationSec, input: request.input,
    schedule: { days: schedule.days, time: schedule.time, timezone: schedule.timezone }, dailyCap: r.dailyCap, monthlyCap: r.monthlyCap,
    perVideoBudgetKrw: r.perVideoBudgetKrw, publishSlots: r.publishSlotsJson as unknown as PublishSlot[], channelIds: r.channelIds,
    state: r.state, status, paidModels: paid(r.executionMode), version: r.version, lastRunAt: r.lastRunAt?.toISOString() ?? null,
    usage: usage ?? null, createdBy: r.createdBy, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
  };
}
export type RuleView = ReturnType<typeof ruleView>;

/** Parse a full rule (create) or a rule merged with a patch (update). */
async function parseRule(ctx: PlatformContext, actor: Actor, b: Record<string, unknown>) {
  const name = str(b.name, 'name', 80);
  const purpose = oneOf(b.purpose, PURPOSES, 'purpose');
  const format = oneOf(b.format, FORMATS, 'format');
  const style = oneOf(b.style, STYLES, 'style');
  const executionMode = oneOf(b.executionMode ?? 'LOCAL_ONLY', EXECUTION_MODES, 'executionMode');
  const perVideoBudgetKrw = int(b.perVideoBudgetKrw ?? 0, 'perVideoBudgetKrw', 0, 10_000_000);
  // The same builder as the wizard: unsupported combinations and unusable products/assets are refused here (422).
  const { request } = await buildRequest(ctx, actor, {
    purpose, format, style, executionMode, durationSec: b.durationSec ?? 30, maxCostKrw: perVideoBudgetKrw, topic: b.topic, input: b.input,
    optimizationGoal: b.optimizationGoal,
  });
  const dailyCap = int(b.dailyCap ?? 1, 'dailyCap', DAILY_CAP.min, DAILY_CAP.max);
  const monthlyCap = int(b.monthlyCap ?? 30, 'monthlyCap', MONTHLY_CAP.min, MONTHLY_CAP.max);
  if (monthlyCap < dailyCap) fail('monthlyCap', 'must be at least dailyCap');
  const s = obj(b.schedule);
  const days = Array.isArray(s.days) ? [...new Set(s.days.map((d, i) => int(d, `schedule.days.${i}`, 0, 6)))].sort() : fail('schedule.days', 'required (0=일 … 6=토)');
  if (!days.length) fail('schedule.days', 'choose at least one day');
  const time = typeof s.time === 'string' && TIME.test(s.time) ? s.time : fail('schedule.time', 'HH:MM (KST)');
  const slots = Array.isArray(b.publishSlots) ? b.publishSlots : [];
  const publishSlots: PublishSlot[] = slots.map((x, i) => {
    const o = obj(x);
    return { platform: oneOf(o.platform, SLOT_PLATFORMS, `publishSlots.${i}.platform`), time: typeof o.time === 'string' && TIME.test(o.time) ? o.time : fail(`publishSlots.${i}.time`, 'HH:MM (KST)') };
  });
  const channels = await workspaceChannels(ctx, actor);
  const channelIds = Array.isArray(b.channelIds) ? [...new Set(b.channelIds.map(String))] : [];
  channelIds.forEach((c, i) => { if (!channels.some((x) => x.id === c)) fail(`channelIds.${i}`, 'not a channel of this workspace'); });
  const seriesId = typeof b.seriesId === 'string' && b.seriesId.trim() ? b.seriesId.trim() : null;
  if (seriesId && ctx.durable && !isUuid(seriesId)) fail('seriesId', 'invalid id');
  return { name, seriesId, purpose, format, style, executionMode, request, dailyCap, monthlyCap, perVideoBudgetKrw, schedule: { days, time }, publishSlots, channelIds };
}

async function usage(ctx: PlatformContext, r: AutomationRule): Promise<{ today: number; month: number }> {
  // One run = one concept group; count first concepts of the rule's groups.
  const rows = await ctx.store.conceptDrafts.find(r.workspaceId, { automationRuleId: r.id, position: 1 });
  const now = ctx.now(), day = kstDayStart(now).getTime(), month = kstMonthStart(now).getTime();
  return { today: rows.filter((x) => x.createdAt.getTime() >= day).length, month: rows.filter((x) => x.createdAt.getTime() >= month).length };
}

async function getRule(ctx: PlatformContext, actor: Actor, id: string): Promise<AutomationRule> {
  const r = await ctx.store.automationRules.get(actor.workspaceId, id);
  if (!r) throw new DomainError('NOT_FOUND', 'Rule not found');
  return r;
}

export async function listRules(ctx: PlatformContext, actor: Actor): Promise<RuleView[]> {
  await ctx.requireRole(actor, READERS);
  const rows = await ctx.store.automationRules.find(actor.workspaceId, {}, { orderBy: 'createdAt', desc: true });
  return Promise.all(rows.map(async (r) => ruleView(r, await usage(ctx, r))));
}
export async function readRule(ctx: PlatformContext, actor: Actor, id: string): Promise<RuleView> {
  await ctx.requireRole(actor, READERS);
  const r = await getRule(ctx, actor, id);
  return ruleView(r, await usage(ctx, r));
}

export async function createRule(ctx: PlatformContext, actor: Actor, raw: unknown): Promise<RuleView> {
  await ctx.requireRole(actor, OPERATORS);
  const p = await parseRule(ctx, actor, obj(raw));
  const hold = paid(p.executionMode);
  const r = await ctx.store.automationRules.insert({
    workspaceId: actor.workspaceId, name: p.name, seriesId: p.seriesId, purpose: p.purpose, format: p.format, style: p.style, executionMode: p.executionMode,
    requestJson: p.request as never, scheduleJson: { ...p.schedule, timezone: 'Asia/Seoul', hold: hold ? 'PAID_AUTHORIZATION' : null } as never,
    dailyCap: p.dailyCap, monthlyCap: p.monthlyCap, perVideoBudgetKrw: p.perVideoBudgetKrw, publishSlotsJson: p.publishSlots as never,
    channelIds: p.channelIds, state: hold ? 'PAUSED' : 'ACTIVE', version: 1, lastRunAt: null, createdBy: actor.userId,
  } as never);
  return ruleView(r, { today: 0, month: 0 });
}

/** PUT/PATCH — fields not sent keep their value. `version` (optional) guards against overwriting a newer edit. */
export async function updateRule(ctx: PlatformContext, actor: Actor, id: string, raw: unknown): Promise<RuleView> {
  await ctx.requireRole(actor, OPERATORS);
  const cur = await getRule(ctx, actor, id);
  const b = obj(raw);
  if (b.version !== undefined && b.version !== cur.version) throw new DomainError('CONFLICT', 'Rule was changed by someone else', [], 'STALE_VERSION');
  const v = ruleView(cur);
  const merged: Record<string, unknown> = {
    name: v.name, seriesId: v.seriesId, purpose: v.purpose, format: v.format, style: v.style, executionMode: v.executionMode, perVideoBudgetKrw: v.perVideoBudgetKrw,
    durationSec: v.durationSec, topic: v.topic, input: v.input, optimizationGoal: (cur.requestJson as unknown as ProjectRequest).optimizationGoal,
    dailyCap: v.dailyCap, monthlyCap: v.monthlyCap, schedule: v.schedule, publishSlots: v.publishSlots, channelIds: v.channelIds,
    ...Object.fromEntries(Object.entries(b).filter(([k, x]) => x !== undefined && k !== 'version' && k !== 'state')),
  };
  if (b.purpose !== undefined && b.purpose !== v.purpose && b.input === undefined) merged.input = {};
  const p = await parseRule(ctx, actor, merged);
  const sched = cur.scheduleJson as unknown as RuleSchedule;
  // Switching to paid models puts the rule on hold again; leaving them lifts the hold (state stays as it was).
  const hold = paid(p.executionMode) && (sched.hold === 'PAID_AUTHORIZATION' || !paid(cur.executionMode)) ? 'PAID_AUTHORIZATION' : null;
  const r = await ctx.store.automationRules.update(actor.workspaceId, id, {
    name: p.name, seriesId: p.seriesId, purpose: p.purpose, format: p.format, style: p.style, executionMode: p.executionMode,
    requestJson: p.request as never, scheduleJson: { ...p.schedule, timezone: 'Asia/Seoul', hold } as never,
    dailyCap: p.dailyCap, monthlyCap: p.monthlyCap, perVideoBudgetKrw: p.perVideoBudgetKrw, publishSlotsJson: p.publishSlots as never, channelIds: p.channelIds,
    state: hold ? 'PAUSED' : cur.state, version: cur.version + 1,
  } as never);
  return ruleView(r, await usage(ctx, r));
}

export async function pauseRule(ctx: PlatformContext, actor: Actor, id: string): Promise<RuleView> {
  await ctx.requireRole(actor, OPERATORS);
  const cur = await getRule(ctx, actor, id);
  const r = cur.state === 'PAUSED' ? cur : await ctx.store.automationRules.update(actor.workspaceId, id, { state: 'PAUSED', version: cur.version + 1 } as never);
  return ruleView(r, await usage(ctx, r));
}

/** Resume. A rule on paid-model hold needs the OWNER; this does not grant PAID_API_CALL for any project. */
export async function resumeRule(ctx: PlatformContext, actor: Actor, id: string): Promise<RuleView> {
  await ctx.requireRole(actor, OPERATORS);
  const cur = await getRule(ctx, actor, id);
  const sched = cur.scheduleJson as unknown as RuleSchedule;
  if (sched.hold === 'PAID_AUTHORIZATION') await ctx.requireRole(actor, ['OWNER']);
  if (cur.state === 'ACTIVE') return ruleView(cur, await usage(ctx, cur));
  const r = await ctx.store.automationRules.update(actor.workspaceId, id, {
    state: 'ACTIVE', scheduleJson: { ...sched, hold: null } as never, version: cur.version + 1,
  } as never);
  return ruleView(r, await usage(ctx, r));
}

/**
 * Run a rule now (W13 "지금 실행", and what a scheduler would call): create up to `count` concept groups within the
 * daily and monthly caps. 429 BUDGET/DAILY_CAP (or MONTHLY_CAP) when nothing is left. Never creates posts.
 */
export async function runRule(ctx: PlatformContext, actor: Actor, id: string, raw?: unknown): Promise<{ rule: RuleView; groups: { groupId: string; drafts: ConceptView[] }[] }> {
  await ctx.requireRole(actor, OPERATORS);
  const r = await getRule(ctx, actor, id);
  const view = ruleView(r);
  if (view.status !== 'ACTIVE') throw new DomainError('CONFLICT', view.status === 'PENDING_AUTHORIZATION' ? 'Rule waits for the owner (paid models)' : 'Rule is paused', [], view.status);
  const want = int(obj(raw).count ?? 1, 'count', 1, DAILY_CAP.max);
  const u = await usage(ctx, r);
  const left = Math.min(r.dailyCap - u.today, r.monthlyCap - u.month);
  if (left <= 0) {
    const reason = r.dailyCap - u.today <= 0 ? 'DAILY_CAP' : 'MONTHLY_CAP';
    throw new DomainError('BUDGET', reason === 'DAILY_CAP' ? `Daily cap ${r.dailyCap} reached` : `Monthly cap ${r.monthlyCap} reached`, [], reason);
  }
  const request = r.requestJson as unknown as ProjectRequest;
  const day = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric' }).format(ctx.now());
  const groups: { groupId: string; drafts: ConceptView[] }[] = [];
  for (let i = 0; i < Math.min(want, left); i++) {
    groups.push(await generateConcepts(ctx, actor, {
      purpose: request.purpose, format: request.format, style: request.style, executionMode: request.executionMode, durationSec: request.durationSec,
      maxCostKrw: r.perVideoBudgetKrw, topic: request.input.topic, input: request.input, optimizationGoal: request.optimizationGoal, language: request.language,
    }, { automationRuleId: r.id, topicSuffix: `(${r.name} ${day} #${u.today + i + 1})` }));
  }
  const updated = await ctx.store.automationRules.update(actor.workspaceId, r.id, { lastRunAt: ctx.now() } as never);
  return { rule: ruleView(updated, await usage(ctx, updated)), groups };
}

/**
 * Optional scheduler hook for the lead: run every ACTIVE rule of the workspace whose KST day/time has come and that has
 * not run since. Acts as the rule's creator (role re-checked). Not wired to a timer here.
 */
export async function runDueRules(ctx: PlatformContext, workspaceId: string): Promise<{ ruleId: string; groups: number; error?: string }[]> {
  const now = ctx.now(), k = new Date(now.getTime() + 9 * 3600_000);
  const hhmm = `${String(k.getUTCHours()).padStart(2, '0')}:${String(k.getUTCMinutes()).padStart(2, '0')}`;
  const out: { ruleId: string; groups: number; error?: string }[] = [];
  for (const r of await ctx.store.automationRules.find(workspaceId, { state: 'ACTIVE' })) {
    const s = r.scheduleJson as unknown as RuleSchedule;
    if (!s.days.includes(k.getUTCDay()) || hhmm < s.time) continue;
    if (r.lastRunAt && r.lastRunAt.getTime() >= kstDayStart(now).getTime()) continue;
    try {
      const res = await runRule(ctx, { userId: r.createdBy, workspaceId } as Actor, r.id);
      out.push({ ruleId: r.id, groups: res.groups.length });
    } catch (e) {
      out.push({ ruleId: r.id, groups: 0, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}
