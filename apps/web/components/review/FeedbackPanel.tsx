'use client';
import { useEffect, useState } from 'react';
import { ApiError, errorMessage } from '../../lib/api';
import { type FeedbackPreview, type ReviewDetail, type ReviewScene, reviewApi } from '../../lib/api-review';
import { duration, krw } from '../../lib/format';
import { Alert, Button, Checkbox, Chip } from '../ui';
import s from './review.module.css';

const LOCATION: Record<string, string> = { LOCAL: '로컬', CLOUD: '클라우드' };

/** Rejection text from the API: the rule code, the Korean reason, and how to fix it (HF-01~11). */
function rejection(e: unknown): { rule: string | null; message: string; fix: string | null } {
  if (e instanceof ApiError && (e.status === 422 || e.status === 409 || e.status === 429)) {
    return { rule: e.reason, message: e.message, fix: e.issues.find((i) => i.path === 'text')?.message ?? null };
  }
  return { rule: null, message: errorMessage(e), fix: null };
}

/**
 * W08 장면 피드백 (§5.8-3, §6.3, §7). The reviewer types the text (HF-01: nothing is pre-filled from QA, product or
 * storyboard text), previews cost/impact, then confirms. Nothing changes until the confirm call.
 */
export function FeedbackPanel({ detail, scene, onDone, compact }: { detail: ReviewDetail; scene: ReviewScene | null; onDone: () => void; compact?: boolean }) {
  const [text, setText] = useState('');
  const [adjacent, setAdjacent] = useState<string[]>([]);
  const [preview, setPreview] = useState<FeedbackPreview | null>(null);
  const [error, setError] = useState<ReturnType<typeof rejection> | null>(null);
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState<number | null>(null);
  const max = detail.feedbackRules.maxChars;

  useEffect(() => { setText(''); setAdjacent([]); setPreview(null); setError(null); }, [scene?.sceneId]);
  useEffect(() => { setPreview(null); }, [text, adjacent.join(',')]);
  useEffect(() => {
    if (!preview) { setLeft(null); return; }
    const tick = () => setLeft(Math.max(0, Math.round((new Date(preview.expiresAt).getTime() - Date.now()) / 1000)));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [preview]);

  if (!detail.permissions.feedback) return null;
  if (!scene) return <p className="muted">타임라인에서 고칠 장면을 고르세요.</p>;
  if (scene.locked) return <Alert tone="info">🔒 제품 잠금 합성 장면은 피드백 대상이 아닙니다. 제품 원본 교체는 상품 새 버전 등록으로 하세요.</Alert>;

  const order = detail.scenes;
  const neighbours = order.filter((x) => Math.abs(x.index - scene.index) === 1 && !x.locked);
  const over = text.trim().length > max;

  const runPreview = async () => {
    setBusy(true); setError(null);
    try { setPreview(await reviewApi.previewFeedback(detail.project.id, scene.sceneId, text, adjacent)); } catch (e) { setError(rejection(e)); } finally { setBusy(false); }
  };
  const commit = async () => {
    if (!preview) return;
    setBusy(true); setError(null);
    try { await reviewApi.commitFeedback(detail.project.id, scene.sceneId, preview.token, text); setText(''); setPreview(null); onDone(); } catch (e) { setError(rejection(e)); setPreview(null); } finally { setBusy(false); }
  };

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <b>장면 {scene.index} 피드백</b>
        <Chip>사람 피드백 · HF 규칙</Chip>
      </div>
      <label className="field">
        <span className="visually-hidden">장면 {scene.index}에서 고칠 점</span>
        <textarea className="input" rows={compact ? 2 : 3} value={text} onChange={(e) => setText(e.target.value)} placeholder="예: 책상 위 조명이 바뀌지 않게, 카메라는 고정" aria-invalid={over || undefined} />
        <span className={over ? 'field__error' : 'field__hint'}>
          {text.trim().length}/{max}자 · 장면 길이·순서·대사·음성·자막은 바뀌지 않음 · 오늘 이 장면 {scene.feedbackToday}/{detail.feedbackRules.dailyLimit}회
        </span>
      </label>
      {!compact && neighbours.length > 0 && (
        <div className="row">
          {neighbours.map((n) => (
            <Checkbox key={n.sceneId} label={`인접 장면 ${n.index}도 함께`} checked={adjacent.includes(n.sceneId)}
              onChange={(e) => setAdjacent((a) => (e.target.checked ? [...a, n.sceneId] : a.filter((x) => x !== n.sceneId)))} />
          ))}
        </div>
      )}
      <div className="row">
        <Button variant="secondary" onClick={runPreview} loading={busy && !preview} disabled={!text.trim() || over}>미리보기</Button>
      </div>
      {error && (
        <Alert tone="danger">
          <span>{error.rule && <b>{error.rule} · </b>}{error.message}{error.fix && <><br /><span className="muted">{error.fix}</span></>}</span>
        </Alert>
      )}
      {preview && (
        <div className={s.note}>
          <b>재생성 미리보기</b>
          <div>영향: 장면 {preview.sceneIds.map((id) => order.find((x) => x.sceneId === id)?.index ?? id).join(', ')}만</div>
          <div>
            모델: {[...new Set(preview.steps.map((x) => `${x.modelKey ?? '—'} (${x.location ? LOCATION[x.location] : '—'})`))].join(' · ')}
          </div>
          <div>예상 {krw(preview.estimateKrw)} · 약 {duration(preview.estimateSec)} · 대기 {preview.queueAhead ?? '—'}건 · 남은 예산 {krw(preview.budget.remainingKrw)}</div>
          <div>정책 검사: {preview.policy.map((p) => `${p.rule} ${p.passed ? '✓' : '✕'}`).join(' · ')}</div>
          <div>무효화: 승인 {preview.invalidates.approvals}건 · 예약 게시물 {preview.invalidates.activePosts}건 취소</div>
          <div>재검사: {preview.invalidates.recheck.join(', ')}</div>
          <div className="row" style={{ marginTop: 8 }}>
            <Button onClick={commit} loading={busy} disabled={left === 0}>재생성 요청</Button>
            <span className="muted">{left === 0 ? '미리보기 만료 — 다시 미리보기 하세요' : `미리보기 유효 ${Math.floor((left ?? 0) / 60)}:${String((left ?? 0) % 60).padStart(2, '0')}`}</span>
          </div>
        </div>
      )}
    </div>
  );
}
