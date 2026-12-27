'use client';
import { DEFAULT_NARRATION_VOICE, koreanNarrationVoice } from '@acs/contracts/src/narration';
import { NarrationVoice } from '../create/NarrationVoice';
import { useState } from 'react';
import { errorMessage } from '../../lib/api';
import { type BriefView, CATEGORY_LABEL, CODE_LABEL, DISMISS_REASONS, SOURCE_LABEL, type InboxImageSource, type TopicAngle, type TopicCategory, type TopicItem, type TopicList, type TopicTab, topicsApi } from '../../lib/api-topics';
import { NULL_TEXT, kst } from '../../lib/format';
import { useApi, usePolling } from '../../lib/hooks';
import { useSession } from '../../lib/session-context';
import { Alert, Badge, Button, Card, Checkbox, Chip, EmptyState, ErrorState, Loading, Modal, PageHeader, Select, Tabs } from '../ui';
import { ClaimSheet } from './ClaimSheet';
import s from './topics.module.css';

const TAB_LABEL: Record<TopicTab, string> = { today: '오늘', hold: '보류', rejected: '제외됨', past: '지난 주제' };
const num = (n: number | null | undefined) => (n === null || n === undefined ? NULL_TEXT : n.toLocaleString('ko-KR'));
const pct = (n: number | null | undefined) => (n === null || n === undefined ? NULL_TEXT : n.toFixed(2));
const codeText = (c: string) => CODE_LABEL[c] ?? c;
const AUTOMATION_ISSUE: Record<string, string> = {
  SOURCES_INSUFFICIENT: '승인한 각도를 설명할 공개 발췌가 부족합니다.',
  TOPIC_MISMATCH: '공개 발췌가 승인한 주제나 질문과 일치하지 않습니다.',
  PASSAGE_MISMATCH: '제안된 발췌를 원문에서 확인하지 못했습니다.',
  MODEL_OUTPUT_INVALID: '로컬 모델이 유효한 주장과 출처 연결을 반환하지 않았습니다.',
  MODEL_UNAVAILABLE: '로컬 모델을 실행할 수 없습니다.',
  DAILY_GENERATION_CAP: '오늘 생성 상한에 도달했습니다.',
  FACT_SOURCES_INSUFFICIENT: '공개 발췌가 비트별 주장을 뒷받침하지 않습니다.',
  BRIEF_INVALID: '자동 브리프가 대본 입력 검사를 통과하지 못했습니다.',
  ABSTRACTED_MANUAL: '주제만 경로는 승인된 일반 주제에 맞는 출처를 직접 확인해야 합니다.',
  GATE: '자동 브리프가 현재 주제 정책을 통과하지 못했습니다.',
};
const automationIssueText = (code: string) => AUTOMATION_ISSUE[code] ??
  (/^(HTTP_|NETWORK$|TIMEOUT$|BAD_RESPONSE$|TOO_LARGE$)/.test(code) ? '공개 출처의 응답을 확인하지 못했습니다.' : '자동 준비 중 문제가 발생했습니다.');

/** W17 topic inbox (docs/PLATFORM_WEB_DESIGN.md §5.16, ADR-0014). */
export function TopicsView() {
  const me = useSession();
  const role = me.workspace.role;
  const canDecide = role === 'OWNER' || role === 'OPERATOR';
  const isOwner = role === 'OWNER';
  const [tab, setTab] = useState<TopicTab>('today');
  const data = useApi((signal) => topicsApi.list(tab, undefined, signal), [tab]);
  const briefs = useApi((signal) => topicsApi.briefs(signal), [tab]);
  const preparing = briefs.data?.briefs.some((b) => b.preparing);
  usePolling(async (signal) => {
    if (preparing) briefs.setData(await topicsApi.briefs(signal));
  }, 5000, [preparing]);
  const [claiming, setClaiming] = useState<{ brief: BriefView; label: string } | null>(null);
  const [approving, setApproving] = useState<{ item: TopicItem; angle: TopicAngle } | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  const header = (d?: TopicList | null) => (
    <PageHeader title="주제 인박스" description={<>
      YouTube, 한국어 위키백과, Google Trends 한국에서 발굴한 쇼츠 주제입니다.
      {d?.lastRuns?.length ? <span> 최근 수집 · {d.lastRuns.map((r) => {
        const count = r.counts.observations ?? r.counts.videos;
        return `${SOURCE_LABEL[r.sourceKey] ?? r.sourceKey} ${num(count)}건${r.errorCode ? ` (${r.errorCode})` : ''}`;
      }).join(' · ')}</span> : null}
    </>} />
  );
  if (data.loading && !data.data) return <>{header()}<Loading /></>;
  if (data.error || !data.data) return <>{header()}<ErrorState message={data.error ?? '불러오지 못했습니다.'} onRetry={data.reload} /></>;
  const d = data.data;
  const capReached = d.approvalsToday >= d.limits.approvals;

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setNotice(null);
    try { await fn(); setNotice({ tone: 'success', text: ok }); await data.reload(); await briefs.reload(); } catch (e) { setNotice({ tone: 'danger', text: errorMessage(e) }); }
  };

  return (
    <>
      {header(d)}
      {!d.formatReady && (
        <Alert tone="warning">
          설명형 쇼츠 형식(<code>{d.formatKey}</code>)이 아직 실행 매트릭스에 없습니다. 지금 승인하면 브리프(topic-brief/v1)와 인계 기록만 저장되고(<strong>형식 준비 중</strong>), 형식이 열리면 그 형식이 브리프를 가져가 제작합니다.
        </Alert>
      )}
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <div className={s.toolbar}>
        <Tabs label="주제 탭" value={tab} onChange={setTab} tabs={(Object.keys(TAB_LABEL) as TopicTab[]).map((k) => ({
          key: k, label: <>{TAB_LABEL[k]}{k === 'today' && <span className={s.count}>{(d.totals.PASS ?? 0) + (d.totals.ABSTRACT_ONLY ?? 0)}</span>}{k === 'hold' && <span className={s.count}>{d.totals.HOLD ?? 0}</span>}{k === 'rejected' && <span className={s.count}>{(d.totals.REJECTED ?? 0) + (d.totals.NOISE ?? 0)}</span>}</>,
        }))} />
        <span className={s.cap}>오늘 승인 {d.approvalsToday}/{d.limits.approvals} · 생성 상한 {d.limits.generations}편 · 정책 {d.policyVersion} · 가중치 {d.weightsVersion}</span>
      </div>

      {tab === 'rejected' ? <RejectedPanel d={d} /> : !d.items?.length ? (
        <EmptyState title={tab === 'today' ? '오늘 게이트를 통과한 후보가 없습니다' : '항목이 없습니다'}>
          {tab === 'today' ? '보류·제외됨 탭에서 판정 결과를 확인할 수 있습니다.' : null}
        </EmptyState>
      ) : (
        <div className={s.list}>
          {d.items.map((it, i) => (
            <TopicCard key={it.id} rank={tab === 'today' ? i + 1 : null} item={it} canDecide={canDecide} isOwner={isOwner} capReached={capReached}
              automationEnabled={briefs.data?.automationEnabled ?? false}
              onPrepare={(b) => run(() => topicsApi.prepare(b.id), '자동 준비 결과를 아래 카드에서 확인할 수 있습니다.')}
              brief={briefs.data?.briefs.find((b) => b.candidateId === it.id) ?? null} onClaim={(b) => setClaiming({ brief: b, label: it.label })}
              onApprove={(angle) => setApproving({ item: it, angle })}
              onDismiss={(reason) => run(() => topicsApi.dismiss(it.id, reason, it.version), '제외했습니다.')}
              onBlock={(value) => run(() => topicsApi.block(it.id, value, 'inbox'), `"${value}"을(를) 차단어에 넣었습니다.`)}
              onClassify={(cat) => run(() => topicsApi.classify(it.id, cat, it.version), '카테고리를 지정했습니다. 각도 생성을 기다립니다.')} />
          ))}
        </div>
      )}

      {approving && (
        <ApproveSheet item={approving.item} angle={approving.angle} formatReady={d.formatReady} isOwner={isOwner} automationEnabled={briefs.data?.automationEnabled ?? false} flowAutomatic={briefs.data?.flowAutomatic ?? false}
          onClose={() => setApproving(null)}
          onDone={async (text) => { setApproving(null); setNotice({ tone: 'success', text }); await data.reload(); await briefs.reload(); }} />
      )}
      {claiming && <ClaimSheet brief={claiming.brief} label={claiming.label} onClose={() => setClaiming(null)} />}
    </>
  );
}

function TopicCard({ rank, item: it, canDecide, isOwner, capReached, brief, automationEnabled, onPrepare, onClaim, onApprove, onDismiss, onBlock, onClassify }: {
  rank: number | null; item: TopicItem; canDecide: boolean; isOwner: boolean; capReached: boolean; brief: BriefView | null; onClaim: (b: BriefView) => void;
  automationEnabled: boolean; onPrepare: (b: BriefView) => Promise<void>;
  onApprove: (a: TopicAngle) => void; onDismiss: (reason: string) => void; onBlock: (value: string) => void; onClassify: (c: TopicCategory) => void;
}) {
  const [reason, setReason] = useState('');
  const [cat, setCat] = useState<TopicCategory | ''>('');
  const [preparing, setPreparing] = useState(false);
  const b = it.scoreBreakdown;
  const open = it.state === 'READY' || it.state === 'ANGLES_PENDING' || it.state === 'NEW';
  const drafts = it.angles.filter((a) => a.state !== 'REJECTED_BY_CHECK');
  const rejected = it.angles.filter((a) => a.state === 'REJECTED_BY_CHECK');
  return (
    <Card className={s.card}>
      <div className={s.head}>
        {rank !== null && <span className={s.rank}>{rank}</span>}
        <h3 className={s.label}>{it.label}</h3>
        {it.category && <Chip tone="info">{CATEGORY_LABEL[it.category]}</Chip>}
        {it.path === 'DIRECT' && <Badge tone="success">직접</Badge>}
        {it.path === 'ABSTRACTED' && <Badge tone="warning">주제만</Badge>}
        {it.state === 'APPROVED' && <Badge tone="primary">승인됨</Badge>}
        {it.state === 'DISMISSED' && <Badge>제외</Badge>}
        {it.state === 'EXPIRED' && <Badge>만료</Badge>}
        <span className={s.score} title="점수(순위용)">{it.score === null ? NULL_TEXT : it.score.toFixed(1)}</span>
      </div>
      {it.gateCodes.length > 0 && <p className={s.codes}>게이트: {it.gateCodes.map(codeText).join(' · ')}</p>}
      {it.path === 'ABSTRACTED' && <p className={s.codes}>계기가 된 이름·채널·작품은 쓰지 않는 일반 주제로만 만들 수 있습니다(소유자 승인).</p>}
      <dl className={s.signals}>
        {it.sourceKeys.includes('YOUTUBE_DATA') && <>
          <dt>YouTube 조회</dt><dd>{num(b.views)}회 · 영상 {num(b.members)}개</dd>
          <dt>시간당 조회</dt><dd>{num(b.medianViewsPerHour)}회/시(중앙값)</dd>
        </>}
        {b.publicMetrics?.wikipedia && <>
          <dt>위키백과 일별 조회</dt><dd>{num(b.publicMetrics.wikipedia.views)}회 · {b.publicMetrics.wikipedia.date} UTC{b.publicMetrics.wikipedia.ratio !== null && <> · 전일 대비 {b.publicMetrics.wikipedia.ratioLowerBound ? '최소 ' : ''}{pct(b.publicMetrics.wikipedia.ratio)}배</>}</dd>
        </>}
        {b.publicMetrics?.google && <>
          <dt>Google 검색량 등급</dt><dd>{num(b.publicMetrics.google.searchesLowerBound)}+ · 시작 {kst(b.publicMetrics.google.startedAt)}{b.publicMetrics.google.ratio !== null && <> · 이전 등급 대비 {pct(b.publicMetrics.google.ratio)}배</>}</dd>
        </>}
        {it.validation && <><dt>YouTube 검증 검색</dt><dd>최근 48시간 쇼츠 {it.validation.results}개 · {num(it.validation.views)}회</dd></>}
      </dl>
      <details className={s.details}>
        <summary>점수 분해</summary>
        <dl className={s.signals}>
          <dt>속도(0.25)</dt><dd>{pct(b.velocity)}</dd><dt>강도(0.15)</dt><dd>{pct(b.strength)}</dd><dt>교차 소스(0.10)</dt><dd>{pct(b.crossSource)} <span className="muted">(소스 {it.sourceKeys.length}개)</span></dd>
          <dt>형식 적합(0.20)</dt><dd>{pct(b.formatFit)}</dd><dt>쇼츠 적합(0.20)</dt><dd>{pct(b.shortability)}</dd><dt>새로움(0.10)</dt><dd>{pct(b.novelty)}</dd><dt>위험(−40)</dt><dd>{pct(b.risk)}</dd>
        </dl>
      </details>
      {it.evidence.length > 0 && (
        <details className={s.details}>
          <summary>주제 발견 신호 {it.evidence.length}건</summary>
          <ul className={s.evidence}>
            {it.evidence.map((e) => {
              const source = SOURCE_LABEL[e.sourceKey] ?? e.sourceKey;
              return <li key={`${e.sourceKey}:${e.url}:${e.title}`}>
                {source} · <a href={e.url} target="_blank" rel="noopener noreferrer nofollow">{e.title ?? source}</a>
                {e.channelTitle && <span className="muted"> · {e.channelTitle}</span>}
                {e.relatedLinks?.length > 0 && <ul className={s.evidence}>
                  {e.relatedLinks.map((link) => <li key={link.url}><a href={link.url} target="_blank" rel="noopener noreferrer nofollow">{link.title}</a></li>)}
                </ul>}
              </li>;
            })}
          </ul>
        </details>
      )}
      {it.forbiddenTerms.length > 0 && <details className={s.details}><summary>금지어 {it.forbiddenTerms.length}개</summary><p className={s.codes}>{it.forbiddenTerms.join(', ')}</p></details>}

      {it.gateState === 'HOLD' ? (
        isOwner && open && (
          <div className={s.actions}>
            <Select label="카테고리 지정" value={cat} onChange={(e) => setCat(e.target.value as TopicCategory)}>
              <option value="">선택</option>
              {(Object.keys(CATEGORY_LABEL) as TopicCategory[]).map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
            </Select>
            <Button size="sm" disabled={!cat} onClick={() => cat && onClassify(cat)}>지정</Button>
          </div>
        )
      ) : it.state === 'ANGLES_PENDING' ? (
        <p className={s.pending}>각도 생성 대기(로컬 모델){b.angleError ? ` · 직전 시도 실패(${b.angleError}), 서버가 대신 만들지 않습니다` : ''}</p>
      ) : (
        <ol className={s.angles}>
          {drafts.map((a) => (
            <li key={a.id} className={s.angle}>
              <div>
                <strong>{a.title}</strong> {a.state === 'SELECTED' && <Badge tone="primary">선택됨</Badge>}
                <p className={s.hook}>“{a.hook}”</p>
                <p className={s.beats}>{a.beats.join(' → ')}</p>
                <p className="muted">{a.format} · {a.durationSec}초 · {a.shortability ?? NULL_TEXT}</p>
              </div>
              {canDecide && it.state === 'READY' && (
                <Button size="sm" disabled={capReached || (it.path === 'ABSTRACTED' && !isOwner)} title={capReached ? '오늘 승인 상한 도달' : undefined} onClick={() => onApprove(a)}>이 각도로 승인</Button>
              )}
            </li>
          ))}
          {rejected.length > 0 && <li className="muted">검사(게이트 2)에서 빠진 각도 {rejected.length}개: {[...new Set(rejected.flatMap((a) => a.checkCodes))].map(codeText).join(', ')}</li>}
        </ol>
      )}

      {brief && (
        <>
        {brief.brief.voiceProfileId && <p className="muted">내레이션 · {koreanNarrationVoice(brief.brief.voiceProfileId)?.label ?? brief.brief.voiceProfileId}</p>}
        {brief.preparing && <p role="status">공개 출처와 대본을 준비하고 있습니다.</p>}
        {brief.automationIssue && <Alert tone="warning">
          자동 준비 보류 · {automationIssueText(brief.automationIssue)} <code>{brief.automationIssue}</code>
          {canDecide && ' 출처와 비트를 직접 입력해 제작할 수 있습니다.'}
        </Alert>}
        <div className={s.actions}>
          {brief.handoffState === 'CONSUMED' && brief.projectId
            ? <span>설명형 프로젝트로 넘어감 · <a href={`/board?highlight=${encodeURIComponent(brief.projectId)}`}>제작 보드에서 보기</a>
              {canDecide && <> · <a href="/new">수동 브리프 작성</a></>}</span>
            : canDecide && !brief.preparing && brief.handoffState === 'READY_FOR_FORMAT' && <>
              {automationEnabled && brief.brief.path === 'DIRECT' && <Button size="sm" variant="secondary" loading={preparing} onClick={async () => {
                setPreparing(true);
                try { await onPrepare(brief); } finally { setPreparing(false); }
              }}>자동 준비 다시 실행</Button>}
              <Button size="sm" onClick={() => onClaim(brief)}>출처 붙여 설명형으로 제작</Button>
            </>}
        </div>
        </>
      )}
      {canDecide && open && (
        <div className={s.actions}>
          <Select label="제외 사유" value={reason} onChange={(e) => setReason(e.target.value)}>
            <option value="">선택</option>
            {DISMISS_REASONS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
          </Select>
          <Button size="sm" variant="secondary" disabled={!reason} onClick={() => onDismiss(reason)}>제외</Button>
          {isOwner && it.keywords[0] && <Button size="sm" variant="ghost" onClick={() => onBlock(it.keywords[0]!)}>"{it.keywords[0]}" 차단</Button>}
        </div>
      )}
      <p className={s.meta}>처음 관측 {kst(it.firstSeenAt)} · 만료 {kst(it.expiresAt)} · {it.sourceKeys.map((key) => SOURCE_LABEL[key] ?? key).join(', ')}</p>
    </Card>
  );
}

function ApproveSheet({ item, angle, formatReady, isOwner, automationEnabled, flowAutomatic, onClose, onDone }: { item: TopicItem; angle: TopicAngle; formatReady: boolean; isOwner: boolean; automationEnabled: boolean; flowAutomatic: boolean; onClose: () => void; onDone: (text: string) => void }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abstracted = item.path === 'ABSTRACTED';
  const [voice, setVoice] = useState<string>(DEFAULT_NARRATION_VOICE);
  const [imageSource, setImageSource] = useState<InboxImageSource>('LOCAL_FLUX');
  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const r = await topicsApi.approve(item.id, angle.id, item.version, confirm, voice, imageSource);
      onDone(r.brief.projectId ? '승인했습니다. 제작 보드에서 대본 검증을 확인할 수 있습니다.'
        : r.brief.preparing ? '승인했습니다. 공개 출처와 대본을 준비하고 있습니다.'
        : r.brief.automationIssue ? '승인했습니다. 자동 준비 보류 사유를 아래 카드에서 확인할 수 있습니다.'
        : '승인했습니다. 브리프를 저장했습니다.');
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open title="이 각도로 승인" onClose={onClose} footer={<>
      <Button variant="secondary" onClick={onClose}>취소</Button>
      <Button loading={busy} disabled={abstracted && (!isOwner || !confirm)} onClick={submit}>승인</Button>
    </>}>
      <dl className="kv">
        <dt>주제</dt><dd>{item.label} · {item.category ? CATEGORY_LABEL[item.category] : NULL_TEXT}</dd>
        <dt>각도</dt><dd><strong>{angle.title}</strong><br />“{angle.hook}”</dd>
        <dt>형식·길이</dt><dd>{angle.format} · {angle.durationSec}초 · 비트 5개</dd>
        <dt>인계</dt><dd>{!formatReady ? '형식 준비 중입니다. 브리프를 저장합니다.' : automationEnabled && !abstracted
          ? '공개 출처 발췌로 대본을 준비하고 검증합니다.' : '브리프를 저장합니다. 출처와 발췌를 입력해 제작을 시작할 수 있습니다.'}</dd>
      </dl>
      <Select label="장면 이미지" value={imageSource} onChange={(e) => setImageSource(e.target.value as InboxImageSource)}>
        <option value="LOCAL_FLUX">로컬 FLUX</option>
        <option value="MANUAL_UPLOAD">Google Flow 원본 등록</option>
        {flowAutomatic && !abstracted && <option value="FLOW_BROWSER">Google Flow 웹 자동 생성 · 0크레딧</option>}
      </Select>
      {imageSource === 'FLOW_BROWSER' && <p>대본 검증이 끝나면 연결된 Orca 프로젝트에서 Nano Banana 3 무료 이미지를 생성합니다.</p>}
      <NarrationVoice value={voice} onChange={setVoice} excerpt={angle.hook} />
      {['HISTORY', 'MYTH_FOLKLORE', 'SCIENCE', 'HERITAGE_PLACE'].includes(item.category ?? '') && <Alert tone="info">사실 확인이 필요한 카테고리입니다. 검수 화면에서 출처 링크로 확인해야 최종 승인할 수 있습니다.</Alert>}
      {abstracted && (
        isOwner
          ? <Checkbox checked={confirm} onChange={(e) => setConfirm(e.target.checked)} label="계기가 된 사람·채널·작품의 이름, 얼굴, 목소리, 로고, 화면을 쓰지 않습니다." hint={`금지어: ${item.forbiddenTerms.slice(0, 8).join(', ')}`} />
          : <Alert tone="warning">"주제만" 경로는 소유자만 승인할 수 있습니다.</Alert>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
    </Modal>
  );
}

function RejectedPanel({ d }: { d: TopicList }) {
  const rows = Object.entries(d.byCode ?? {}).sort((a, b) => b[1] - a[1]);
  const items = (d as unknown as { items: { id: string; label: string; codes: string[]; sourceKeys?: string[] }[] }).items ?? [];
  return (
    <Card>
      <h2 className="section-title">제외 사유별 개수 (오늘, 한 후보가 여러 사유를 가질 수 있음)</h2>
      {rows.length === 0 ? <p className="muted">없음</p> : (
        <table className={s.table}><thead><tr><th>사유</th><th>코드</th><th>개수</th></tr></thead>
          <tbody>{rows.map(([c, n]) => <tr key={c}><td>{codeText(c)}</td><td><code>{c}</code></td><td>{n}</td></tr>)}</tbody></table>
      )}
      <details className={s.details}>
        <summary>제외된 후보 라벨 {items.length}개 (성인 항목은 표시하지 않음)</summary>
        <ul className={s.rejected}>{items.map((x) => <li key={x.id}>{x.label} <span className="muted">({x.codes.map(codeText).join(', ')})</span></li>)}</ul>
      </details>
    </Card>
  );
}
