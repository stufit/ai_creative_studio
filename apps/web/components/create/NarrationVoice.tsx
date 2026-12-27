'use client';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { EXPLAINER_VOICES, NARRATION_SAMPLE, NARRATION_SAMPLE_LIMIT, koreanNarrationVoice } from '@acs/contracts/src/narration';
import { API_BASE, ApiError, apiFetch, errorMessage } from '../../lib/api';
import { useApi } from '../../lib/hooks';
import { useSession } from '../../lib/session-context';
import { Button, Checkbox, Select } from '../ui';
import s from './create.module.css';

const sampleError = (e: unknown) => e instanceof ApiError && e.reason?.startsWith('VOICE_') ? e.message : errorMessage(e);

export function NarrationVoice({ value, onChange, voices = EXPLAINER_VOICES, defaultVoice = 'F4', excerpt, error }: {
  value: string; onChange?: (id: string) => void; voices?: readonly string[]; defaultVoice?: string; excerpt?: string; error?: string;
}) {
  const me = useSession();
  const canPreview = me.can('project.create');
  const scope = `${me.workspace.id}:${me.user.id}`;
  const catalog = useApi((signal) => canPreview
    ? apiFetch<{ voices: { id: string; available: boolean }[] }>('/v1/narration/voices', { signal })
    : Promise.resolve({ voices: [] }), [scope, canPreview]);
  const available = (id: string) => catalog.data?.voices.some((v) => v.id === id && v.available) === true;
  const [useExcerpt, setUseExcerpt] = useState(false);
  const [state, setState] = useState<'idle' | 'loading' | 'ready'>('idle');
  const [failure, setFailure] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const pending = useRef<AbortController | null>(null);
  const objectUrl = useRef<string | null>(null);
  const statusId = useId();
  const line = [...(excerpt ?? '').trim().replace(/\s+/g, ' ')].slice(0, NARRATION_SAMPLE_LIMIT).join('');
  const canSampleLine = /\p{Script=Hangul}/u.test(line);
  const sample = useExcerpt && canSampleLine ? line : NARRATION_SAMPLE;
  const release = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    const player = audio.current;
    if (player?.hasAttribute('src')) {
      player.pause();
      player.removeAttribute('src');
      player.load();
    }
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    objectUrl.current = null;
  }, []);
  const stop = useCallback(() => {
    release();
    setState('idle');
    setFailure(null);
  }, [release]);
  useEffect(() => {
    stop();
    return release;
  }, [value, sample, scope, stop, release]);

  const listen = async () => {
    stop();
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setState('loading');
    try {
      const { id } = await apiFetch<{ id: string }>('/v1/narration/previews', { method: 'POST', body: { voiceProfileId: value, text: sample }, signal });
      for (let attempt = 0; attempt < 160 && !signal.aborted; attempt++) {
        const response = await fetch(`${API_BASE}/v1/narration/previews/${encodeURIComponent(id)}`, { signal, cache: 'no-store' });
        if (!response.ok) {
          const error = await response.json().catch(() => ({}));
          throw new ApiError(response.status, error.code, error.message, [], error.reason);
        }
        if (response.headers.get('content-type')?.startsWith('audio/wav')) {
          const blob = await response.blob();
          const player = audio.current;
          if (signal.aborted || !player) return;
          objectUrl.current = URL.createObjectURL(blob);
          player.src = objectUrl.current;
          setState('ready');
          // Mobile autoplay policy may require a second tap on the native controls.
          void player.play().catch(() => undefined);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 850));
      }
      if (!signal.aborted) throw new ApiError(503, 'DEPENDENCY', '음성 샘플 준비가 지연되었습니다. 다시 시도하세요.', [], 'VOICE_PREVIEW_TIMEOUT');
    } catch (e) {
      if (signal.aborted) return;
      setState('idle');
      setFailure(sampleError(e));
    }
  };

  const loading = catalog.loading && !catalog.data;
  const disabled = !canPreview || loading || !!catalog.error || !available(value);
  const status = !canPreview ? '미리 듣기에는 제작 권한이 필요합니다.' : loading ? '설치된 음성을 확인하는 중…' :
    catalog.error ? catalog.error : !available(value) ? '선택한 음성의 로컬 모델을 사용할 수 없습니다.' :
      state === 'loading' ? '음성 샘플을 준비하는 중…' : state === 'ready' ? '음성 샘플을 재생할 수 있습니다.' : '';
  const label = (id: string) => koreanNarrationVoice(id)?.label ?? id;

  return <div className={s.voicePicker}>
    {onChange ? <Select label="내레이션 음성" value={value} error={error} disabled={!canPreview}
      onChange={(e) => { stop(); onChange(e.target.value); }}>
      {(!voices.includes(value) ? [value, ...voices] : voices).map((id) => (
        <option key={id} value={id} disabled={id !== value && id !== defaultVoice && !available(id)}>
          {label(id)}{id === defaultVoice ? ' (기본)' : ''}{!loading && canPreview && !available(id) ? ' · 사용 불가' : ''}
        </option>
      ))}
    </Select> : <p className="field__label">내레이션 음성 · {label(value)}</p>}
    {canSampleLine && <Checkbox label="대본 일부로 미리 듣기" checked={useExcerpt} disabled={!canPreview}
      onChange={(e) => { stop(); setUseExcerpt(e.target.checked); }} />}
    <p className="field__hint">{useExcerpt && canSampleLine ? '대본 일부' : '공통 예문'} · {sample}</p>
    <div className={s.voiceActions}>
      {state === 'idle' ? <Button type="button" variant="secondary" aria-describedby={statusId} disabled={disabled} onClick={listen}>
        {failure ? '다시 시도' : '미리 듣기'}
      </Button> : <Button type="button" variant="secondary" onClick={stop}>
        {state === 'loading' ? '미리 듣기 취소' : '미리 듣기 중지'}
      </Button>}
      {canPreview && !loading && (catalog.error || !available(value)) && <Button type="button" variant="ghost" onClick={catalog.reload}>설치 상태 다시 확인</Button>}
    </div>
    <audio ref={audio} controls hidden={state !== 'ready'} aria-label={`${label(value)} 음성 샘플`}
      onError={() => {
        if (!objectUrl.current) return;
        stop();
        setFailure('음성 샘플을 재생하지 못했습니다. 다시 시도하세요.');
      }} />
    <span id={statusId} className="field__hint" role="status">{status}</span>
    {failure && <span className="field__error" role="alert">{failure}</span>}
  </div>;
}
