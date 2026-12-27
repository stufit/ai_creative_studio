import { FLOW_IMAGE_MODEL, flowKeyframeProgress, flowKeyframeScenes, type ClientReviewView, type ProjectInspection, type ProjectRecord } from '@acs/orchestrator';

/** Response shapes for the web app. Never include asset bytes, token hashes or other workspaces' rows. */

const MOCK_SCHEMES = ['mock://', 'mock:'];
const isMock = (uri: string | undefined) => !!uri && MOCK_SCHEMES.some((s) => uri.startsWith(s));

export const projectSummary = (p: ProjectRecord) => ({
  id: p.id, state: p.state, stateReasons: p.stateReasons, version: p.version, purpose: p.request.purpose, format: p.request.format,
  style: p.request.style, executionMode: p.request.executionMode, durationSec: p.request.durationSec, maxCostKrw: p.request.maxCostKrw,
  topic: p.request.input.topic, title: p.storyboard?.title ?? null, clientId: p.request.input.clientId ?? null,
  renderId: p.renderId ?? null, approvedRenderId: p.approvedRenderId ?? null, createdAt: p.createdAt, updatedAt: p.updatedAt,
});

/** GET /v1/projects/:id — the Phase-1 fields (kept as-is for existing clients) plus what the progress screen needs. */
export const projectView = (p: ProjectRecord, active: ReadonlySet<string> = new Set()) => ({
  id: p.id, state: p.state, stateReasons: p.stateReasons, version: p.version, purpose: p.request.purpose, format: p.request.format,
  executionMode: p.request.executionMode, renderId: p.renderId ?? null, approvedRenderId: p.approvedRenderId ?? null,
  nodes: p.plan?.nodes.map((n) => ({ key: n.key, status: n.status === 'PENDING' && active.has(n.key) ? 'RUNNING' : n.status, detail: n.detail })) ?? [],
  scenes: Object.values(p.scenes).map((s) => ({ sceneId: s.sceneId, generationNo: s.generationNo, qa: s.qa ?? null, model: s.media?.modelKey ?? null })),
  disclosures: p.disclosures, compliance: p.compliance ?? null, finalQa: p.finalQa ?? null,
  summary: projectSummary(p),
  request: p.request,
  caption: p.caption,
  storyboard: p.storyboard ? {
    title: p.storyboard.title, durationMs: p.storyboard.durationMs,
    scenes: p.storyboard.scenes.map((s) => ({
      sceneId: s.sceneId, startMs: s.startMs, durationMs: s.durationMs, purpose: s.purpose, renderStrategy: s.renderStrategy,
      visualDescription: s.visualDescription, dialogue: s.dialogue, onScreenText: s.onScreenText, fictionalDepiction: s.fictionalDepiction,
      claimIds: s.claimIds, productAssetIds: s.productAssetIds,
    })),
  } : null,
  flowKeyframes: p.request.input.keyframeSource === 'MANUAL_UPLOAD' ? {
    model: FLOW_IMAGE_MODEL, progress: flowKeyframeProgress(p),
    scenes: flowKeyframeScenes(p).map((scene) => ({
      sceneId: scene.sceneId, imagePrompt: scene.imagePrompt, registration: p.scenes[scene.sceneId]?.flowKeyframe ?? null,
      check: p.scenes[scene.sceneId]?.keyframeCheck ?? null,
    })),
  } : null,
  routeAudit: p.routeAudit.map((r) => ({ ...r })),
});

/** Side-by-side data: the registered original next to what each scene produced (commerce design §4, §10). */
function sceneComparisons(i: ProjectInspection) {
  const p = i.project;
  const assets = new Map(i.assets.map((a) => [a.id, a]));
  const sbScenes = p.storyboard?.scenes ?? [];
  return sbScenes.map((sb) => {
    const st = p.scenes[sb.sceneId];
    const comp = st?.composite;
    const original = comp ? assets.get(comp.productAssetId) : sb.productAssetIds.map((id) => assets.get(id)).find(Boolean);
    return {
      sceneId: sb.sceneId, purpose: sb.purpose, renderStrategy: sb.renderStrategy, startMs: sb.startMs, durationMs: sb.durationMs,
      visualDescription: sb.visualDescription, onScreenText: sb.onScreenText, dialogue: sb.dialogue, fictionalDepiction: sb.fictionalDepiction,
      claimIds: sb.claimIds, generationNo: st?.generationNo ?? 0, qa: st?.qa ?? null,
      original: original ? { assetId: original.id, sha256: original.sha256, mime: original.mime, size: original.size } : null,
      composite: comp ? {
        productAssetId: comp.productAssetId, sourceSha256: comp.sourceSha256, backgroundSha256: comp.backgroundSha256, occlusionSha256: comp.occlusionSha256 ?? null,
        transform: comp.transform, strategy: comp.strategy,
        // The locked-composite guarantee: the composited product bytes are the registered original, byte for byte.
        sourceMatchesOriginal: !!original && original.sha256 === comp.sourceSha256,
      } : null,
      keyframe: st?.keyframe ? { uri: st.keyframe.uri, sha256: st.keyframe.sha256, modelKey: st.keyframe.modelKey ?? null, mock: isMock(st.keyframe.uri) } : null,
      media: st?.media ? { uri: st.media.uri, sha256: st.media.sha256, modelKey: st.media.modelKey ?? null, mock: isMock(st.media.uri) } : null,
      audio: st?.audio ? { uri: st.audio.uri, sha256: st.audio.sha256, modelKey: st.audio.modelKey ?? null, mock: isMock(st.audio.uri) } : null,
    };
  });
}

const renderView = (i: ProjectInspection) => i.render ? {
  id: i.render.id, version: i.render.version, sha256: i.render.output.sha256, uri: i.render.output.uri, bytes: i.render.output.bytes,
  probe: i.render.output.probe, editSpecHash: i.render.output.editSpecHash, mock: isMock(i.render.output.uri),
} : null;

/**
 * GET /v1/client-review/:token — what a customer may see: the render, the product as registered, claims, disclosures and
 * decisions on this render. No costs, models, internal reviewers, other projects, or links to other files.
 */
export function clientView(v: ClientReviewView) {
  const i = v.inspection, p = i.project, pv = i.productVersion;
  const variant = pv?.variants.find((x) => x.id === p.request.input.variantId);
  const assets = new Map(i.assets.map((a) => [a.id, a]));
  return {
    link: { clientLabel: v.link.clientLabel, expiresAt: v.link.expiresAt, renderId: v.link.renderId },
    superseded: v.superseded,
    project: { title: p.storyboard?.title ?? p.request.input.topic, purpose: p.request.purpose, format: p.request.format, durationSec: p.request.durationSec, state: p.state, caption: p.caption },
    render: renderView(i) && { sha256: i.render!.output.sha256, probe: i.render!.output.probe, mock: isMock(i.render!.output.uri) },
    product: pv ? { name: pv.name, sku: variant?.sku ?? null, attributes: pv.attributes, assets: (variant?.assetIds ?? []).map((id) => assets.get(id)).filter(Boolean).map((a) => ({ assetId: a!.id, mime: a!.mime, sha256: a!.sha256 })) } : null,
    brand: i.brandVersion ? { name: i.brandVersion.name } : null,
    claims: i.claims.map((c) => ({ text: c.approvedText, status: c.status })),
    disclosures: p.disclosures.map((d) => ({ code: d.code, text: d.text })),
    destination: i.destination ? { kind: i.destination.kind, verified: !!i.destination.verifiedAt } : null,
    compliance: p.compliance ? { passed: p.compliance.passed, hardFailCodes: p.compliance.hardFailCodes } : null,
    scenes: sceneComparisons(i).map((s) => ({
      sceneId: s.sceneId, purpose: s.purpose, renderStrategy: s.renderStrategy, startMs: s.startMs, durationMs: s.durationMs,
      visualDescription: s.visualDescription, onScreenText: s.onScreenText, fictionalDepiction: s.fictionalDepiction,
      original: s.original ? { assetId: s.original.assetId, mime: s.original.mime, sha256: s.original.sha256 } : null,
      composite: s.composite ? { sourceMatchesOriginal: s.composite.sourceMatchesOriginal, sourceSha256: s.composite.sourceSha256 } : null,
      resultMock: s.media?.mock ?? s.keyframe?.mock ?? null,
    })),
    decisions: i.clientReviews.filter((r) => r.linkId === v.link.id || r.renderId === v.link.renderId).map((r) => ({ revisionNo: r.revisionNo, decision: r.decision, reviewerName: r.reviewerName, feedback: r.feedback, at: r.at, current: r.renderId === p.renderId })),
  };
}
