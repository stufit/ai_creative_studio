'use client';
import { useState } from 'react';
import { errorMessage } from '../../lib/api';
import { PARTNERS_REASON_LABEL, catalogApi } from '../../lib/api-catalog';
import { kst } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { useSession } from '../../lib/session-context';
import { SETTINGS_NAV } from '../shell/nav';
import { Alert, Badge, Button, Card, Checkbox, ErrorState, Loading, PageHeader, SubNav, TextField } from '../ui';
import s from './catalog.module.css';

/**
 * 설정 > 커머스 계정 (§4.1, §6.2, D1). The Partners API stays off until the account and the official guide are verified;
 * until then product info is entered by hand and reports are uploaded. subId attribution (D1) is on.
 * Flags are workspace settings (OWNER only); this build has no live Partners adapter, so nothing is ever requested.
 */
export function CommerceSettings() {
  const me = useSession();
  const owner = me.workspace.role === 'OWNER';
  const { data, error, reload } = useApi((signal) => catalogApi.commerce(signal));
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  async function act(key: string, fn: () => Promise<unknown>, ok: string) {
    setBusy(key); setMsg(null);
    try { await fn(); setMsg({ tone: 'success', text: ok }); await reload(); } catch (e) { setMsg({ tone: 'danger', text: errorMessage(e) }); } finally { setBusy(null); }
  }
  const p = data?.partners;

  return (
    <>
      <PageHeader title="커머스 계정" description="쿠팡파트너스 계정 상태. 공식 API는 계정 확인 전까지 사용하지 않으며, 그동안 상품 정보는 수동으로 입력합니다." />
      <SubNav items={SETTINGS_NAV} current="/settings/commerce" />
      {error && !data && <ErrorState message={error} onRetry={() => void reload()} />}
      {!data && !error && <Loading />}
      {data && p && (
        <div className="stack">
          {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
          <Card>
            <h2 className="section-title">파트너스 공식 API</h2>
            <div className="row">
              <Badge tone="warning">사용 안 함</Badge>
              <span>{PARTNERS_REASON_LABEL[data.partnersApi.reason]}</span>
            </div>
            <p className={`muted ${s.small}`}>
              계정 확인 전에는 상품 조회·링크 생성·리포트 조회를 하지 않습니다. 쿠팡 URL은 상품 ID만 로컬에서 읽고 상세페이지를 요청하지 않습니다.
              공식 링크는 파트너스에서 직접 만들어 붙여 넣고({data.officialLinkHosts.join(', ')}), 수익 리포트는 파일로 올립니다.
            </p>
            <dl className="kv">
              <dt>계정·가이드 확인 시각</dt><dd>{p.verifiedAt ? kst(p.verifiedAt) : '확인 전'}</dd>
              <dt>API 스위치</dt><dd>{p.apiEnabled ? '켜짐 (어댑터 미연결로 실제 호출 없음)' : '꺼짐'}</dd>
            </dl>
            {owner && (
              <div className="row" style={{ marginTop: 8 }}>
                {!p.verifiedAt
                  ? <Button size="sm" variant="secondary" loading={busy === 'verify'} onClick={() => void act('verify', () => catalogApi.putPartners({ verifiedAt: new Date().toISOString() }), '확인 시각을 기록했습니다.')}>계정·공식 가이드 확인함 (지금 시각 기록)</Button>
                  : <Button size="sm" variant="ghost" loading={busy === 'verify'} onClick={() => void act('verify', () => catalogApi.putPartners({ verifiedAt: null, apiEnabled: false }), '확인 기록을 지웠습니다.')}>확인 기록 지우기</Button>}
                <Checkbox label="공식 API 사용" hint={p.verifiedAt ? '어댑터가 연결되기 전까지는 켜도 호출하지 않습니다.' : '계정 확인을 먼저 기록해야 켤 수 있습니다.'}
                  checked={p.apiEnabled} disabled={!p.verifiedAt || busy === 'api'}
                  onChange={(e) => void act('api', () => catalogApi.putPartners({ apiEnabled: e.target.checked }), '저장했습니다.')} />
              </div>
            )}
          </Card>

          <Card>
            <h2 className="section-title">영상별 수익 귀속 (서브ID)</h2>
            <div className="row"><Badge tone={p.subIdAttribution ? 'success' : 'neutral'}>{p.subIdAttribution ? '켜짐' : '꺼짐'}</Badge></div>
            <p className={`muted ${s.small}`}>
              D1 결정: 파트너스 링크와 리포트가 서브ID를 지원하므로 영상 × 플랫폼 × 위치마다 서브ID를 하나씩 발급해 수익을 영상 단위로 귀속합니다.
              서브ID가 없는 리포트 행은 캠페인 단위로만 집계합니다.
            </p>
          </Card>

          <Card>
            <h2 className="section-title">등록된 계정</h2>
            {data.accounts.length ? (
              <ul className={s.list}>
                {data.accounts.map((a) => (
                  <li key={a.id} className={s.item}>
                    <span className={s.grow}>{a.provider === 'COUPANG_PARTNERS' ? '쿠팡파트너스' : a.provider} · {a.accountRef}</span>
                    <Badge tone={a.status === 'VERIFIED' ? 'success' : 'warning'}>{a.status === 'VERIFIED' ? '확인됨' : '미확인'}</Badge>
                    <span className={`muted ${s.small}`}>{kst(a.createdAt, 'date')}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="muted">등록된 계정이 없습니다.</p>}
            {owner && (
              <div className="row" style={{ alignItems: 'flex-end', marginTop: 8 }}>
                <TextField label="파트너스 ID (예: AF1234567)" value={ref} onChange={(e) => setRef(e.target.value)} hint="비밀키는 여기에 입력하지 않습니다." />
                <Button size="sm" loading={busy === 'acc'} disabled={!ref.trim()} onClick={() => void act('acc', async () => { await catalogApi.createCommerceAccount(ref.trim()); setRef(''); }, '계정을 등록했습니다 (미확인).')}>등록</Button>
              </div>
            )}
          </Card>
        </div>
      )}
    </>
  );
}
