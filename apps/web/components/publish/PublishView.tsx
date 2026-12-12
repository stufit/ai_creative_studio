'use client';
import Link from 'next/link';
import { type ReactNode, useMemo, useState } from 'react';
import { type PostTab, type PostView, publishApi, publishError } from '../../lib/api-publish';
import { useApi, useIsMobile } from '../../lib/hooks';
import { fromKstInput, kst, num, toKstInput } from '../../lib/format';
import { PLATFORM_LABEL, PLATFORM_SHORT } from '../../lib/labels';
import { useSession } from '../../lib/session-context';
import { Alert, Button, Card, EmptyState, ErrorState, Loading, Modal, PageHeader, Select, Tabs, TextField } from '../ui';
import { KindBadge, ManualLinkModal, PostStateBadge } from './bits';
import s from './publish.module.css';

type View = 'calendar' | PostTab;
const DAY = 86_400_000;
const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];
/** Monday 00:00 KST of the week containing `d`, as a UTC Date. */
function weekStart(d: Date): Date {
  const k = new Date(d.getTime() + 9 * 3_600_000);
  const dow = (k.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate() - dow) - 9 * 3_600_000);
}
const kstDay = (d: Date) => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
/** Published posts sit at their actual publish time (publish-now / mock publish happen before the scheduled slot). */
const when = (p: PostView) => (p.publishedAt && p.state === 'PUBLISHED' ? p.publishedAt : p.scheduledAtUtc ?? p.publishedAt);
const PROBLEM = ['FAILED', 'PUBLISH_UNKNOWN', 'RECONCILING', 'BLOCKED'];

/** W09 publish schedule and post management (docs/PLATFORM_WEB_DESIGN.md §5.9, §6.4). */
export function PublishView() {
  const session = useSession();
  const canWrite = session.can('render.approve');
  const mobile = useIsMobile();
  const [view, setView] = useState<View>('calendar');
  const [platform, setPlatform] = useState('');
  const [week, setWeek] = useState(() => weekStart(new Date()));
  const range = view === 'calendar' ? { from: week.toISOString(), to: new Date(week.getTime() + 7 * DAY).toISOString() } : {};
  const list = useApi((sig) => publishApi.posts({ ...(view === 'calendar' ? {} : { tab: view }), ...range, platform: platform || undefined }, sig), [view, platform, week.getTime()]);
  const manual = useApi((sig) => publishApi.posts({ tab: 'MANUAL', platform: platform || undefined }, sig), [platform]);
  const problems = useApi((sig) => publishApi.posts({ tab: 'PROBLEM', platform: platform || undefined }, sig), [platform]);
  const reloadAll = () => Promise.all([list.reload(), manual.reload(), problems.reload()]).then(() => undefined);

  const [linkPost, setLinkPost] = useState<PostView | null>(null);
  const [schedPost, setSchedPost] = useState<PostView | null>(null);
  const [reconPost, setReconPost] = useState<PostView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'danger' | 'success' | 'warning'; text: string } | null>(null);
  const adapter = list.data?.adapter ?? manual.data?.adapter;
  const counts = list.data?.counts;

  const act = async (id: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(id); setMsg(null);
    try { await fn(); setMsg({ tone: 'success', text: ok }); await reloadAll(); } catch (e) { setMsg({ tone: 'danger', text: publishError(e) }); } finally { setBusy(null); }
  };
  const actions = (p: PostView) => canWrite && (
    <span className="row" style={{ gap: 6 }}>
      {p.kind === 'API' && p.state === 'SCHEDULED' && <Button size="sm" variant="secondary" onClick={() => setSchedPost(p)}>시각 변경</Button>}
      {p.kind === 'API' && p.state === 'SCHEDULED' && adapter === 'mock' && <Button size="sm" loading={busy === p.id} onClick={() => act(p.id, () => publishApi.publishNow(p.id), '모의 발행이 끝났습니다.')}>지금 발행(모의)</Button>}
      {p.state === 'MANUAL_PENDING' && <Button size="sm" onClick={() => setLinkPost(p)}>링크 등록</Button>}
      {(p.state === 'PUBLISH_UNKNOWN' || p.state === 'RECONCILING') && <Button size="sm" variant="secondary" onClick={() => setReconPost(p)}>플랫폼에서 확인</Button>}
      {['SCHEDULED', 'MANUAL_PENDING', 'BLOCKED'].includes(p.state) && <Button size="sm" variant="ghost" loading={busy === `c${p.id}`} onClick={() => { if (confirm('이 게시물 예약을 취소할까요?')) void act(`c${p.id}`, () => publishApi.cancel(p.id), '취소했습니다.'); }}>취소</Button>}
      {p.state === 'PUBLISHED' && p.kind !== 'API' && <Button size="sm" variant="ghost" onClick={() => { if (confirm('플랫폼에서 내린 게시물로 기록할까요?')) void act(`r${p.id}`, () => publishApi.remove(p.id), '내림으로 기록했습니다.'); }}>내림 기록</Button>}
    </span>
  );

  return (
    <>
      <PageHeader title="게시 일정" description="예약 · 게시 · 실패 · 수동 링크. 시각은 KST(마우스를 올리면 UTC)." />
      {adapter === 'disabled' && <Alert tone="warning">API 게시가 꺼져 있습니다(설정 &gt; 기능 상태). YouTube·Instagram 게시물은 예약 상태로 남고 자동으로 게시되지 않습니다.</Alert>}
      {adapter === 'mock' && <Alert tone="info">모의 게시 어댑터가 켜져 있습니다. “지금 발행(모의)”은 외부로 아무것도 보내지 않고 가짜 게시 ID를 기록합니다.</Alert>}
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}

      <div className="toolbar">
        <Select label="플랫폼" value={platform} onChange={(e) => setPlatform(e.target.value)}>
          <option value="">전체</option>
          {['YOUTUBE', 'INSTAGRAM', 'TIKTOK', 'OTHER'].map((p) => <option key={p} value={p}>{PLATFORM_LABEL[p]}</option>)}
        </Select>
      </div>
      <Tabs label="게시 보기" value={view} onChange={setView} tabs={[
        { key: 'calendar', label: '캘린더' }, { key: 'SCHEDULED', label: `예약 ${counts?.SCHEDULED ?? ''}` }, { key: 'PUBLISHED', label: `게시됨 ${counts?.PUBLISHED ?? ''}` },
        { key: 'PROBLEM', label: `실패·불명 ${counts?.PROBLEM ?? ''}` }, { key: 'MANUAL', label: `수동 대기 ${counts?.MANUAL ?? ''}` }, { key: 'CLOSED', label: '취소·내림' },
      ]} />

      <div className="stack" style={{ marginTop: 'var(--space-4)' }}>
        {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
        {list.loading && !list.data && <Loading />}
        {list.data && view === 'calendar' && (
          <Calendar week={week} posts={list.data.posts} onWeek={setWeek} onPick={(p) => (p.state === 'MANUAL_PENDING' ? setLinkPost(p) : p.kind === 'API' && p.state === 'SCHEDULED' && canWrite ? setSchedPost(p) : undefined)} />
        )}
        {list.data && view !== 'calendar' && (list.data.posts.length === 0 ? <EmptyState title="게시물이 없습니다" /> : mobile ? (
          <div className={s.mobileList}>
            {list.data.posts.map((p) => (
              <div key={p.id} className={s.mobileRow}>
                <div className="row" style={{ justifyContent: 'space-between' }}><Link href={`/library/${p.projectId}`}>{p.projectTitle ?? '—'}</Link><PostStateBadge state={p.state} /></div>
                <div className="muted" style={{ fontSize: 'var(--text-xs)' }}>{PLATFORM_LABEL[p.platform]} · {p.renderVersion ? `v${p.renderVersion}` : '—'} · <span title={when(p) ?? undefined}>{kst(when(p))}</span></div>
                {actions(p)}
              </div>
            ))}
          </div>
        ) : (
          <PostTable posts={list.data.posts} actions={actions} />
        ))}

        {view === 'calendar' && manual.data && manual.data.posts.length > 0 && (
          <Card>
            <h2 className="section-title">수동 게시 대기 {manual.data.posts.length}</h2>
            <div className="stack">
              {manual.data.posts.map((p) => (
                <div key={p.id} className={s.manualCard}>
                  <span><strong>{PLATFORM_SHORT[p.platform]}</strong> {p.projectTitle} v{p.renderVersion ?? '—'} · {PLATFORM_LABEL[p.platform]}에 올릴 차례</span>
                  <span className="row" style={{ gap: 6 }}>
                    <Link className="btn btn--secondary btn--sm" href={`/library/${p.projectId}`}>게시용 다운로드</Link>
                    {canWrite && <Button size="sm" onClick={() => setLinkPost(p)}>링크 등록</Button>}
                  </span>
                </div>
              ))}
            </div>
          </Card>
        )}
        {view === 'calendar' && problems.data && problems.data.posts.length > 0 && (
          <Card>
            <h2 className="section-title">실패·불명 {problems.data.posts.length}</h2>
            <p className="muted" style={{ fontSize: 'var(--text-sm)' }}>자동 재게시는 하지 않습니다. 결과 불명은 플랫폼에서 확인한 뒤 기록하세요.</p>
            <PostTable posts={problems.data.posts} actions={actions} />
          </Card>
        )}
      </div>

      <ManualLinkModal post={linkPost} onClose={() => setLinkPost(null)} onDone={() => { setLinkPost(null); setMsg({ tone: 'success', text: '링크를 등록했습니다.' }); void reloadAll(); }} />
      <ScheduleModal post={schedPost} onClose={() => setSchedPost(null)} onDone={() => { setSchedPost(null); setMsg({ tone: 'success', text: '예약 시각을 바꿨습니다. 게시 직전 검사는 다시 실행됩니다.' }); void reloadAll(); }} />
      <ReconcileModal post={reconPost} onClose={() => setReconPost(null)} onDone={() => { setReconPost(null); void reloadAll(); }} />
    </>
  );
}

function PostTable({ posts, actions }: { posts: PostView[]; actions: (p: PostView) => ReactNode }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>영상</th><th>버전</th><th>플랫폼·채널</th><th>종류</th><th>시각(KST)</th><th>상태</th><th>링크</th><th className="num">7일 조회</th><th /></tr></thead>
        <tbody>
          {posts.map((p) => (
            <tr key={p.id}>
              <td><Link href={`/library/${p.projectId}`}>{p.projectTitle ?? '—'}</Link></td>
              <td>{p.renderVersion === null ? '—' : `v${p.renderVersion}`}</td>
              <td>{PLATFORM_LABEL[p.platform]}{p.channelName && <div className="muted">{p.channelName}</div>}</td>
              <td><KindBadge post={p} /></td>
              <td title={when(p) ? `UTC ${when(p)}` : undefined}>{when(p) ? kst(when(p)) : p.kind === 'API' && p.state === 'SCHEDULED' ? <span className="muted">시각 미정</span> : '—'}</td>
              <td><PostStateBadge state={p.state} />{p.stateReason && <div className="muted" style={{ fontSize: 'var(--text-xs)' }}>{p.stateReason}</div>}</td>
              <td>{p.url ? <a href={p.url} target="_blank" rel="noopener noreferrer">열기</a> : p.externalPostId ? <span className={s.mono}>{p.externalPostId}</span> : '—'}</td>
              <td className="num" title={p.views7d === null ? '데이터 없음' : undefined}>{num(p.views7d)}</td>
              <td>{actions(p)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Calendar({ week, posts, onWeek, onPick }: { week: Date; posts: PostView[]; onWeek: (d: Date) => void; onPick: (p: PostView) => void }) {
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => new Date(week.getTime() + i * DAY)), [week]);
  const today = kstDay(new Date());
  const unscheduled = posts.filter((p) => !when(p) && p.kind === 'API' && p.state === 'SCHEDULED');
  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <Button size="sm" variant="ghost" onClick={() => onWeek(new Date(week.getTime() - 7 * DAY))}>← 지난주</Button>
        <strong>{kst(days[0]!, 'date')} – {kst(days[6]!, 'date')}</strong>
        <Button size="sm" variant="ghost" onClick={() => onWeek(new Date(week.getTime() + 7 * DAY))}>다음 주 →</Button>
      </div>
      <div className={s.cal}>
        {days.map((d) => {
          const key = kstDay(d);
          const items = posts.filter((p) => when(p) && kstDay(new Date(when(p)!)) === key).sort((a, b) => when(a)!.localeCompare(when(b)!));
          return (
            <div key={key} className={`${s.day} ${key === today ? s.dayToday : ''}`}>
              <div className={s.dayHead}>{WEEKDAY[new Date(`${key}T00:00:00Z`).getUTCDay()]} {key.slice(5)}{key === today && ' · 오늘'}</div>
              {items.map((p) => (
                <button key={p.id} type="button" onClick={() => onPick(p)} title={`${PLATFORM_LABEL[p.platform]} · ${p.projectTitle ?? ''} · UTC ${when(p)}`}
                  className={`${s.ev} ${PROBLEM.includes(p.state) ? s.evProblem : s[`ev${p.platform}`]} ${p.state === 'SCHEDULED' ? s.evScheduled : ''}`}>
                  {kst(when(p), 'time')} {PLATFORM_SHORT[p.platform]} {p.projectTitle}{p.renderVersion ? ` v${p.renderVersion}` : ''}{p.state === 'SCHEDULED' ? ' ⏱' : ''}{PROBLEM.includes(p.state) ? ' ⚠' : ''}
                </button>
              ))}
            </div>
          );
        })}
      </div>
      <p className="muted" style={{ fontSize: 'var(--text-xs)' }}>색 = 플랫폼(YouTube 빨강 · Instagram 보라) · 채움 = 게시됨 · 흐림⏱ = 예약 · 점선 = 수동 링크 · 연한 빨강 윤곽⚠ = 실패·불명</p>
      {unscheduled.length > 0 && <Alert tone="warning">시각이 정해지지 않은 예약 {unscheduled.length}건이 있습니다. “예약” 탭에서 시각을 정하세요.</Alert>}
    </>
  );
}

function ScheduleModal({ post, onClose, onDone }: { post: PostView | null; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!post) return null;
  const value = v || toKstInput(post.scheduledAtUtc);
  const submit = async () => {
    const iso = fromKstInput(value);
    if (!iso) return;
    setBusy(true); setErr(null);
    try { await publishApi.reschedule(post.id, iso); setV(''); onDone(); } catch (e) { setErr(publishError(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open title="예약 시각 변경" onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>닫기</Button><Button onClick={submit} loading={busy} disabled={!value}>저장</Button></>}>
      <div className="stack">
        <p>{post.projectTitle} v{post.renderVersion ?? '—'} · {PLATFORM_LABEL[post.platform]}</p>
        <TextField label="예약 시각 (KST)" type="datetime-local" value={value} onChange={(e) => setV(e.target.value)} hint="예약 시각은 승인 바인딩에 포함되지 않아 재승인이 필요 없습니다. 게시 직전 검사는 다시 실행됩니다." />
        {err && <Alert tone="danger">{err}</Alert>}
      </div>
    </Modal>
  );
}

function ReconcileModal({ post, onClose, onDone }: { post: PostView | null; onClose: () => void; onDone: () => void }) {
  const [url, setUrl] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!post) return null;
  const run = async (input: Parameters<typeof publishApi.reconcile>[1]) => {
    setBusy(true); setErr(null);
    try { await publishApi.reconcile(post.id, input); setUrl(''); onDone(); } catch (e) { setErr(publishError(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open title="게시 결과 확인" onClose={onClose} footer={<Button variant="secondary" onClick={onClose}>닫기</Button>}>
      <div className="stack">
        <Alert tone="warning">결과를 알 수 없는 게시물은 자동으로 다시 올리지 않습니다. {PLATFORM_LABEL[post.platform]}에서 직접 확인한 결과를 기록하세요.</Alert>
        {post.state === 'PUBLISH_UNKNOWN' && <Button variant="secondary" loading={busy} onClick={() => run({})}>확인 중으로 표시</Button>}
        <TextField label="게시된 URL (게시됨인 경우)" type="url" value={url} onChange={(e) => setUrl(e.target.value)} />
        <div className="row">
          <Button loading={busy} disabled={!url && !post.externalPostId} onClick={() => run({ outcome: 'PUBLISHED', url: url || undefined })}>게시됨으로 기록</Button>
          <Button variant="danger" loading={busy} onClick={() => run({ outcome: 'FAILED' })}>게시 안 됨으로 기록</Button>
        </div>
        {err && <Alert tone="danger">{err}</Alert>}
      </div>
    </Modal>
  );
}
