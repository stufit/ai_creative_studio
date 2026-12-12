'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ApiError, errorMessage } from '../../lib/api';
import {
  ANGLES, ANGLE_LABEL, CATEGORY_LABEL, PARTNERS_REASON_LABEL, type Asset, type ParsedUrl, type ProductInput, catalogApi,
} from '../../lib/api-catalog';
import { useApi } from '../../lib/hooks';
import { useSession } from '../../lib/session-context';
import { Alert, Badge, Button, Card, Chip, EmptyState, ErrorState, Loading, PageHeader, Select, Tabs, TextArea, TextField } from '../ui';
import { AssetImg, BrandPicker, FileButton, ProviderRefNote, RightsPicker } from './bits';
import s from './catalog.module.css';

type Tab = 'COUPANG_URL' | 'OWN_PHOTO' | 'CLIENT';
const CATEGORIES = ['GENERAL', 'COSMETIC', 'FOOD', 'HEALTH', 'OTHER_RESTRICTED'];

/**
 * W06 상품 등록 (§5.6). Tab A: Coupang URL → local parse (no page request) → manual info (D1: Partners API off).
 * Tab B: own photos per angle. Saving always creates a new immutable product version; masks are done on the detail page.
 * `?productId=` saves a new version of that product.
 */
export function ProductNew() {
  const me = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const productId = params.get('productId');
  const canWrite = me.can('catalog.write');
  const brands = useApi((signal) => catalogApi.brands(signal));
  const rights = useApi((signal) => catalogApi.rights(signal));
  const existing = useApi((signal) => (productId ? catalogApi.product(productId, signal) : Promise.resolve(null)), [productId]);

  const [tab, setTab] = useState<Tab>('COUPANG_URL');
  const [url, setUrl] = useState('');
  const [parsed, setParsed] = useState<ParsedUrl | null>(null);
  const [parseErr, setParseErr] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [f, setF] = useState({ name: '', priceKrw: '', officialLink: '', category: 'GENERAL', claimText: '', source: 'OWN' as 'OWN' | 'AFFILIATE', sku: '', color: '', material: '', forbidden: '' });
  const [brandVersionId, setBrand] = useState('');
  const [rightsId, setRights] = useState('');
  const [photos, setPhotos] = useState<Partial<Record<string, Asset>>>({});
  const [refs, setRefs] = useState<Asset[]>([]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<{ msg: string; fields: Record<string, string> } | null>(null);

  // New version: start from the latest version's values.
  useEffect(() => {
    const p = existing.data;
    const v = p?.versions[0];
    if (!p || !v) return;
    setTab(v.attributes.entry === 'COUPANG_URL' ? 'COUPANG_URL' : 'OWN_PHOTO');
    setUrl(v.attributes.coupangUrl ?? '');
    setF((x) => ({
      ...x, name: v.name, priceKrw: v.attributes.priceKrw ?? '', officialLink: v.attributes.officialLink ?? '', category: v.category,
      source: p.source === 'AFFILIATE' ? 'AFFILIATE' : 'OWN', sku: v.variants[0]?.sku ?? '', color: v.variants[0]?.color ?? '', material: v.attributes.material ?? '',
      forbidden: v.attributes.forbiddenPhrases ?? '',
    }));
    setBrand(v.brandVersionId); setRights(v.rightsId);
  }, [existing.data]);

  if (!canWrite) return <><PageHeader title="새 상품" /><EmptyState title="상품을 등록할 권한이 없습니다">소유자 또는 운영자만 등록할 수 있습니다.</EmptyState></>;

  async function parse() {
    setParsing(true); setParseErr(null); setParsed(null);
    try { setParsed(await catalogApi.parseUrl(url)); } catch (e) { setParseErr(e instanceof ApiError && e.status === 422 ? e.message : errorMessage(e)); } finally { setParsing(false); }
  }

  async function save() {
    setSaving(true); setErr(null);
    const assets = tab === 'OWN_PHOTO'
      ? ANGLES.filter((a) => photos[a]).map((a) => ({ assetId: photos[a]!.id, angle: a }))
      : refs.map((r) => ({ assetId: r.id, angle: 'FRONT' }));
    const body: ProductInput = {
      entry: tab === 'COUPANG_URL' ? 'COUPANG_URL' : 'OWN_PHOTO', name: f.name, category: f.category, brandVersionId, rightsId,
      priceKrw: f.priceKrw === '' ? null : Number(f.priceKrw.replace(/[^\d]/g, '')), officialLink: f.officialLink || undefined,
      forbiddenPhrases: f.forbidden.split('\n').map((x) => x.trim()).filter(Boolean), claimText: f.claimText || undefined,
      ...(f.material ? { attributes: { material: f.material } } : {}),
      ...(tab === 'COUPANG_URL' ? { url } : { source: f.source }),
      ...(tab === 'OWN_PHOTO' || assets.length ? { variants: [{ sku: f.sku || (parsed?.vendorItemId ?? parsed?.itemId ?? `SKU-${Date.now()}`), color: f.color || undefined, assets }] } : {}),
    };
    try {
      const r = productId ? await catalogApi.createVersion(productId, body) : await catalogApi.createProduct(body);
      router.push(`/products/${encodeURIComponent(r.productId)}?saved=${r.version.versionNo}`);
    } catch (e) {
      const fields: Record<string, string> = {};
      if (e instanceof ApiError) for (const i of e.issues) fields[i.path.split('.')[0]!] = i.message;
      const msg = e instanceof ApiError && e.reason === 'PRODUCT_EXISTS' ? e.message : e instanceof ApiError && e.status === 422 ? `입력값을 확인하세요: ${e.message}` : errorMessage(e);
      setErr({ msg, fields });
    } finally { setSaving(false); }
  }

  const loading = !brands.data || !rights.data || (productId && !existing.data && !existing.error);
  const affiliate = tab === 'COUPANG_URL' || f.source === 'AFFILIATE';
  const ownMissing = tab === 'OWN_PHOTO' && !Object.keys(photos).length;
  const canSave = !!f.name.trim() && !!brandVersionId && !!rightsId && (tab !== 'COUPANG_URL' || !!parsed || !!productId) && !ownMissing;

  return (
    <>
      <PageHeader title={productId ? `새 버전 · ${existing.data?.name ?? ''}` : '새 상품'}
        description="저장하면 새 상품 버전이 만들어집니다. 이후 수정도 항상 새 버전입니다."
        actions={<><Link className="btn btn--ghost" href={productId ? `/products/${encodeURIComponent(productId)}` : '/products'}>취소</Link><Button onClick={() => void save()} loading={saving} disabled={!canSave || tab === 'CLIENT'}>버전 저장</Button></>} />
      {(brands.error || rights.error || existing.error) && <ErrorState message={(brands.error ?? rights.error ?? existing.error)!} onRetry={() => { void brands.reload(); void rights.reload(); void existing.reload(); }} />}
      {loading && !brands.error && !rights.error && <Loading />}
      {!loading && (
        <div className={s.steps}>
          {!productId && <Tabs label="등록 방법" value={tab} onChange={setTab} tabs={[{ key: 'COUPANG_URL', label: '쿠팡 URL' }, { key: 'OWN_PHOTO', label: '직접 촬영' }, { key: 'CLIENT', label: '고객사 (후속)' }]} />}
          {err && <Alert tone="danger">{err.msg}</Alert>}
          {tab === 'CLIENT' && <EmptyState title="고객사 광고는 후속 범위입니다">고객사 상품 등록은 별도 결정 후 열립니다.</EmptyState>}

          {tab === 'COUPANG_URL' && (
            <>
              <Card>
                <h2 className={s.stepTitle}>1. 상품 URL</h2>
                <div className="row" style={{ alignItems: 'flex-end' }}>
                  <TextField className={s.grow} label="쿠팡 상품 URL" placeholder="https://www.coupang.com/vp/products/1234567890?itemId=…" value={url}
                    onChange={(e) => { setUrl(e.target.value); setParsed(null); }} error={parseErr ?? err?.fields.url} inputMode="url" />
                  <Button type="button" variant="secondary" onClick={() => void parse()} loading={parsing} disabled={!url.trim()}>파싱</Button>
                </div>
                {parsed && (
                  <div className={s.parsed}>
                    <span>상품 ID <b>{parsed.productId}</b>{parsed.itemId && <> · 옵션 {parsed.itemId}</>}{parsed.vendorItemId && <> · 판매자 상품 {parsed.vendorItemId}</>}</span>
                    <Badge tone="success">파싱됨</Badge>
                    <Chip>상세페이지는 요청하지 않음</Chip>
                  </div>
                )}
                {parsed?.existingProductId && !productId && (
                  <Alert tone="warning">이미 등록된 상품입니다: {parsed.existingProductName}. <Link href={`/products/new?productId=${encodeURIComponent(parsed.existingProductId)}`}>새 버전 만들기 →</Link></Alert>
                )}
                {parsed && (
                  <Alert tone="info">
                    파트너스 공식 API 미연결 — 수동 입력으로 진행합니다. ({PARTNERS_REASON_LABEL[parsed.partnersApi.reason]}) <Link href="/settings/commerce">커머스 계정 설정</Link>
                  </Alert>
                )}
              </Card>
              <Card>
                <h2 className={s.stepTitle}>2. 상품 정보 <Badge>정보 출처: 수동</Badge></h2>
                <div className={s.formGrid}>
                  <TextField className={s.full} label="상품명" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} error={err?.fields.name} required />
                  <TextField label="가격 (원)" inputMode="numeric" value={f.priceKrw} onChange={(e) => setF({ ...f, priceKrw: e.target.value })} hint="확인 시각은 저장할 때 자동 기록됩니다" error={err?.fields.priceKrw} />
                  <Select label="카테고리" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
                    {CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
                  </Select>
                  <TextField className={s.full} label="파트너스에서 만든 공식 링크" placeholder="https://link.coupang.com/a/xxxxx" value={f.officialLink}
                    onChange={(e) => setF({ ...f, officialLink: e.target.value })} hint="파트너스 단축 링크 형식만 받습니다. 링크는 따라가지 않습니다." error={err?.fields.officialLink} />
                </div>
                {f.category !== 'GENERAL' && <Alert tone="warning">일반 외 카테고리는 저장은 되지만 자동 제작 대상이 아니며 위저드에서 선택할 수 없습니다.</Alert>}
              </Card>
            </>
          )}

          {tab === 'OWN_PHOTO' && (
            <Card>
              <h2 className={s.stepTitle}>1. 기본 정보</h2>
              <div className={s.formGrid}>
                <TextField className={s.full} label="상품명" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} error={err?.fields.name} required />
                <Select label="상품 출처" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value as 'OWN' | 'AFFILIATE' })} disabled={!!productId}>
                  <option value="OWN">자사 상품</option>
                  <option value="AFFILIATE">제휴 상품을 직접 구매</option>
                </Select>
                <Select label="카테고리" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
                  {CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
                </Select>
                <TextField label="SKU" value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} error={err?.fields.variants} required />
                <TextField label="색상" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} />
                <TextField label="재질·규격" value={f.material} onChange={(e) => setF({ ...f, material: e.target.value })} />
                <TextField label="가격 (원, 선택)" inputMode="numeric" value={f.priceKrw} onChange={(e) => setF({ ...f, priceKrw: e.target.value })} />
              </div>
              {f.source === 'AFFILIATE' && <div className="row" style={{ marginTop: 8 }}><Badge tone="info">상품 출처: 쿠팡 제휴(직접 구매)</Badge><Badge>이미지 출처: 직접 촬영</Badge><Badge tone="warning">제휴 고지 필요</Badge></div>}
            </Card>
          )}

          {tab !== 'CLIENT' && (
            <Card>
              <h2 className={s.stepTitle}>{tab === 'COUPANG_URL' ? '3' : '2'}. 브랜드 · 권리</h2>
              <div className={s.formGrid}>
                <BrandPicker brands={brands.data!.brands} value={brandVersionId} onChange={setBrand} onCreated={brands.reload} canWrite={canWrite} />
                <RightsPicker rights={rights.data!.rights} value={rightsId} onChange={setRights} onCreated={rights.reload} canWrite={canWrite}
                  defaultSubject={tab === 'OWN_PHOTO' ? 'OWN_PHOTO' : 'PRODUCT'} label={tab === 'OWN_PHOTO' ? '촬영 이미지 권리' : '상품 권리 기록'} />
              </div>
              <TextArea label="금지 표현 (한 줄에 하나)" rows={2} value={f.forbidden} onChange={(e) => setF({ ...f, forbidden: e.target.value })} />
            </Card>
          )}

          {tab === 'OWN_PHOTO' && (
            <Card>
              <h2 className={s.stepTitle}>3. 각도별 사진</h2>
              <p className={`muted ${s.small}`}>단색 배경, 1000px 이상 권장. 저장 후 상품 화면에서 슬롯별 마스크(투명 PNG)를 올리고 승인하면, 승인된 투명 PNG만 합성(LOCKED_COMPOSITE) 입력이 됩니다.</p>
              {!rightsId && <Alert tone="info">먼저 촬영 이미지 권리 기록을 선택하세요.</Alert>}
              <div className={s.slots}>
                {ANGLES.map((a) => {
                  const p = photos[a];
                  return (
                    <div key={a} className={`${s.slot} ${p ? s.slotFilled : ''}`}>
                      <div className={s.slotHead}>{ANGLE_LABEL[a]}{a === 'IN_USE' && <span className="muted">선택</span>}</div>
                      {p ? <AssetImg id={p.id} alt={`${ANGLE_LABEL[a]} 사진`} /> : <div className={s.placeholder}>사진 없음</div>}
                      <FileButton label={p ? '바꾸기' : '업로드'} accept="image/png,image/jpeg,image/webp" disabled={!rightsId}
                        onFile={async (file) => { const up = await catalogApi.uploadAsset(file, { kind: 'PRODUCT_IMAGE', origin: 'OWN_PHOTO', rightsId, filename: file.name, angle: a }); setPhotos((x) => ({ ...x, [a]: up })); }} />
                      {p && <Button size="sm" variant="ghost" onClick={() => setPhotos((x) => { const n = { ...x }; delete n[a]; return n; })}>빼기</Button>}
                    </div>
                  );
                })}
              </div>
              <div className="row" style={{ marginTop: 8 }}><Button size="sm" variant="ghost" disabled title="검증된 세그멘테이션 모델이 레지스트리에 등록된 경우에만 사용할 수 있습니다">자동 분리 (모델 미등록)</Button></div>
            </Card>
          )}

          {tab !== 'CLIENT' && (
            <Card>
              <h2 className={s.stepTitle}>{tab === 'COUPANG_URL' ? '4. 상세페이지 문구 → 주장 후보' : '4. 주장 후보 (선택)'}</h2>
              <Alert tone="info">붙여 넣은 문구는 생성에 쓰이지 않습니다. 문장별 &lsquo;주장 후보&rsquo;로 저장되고, 증빙을 붙여 승인한 문구만 광고에 쓸 수 있습니다.</Alert>
              <TextArea label={tab === 'COUPANG_URL' ? '상세페이지에서 복사한 문구' : '상품 특징 문구'} rows={4} value={f.claimText} onChange={(e) => setF({ ...f, claimText: e.target.value })}
                placeholder="고속 15W 충전 지원. 갤럭시·아이폰 모두 호환." />
            </Card>
          )}

          {tab === 'COUPANG_URL' && (
            <Card>
              <h2 className={s.stepTitle}>5. 이미지</h2>
              <ProviderRefNote />
              <div className={s.slots}>
                {refs.map((r) => (
                  <div key={r.id} className={`${s.slot} ${s.refBox}`}>
                    <div className={s.slotHead}>공급자 참고용<Chip tone="warning">입력 금지</Chip></div>
                    <AssetImg id={r.id} alt="공급자 참고 이미지" />
                  </div>
                ))}
                <div className={s.slot}>
                  <div className={s.slotHead}>참고 이미지 추가</div>
                  <FileButton label="업로드" accept="image/png,image/jpeg,image/webp"
                    onFile={async (file) => { const up = await catalogApi.uploadAsset(file, { kind: 'PRODUCT_IMAGE', origin: 'PROVIDER_REFERENCE', filename: file.name }); setRefs((x) => [...x, up]); }} />
                </div>
              </div>
              <div className="row" style={{ marginTop: 8 }}>
                <Button variant="secondary" size="sm" onClick={() => { setTab('OWN_PHOTO'); setF((x) => ({ ...x, source: 'AFFILIATE' })); }} disabled={!!productId}>실물 사서 직접 촬영하기 →</Button>
                <span className={`muted ${s.small}`}>상품 출처 = 쿠팡 제휴 · 이미지 출처 = 직접 촬영 (분리 기록)</span>
              </div>
            </Card>
          )}
          {affiliate && tab !== 'CLIENT' && <p className={`muted ${s.small}`}>제휴 상품 영상에는 제휴 고지가 자동으로 붙습니다.</p>}
        </div>
      )}
    </>
  );
}
