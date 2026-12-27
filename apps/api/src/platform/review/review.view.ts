import { FACT_CHECK_REQUIRED_CATEGORIES, isCommercial } from '@acs/contracts';
import { factCheckRequired } from '@acs/orchestrator';
import { RENDER_URI_SCHEME } from '@acs/render';
import type { ProjectInspection, RenderRecord } from '@acs/orchestrator';
import type { Post, SceneFeedback } from '../store/platform-store';

/** Response shapes of the review screens (W08). Never asset bytes, token hashes, or other workspaces' rows. */

const isMock = (uri: string | undefined) => !!uri && (uri.startsWith('mock://') || uri.startsWith('mock:'));
export const LOCKED_STRATEGIES = ['LOCKED_COMPOSITE', 'STATIC_MOTION', 'REAL_FOOTAGE'];

export type CheckStatus = 'pass' | 'fail' | 'warn' | 'info';
export interface CheckItem { key: string; label: string; status: CheckStatus; detail: string }
export interface HardFail { source: 'COMPLIANCE' | 'SCENE_QA' | 'FINAL_QA'; code: string; sceneId?: string }

/** Every hard fail that forbids approval (W08 "하드 실패가 하나라도 있으면 승인 버튼 대신 사유"). */
export function hardFails(i: ProjectInspection): HardFail[] {
  const p = i.project, out: HardFail[] = [];
  for (const c of p.compliance?.hardFailCodes ?? []) out.push({ source: 'COMPLIANCE', code: c });
  for (const s of Object.values(p.scenes)) for (const c of s.qa?.hardFails ?? []) out.push({ source: 'SCENE_QA', code: c, sceneId: s.sceneId });
  if (p.finalQa && !p.finalQa.passed) for (const c of p.finalQa.technical.length ? p.finalQa.technical : ['FINAL_QA_FAILED']) out.push({ source: 'FINAL_QA', code: c });
  return out;
}

export function sceneRows(i: ProjectInspection, feedback: SceneFeedback[], now: Date) {
  const p = i.project;
  const assets = new Map(i.assets.map((a) => [a.id, a]));
  const dayAgo = now.getTime() - 86_400_000;
  return (p.storyboard?.scenes ?? []).map((sb, idx) => {
    const st = p.scenes[sb.sceneId];
    const comp = st?.composite;
    const original = comp ? assets.get(comp.productAssetId) : sb.productAssetIds.map((id) => assets.get(id)).find(Boolean);
    const locked = !!comp || LOCKED_STRATEGIES.includes(sb.renderStrategy);
    return {
      index: idx + 1, sceneId: sb.sceneId, purpose: sb.purpose, renderStrategy: sb.renderStrategy, startMs: sb.startMs, durationMs: sb.durationMs,
      visualDescription: sb.visualDescription, onScreenText: sb.onScreenText, fictionalDepiction: sb.fictionalDepiction, claimIds: sb.claimIds,
      generationNo: st?.generationNo ?? 0, qa: st?.qa ?? null, locked,
      /** No media yet while the project is running again: the timeline shows "재생성 중" and the previous render stays playable. */
      regenerating: !st?.media && ['GENERATING', 'QUALITY_CHECK', 'RENDERING', 'FINAL_QA', 'AD_COMPLIANCE', 'VALIDATING', 'READY'].includes(p.state),
      model: st?.media?.modelKey ?? null, mock: st?.media ? isMock(st.media.uri) : null,
      original: original ? { assetId: original.id, sha256: original.sha256, mime: original.mime, size: original.size } : null,
      composite: comp ? { sourceSha256: comp.sourceSha256, sourceMatchesOriginal: !!original && original.sha256 === comp.sourceSha256 } : null,
      feedbackToday: feedback.filter((f) => f.sceneId === sb.sceneId && f.createdAt.getTime() >= dayAgo && f.state !== 'REJECTED_BY_POLICY').length,
    };
  });
}

/**
 * Narrated explainer review block: the brief's sources, each line with the sources of its beat (scene i is beat i,
 * the last scene is the CTA), the scene check results and every Ken Burns fallback as recorded. Null for other formats.
 */
export function explainerView(i: ProjectInspection) {
  const p = i.project, brief = p.request.input.topicBrief;
  if (!brief) return null;
  const sources = brief.factCheckSources.map((x, n) => ({ ref: n + 1, url: x.url, title: x.title, excerpt: x.excerpt ?? null, provenance: x.provenance ?? null }));
  const fc = p.explainer?.factCheck;
  // The line judge verdicts of the line that was kept (the last check that judged it).
  const lineVerdict = (id: string) => [...(p.explainer?.lineChecks ?? [])].reverse().flatMap((c) => c.lines).find((l) => l.sceneId === id && !l.discarded) ?? null;
  return {
    category: brief.category, path: brief.path, hook: brief.hook, forbiddenTerms: brief.forbiddenTerms,
    factCheckRequired: factCheckRequired(brief),
    subject: brief.subject ?? null, inboxBriefId: brief.inboxBriefId ?? null, inboxBriefHash: brief.inboxBriefHash ?? null, angle: brief.angle ?? null,
    factGate: fc ? { ran: fc.ran, modelKey: fc.modelKey ?? null } : null,
    styleNotes: p.explainer?.styleNotes ?? [],
    sources,
    lines: (p.storyboard?.scenes ?? []).map((sb, idx) => {
      const beat = brief.beats[idx], st = p.scenes[sb.sceneId];
      const lv = lineVerdict(sb.sceneId);
      return {
        hint: beat?.hint ?? null,
        claimVerdict: fc?.claims.find((c) => c.sceneId === sb.sceneId)?.verdict ?? null,
        lineFact: lv?.fact ?? null, grammar: lv?.grammar ?? null,
        sceneId: sb.sceneId, purpose: beat?.purpose ?? 'CTA', text: sb.dialogue, intent: beat?.intent ?? null,
        sources: (beat?.sourceRefs ?? []).map((r) => sources[r - 1]).filter(Boolean),
        media: sb.opticsDiagram ? 'OPTICS_DIAGRAM' : st?.fallback ? 'KEN_BURNS' : st?.media ? (st.media.sha256 === st.keyframe?.sha256 ? 'STILL' : 'CLIP') : null,
        fallback: st?.fallback ? { codes: st.fallback.codes, generationNo: st.fallback.generationNo } : null,
        keyframeModel: st?.keyframe?.modelKey ?? null, clipModel: st?.media?.modelKey ?? null,
        flowKeyframe: st?.flowKeyframe ?? null,
        keyframeCheck: st?.keyframeCheck ? { passed: st.keyframeCheck.passed, codes: st.keyframeCheck.codes, seed: st.keyframeCheck.seed, subjectChecked: !!st.keyframeCheck.subjectModelKey } : null,
        clipCheck: st?.qa ? { passed: st.qa.passed, codes: st.qa.hardFails } : null,
        generationNo: st?.generationNo ?? 0,
      };
    }),
  };
}

export function renderView(r: RenderRecord | undefined) {
  return r ? {
    id: r.id, version: r.version, sha256: r.output.sha256, bytes: r.output.bytes, probe: r.output.probe, editSpecHash: r.output.editSpecHash,
    mock: r.output.mock === true || isMock(r.output.uri) || r.output.uri.startsWith('render://'),
    /** A file exists behind the render (FFmpeg output or mock stand-in): GET /v1/review/:projectId/renders/:id/content. */
    playable: r.output.uri.startsWith(RENDER_URI_SCHEME), cause: r.cause ?? null, parentRenderId: r.parentRenderId ?? null, createdAt: r.createdAt ?? null,
  } : null;
}

/** W08 checklist: automatic results plus what a person must look at. Status is never "pass" for something unknown. */
export function checklist(i: ProjectInspection, now: Date): CheckItem[] {
  const p = i.project, out: CheckItem[] = [];
  const probe = i.render?.output.probe as { width?: number; height?: number; fps?: number; durationMs?: number } | undefined;
  out.push(p.finalQa
    ? { key: 'technical', label: '기술 검사', status: p.finalQa.passed ? 'pass' : 'fail', detail: probe ? `${probe.width ?? '—'}×${probe.height ?? '—'} · ${probe.fps ?? '—'}fps` : (p.finalQa.technical.join(', ') || '—') }
    : { key: 'technical', label: '기술 검사', status: 'info', detail: '아직 결과 없음' });
  const scenes = Object.values(p.scenes);
  const scored = scenes.map((s) => s.qa?.score).filter((x): x is number => typeof x === 'number');
  const sceneFails = scenes.reduce((a, s) => a + (s.qa?.hardFails.length ?? 0), 0);
  out.push({ key: 'sceneQa', label: '장면 QA', status: sceneFails ? 'fail' : scenes.every((s) => s.qa?.passed) ? 'pass' : 'warn',
    detail: `평균 ${scored.length ? Math.round(scored.reduce((a, b) => a + b, 0) / scored.length) : '—'} · 하드 실패 ${sceneFails}` });
  const comps = scenes.filter((s) => s.composite);
  if (comps.length) {
    const assets = new Map(i.assets.map((a) => [a.id, a.sha256]));
    const ok = comps.every((s) => assets.get(s.composite!.productAssetId) === s.composite!.sourceSha256);
    out.push({ key: 'productHash', label: '제품 원본 해시', status: ok ? 'pass' : 'fail', detail: ok ? `일치 (장면 ${comps.length}개)` : '불일치 — 승인 불가' });
  }
  if (isCommercial(p.request.purpose)) {
    for (const c of i.claims) {
      const expired = !!c.expiresAt && new Date(c.expiresAt) <= now;
      out.push({ key: `claim:${c.claimId}`, label: `주장 "${c.approvedText}"`, status: c.status === 'APPROVED' && !expired ? 'pass' : 'fail', detail: expired ? '증빙 만료' : c.status === 'APPROVED' ? '승인된 claim' : `상태 ${c.status}` });
    }
    out.push(p.compliance
      ? { key: 'compliance', label: '광고 컴플라이언스', status: p.compliance.passed ? 'pass' : 'fail', detail: p.compliance.passed ? '하드 실패 없음' : p.compliance.hardFailCodes.join(', ') }
      : { key: 'compliance', label: '광고 컴플라이언스', status: 'info', detail: '아직 결과 없음' });
    const d = i.destination;
    out.push(d ? { key: 'destination', label: 'CTA 목적지', status: d.verifiedAt ? 'pass' : 'warn', detail: d.verifiedAt ? `실기기 확인 ${d.verifiedAt.slice(0, 10)}` : '실기기 확인 안 됨' }
      : { key: 'destination', label: 'CTA 목적지', status: 'warn', detail: '목적지 없음' });
  }
  const brief = p.request.input.topicBrief;
  if (brief) {
    const kb = Object.values(p.scenes).filter((s) => s.fallback).length;
    out.push({ key: 'sources', label: '출처', status: 'info', detail: `${brief.factCheckSources.length}개 — 대사별 출처를 열어 확인하세요` });
    if (kb) out.push({ key: 'kenBurns', label: '정지 화면 대체', status: 'warn', detail: `장면 ${kb}개가 검수 실패로 켄 번스 정지 화면입니다` });
    const fc = p.explainer?.factCheck;
    if (fc?.ran) {
      const ok = fc.claims.every((c) => c.verdict === 'SUPPORTED');
      out.push({ key: 'factGate', label: '사실 게이트', status: ok ? 'pass' : 'fail', detail: `비트 주장 ${fc.claims.length}개를 출처 발췌와 대조(로컬 판정 ${fc.modelKey ?? '—'}): ${ok ? '모두 뒷받침됨' : fc.claims.filter((c) => c.verdict !== 'SUPPORTED').map((c) => `${c.sceneId} ${c.verdict}`).join(', ')}` });
    }
    if (factCheckRequired(brief)) {
      const why = (FACT_CHECK_REQUIRED_CATEGORIES as readonly string[]).includes(brief.category) ? '역사·신화 주제' : '발췌가 없어 사실 게이트를 돌리지 못한 주제';
      out.push({ key: 'factCheck', label: '사실 확인', status: 'warn', detail: `${why} — 출처와 대사를 대조했다고 체크해야 승인됩니다` });
    }
    if (brief.subject) {
      const checked = Object.values(p.scenes).filter((s) => s.keyframeCheck?.subjectModelKey);
      out.push({ key: 'subject', label: '주인공 동물', status: checked.length ? 'pass' : 'info', detail: `${brief.subject.ko}(${brief.subject.en}) — 키프레임 ${checked.length}개와 클립을 로컬 시각 검사로 확인` });
    }
  }
  for (const d of p.disclosures) out.push({ key: `disclosure:${d.code}`, label: '고지', status: 'pass', detail: d.text });
  const r = i.rights;
  if (r) {
    const expired = !!r.expiresAt && new Date(r.expiresAt) <= now;
    out.push({ key: 'rights', label: '권리', status: expired || r.status !== 'APPROVED' ? 'fail' : 'info', detail: r.expiresAt ? `만료 ${r.expiresAt.slice(0, 10)}` : '만료 없음' });
  }
  return out;
}

export function feedbackView(f: SceneFeedback) {
  const pr = (f.policyResultJson ?? {}) as { sceneIds?: string[]; passed?: boolean };
  return {
    id: f.id, sceneId: f.sceneId, sceneIds: pr.sceneIds ?? [f.sceneId], text: f.text, authorId: f.authorId, createdAt: f.createdAt.toISOString(),
    baseRenderId: f.baseRenderId, resultRenderId: f.resultRenderId, state: f.state, estimateKrw: f.estimateKrw, estimateSec: f.estimateSec,
    actualCostKrw: f.actualCostKrw, invalidatedApprovalId: f.invalidatedApprovalId,
  };
}

export const postView = (p: Post) => ({
  id: p.id, channelId: p.channelId, platform: p.platform, kind: p.kind, state: p.state, stateReason: p.stateReason,
  scheduledAtUtc: p.scheduledAtUtc?.toISOString() ?? null, scheduleLocal: p.scheduleLocal, renderId: p.renderId, approvalId: p.approvalId,
});
