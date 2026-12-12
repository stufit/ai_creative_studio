'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { ApiError, api, errorMessage } from '../../lib/api';

export function LoginForm({ next, showDemoHint }: { next: string; showDemoHint: boolean }) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Until React has hydrated, a submit would be a native form post; keep the button disabled so credentials never leave via the URL.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !password) { setError('이메일과 비밀번호를 입력하세요.'); return; }
    setBusy(true);
    try {
      await api.auth.login(email.trim(), password);
      router.replace(next);
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? '이메일 또는 비밀번호가 올바르지 않습니다.' : errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <Card className="auth-card">
      <div className="auth-card__head">
        <span className="shell__brand" style={{ padding: 0 }}><span className="shell__brand-mark" aria-hidden>AI</span>AI Creative Studio</span>
        <h1 style={{ fontSize: 'var(--text-xl)' }}>로그인</h1>
      </div>
      <form className="stack" method="post" onSubmit={submit} noValidate>
        {error && <Alert tone="danger">{error}</Alert>}
        <TextField label="이메일" type="email" name="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <TextField label="비밀번호" type="password" name="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        <Button type="submit" block loading={busy} disabled={!ready}>로그인</Button>
        {showDemoHint && (
          <p className="field__hint">개발용 가상 계정: owner@demo.local · operator@demo.local · viewer@demo.local · client@demo.local (비밀번호는 ACS_DEV_PASSWORD, 기본값 demo1234)</p>
        )}
      </form>
    </Card>
  );
}
