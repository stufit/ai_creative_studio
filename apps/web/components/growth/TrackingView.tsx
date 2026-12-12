'use client';
import { useState } from 'react';
import { errorMessage } from '../../lib/api';
import { type LandingAdmin, type LinkStatus, type TrackingLinkView, growthApi } from '../../lib/api-growth';
import { kst, krw, num } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { PLATFORM_LABEL } from '../../lib/labels';
import { useSession } from '../../lib/session-context';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Loading, Modal, PageHeader, Select, Tabs, TextField, type Tone } from '../ui';
import s from './growth.module.css';

const STATUS_LABEL: Record<LinkStatus, string> = { ACTIVE: '활성', EXPIRED: '판매 종료', DISABLED: '비활성(승인 무효)', SOLD_OUT: '품절' };
const STATUS_TONE: Record<LinkStatus, Tone> = { ACTIVE: 'success', EXPIRED: 'neutral', DISABLED: 'neutral', SOLD_OUT: 'warning' };
const PLACEMENT_LABEL: Record<string, string> = { profile: '프로필 링크·랜딩', desc: '설명란', pin: '고정 댓글' };
const BLOCKER_LABEL: Record<string, string> = {
  LANDING_DISABLED: '랜딩 공개 스위치가 꺼져 있습니다',
  ACTIVITY_URL_MISSING: '파트너스 활동 페이지(사이트) 주소가 등록되지 않았습니다',
  ACTIVITY_REGISTRATION_UNCHECKED: '파트너스에 등록된 것을 사람이 확인한 시각이 없습니다',
};

/** W11 추적 링크·랜딩 (§5.11, P1-WEB-16). */
export function TrackingView() {
  const [tab, setTab] = useState<'links' | 'landing'>('links');
  return (
    <>
      <PageHeader title="추적 링크·랜딩" description="영상 × 플랫폼 × 위치마다 서브ID가 붙은 공식 링크. 승인되면 자동 발급되고, 승인이 무효화되면 비활성됩니다." />
      <Tabs label="추적 링크 보기" value={tab} onChange={setTab} tabs={[{ key: 'links', label: '추적 링크' }, { key: 'landing', label: '랜딩 페이지' }]} />
      <div style={{ marginTop: 16 }}>{tab === 'links' ? <LinksTab /> : <LandingTab />}</div>
    </>
  );
}

function CopyButton({ text, label = '복사' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button size="sm" variant="ghost" aria-label={`${text} ${label}`} onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }}>
      {done ? '복사됨' : label}
    </Button>
  );
}

function LinksTab() {
  const me = useSession();
  const canEdit = me.can('catalog.write');
  const data = useApi((signal) => growthApi.links(signal));
  const [edit, setEdit] = useState<TrackingLinkView | null>(null);
  const [err, setErr] = useState<string | null>(null);

  if (data.error && !data.data) return <ErrorState message={data.error} onRetry={() => void data.reload()} />;
  if (!data.data) return <Loading />;
  const d = data.data;

  async function act(fn: () => Promise<unknown>) {
    setErr(null);
    try { await fn(); await data.reload(); } catch (e) { setErr(errorMessage(e)); }
  }

  return (
    <div className="stack">
      <Alert tone="info">
        서브ID 규칙: <code>{d.subIdRule.pattern}</code> (예: <code>yt_abc12345_desc</code>) · {d.subIdRule.charset} · 최대 {d.subIdRule.maxLength}자.
        {' '}파트너스 API: {d.partners.apiEnabled ? '사용(검증 필요)' : '꺼짐'}{d.partners.adapter === 'mock' ? ' · 개발용 모의 어댑터' : ''}.
        {' '}실제 길이·허용 문자·엔드포인트는 계정 연결 후 공식 가이드로 다시 확인해야 합니다. API가 꺼져 있으면 파트너스 사이트에서 서브ID를 넣어 링크를 만든 뒤 붙여 넣으세요.
      </Alert>
      {!d.subIdAttribution && <Alert tone="warning">서브ID 귀속이 꺼져 있어 새 링크에는 서브ID가 붙지 않습니다(캠페인·계정 단위 귀속만).</Alert>}
      {err && <Alert tone="danger">{err}</Alert>}
      {d.links.length === 0 ? (
        <EmptyState title="발급된 추적 링크가 없습니다">상품이 있는 영상을 승인하면 승인된 채널의 플랫폼마다 링크가 자동으로 발급됩니다.</EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th>영상</th><th>플랫폼</th><th>위치</th><th>서브ID</th><th>공식 링크</th><th>상태</th><th>발급</th><th className="num">클릭(랜딩)</th><th className="num">수수료 P / C</th>{canEdit && <th>작업</th>}</tr>
            </thead>
            <tbody>
              {d.links.map((l) => (
                <tr key={l.id}>
                  <td>{l.projectTitle ?? '—'}{l.productName && <div className={`muted ${s.small}`}>{l.productName}</div>}</td>
                  <td>{PLATFORM_LABEL[l.platform] ?? l.platform}</td>
                  <td>{PLACEMENT_LABEL[l.placement] ?? l.placement}</td>
                  <td>
                    {l.subId ? <span className={s.copy}><span className={s.mono}>{l.subId}</span><CopyButton text={l.subId} /></span> : <span className="muted">없음</span>}
                    {l.subIdIssues.length > 0 && <div className={s.bad}>{l.subIdIssues.join(', ')}</div>}
                  </td>
                  <td>
                    {l.officialUrl ? <span className={s.copy}><span className={s.mono}>{l.officialUrl}</span><CopyButton text={l.officialUrl} /></span> : <Badge tone="warning">입력 필요</Badge>}
                  </td>
                  <td><Badge tone={STATUS_TONE[l.status]}>{STATUS_LABEL[l.status]}</Badge></td>
                  <td className={s.small}>{kst(l.issuedAt)}</td>
                  <td className="num">{num(l.landingClicks)}</td>
                  <td className="num">{krw(l.pendingKrw)} / {krw(l.confirmedKrw)}</td>
                  {canEdit && (
                    <td>
                      <div className={s.cardActions}>
                        <Button size="sm" variant="secondary" onClick={() => setEdit(l)} disabled={l.status === 'DISABLED'}>링크·상태</Button>
                        {l.status !== 'DISABLED' && <Button size="sm" variant="ghost" onClick={() => void act(() => growthApi.deactivate(l.id))}>비활성</Button>}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className={s.note}>클릭은 랜딩 페이지에서 이용자가 카드를 누른 수(쿠키·IP 없이 최소 집계)입니다. 수수료는 파트너스 리포트의 서브ID가 이 링크와 일치할 때만 표시되며, 리포트가 없으면 “—”입니다.</p>
      {edit && <EditLinkModal link={edit} adapter={d.partners.adapter} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await data.reload(); }} />}
    </div>
  );
}

function EditLinkModal({ link, adapter, onClose, onSaved }: { link: TrackingLinkView; adapter: 'mock' | 'coupang' | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [url, setUrl] = useState(link.officialUrl ?? '');
  const [status, setStatus] = useState<LinkStatus>(link.status);
  const [productUrl, setProductUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setErr(null);
    try { await fn(); await onSaved(); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open title="공식 링크·상태" onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>닫기</Button>
      <Button loading={busy} onClick={() => void run(() => growthApi.updateLink(link.id, { officialUrl: url, status }))}>저장</Button>
    </>}>
      <div className="stack">
        {err && <Alert tone="danger">{err}</Alert>}
        <p className={s.small}>서브ID <span className={s.mono}>{link.subId ?? '없음'}</span> — 파트너스에서 링크를 만들 때 이 값을 그대로 넣으세요.</p>
        <TextField label="공식 제휴 링크 (https)" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://link.coupang.com/a/…" hint="이용자가 카드를 눌렀을 때만 이 주소로 이동합니다. 자동 이동·주소 숨김 없음." />
        <Select label="상태" value={status} onChange={(e) => setStatus(e.target.value as LinkStatus)}>
          <option value="ACTIVE">활성</option><option value="SOLD_OUT">품절 (카드: 현재 구매 불가)</option><option value="EXPIRED">판매 종료</option>
        </Select>
        {adapter && link.subId && (
          <Card>
            <h3 className="section-title">파트너스 딥링크로 만들기 {adapter === 'mock' && <Badge tone="info">모의</Badge>}</h3>
            <TextField label="쿠팡 상품 URL" value={productUrl} onChange={(e) => setProductUrl(e.target.value)} placeholder="https://www.coupang.com/vp/products/…" hint="URL은 해석만 하고 상품 페이지를 가져오지 않습니다." />
            <Button variant="secondary" loading={busy} disabled={!productUrl} onClick={() => void run(() => growthApi.deeplink(link.id, productUrl))}>딥링크 생성</Button>
          </Card>
        )}
      </div>
    </Modal>
  );
}

function LandingTab() {
  const me = useSession();
  const owner = me.workspace.role === 'OWNER';
  const data = useApi((signal) => growthApi.landing(signal));
  const [handle, setHandle] = useState<string | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [activityUrl, setActivityUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (data.status === 403) return <Alert tone="info">랜딩 페이지 관리는 소유자·운영자만 할 수 있습니다.</Alert>;
  if (data.error && !data.data) return <ErrorState message={data.error} onRetry={() => void data.reload()} />;
  if (!data.data) return <Loading />;
  const d: LandingAdmin = data.data;

  async function run(fn: () => Promise<unknown>, reload = true) {
    setBusy(true); setErr(null);
    try { const r = await fn(); if (r && typeof r === 'object' && 'cards' in r) data.setData(r as LandingAdmin); else if (reload) await data.reload(); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  }
  const h = handle ?? d.page?.handle ?? '';
  const t = title ?? d.page?.title ?? '추천 상품';
  const a = activityUrl ?? d.activity.url ?? '';
  const move = (i: number, dir: -1 | 1) => {
    const list = [...d.cards];
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j]!, list[i]!];
    void run(() => growthApi.putCards(list.map((c) => ({ projectId: c.projectId, visible: c.visible, hiddenReason: c.hiddenReason ?? undefined }))));
  };

  return (
    <div className="stack">
      {err && <Alert tone="danger">{err}</Alert>}
      <Card>
        <h2 className="section-title">공개 상태 {d.public ? <Badge tone="success">공개</Badge> : <Badge>비공개</Badge>}</h2>
        {d.public ? (
          <p className={s.small}>프로필 링크로 <span className={s.mono}>{d.page?.path}?src=yt</span>처럼 플랫폼 표시를 붙여 쓰세요. 이용자가 카드를 직접 눌러야만 공식 제휴 링크로 이동합니다.</p>
        ) : (
          <>
            <p className={s.small}>랜딩은 파트너스 활동 페이지로 등록된 주소일 때만 공개됩니다(§11-D2). 그 전에는 공개 주소가 “없는 페이지”로 응답하고, 프로필에는 공식 링크를 직접 쓰세요.</p>
            <ul className={s.checklist}>{d.blockers.map((b) => <li key={b} className={s.bad}>{BLOCKER_LABEL[b] ?? b}</li>)}</ul>
          </>
        )}
        <p className={s.note}>플랫폼별 외부 링크 정책 체크리스트는 <a href="/settings/channels">설정 › 채널 연결</a>에 있습니다.</p>
      </Card>

      <Card>
        <h2 className="section-title">페이지</h2>
        <div className="grid-2">
          <TextField label="주소 (handle)" value={h} onChange={(e) => setHandle(e.target.value)} hint="영문 소문자·숫자·하이픈 3~30자. 바꾸면 파트너스 등록 확인을 다시 해야 합니다." />
          <TextField label="제목" value={t} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div style={{ marginTop: 12 }}><Button loading={busy} onClick={() => void run(() => growthApi.putLanding({ handle: h, title: t }))}>{d.page ? '저장' : '랜딩 페이지 만들기'}</Button></div>
        {d.page && <p className={s.note}>게시 버전 {d.page.publishedVersion} · 고지 템플릿 {d.page.disclosureTemplateVersion}</p>}
      </Card>

      <Card>
        <h2 className="section-title">파트너스 활동 페이지 등록 (소유자)</h2>
        <dl className="kv">
          <dt>등록 주소</dt><dd>{d.activity.url ?? '—'}</dd>
          <dt>등록 확인</dt><dd>{d.activity.registeredAt ? kst(d.activity.registeredAt) : '—'}</dd>
          <dt>공개 스위치</dt><dd>{d.activity.enabled ? '켜짐' : '꺼짐'}</dd>
        </dl>
        {owner ? (
          <div className="stack" style={{ marginTop: 12 }}>
            <TextField label="파트너스에 등록한 랜딩 주소" value={a} onChange={(e) => setActivityUrl(e.target.value)} placeholder="https://example.com/l/handle" />
            <div className={s.cardActions}>
              <Button variant="secondary" loading={busy} onClick={() => void run(() => growthApi.putLandingFlags({ partnersActivityUrl: a || null, partnersActivityRegisteredAt: new Date().toISOString() }))} disabled={!a}>
                파트너스 등록을 확인했습니다 (지금 시각 기록)
              </Button>
              <Button variant="ghost" loading={busy} onClick={() => void run(() => growthApi.putLandingFlags({ partnersActivityRegisteredAt: null }))}>등록 확인 취소</Button>
              <Button variant={d.activity.enabled ? 'ghost' : 'primary'} loading={busy} onClick={() => void run(() => growthApi.putLandingFlags({ enabled: !d.activity.enabled }))}>
                {d.activity.enabled ? '공개 끄기' : '공개 켜기'}
              </Button>
            </div>
          </div>
        ) : <p className={s.note}>등록 확인과 공개 스위치는 소유자만 바꿀 수 있습니다.</p>}
      </Card>

      <Card>
        <h2 className="section-title">상품 카드</h2>
        <Alert tone="info">{d.disclosure} — 페이지 상단과 모든 카드에 고지가 표시됩니다.</Alert>
        {!d.page ? <EmptyState title="랜딩 페이지를 먼저 만드세요" /> : d.cards.length === 0 ? (
          <EmptyState title="카드가 없습니다">승인된 영상의 프로필 링크용 추적 링크가 생기면 최신 순으로 카드가 추가됩니다.</EmptyState>
        ) : d.cards.map((c, i) => (
          <div key={c.projectId} className={s.cardRow}>
            <div>
              <strong>{c.title}</strong> {!c.visible && <Badge>숨김</Badge>} {c.available ? <Badge tone="success">링크 연결</Badge> : <Badge tone="warning">{c.unavailableReason}</Badge>}
              <div className={`muted ${s.small}`}>{c.disclosure}</div>
              <div className={s.small}>{c.links.map((l) => `${PLATFORM_LABEL[l.platform] ?? l.platform}: ${l.subId ?? '서브ID 없음'}${l.officialUrl ? '' : ' (링크 입력 필요)'}`).join(' · ')}</div>
            </div>
            <div className={s.cardActions}>
              <Button size="sm" variant="ghost" aria-label="위로" disabled={i === 0 || busy} onClick={() => move(i, -1)}>↑</Button>
              <Button size="sm" variant="ghost" aria-label="아래로" disabled={i === d.cards.length - 1 || busy} onClick={() => move(i, 1)}>↓</Button>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(() => growthApi.putCards(d.cards.map((x) => ({ projectId: x.projectId, visible: x.projectId === c.projectId ? !c.visible : x.visible, hiddenReason: x.hiddenReason ?? undefined }))))}>
                {c.visible ? '숨기기' : '보이기'}
              </Button>
            </div>
          </div>
        ))}
        {d.cards.some((c) => !c.visible) && <p className={s.note}>카드를 숨기면 해당 영상의 CTA(“프로필 링크에서 상품 보기”)와 맞지 않게 됩니다. 게시물 문구를 확인하세요(§11-D3).</p>}
      </Card>
    </div>
  );
}
