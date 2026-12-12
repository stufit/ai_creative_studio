'use client';
import { useState } from 'react';
import { errorMessage } from '../../lib/api';
import { type PlatformSettings, opsApi } from '../../lib/api-ops';
import { kst, relative } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { EXECUTION_LABEL, FORMAT_LABEL, PURPOSE_LABEL, STYLE_LABEL } from '../../lib/labels';
import { useSession } from '../../lib/session-context';
import { SETTINGS_NAV } from '../shell/nav';
import { Alert, Badge, Card, Checkbox, ErrorState, Loading, PageHeader, Select, SubNav } from '../ui';
import s from './ops.module.css';

/**
 * W16 settings > feature status (§5.15, P1-WEB-02). The only place that explains why operational screens hide a feature.
 * OWNER may switch flags; everyone else reads. Customer ads stay disabled (후속).
 */
export function FeaturesView() {
  const me = useSession();
  const owner = me.workspace.role === 'OWNER';
  const matrix = useApi((signal) => opsApi.supportMatrix(signal));
  const settings = useApi((signal) => opsApi.settings(signal));
  const queue = useApi((signal) => opsApi.queue(signal));
  const [saving, setSaving] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function save(key: string, patch: unknown) {
    setSaving(key); setErr(null);
    try { settings.setData(await opsApi.putSettings(patch) as PlatformSettings); await matrix.reload(); } catch (e) { setErr(errorMessage(e)); } finally { setSaving(null); }
  }
  const f = settings.data?.flags;

  return (
    <>
      <PageHeader title="기능 상태" description="지원 범위와 기능 스위치. 운영 화면에서 숨긴 기능의 이유를 여기서 설명합니다." />
      <SubNav items={SETTINGS_NAV} current="/settings/features" />
      <div className="stack">
        <Card>
          <h2 className="section-title">지원 매트릭스</h2>
          {matrix.error && !matrix.data && <ErrorState message={matrix.error} onRetry={() => void matrix.reload()} />}
          {!matrix.data && !matrix.error && <Loading />}
          {matrix.data && (
            <>
              <p className={`muted ${s.small}`}>실행 가능한 목적 × 형식만 표시합니다. 목록에 없는 조합은 어떤 화면에서도 선택지로 나오지 않습니다.</p>
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>목적</th><th>형식</th></tr></thead>
                  <tbody>
                    {matrix.data.purposes.map((p) => (
                      <tr key={p.purpose}><td>{PURPOSE_LABEL[p.purpose] ?? p.purpose}</td><td>{p.formats.map((x) => FORMAT_LABEL[x] ?? x).join(', ')}</td></tr>
                    ))}
                    <tr><td className="muted">{PURPOSE_LABEL.CLIENT_AD} 광고</td><td className="muted">후속 범위 (지원 안 함)</td></tr>
                    {!matrix.data.features.affiliateVideos && <tr><td className="muted">{PURPOSE_LABEL.AFFILIATE}</td><td className="muted">제휴 영상 생성은 아직 지원 안 함</td></tr>}
                  </tbody>
                </table>
              </div>
              <dl className="kv" style={{ marginTop: 12 }}>
                <dt>스타일</dt><dd>{matrix.data.styles.map((x) => STYLE_LABEL[x] ?? x).join(', ')}</dd>
                <dt>실행 위치</dt><dd>{matrix.data.executionModes.map((x) => EXECUTION_LABEL[x] ?? x).join(', ')}</dd>
                <dt>상품 표현 방식</dt><dd>{matrix.data.productRenderModes.join(', ')} (그 외는 미지원으로 차단)</dd>
                <dt>길이</dt><dd>{matrix.data.durationSec.min}~{matrix.data.durationSec.max}초</dd>
                <dt>시안 수</dt><dd>{matrix.data.conceptCount}종</dd>
              </dl>
            </>
          )}
        </Card>

        <Card>
          <h2 className="section-title">로컬 워커</h2>
          {queue.error && !queue.data && <ErrorState message={queue.error} onRetry={() => void queue.reload()} />}
          {queue.data && (
            <dl className="kv">
              <dt>연결</dt><dd>{queue.data.worker.status === 'connected' ? <Badge tone="success">워커 연결됨</Badge> : <Badge tone="danger">워커 끊김</Badge>}</dd>
              <dt>마지막 신호</dt><dd>{queue.data.worker.lastHeartbeatAt ? relative(queue.data.worker.lastHeartbeatAt) : '없음'}</dd>
              <dt>장치</dt><dd>{queue.data.worker.device ?? '—'}</dd>
              <dt>모델</dt><dd>{queue.data.worker.models.length ? queue.data.worker.models.join(', ') : '—'}</dd>
            </dl>
          )}
        </Card>

        <Card>
          <h2 className="section-title">기능 스위치</h2>
          {!owner && <p className={`muted ${s.small}`}>변경은 소유자만 할 수 있습니다.</p>}
          {err && <Alert tone="danger">{err}</Alert>}
          {settings.error && !settings.data && <ErrorState message={settings.error} onRetry={() => void settings.reload()} />}
          {!settings.data && !settings.error && <Loading />}
          {f && (
            <div className="stack">
              <Checkbox label="쿠팡 파트너스 subId 귀속 (D1)" hint="영상 × 플랫폼 × 위치마다 subId를 발급해 수익을 영상별로 귀속합니다."
                checked={f.partners.subIdAttribution} disabled={!owner || saving === 'subId'} onChange={(e) => void save('subId', { partners: { subIdAttribution: e.target.checked } })} />
              <Checkbox label="쿠팡 파트너스 API" hint={`계정·공식 가이드 확인 전에는 끕니다. 링크는 수동 입력, 리포트는 CSV 업로드.${f.partners.verifiedAt ? ` 마지막 확인 ${kst(f.partners.verifiedAt)}` : ''}`}
                checked={f.partners.apiEnabled} disabled={!owner || saving === 'api'} onChange={(e) => void save('api', { partners: { apiEnabled: e.target.checked } })} />
              <Checkbox label="파트너스 모의 어댑터 (개발용)" hint="coupang.com을 호출하지 않는 모의 응답입니다."
                checked={f.partners.mockAdapter} disabled={!owner || saving === 'mock'} onChange={(e) => void save('mock', { partners: { mockAdapter: e.target.checked } })} />
              <Checkbox label="랜딩 페이지 공개 희망 (D2)"
                hint={settings.data!.effective.landingPublic ? '공개 중' : '파트너스 활동 페이지로 등록·확인되기 전에는 공개되지 않습니다 (추적 링크·랜딩에서 등록).'}
                checked={f.landing.enabled} disabled={!owner || saving === 'landing'} onChange={(e) => void save('landing', { landing: { enabled: e.target.checked } })} />
              <Select label="게시 어댑터" value={f.publishing.adapter} disabled={!owner || saving === 'pub'}
                hint="실제 게시(live)는 OAuth 심사가 필요해 아직 구현되지 않았습니다."
                onChange={(e) => void save('pub', { publishing: { adapter: e.target.value } })}>
                <option value="disabled">사용 안 함</option>
                <option value="mock">모의 (개발용)</option>
                <option value="live" disabled>실제 게시 (후속)</option>
              </Select>
              <Checkbox label="배경 분리 모델" hint="모델 등록·검증 전에는 수동 마스크 업로드만 제공합니다."
                checked={f.segmentationModel} disabled={!owner || saving === 'seg'} onChange={(e) => void save('seg', { segmentationModel: e.target.checked })} />
              <Checkbox label="고객사 광고 (B2B)" hint="후속 범위입니다. 지금은 자리 표시만 합니다." checked={false} disabled onChange={() => {}} />
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
