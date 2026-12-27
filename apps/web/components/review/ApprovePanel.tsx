'use client';
import { useState } from 'react';
import { errorMessage } from '../../lib/api';
import { type ReviewDetail, reviewApi } from '../../lib/api-review';
import { fromKstInput, kst } from '../../lib/format';
import { PLATFORM_LABEL, POST_STATE_LABEL } from '../../lib/labels';
import { Alert, Badge, Button, Checkbox, TextArea } from '../ui';

export function CompleteReviewPanel({ detail, watched, mobile, onDone }: {
  detail: ReviewDetail; watched: boolean; mobile?: boolean; onDone: () => Promise<void>;
}) {
  const [confirmWatched, setConfirmWatched] = useState(false);
  const [factChecked, setFactChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsFactCheck = !!detail.explainer?.factCheckRequired;
  const { render, reviewVersion, completedReview } = detail;
  const ready = watched && (mobile || confirmWatched) && (!needsFactCheck || factChecked);

  if (completedReview) return <Alert tone="success">검수 완료 · {kst(completedReview.completedAt)}</Alert>;
  if (detail.approval) return <p className="muted">기존 게시 승인에 연결된 영상입니다.</p>;
  if (!detail.permissions.approve) return <p className="muted">검수는 소유자·운영자가 완료할 수 있습니다.</p>;
  if (detail.hardFails.length) return <Alert tone="danger">하드 실패를 해결한 뒤 검수를 완료할 수 있습니다.</Alert>;
  if (!detail.approvable.ok || !render || !reviewVersion) return <p className="muted">현재 상태에서는 검수를 완료할 수 없습니다.</p>;

  return (
    <div className="stack">
      <p className="muted">영상과 체크리스트 확인을 기록합니다. 게시 채널과 예약은 다음 단계에서 선택할 수 있습니다.</p>
      {!mobile && <Checkbox label="끝까지 재생함" hint={watched ? undefined : '플레이어에서 끝까지 재생하면 선택할 수 있습니다'} disabled={!watched} checked={confirmWatched} onChange={(e) => setConfirmWatched(e.target.checked)} />}
      {needsFactCheck && <Checkbox label="사실 확인함 — 대사를 출처와 대조했습니다" checked={factChecked} onChange={(e) => setFactChecked(e.target.checked)} />}
      {error && <Alert tone="danger">{error}</Alert>}
      <Button block={mobile} loading={busy} disabled={!ready} onClick={async () => {
        setBusy(true); setError(null);
        try {
          await reviewApi.complete(detail.project.id, { renderId: render.id, reviewVersion, checklist: { watchedToEnd: watched, factChecked } });
          await onDone();
        } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
      }}>검수 완료</Button>
    </div>
  );
}

export function ApprovePanel({ detail, mobile, onDone }: { detail: ReviewDetail; mobile?: boolean; onDone: () => Promise<void> }) {
  const [channels, setChannels] = useState<string[]>([]);
  const [at, setAt] = useState('');
  const [grantPublish, setGrantPublish] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { completedReview, render } = detail;
  const selected = detail.channels.filter((c) => channels.includes(c.id) && c.rightsAllowed);
  const api = selected.filter((c) => c.publishMode === 'API');
  const manual = selected.filter((c) => c.publishMode === 'MANUAL');
  const iso = api.length ? fromKstInput(at) : undefined;

  if (detail.approval) {
    return (
      <div className="stack">
        <Alert tone="success">게시 승인 완료 · {kst(detail.approval.approvedAt)}</Alert>
        <p className="muted">{detail.publishAuthorized ? '공개 게시 허가 완료' : '공개 게시 허가 대기 · API 자동 게시에 필요합니다.'}</p>
        {detail.permissions.grantPublish && !detail.publishAuthorized && ['APPROVED', 'SCHEDULED'].includes(detail.project.state) && (
          <div className="stack">
            <p className="muted">허가하면 승인된 API 채널의 예약 시각에 게시가 실행될 수 있습니다.</p>
            <div><Button variant="secondary" loading={busy} onClick={async () => {
              setBusy(true); setError(null);
              try { await reviewApi.grantPublish(detail.project.id, detail.approval!.id); await onDone(); }
              catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
            }}>공개 게시 허가</Button></div>
          </div>
        )}
        {error && <Alert tone="danger">{error}</Alert>}
        {detail.posts.filter((p) => p.state !== 'CANCELED').map((p) => (
          <div key={p.id} className="row"><Badge>{PLATFORM_LABEL[p.platform] ?? p.platform}</Badge>{POST_STATE_LABEL[p.state] ?? p.state}{p.scheduledAtUtc ? ` · ${kst(p.scheduledAtUtc)}` : ''}</div>
        ))}
      </div>
    );
  }
  if (!completedReview) return <p className="muted">게시 미승인 · 이 버전의 영상 검수를 먼저 완료하세요.</p>;
  if (!detail.permissions.approve) return <p className="muted">게시 미승인 · 소유자·운영자가 승인할 수 있습니다.</p>;
  if (!detail.approvable.ok || !render) return <p className="muted">현재 상태에서는 게시를 승인할 수 없습니다.</p>;

  return (
    <div className="stack">
      <Badge tone="warning">게시 미승인</Badge>
      <div>
        <span className="muted">게시 채널</span>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          {detail.channels.map((c) => (
            <Checkbox key={c.id} checked={selected.includes(c)} disabled={!c.rightsAllowed}
              onChange={(e) => setChannels((ids) => e.target.checked ? [...ids, c.id] : ids.filter((id) => id !== c.id))}
              hint={c.rightsAllowed ? undefined : `권리 미허용: ${c.blockedBy.map((b) => b.label ?? b.rightsId).join(', ')}`}
              label={`${PLATFORM_LABEL[c.platform] ?? c.platform} ${c.displayName ?? ''}${c.publishMode === 'MANUAL' ? ' (수동)' : ''}`} />
          ))}
        </div>
        {!detail.channels.length && <p className="muted">활성화된 게시 채널이 없습니다.</p>}
      </div>
      {api.length > 0 && <label className="field">
        <span className="field__label">예약 시각 (KST, API 채널) · 게시 일정에서 나중에 지정 가능</span>
        <input className="input" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
      </label>}
      {detail.permissions.grantPublish && <Checkbox label="선택한 채널의 공개 게시를 허가합니다" checked={grantPublish} onChange={(e) => setGrantPublish(e.target.checked)} />}
      {api.length > 0 && <p className="muted">
        {iso ? `API 채널 ${api.length}개를 ${kst(iso)}에 예약합니다.` : `API 채널 ${api.length}개를 승인하고 예약 시각은 비워 둡니다.`}
        {' '}{grantPublish ? '게시 실행 시 권리와 채널을 다시 확인합니다.' : 'API 게시 실행에는 소유자의 공개 게시 허가가 필요합니다.'}
      </p>}
      {manual.length > 0 && <p className="muted">수동 채널 {manual.length}개는 직접 업로드한 뒤 게시 링크를 등록합니다.</p>}
      {error && <Alert tone="danger">{error}</Alert>}
      <Button block={mobile} loading={busy} disabled={!selected.length || (api.length > 0 && !!at && !iso)} onClick={async () => {
        setBusy(true); setError(null);
        try {
          await reviewApi.approve(detail.project.id, {
            renderId: render.id, reviewId: completedReview.id, channelIds: selected.map((c) => c.id),
            scheduleAt: iso ? Object.fromEntries(api.map((c) => [c.id, iso])) : undefined,
            grantPublish: detail.permissions.grantPublish && grantPublish,
          });
          await onDone();
        } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
      }}>{iso ? '게시 승인 및 예약' : '게시 승인'}</Button>
    </div>
  );
}

/**
 * W08 반려 (§5.8-5): the reviewer records why the current render is refused; the project leaves review (board: blocked
 * lane). Shown only while the render awaits review and the person may approve.
 */
export function RejectPanel({ detail, onDone }: { detail: ReviewDetail; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!detail.permissions.approve || detail.project.state !== 'REVIEW_REQUIRED' || !detail.render) return null;
  if (!open) return <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>반려…</Button>;
  return (
    <div className="stack">
      <TextArea label="반려 사유" hint="500자 이하. 기록에 남고 보드의 차단 레인에 표시됩니다." maxLength={500} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
      {error && <Alert tone="danger">{error}</Alert>}
      <div className="row">
        <Button variant="danger" size="sm" loading={busy} disabled={!reason.trim()} onClick={async () => {
          setBusy(true); setError(null);
          try { await reviewApi.reject(detail.project.id, detail.render!.id, reason.trim()); onDone(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
        }}>반려하기</Button>
        <Button variant="ghost" size="sm" onClick={() => { setOpen(false); setReason(''); }}>취소</Button>
      </div>
    </div>
  );
}
