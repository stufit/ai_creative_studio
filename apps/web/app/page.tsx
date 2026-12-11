export const dynamic = 'force-dynamic';

const API = process.env.ACS_API_URL ?? 'http://127.0.0.1:4000';

async function health(): Promise<{ status: string; phase?: number; paidProviders?: boolean; publishing?: boolean }> {
  try {
    const res = await fetch(`${API}/v1/health`, { cache: 'no-store' });
    return res.ok ? await res.json() : { status: `HTTP ${res.status}` };
  } catch {
    return { status: 'API 연결 안 됨' };
  }
}

export default async function Page() {
  const h = await health();
  return (
    <>
      <h1>Projects</h1>
      <p>Phase 1 뼈대입니다. 프로젝트 생성 위저드·검수 화면은 아직 구현되지 않았습니다.</p>
      <table cellPadding={6} style={{ borderCollapse: 'collapse' }}>
        <tbody>
          <tr><td>API</td><td>{h.status}</td></tr>
          <tr><td>유료 Provider</td><td>{h.paidProviders ? '활성' : '비활성 (관리자 승인 필요)'}</td></tr>
          <tr><td>SNS 발행</td><td>{h.publishing ? '활성' : '비활성 (Phase 1)'}</td></tr>
        </tbody>
      </table>
    </>
  );
}
