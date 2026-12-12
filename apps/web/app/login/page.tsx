import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getSession } from '../../lib/server-api';
import { LoginForm } from './LoginForm';

export const metadata: Metadata = { title: '로그인' };
export const dynamic = 'force-dynamic';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  // Only same-site paths: never bounce to another origin after login.
  const target = next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
  if ((await getSession()).kind === 'ok') redirect(target);
  return (
    <div className="auth-page">
      <LoginForm next={target} showDemoHint={process.env.NODE_ENV !== 'production'} />
    </div>
  );
}
