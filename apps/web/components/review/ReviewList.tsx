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
      <PageHeader title="영상 검수" description="최종 영상을 확인하고, 검수가 끝난 영상의 게시 승인을 진행합니다." />
      {loading && !data && <Loading />}
      {error && <ErrorState message={error} onRetry={reload} />}
      {data && data.items.length === 0 && <EmptyState title="검수할 영상이 없습니다">렌더가 끝난 영상이 여기에 나타납니다.</EmptyState>}
      {data && data.items.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>영상</th><th>상태</th><th>구분</th><th>장면</th><th>QA 평균</th><th>하드 실패</th><th>갱신</th></tr></thead>
            <tbody>
              {data.items.map((x) => (
                <tr key={x.id}>
                  <td><a href={`/review/${encodeURIComponent(x.id)}`}>{x.title}</a></td>
                  <td>{x.reviewStatus === 'COMPLETED'
                    ? <div className="row"><Badge tone="success">검수 완료</Badge><Badge>게시 미승인</Badge></div>
                    : <Badge tone="warning">검수 대기</Badge>}</td>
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
