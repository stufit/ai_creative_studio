/**
 * One trend collection for one workspace, against the real API (ADR-0014; manual smoke, not CI).
 *
 *   node --env-file=.env --import tsx scripts/trend-collect.mts --workspace <id> [--angles] [--max-validations 15] [--report out.json]
 *
 * Needs DATABASE_URL. ACS_YOUTUBE_TREND_API_KEY optionally enables YouTube. --angles runs the local Qwen angle generator (ACS_TOPIC_ANGLE_PYTHON,
 * ACS_TOPIC_ANGLE_MODEL_DIR) for today's top candidates. The report file holds fetched data (titles, channel names):
 * write it outside the repository and never commit it. The key is never printed.
 */
import { writeFileSync } from 'node:fs';
import acsDb from '@acs/db';
import persistence from '@acs/persistence';
import topics from '../apps/api/src/platform/topics/index.ts';
import store from '../apps/api/src/platform/store/platform-store.ts';

const { createPrismaClient } = acsDb;
const { DEMO_DB_IDS } = persistence;
const { collectTopics, generateTopicAngles, MlxScriptAngleGenerator, kstDay } = topics;
const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };

const key = process.env.ACS_YOUTUBE_TREND_API_KEY;
if (!key) console.log('YouTube disabled; collecting Wikipedia and Google Trends');
const db = createPrismaClient(process.env.DATABASE_URL);
const workspaceId = arg('workspace') ?? DEMO_DB_IDS.ws_demo;
const deps = { store: store.prismaPlatformStore(db), now: () => new Date() };
try {
  const t0 = Date.now();
  const s = await collectTopics(deps, workspaceId, { apiKey: key, trigger: 'CLI', maxValidations: arg('max-validations') ? Number(arg('max-validations')) : undefined });
  console.log(`collect: ${((Date.now() - t0) / 1000).toFixed(1)}s units=${s.unitsSpent} (Pacific day ${s.quotaDay}: ${s.unitsSpentToday}) videos=${s.videos} clusters=${s.clusters} validated=${s.validated} usable=${s.usable} error=${s.errorCode ?? '-'}`);
  for (const r of s.publicRuns) console.log(`${r.sourceKey}: observations=${r.observations} skipped=${r.skipped} date=${r.metricDate ?? '-'} error=${r.errorCode ?? '-'}`);
  console.log('byGate', JSON.stringify(s.byGate));
  console.log('byCode', JSON.stringify(s.byCode));
  let angles = null;
  if (process.argv.includes('--angles')) {
    const gen = MlxScriptAngleGenerator.fromEnv();
    if (!gen) console.log('angles: no local generator configured (ACS_TOPIC_ANGLE_PYTHON / ACS_TOPIC_ANGLE_MODEL_DIR)');
    else { const t1 = Date.now(); angles = await generateTopicAngles(deps, workspaceId, gen); console.log(`angles: ${((Date.now() - t1) / 1000).toFixed(1)}s`, JSON.stringify(angles)); }
  }
  const out = arg('report');
  if (out) {
    const day = kstDay(new Date());
    const cands = await deps.store.topicCandidates.find(workspaceId, { day });
    const ang = await deps.store.topicAngles.find(workspaceId, { candidateId: cands.map((c) => c.id) });
    writeFileSync(out, JSON.stringify({ summary: s, angles, candidates: cands.map((c) => ({ ...c, angles: ang.filter((a) => a.candidateId === c.id) })) }, null, 2));
    console.log('report written (contains fetched data; keep it out of git):', out);
  }
} finally { await db.$disconnect(); }
