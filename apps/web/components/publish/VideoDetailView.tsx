'use client';
import Link from 'next/link';
import { useState } from 'react';
import { type DownloadInfo, type PostView, type VideoDetail, publishApi, publishError } from '../../lib/api-publish';
import { useApi } from '../../lib/hooks';
import { kst, num, shortHash } from '../../lib/format';
import { FORMAT_LABEL, PLATFORM_LABEL, PRODUCT_SOURCE_LABEL, PURPOSE_LABEL, RENDER_CAUSE_LABEL, STATE_LABEL, stateTone } from '../../lib/labels';
import { useSession } from '../../lib/session-context';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Loading, Modal, PageHeader, Select, StatTile, Tabs } from '../ui';
import { KindBadge, ManualLinkModal, PostStateBadge } from './bits';
import s from './publish.module.css';

type Tab = 'overview' | 'versions' | 'posts' | 'product';

/** W03 video detail (docs/PLATFORM_WEB_DESIGN.md §5.3). */
export function VideoDetailView({ id }: { id: string }) {
  const session = useSession();
  const canWrite = session.can('render.approve');
  const { data, error, loading, reload } = useApi((sig) => publishApi.video(id, sig), [id]);
  const [tab, setTab] = useState<Tab>('overview');
  const [dl, setDl] = useState(false);
  const [linkPost, setLinkPost] = useState<PostView | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  if (error && !data) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return loading ? <Loading /> : null;
  const v = data.video;
  const external = v.origin === 'EXTERNAL';
  const archive = async () => {
    setBusy(true); setMsg(null);
    try { await publishApi.updateVideo(id, { archived: !v.archived }); await reload(); } catch (e) { setMsg(publishError(e)); } finally { setBusy(false); }
  };

  return (
    <>
      <p className="muted" style={{ fontSize: 'var(--text-sm)' }}><Link href="/library">← 콘텐츠 라이브러리</Link></p>
      <PageHeader title={v.title}
        description={<span className="row" style={{ gap: 6 }}>
          <Badge tone="primary">{external ? PURPOSE_LABEL.EXTERNAL : PURPOSE_LABEL[v.purpose] ?? v.purpose}</Badge>
          {!external && <Badge>{FORMAT_LABEL[v.format] ?? v.format}</Badge>}
          <Badge tone={stateTone(v.state)}>{STATE_LABEL[v.state] ?? v.state}</Badge>
          {external && <Badge tone="warning">시스템 승인 기록 없음</Badge>}
          {v.archived && <Badge>보관됨</Badge>}
        </span>}
        actions={canWrite && <>
          {!external && <Button variant="secondary" disabled={!data.approval} onClick={() => setDl(true)} title={data.approval ? undefined : '승인된 버전이 없습니다'}>게시용 다운로드</Button>}
          <Button variant="ghost" loading={busy} onClick={archive}>{v.archived ? '보관 해제' : '보관'}</Button>
        </>} />
      {msg && <Alert tone="danger">{msg}</Alert>}

      <Tabs label="영상 상세" value={tab} onChange={setTab} tabs={[
        { key: 'overview', label: '개요' }, { key: 'versions', label: `버전 ${data.renders.length}` }, { key: 'posts', label: `게시물 ${data.posts.length}` }, { key: 'product', label: '상품·출처' },
      ]} />

      <div className="stack" style={{ marginTop: 'var(--space-4)' }}>
        {tab === 'overview' && <Overview d={data} />}
        {tab === 'versions' && <Versions d={data} />}
        {tab === 'posts' && <Posts d={data} canWrite={canWrite} onLink={setLinkPost} />}
        {tab === 'product' && (
          <Card>
            {data.product ? (
              <dl className="kv">
                <dt>상품</dt><dd>{data.product.name}</dd>
                <dt>상품 출처</dt><dd>{PRODUCT_SOURCE_LABEL[data.product.source] ?? data.product.source}</dd>
              </dl>
            ) : <p className="muted">연결된 상품이 없습니다.</p>}
          </Card>
        )}
      </div>

      <DownloadModal open={dl} d={data} onClose={() => setDl(false)} />
      <ManualLinkModal post={linkPost} onClose={() => setLinkPost(null)} onDone={() => { setLinkPost(null); void reload(); }} />
    </>
  );
}

function Overview({ d }: { d: VideoDetail }) {
  const v = d.video;
  const published = d.posts.filter((p) => p.state === 'PUBLISHED').length;
  return (
    <>
      <div className="tiles">
        <StatTile label="최신 버전" value={d.renders[0] ? `v${d.renders[0].version}` : null} />
        <StatTile label="승인 버전" value={d.approval?.renderVersion ? `v${d.approval.renderVersion}` : null} hint={d.approval ? `채널 ${d.approval.channelIds.length}개` : '승인 없음'} />
        <StatTile label="게시물" value={num(published)} hint={`전체 ${d.posts.length}건`} />
        <StatTile label="7일 조회" value={v.views7d === null ? null : num(v.views7d)} hint={v.views7d === null ? '데이터 없음' : undefined} />
      </div>
      <Card>
        <dl className="kv">
          <dt>생성일</dt><dd>{kst(v.createdAt)}</dd>
          {v.external?.url && <><dt>외부 링크</dt><dd><a href={v.external.url} target="_blank" rel="noopener noreferrer">{v.external.url}</a></dd></>}
          {v.external?.note && <><dt>메모</dt><dd>{v.external.note}</dd></>}
          {v.caption && <><dt>캡션</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{v.caption}</dd></>}
          {v.disclosures.length > 0 && <><dt>고지</dt><dd>{v.disclosures.map((x) => <div key={x.code}>{x.text}</div>)}</dd></>}
        </dl>
      </Card>
    </>
  );
}

function Versions({ d }: { d: VideoDetail }) {
  if (!d.renders.length) return <EmptyState title="버전이 없습니다">{d.video.origin === 'EXTERNAL' ? '외부 제작 영상은 시스템 버전이 없습니다.' : '렌더가 끝나면 버전이 생깁니다.'}</EmptyState>;
  const chName = (id: string) => { const c = d.channels.find((x) => x.id === id); return c ? `${PLATFORM_LABEL[c.platform]}${c.displayName ? ` ${c.displayName}` : ''}` : id; };
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>버전</th><th>생성 원인</th><th>렌더 해시</th><th>승인</th><th>생성</th></tr></thead>
        <tbody>
          {d.renders.map((r) => {
            const last = r.approvals[r.approvals.length - 1];
            return (
              <tr key={r.id}>
                <td>v{r.version}{r.current && <span className="muted"> · 현재</span>}{r.mock && <> <Badge>모의</Badge></>}</td>
                <td>{r.cause ? RENDER_CAUSE_LABEL[r.cause] ?? r.cause : '—'}{r.parentVersion !== null && <span className="muted"> (v{r.parentVersion}에서)</span>}</td>
                <td className={s.mono}>{shortHash(r.sha256)}</td>
                <td>
                  {r.approved ? <><Badge tone="success">승인됨</Badge><div className="muted" style={{ fontSize: 'var(--text-xs)' }}>{d.approval!.channelIds.map(chName).join(' · ')}</div></>
                    : last?.revokedAt ? <Badge tone="neutral">무효화 ({last.revokeReason ?? '변경'})</Badge> : <span className="muted">—</span>}
                </td>
                <td>{kst(r.createdAt)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Posts({ d, canWrite, onLink }: { d: VideoDetail; canWrite: boolean; onLink: (p: PostView) => void }) {
  if (!d.posts.length) return <EmptyState title="게시물이 없습니다">승인 후 예약하거나, 수동 플랫폼에 올린 뒤 링크를 등록하세요.</EmptyState>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>플랫폼</th><th>종류</th><th>버전</th><th>상태</th><th>시각(KST)</th><th>링크</th><th className="num">7일 조회</th><th /></tr></thead>
        <tbody>
          {d.posts.map((p) => (
            <tr key={p.id}>
              <td>{PLATFORM_LABEL[p.platform]}{p.channelName && <div className="muted">{p.channelName}</div>}</td>
              <td><KindBadge post={p} /></td>
              <td>{p.renderVersion === null ? '—' : `v${p.renderVersion}`}</td>
              <td><PostStateBadge state={p.state} />{p.stateReason && <div className="muted" style={{ fontSize: 'var(--text-xs)' }}>{p.stateReason}</div>}</td>
              <td title={p.scheduledAtUtc ?? p.publishedAt ?? undefined}>{kst(p.publishedAt ?? p.scheduledAtUtc)}</td>
              <td>{p.url ? <a href={p.url} target="_blank" rel="noopener noreferrer">열기</a> : p.externalPostId ? <span className={s.mono}>{p.externalPostId}</span> : '—'}</td>
              <td className="num" title={p.views7d === null ? '데이터 없음' : undefined}>{num(p.views7d)}</td>
              <td>{canWrite && p.state === 'MANUAL_PENDING' && <Button size="sm" onClick={() => onLink(p)}>링크 등록</Button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Approved version only, and only for a channel in the approval binding (server returns 403 otherwise). */
function DownloadModal({ open, d, onClose }: { open: boolean; d: VideoDetail; onClose: () => void }) {
  const bound = d.approval ? d.channels.filter((c) => d.approval!.channelIds.includes(c.id)) : [];
  const [channelId, setChannelId] = useState('');
  const [info, setInfo] = useState<DownloadInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cid = channelId || bound[0]?.id || '';
  const go = async () => {
    if (!d.approval) return;
    setBusy(true); setErr(null);
    try { setInfo(await publishApi.download(d.video.id, d.approval.renderId, cid)); } catch (e) { setErr(publishError(e)); } finally { setBusy(false); }
  };
  const copy = (t: string) => { void navigator.clipboard?.writeText(t); };
  return (
    <Modal open={open} title="게시용 다운로드" onClose={() => { setInfo(null); onClose(); }}
      footer={<><Button variant="secondary" onClick={onClose}>닫기</Button><Button onClick={go} loading={busy} disabled={!cid}>준비</Button></>}>
      <div className="stack">
        {!d.approval ? <Alert tone="warning">승인된 버전이 없습니다.</Alert> : (
          <>
            <p className="muted">승인된 v{d.approval.renderVersion}만 내려받을 수 있고, 승인에 포함된 채널만 고를 수 있습니다.</p>
            <Select label="게시할 채널" value={cid} onChange={(e) => { setChannelId(e.target.value); setInfo(null); }}>
              {bound.map((c) => <option key={c.id} value={c.id}>{PLATFORM_LABEL[c.platform]} {c.displayName ?? ''}</option>)}
            </Select>
          </>
        )}
        {err && <Alert tone="danger">{err}</Alert>}
        {info && (
          <Card>
            <dl className="kv">
              <dt>파일명</dt><dd className={s.mono}>{info.fileName}</dd>
              <dt>해시</dt><dd className={s.mono}>{shortHash(info.sha256)}</dd>
              <dt>캡션</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{info.caption || '—'} {info.caption && <Button size="sm" variant="ghost" onClick={() => copy(info.caption)}>복사</Button>}</dd>
              <dt>고지</dt><dd>{info.disclosures.map((x) => <div key={x.code}>{x.text}</div>)}{info.disclosures.length > 0 && <Button size="sm" variant="ghost" onClick={() => copy(info.disclosures.map((x) => x.text).join('\n'))}>고지 복사</Button>}</dd>
            </dl>
            {info.mock ? <Alert tone="info">모의 렌더라 실제 파일이 없습니다(개발 환경).</Alert>
              : <a className="btn btn--primary" href={info.uri} download={info.fileName}>파일 내려받기</a>}
          </Card>
        )}
      </div>
    </Modal>
  );
}
