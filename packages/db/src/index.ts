import { PrismaClient } from '@prisma/client';

export { Prisma, PrismaClient } from '@prisma/client';
/** Row types of the models (platform web store uses them as its domain rows). */
export type * from '@prisma/client';

/**
 * Minimal Prisma client factory. Phase 1 runs on the in-memory store; Prisma-backed
 * repositories replace it in phase 2 (docs/DB_MIGRATION_PLAN.md).
 * DATABASE_URL must be supplied by the caller's environment; it is never logged.
 */
export function createPrismaClient(databaseUrl: string | undefined = process.env.DATABASE_URL): PrismaClient {
  if (!databaseUrl) throw new Error('DATABASE_URL is not set');
  return new PrismaClient({ datasources: { db: { url: databaseUrl } }, log: ['warn', 'error'] });
}
