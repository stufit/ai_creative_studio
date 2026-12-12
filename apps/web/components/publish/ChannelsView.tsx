'use client';
import { useState } from 'react';
import { type ChannelView, type PostPlatform, publishApi, publishError } from '../../lib/api-publish';
import { useApi } from '../../lib/hooks';
import { kst } from '../../lib/format';
import { PLATFORM_LABEL } from '../../lib/labels';
import { useSession } from '../../lib/session-context';
import { Alert, Badge, Button, Card, Checkbox, EmptyState, ErrorState, Loading, Modal, PageHeader, Select, SubNav, TextField, type Tone } from '../ui';
import { SETTINGS_NAV } from '../shell/nav';
import s from './publish.module.css';

const STATUS: Record<string, [string, Tone]> = {
  CONNECTED: ['정상', 'success'], MOCK_CONNECTED: ['모의 연결', 'info'], MANUAL: ['수동 게시', 'neutral'], DISCONNECTED: ['연결 해제', 'neutral'],
  EXPIRED: ['토큰 만료', 'danger'], INSUFFICIENT_SCOPE: ['권한 부족', 'danger'],
};

/** W10 channel connections (docs/PLATFORM_WEB_DESIGN.md §5.10) and the D2 external-link policy checklist per channel. */
export function ChannelsView() {
  const session = useSession();
  const role = session.workspace.role;
  const isOwner = role === 'OWNER';
  const canOperate = session.can('render.approve');
  const { data, error, loading, reload } = useApi((sig) => publishApi.channels(sig), []);
  const [add, setAdd] = useState<'manual' | 'api' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'danger' | 'success'; text: string } | null>(null);
  const act = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key); setMsg(null);
    try { await fn(); setMsg({ tone: 'success', text: ok }); await reload(); } catch (e) { setMsg({ tone: 'danger', text: publishError(e) }); } finally { setBusy(null); }
  };

  return (
    <>
      <SubNav items={SETTINGS_NAV.map((x) => ({ href: x.href, label: x.label }))} current="/settings/channels" />
      <PageHeader title="채널 연결" description="YouTube·Instagram은 API 게시, TikTok·기타는 승인된 파일을 직접 올리고 링크를 등록합니다."
        actions={isOwner && <><Button variant="secondary" onClick={() => setAdd('manual')}>수동 채널 추가</Button><Button onClick={() => setAdd('api')}>API 채널 연결</Button></>} />
      {data?.adapter === 'disabled' && <Alert tone="info">게시 어댑터: 꺼짐. OAuth 연결과 실제 게시는 아직 제공되지 않습니다.</Alert>}
      {data?.adapter === 'mock' && <Alert tone="info">게시 어댑터: 모의. 연결·테스트 업로드는 외부로 아무것도 보내지 않습니다.</Alert>}
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      {error && <ErrorState message={error} onRetry={reload} />}
      {loading && !data && <Loading />}
      {data && data.channels.length === 0 && <EmptyState title="연결된 채널이 없습니다" />}
      {data && (
        <div className="grid-2">
          {data.channels.map((c) => (
            <ChannelCard key={c.id} c={c} warnDays={data.tokenWarnDays} isOwner={isOwner} canOperate={canOperate} busy={busy} adapter={data.adapter}
              onAct={act} />
          ))}
        </div>
      )}
      <AddChannelModal mode={add} platforms={add === 'api' ? data?.apiPlatforms ?? [] : data?.manualPlatforms ?? []} onClose={() => setAdd(null)} onDone={() => { setAdd(null); void reload(); }} />
    </>
  );
}

function ChannelCard({ c, warnDays, isOwner, canOperate, busy, adapter, onAct }: {
  c: ChannelView; warnDays: number; isOwner: boolean; canOperate: boolean; busy: string | null; adapter: string;
  onAct: (key: string, fn: () => Promise<unknown>, ok: string) => Promise<void>;
}) {
  const [st, tone] = STATUS[c.status] ?? [c.status, 'neutral' as Tone];
  const [policy, setPolicy] = useState(c.linkPolicy);
  const [profileUrl, setProfileUrl] = useState(c.profileUrl ?? '');
  const dirty = policy.profileLinkOnly !== c.linkPolicy.profileLinkOnly || policy.noRedirectOrCloaking !== c.linkPolicy.noRedirectOrCloaking || policy.disclosureShown !== c.linkPolicy.disclosureShown;
  return (
    <Card as="article">
      <div className={s.channelHead}>
        <div>
          <h2 className="section-title" style={{ margin: 0 }}>{PLATFORM_LABEL[c.platform]} {c.displayName && <span className="muted">{c.displayName}</span>}</h2>
          <div className="row" style={{ gap: 6, marginTop: 4 }}>
            <Badge tone={tone}>{st}</Badge>
            <Badge>{c.publishMode === 'API' ? 'API 게시' : '수동 게시'}</Badge>
            {c.tokenState === 'EXPIRING' && <Badge tone="warning">토큰 만료 임박 {c.tokenDaysLeft}일</Badge>}
            {!c.enabled && <Badge>비활성</Badge>}
          </div>
        </div>
        {isOwner && c.enabled && <Button size="sm" variant="ghost" loading={busy === `d${c.id}`} onClick={() => { if (confirm('채널 연결을 해제할까요?')) void onAct(`d${c.id}`, () => publishApi.disconnect(c.id), '연결을 해제했습니다.'); }}>연결 해제</Button>}
      </div>

      <dl className="kv" style={{ marginTop: 'var(--space-3)' }}>
        {c.publishMode === 'API' && <>
          <dt>토큰 만료</dt><dd>{kst(c.tokenExpiresAt)}{c.tokenState === 'EXPIRING' && <span className="muted"> ({warnDays}일 이내)</span>}</dd>
          <dt>권한(scope)</dt><dd>{c.scopes.length ? c.scopes.join(', ') : '—'}</dd>
          <dt>마지막 게시</dt><dd>{kst(c.lastPublishedAt)}</dd>
          <dt>비공개 테스트 업로드</dt><dd>{c.testUploadVerifiedAt ? `검증 ${kst(c.testUploadVerifiedAt)}` : '미검증'}</dd>
        </>}
        <dt>프로필 URL</dt><dd>{c.profileUrl ? <a href={c.profileUrl} target="_blank" rel="noopener noreferrer">{c.profileUrl}</a> : '—'}</dd>
        <dt>프로필 링크 확인</dt><dd>{c.profileLinkVerifiedAt ? kst(c.profileLinkVerifiedAt) : '미확인'}</dd>
      </dl>

      <div className="row" style={{ marginTop: 'var(--space-3)' }}>
        {isOwner && c.publishMode === 'API' && c.enabled && adapter !== 'disabled' && (
          <Button size="sm" variant="secondary" loading={busy === `t${c.id}`} onClick={() => onAct(`t${c.id}`, () => publishApi.testUpload(c.id), '비공개 테스트 업로드(모의)를 기록했습니다.')}>비공개 테스트 업로드</Button>
        )}
        {canOperate && c.profileUrl && (
          <Button size="sm" variant="secondary" loading={busy === `v${c.id}`} onClick={() => onAct(`v${c.id}`, () => publishApi.verifyProfileLink(c.id), '프로필 링크 확인을 기록했습니다.')}>실기기에서 프로필 링크 확인함</Button>
        )}
      </div>
      {isOwner && (
        <div className="row" style={{ marginTop: 'var(--space-3)', alignItems: 'flex-end' }}>
          <TextField label="프로필 URL 변경" type="url" value={profileUrl} onChange={(e) => setProfileUrl(e.target.value)} />
          <Button size="sm" variant="ghost" disabled={profileUrl === (c.profileUrl ?? '')} loading={busy === `p${c.id}`}
            onClick={() => onAct(`p${c.id}`, () => publishApi.updateChannel(c.id, { profileUrl: profileUrl || null }), '프로필 URL을 바꿨습니다. 링크 확인을 다시 하세요.')}>저장</Button>
        </div>
      )}

      <fieldset style={{ border: 0, padding: 0, marginTop: 'var(--space-4)' }}>
        <legend className="field__label">외부 링크 정책 (D2) {c.linkPolicyComplete ? <Badge tone="success">확인 완료</Badge> : <Badge tone="warning">미완료</Badge>}</legend>
        <div className={s.checklist}>
          <Checkbox label="프로필 링크 칸에만 랜딩 URL을 둔다 (영상·캡션에 직접 링크 없음)" checked={policy.profileLinkOnly} disabled={!canOperate} onChange={(e) => setPolicy({ ...policy, profileLinkOnly: e.target.checked })} />
          <Checkbox label="자동·강제 리디렉트와 클로킹이 없다" checked={policy.noRedirectOrCloaking} disabled={!canOperate} onChange={(e) => setPolicy({ ...policy, noRedirectOrCloaking: e.target.checked })} />
          <Checkbox label="제휴·광고 고지가 보인다" checked={policy.disclosureShown} disabled={!canOperate} onChange={(e) => setPolicy({ ...policy, disclosureShown: e.target.checked })} />
        </div>
        <div className="row" style={{ marginTop: 'var(--space-2)' }}>
          <span className="muted" style={{ fontSize: 'var(--text-xs)' }}>{c.linkPolicy.checkedAt ? `마지막 확인 ${kst(c.linkPolicy.checkedAt)}` : '확인 기록 없음'}</span>
          {canOperate && <Button size="sm" variant="secondary" disabled={!dirty && !!c.linkPolicy.checkedAt} loading={busy === `l${c.id}`}
            onClick={() => onAct(`l${c.id}`, () => publishApi.setLinkPolicy(c.id, { profileLinkOnly: policy.profileLinkOnly, noRedirectOrCloaking: policy.noRedirectOrCloaking, disclosureShown: policy.disclosureShown }), '링크 정책 확인을 기록했습니다.')}>확인 기록</Button>}
        </div>
      </fieldset>
    </Card>
  );
}

function AddChannelModal({ mode, platforms, onClose, onDone }: { mode: 'manual' | 'api' | null; platforms: PostPlatform[]; onClose: () => void; onDone: () => void }) {
  const [platform, setPlatform] = useState<PostPlatform | ''>('');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!mode) return null;
  const p = platform && platforms.includes(platform) ? platform : platforms[0];
  const submit = async () => {
    if (!p) return;
    setBusy(true); setErr(null);
    try {
      const input = { platform: p, displayName: name, profileUrl: url || undefined };
      await (mode === 'manual' ? publishApi.addManualChannel(input) : publishApi.connectChannel(input));
      setName(''); setUrl(''); onDone();
    } catch (e) { setErr(publishError(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open title={mode === 'manual' ? '수동 채널 추가' : 'API 채널 연결'} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>닫기</Button><Button onClick={submit} loading={busy} disabled={!name || !p}>{mode === 'manual' ? '추가' : '연결'}</Button></>}>
      <div className="stack">
        {mode === 'api' && <Alert tone="info">실제 OAuth 연결은 아직 제공되지 않습니다. 게시 어댑터가 “모의”일 때만 모의 연결을 만듭니다.</Alert>}
        {mode === 'manual' && <Alert tone="info">수동 채널은 승인 시 선택할 수 있고, 승인된 파일을 직접 올린 뒤 게시 링크를 등록합니다.</Alert>}
        <Select label="플랫폼" value={p ?? ''} onChange={(e) => setPlatform(e.target.value as PostPlatform)}>
          {platforms.map((x) => <option key={x} value={x}>{PLATFORM_LABEL[x]}</option>)}
        </Select>
        <TextField label="표시 이름" value={name} onChange={(e) => setName(e.target.value)} placeholder="@account" maxLength={80} />
        <TextField label="프로필 URL (선택)" type="url" value={url} onChange={(e) => setUrl(e.target.value)} />
        {err && <Alert tone="danger">{err}</Alert>}
      </div>
    </Modal>
  );
}
