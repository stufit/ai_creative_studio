import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { LandingCards } from '../../../components/growth/LandingCards';
import s from '../../../components/growth/landing.module.css';
import type { PublicLanding } from '../../../lib/api-growth';

/**
 * Public profile-link landing page (§5.11, §11-D2). Outside the (studio) group: no session, no cookies. It never
 * redirects: the visitor clicks a card's plain link to the official partner URL. The API answers 404 unless the page is
 * registered as a Partners activity page, and so does this route.
 */
export const dynamic = 'force-dynamic';
export const metadata: Metadata = { robots: { index: false, follow: false } };

const API = process.env.ACS_API_URL ?? 'http://127.0.0.1:4000';

async function load(handle: string, src: string | undefined): Promise<PublicLanding | null> {
  const qs = src ? `?src=${encodeURIComponent(src)}` : '';
  try {
    const res = await fetch(`${API}/v1/public/landing/${encodeURIComponent(handle)}${qs}`, { cache: 'no-store', headers: { Accept: 'application/json' }, redirect: 'error' });
    if (!res.ok) return null;
    return (await res.json()) as PublicLanding;
  } catch {
    return null;
  }
}

export default async function LandingPage({ params, searchParams }: { params: Promise<{ handle: string }>; searchParams: Promise<{ src?: string | string[] }> }) {
  const { handle } = await params;
  const sp = await searchParams;
  const src = typeof sp.src === 'string' && /^(yt|ig|tt|ot)$/.test(sp.src) ? sp.src : undefined;
  const page = await load(handle, src);
  if (!page) notFound();
  return (
    <main className={s.page}>
      <header className={s.header}>
        <h1 className={s.title}>{page.title}</h1>
        <p className={s.disclosure} role="note">{page.disclosure}</p>
      </header>
      <LandingCards handle={page.handle} src={src ?? null} cards={page.cards} />
      <footer className={s.footer}>
        <p>상품 버튼을 누르면 표시된 주소의 공식 판매 페이지로 이동합니다. 이 페이지는 자동으로 이동시키지 않으며 쿠키를 저장하지 않습니다.</p>
      </footer>
    </main>
  );
}
