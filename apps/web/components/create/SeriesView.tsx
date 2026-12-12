'use client';
import { useState } from 'react';
import { ApiError, errorMessage } from '../../lib/api';
import { type AutomationRule, type CreateOptions, DAY_LABEL, RULE_STATUS_LABEL, type RuleInput, type SupportMatrix, createApi } from '../../lib/api-create';
import { NULL_TEXT, kst, krw } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { EXECUTION_LABEL, FORMAT_LABEL, PLATFORM_LABEL, PURPOSE_LABEL } from '../../lib/labels';
import { useSession } from '../../lib/session-context';
import type { ApiIssue } from '../../lib/types';
import { Alert, Badge, Button, Card, Checkbox, EmptyState, ErrorState, Loading, Modal, PageHeader, TextField } from '../ui';
import { EMPTY_DRAFT, FormatStyleFields, PurposeChoice, type RequestDraft, RunFields, SubjectFields, fromInput, issueFor, toRequest } from './fields';
import s from './create.module.css';

const STATUS_TONE = { ACTIVE: 'success', PAUSED: 'neutral', PENDING_AUTHORIZATION: 'warning' } as const;

/** W13 series & automation rules (§5.13). Rules plan concept drafts only; people select, review and approve. */
export function SeriesView() {
  const me = useSession();
  const canWrite = me.can('project.create');
  const isOwner = me.workspace.role === 'OWNER';
  const data = useApi(async (signal) => {
    const [rules, matrix, options] = await Promise.all([createApi.rules.list(signal), createApi.supportMatrix(signal), createApi.options(signal)]);
    return { rules: rules.rules, matrix, options };
  });
  const [editing, setEditing] = useState<AutomationRule | 'new' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'danger'; text: string; href?: string } | null>(null);

  if (data.loading && !data.data) return <><PageHeader title="시리즈·자동화" /><Loading /></>;
  if (data.error || !data.data) return <><PageHeader title="시리즈·자동화" /><ErrorState message={data.error ?? '불러오지 못했습니다.'} onRetry={data.reload} /></>;
  const { rules, matrix, options } = data.data;

  const act = async (r: AutomationRule, kind: 'run' | 'pause' | 'resume') => {
    setBusy(`${kind}:${r.id}`); setNotice(null);
    try {
      if (kind === 'run') {
        const res = await createApi.rules.run(r.id);
        const g = res.groups[0];
        setNotice({ tone: 'success', text: `시안 ${res.groups.length * 3}개를 만들었습니다. 1개를 골라야 영상이 만들어집니다.`, href: g ? `/new?group=${g.groupId}` : undefined });
      } else await createApi.rules[kind](r.id);
      await data.reload();
    } catch (e) {
      const text = e instanceof ApiError && e.reason === 'DAILY_CAP' ? `오늘 생성 상한(${r.dailyCap}회)에 도달했습니다.`
        : e instanceof ApiError && e.reason === 'MONTHLY_CAP' ? `이번 달 생성 상한(${r.monthlyCap}회)에 도달했습니다.` : errorMessage(e);
      setNotice({ tone: 'danger', text });
    } finally { setBusy(null); }
  };

  return (
    <>
      <PageHeader title="시리즈·자동화" description="규칙은 정해진 요일·시각에 시안 3종만 만듭니다. 시안 선택, 최종 승인, 유료 호출 허가는 사람이 합니다."
        actions={canWrite && <Button onClick={() => setEditing('new')}>새 규칙</Button>} />
      <Card>
        <h2 className="section-title">자동화 경계</h2>
        <ul className={s.boundary}>
          <li><strong>자동:</strong> 시안 생성(로컬) · 선택된 시안의 생성 · 자동 QA · 승인된 영상의 예약 슬롯 배정 · 성과 수집 · 알림</li>
          <li><strong>사람만:</strong> 시안 선택 · 최종 승인 · claim 승인 · 유료 호출 허가 — 승인 전에는 어떤 게시물도 예약되지 않습니다.</li>
        </ul>
      </Card>
      {notice && <Alert tone={notice.tone}>{notice.text}{notice.href && <> <a href={notice.href}>시안 고르기 →</a></>}</Alert>}
      {rules.length === 0 ? (
        <EmptyState title="자동화 규칙이 없습니다" action={canWrite && <Button onClick={() => setEditing('new')}>새 규칙</Button>}>예: 월·수·금 09:00에 댄스 쇼츠 시안 만들기, 하루 1편</EmptyState>
      ) : (
        <div className={s.ruleList}>
          {rules.map((r) => (
            <Card key={r.id} className={s.rule}>
              <div className={s.ruleHead}>
                <h3>{r.name}</h3>
                <Badge tone={STATUS_TONE[r.status]}>{RULE_STATUS_LABEL[r.status]}</Badge>
              </div>
              <dl className="kv">
                <dt>목적·형식</dt><dd>{PURPOSE_LABEL[r.purpose] ?? r.purpose} · {FORMAT_LABEL[r.format] ?? r.format}</dd>
                <dt>주기</dt><dd>{r.schedule.days.map((x) => DAY_LABEL[x]).join('·')} {r.schedule.time} (KST)</dd>
                <dt>상한</dt><dd>오늘 {r.usage ? r.usage.today : NULL_TEXT}/{r.dailyCap}회 · 이번 달 {r.usage ? r.usage.month : NULL_TEXT}/{r.monthlyCap}회</dd>
                <dt>실행·예산</dt><dd>{EXECUTION_LABEL[r.executionMode] ?? r.executionMode} · 편당 {krw(r.perVideoBudgetKrw)}</dd>
                <dt>예약 슬롯</dt><dd>{r.publishSlots.length ? r.publishSlots.map((p) => `${PLATFORM_LABEL[p.platform] ?? p.platform} ${p.time}`).join(', ') : NULL_TEXT} <span className="muted">(승인 후에만)</span></dd>
                <dt>마지막 실행</dt><dd>{r.lastRunAt ? kst(r.lastRunAt) : NULL_TEXT}</dd>
              </dl>
              {r.status === 'PENDING_AUTHORIZATION' && (
                <Alert tone="warning">클라우드(유료) 모델을 쓰는 규칙입니다. 소유자가 확인해야 재개됩니다. 재개해도 허가가 미리 발급되지는 않으며, 영상마다 유료 호출 허가를 따로 요청합니다.</Alert>
              )}
              {canWrite && (
                <div className="row">
                  <Button size="sm" onClick={() => act(r, 'run')} loading={busy === `run:${r.id}`} disabled={r.status !== 'ACTIVE' || (!!r.usage && r.usage.today >= r.dailyCap)}>지금 실행</Button>
                  {r.status === 'ACTIVE' && <Button size="sm" variant="secondary" onClick={() => act(r, 'pause')} loading={busy === `pause:${r.id}`}>일시정지</Button>}
                  {r.status === 'PAUSED' && <Button size="sm" variant="secondary" onClick={() => act(r, 'resume')} loading={busy === `resume:${r.id}`}>재개</Button>}
                  {r.status === 'PENDING_AUTHORIZATION' && isOwner && <Button size="sm" variant="secondary" onClick={() => act(r, 'resume')} loading={busy === `resume:${r.id}`}>확인하고 재개</Button>}
                  <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>편집</Button>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
      {editing && (
        <RuleForm rule={editing === 'new' ? null : editing} matrix={matrix} options={options}
          onClose={() => setEditing(null)} onSaved={async (r) => { setEditing(null); setNotice({ tone: 'success', text: `규칙 "${r.name}"을 저장했습니다.${r.status === 'PENDING_AUTHORIZATION' ? ' 유료 모델 규칙이라 소유자 확인 후 시작됩니다.' : ''}` }); await data.reload(); }} />
      )}
    </>
  );
}

function RuleForm({ rule, matrix, options, onClose, onSaved }: {
  rule: AutomationRule | null; matrix: SupportMatrix; options: CreateOptions; onClose: () => void; onSaved: (r: AutomationRule) => void;
}) {
  const [d, setD] = useState<RequestDraft>(rule ? fromInput({ purpose: rule.purpose, format: rule.format, style: rule.style, executionMode: rule.executionMode, durationSec: rule.durationSec, maxCostKrw: rule.perVideoBudgetKrw, topic: rule.topic }, rule.input) : EMPTY_DRAFT);
  const [name, setName] = useState(rule?.name ?? '');
  const [days, setDays] = useState<number[]>(rule?.schedule.days ?? [1, 3, 5]);
  const [time, setTime] = useState(rule?.schedule.time ?? '09:00');
  const [dailyCap, setDailyCap] = useState(rule?.dailyCap ?? 1);
  const [monthlyCap, setMonthlyCap] = useState(rule?.monthlyCap ?? 30);
  const [channelIds, setChannelIds] = useState<string[]>(rule?.channelIds ?? []);
  const [slots, setSlots] = useState<Record<string, string>>(Object.fromEntries((rule?.publishSlots ?? []).map((p) => [p.platform, p.time])));
  const [issues, setIssues] = useState<ApiIssue[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (p: Partial<RequestDraft>) => { setD((x) => ({ ...x, ...p })); setIssues([]); };
  const platforms = [...new Set(options.channels.filter((c) => channelIds.includes(c.id)).map((c) => c.platform))];

  const save = async () => {
    setSaving(true); setError(null); setIssues([]);
    const req = toRequest(d);
    const body: RuleInput = {
      name, purpose: req.purpose, format: req.format, style: req.style, executionMode: req.executionMode, durationSec: req.durationSec, topic: req.topic, input: req.input,
      perVideoBudgetKrw: req.maxCostKrw, dailyCap, monthlyCap, schedule: { days, time }, channelIds,
      publishSlots: platforms.filter((p) => slots[p]).map((p) => ({ platform: p, time: slots[p]! })),
      ...(rule ? { version: rule.version } : {}),
    };
    try {
      onSaved(rule ? await createApi.rules.update(rule.id, body) : await createApi.rules.create(body));
    } catch (e) {
      if (e instanceof ApiError) setIssues(e.issues);
      setError(e instanceof ApiError && e.reason === 'STALE_VERSION' ? '다른 곳에서 규칙이 바뀌었습니다. 닫고 다시 여세요.' : errorMessage(e));
    } finally { setSaving(false); }
  };

  return (
    <Modal open wide title={rule ? '규칙 편집' : '새 자동화 규칙'} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>취소</Button><Button onClick={save} loading={saving} disabled={!name.trim() || !d.purpose || !d.format || !d.style || !days.length}>저장</Button></>}>
      <div className="stack">
        {error && <Alert tone="danger">{error}</Alert>}
        <TextField label="이름" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} error={issueFor(issues, 'name')} placeholder="주 3회 댄스 쇼츠" />
        <PurposeChoice matrix={matrix} value={d.purpose} onChange={(p) => set({ purpose: p, format: '', productVersionId: '' })} />
        {d.purpose && <FormatStyleFields matrix={matrix} d={d} set={set} issues={issues} />}
        {d.format && <SubjectFields matrix={matrix} options={options} d={d} set={set} issues={issues} />}
        <RunFields matrix={matrix} d={d} set={set} issues={issues} budgetLabel="편당 예산 상한 (원)" />
        <fieldset className={s.fieldset}>
          <legend className="field__label">주기 (KST)</legend>
          <div className="row">
            {DAY_LABEL.map((l, i) => (
              <Checkbox key={l} label={l} checked={days.includes(i)} onChange={(e) => setDays(e.target.checked ? [...days, i].sort() : days.filter((x) => x !== i))} />
            ))}
          </div>
          {issueFor(issues, 'schedule.days') && <span className="field__error" role="alert">요일을 하나 이상 고르세요.</span>}
          <TextField label="시각" type="time" value={time} onChange={(e) => setTime(e.target.value)} error={issueFor(issues, 'schedule.time')} />
        </fieldset>
        <div className="grid-2">
          <TextField label="일일 생성 상한" type="number" min={1} max={10} value={dailyCap} onChange={(e) => setDailyCap(Number(e.target.value))} hint="1–10회 (1회 = 시안 3종)" error={issueFor(issues, 'dailyCap')} />
          <TextField label="월 생성 상한" type="number" min={1} max={300} value={monthlyCap} onChange={(e) => setMonthlyCap(Number(e.target.value))} error={issueFor(issues, 'monthlyCap')} />
        </div>
        <fieldset className={s.fieldset}>
          <legend className="field__label">게시 채널과 예약 슬롯 — 승인된 영상에만 적용</legend>
          {options.channels.length === 0 && <p className={s.hint}>연결된 채널이 없습니다. <a href="/settings/channels">채널 연결</a></p>}
          {options.channels.map((c) => (
            <Checkbox key={c.id} label={`${PLATFORM_LABEL[c.platform] ?? c.platform}${c.displayName ? ` · ${c.displayName}` : ''}`} checked={channelIds.includes(c.id)}
              onChange={(e) => setChannelIds(e.target.checked ? [...channelIds, c.id] : channelIds.filter((x) => x !== c.id))} />
          ))}
          {platforms.map((p) => (
            <TextField key={p} label={`${PLATFORM_LABEL[p] ?? p} 예약 시각`} type="time" value={slots[p] ?? ''} onChange={(e) => setSlots({ ...slots, [p]: e.target.value })} />
          ))}
        </fieldset>
        <p className={s.hint}>규칙은 시안만 만듭니다. 시안 자동 선택은 없으며, 게시물은 사람이 승인한 뒤에만 예약됩니다.</p>
      </div>
    </Modal>
  );
}
