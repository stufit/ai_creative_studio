'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { type LibraryItem, type LibraryQuery, publishApi } from '../../lib/api-publish';
import { useApi, useIsMobile } from '../../lib/hooks';
import { kst, num } from '../../lib/format';
import { PLATFORM_LABEL, PURPOSE_LABEL, STATE_LABEL, stateTone } from '../../lib/labels';
import { useSession } from '../../lib/session-context';
import { Badge, Button, Checkbox, EmptyState, ErrorState, Loading, PageHeader, Select } from '../ui';
import { ExternalVideoModal, PlatformChips } from './bits';
import s from './publish.module.css';

const GROUPS: { key: string; label: string }[] = [
  { key: '', label: '전체' }, { key: 'PLANNING', label: '기획' }, { key: 'GENERATING', label: '생성 중' }, { key: 'REVIEW', label: '검수 대기' },
  { key: 'APPROVED', label: '승인' }, { key: 'SCHEDULED', label: '예약' }, { key: 'PUBLISHED', label: '게시' }, { key: 'BLOCKED', label: '차단' }, { key: 'FAILED', label: '실패' },
];
const purposeBadge = (it: LibraryItem) => (it.origin === 'EXTERNAL' ? PURPOSE_LABEL.EXTERNAL : PURPOSE_LABEL[it.purpose] ?? it.purpose);
const views = (v: number | null) => (v === null ? <span title="데이터 없음">조회 —</span> : <>7일 {num(v)}회</>);

/** W02 content library (docs/PLATFORM_WEB_DESIGN.md §5.2): video → versions → posts. */
export function LibraryView() {
  const router = useRouter();
  const session = useSession();
  const mobile = useIsMobile();
  const [q, setQ] = useState<LibraryQuery>({ archived: 'exclude' });
  const [mode, setMode] = useState<'grid' | 'list'>('grid');
  const [ext, setExt] = useState(false);
  const { data, error, loading, reload } = useApi((sig) => publishApi.library(q, sig), [JSON.stringify(q)]);
  const canWrite = session.can('project.create');
  const filtered = !!(q.purpose || q.state || q.platform || q.q || q.noApproval || q.archived !== 'exclude');
  const set = (patch: Partial<LibraryQuery>) => setQ((cur) => ({ ...cur, ...patch }));

  return (
    <>
      <PageHeader title="콘텐츠 라이브러리" description={<>영상 → 버전 → 게시물{data ? ` · ${num(data.total)}편` : ''}</>}
        actions={canWrite && <><Button variant="secondary" onClick={() => setExt(true)}>외부 영상 추가</Button><Link className="btn btn--primary" href="/new">+ 새 영상</Link></>} />

      <div className="toolbar">
        <div className="field"><label className="field__label" htmlFor="lib-q">검색</label>
          <input id="lib-q" className="input" placeholder="제목" value={q.q ?? ''} onChange={(e) => set({ q: e.target.value })} /></div>
        <Select label="플랫폼" value={q.platform ?? ''} onChange={(e) => set({ platform: e.target.value || undefined })}>
          <option value="">전체</option>
          {['YOUTUBE', 'INSTAGRAM', 'TIKTOK', 'OTHER'].map((p) => <option key={p} value={p}>{PLATFORM_LABEL[p]}</option>)}
          <option value="NONE">미게시</option>
        </Select>
        <Select label="목적" value={q.purpose ?? ''} onChange={(e) => set({ purpose: e.target.value || undefined })}>
          <option value="">전체</option>
          {['ENTERTAINMENT', 'OWN_PRODUCT', 'AFFILIATE', 'EXTERNAL'].map((p) => <option key={p} value={p}>{PURPOSE_LABEL[p]}</option>)}
        </Select>
        <Select label="보관" value={q.archived ?? 'exclude'} onChange={(e) => set({ archived: e.target.value as LibraryQuery['archived'] })}>
          <option value="exclude">보관 제외</option><option value="include">모두</option><option value="only">보관만</option>
        </Select>
        <Checkbox label="승인 기록 없음(외부)만" checked={!!q.noApproval} onChange={(e) => set({ noApproval: e.target.checked || undefined })} />
      </div>

      <div className={s.toolbarWrap}>
        <div className={s.counts} role="group" aria-label="상태">
          {GROUPS.map((g) => {
            const n = g.key ? data?.counts[g.key] : data?.counts.ALL;
            if (g.key && !n) return null;
            return <button key={g.key || 'all'} type="button" className={s.countBtn} aria-pressed={(q.state ?? '') === g.key} onClick={() => set({ state: g.key || undefined })}>{g.label} {n ?? ''}</button>;
          })}
        </div>
        {!mobile && (
          <div className={s.counts} role="group" aria-label="보기">
            <button type="button" className={s.countBtn} aria-pressed={mode === 'grid'} onClick={() => setMode('grid')}>카드</button>
            <button type="button" className={s.countBtn} aria-pressed={mode === 'list'} onClick={() => setMode('list')}>표</button>
          </div>
        )}
      </div>

      {error && <ErrorState message={error} onRetry={reload} />}
      {loading && !data && <Loading />}
      {data && data.items.length === 0 && (filtered
        ? <EmptyState title="조건에 맞는 영상이 없습니다" action={<Button variant="secondary" onClick={() => setQ({ archived: 'exclude' })}>필터 초기화</Button>} />
        : <EmptyState title="첫 영상을 만들어 보세요" action={canWrite && <Link className="btn btn--primary" href="/new">새 영상</Link>} />)}

      {data && data.items.length > 0 && (mode === 'grid' || mobile ? (
        <div className={s.grid}>
          {data.items.map((it) => (
            <Link key={it.id} href={`/library/${it.id}`} className={`${s.card} ${it.archived ? s.cardArchived : ''}`}>
              <div className={s.poster}>
                {it.thumbnailUrl ? <img src={it.thumbnailUrl} alt="" referrerPolicy="no-referrer" /> : <span>9:16</span>}
                <span className={s.posterBadge}><Badge tone={it.origin === 'EXTERNAL' ? 'warning' : stateTone(it.state)}>{it.origin === 'EXTERNAL' ? '외부 제작' : STATE_LABEL[it.state] ?? it.state}</Badge></span>
              </div>
              <span className={s.title}>{it.title}</span>
              <span className={s.meta}>
                <Badge tone="primary">{purposeBadge(it)}</Badge>
                {it.latestVersion !== null && <span>v{it.latestVersion}</span>}
                {it.origin === 'EXTERNAL' && <span>승인 기록 없음</span>}
                {it.archived && <span>보관됨</span>}
              </span>
              <span className={s.foot}><PlatformChips items={it.platforms} /><span>{views(it.views7d)}</span></span>
            </Link>
          ))}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>제목</th><th>목적</th><th>상태</th><th>최신 버전</th><th>게시</th><th className="num">7일 조회</th><th>생성일</th></tr></thead>
            <tbody>
              {data.items.map((it) => (
                <tr key={it.id} onClick={() => router.push(`/library/${it.id}`)} style={{ cursor: 'pointer' }}>
                  <td><Link href={`/library/${it.id}`}>{it.title}</Link>{it.archived && <span className="muted"> · 보관됨</span>}</td>
                  <td><Badge tone="primary">{purposeBadge(it)}</Badge></td>
                  <td><Badge tone={stateTone(it.state)}>{STATE_LABEL[it.state] ?? it.state}</Badge></td>
                  <td>{it.latestVersion === null ? '—' : `v${it.latestVersion}`}{it.approvedVersion !== null && <span className="muted"> (승인 v{it.approvedVersion})</span>}</td>
                  <td><PlatformChips items={it.platforms} /></td>
                  <td className="num" title={it.views7d === null ? '데이터 없음' : undefined}>{num(it.views7d)}</td>
                  <td>{kst(it.createdAt, 'date')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      <p className="muted" style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-xs)' }}>플랫폼 표시: 채움 = 게시됨 · 윤곽 = 예약 · 빨강 = 실패 · 점선 = 수동 링크. 조회 데이터가 없으면 “—”(0과 다름).</p>
      <ExternalVideoModal open={ext} onClose={() => setExt(false)} onDone={(id) => { setExt(false); router.push(`/library/${id}`); }} />
    </>
  );
}
