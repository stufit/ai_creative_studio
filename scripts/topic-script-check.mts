import { createStudioFromEnv } from '../apps/api/src/studio.factory';
import { explainerView } from '../apps/api/src/platform/review/review.view';
import { nextNode } from '@acs/workflows';

// Isolated DB only, with no normal worker consuming this stack's project queue.
// Advance exactly the existing DAG's script nodes, stopping before audio, images and video.
const projectId = process.argv[2];
if (!projectId || process.env.ACS_STORE !== 'prisma' || process.env.ACS_INFERENCE !== 'local') {
  throw new Error('Provide a project ID from an isolated stack with ACS_STORE=prisma and ACS_INFERENCE=local');
}
const { studio, db, close } = await createStudioFromEnv(process.env, { enqueue: async () => {} });
try {
  const row = await db!.project.findUniqueOrThrow({ where: { id: projectId } });
  if (!row.createdById) throw new Error('Project has no operator');
  const actor = { workspaceId: row.workspaceId, userId: row.createdById };
  const allowed = new Set(['validate', 'rights', 'product_snapshot', 'claims', 'plan', 'storyboard']);
  let inspected = await studio.inspect(actor, projectId);
  if (!inspected.project.request.input.topicBrief?.inboxBriefHash || !inspected.project.plan) {
    throw new Error('Expected an approved inbox project with an execution plan');
  }
  for (let i = 0; i < allowed.size; i++) {
    const node = nextNode(inspected.project.plan!);
    if (!node || !allowed.has(node.key) || inspected.project.storyboard || /^(FAILED|BLOCKED_|CANCEL)/.test(inspected.project.state)) break;
    await studio.handleJob({ name: 'project.advance', workspaceId: actor.workspaceId, projectId, dedupeId: `script-check-${i}` });
    inspected = await studio.inspect(actor, projectId);
  }
  const explainer = explainerView(inspected);
  const { state, stateReasons, storyboard } = inspected.project;
  console.log(JSON.stringify({
    projectId, state, stateReasons, durationMs: storyboard?.durationMs ?? null,
    jobs: inspected.jobs.map(({ capability, state }) => ({ capability, state })), explainer,
  }, null, 2));
  if (!storyboard || storyboard.durationMs < 20_000 || storyboard.durationMs > 30_000 ||
    !explainer?.factGate?.ran || inspected.jobs.some((job) => job.capability !== 'SCRIPT') ||
    !explainer.lines.filter((line) => !['HOOK', 'CTA'].includes(line.purpose)).every((line) =>
      line.claimVerdict === 'SUPPORTED' && line.lineFact === 'SUPPORTED' && line.sources.some((source) => source.provenance && source.excerpt))) {
    process.exitCode = 1;
  }
} finally {
  await close();
}
