'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useState } from 'react';
import { api, apiFetch } from '../../lib/api';
import { usePolling } from '../../lib/hooks';
import { ROLE_LABEL } from '../../lib/roles';
import { useSession } from '../../lib/session-context';
import { Button } from '../ui';
import { BOTTOM_TABS, NAV, type NavItem, isActive } from './nav';

interface NavCounts { review: number | null; notifications: number | null }

function CountBadge({ n }: { n: number | null | undefined }) {
  if (!n) return null;
  return <span className="nav-count" aria-label={`${n}건`}>{n > 99 ? '99+' : n}</span>;
}

export function AppShell({ children }: { children: ReactNode }) {
  const me = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [counts, setCounts] = useState<NavCounts | null>(null);
  useEffect(() => setOpen(false), [pathname]);
  // Badge counters; on error the badges simply disappear (never guessed as 0).
  usePolling(async (signal) => {
    try { setCounts(await apiFetch<NavCounts>('/v1/nav/counts', { signal })); } catch { setCounts(null); }
  }, 15_000, [pathname]);

  async function logout() {
    setLeaving(true);
    try { await api.auth.logout(); } finally { router.replace('/login'); router.refresh(); }
  }
  const role = me.workspace.role;
  const visible = (i: NavItem) => !i.roles || (!!role && i.roles.includes(role));

  return (
    <div className="shell" data-nav-open={open}>
      <a className="skip-link" href="#main">본문으로 건너뛰기</a>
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
          {NAV.map((g, gi) => {
            const items = g.items.filter(visible);
            if (!items.length) return null;
            return (
              <div className="nav-group" key={gi}>
                {g.label && <div className="nav-group__label">{g.label}</div>}
                <ul>
                  {items.map((n) => (
                    <li key={n.href}>
                      {n.disabled ? (
                        <span className="nav-link nav-link--disabled" aria-disabled="true" title="고객사 광고는 후속 범위입니다">{n.label}</span>
                      ) : (
                        <Link href={n.href} className={`nav-link${n.indent ? ' nav-link--indent' : ''}`} aria-current={isActive(pathname, n.href) ? 'page' : undefined}>
                          <span>{n.label}</span>{n.badge && <CountBadge n={counts?.[n.badge]} />}
                        </Link>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </nav>
        {/* Compact account row: the nav above keeps the remaining height and scrolls on its own (운영 menu stays reachable). */}
        <div className="shell__account">
          <div className="shell__account-who" title={me.user.email ?? undefined}>
            <span className="shell__account-name">{me.user.displayName}</span>
            <span className="shell__account-meta">{role ? ROLE_LABEL[role] : ''}{role ? ' · ' : ''}{me.user.email}</span>
          </div>
          <Button variant="ghost" size="sm" onClick={logout} loading={leaving}>로그아웃</Button>
        </div>
      </aside>
      <div className="shell__main">
        <main className="shell__content" id="main">{children}</main>
      </div>
      <nav className="bottom-tabs" aria-label="하단 메뉴">
        {BOTTOM_TABS.map((t) => (
          <Link key={t.href} href={t.href} className="bottom-tabs__item" aria-current={isActive(pathname, t.href) ? 'page' : undefined}>
            <span>{t.label}</span>{t.badge && <CountBadge n={counts?.[t.badge]} />}
          </Link>
        ))}
      </nav>
    </div>
  );
}
