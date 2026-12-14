import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import type { PrismaClient } from '@acs/db';
import { MlxScriptAngleGenerator, collectTopics, generateTopicAngles } from '../../api/src/platform/topics';
import { prismaPlatformStore } from '../../api/src/platform/store/platform-store';

/**
 * Daily trend collection (ADR-0014 §1, §9) as a BullMQ repeatable job on its own queue. Off by default.
 *
 *   ACS_TREND_COLLECT=on               enable (anything else: the schedule is removed if it exists)
 *   ACS_TREND_COLLECT_CRON="45 9 * * *" cron in Asia/Seoul (default 09:45 KST, the ADR's slot)
 *   ACS_TREND_WORKSPACE_IDS=a,b        workspaces to collect for (default: every workspace)
 *   ACS_YOUTUBE_TREND_API_KEY          optional YouTube Data API key; public sources run without it
 *   ACS_TOPIC_ANGLE_PYTHON / ACS_TOPIC_ANGLE_MODEL_DIR  local Qwen for angles (missing → candidates stay ANGLES_PENDING)
 */
export const TREND_QUEUE = 'acs-trend-collect';
export const TREND_SCHEDULER_ID = 'trend-collect-daily';
export const DEFAULT_TREND_CRON = '45 9 * * *';

export interface TrendJobConfig { enabled: boolean; cron: string; tz: 'Asia/Seoul'; workspaceIds: string[] | null }
export function trendJobConfig(env: NodeJS.ProcessEnv): TrendJobConfig {
  const ids = (env.ACS_TREND_WORKSPACE_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return { enabled: env.ACS_TREND_COLLECT === 'on', cron: env.ACS_TREND_COLLECT_CRON?.trim() || DEFAULT_TREND_CRON, tz: 'Asia/Seoul', workspaceIds: ids.length ? ids : null };
}

/** Runs one scheduled collection for every configured workspace; one workspace failing does not stop the others. */
export async function runTrendCollection(db: PrismaClient, env: NodeJS.ProcessEnv, cfg: TrendJobConfig, log: (m: string) => void = console.info): Promise<{ workspaceId: string; ok: boolean; units?: number; usable?: number; error?: string }[]> {
  const key = env.ACS_YOUTUBE_TREND_API_KEY;
  if (!key) log('[trend] YOUTUBE_DATA disabled: no API key');
  const ids = cfg.workspaceIds ?? (await db.workspace.findMany({ select: { id: true }, orderBy: { createdAt: 'asc' } })).map((w) => w.id);
  const deps = { store: prismaPlatformStore(db), now: () => new Date() };
  const gen = MlxScriptAngleGenerator.fromEnv(env);
  const out = [];
  for (const ws of ids) {
    try {
      const s = await collectTopics(deps, ws, { apiKey: key, trigger: 'SCHEDULED' });
      if (gen) await generateTopicAngles(deps, ws, gen);
      const publicResults = s.publicRuns.map((r) => `${r.sourceKey}=${r.observations}${r.errorCode ? `(${r.errorCode})` : ''}`).join(' ');
      log(`[trend] ${ws}: ${publicResults} units=${s.unitsSpent} (today ${s.unitsSpentToday}) videos=${s.videos} usable=${s.usable} error=${s.errorCode ?? '-'}`);
      const allFailed = (!key || (!!s.errorCode && !s.videos)) && s.publicRuns.every((r) => r.errorCode && !r.observations);
      out.push({ workspaceId: ws, ok: !allFailed, units: s.unitsSpent, usable: s.usable, ...(allFailed ? { error: 'ALL_SOURCES_FAILED' } : {}) });
    } catch (e) {
      log(`[trend] ${ws}: failed ${(e as Error).message}`);
      out.push({ workspaceId: ws, ok: false, error: (e as Error).message });
    }
  }
  return out;
}

/** Registers (or removes) the repeatable job and starts its worker. Returns a closer, or undefined when disabled. */
export async function startTrendJob(connection: ConnectionOptions, db: PrismaClient | undefined, env: NodeJS.ProcessEnv = process.env): Promise<(() => Promise<void>) | undefined> {
  const cfg = trendJobConfig(env);
  const queue = new Queue(TREND_QUEUE, { connection });
  if (!cfg.enabled || !db) {
    await queue.removeJobScheduler(TREND_SCHEDULER_ID).catch(() => false);
    await queue.close();
    if (cfg.enabled && !db) console.warn('[trend] ACS_TREND_COLLECT=on needs ACS_STORE=prisma; not scheduled');
    return undefined;
  }
  await queue.upsertJobScheduler(TREND_SCHEDULER_ID, { pattern: cfg.cron, tz: cfg.tz }, { name: 'collect', data: {}, opts: { removeOnComplete: 30, removeOnFail: 30, attempts: 1 } });
  const worker = new Worker(TREND_QUEUE, async () => runTrendCollection(db, env, cfg), { connection, concurrency: 1 });
  console.info(`[trend] scheduled "${cfg.cron}" ${cfg.tz}`);
  return async () => { await worker.close(); await queue.close(); };
}
