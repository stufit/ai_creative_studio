'use client';
import { useState } from 'react';
import { errorMessage } from '../../lib/api';
import { EXPIRY_LABEL, REVIEW_LABEL, SUBJECT_LABEL, catalogApi, reviewTone } from '../../lib/api-catalog';
import { fromKstInput, kst } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { PLATFORM_LABEL } from '../../lib/labels';
import { useSession } from '../../lib/session-context';
import { SETTINGS_NAV } from '../shell/nav';
import { Alert, Badge, Button, Card, Checkbox, EmptyState, ErrorState, Loading, Modal, PageHeader, Select, SubNav, TextField } from '../ui';
import s from './catalog.module.css';

const SUBJECTS = ['OWN_PHOTO', 'LICENSED_IMAGE', 'PRODUCT', 'CHARACTER', 'AUDIO', 'OTHER'];

/**
 * 설정 > 캐릭터·음성·권리. Rights records start PENDING; only the OWNER confirms them. Records expiring within 14 / 3 days
 * raise a RIGHTS_EXPIRING notification (mandatory kind) when this list is read.
 */
export function RightsSettings() {
  const me = useSession();
  const owner = me.workspace.role === 'OWNER';
  const canWrite = me.can('catalog.write');
  const { data, error, reload } = useApi((signal) => catalogApi.rights(signal));
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const expiring = data?.rights.filter((r) => r.expiry && r.status !== 'REJECTED') ?? [];

  async function review(id: string, decision: 'APPROVED' | 'REJECTED') {
    setMsg(null);
    try { await catalogApi.reviewRights(id, decision); setMsg({ tone: 'success', text: decision === 'APPROVED' ? '권리를 확인했습니다.' : '권리를 거부했습니다.' }); await reload(); } catch (e) { setMsg({ tone: 'danger', text: errorMessage(e) }); }
  }

  return (
    <>
      <PageHeader title="캐릭터·음성·권리" description="에셋을 영상에 쓰기 전에 권리를 확인합니다. 만료되면 생성·게시가 차단됩니다."
        actions={canWrite ? <Button onClick={() => setOpen(true)}>권리 기록 추가</Button> : undefined} />
      <SubNav items={SETTINGS_NAV} current="/settings/rights" />
      {error && !data && <ErrorState message={error} onRetry={() => void reload()} />}
      {!data && !error && <Loading />}
      {data && (
        <div className="stack">
          {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
          {!!expiring.length && <Alert tone="warning">만료 임박·만료된 권리 {expiring.length}건. 알림 센터에도 표시됩니다.</Alert>}
          {!data.rights.length ? <EmptyState title="권리 기록이 없습니다" /> : (
            <Card>
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>권리</th><th>대상</th><th>허용</th><th>플랫폼</th><th>만료</th><th>상태</th><th /></tr></thead>
                  <tbody>
                    {data.rights.map((r) => (
                      <tr key={r.id}>
                        <td>{r.label}</td>
                        <td className={s.small}>{SUBJECT_LABEL[r.subjectType] ?? r.subjectType}</td>
                        <td className={s.small}>
                          <span className={s.chips}>
                            <Badge tone={r.commercialAllowed ? 'success' : 'neutral'}>상업 {r.commercialAllowed ? 'O' : 'X'}</Badge>
                            <Badge tone={r.generativeProcessingAllowed ? 'success' : 'neutral'}>생성형 가공 {r.generativeProcessingAllowed ? 'O' : 'X'}</Badge>
                            <Badge tone={r.externalTransferAllowed ? 'success' : 'neutral'}>외부 전송 {r.externalTransferAllowed ? 'O' : 'X'}</Badge>
                          </span>
                        </td>
                        <td className={s.small}>{r.allowedPlatforms.length ? r.allowedPlatforms.map((p) => PLATFORM_LABEL[p] ?? p).join(', ') : '—'}</td>
                        <td className={s.small}>{r.expiresAt ? kst(r.expiresAt, 'date') : '없음'}{r.expiry && <> <Badge tone={r.expiry === 'D14' ? 'warning' : 'danger'}>{EXPIRY_LABEL[r.expiry]}</Badge></>}</td>
                        <td><Badge tone={reviewTone(r.status)}>{REVIEW_LABEL[r.status]}</Badge>{r.reviewedAt && <div className={`muted ${s.small}`}>{kst(r.reviewedAt, 'date')}</div>}</td>
                        <td>
                          {owner && r.status === 'PENDING' && (
                            <div className="row">
                              <Button size="sm" onClick={() => void review(r.id, 'APPROVED')}>확인</Button>
                              <Button size="sm" variant="ghost" onClick={() => void review(r.id, 'REJECTED')}>거부</Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!owner && <p className={`muted ${s.small}`}>권리 확인(승인)은 소유자만 할 수 있습니다.</p>}
            </Card>
          )}
        </div>
      )}
      {open && <NewRights onClose={() => setOpen(false)} onDone={async () => { setOpen(false); await reload(); }} />}
    </>
  );
}

function NewRights({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const [f, setF] = useState({ label: '', subjectType: 'OWN_PHOTO', commercial: true, generative: false, external: false, yt: true, ig: true, tt: true, other: false, expires: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal open title="권리 기록 추가" onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>취소</Button>
      <Button loading={busy} disabled={!f.label.trim()} onClick={async () => {
        setBusy(true); setErr(null);
        try {
          await catalogApi.createRights({
            label: f.label.trim(), subjectType: f.subjectType, commercialAllowed: f.commercial, generativeProcessingAllowed: f.generative, externalTransferAllowed: f.external,
            allowedPlatforms: [...(f.yt ? ['YOUTUBE_SHORTS'] : []), ...(f.ig ? ['INSTAGRAM_REELS'] : []), ...(f.tt ? ['TIKTOK'] : []), ...(f.other ? ['OTHER'] : [])], expiresAt: fromKstInput(f.expires),
          });
          await onDone();
        } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
      }}>등록 (검토 대기)</Button>
    </>}>
      <div className="stack">
        {err && <Alert tone="danger">{err}</Alert>}
        <TextField label="이름" placeholder="예: 모델 초상권 계약 2026" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} />
        <Select label="대상" value={f.subjectType} onChange={(e) => setF({ ...f, subjectType: e.target.value })}>
          {SUBJECTS.map((x) => <option key={x} value={x}>{SUBJECT_LABEL[x]}</option>)}
        </Select>
        <Checkbox label="상업적 이용 허용" checked={f.commercial} onChange={(e) => setF({ ...f, commercial: e.target.checked })} />
        <Checkbox label="생성형 가공 허용" checked={f.generative} onChange={(e) => setF({ ...f, generative: e.target.checked })} />
        <Checkbox label="외부 API 전송 허용" hint="기본 꺼짐" checked={f.external} onChange={(e) => setF({ ...f, external: e.target.checked })} />
        <span className="muted">게시 허용 플랫폼 — 승인·게시 때 프로젝트가 쓰는 모든 권리가 채널의 플랫폼을 허용해야 합니다</span>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <Checkbox label="YouTube" checked={f.yt} onChange={(e) => setF({ ...f, yt: e.target.checked })} />
          <Checkbox label="Instagram" checked={f.ig} onChange={(e) => setF({ ...f, ig: e.target.checked })} />
          <Checkbox label="TikTok (수동 게시)" checked={f.tt} onChange={(e) => setF({ ...f, tt: e.target.checked })} />
          <Checkbox label="기타 플랫폼 (수동 게시)" checked={f.other} onChange={(e) => setF({ ...f, other: e.target.checked })} />
        </div>
        <TextField label="만료 (선택)" type="datetime-local" value={f.expires} onChange={(e) => setF({ ...f, expires: e.target.value })} />
      </div>
    </Modal>
  );
}
