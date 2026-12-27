'use client';
import { NarrationVoice } from '../create/NarrationVoice';
import Link from 'next/link';
import { useState } from 'react';
import { api, ApiError, errorMessage, newIdempotencyKey } from '../../lib/api';
import { catalogApi, type Rights } from '../../lib/api-catalog';
import { useApi, usePolling } from '../../lib/hooks';
import { useSession } from '../../lib/session-context';
import type { FlowKeyframeScene } from '../../lib/types';
import { Alert, Button, Card, ErrorState, Loading, PageHeader, Select, TextArea, TextField } from '../ui';

const message = (e: unknown) => e instanceof ApiError && e.issues.length ? e.issues.map((x) => x.message).join(' · ') : errorMessage(e);

function SceneImage({ id, scene, dialogue, durationMs, rights, write, reload }: {
  id: string; scene: FlowKeyframeScene; dialogue: string; durationMs: number; rights: Rights[]; write: boolean; reload: () => Promise<void>;
}) {
  const original = scene.registration;
  const [sourceRef, setSourceRef] = useState(original?.sourceRef ?? '');
  const [rightsId, setRightsId] = useState(original?.rightsId ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  return (
    <Card>
      <h2 className="section-title">{scene.sceneId} · {(durationMs / 1000).toFixed(1)}초</h2>
      <p>{dialogue}</p>
      <TextArea label="이미지 프롬프트" value={scene.imagePrompt} rows={4} readOnly />
      <Button size="sm" variant="secondary" onClick={async () => {
        try { await navigator.clipboard.writeText(scene.imagePrompt); setNotice('복사됨'); }
        catch { setError('프롬프트 입력란에서 직접 복사하세요.'); }
      }}>프롬프트 복사</Button>
      {original && <p className="muted">
        <a href={catalogApi.assetUrl(original.assetId)} target="_blank" rel="noreferrer">{original.filename ?? '등록 원본'}</a>
        {' · '}{original.sourceRef} · SHA-256 <code style={{ overflowWrap: 'anywhere' }}>{original.sha256}</code>
      </p>}
      {scene.check && <Alert tone={scene.check.passed ? 'success' : 'danger'}>{scene.check.passed ? '이미지 검수 통과' : scene.check.codes.join(' · ')}</Alert>}
      {write && (
        <form className="stack" onSubmit={async (e) => {
          e.preventDefault();
          if (!file) return;
          const form = e.currentTarget;
          setBusy(true); setNotice(''); setError('');
          try {
            await catalogApi.uploadFlowKeyframe(id, scene.sceneId, file, sourceRef, rightsId, original?.assetId);
            form.reset(); setFile(null); setNotice('등록됨'); await reload();
          } catch (e) { setError(message(e)); await reload(); }
          finally { setBusy(false); }
        }}>
          <TextField label="Flow 생성 URL 또는 원본 이미지 ID" value={sourceRef} onChange={(e) => setSourceRef(e.target.value)} maxLength={500} required />
          <Select label="승인된 이미지 권리" value={rightsId} onChange={(e) => setRightsId(e.target.value)} required>
            <option value="">선택</option>
            {rights.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          </Select>
          <TextField label="Flow 원본 파일" type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} required />
          <Button type="submit" size="sm" variant="secondary" loading={busy} disabled={!file || !rightsId || !sourceRef.trim()}>{original ? '이미지 교체' : '이미지 등록'}</Button>
        </form>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      {notice && <p role="status">{notice}</p>}
    </Card>
  );
}

export function FlowKeyframesView({ id }: { id: string }) {
  const canWrite = useSession().can('project.run');
  const { data, error, reload, setData } = useApi((signal) => api.projects.get(id, signal), [id]);
  const { data: rightsData } = useApi((signal) => catalogApi.rights(signal));
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  usePolling(async (signal) => {
    if (['VALIDATING', 'READY', 'GENERATING'].includes(data?.state ?? '') && !data?.flowKeyframes?.progress?.waiting) setData(await api.projects.get(id, signal));
  }, 5000, [data?.state, data?.flowKeyframes?.progress?.waiting, id]);

  if (!data) return error ? <ErrorState message={error} onRetry={reload} /> : <Loading />;
  const flow = data.flowKeyframes;
  const progress = flow?.progress;
  const canRetry = data.state === 'FAILED' || data.state.startsWith('BLOCKED_');
  const rights = (rightsData?.rights ?? []).filter((r) => r.status === 'APPROVED' && r.expiry !== 'EXPIRED' && r.generativeProcessingAllowed);
  return (
    <div className="stack">
      <Link href={`/board?highlight=${encodeURIComponent(id)}`}>← 제작 보드</Link>
      <PageHeader title={data.storyboard?.title ?? data.summary.topic} description={flow?.model} />
      {data.request.input?.voiceProfileId && <NarrationVoice value={data.request.input.voiceProfileId}
        excerpt={data.storyboard?.scenes.find((scene) => scene.dialogue)?.dialogue} />}
      {!flow ? <Alert tone="warning">Flow 이미지 등록 대상 프로젝트가 아닙니다.</Alert> : !progress ? <p>대본과 장면을 준비하고 있습니다.</p> : (
        <>
          <p>Flow 이미지 {progress.registered}/{progress.total} 등록 · {data.summary.durationSec}초</p>
          {data.renderId && <Link href={`/review/${encodeURIComponent(id)}`}>검수 열기</Link>}
          {data.stateReasons.length > 0 && <Alert tone="warning">{data.stateReasons.join(' · ')}</Alert>}
          {progress.waiting && canWrite && <>
            <p>Google Flow의 표준 이미지 입력창에서 Nano Banana 3와 9:16을 선택하세요. 원본을 내려받아 해당 장면에 등록하세요.</p>
            {!rights.length && <Alert tone="warning"><Link href="/settings/rights">설정에서 생성 처리 권리를 등록하거나 승인하세요.</Link></Alert>}
          </>}
          {flow.scenes.map((scene) => {
            const shot = data.storyboard?.scenes.find((s) => s.sceneId === scene.sceneId);
            return shot && <SceneImage key={scene.sceneId} id={id} scene={scene} dialogue={shot.dialogue} durationMs={shot.durationMs}
              rights={rights} write={canWrite && progress.waiting} reload={reload} />;
          })}
          <p>마지막 장면은 직전 장면의 이미지를 재사용합니다.</p>
          {canRetry && canWrite && <Button loading={busy} onClick={async () => {
            setBusy(true); setActionError('');
            try { await api.projects.run(id, newIdempotencyKey()); }
            catch (e) { setActionError(message(e)); }
            finally { await reload(); setBusy(false); }
          }}>제작 다시 시도</Button>}
          {progress.waiting && canWrite && <Button loading={busy} disabled={progress.registered !== progress.total} onClick={async () => {
            setBusy(true); setActionError('');
            try { await api.projects.completeFlow(id, data.version); }
            catch (e) { setActionError(message(e)); }
            finally { await reload(); setBusy(false); }
          }}>등록 완료 및 영상 생성</Button>}
          {actionError && <Alert tone="danger">{actionError}</Alert>}
        </>
      )}
    </div>
  );
}
