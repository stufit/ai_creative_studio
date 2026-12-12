'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { errorMessage } from '../../lib/api';
import {
  ANGLE_LABEL, CANDIDATE_SOURCE_LABEL, CATEGORY_LABEL, INFO_SOURCE_LABEL, type ProductAsset, REVIEW_LABEL, RISK_LABEL, type Variant, catalogApi, reviewTone,
} from '../../lib/api-catalog';
import { NULL_TEXT, kst, num, shortHash } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { IMAGE_ORIGIN_LABEL, PRODUCT_SOURCE_LABEL } from '../../lib/labels';
import { useSession } from '../../lib/session-context';
import { Alert, Badge, Button, Card, Chip, ErrorState, Loading, PageHeader, Select, TextArea, TextField } from '../ui';
import { AssetImg, FileButton, ProviderRefNote } from './bits';
import s from './catalog.module.css';

/** 상품 상세 (W06): versions, images per angle with mask → derived cutout → approval, claim candidates and claims. */
export function ProductDetail({ id }: { id: string }) {
  const me = useSession();
  const canWrite = me.can('catalog.write');
  const saved = useSearchParams().get('saved');
  const { data, error, reload } = useApi((signal) => catalogApi.product(id, signal), [id]);
  const [versionId, setVersionId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [claimText, setClaimText] = useState('');
  const [campaign, setCampaign] = useState({ budget: '', busy: false });

  if (error && !data) return <><PageHeader title="상품" /><ErrorState message={error} onRetry={() => void reload()} /></>;
  if (!data) return <><PageHeader title="상품" /><Loading /></>;
  const v = data.versions.find((x) => x.id === versionId) ?? data.versions[0];
  if (!v) return <><PageHeader title={data.name} /><Alert tone="warning">버전이 없습니다.</Alert></>;
  const latest = v.id === data.versions[0]?.id;
  const a = v.attributes;
  const candidates = data.candidates.filter((c) => c.productVersionId === v.id);
  const claims = data.claims.filter((c) => c.productVersionId === v.id);
  const pending = v.variants.flatMap((x) => x.assets).filter((x) => x.parentAssetId && !x.approvedAt).length;

  async function act(fn: () => Promise<unknown>, ok: string) {
    setMsg(null);
    try { await fn(); setMsg({ tone: 'success', text: ok }); await reload(); } catch (e) { setMsg({ tone: 'danger', text: errorMessage(e) }); }
  }

  return (
    <>
      <PageHeader title={data.name}
        description={<>{PRODUCT_SOURCE_LABEL[data.source] ?? data.source} · 정보 출처 {INFO_SOURCE_LABEL[v.infoSource]} · v{v.versionNo}{!latest && ' (이전 버전)'}</>}
        actions={canWrite ? <Link className="btn btn--secondary" href={`/products/new?productId=${encodeURIComponent(data.id)}`}>새 버전</Link> : undefined} />
      <div className="stack">
        {saved && <Alert tone="success">v{saved} 저장됨.{pending > 0 || v.variants.some((x) => x.assets.some((y) => y.origin === 'OWN_PHOTO' && !y.parentAssetId)) ? ' 아래에서 각도별 마스크를 올리고 승인하세요.' : ''}</Alert>}
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        {!data.autoProductionEligible && <Alert tone="warning">일반 외 카테고리는 자동 제작 대상이 아닙니다. 위저드에서 선택할 수 없습니다.</Alert>}

        <Card>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2 className="section-title">상품 정보</h2>
            {data.versions.length > 1 && (
              <Select label="버전" value={v.id} onChange={(e) => setVersionId(e.target.value)}>
                {data.versions.map((x) => <option key={x.id} value={x.id}>v{x.versionNo} · {kst(x.createdAt, 'date')}</option>)}
              </Select>
            )}
          </div>
          <dl className="kv">
            <dt>카테고리</dt><dd>{CATEGORY_LABEL[v.category] ?? v.category}</dd>
            <dt>가격</dt><dd>{a.priceKrw ? `${num(Number(a.priceKrw))}원` : NULL_TEXT}{a.priceCheckedAt && <span className={`muted ${s.small}`}> (확인 {kst(a.priceCheckedAt)})</span>}</dd>
            {a.coupangProductId && <><dt>쿠팡 상품 ID</dt><dd>{a.coupangProductId}{a.coupangItemId && ` · 옵션 ${a.coupangItemId}`}{a.coupangVendorItemId && ` · ${a.coupangVendorItemId}`}</dd></>}
            <dt>공식 링크</dt><dd className={s.mono}>{a.officialLink ?? NULL_TEXT}</dd>
            {a.material && <><dt>재질·규격</dt><dd>{a.material}</dd></>}
            {a.forbiddenPhrases && <><dt>금지 표현</dt><dd>{a.forbiddenPhrases.split('\n').join(', ')}</dd></>}
            {a.affiliateDisclosureRequired && <><dt>고지</dt><dd><Badge tone="warning">제휴 고지 필요</Badge></dd></>}
            <dt>등록</dt><dd>{kst(v.createdAt)}</dd>
          </dl>
          {v.infoSource === 'MANUAL' && <p className={`muted ${s.small}`}>상품명·가격은 사람이 입력한 값입니다. 공식 API 조회 값이 아닙니다.</p>}
        </Card>

        {v.variants.map((variant) => (
          <VariantImages key={variant.id} variant={variant} canWrite={canWrite && latest} onAct={act} />
        ))}

        <Card>
          <h2 className="section-title">주장 후보 <Chip tone="warning">증빙 필요</Chip></h2>
          <p className={`muted ${s.small}`}>후보는 신뢰하지 않는 문구로 저장되며 생성에 쓰이지 않습니다. <Link href="/claims">주장·증빙 화면</Link>에서 증빙을 붙여 승인해야 광고에 쓸 수 있습니다.</p>
          {candidates.length ? (
            <ul className={s.list}>
              {candidates.map((c) => (
                <li key={c.id} className={s.item}>
                  <span className={s.grow}>{c.text}</span>
                  <span className={s.chips}>{c.riskTags.map((t) => <Chip key={t} tone={c.blocked && t === 'LOWEST_PRICE' ? 'danger' : 'warning'}>{RISK_LABEL[t] ?? t}</Chip>)}</span>
                  <Chip>{CANDIDATE_SOURCE_LABEL[c.source]}</Chip>
                  <Badge tone={c.state === 'PROMOTED' ? 'success' : c.state === 'DISMISSED' ? 'neutral' : c.blocked ? 'danger' : 'warning'}>
                    {c.state === 'PROMOTED' ? '주장으로 이동' : c.state === 'DISMISSED' ? '제외' : c.blocked ? '기본 차단' : '증빙 필요'}
                  </Badge>
                </li>
              ))}
            </ul>
          ) : <p className="muted">후보가 없습니다.</p>}
          {canWrite && (
            <div className="stack" style={{ marginTop: 8 }}>
              <TextArea label="문구 붙여 넣기" rows={3} value={claimText} onChange={(e) => setClaimText(e.target.value)} />
              <div className="row">
                <Button size="sm" variant="secondary" disabled={!claimText.trim()} onClick={() => void act(async () => {
                  await catalogApi.addCandidates(data.id, { productVersionId: v.id, text: claimText, source: data.source === 'AFFILIATE' ? 'PROVIDER_PAGE_COPY' : 'USER' });
                  setClaimText('');
                }, '주장 후보로 저장했습니다.')}>후보로 저장</Button>
              </div>
            </div>
          )}
        </Card>

        <Card>
          <h2 className="section-title">승인된 주장·검토 중</h2>
          {claims.length ? (
            <ul className={s.list}>
              {claims.map((c) => (
                <li key={c.id} className={s.item}>
                  <span className={s.grow}>{c.approvedText}</span>
                  <Badge tone={reviewTone(c.status)}>{REVIEW_LABEL[c.status]}</Badge>
                  <span className={`muted ${s.small}`}>{c.expiresAt ? `~${kst(c.expiresAt, 'date')}` : '기한 없음'}</span>
                </li>
              ))}
            </ul>
          ) : <p className="muted">주장이 없습니다.</p>}
        </Card>

        {canWrite && latest && (
          <Card>
            <h2 className="section-title">캠페인</h2>
            <p className={`muted ${s.small}`}>새 영상 만들기(위저드)에서 이 상품을 쓰려면 캠페인이 필요합니다.</p>
            <div className="row" style={{ alignItems: 'flex-end' }}>
              <TextField label="예산 (원)" inputMode="numeric" value={campaign.budget} onChange={(e) => setCampaign({ ...campaign, budget: e.target.value })} />
              <Button size="sm" loading={campaign.busy} onClick={() => void act(async () => {
                setCampaign((c) => ({ ...c, busy: true }));
                try { await catalogApi.createCampaign({ productVersionId: v.id, budgetKrw: Number(campaign.budget.replace(/[^\d]/g, '') || 0) }); } finally { setCampaign((c) => ({ ...c, busy: false })); }
              }, '캠페인을 만들었습니다. 새 영상 만들기에서 선택할 수 있습니다.')}>캠페인 만들기</Button>
            </div>
          </Card>
        )}
      </div>
    </>
  );
}

function VariantImages({ variant, canWrite, onAct }: { variant: Variant; canWrite: boolean; onAct: (fn: () => Promise<unknown>, ok: string) => Promise<void> }) {
  const originals = variant.assets.filter((x) => !x.parentAssetId);
  const derivedOf = (pa: ProductAsset) => variant.assets.filter((x) => x.parentAssetId === pa.assetId).sort((p, q) => (q.createdAt ?? '').localeCompare(p.createdAt ?? ''));
  const hasRef = originals.some((x) => x.origin === 'PROVIDER_REFERENCE');
  return (
    <Card>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 className="section-title">이미지 · {variant.sku}{variant.color && ` (${variant.color})`}</h2>
        <Badge tone={variant.compositeInputAssetIds.length ? 'success' : 'warning'}>합성 입력 {variant.compositeInputAssetIds.length}장</Badge>
      </div>
      {hasRef && <ProviderRefNote />}
      <p className={`muted ${s.small}`}>승인된 투명 PNG만 LOCKED_COMPOSITE 입력이 됩니다. 원본·파생 해시를 따로 기록합니다.</p>
      {!originals.length && <p className="muted">이미지가 없습니다. 새 버전에서 직접 촬영 사진을 추가하세요.</p>}
      <div className={s.slots}>
        {originals.map((pa) => {
          const ds = derivedOf(pa), approved = ds.find((d) => d.approvedAt), pending = ds.find((d) => !d.approvedAt);
          const shown = approved ?? pending;
          const status = pa.origin === 'PROVIDER_REFERENCE' ? <Chip tone="warning">참고용</Chip>
            : pa.compositeInput ? <Badge tone="success">입력 가능</Badge>
              : approved ? <Badge tone="success">마스크 승인</Badge> : pending ? <Badge tone="warning">마스크 확인</Badge> : <Badge>업로드됨</Badge>;
          return (
            <div key={pa.id} className={`${s.slot} ${s.slotFilled} ${pa.origin === 'PROVIDER_REFERENCE' ? s.refBox : ''}`}>
              <div className={s.slotHead}>{ANGLE_LABEL[pa.angle] ?? pa.angle}{status}</div>
              {shown ? (
                <div className={s.pair}>
                  <AssetImg id={pa.assetId} alt="원본" />
                  <AssetImg id={shown.assetId} alt="투명 PNG" checker />
                </div>
              ) : <AssetImg id={pa.assetId} alt={`${ANGLE_LABEL[pa.angle] ?? pa.angle} 원본`} />}
              <span className="muted">{IMAGE_ORIGIN_LABEL[pa.origin] ?? pa.origin} · 원본 {shortHash(pa.sha256)}{shown && ` · 파생 ${shortHash(shown.sha256)}`}</span>
              {canWrite && pa.origin !== 'PROVIDER_REFERENCE' && pa.origin === 'OWN_PHOTO' && (
                <div className="row">
                  <FileButton label={ds.length ? '마스크 다시 올리기' : '마스크 업로드'} accept="image/png"
                    onFile={(file) => onAct(() => catalogApi.uploadMask(pa.id, file), '투명 PNG를 올렸습니다. 확인 후 승인하세요.')} />
                  {pending && !approved && <Button size="sm" onClick={() => void onAct(() => catalogApi.approveDerivative(pending.id), '마스크를 승인했습니다. 이제 합성 입력입니다.')}>마스크 승인</Button>}
                </div>
              )}
              {pa.origin === 'LICENSED' && <span className="muted">권리 확인된 제공 이미지: 그대로 입력 가능</span>}
              {approved && <span className="muted">승인 {kst(approved.approvedAt)}</span>}
            </div>
          );
        })}
      </div>
    </Card>
  );
}
