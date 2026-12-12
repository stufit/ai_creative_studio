'use client';
import Link from 'next/link';
import { useState } from 'react';
import { errorMessage } from '../../lib/api';
import { type Asset, CANDIDATE_SOURCE_LABEL, type Candidate, EXPIRY_LABEL, type ProductRef, REVIEW_LABEL, RISK_LABEL, catalogApi, reviewTone } from '../../lib/api-catalog';
import { fromKstInput, kst } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { useSession } from '../../lib/session-context';
import { Alert, Badge, Button, Chip, EmptyState, ErrorState, Loading, Modal, PageHeader, Select, Tabs, TextField } from '../ui';
import { FileButton } from './bits';
import s from './catalog.module.css';

type Tab = 'CANDIDATES' | 'PENDING' | 'APPROVED' | 'ALL';

/**
 * W07 주장·증빙 (§5.7). Candidates (untrusted copy) become claims only with evidence + a human-written final text, and
 * a claim is usable only after a person approves it. AI output and provider images are refused as evidence (server).
 */
export function ClaimsView() {
  const me = useSession();
  const canWrite = me.can('catalog.write');
  const [tab, setTab] = useState<Tab>('CANDIDATES');
  const cands = useApi((signal) => catalogApi.candidates({ state: 'CANDIDATE' }, signal));
  const claims = useApi((signal) => catalogApi.claims({}, signal));
  const [promote, setPromote] = useState<(Candidate & { product: ProductRef | null }) | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  async function act(fn: () => Promise<unknown>, ok: string) {
    setMsg(null);
    try { await fn(); setMsg({ tone: 'success', text: ok }); await Promise.all([cands.reload(), claims.reload()]); } catch (e) { setMsg({ tone: 'danger', text: errorMessage(e) }); }
  }
  const list = (claims.data?.claims ?? []).filter((c) => tab === 'ALL' || c.status === tab);
  const pendingCount = claims.data?.claims.filter((c) => c.status === 'PENDING').length ?? 0;

  return (
    <>
      <PageHeader title="주장·증빙" description="상세페이지 문구는 후보일 뿐입니다. 증빙을 붙이고 사람이 쓴 최종 문구로 승인한 주장만 광고에 쓰입니다." />
      <Tabs label="주장 목록" value={tab} onChange={setTab} tabs={[
        { key: 'CANDIDATES', label: `후보${cands.data ? ` ${cands.data.candidates.length}` : ''}` },
        { key: 'PENDING', label: `검토 대기${claims.data ? ` ${pendingCount}` : ''}` },
        { key: 'APPROVED', label: '승인' }, { key: 'ALL', label: '전체' },
      ]} />
      <div className="stack" style={{ marginTop: 12 }}>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        {tab === 'CANDIDATES' && (
          <>
            {cands.error && !cands.data && <ErrorState message={cands.error} onRetry={() => void cands.reload()} />}
            {!cands.data && !cands.error && <Loading />}
            {cands.data && !cands.data.candidates.length && <EmptyState title="처리할 후보가 없습니다">상품 등록 시 붙여 넣은 문구가 여기에 문장별로 나타납니다.</EmptyState>}
            {cands.data && !!cands.data.candidates.length && (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>후보 문장</th><th>출처</th><th>상품</th><th>분류</th><th>상태</th><th /></tr></thead>
                  <tbody>
                    {cands.data.candidates.map((c) => (
                      <tr key={c.id}>
                        <td>{c.text}</td>
                        <td className={s.small}>{CANDIDATE_SOURCE_LABEL[c.source]}</td>
                        <td className={s.small}>{c.product ? <Link href={`/products/${encodeURIComponent(c.product.productId)}`}>{c.product.name} v{c.product.versionNo}</Link> : '—'}</td>
                        <td><span className={s.chips}>{c.riskTags.length ? c.riskTags.map((t) => <Chip key={t} tone={t === 'LOWEST_PRICE' ? 'danger' : 'warning'}>{RISK_LABEL[t] ?? t}</Chip>) : <Chip>일반</Chip>}</span></td>
                        <td>{c.blocked ? <Badge tone="danger">기본 차단</Badge> : <Badge tone="warning">증빙 필요</Badge>}</td>
                        <td>
                          {canWrite && (
                            <div className="row">
                              <Button size="sm" disabled={c.blocked} title={c.blocked ? '최저가 등 기본 차단 분류는 주장으로 승인할 수 없습니다' : undefined} onClick={() => setPromote(c)}>증빙 붙이기</Button>
                              <Button size="sm" variant="ghost" onClick={() => void act(() => catalogApi.dismiss(c.id), '후보를 제외했습니다.')}>제외</Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
        {tab !== 'CANDIDATES' && (
          <>
            {claims.error && !claims.data && <ErrorState message={claims.error} onRetry={() => void claims.reload()} />}
            {!claims.data && !claims.error && <Loading />}
            {claims.data && !list.length && <EmptyState title="해당하는 주장이 없습니다" />}
            {claims.data && !!list.length && (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>승인 문구</th><th>상품 · SKU</th><th>증빙</th><th>유효기간</th><th>상태</th><th /></tr></thead>
                  <tbody>
                    {list.map((c) => (
                      <tr key={c.id}>
                        <td>{c.approvedText}</td>
                        <td className={s.small}>{c.product ? <Link href={`/products/${encodeURIComponent(c.product.productId)}`}>{c.product.name} v{c.product.versionNo}</Link> : '—'}
                          {' · '}{c.variantId ? c.product?.variants.find((v) => v.id === c.variantId)?.sku ?? '—' : '전체 SKU'}</td>
                        <td className={s.small}>{c.evidenceAssetId ? <a href={catalogApi.assetUrl(c.evidenceAssetId)} target="_blank" rel="noreferrer">증빙 보기</a> : <Badge tone="danger">증빙 없음</Badge>}</td>
                        <td className={s.small}>{c.expiresAt ? kst(c.expiresAt, 'date') : '기한 없음'}{c.expiry && <> <Badge tone="warning">{EXPIRY_LABEL[c.expiry]}</Badge></>}</td>
                        <td><Badge tone={reviewTone(c.status)}>{REVIEW_LABEL[c.status]}</Badge></td>
                        <td>
                          {canWrite && c.status === 'PENDING' && (
                            <div className="row">
                              <Button size="sm" disabled={!c.evidenceAssetId} onClick={() => void act(() => catalogApi.reviewClaim(c.id, { decision: 'APPROVED' }), '주장을 승인했습니다.')}>승인</Button>
                              <Button size="sm" variant="ghost" onClick={() => void act(() => catalogApi.reviewClaim(c.id, { decision: 'REJECTED' }), '주장을 거부했습니다.')}>거부</Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
      {promote && <PromoteModal cand={promote} onClose={() => setPromote(null)} onDone={async () => { setPromote(null); setMsg({ tone: 'success', text: '주장을 만들었습니다. 검토 대기에서 승인하면 광고에 쓸 수 있습니다.' }); await Promise.all([cands.reload(), claims.reload()]); }} />}
    </>
  );
}

function PromoteModal({ cand, onClose, onDone }: { cand: Candidate & { product: ProductRef | null }; onClose: () => void; onDone: () => Promise<void> }) {
  const [text, setText] = useState(cand.text.replace(/[!！]+$/, ''));
  const [variantId, setVariant] = useState(cand.variantId ?? '');
  const [expires, setExpires] = useState('');
  const [evidence, setEvidence] = useState<Asset | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal open title="증빙 붙여 주장 만들기" onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>취소</Button>
      <Button loading={busy} disabled={!evidence || !text.trim()} onClick={async () => {
        setBusy(true); setErr(null);
        try { await catalogApi.promote(cand.id, { evidenceAssetId: evidence!.id, approvedText: text.trim(), variantId: variantId || null, expiresAt: fromKstInput(expires) }); await onDone(); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
      }}>주장 만들기 (검토 대기)</Button>
    </>}>
      <div className="stack">
        <p className={s.quote}>{cand.text}</p>
        {err && <Alert tone="danger">{err}</Alert>}
        <TextField label="승인 문구 (사람이 쓴 최종 문구)" value={text} onChange={(e) => setText(e.target.value)} maxLength={300} />
        {cand.product && (
          <Select label="적용 SKU" value={variantId} onChange={(e) => setVariant(e.target.value)}>
            <option value="">전체 SKU</option>
            {cand.product.variants.map((v) => <option key={v.id} value={v.id}>{v.sku}</option>)}
          </Select>
        )}
        <TextField label="유효기간 (선택)" type="datetime-local" value={expires} onChange={(e) => setExpires(e.target.value)} />
        <div className="stack" style={{ gap: 4 }}>
          <span className="field__label">증빙 파일 (시험성적서·실측 사진·PDF)</span>
          <div className="row">
            <FileButton label={evidence ? '다른 파일' : '파일 선택'} accept="image/png,image/jpeg,image/webp,application/pdf"
              onFile={async (f) => setEvidence(await catalogApi.uploadAsset(f, { kind: 'EVIDENCE', filename: f.name }))} />
            {evidence && <span className={s.small}>{evidence.filename ?? '업로드됨'} · {evidence.mime}</span>}
          </div>
          <span className={`muted ${s.small}`}>AI가 만든 문장·이미지나 공급자 이미지는 증빙이 될 수 없습니다.</span>
        </div>
      </div>
    </Modal>
  );
}
