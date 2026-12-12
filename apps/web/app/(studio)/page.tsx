import { Card, PageHeader } from '../../components/ui';
import { serverFetch } from '../../lib/server-api';
import type { Health } from '../../lib/types';

export const dynamic = 'force-dynamic';

async function health(): Promise<Health> {
  try {
    const res = await serverFetch('/v1/health');
    return res.ok ? ((await res.json()) as Health) : { status: `HTTP ${res.status}` };
  } catch {
    return { status: 'API 연결 안 됨' };
  }
}

/** Placeholder home. Feature screens arrive with the web UX spec. */
export default async function HomePage() {
  const h = await health();
  return (
    <>
      <PageHeader title="홈" description="화면 구성은 웹 UX 설계서 확정 후 추가됩니다." />
      <Card>
        <h2 className="visually-hidden">시스템 상태</h2>
        <dl className="kv">
          <dt>API</dt><dd>{h.status}</dd>
          <dt>저장소</dt><dd>{h.store === 'postgresql' ? 'PostgreSQL' : h.store === 'in-memory' ? '메모리 (개발용)' : '-'}</dd>
          <dt>유료 공급자</dt><dd>{h.paidProviders ? '활성' : '비활성 (관리자 승인 필요)'}</dd>
          <dt>SNS 발행</dt><dd>{h.publishing ? '활성' : '비활성'}</dd>
        </dl>
      </Card>
    </>
  );
}
