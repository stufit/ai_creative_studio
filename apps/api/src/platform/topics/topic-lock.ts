import type { PrismaClient } from '@acs/db';

/** Approval and claim limits are per workspace. Hold this only while writing local state. */
export async function lockTopicWorkspace(tx: Pick<PrismaClient, '$queryRaw'>, workspaceId: string) {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`acs-topics:${workspaceId}`}, 0))`;
}

const pending = new Map<string, Promise<unknown>>();

export async function withMemoryTopicLock<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
  const next = (pending.get(workspaceId) ?? Promise.resolve()).catch(() => undefined).then(fn);
  pending.set(workspaceId, next);
  try { return await next; } finally { if (pending.get(workspaceId) === next) pending.delete(workspaceId); }
}
