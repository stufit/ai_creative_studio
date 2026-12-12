import type { PlatformContext } from '../context';

/**
 * Display info of projects for growth screens and the public landing page (which has no actor, so it cannot go through
 * Studio.inspect). Read-only: memory mode reads the Studio's store, durable mode the projects/product_versions tables.
 */
export interface ProjectInfo { id: string; title: string; productName: string | null; purpose: string; approvedRenderId: string | null }

export async function projectInfo(ctx: PlatformContext, workspaceId: string, ids: string[]): Promise<Map<string, ProjectInfo>> {
  const out = new Map<string, ProjectInfo>();
  const uniq = [...new Set(ids)];
  if (!uniq.length) return out;
  if (!ctx.durable) {
    const s = ctx.studio.store;
    for (const id of uniq) {
      const p = s.projects.get(id);
      if (!p || p.workspaceId !== workspaceId) continue;
      const pv = p.request.input.productVersionId ? s.productVersions.get(p.request.input.productVersionId) : undefined;
      out.set(id, { id, title: p.title ?? pv?.name ?? p.request.input.topic.slice(0, 60), productName: pv?.name ?? null, purpose: p.request.purpose, approvedRenderId: p.approvedRenderId ?? null });
    }
    return out;
  }
  const db = ctx.db!;
  const rows = await db.project.findMany({ where: { workspaceId, id: { in: uniq } }, select: { id: true, title: true, purpose: true, configJson: true, approvedRenderId: true } });
  const pvIds = rows.map((r) => pvIdOf(r.configJson)).filter((x): x is string => !!x);
  const pvs = pvIds.length ? await db.productVersion.findMany({ where: { workspaceId, id: { in: pvIds } }, select: { id: true, name: true } }) : [];
  for (const r of rows) {
    const name = pvs.find((p) => p.id === pvIdOf(r.configJson))?.name ?? null;
    out.set(r.id, { id: r.id, title: r.title ?? name ?? topicOf(r.configJson) ?? '영상', productName: name, purpose: r.purpose, approvedRenderId: r.approvedRenderId });
  }
  return out;
}

const inputOf = (cfg: unknown): Record<string, unknown> => {
  const c = (cfg ?? {}) as Record<string, unknown>;
  return ((c.input ?? (c.request as Record<string, unknown> | undefined)?.input ?? {}) as Record<string, unknown>);
};
const pvIdOf = (cfg: unknown): string | null => { const v = inputOf(cfg).productVersionId; return typeof v === 'string' ? v : null; };
const topicOf = (cfg: unknown): string | null => { const v = inputOf(cfg).topic; return typeof v === 'string' ? v.slice(0, 60) : null; };
