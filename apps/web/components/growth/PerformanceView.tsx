'use client';
import { Fragment, useState } from 'react';
import { errorMessage } from '../../lib/api';
import { type ImportResult, type PerfPost, growthApi } from '../../lib/api-growth';
import { NULL_TEXT, krw, num, pct, relative } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { PLATFORM_SHORT } from '../../lib/labels';
import { useSession } from '../../lib/session-context';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Loading, Modal, PageHeader, Select, StatTile, TextField } from '../ui';
import s from './growth.module.css';

const kstDate = (offsetDays = 0) => new Date(Date.now() + 9 * 3_600_000 - offsetDays * 86_400_000).toISOString().slice(0, 10);
const PERIODS = [{ key: '7', label: '최근 7일' }, { key: '30', label: '최근 30일' }, { key: '90', label: '최근 90일' }];
const OUTCOME_LABEL: Record<string, string> = { NEW: '신규', UNCHANGED: '중복(변동 없음)', REVISED: '수정', CANCELED: '취소', ERROR: '오류' };
const FUNNEL_LABEL: Record<string, string> = { VIEWS: '조회', CLICKS: '클릭', PURCHASES: '구매', CONFIRMED: '확정 주문', CANCELED: '반품·취소' };
/** Ratio only when both sides are known and the denominator is not 0; otherwise unknown (null). */
const ratio = (a: number | null, b: number | null) => (a === null || b === null || b === 0 ? null : a / b);

/** W12 성과 (§5.12, P1-WEB-17). null is always "—" (데이터 없음), never 0. */
export function PerformanceView() {
  const me = useSession();
  const canEdit = me.can('catalog.write');
  const [period, setPeriod] = useState('30');
  const [platform, setPlatform] = useState('');
  const range = { from: kstDate(Number(period) - 1), to: kstDate(0), platform: platform || undefined };
  const summary = useApi((signal) => growthApi.summary(range, signal), [period, platform]);
  const videos = useApi((signal) => growthApi.videos(range, signal), [period, platform]);
  const [metricPost, setMetricPost] = useState<PerfPost | null>(null);
  const reload = async () => { await Promise.all([summary.reload(), videos.reload()]); };

  const k = summary.data?.kpi;
  const f = summary.data?.freshness;
  return (
    <>
      <PageHeader title="성과" description="조회 → 클릭 → 구매 → 확정. 서브ID가 일치한 실적만 영상별로 귀속하고, 나머지는 계정 단위 합계로만 표시합니다." />
      <div className="stack">
        <div className={s.filters}>
          <Select label="기간" value={period} onChange={(e) => setPeriod(e.target.value)}>{PERIODS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</Select>
          <Select label="플랫폼" value={platform} onChange={(e) => setPlatform(e.target.value)}>
            <option value="">전체</option><option value="YOUTUBE">YouTube</option><option value="INSTAGRAM">Instagram</option><option value="TIKTOK">TikTok</option><option value="OTHER">기타</option>
          </Select>
        </div>

        {summary.error && !summary.data && <ErrorState message={summary.error} onRetry={() => void summary.reload()} />}
        {!summary.data && !summary.error && <Loading />}
        {k && (
          <div className="tiles">
            <StatTile label="조회" value={k.views === null ? null : num(k.views)} hint={f?.viewsAt ? `최근 수집 ${relative(f.viewsAt)}` : '수집된 조회수 없음'} />
            <StatTile label="클릭 (랜딩, 최소 집계)" value={k.landingClicks === null ? null : num(k.landingClicks)} hint="1st-party 비콘 · IP·쿠키 없음" />
            <StatTile label="클릭 (파트너스 리포트)" value={k.partnerClicks === null ? null : num(k.partnerClicks)} />
            <StatTile label="CTR" value={k.ctr === null ? null : pct(k.ctr, 2)} hint={k.ctrScope === 'SCOPE_MISMATCH' ? '범위 불일치 또는 데이터 없음' : '같은 영상 범위만 계산'} />
            <StatTile label="구매 (귀속 가능)" value={k.purchases === null ? null : num(k.purchases)} hint={f?.importAt ? `리포트 ${relative(f.importAt)}` : '리포트 미수입'} />
            <StatTile label="수수료 미확정" value={k.pendingKrw === null ? null : krw(k.pendingKrw)} hint="pending" />
            <StatTile label="수수료 확정" value={k.confirmedKrw === null ? null : krw(k.confirmedKrw)} hint="confirmed" tone="success" />
            <StatTile label="취소·반품" value={k.reversedKrw === null ? null : krw(k.reversedKrw)} hint={k.canceled === null ? undefined : `${num(k.canceled)}건`} />
            <StatTile label="공헌이익 (확정 기준)" value={k.contributionKrw === null ? null : krw(k.contributionKrw)} hint={k.variableCostKrw === null ? '변동비 —' : `변동비 ${krw(k.variableCostKrw)} 차감`} />
          </div>
        )}

        {summary.data && (
          <Card>
            <h2 className="section-title">퍼널</h2>
            <Funnel steps={summary.data.funnel} />
            <p className={s.note}>구매·수수료는 서브ID가 있는 영상만 영상별로 귀속됩니다. 기간·범위가 다른 단계는 비율을 계산하지 않습니다. “—” = 데이터 없음(0과 다름).</p>
          </Card>
        )}

        <Card>
          <h2 className="section-title">영상별</h2>
          {videos.error && !videos.data && <ErrorState message={videos.error} onRetry={() => void videos.reload()} />}
          {!videos.data && !videos.error && <Loading />}
          {videos.data && (videos.data.rows.length === 0 ? <EmptyState title="표시할 영상이 없습니다">추적 링크나 게시물이 있는 영상이 여기에 나옵니다.</EmptyState> : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>영상</th><th>플랫폼</th><th className="num">조회 7d</th><th className="num">클릭</th><th className="num">CTR</th><th className="num">구매</th><th className="num">수수료 P / C</th><th className="num">변동비</th><th className="num">공헌이익</th><th>귀속</th></tr></thead>
                <tbody>
                  {videos.data.rows.map((r) => (
                    <Fragment key={r.projectId}>
                      {r.platforms.map((c, i) => (
                        <tr key={c.platform}>
                          {i === 0 && <td rowSpan={r.platforms.length}>{r.title}{r.productName && <div className={`muted ${s.small}`}>{r.productName}</div>}</td>}
                          <td>{PLATFORM_SHORT[c.platform] ?? c.platform}</td>
                          <td className="num">
                            {num(c.views7d)}
                            {canEdit && c.posts.map((p) => <div key={p.id}><Button size="sm" variant="ghost" onClick={() => setMetricPost(p)}>수동 입력</Button></div>)}
                          </td>
                          <td className="num">{num(c.landingClicks)}{c.partnerClicks !== null && <div className={`muted ${s.small}`}>리포트 {num(c.partnerClicks)}</div>}</td>
                          <td className="num">{pct(ratio(c.landingClicks, c.viewsLatest), 2)}</td>
                          <td className="num">{num(c.purchases)}</td>
                          <td className="num">{krw(c.pendingKrw)} / {krw(c.confirmedKrw)}</td>
                          {i === 0 && <td className="num" rowSpan={r.platforms.length}>{krw(r.variableCostKrw)}</td>}
                          {i === 0 && <td className="num" rowSpan={r.platforms.length}>{krw(r.contributionKrw)}</td>}
                          <td>{c.attribution === 'SUBID' ? <Badge tone="success">서브ID</Badge> : <Badge>계정</Badge>}</td>
                        </tr>
                      ))}
                    </Fragment>
                  ))}
                  <tr className={s.totalRow}>
                    <td colSpan={3}>계정 귀속 합계 (서브ID 없음·불일치)</td>
                    <td className="num">{videos.data.accountTotal.partnerClicks === null ? NULL_TEXT : `리포트 ${num(videos.data.accountTotal.partnerClicks)}`}</td>
                    <td className="num">{NULL_TEXT}</td>
                    <td className="num">{num(videos.data.accountTotal.purchases)}</td>
                    <td className="num">{krw(videos.data.accountTotal.pendingKrw)} / {krw(videos.data.accountTotal.confirmedKrw)}</td>
                    <td className="num">{NULL_TEXT}</td><td className="num">{NULL_TEXT}</td><td><Badge>계정</Badge></td>
                  </tr>
                </tbody>
              </table>
            </div>
          ))}
          <p className={s.note}>조회 7d = 게시 후 7일 안에 수집된 마지막 누적 조회수. 공헌이익 = 확정 수수료 − 변동비(실제 정산 비용). 광고비가 없으므로 ROAS는 표시하지 않습니다.</p>
        </Card>

        {canEdit && <ReportUpload onCommitted={reload} />}

        {f && (
          <p className={s.note}>
            데이터 신선도: 조회 {f.viewsAt ? relative(f.viewsAt) : NULL_TEXT} · 랜딩 클릭 {f.landingAt ? relative(f.landingAt) : NULL_TEXT} · 파트너스 {f.partnersAt ? relative(f.partnersAt) : NULL_TEXT}
          </p>
        )}
      </div>
      {metricPost && <MetricModal post={metricPost} onClose={() => setMetricPost(null)} onSaved={async () => { setMetricPost(null); await reload(); }} />}
    </>
  );
}

function Funnel({ steps }: { steps: { step: string; value: number | null }[] }) {
  const max = Math.max(1, ...steps.map((x) => x.value ?? 0));
  return (
    <div className={s.funnel} role="list" aria-label="퍼널">
      {steps.map((x, i) => {
        const prev = i > 0 && x.step !== 'CANCELED' ? steps[i - 1]!.value : null;
        // Steps come from different sources (landing clicks vs Partners orders); a step larger than the one before it
        // proves the scopes differ, so no ratio is shown rather than a meaningless >100% one.
        const raw = i > 0 && x.step !== 'CANCELED' ? ratio(x.value, prev) : null;
        const r = raw !== null && raw <= 1 ? raw : null;
        return (
          <div key={x.step} className={s.step} role="listitem">
            <div className={`${s.bar} ${x.value === null ? s.barNull : ''}`} style={{ height: x.value === null ? 4 : Math.max(4, Math.round((x.value / max) * 120)) }} />
            <div>{FUNNEL_LABEL[x.step] ?? x.step}</div>
            <div className={s.stepValue} title={x.value === null ? '데이터 없음' : undefined}>{num(x.value)}</div>
            {i > 0 && x.step !== 'CANCELED' && <div className="muted">{r === null ? '범위 불일치' : pct(r)}</div>}
          </div>
        );
      })}
    </div>
  );
}

function ReportUpload({ onCommitted }: { onCommitted: () => Promise<void> }) {
  const [csv, setCsv] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [dry, setDry] = useState<ImportResult | null>(null);
  const [done, setDone] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [days, setDays] = useState('7');

  async function pick(file: File | undefined) {
    setDry(null); setDone(null); setErr(null);
    if (!file) return;
    if (file.size > 2_000_000) { setErr('2MB 이하 파일만 올릴 수 있습니다.'); return; }
    setName(file.name);
    const text = await file.text();
    setCsv(text);
    setBusy(true);
    try { setDry(await growthApi.uploadReport(text, true)); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  }
  async function commit() {
    if (!csv) return;
    setBusy(true); setErr(null);
    try { setDone(await growthApi.uploadReport(csv, false)); setDry(null); await onCommitted(); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  }
  async function sync() {
    setBusy(true); setErr(null); setDry(null);
    try { setDone(await growthApi.partnersSync(Number(days))); await onCommitted(); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  }
  const r = dry ?? done;
  return (
    <Card>
      <h2 className="section-title">리포트 업로드 (dry run → commit)</h2>
      <p className={s.note}>파트너스 리포트(주문·취소·수수료 또는 클릭) CSV. 먼저 검사 결과를 보여 주고, 확인 후 반영합니다. 같은 파일을 다시 올리면 중복으로 처리되어 금액이 두 번 더해지지 않습니다. 취소·정정은 기존 기록을 고치지 않고 조정 이벤트로 추가됩니다.</p>
      <div className={s.fileRow}>
        <input type="file" accept=".csv,text/csv" aria-label="리포트 CSV 파일" onChange={(e) => void pick(e.target.files?.[0])} disabled={busy} />
        {name && <span className={s.small}>{name}</span>}
      </div>
      <div className={s.fileRow} style={{ marginTop: 12 }}>
        <Select label="파트너스 API 재동기화" value={days} onChange={(e) => setDays(e.target.value)}>
          <option value="3">최근 3일</option><option value="7">최근 7일</option><option value="30">최근 30일</option>
        </Select>
        <Button variant="secondary" loading={busy} onClick={() => void sync()}>재동기화</Button>
        <span className={s.note}>API가 꺼져 있으면 거절됩니다(계정 검증 전). 개발 중에는 모의 어댑터만 사용합니다.</span>
      </div>
      {err && <div style={{ marginTop: 12 }}><Alert tone="danger">{err}</Alert></div>}
      {r && (
        <div className="stack" style={{ marginTop: 12 }}>
          <Alert tone={r.dryRun ? 'info' : 'success'}>
            {r.dryRun ? '검사 결과 (아직 반영 안 됨)' : '반영 완료'} · 기간 {r.period.from ?? NULL_TEXT} ~ {r.period.to ?? NULL_TEXT} ·
            {' '}신규 {r.counts.new} · 중복 {r.counts.unchanged} · 수정 {r.counts.revised} · 취소 {r.counts.canceled} · 오류 {r.counts.errors} ·
            {' '}서브ID 일치 {r.counts.matched} / 불일치 {r.counts.unmatched} · 추가될 이벤트 {r.appended}건
            {r.kind !== 'click' && <> · 합계 미확정 {krw(r.totals.pendingKrw)} / 확정 {krw(r.totals.confirmedKrw)} / 취소 {krw(r.totals.reversedKrw)}</>}
          </Alert>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>줄</th><th>날짜</th><th>서브ID</th><th>영상 귀속</th><th>상태</th><th className="num">수수료 / 클릭</th><th>결과</th></tr></thead>
              <tbody>
                {r.lines.slice(0, 200).map((l) => (
                  <tr key={`${l.line}-${l.subId}-${l.date}`}>
                    <td>{l.line}</td><td>{l.date || NULL_TEXT}</td><td className={s.mono}>{l.subId ?? NULL_TEXT}</td>
                    <td>{l.outcome === 'ERROR' ? NULL_TEXT : l.matched ? <Badge tone="success">{PLATFORM_SHORT[l.platform ?? ''] ?? '영상'} 일치</Badge> : <Badge tone="warning">계정 단위</Badge>}</td>
                    <td>{l.status ?? NULL_TEXT}</td>
                    <td className="num">{l.kind === 'click' ? num(l.clicks) : krw(l.commissionKrw)}</td>
                    <td>{OUTCOME_LABEL[l.outcome] ?? l.outcome}{l.message && <div className={`muted ${s.small}`}>{l.message}</div>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {r.lines.length > 200 && <p className={s.note}>처음 200줄만 표시합니다.</p>}
          {dry && <div className={s.cardActions}><Button loading={busy} onClick={() => void commit()} disabled={dry.appended === 0}>반영 (commit)</Button><Button variant="ghost" onClick={() => { setDry(null); setCsv(null); setName(''); }}>취소</Button></div>}
        </div>
      )}
    </Card>
  );
}

function MetricModal({ post, onClose, onSaved }: { post: PerfPost; onClose: () => void; onSaved: () => Promise<void> }) {
  const [views, setViews] = useState('');
  const [likes, setLikes] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    setBusy(true); setErr(null);
    try {
      await growthApi.addMetrics(post.id, { views: Number(views), ...(likes !== '' ? { likes: Number(likes) } : {}) });
      await onSaved();
    } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open title="조회수 수동 입력" onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>닫기</Button><Button loading={busy} disabled={views === ''} onClick={() => void save()}>저장</Button></>}>
      <div className="stack">
        {err && <Alert tone="danger">{err}</Alert>}
        <p className={s.small}>{post.url ?? '게시물'} · 현재 {num(post.viewsLatest)}{post.source === 'MANUAL' ? ' (수동)' : ''}</p>
        <TextField label="누적 조회수" inputMode="numeric" value={views} onChange={(e) => setViews(e.target.value.replace(/\D/g, ''))} />
        <TextField label="좋아요 (모르면 비워 두기)" inputMode="numeric" value={likes} onChange={(e) => setLikes(e.target.value.replace(/\D/g, ''))} hint="비워 두면 “—”(데이터 없음)로 남고 0으로 기록되지 않습니다." />
      </div>
    </Modal>
  );
}
