'use client';
import Link from 'next/link';
import { CATEGORY_LABEL, INFO_SOURCE_LABEL, catalogApi } from '../../lib/api-catalog';
import { NULL_TEXT, kst, num } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { PRODUCT_SOURCE_LABEL } from '../../lib/labels';
import { useSession } from '../../lib/session-context';
import { Badge, Chip, EmptyState, ErrorState, Loading, PageHeader } from '../ui';
import s from './catalog.module.css';

/** 상품 목록 (W06). Source (who sells) and image origin (what may enter a video) are shown separately (§2.2). */
export function ProductsList() {
  const me = useSession();
  const { data, error, reload } = useApi((signal) => catalogApi.products(signal));
  const canWrite = me.can('catalog.write');
  return (
    <>
      <PageHeader title="상품" description="쿠팡 제휴 · 자사 상품. 상품 정보는 수동 입력이며 쿠팡 페이지는 요청하지 않습니다."
        actions={canWrite ? <Link className="btn btn--primary" href="/products/new">새 상품</Link> : undefined} />
      {error && !data && <ErrorState message={error} onRetry={() => void reload()} />}
      {!data && !error && <Loading />}
      {data && !data.products.length && (
        <EmptyState title="등록된 상품이 없습니다" action={canWrite ? <Link className="btn btn--primary" href="/products/new">새 상품 등록</Link> : undefined}>
          쿠팡 상품 URL 또는 직접 촬영한 사진으로 등록하세요.
        </EmptyState>
      )}
      {data && !!data.products.length && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>상품</th><th>출처</th><th>정보 출처</th><th>가격</th><th>합성 입력</th><th>버전</th><th>등록</th></tr></thead>
            <tbody>
              {data.products.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link href={`/products/${encodeURIComponent(p.id)}`}>{p.name}</Link>
                    <div className={s.chips}>
                      {p.latest && <Chip>{CATEGORY_LABEL[p.latest.category] ?? p.latest.category}</Chip>}
                      {!p.autoProductionEligible && <Chip tone="warning" title="일반 외 카테고리는 저장만 되고 위저드에서 선택할 수 없습니다">자동 제작 대상 아님</Chip>}
                      {p.pendingDerivativeCount > 0 && <Chip tone="info">마스크 승인 대기 {p.pendingDerivativeCount}</Chip>}
                    </div>
                  </td>
                  <td><Badge tone={p.source === 'AFFILIATE' ? 'info' : 'neutral'}>{PRODUCT_SOURCE_LABEL[p.source] ?? p.source}</Badge></td>
                  <td>{p.latest ? INFO_SOURCE_LABEL[p.latest.infoSource] ?? p.latest.infoSource : NULL_TEXT}</td>
                  <td>{p.latest?.priceKrw ? `${num(Number(p.latest.priceKrw))}원` : NULL_TEXT}</td>
                  <td>{p.compositeInputCount > 0 ? <Badge tone="success">{p.compositeInputCount}장</Badge> : <Badge tone="warning">없음</Badge>}</td>
                  <td>v{p.latest?.versionNo ?? NULL_TEXT}</td>
                  <td className={s.small}>{kst(p.createdAt, 'date')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
