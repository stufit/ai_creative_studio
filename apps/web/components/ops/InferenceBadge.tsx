'use client';
import { useEffect, useState } from 'react';
import { type Health, opsApi } from '../../lib/api-ops';
import { Badge } from '../ui';

const MODE_LABEL: Record<string, string> = { local: '로컬 모델(MLX)', mock: '모의 공급자', legacy: '환경 변수 설정' };

/**
 * Which execution backend the API wired (GET /v1/health): local MLX worker or mock providers. Shown on the board and in
 * the wizard so a run is never mistaken for the other kind. The mode is chosen when the processes start (ACS_INFERENCE).
 */
export function InferenceBadge({ detail = false }: { detail?: boolean }) {
  const [h, setH] = useState<Health | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const c = new AbortController();
    opsApi.health(c.signal).then(setH, (e) => { if ((e as Error)?.name !== 'AbortError') setFailed(true); });
    return () => c.abort();
  }, []);
  if (failed) return <Badge tone="warning">실행 모드 확인 불가</Badge>;
  const i = h?.inference;
  if (!i) return null;
  const runnable = i.localProfiles.filter((p) => p.runnable).length;
  const tone = i.mode === 'local' ? (i.localWorker === 'connected' ? 'success' : 'danger') : i.mode === 'mock' ? 'info' : 'neutral';
  return (
    <span className="row" style={{ gap: 4 }} data-testid="inference-mode" data-mode={i.mode}>
      <Badge tone={tone}>실행: {MODE_LABEL[i.mode] ?? i.mode}</Badge>
      {i.mode === 'local' && i.localWorker !== 'connected' && <Badge tone="danger">추론 워커 연결 안 됨</Badge>}
      {detail && i.mode !== 'mock' && <Badge>렌더 {i.renderer === 'ffmpeg' ? 'FFmpeg' : '모의'} · 로컬 프로필 {runnable}개</Badge>}
    </span>
  );
}
