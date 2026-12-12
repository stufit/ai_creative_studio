'use client';
import { reviewApi } from '../../lib/api-review';
import { useApi } from '../../lib/hooks';
import { relative } from '../../lib/format';
import { EXECUTION_LABEL, FORMAT_LABEL, PURPOSE_LABEL } from '../../lib/labels';
import { Badge, EmptyState, ErrorState, Loading, PageHeader } from '../ui';

/** Projects waiting for a human review (REVIEW_REQUIRED). Readers see the list; actions live on the detail screen. */
export function ReviewList() {
  const { data, error, loading, reload } = useApi(() => reviewApi.list(), []);
  return (
    <>
      <PageHeader title="검수 대기" description="최종 렌더를 끝까지 보고 장면 단위로 고치거나 승인합니다." />
      {loading && !data && <Loading />}
      {error && <ErrorState message={error} onRetry={reload} />}
      {data && data.items.length === 0 && <EmptyState title="검수할 영상이 없습니다">렌더가 끝난 영상이 여기에 나타납니다.</EmptyState>}
      {data && data.items.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>영상</th><th>구분</th><th>장면</th><th>QA 평균</th><th>하드 실패</th><th>갱신</th></tr></thead>
            <tbody>
              {data.items.map((x) => (
                <tr key={x.id}>
                  <td><a href={`/review/${encodeURIComponent(x.id)}`}>{x.title}</a></td>
                  <td>{PURPOSE_LABEL[x.purpose] ?? x.purpose} · {FORMAT_LABEL[x.format] ?? x.format} · {EXECUTION_LABEL[x.executionMode] ?? x.executionMode}</td>
                  <td>{x.sceneCount}</td>
                  <td title={x.qaAverage === null ? '데이터 없음' : undefined}>{x.qaAverage ?? '—'}</td>
                  <td>{x.hardFailCount ? <Badge tone="danger">{x.hardFailCount}건</Badge> : <Badge tone="success">없음</Badge>}</td>
                  <td>{relative(x.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
