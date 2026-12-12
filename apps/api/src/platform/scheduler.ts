import { checkRightsExpiry } from './catalog';
import type { PlatformContext } from './context';
import { runDueRules } from './create';
import { type WorkerHeartbeat, recordWorkerHeartbeat } from './ops/ops.core';
import { runDuePosts } from './publish/publish.service';

/**
 * Periodic callers of the platform's time-driven work (docs/PLATFORM_WEB_DESIGN.md §5.4, §5.14, §6.5):
 *  - automation-rules : runDueRules per workspace (rules whose KST day/time has come and that have not run today)
 *  - rights-expiry    : RIGHTS_EXPIRING notifications 14/3 days before and on expiry (deduplicated)
 *  - due-posts        : API posts whose scheduled time has passed are published — only with the workspace's mock adapter
 *                       (disabled keeps them scheduled; there is no live adapter in this build)
 *  - worker-heartbeat : read-only probe of the Local Inference Worker (GET /v1/health/ready + /v1/worker; never submits
 *                       work) recorded as the heartbeat the board's local GPU queue shows
 * Runs in the API process, which owns the platform context (the heartbeat lives there). With several API processes on one
 * PostgreSQL, each task tick takes a transaction-scoped advisory lock, so only one process runs it at a time.
 */
export interface SchedulerTask {
  name: string;
  everyMs: number;
  /** Per-workspace work; the return value is only reported. */
  run(ctx: PlatformContext, workspaceId: string): Promise<unknown>;
}
export interface WorkerProbe { (): Promise<Omit<WorkerHeartbeat, 'at'> | undefined> }
export interface TickResult { task: string; workspaces: number; results: { workspaceId: string; ok: boolean; result?: unknown; error?: string }[] }

export function defaultTasks(o: { probe?: WorkerProbe } = {}): SchedulerTask[] {
  const tasks: SchedulerTask[] = [
    { name: 'automation-rules', everyMs: 60_000, run: (ctx, ws) => runDueRules(ctx, ws) },
    { name: 'rights-expiry', everyMs: 60 * 60_000, run: (ctx, ws) => checkRightsExpiry(ctx, ws) },
    { name: 'due-posts', everyMs: 60_000, run: (ctx, ws) => runDuePosts(ctx, ws) },
  ];
  if (o.probe) {
    const probe = o.probe;
    let last: { at: number; hb: Awaited<ReturnType<WorkerProbe>> } | undefined;
    tasks.push({
      name: 'worker-heartbeat', everyMs: 10_000,
      // One probe per tick (the worker is per machine), recorded for every workspace.
      run: async (ctx, ws) => {
        const now = ctx.now().getTime();
        if (!last || now - last.at > 1_000) last = { at: now, hb: await probe().catch(() => undefined) };
        if (!last.hb) return { connected: false };
        recordWorkerHeartbeat(ctx, ws, { at: new Date(now), ...last.hb });
        return { connected: true };
      },
    });
  }
  return tasks;
}

export class PlatformScheduler {
  private readonly last = new Map<string, number>();
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<TickResult[]>;

  constructor(private readonly ctx: PlatformContext, private readonly tasks: SchedulerTask[] = defaultTasks(), private readonly log: (m: string) => void = (m) => console.warn(m)) {}

  /** Workspaces to serve: every workspace (PostgreSQL) or every workspace with a member (in memory). */
  async workspaces(): Promise<string[]> {
    if (this.ctx.db) return (await this.ctx.db.workspace.findMany({ select: { id: true }, orderBy: { createdAt: 'asc' } })).map((w) => w.id);
    return [...new Set(this.ctx.studio.store.members.map((m) => m.workspaceId))];
  }

  /** Run every task that is due at `now` (each at most once per everyMs). Never throws; failures are reported per workspace. */
  async tick(): Promise<TickResult[]> {
    if (this.running) return this.running; // no overlap: a slow tick is joined, not doubled
    this.running = this.doTick().finally(() => { this.running = undefined; });
    return this.running;
  }
  private async doTick(): Promise<TickResult[]> {
    const now = this.ctx.now().getTime();
    const due = this.tasks.filter((t) => now - (this.last.get(t.name) ?? -Infinity) >= t.everyMs);
    if (!due.length) return [];
    let workspaces: string[];
    try { workspaces = await this.workspaces(); } catch (e) { this.log(`[scheduler] workspace list failed: ${msg(e)}`); return []; }
    const out: TickResult[] = [];
    for (const task of due) {
      this.last.set(task.name, now);
      const results: TickResult['results'] = [];
      const ran = await this.exclusive(task.name, async () => {
        for (const ws of workspaces) {
          try { results.push({ workspaceId: ws, ok: true, result: await task.run(this.ctx, ws) }); } catch (e) {
            results.push({ workspaceId: ws, ok: false, error: msg(e) });
            this.log(`[scheduler] ${task.name} failed for ${ws}: ${msg(e)}`);
          }
        }
      });
      if (ran) out.push({ task: task.name, workspaces: workspaces.length, results });
    }
    return out;
  }

  /** PostgreSQL: pg_try_advisory_xact_lock per task, so concurrent API processes do not run the same task twice. */
  private async exclusive(name: string, fn: () => Promise<void>): Promise<boolean> {
    if (!this.ctx.db) { await fn(); return true; }
    try {
      return await this.ctx.db.$transaction(async (tx) => {
        const [row] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext(${`acs-scheduler:${name}`})) AS ok`;
        if (!row?.ok) return false;
        await fn();
        return true;
      }, { timeout: 10 * 60_000, maxWait: 5_000 });
    } catch (e) { this.log(`[scheduler] ${name}: ${msg(e)}`); return false; }
  }

  start(intervalMs = 15_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, intervalMs);
    this.timer.unref?.();
    void this.tick();
  }
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Scheduler from the environment. ACS_SCHEDULER=false turns it off (tests construct their own). ACS_SCHEDULER_INTERVAL_MS
 * sets the tick (default 15 s). The heartbeat probe is wired only when ACS_LOCAL_INFERENCE_URL is set.
 */
export async function schedulerFromEnv(ctx: PlatformContext, env: NodeJS.ProcessEnv = process.env): Promise<PlatformScheduler | undefined> {
  if (env.ACS_SCHEDULER === 'false') return undefined;
  let probe: WorkerProbe | undefined;
  // The client wired at startup (ACS_INFERENCE=mock drops the URL, so no probe); legacy: the URL alone.
  let client = ctx.localWorker;
  if (!client && env.ACS_LOCAL_INFERENCE_URL && ctx.inference?.mode !== 'mock') {
    const { LocalWorkerClient } = await import('@acs/providers');
    client = new LocalWorkerClient({ baseUrl: env.ACS_LOCAL_INFERENCE_URL, token: env.ACS_LOCAL_INFERENCE_TOKEN });
  }
  if (client) {
    const c = client;
    probe = async () => {
      const ready = await c.healthReady();
      const info = await c.worker();
      const r = info.resources;
      return {
        device: info.device, models: info.installedProfileKeys ?? [], memoryPressure: r?.memoryPressure ?? (ready.checks.memory ? null : 'high'),
        status: ready.status, slots: ready.slots, swapBytes: r?.swapBytes ?? null, unifiedMemoryBytes: r?.unifiedMemoryBytes ?? null,
        mlxPeakBytes: r?.mlxPeakBytes ?? null, availableDiskBytes: r?.availableDiskBytes ?? null,
      };
    };
  }
  return new PlatformScheduler(ctx, defaultTasks({ probe }));
}

