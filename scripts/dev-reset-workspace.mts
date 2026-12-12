/**
 * Development database only: empty one fixture workspace and seed it again.
 *
 *   pnpm dev:reset --workspace e2e --yes   (or: node --env-file=.env --import tsx scripts/dev-reset-workspace.mts ...)
 *   node --env-file=.env --import tsx scripts/dev-reset-workspace.mts --workspace demo --yes   (demo + its "other tenant")
 *
 * Deletes every row whose workspace_id is the workspace (all public tables, found from the catalog), then the workspace
 * row, then seeds it again (seedTestWorkspace / seedDemoDatabase). Append-only triggers and foreign keys are bypassed for
 * this one transaction (session_replication_role = replica), so it needs the superuser of the compose database.
 * Refuses anything but a loopback database whose name starts with "acs_" (never another project's database).
 */
import { resolve } from 'node:path';
import acsDb from '@acs/db';
import persistence from '@acs/persistence';

// The workspace packages are CommonJS TypeScript; named ESM imports do not survive the interop.
const { createPrismaClient } = acsDb;
const { DEMO_DB_IDS, LocalAssetStore, seedDemoDatabase, seedTestWorkspace } = persistence;

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const which = arg('workspace');
if (which !== 'e2e' && which !== 'demo') { console.error('usage: --workspace e2e|demo --yes'); process.exit(2); }
const url = process.env.DATABASE_URL;
if (!url) { console.error('DATABASE_URL is not set'); process.exit(2); }
const u = new URL(url);
const dbName = u.pathname.replace(/^\//, '');
if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname) || !dbName.startsWith('acs_')) {
  console.error(`refusing: ${u.hostname}/${dbName} is not a loopback acs_* development database`); process.exit(2);
}
if (!process.argv.includes('--yes')) { console.error(`would empty workspace "${which}" in ${dbName}; add --yes`); process.exit(2); }

const targets = which === 'e2e' ? [DEMO_DB_IDS.ws_e2e] : [DEMO_DB_IDS.ws_demo, DEMO_DB_IDS.ws_other];
const db = createPrismaClient(url);
try {
  const tables = await db.$queryRaw<{ t: string }[]>`
    SELECT c.table_name AS t FROM information_schema.columns c JOIN information_schema.tables x ON x.table_schema = c.table_schema AND x.table_name = c.table_name
    WHERE c.table_schema = 'public' AND c.column_name = 'workspace_id' AND x.table_type = 'BASE TABLE' ORDER BY 1`;
  const counts: Record<string, number> = {};
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
    for (const { t } of tables) {
      const n = await tx.$executeRawUnsafe(`DELETE FROM "${t}" WHERE workspace_id = ANY($1::uuid[])`, targets);
      if (n) counts[t] = n;
    }
    counts.workspaces = await tx.$executeRawUnsafe('DELETE FROM workspaces WHERE id = ANY($1::uuid[])', targets);
  }, { timeout: 120_000 });
  console.log(`deleted rows: ${JSON.stringify(counts)}`);
  const blobs = new LocalAssetStore(resolve(process.env.ACS_ASSET_DIR ?? '.data/assets'));
  const seeded = which === 'e2e' ? await seedTestWorkspace(db, blobs) : await seedDemoDatabase(db, blobs);
  console.log(seeded ? `workspace "${which}" seeded again` : `workspace "${which}" already present (not seeded)`);
  console.log('Restart the API so the demo users get their password again if their rows were new.');
} finally {
  await db.$disconnect();
}
