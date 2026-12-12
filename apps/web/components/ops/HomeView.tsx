'use client';
import Link from 'next/link';
import { useState } from 'react';
import { type DashboardSummary, opsApi } from '../../lib/api-ops';
import { errorMessage } from '../../lib/api';
import { krw, kst, relative } from '../../lib/format';
import { usePolling } from '../../lib/hooks';
import { PLATFORM_LABEL, POST_STATE_LABEL, STATE_LABEL, stateTone } from '../../lib/labels';
import { useSession } from '../../lib/session-context';
import { Alert, Badge, Card, Chip, EmptyState, Loading, PageHeader, StatTile } from '../ui';
import s from './ops.module.css';

/** W01 home (§5.1): only today's human work. On API failure a banner and no numbers (never guessed as 0). */
export function HomeView() {
  const me = useSession();
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  usePolling(async (signal) => {
    try { setData(await opsApi.dashboard(signal)); setError(null); } catch (e) { if ((e as Error)?.name !== 'AbortError') setError(errorMessage(e)); }
  }, 30_000);
  const writer = me.can('project.create');
  const actions = writer ? (
    <>
      <Link className="btn btn--primary" href="/new">새 영상</Link>
      <Link className="btn btn--secondary" href="/products/new">상품 등록</Link>
    </>
  ) : undefined;

  if (error && !data) {
    return (
      <>
        <PageHeader title="홈" actions={actions} />
        <Alert tone="danger">요약을 불러오지 못했습니다. 숫자는 표시하지 않습니다. ({error})</Alert>
      </>
    );
  }
  if (!data) return <><PageHeader title="홈" actions={actions} /><Loading /></>;

  const c = data.counts;
  const todo = c.reviewWaiting + c.conceptsWaiting + c.claimCandidates + c.blocked + c.failed + data.attention.length;
  const tile = (href: string, label: string, value: number, tone?: 'warning' | 'danger') => (
    <Link href={href} className={s.tileLink}><StatTile label={label} value={value} tone={value ? tone : undefined} /></Link>
  );

  return (
    <>
      <PageHeader title="홈" description="오늘 해야 할 사람 작업" actions={actions} />
      {error && <Alert tone="warning">최신 정보를 불러오지 못했습니다. 마지막으로 받은 값입니다. ({error})</Alert>}
      <div className="stack">
        <div className="tiles">
          {tile('/review', '검수 대기', c.reviewWaiting, 'warning')}
          {tile('/new', '시안 선택 대기', c.conceptsWaiting, 'warning')}
          {tile('/claims', 'claim 증빙 대기', c.claimCandidates, 'warning')}
          {tile('/board#blocked', '차단', c.blocked, 'danger')}
          {tile('/board#blocked', '실패', c.failed, 'danger')}
          {tile('/notifications', '읽지 않은 알림', c.unreadNotifications)}
        </div>

        {todo === 0 && <EmptyState title="할 일 없음">검수·차단·만료 알림이 없습니다.</EmptyState>}

        <div className={s.grid2}>
          <Card>
            <h2 className="section-title">처리할 항목</h2>
            {data.review.length + data.blocked.length + data.attention.length === 0 ? <p className="muted">없음</p> : (
              <ul className={s.list}>
                {data.review.map((p) => (
                  <li key={p.id} className={s.listItem}>
                    <span className={`${s.grow} ${s.ellipsis}`}><Link href={`/review/${p.id}`}>{p.title ?? '제목 없음'}</Link></span>
                    <Badge tone="warning">검수 대기</Badge>
                  </li>
                ))}
                {data.blocked.map((p) => (
                  <li key={p.id} className={s.listItem}>
                    <span className={`${s.grow} ${s.ellipsis}`}><Link href="/board#blocked">{p.title ?? '제목 없음'}</Link> <span className={`muted ${s.small}`}>{p.stateReasons.join(', ')}</span></span>
                    <Badge tone={stateTone(p.state)}>{STATE_LABEL[p.state] ?? p.state}</Badge>
                  </li>
                ))}
                {data.attention.map((n) => (
                  <li key={n.id} className={s.listItem}>
                    <span className={`${s.grow} ${s.ellipsis}`}>{n.href ? <Link href={n.href}>{n.title}</Link> : n.title}</span>
                    <span className={`muted ${s.small}`}>{relative(n.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <h2 className="section-title">오늘 예약 게시</h2>
            {data.todayPosts.length === 0 ? <p className="muted">오늘 예약된 게시물이 없습니다.</p> : (
              <ul className={s.list}>
                {data.todayPosts.map((p) => (
                  <li key={p.id} className={s.listItem}>
                    <span>{kst(p.scheduledAtUtc, 'time')}</span>
                    <Chip>{PLATFORM_LABEL[p.platform] ?? p.platform}</Chip>
                    <span className={`${s.grow} ${s.ellipsis}`}>{p.title ?? '제목 없음'}</span>
                    <Badge>{POST_STATE_LABEL[p.state] ?? p.state}</Badge>
                  </li>
                ))}
              </ul>
            )}
            <p className={s.small}><Link href="/publish">게시 일정 보기</Link></p>
          </Card>

          <Card>
            <h2 className="section-title">제작 중</h2>
            <dl className="kv">
              <dt>기획</dt><dd>{data.inProduction.PLANNING}</dd>
              <dt>생성 중</dt><dd>{data.inProduction.GENERATING}</dd>
              <dt>검수 대기</dt><dd>{data.inProduction.REVIEW}</dd>
              <dt>승인</dt><dd>{data.inProduction.APPROVED}</dd>
              <dt>예약</dt><dd>{data.inProduction.SCHEDULED}</dd>
              <dt>로컬 GPU</dt>
              <dd>
                {data.gpu.status === 'connected' ? <Badge tone="success">워커 연결됨</Badge> : <Badge tone="danger">워커 끊김</Badge>}
                {' '}실행 {data.gpu.running} · 대기 {data.gpu.queued}
              </dd>
            </dl>
            <p className={s.small}><Link href="/board">제작 보드 보기</Link></p>
          </Card>

          <Card>
            <h2 className="section-title">비용·수수료</h2>
            <dl className="kv">
              <dt>이번 달 예약</dt><dd>{krw(data.costs.committedKrw)}</dd>
              <dt>이번 달 정산</dt><dd>{krw(data.costs.settledKrw)}</dd>
              <dt>월 상한</dt><dd title="상한 설정은 후속(P1-OPS)">{krw(data.costs.monthlyCapKrw)}</dd>
              <dt>7일 확정 수수료</dt><dd title={data.commission7d.confirmedKrw === null ? "리포트 미수입" : undefined}>{krw(data.commission7d.confirmedKrw)}</dd>
              <dt>7일 미확정 수수료</dt><dd title={data.commission7d.pendingKrw === null ? "리포트 미수입" : undefined}>{krw(data.commission7d.pendingKrw)}</dd>
            </dl>
            <p className={s.small}><Link href="/costs">비용 보기</Link></p>
          </Card>
        </div>
      </div>
    </>
  );
}
