'use client';
import { useEffect, useState } from 'react';
import { errorMessage } from '../../lib/api';
import { catalogApi } from '../../lib/api-catalog';
import { type CheckItem, type ReviewDetail, type ReviewScene, reviewApi } from '../../lib/api-review';
import { useApi, useIsMobile, usePolling } from '../../lib/hooks';
import { duration, kst, krw, shortHash } from '../../lib/format';
import { EXECUTION_LABEL, FORMAT_LABEL, PURPOSE_LABEL, RENDER_CAUSE_LABEL, STATE_LABEL, stateTone } from '../../lib/labels';
import { Alert, Badge, Button, Card, Chip, ErrorState, Loading, PageHeader, StatTile } from '../ui';
import { ApprovePanel, CompleteReviewPanel, RejectPanel } from './ApprovePanel';
import { FeedbackPanel } from './FeedbackPanel';
import { ReviewPlayer } from './ReviewPlayer';
import s from './review.module.css';

const CHECK_TONE = { pass: 'success', fail: 'danger', warn: 'warning', info: 'neutral' } as const;
const CHECK_TEXT = { pass: '통과', fail: '실패', warn: '확인', info: '정보' } as const;
const RUNNING = ['VALIDATING', 'READY', 'GENERATING', 'QUALITY_CHECK', 'RENDERING', 'FINAL_QA', 'AD_COMPLIANCE'];
const FEEDBACK_STATE: Record<string, string> = { QUEUED: '재생성 중', DONE: '완료', FAILED: '실패', REJECTED_BY_POLICY: '정책 거부' };

function Checklist({ items }: { items: CheckItem[] }) {
  return (
    <ul className={s.checklist}>
      {items.map((c) => <li key={c.key}><Chip tone={CHECK_TONE[c.status]}>{CHECK_TEXT[c.status]}</Chip> <b>{c.label}</b> <span className="muted">{c.detail}</span></li>)}
    </ul>
  );
}

const LINE_PURPOSE: Record<string, string> = { HOOK: '훅', FACT: '사실', TWIST: '반전', ENDING: '결론', CTA: 'CTA' };
const MEDIA_LABEL: Record<string, string> = { CLIP: '영상', STILL: '정지', KEN_BURNS: '켄 번스 대체', OPTICS_DIAGRAM: '로컬 광학 도해' };

const STYLE_NOTE: Record<string, string> = { NARRATION_COPIES_HINT: '브리프 문장 그대로', VISUAL_REPEATS_SHOT: '앞 장면과 비슷한 구도', VISUAL_SETTING_MISSING: '배경 장소 없음' };
/** Narrated explainer: every line with the sources of its beat (the reviewer checks the facts here), and how each beat is pictured. */
function ExplainerLines({ e, onSelect }: { e: NonNullable<ReviewDetail['explainer']>; onSelect: (sceneId: string) => void }) {
  return (
    <div className="stack">
      {(e.subject || e.factGate || e.inboxBriefId) && (
        <p className="muted">
          {e.subject && <>주인공 동물 {e.subject.ko}({e.subject.en}) · </>}
          사실 게이트 {e.factGate?.ran ? `실행(${e.factGate.modelKey ?? '—'})` : '안 함(발췌 없음)'}
          {e.inboxBriefId && <> · 인박스 브리프 <code>{e.inboxBriefHash?.slice(0, 12)}…</code>{e.angle ? ` · 원래 각도 “${e.angle}”` : ''}</>}
        </p>
      )}
      {!!e.styleNotes?.length && (
        <p className="muted">문체 메모(재작성 1회 뒤에도 남은 항목, 차단 아님): {e.styleNotes.map((n) => STYLE_NOTE[n.split(':')[1] ?? ''] ? `${n.split(':')[0]} ${STYLE_NOTE[n.split(':')[1]!]}` : n).join(' · ')}</p>
      )}
      <ol className={s.checklist}>
        {e.sources.map((x) => <li key={x.ref}>[{x.ref}] <a href={x.url} target="_blank" rel="noopener noreferrer">{x.title}</a>
          {x.provenance && <span className="muted"> · 한국어 위키백과 · 판 {x.provenance.revision} · 조회 {kst(x.provenance.retrievedAt)} · <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a></span>}
          {x.excerpt && <blockquote className="muted">{x.excerpt}</blockquote>}
        </li>)}
      </ol>
      <ul className={s.checklist}>
        {e.lines.map((l, i) => (
          <li key={l.sceneId}>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => onSelect(l.sceneId)}>{i + 1}</button>{' '}
            <Chip>{LINE_PURPOSE[l.purpose] ?? l.purpose}</Chip> {l.text}{' '}
            {l.sources.map((x) => <a key={x.ref} href={x.url} target="_blank" rel="noopener noreferrer" title={x.title}>[{x.ref}]</a>)}
            {l.media && <> <Chip tone={l.media === 'KEN_BURNS' ? 'warning' : 'neutral'}>{MEDIA_LABEL[l.media] ?? l.media}</Chip></>}
            {l.flowKeyframe && (
              <div className="muted">
                <a href={catalogApi.assetUrl(l.flowKeyframe.assetId)} target="_blank" rel="noreferrer">{l.keyframeModel ?? 'Flow 원본'}</a>
                {l.flowKeyframe.reusedFromProjectId && ' · 기존 Flow 원본 재사용'}
                {' · '}{l.flowKeyframe.sourceRef} · <code title={l.flowKeyframe.sha256}>{l.flowKeyframe.sha256.slice(0, 12)}…</code>
                {!l.fallback && l.clipModel && <> · {l.clipModel}</>}
              </div>
            )}
            {l.fallback && <span className="muted"> 영상 검수 실패: {l.fallback.codes.join(', ')}</span>}
            {l.keyframeCheck && !l.keyframeCheck.passed && <span className="muted"> 키프레임: {l.keyframeCheck.codes.join(', ')}</span>}
            {l.claimVerdict && <> <Chip tone={l.claimVerdict === 'SUPPORTED' ? 'success' : 'danger'} title="비트 주장 대 출처 발췌">주장 {l.claimVerdict === 'SUPPORTED' ? '근거 있음' : l.claimVerdict}</Chip></>}
            {l.lineFact && <> <Chip tone={l.lineFact === 'SUPPORTED' ? 'success' : 'danger'} title="대사 대 힌트·발췌">대사 {l.lineFact === 'SUPPORTED' ? '근거 있음' : l.lineFact}</Chip></>}
            {l.grammar && <> <Chip tone={l.grammar === 'OK' ? 'success' : 'warning'} title="로컬 판정 모델의 문법 판정">문법 {l.grammar}</Chip></>}
            {l.keyframeCheck?.subjectChecked && <> <Chip tone={l.keyframeCheck.passed ? 'success' : 'danger'}>동물 확인</Chip></>}
          </li>
        ))}
      </ul>
      {e.forbiddenTerms.length > 0 && <p className="muted">금지어: {e.forbiddenTerms.join(', ')}</p>}
    </div>
  );
}

function CaptionEditor({ detail, onSaved }: { detail: ReviewDetail; onSaved: (msg: string) => void }) {
  const [v, setV] = useState(detail.project.caption);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setV(detail.project.caption), [detail.project.caption]);
  const dirty = v.trim() !== detail.project.caption;
  const approved = !!detail.approval;
  const reviewed = !!detail.completedReview;
  const save = async () => {
    if ((approved || reviewed) && !window.confirm(approved
      ? '캡션을 바꾸면 검수와 게시 승인이 무효가 되고 예약된 게시물이 취소됩니다. 계속할까요?'
      : '캡션을 바꾸면 이 버전을 다시 검수해야 합니다. 계속할까요?')) return;
    setBusy(true); setErr(null);
    try {
      const r = await reviewApi.caption(detail.project.id, v);
      onSaved(r.approvalRevoked ? `캡션을 저장했습니다. 승인이 무효가 되었고 게시물 ${r.canceledPosts}건이 취소되었습니다.` : '캡션을 저장했습니다.');
    } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <div className="stack">
      <textarea className="input" rows={3} value={v} readOnly={!detail.permissions.editCaption} onChange={(e) => setV(e.target.value)} aria-label="캡션" maxLength={2200} />
      <span className="field__hint">변경 시 재검수{approved ? ' · 예약 게시물 취소' : ''}</span>
      {err && <Alert tone="danger">{err}</Alert>}
      {detail.permissions.editCaption && <div className="row"><Button size="sm" variant="secondary" onClick={save} disabled={!dirty} loading={busy}>캡션 저장</Button></div>}
    </div>
  );
}

function Timeline({ scenes, selected, onSelect, compact }: { scenes: ReviewScene[]; selected: string | null; onSelect: (id: string) => void; compact?: boolean }) {
  const total = scenes.reduce((a, x) => a + x.durationMs, 0) || 1;
  return (
    <div className={compact ? s.chips : s.timeline} style={compact ? undefined : { gridTemplateColumns: scenes.map((x) => `${Math.max(1, Math.round((x.durationMs / total) * 40))}fr`).join(' ') }} role="listbox" aria-label="장면 타임라인">
      {scenes.map((sc) => {
        const fail = (sc.qa?.hardFails.length ?? 0) > 0;
        return (
          <button key={sc.sceneId} type="button" role="option" aria-selected={selected === sc.sceneId}
            className={`${compact ? s.sceneChip : s.scene} ${selected === sc.sceneId ? s.sel : ''} ${fail ? s.fail : ''}`} onClick={() => onSelect(sc.sceneId)}>
            {compact ? (
              <>{sc.index}{sc.locked ? '🔒' : ''} · {sc.qa?.score ?? '—'}</>
            ) : (
              <>
                <div className={s.thumbBox}>{sc.index}{sc.locked ? ' 🔒' : ''}{sc.regenerating && <span className={s.regen}>재생성 중</span>}</div>
                <div>{(sc.startMs / 1000).toFixed(0)}–{((sc.startMs + sc.durationMs) / 1000).toFixed(0)}s · <b>{sc.qa?.score ?? '—'}</b>{sc.generationNo > 1 && <span className="muted"> g{sc.generationNo}</span>}</div>
                <div className="muted">{sc.purpose}</div>
                {sc.qa?.hardFails.map((c) => <span key={c} className={s.code}>{c}</span>)}
                {sc.composite && <div className="muted">{sc.composite.sourceMatchesOriginal ? '원본 해시 일치' : '원본 해시 불일치'}</div>}
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** W08 검수·피드백·승인 (desktop) and W07-mobile approval (P1-WEB-07). */
export function ReviewScreen({ projectId }: { projectId: string }) {
  const { data, error, loading, reload } = useApi(() => reviewApi.get(projectId), [projectId]);
  const mobile = useIsMobile();
  const [watchedVersion, setWatchedVersion] = useState<string | null>(null);
  const [scene, setScene] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const running = !!data && RUNNING.includes(data.project.state);
  usePolling(async () => { if (running) await reload(); }, 3000, [running]);
  useEffect(() => {
    if (data && !scene) setScene(data.scenes.find((x) => (x.qa?.hardFails.length ?? 0) > 0 && !x.locked)?.sceneId ?? data.scenes.find((x) => !x.locked)?.sceneId ?? null);
  }, [data, scene]);

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return null;
  const d = data, p = d.project;
  const watched = !!d.reviewVersion && watchedVersion === d.reviewVersion;
  const selected = d.scenes.find((x) => x.sceneId === scene) ?? null;
  const rejected = p.state === 'FAILED' && p.stateReasons[0] === 'REVIEW_REJECTED';
  const after = async (msg: string) => { setNotice(msg); await reload(); };
  const header = (
    <PageHeader title={`검수 · ${p.title}${d.render ? ` v${d.render.version}` : ''}`}
      description={<span className="row"><Badge tone={stateTone(p.state)}>{p.state === 'REVIEW_REQUIRED' && d.completedReview ? '검수 완료' : STATE_LABEL[p.state] ?? p.state}</Badge>{p.state === 'REVIEW_REQUIRED' && <Badge>게시 미승인</Badge>}{PURPOSE_LABEL[p.purpose] ?? p.purpose} · {FORMAT_LABEL[p.format] ?? p.format} · {EXECUTION_LABEL[p.executionMode] ?? p.executionMode}</span>}
      actions={<a className="btn btn--ghost btn--sm" href="/review">목록</a>} />
  );
  const player = running || !d.render ? (
    <div className={s.player}><div className={s.mockFrame}><Loading label={running ? `${STATE_LABEL[p.state] ?? p.state} — 새 버전을 만드는 중입니다` : '렌더 없음'} /></div></div>
  ) : <ReviewPlayer key={d.reviewVersion ?? d.render.id} reviewComplete={!!d.completedReview || !!d.approval} render={d.render} durationSec={p.durationSec} src={d.render.playable ? reviewApi.renderUrl(p.id, d.render.id) : undefined} onWatched={() => setWatchedVersion(d.reviewVersion)} fullscreen={mobile} />;

  const reviewActions = (
    <div className="stack">
      <h2 className="section-title">1. 영상 검수</h2>
      <CompleteReviewPanel key={`review:${d.reviewVersion}`} detail={d} watched={watched} mobile={mobile} onDone={() => after('이 버전의 검수를 완료했습니다.')} />
      <RejectPanel detail={d} onDone={() => after('반려했습니다. 보드의 차단 레인에 표시됩니다.')} />
      <h2 className="section-title">2. 게시 승인</h2>
      <ApprovePanel key={`publish:${d.completedReview?.id ?? d.reviewVersion}`} detail={d} mobile={mobile} onDone={async () => { await reload(); }} />
    </div>
  );

  if (mobile) {
    return (
      <div className="stack">
        {header}
        {notice && <Alert tone="success">{notice}</Alert>}
        {rejected && <Alert tone="danger">반려됨: {p.stateReasons.slice(1).join(' ')}</Alert>}
        {player}
        <Timeline scenes={d.scenes} selected={scene} onSelect={setScene} compact />
        <Card><Checklist items={d.checklist.filter((c) => c.status !== 'info')} /></Card>
        {d.explainer && <Card><ExplainerLines e={d.explainer} onSelect={setScene} /></Card>}
        {d.permissions.feedback && !running && <Card><FeedbackPanel detail={d} scene={selected} onDone={() => after('재생성을 요청했습니다. 기존 승인은 무효가 되었습니다.')} compact /></Card>}
        <Card><CaptionEditor detail={d} onSaved={after} /></Card>
        <Card>{reviewActions}</Card>
      </div>
    );
  }

  return (
    <div className="stack">
      {header}
      {notice && <Alert tone="success">{notice}</Alert>}
      {rejected && <Alert tone="danger">반려됨: {p.stateReasons.slice(1).join(' ') || '사유 없음'} — 다시 실행하면 재검증 후 검수 대기로 돌아옵니다.</Alert>}
      {d.hardFails.length > 0 && <Alert tone="danger">하드 실패 {d.hardFails.length}건: {d.hardFails.map((f) => f.code).join(', ')} — 승인할 수 없습니다.</Alert>}
      <div className={s.layout}>
        <Card>
          <h2 className="section-title">원본 · 참조</h2>
          {d.originals.length === 0 && <p className="muted">등록된 원본 없음(생성 전용 장면)</p>}
          <div className={s.originals}>
            {d.originals.map((o) => (
              <figure key={o.assetId} className={s.original}>
                {o.mime.startsWith('image/') ? <img src={reviewApi.assetUrl(p.id, o.assetId)} alt={`원본 ${o.kind}`} /> : <div className={s.mockFrame}>{o.kind}</div>}
                <figcaption className="muted">{o.kind} · {shortHash(o.sha256)}</figcaption>
              </figure>
            ))}
          </div>
          {selected?.original && <p className="muted">장면 {selected.index} 원본: {shortHash(selected.original.sha256)}{selected.composite ? (selected.composite.sourceMatchesOriginal ? ' · 합성 원본 일치' : ' · 합성 원본 불일치') : ''}</p>}
        </Card>
        <Card>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2 className="section-title">결과{d.render ? ` v${d.render.version}` : ''}</h2>
            {d.render?.cause && <Chip>{RENDER_CAUSE_LABEL[d.render.cause] ?? d.render.cause}</Chip>}
          </div>
          {player}
          {d.renders.length > 1 && <p className="muted">이전 버전: {d.renders.slice(1).map((r) => r && `v${r.version}(${RENDER_CAUSE_LABEL[r.cause ?? ''] ?? '—'})`).join(', ')}</p>}
        </Card>
        <Card>
          <h2 className="section-title">체크리스트</h2>
          <Checklist items={d.checklist} />
          {d.claims.length > 0 && <><h3 className="section-title">주장(claim)</h3><ul className={s.checklist}>{d.claims.map((c) => <li key={c.claimId}><Chip tone={c.status === 'APPROVED' ? 'success' : 'danger'}>{c.status === 'APPROVED' ? '승인' : c.status}</Chip> {c.text}</li>)}</ul></>}
          {d.disclosures.length > 0 && <><h3 className="section-title">고지</h3><ul className={s.checklist}>{d.disclosures.map((x) => <li key={x.code}>{x.text}</li>)}</ul></>}
          <h3 className="section-title">캡션</h3>
          <CaptionEditor detail={d} onSaved={after} />
        </Card>
      </div>
      <Card>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 className="section-title">장면 타임라인</h2>
          <span className="muted">🔒 잠금 합성 · g2 = 재생성 1회 · 총 {duration(d.scenes.reduce((a, x) => a + x.durationMs, 0) / 1000)}</span>
        </div>
        <Timeline scenes={d.scenes} selected={scene} onSelect={setScene} />
      </Card>
      {d.explainer && (
        <Card>
          <h2 className="section-title">대사와 출처{d.explainer.factCheckRequired ? ' — 사실 확인 필요' : ''}</h2>
          <ExplainerLines e={d.explainer} onSelect={setScene} />
        </Card>
      )}
      <div className="grid-2">
        <Card>
          {d.permissions.feedback
            ? (running ? <p className="muted">재생성 중에는 새 피드백을 보낼 수 없습니다. 이전 버전은 계속 볼 수 있습니다.</p>
              : <FeedbackPanel detail={d} scene={selected} onDone={() => after('재생성을 요청했습니다. 기존 승인은 무효가 되었고 예약 게시물은 취소되었습니다.')} />)
            : <p className="muted">장면 피드백은 소유자·운영자만 보낼 수 있습니다.</p>}
          {d.feedback.length > 0 && (
            <>
              <h3 className="section-title">피드백 이력</h3>
              <ul className={s.checklist}>
                {d.feedback.slice(0, 8).map((f) => (
                  <li key={f.id}>
                    <Chip tone={f.state === 'DONE' ? 'success' : f.state === 'FAILED' ? 'danger' : 'info'}>{FEEDBACK_STATE[f.state] ?? f.state}</Chip>{' '}
                    장면 {f.sceneIds.map((id) => d.scenes.find((x) => x.sceneId === id)?.index ?? id).join(',')} · “{f.text}” <span className="muted">{kst(f.createdAt)} · 견적 {krw(f.estimateKrw)} · 실제 {krw(f.actualCostKrw)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
        <Card>{reviewActions}</Card>
      </div>
      <div className="tiles">
        <StatTile label="예산 한도" value={krw(d.costs.maxCostKrw)} />
        <StatTile label="예약·사용(원장)" value={krw(d.costs.committedKrw)} />
        <StatTile label="정산" value={krw(d.costs.settledKrw)} />
      </div>
    </div>
  );
}
