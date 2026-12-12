import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { AppShell } from '../../components/shell/AppShell';
import { Alert } from '../../components/ui';
import { getSession } from '../../lib/server-api';
import { SessionProvider } from '../../lib/session-context';

export const dynamic = 'force-dynamic';

/** Every page under (studio) requires a session; the API re-checks it on each call anyway. */
export default async function StudioLayout({ children }: { children: ReactNode }) {
  const s = await getSession();
  if (s.kind === 'unauthenticated') redirect('/login');
  if (s.kind === 'unavailable') {
    return <div className="auth-page"><div className="auth-card"><Alert tone="danger">API 서버에 연결할 수 없습니다. ({s.message}) API가 실행 중인지 확인하세요.</Alert></div></div>;
  }
  return (
    <SessionProvider me={s.me}>
      <AppShell>{children}</AppShell>
    </SessionProvider>
  );
}
