'use client';
import { useEffect, useRef, useState } from 'react';
import type { PublicLanding } from '../../lib/api-growth';
import s from './landing.module.css';

/**
 * Landing cards with a click beacon. The link is a plain <a> (rel="sponsored noopener"): the browser navigates only
 * because the visitor clicked it; the beacon never blocks or replaces the navigation. Nothing is stored on the device
 * (no cookie, no localStorage): consent for dwell time lives in memory for this page view only.
 * The link sends our origin as referrer (overriding the site-wide no-referrer header) so the partner sees the clicks come
 * from the registered activity page — nothing about the source is hidden.
 */
const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

function beacon(handle: string, body: Record<string, unknown>): void {
  const url = `/api/v1/public/landing/${encodeURIComponent(handle)}/events`;
  const data = JSON.stringify(body);
  try {
    if (navigator.sendBeacon?.(url, new Blob([data], { type: 'application/json' }))) return;
  } catch { /* fall through */ }
  void fetch(url, { method: 'POST', body: data, headers: { 'Content-Type': 'application/json' }, keepalive: true, credentials: 'omit' }).catch(() => {});
}

export function LandingCards({ handle, src, cards }: { handle: string; src: string | null; cards: PublicLanding['cards'] }) {
  const [consent, setConsent] = useState<boolean | null>(null);
  const started = useRef(Date.now());
  const sent = useRef(false);

  useEffect(() => {
    if (!consent) return;
    const send = () => {
      if (sent.current) return;
      sent.current = true;
      beacon(handle, { type: 'dwell', eventId: newId(), consent: true, dwellMs: Date.now() - started.current, src });
    };
    const onHide = () => { if (document.visibilityState === 'hidden') send(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', send);
    return () => { document.removeEventListener('visibilitychange', onHide); window.removeEventListener('pagehide', send); };
  }, [consent, handle, src]);

  return (
    <>
      {consent === null && (
        <div className={s.consent} role="region" aria-label="분석 동의">
          <p>이 페이지에 머문 시간을 익명으로 측정해도 될까요? 쿠키나 IP는 저장하지 않습니다. 거부해도 모든 기능을 쓸 수 있습니다.</p>
          <div className={s.consentActions}>
            <button type="button" className={s.ghost} onClick={() => setConsent(false)}>거부</button>
            <button type="button" className={s.primary} onClick={() => setConsent(true)}>동의</button>
          </div>
        </div>
      )}
      {cards.length === 0 ? <p className={s.empty}>지금 소개하는 상품이 없습니다.</p> : (
        <ul className={s.cards}>
          {cards.map((c) => (
            <li key={c.id} className={s.card}>
              <div className={s.cardBody}>
                <h2 className={s.cardTitle}>{c.title}</h2>
                {c.productName && c.productName !== c.title && <p className={s.product}>{c.productName}</p>}
                <p className={s.cardDisclosure}>{c.disclosure}</p>
              </div>
              {c.available && c.href ? (
                <div className={s.cardAction}>
                  <a className={s.primary} href={c.href} target="_blank" rel="sponsored noopener" referrerPolicy="strict-origin-when-cross-origin"
                    onClick={() => beacon(handle, { type: 'click', eventId: newId(), itemId: c.id, src, consent: consent === true })}>
                    상품 보기
                  </a>
                  <span className={s.host}>이동: {c.host}</span>
                </div>
              ) : (
                <div className={s.cardAction}><span className={s.unavailable}>현재 구매 불가{c.unavailableReason ? ` (${c.unavailableReason})` : ''}</span></div>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
