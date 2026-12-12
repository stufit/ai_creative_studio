'use client';
import { type DependencyList, useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, errorMessage } from './api';

/**
 * Load data on mount (and when deps change). `data` stays null until the first success; on error `error` is a Korean
 * message and the previous data is kept, so a screen never replaces unknown numbers with guesses (ARCH §9.3).
 */
export function useApi<T>(load: (signal: AbortSignal) => Promise<T>, deps: DependencyList = []): {
  data: T | null; error: string | null; status: number | null; loading: boolean; reload: () => Promise<void>; setData: (d: T) => void;
} {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const ctrl = useRef<AbortController | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const reload = useCallback(async () => {
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    setLoading(true);
    try {
      const d = await loadRef.current(c.signal);
      if (!c.signal.aborted) { setData(d); setError(null); setStatus(200); }
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') return;
      setError(errorMessage(e));
      setStatus(e instanceof ApiError ? e.status : 0);
    } finally {
      if (!c.signal.aborted) setLoading(false);
    }
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void reload(); return () => ctrl.current?.abort(); }, deps);
  return { data, error, status, loading, reload, setData };
}

/** Run `fn` now and every `ms` while the tab is visible (5 s board refresh, badge counters). */
export function usePolling(fn: (signal: AbortSignal) => Promise<void>, ms: number, deps: DependencyList = []): void {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    const c = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') await fnRef.current(c.signal).catch(() => {});
      if (!c.signal.aborted) timer = setTimeout(tick, ms);
    };
    void tick();
    return () => { c.abort(); if (timer) clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms, ...deps]);
}

/** Viewport width below the mobile breakpoint (768px, §4.1). False during SSR. */
export function useIsMobile(): boolean {
  const [m, setM] = useState(false);
  useEffect(() => {
    const q = window.matchMedia('(max-width: 767px)');
    const on = () => setM(q.matches);
    on();
    q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, []);
  return m;
}
