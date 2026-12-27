'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../../lib/api';
import { type Board, type BoardCard, type LocalQueue, opsApi } from '../../lib/api-ops';
import { krw, relative } from '../../lib/format';
import { useIsMobile, usePolling } from '../../lib/hooks';
import { BOARD_COLUMNS, EXECUTION_LABEL, PURPOSE_LABEL, STATE_LABEL, stateTone } from '../../lib/labels';
import { useSession } from '../../lib/session-context';
import { Alert, Badge, Button, Card, Chip, EmptyState, ErrorState, Loading, Modal, PageHeader, Select, Tabs } from '../ui';
import { InferenceBadge } from './InferenceBadge';
import s from './ops.module.css';

const gib = (b: number | null | undefined) => (typeof b === 'number' ? `${(b / 2 ** 30).toFixed(1)} GiB` : '—');
const NODE_LABEL: Record<string, string> = { plan: '대본', audio: '음성', generate: '배경·영상', composite: '제품 합성', scene_qa: '장면 검수', render: '렌더' };

const LOCATION_LABEL: Record<BoardCard['location'], string> = { LOCAL: '로컬', CLOUD: '클라우드', HYBRID: '혼합' };
function since(sec: number): string {
  if (sec < 60) return '방금';
  if (sec < 3600) return `${Math.floor(sec / 60)}분`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}시간`;
  return `${Math.floor(sec / 86400)}일`;
}

/** W04 production board (§5.4). No drag between columns: state changes only through server transitions. 5 s polling. */
export function BoardView() {
  const me = useSession();
  const mobile = useIsMobile();
  const [purpose, setPurpose] = useState('');
  const [board, setBoard] = useState<Board | null>(null);
  const [queue, setQueue] = useState<LocalQueue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [tab, setTab] = useState<string>('GENERATING');
  const [cancelTarget, setCancelTarget] = useState<BoardCard | null>(null);
  const [canceling, setCanceling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async (signal?: AbortSignal) => {
    const [b, q] = await Promise.allSettled([opsApi.board(purpose || undefined, signal), opsApi.queue(signal)]);
    if (b.status === 'fulfilled') { setBoard(b.value); setError(null); } else if ((b.reason as Error)?.name !== 'AbortError') setError(errorMessage(b.reason));
    if (q.status === 'fulfilled') { setQueue(q.value); setQueueError(null); } else if ((q.reason as Error)?.name !== 'AbortError') setQueueError(errorMessage(q.reason));
  };
  usePolling(load, 5_000, [purpose]);

  // `/board?highlight=<projectId>` (the wizard lands here after a concept is selected): mark that card, open its column
  // tab on mobile and scroll it into view once. Read from location to avoid a Suspense boundary for useSearchParams.
  const [highlight, setHighlight] = useState<string | null>(null);
  const scrolled = useRef(false);
  useEffect(() => { setHighlight(new URLSearchParams(window.location.search).get('highlight')); }, []);
  useEffect(() => {
    if (!highlight || !board || scrolled.current) return;
    const col = board.columns.find((c) => c.cards.some((x) => x.id === highlight));
    if (!col) return;
    if (mobile) setTab(col.key);
    scrolled.current = true;
    requestAnimationFrame(() => document.getElementById(`board-card-${highlight}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  }, [highlight, board, mobile]);

  const canCancel = me.can('project.run');
  async function doCancel() {
    if (!cancelTarget) return;
    setCanceling(true); setCancelError(null);
    try {
      const r = await opsApi.cancel(cancelTarget.id);
      setNotice(r.state === 'CANCELED' ? `"${r.title ?? '제목 없음'}" 취소됨` : `"${r.title ?? '제목 없음'}" 취소 요청됨 — 현재 단계가 끝나면 멈춥니다.`);
      setCancelTarget(null);
      await load();
    } catch (e) { setCancelError(errorMessage(e)); } finally { setCanceling(false); }
  }

  const header = (
    <PageHeader title="제작 보드" actions={(
      <>
        <InferenceBadge detail />
        <Select label="목적" value={purpose} onChange={(e) => setPurpose(e.target.value)}>
          <option value="">전체</option>
          {['ENTERTAINMENT', 'OWN_PRODUCT', 'AFFILIATE', 'EXTERNAL'].map((p) => <option key={p} value={p}>{PURPOSE_LABEL[p]}</option>)}
        </Select>
        {me.can('project.create') && <Link className="btn btn--primary" href="/new">+ 새 영상</Link>}
      </>
    )} />
  );

  const cardEl = (c: BoardCard) => (
    <article key={c.id} id={`board-card-${c.id}`} className={`${s.card} ${c.id === highlight ? s.cardHighlight : ''}`} aria-label={c.title ?? '제목 없음'} aria-current={c.id === highlight ? 'true' : undefined}>
      <Link className={s.cardTitle} href={`/library/${c.id}`}>{c.title ?? c.topic ?? '제목 없음'}</Link>
      <span className="row" style={{ gap: 4 }}>
        <Chip>{PURPOSE_LABEL[c.purpose] ?? c.purpose}</Chip>
        <Chip title={EXECUTION_LABEL[c.executionMode]}>{LOCATION_LABEL[c.location]}</Chip>
        {c.state !== 'REVIEW_REQUIRED' && <Badge tone={stateTone(c.state)}>{STATE_LABEL[c.state] ?? c.state}</Badge>}
      </span>
      {c.flowKeyframes?.waiting && <span>Flow 이미지 등록 {c.flowKeyframes.registered}/{c.flowKeyframes.total}</span>}
      {!c.flowKeyframes?.waiting && c.progress && c.column === 'GENERATING' && (
        <>
          <span>장면 {c.progress.done}/{c.progress.total} 생성{c.node ? ` · ${c.node}` : ''}</span>
          <div className={s.bar} role="progressbar" aria-valuemin={0} aria-valuemax={c.progress.total} aria-valuenow={c.progress.done}>
            <div className={s.barFill} style={{ width: `${(c.progress.done / c.progress.total) * 100}%` }} />
          </div>
        </>
      )}
      <span className="muted">경과 {since(c.elapsedSec)} · 이 단계 {since(c.inStateSec)}</span>
      <span className="muted" title="예약(실제 사용) / 상한">비용 {krw(c.cost.committedKrw)} / {krw(c.cost.maxCostKrw)}</span>
      <span className={s.cardActions}>
        {c.column === 'REVIEW' && <Link className="btn btn--secondary btn--sm" href={`/review/${c.id}`}>검수 열기</Link>}
        {c.flowKeyframes?.waiting
          ? <Link className="btn btn--secondary btn--sm" href={`/library/${c.id}/keyframes`}>Flow 키프레임 등록</Link>
          : <Link className="btn btn--ghost btn--sm" href={`/library/${c.id}${c.format === 'WHAT_IF' ? '/keyframes' : ''}`}>{c.format === 'WHAT_IF' ? '제작 진행' : '상세'}</Link>}
        {canCancel && c.state !== 'CANCEL_REQUESTED' && !['PUBLISHED', 'PARTIALLY_PUBLISHED', 'PUBLISHING'].includes(c.state) && (
          <Button size="sm" variant="ghost" onClick={() => { setCancelError(null); setCancelTarget(c); }}>취소</Button>
        )}
      </span>
    </article>
  );

  const columns = board ? BOARD_COLUMNS.map((col) => ({ ...col, data: board.columns.find((x) => x.key === col.key) ?? { total: 0, cards: [] } })) : [];
  const queuePanel = (
    <Card className={s.queue}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 className="section-title" style={{ margin: 0 }}>로컬 GPU 큐</h2>
        {queue && (queue.worker.status === 'connected' ? <Badge tone="success">워커 연결됨</Badge> : <Badge tone="danger">워커 끊김</Badge>)}
      </div>
      {queueError && !queue && <Alert tone="danger">큐 정보를 불러오지 못했습니다. ({queueError})</Alert>}
      {!queue && !queueError && <Loading />}
      {queue && (
        <>
          <p className={`muted ${s.small}`}>
            {queue.worker.device ?? '장치 정보 없음'} · 전역 동시성 {queue.worker.concurrency}
            {queue.worker.status === 'connected' && <> · 메모리 압력 {queue.worker.memoryPressure ?? '—'} · 스왑 {gib(queue.worker.swapBytes)}</>}
            {queue.worker.status === 'disconnected' && <> · 마지막 신호 {queue.worker.lastHeartbeatAt ? relative(queue.worker.lastHeartbeatAt) : '없음'}</>}
          </p>
          {queue.running.length === 0 ? <p className={`muted ${s.small}`}>실행 중인 작업 없음</p> : queue.running.map((r) => (
            <div key={r.projectId} className={s.queueRunning} data-testid="gpu-running">
              <strong>실행 중</strong> · {r.nodeKey ? `${NODE_LABEL[r.nodeKey] ?? r.nodeKey} · ` : ''}{r.modelKey}<br />
              <span className="muted">{r.title ?? '제목 없음'}{r.sceneId ? ` · ${r.sceneId}` : ''} · 경과 {r.elapsedSec === null ? '—' : since(r.elapsedSec)}</span><br />
              {r.worker ? (
                <>
                  <span className="muted">워커 {r.worker.state} · {Math.round(r.worker.progress * 100)}%</span>
                  <div className={s.bar} role="progressbar" aria-label="GPU 작업 진행률" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(r.worker.progress * 100)}>
                    <div className={s.barFill} style={{ width: `${Math.round(r.worker.progress * 100)}%` }} />
                  </div>
                </>
              ) : <span className="muted">진행률 정보 없음</span>}
            </div>
          ))}
          <h3 className={s.small} style={{ fontWeight: 700, margin: '8px 0 4px' }}>대기</h3>
          {queue.queued.length === 0 ? <p className={`muted ${s.small}`}>대기 작업 없음</p> : (
            <ol className={s.ol}>{queue.queued.map((q) => <li key={q.projectId}>{q.title ?? '제목 없음'}{q.node ? ` · ${q.node}` : ''}</li>)}</ol>
          )}
          <p className={`muted ${s.small}`}>순서 변경 불가 · 취소는 카드 메뉴에서 요청</p>
        </>
      )}
    </Card>
  );

  return (
    <>
      {header}
      {notice && <Alert tone="info">{notice}</Alert>}
      {error && !board && <ErrorState message={error} onRetry={() => void load()} />}
      {error && board && <Alert tone="warning">최신 상태를 불러오지 못했습니다. 마지막으로 받은 화면입니다. ({error})</Alert>}
      {!board && !error && <Loading />}
      {board && (
        <div className={s.boardLayout}>
          <div>
            {mobile ? (
              <>
                <Tabs label="보드 칸" value={tab} onChange={setTab} tabs={columns.map((c) => ({ key: c.key, label: `${c.label} ${c.data.total}` }))} />
                {(() => {
                  const c = columns.find((x) => x.key === tab)!;
                  return c.data.cards.length ? <div className="stack">{c.data.cards.map(cardEl)}</div> : <EmptyState title={`${c.label} 항목 없음`} />;
                })()}
              </>
            ) : (
              <div className={s.columns}>
                {columns.map((c) => (
                  <section key={c.key} className={s.column} aria-label={c.label}>
                    <div className={s.columnHead}><span>{c.label}</span><span>{c.data.total}</span></div>
                    {c.data.cards.map(cardEl)}
                    {c.key === 'PUBLISHED' && c.data.total > c.data.cards.length && (
                      <Link className={s.small} href="/library">+ {c.data.total - c.data.cards.length}개 (라이브러리에서 보기)</Link>
                    )}
                  </section>
                ))}
              </div>
            )}

            <section id="blocked" className={s.blockedLane} aria-label="차단·실패 레인">
              <h2>차단·실패 레인 ({board.blocked.length})</h2>
              {board.blocked.length === 0 ? <p className="muted">차단되거나 실패한 영상이 없습니다.</p> : board.blocked.map((c) => (
                <div key={c.id} className={s.blockedRow}>
                  <strong className={s.grow}>{c.title ?? c.topic ?? '제목 없음'}</strong>
                  <Badge tone="danger">{c.state}</Badge>
                  <span className="muted">{c.stateReasons.join(', ') || STATE_LABEL[c.state]}</span>
                  <Link className="btn btn--secondary btn--sm" href={`/library/${c.id}${c.format === 'WHAT_IF' ? '/keyframes' : ''}`}>사유 확인</Link>
                  {canCancel && <Button size="sm" variant="ghost" onClick={() => { setCancelError(null); setCancelTarget(c); }}>취소</Button>}
                </div>
              ))}
            </section>
            <span className={s.note}>칸 사이 드래그 없음 — 상태는 서버 전이로만 바뀜</span>
            <span className={s.note}>5초 갱신, 추측 표시 금지</span>
          </div>
          {queuePanel}
        </div>
      )}
      <Modal open={!!cancelTarget} title="제작 취소 요청" onClose={() => setCancelTarget(null)} footer={(
        <>
          <Button variant="secondary" onClick={() => setCancelTarget(null)}>닫기</Button>
          <Button variant="danger" loading={canceling} onClick={() => void doCancel()}>취소 요청</Button>
        </>
      )}>
        <p>&quot;{cancelTarget?.title ?? '제목 없음'}&quot; 제작을 취소합니다.</p>
        <p className="muted">진행 중인 작업이 있으면 &quot;취소 요청됨&quot;으로 표시되고, 현재 단계가 끝난 뒤 멈춥니다. 승인이 있었다면 무효화됩니다.</p>
        {cancelError && <Alert tone="danger">{cancelError}</Alert>}
      </Modal>
    </>
  );
}
