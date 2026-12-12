'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { ROLE_LABEL } from '../../lib/roles';
import { useSession } from '../../lib/session-context';
import { Badge, Button } from '../ui';

/**
 * Menu slot. Intentionally empty until the web UX spec defines the information architecture;
 * add { href, label } entries here and the sidebar renders them.
 */
export const NAV_ITEMS: { href: string; label: string }[] = [];

export function AppShell({ children }: { children: ReactNode }) {
  const me = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => setOpen(false), [pathname]);

  async function logout() {
    setLeaving(true);
    try { await api.auth.logout(); } finally { router.replace('/login'); router.refresh(); }
  }

  return (
    <div className="shell" data-nav-open={open}>
      <header className="shell__topbar">
        <Button variant="ghost" size="sm" aria-expanded={open} aria-controls="app-sidebar" onClick={() => setOpen((v) => !v)}>
          <span aria-hidden>☰</span><span className="visually-hidden">메뉴 열기</span>
        </Button>
        <Link href="/" className="shell__brand"><span className="shell__brand-mark" aria-hidden>AI</span>AI Creative Studio</Link>
        <span style={{ width: 40 }} aria-hidden />
      </header>
      <button type="button" className="shell__backdrop" aria-label="메뉴 닫기" onClick={() => setOpen(false)} tabIndex={open ? 0 : -1} />
      <aside className="shell__sidebar" id="app-sidebar">
        <Link href="/" className="shell__brand"><span className="shell__brand-mark" aria-hidden>AI</span>AI Creative Studio</Link>
        <nav className="shell__nav" aria-label="주 메뉴">
          {NAV_ITEMS.length ? (
            <ul>{NAV_ITEMS.map((n) => <li key={n.href}><Link href={n.href} aria-current={pathname.startsWith(n.href) ? 'page' : undefined}>{n.label}</Link></li>)}</ul>
          ) : <div className="shell__nav-placeholder" data-testid="nav-placeholder" />}
        </nav>
        <div className="shell__account">
          <span className="shell__account-name">{me.user.displayName}</span>
          <span className="muted">{me.user.email}</span>
          <span className="row">
            {me.workspace.role && <Badge tone="primary">{ROLE_LABEL[me.workspace.role]}</Badge>}
            <span className="muted mono" title="워크스페이스">{me.workspace.id}</span>
          </span>
          <Button variant="secondary" size="sm" onClick={logout} loading={leaving}>로그아웃</Button>
        </div>
      </aside>
      <div className="shell__main">
        <main className="shell__content" id="main">{children}</main>
      </div>
    </div>
  );
}
