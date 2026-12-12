'use client';
import { useEffect, useRef, useState } from 'react';
import { duration, shortHash } from '../../lib/format';
import type { ReviewRender } from '../../lib/api-review';
import s from './review.module.css';

/**
 * Result player. Tracks how much of the render was actually watched: `onWatched` fires only after playback reached the
 * end without skipping ahead (P1-WEB-07: approve only after a full watch). Phase-1 renders are mock placeholders (no
 * media file), so the player simulates playback over the probe's duration and shows the probe instead of a picture.
 */
export function ReviewPlayer({ render, durationSec, src, onWatched, fullscreen }: {
  render: ReviewRender; durationSec: number; src?: string; onWatched: () => void; fullscreen?: boolean;
}) {
  const totalMs = Math.max(1000, Number(render.probe?.durationMs) || durationSec * 1000);
  const [pos, setPos] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [done, setDone] = useState(false);
  const watched = useRef(0); // furthest point reached by continuous playback
  const video = useRef<HTMLVideoElement | null>(null);

  // reset when the render changes (a new version needs a new full watch)
  useEffect(() => { setPos(0); setPlaying(false); setDone(false); watched.current = 0; }, [render.id]);

  useEffect(() => {
    if (src || !playing) return;
    const started = Date.now() - pos;
    const timer = setInterval(() => {
      const p = Math.min(totalMs, Date.now() - started);
      watched.current = Math.max(watched.current, p);
      setPos(p);
      if (p >= totalMs) { setPlaying(false); finish(); }
    }, 100);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, src, totalMs]);

  const finish = () => {
    if (watched.current >= totalMs * 0.98 && !done) { setDone(true); onWatched(); }
  };

  const pct = Math.round((pos / totalMs) * 100);
  return (
    <div className={fullscreen ? `${s.player} ${s.playerFull}` : s.player}>
      {src ? (
        <video ref={video} src={src} controls playsInline className={s.video}
          onTimeUpdate={(e) => {
            const v = e.currentTarget, ms = v.currentTime * 1000;
            // count only continuous progress (seeking forward does not count as watched)
            if (ms - watched.current < 1500) watched.current = Math.max(watched.current, ms);
            setPos(ms);
          }}
          onEnded={finish} />
      ) : (
        <div className={s.mockFrame} aria-label="결과 영상 (모의 렌더)">
          <span className={s.mockBadge}>모의 렌더 · 실제 영상 아님</span>
          <div className={s.mockMeta}>
            <b>v{render.version}</b> · sha256 {shortHash(render.sha256)}<br />
            {render.probe ? `${render.probe.width ?? '—'}×${render.probe.height ?? '—'} · ${render.probe.fps ?? '—'}fps · ${duration(totalMs / 1000)}` : '프로브 정보 없음'}
          </div>
          <div className={s.mockTime}>{duration(pos / 1000)} / {duration(totalMs / 1000)}</div>
        </div>
      )}
      {!src && (
        <div className={s.controls}>
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => { if (pos >= totalMs) { setPos(0); } setPlaying((x) => !x); }}>
            {playing ? '일시정지' : pos >= totalMs ? '다시 재생' : '▶ 재생'}
          </button>
          <div className={s.progress} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="재생 위치">
            <span style={{ width: `${pct}%` }} />
          </div>
        </div>
      )}
      <div className={s.watchState} role="status">{done ? '✓ 끝까지 재생함' : '끝까지 재생해야 승인할 수 있습니다'}</div>
    </div>
  );
}
