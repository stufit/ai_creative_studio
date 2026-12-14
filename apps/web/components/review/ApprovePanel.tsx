'use client';
import { useEffect, useState } from 'react';
import { errorMessage } from '../../lib/api';
import { type ReviewDetail, reviewApi } from '../../lib/api-review';
import { fromKstInput, kst, shortHash } from '../../lib/format';
import { PLATFORM_LABEL, POST_STATE_LABEL, STATE_LABEL } from '../../lib/labels';
import { Alert, Badge, Button, Checkbox, TextArea } from '../ui';
import s from './review.module.css';

const BLOCKER: Record<string, string> = { HARD_FAIL: '하드 실패', NO_RENDER: '렌더 없음' };

/**
 * W08 승인 (§5.8-4) and the mobile approval (P1-WEB-07). Approve is offered only after the render was watched to the
 * end, and never while a hard fail exists (reasons are shown instead). The OWNER's approval also records PUBLIC_PUBLISH.
 */
export function ApprovePanel({ detail, watched, mobile, onDone }: { detail: ReviewDetail; watched: boolean; mobile?: boolean; onDone: () => void }) {
  // Nothing is pre-selected: the approval binds exactly the channels a person ticks (approval binding, ADR-0010).
  const [channels, setChannels] = useState<string[]>([]);
  const [at, setAt] = useState('');
  const [confirmWatched, setConfirmWatched] = useState(false);
  const [grantPublish, setGrantPublish] = useState(true);
  const [factChecked, setFactChecked] = useState(false);
  const needsFactCheck = !!detail.explainer?.factCheckRequired;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (!watched) setConfirmWatched(false); }, [watched]);

  if (!detail.permissions.approve) return <p className="muted">승인은 소유자·운영자만 할 수 있습니다.</p>;
  if (detail.approval) {
    return (
      <div className="stack">
        <Alert tone="success">v{detail.renders.find((r) => r?.id === detail.approval!.renderId)?.version ?? '—'} 승인됨 · {kst(detail.approval.approvedAt)}</Alert>
        {detail.posts.filter((p) => p.state !== 'CANCELED').map((p) => (
          <div key={p.id} className="row"><Badge>{PLATFORM_LABEL[p.platform] ?? p.platform}</Badge>{POST_STATE_LABEL[p.state] ?? p.state}{p.scheduledAtUtc ? ` · ${kst(p.scheduledAtUtc)}` : ''}</div>
        ))}
        <p className="muted">캡션·장면·채널·상품/claim/가격·권리가 바뀌면 이 승인은 자동으로 무효가 됩니다.</p>
      </div>
    );
  }
  // Hard fail: no approve button at all, the reasons instead (mobile and desktop).
  if (detail.hardFails.length) {
    return (
      <Alert tone="danger">
        <span>하드 실패가 있어 승인할 수 없습니다.<br />{detail.hardFails.map((f) => <span key={f.source + f.code} className={s.code}>{f.code}</span>)}</span>
      </Alert>
    );
  }
  if (!detail.approvable.ok) {
    const rejected = detail.project.state === 'FAILED' && detail.project.stateReasons?.[0] === 'REVIEW_REJECTED';
    const label = (b: string) => BLOCKER[b] ?? (b.startsWith('STATE:') ? `상태 ${STATE_LABEL[b.slice(6)] ?? b.slice(6)}` : b);
    return <p className="muted">{rejected ? '반려된 영상이라 승인할 수 없습니다.' : `지금은 승인할 수 없습니다: ${detail.approvable.blockers.map(label).join(', ')}`}</p>;
  }
  const blocked = detail.channels.filter((c) => !c.rightsAllowed);
  const ready = watched && (mobile || confirmWatched) && channels.length > 0 && (!needsFactCheck || factChecked);
  const approve = async () => {
    setBusy(true); setError(null);
    try {
      const iso = fromKstInput(at);
      const api = detail.channels.filter((c) => channels.includes(c.id) && c.publishMode === 'API').map((c) => c.id);
      await reviewApi.approve(detail.project.id, {
        renderId: detail.render!.id, channelIds: channels, scheduleAt: iso ? Object.fromEntries(api.map((c) => [c, iso])) : undefined,
        checklist: { watchedToEnd: watched, ...(needsFactCheck ? { factChecked } : {}) }, grantPublish: detail.permissions.grantPublish ? grantPublish : undefined,
      });
      onDone();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };

  return (
    <div className="stack">
      <div>
        <span className="muted">게시 채널</span>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          {detail.channels.map((c) => (
            <Checkbox key={c.id} checked={channels.includes(c.id)} disabled={!c.rightsAllowed}
              onChange={(e) => setChannels((x) => (e.target.checked ? [...x, c.id] : x.filter((y) => y !== c.id)))}
              hint={c.rightsAllowed ? undefined : `권리 미허용: ${c.blockedBy.map((b) => b.label ?? b.rightsId).join(', ')}`}
              label={`${PLATFORM_LABEL[c.platform] ?? c.platform} ${c.displayName ?? ''}${c.publishMode === 'MANUAL' ? ' (수동)' : ''}`} />
          ))}
        </div>
        {blocked.length > 0 && (
          <Alert tone="warning">
            <span>권리 기록이 허용하지 않는 플랫폼은 승인할 수 없습니다: {[...new Set(blocked.map((c) => PLATFORM_LABEL[c.platform] ?? c.platform))].join(', ')}.
              {' '}설정 › 캐릭터·음성·권리에서 허용 플랫폼을 고친 새 권리 기록을 쓰거나 이 채널을 빼고 승인하세요.</span>
          </Alert>
        )}
      </div>
      <label className="field">
        <span className="field__label">예약 시각 (KST, API 채널) — 비우면 게시 일정에서 지정</span>
        <input className="input" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
      </label>
      {!mobile && (
        <table className={`table ${s.binding}`}>
          <tbody>
            <tr><td className="muted">렌더</td><td>v{detail.render?.version} · sha256 {shortHash(detail.render?.sha256)}</td></tr>
            <tr><td className="muted">캡션</td><td>{detail.project.caption || '—'}</td></tr>
            <tr><td className="muted">고지</td><td>{detail.disclosures.map((d) => d.code).join(', ') || '—'}</td></tr>
          </tbody>
        </table>
      )}
      {!mobile && <Checkbox label="끝까지 재생함" hint={watched ? undefined : '플레이어에서 끝까지 재생하면 선택할 수 있습니다'} disabled={!watched} checked={confirmWatched} onChange={(e) => setConfirmWatched(e.target.checked)} />}
      {needsFactCheck && <Checkbox label="사실 확인함 — 대사를 출처와 대조했습니다" hint="역사·신화 주제는 이 확인 없이 승인할 수 없습니다" checked={factChecked} onChange={(e) => setFactChecked(e.target.checked)} />}
      {detail.permissions.grantPublish && <Checkbox label="공개 발행 허가 포함 (소유자)" checked={grantPublish} onChange={(e) => setGrantPublish(e.target.checked)} />}
      {error && <Alert tone="danger">{error}</Alert>}
      <Button block={mobile} onClick={approve} loading={busy} disabled={!ready}>{at ? '승인하고 예약' : '승인'}</Button>
      {mobile && !watched && <p className="muted">끝까지 재생한 뒤 승인할 수 있습니다.</p>}
      <p className="muted">캡션·장면·채널·상품/claim/가격·권리가 바뀌면 이 승인은 자동으로 무효가 됩니다.</p>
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
