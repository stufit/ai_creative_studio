import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type PrismaClient, createPrismaClient } from '@acs/db';
import { InMemoryQueue, type JobQueue, type PollPolicyResolver, Studio } from '@acs/orchestrator';
import { LocalAssetStore, PrismaPersistence, seedDemoDatabase } from '@acs/persistence';
import { type MockProvider, createMockProviders, loadRegistryFile, mockRegistryEntries } from '@acs/providers';
import { loadTemplateFile } from '@acs/workflows';
import { NOW, ROOT, RecordingPublisher } from '../e2e/helpers';

export const ADMIN_URL = process.env.DATABASE_URL;

export interface TestDb { url: string; db: PrismaClient; blobs: LocalAssetStore; client(): PrismaClient; drop(): Promise<void> }

/**
 * A throwaway database on the compose PostgreSQL: created, migrated with the real migration files, seeded with the demo
 * fixtures and dropped afterwards. The development database itself is never written to.
 */
export async function createTestDb(): Promise<TestDb> {
  if (!ADMIN_URL) throw new Error('DATABASE_URL is not set');
  const name = `acs_test_${randomBytes(6).toString('hex')}`;
  const admin = createPrismaClient(ADMIN_URL);
  await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
  const u = new URL(ADMIN_URL); u.pathname = `/${name}`;
  u.searchParams.set('connection_limit', '2'); // each simulated process keeps a tiny pool
  const url = u.toString();
  const dbPkg = resolve(ROOT, 'packages/db');
  execFileSync(process.execPath, [join(dbPkg, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], { cwd: dbPkg, env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' });
  const dir = mkdtempSync(join(tmpdir(), 'acs-assets-'));
  const blobs = new LocalAssetStore(dir);
  const clients: PrismaClient[] = [];
  const client = () => { const c = createPrismaClient(url); clients.push(c); return c; };
  const db = client();
  await seedDemoDatabase(db, blobs, NOW);
  return {
    url, db, blobs, client,
    drop: async () => {
      for (const c of clients) await c.$disconnect();
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.$disconnect();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export interface PgRig { studio: Studio; persistence: PrismaPersistence; providers: Record<string, MockProvider>; publisher: RecordingPublisher; queue: JobQueue; submits: () => number }

/** A Studio "process": its own Prisma client, providers and (unless shared) queue. Mock providers only. */
export interface PgRigOptions {
  queue?: JobQueue; paidCloud?: boolean; paidEnabled?: boolean; withPublisher?: boolean; leaseMs?: number; disable?: string[];
  wrap?: (p: Record<string, MockProvider>) => void;
  /** The providers of another "process": the orchestrator restarted, the inference worker (and its running tasks) did not. */
  providers?: Record<string, MockProvider>;
  /** Engine clock (default: the fixed NOW), poll policy and sleep (defaults: mock models poll without delay; real timer). */
  now?: () => Date; pollPolicy?: PollPolicyResolver; sleep?: (ms: number, signal?: AbortSignal) => Promise<void>; random?: () => number;
}

export function pgRig(t: TestDb, o: PgRigOptions = {}): PgRig {
  const providers = o.providers ?? createMockProviders({ includePaidCloud: o.paidCloud });
  o.wrap?.(providers);
  const registry = loadRegistryFile(resolve(ROOT, 'model-registry.example.json'), mockRegistryEntries(NOW, { includePaidCloud: o.paidCloud }));
  for (const k of o.disable ?? []) registry.models.find((m) => m.key === k)!.enabled = false;
  const persistence = new PrismaPersistence(t.client(), { blobs: t.blobs, leaseMs: o.leaseMs });
  const publisher = new RecordingPublisher();
  const queue = o.queue ?? new InMemoryQueue();
  const studio = new Studio({
    registry, providers, template: loadTemplateFile(resolve(ROOT, 'workflow-template.example.json')), persistence, queue, now: o.now ?? (() => NOW),
    pollPolicy: o.pollPolicy, sleep: o.sleep, random: o.random, paidProvidersEnabled: o.paidEnabled ?? false, publisher: o.withPublisher ? publisher : undefined,
  });
  return { studio, persistence, providers, publisher, queue, submits: () => Object.values(providers).reduce((n, p) => n + p.submitCount(), 0) };
}
