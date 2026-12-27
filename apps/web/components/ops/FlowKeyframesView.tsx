'use client';
import { NarrationVoice } from '../create/NarrationVoice';
import Link from 'next/link';
import { useState } from 'react';
import { api, ApiError, errorMessage, newIdempotencyKey } from '../../lib/api';
import { catalogApi, type Rights } from '../../lib/api-catalog';
import { useApi, usePolling } from '../../lib/hooks';
import { useSession } from '../../lib/session-context';
import type { FlowKeyframeScene } from '../../lib/types';
import { Alert, Button, Card, Checkbox, ErrorState, Loading, PageHeader, Select, TextArea, TextField } from '../ui';

const message = (e: unknown) => e instanceof ApiError && e.issues.length ? e.issues.map((x) => x.message).join(' · ') : errorMessage(e);
const flowReasons: Record<string, string> = {
  FLOW_TAB_UNAVAILABLE: '설정된 Orca 탭에서 직접 로그인하고 Flow 프로젝트 화면을 열어 주세요.',
  FLOW_AUTH_REQUIRED: 'Orca의 Flow 탭에서 Google 인증을 직접 완료하세요.',
  FLOW_LIMIT: 'Flow 이미지 이용 한도가 남을 때 재개하거나 원본을 직접 등록하세요.',
  FLOW_FREE_SETTINGS_REQUIRED: 'Flow에서 Nano Banana 3 · 이미지 · 9:16 · 1K · x1 · 0 크레딧을 확인하세요.',
  FLOW_UI_CHANGED: 'Flow의 화면을 확인하세요. 계속 보류되면 원본을 직접 등록할 수 있습니다.',
  FLOW_RESULT_UNKNOWN: 'Flow 갤러리에서 해당 프롬프트의 결과를 확인하세요. 결과 확인을 재개하거나 원본을 직접 등록할 수 있습니다.',
  FLOW_RESULT_AMBIGUOUS: 'Flow에서 결과를 한 장으로 특정할 수 없습니다. 생성 이력을 확인하고 올바른 원본을 직접 등록하세요.',
  FLOW_RESULT_WINDOW_EXPIRED: '자동 결과 확인 시간이 끝났습니다. Flow 생성 이력에서 확인한 원본을 연결하세요.',
  FLOW_RECORDED_ONLY: '기록된 제출만 확인하는 설정입니다. 이 장면의 원본을 직접 등록하세요.',
  FLOW_PROMPT_MISMATCH: 'Flow 생성 기록의 프롬프트가 이 장면과 일치하지 않습니다. 원본을 확인하고 직접 등록하세요.',
  FLOW_INTERRUPTED: '중단되었습니다. 다시 열면 기존 결과를 확인합니다.',
  FLOW_IMAGE_INVALID: '다운로드 파일을 확인하고 해당 장면의 9:16 원본을 등록하세요.',
  FLOW_IMAGE_REJECTED: '반려된 장면을 확인하고 검수에 맞는 원본으로 교체하세요.',
  FLOW_RIGHTS_REQUIRED: '유효한 생성 처리 권리를 확인하세요.',
  FLOW_SAFETY: 'Flow 안전 정책 보류를 확인하세요.',
  FLOW_TOPIC_POLICY: '현재 주제 정책이 시각 자료의 외부 생성을 보류했습니다.',
};
const steps: Record<string, string> = {
  validate: '입력 검증', rights: '권리 검증', plan: '출처·대본·장면 검증', generate: '이미지 및 로컬 영상',
  audio: '한국어 내레이션 및 자막', scene_qa: '장면 검수', render: '렌더', final_qa: '최종 검수',
};
const nodeStates: Record<string, string> = {
  PENDING: '대기', RUNNING: '진행 중', DONE: '완료', SUCCEEDED: '완료', FAILED: '보류', SKIPPED: '건너뜀', WAITING_HUMAN: '등록 대기',
};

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
        {original.reusedFromProjectId && ' · 기존 Flow 원본 재사용'}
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
  const browser = useApi((signal) => catalogApi.flowBrowser(id, signal), [id]);
  const [flowRights, setFlowRights] = useState('');
  const [confirmFlow, setConfirmFlow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  usePolling(async (signal) => {
    if (data && !/^(?:BLOCKED_|FAILED$|REVIEW_REQUIRED$|APPROVED$|PUBLISHED$|CANCELED$)/.test(data.state)) {
      const [project, status] = await Promise.all([
        api.projects.get(id, signal),
        data.flowKeyframes && browser.data?.enabled !== false ? catalogApi.flowBrowser(id, signal) : null,
      ]);
      setData(project);
      if (status) browser.setData(status);
    }
  }, 5000, [data?.state, !!data?.flowKeyframes, browser.data?.enabled, id]);

  if (!data) return error ? <ErrorState message={error} onRetry={reload} /> : <Loading />;
  const flow = data.flowKeyframes;
  const progress = flow?.progress;
  const canRetry = data.state === 'FAILED' || data.state.startsWith('BLOCKED_');
  const rights = (rightsData?.rights ?? []).filter((r) => r.status === 'APPROVED' && r.expiry !== 'EXPIRED' && r.generativeProcessingAllowed);
  const flowStatus = browser.data?.status;
  const flowRunning = flowStatus?.state === 'RUNNING';
  return (
    <div className="stack">
      <Link href={`/board?highlight=${encodeURIComponent(id)}`}>← 제작 보드</Link>
      <PageHeader title={data.storyboard?.title ?? data.summary.topic} description={flow?.model} />
      {data.request.input?.voiceProfileId && <NarrationVoice value={data.request.input.voiceProfileId}
        excerpt={data.storyboard?.scenes.find((scene) => scene.dialogue)?.dialogue} />}
      {data.nodes.length > 0 && <ol>
        {data.nodes.filter((node) => steps[node.key]).map((node) => (
          <li key={node.key}>{steps[node.key]} · {nodeStates[node.status] ?? node.status}</li>
        ))}
      </ol>}
      {data.renderId && <Link href={`/review/${encodeURIComponent(id)}`}>검수 열기</Link>}
      {data.stateReasons.length > 0 && <Alert tone="warning">{data.stateReasons.join(' · ')}</Alert>}
      {canRetry && canWrite && <Button loading={busy} onClick={async () => {
        setBusy(true); setActionError('');
        try { await api.projects.run(id, newIdempotencyKey()); }
        catch (e) { setActionError(message(e)); }
        finally { await reload(); setBusy(false); }
      }}>제작 다시 시도</Button>}
      {!flow ? null : !progress ? <p>대본과 장면을 준비하고 있습니다.</p> : (
        <>
          <p>Flow 이미지 {progress.registered}/{progress.total} 등록 · {data.summary.durationSec}초</p>
          {progress.waiting && canWrite && <>
            <p>Google Flow의 표준 이미지 입력창에서 Nano Banana 3와 9:16을 선택하세요. 원본을 내려받아 해당 장면에 등록하세요.</p>
            {!rights.length && <Alert tone="warning"><Link href="/settings/rights">설정에서 생성 처리 권리를 등록하거나 승인하세요.</Link></Alert>}
          </>}
          {browser.data?.enabled && progress.waiting && canWrite && data.request.input?.topicBrief?.inboxBriefId && (
            <Card>
              <h2 className="section-title">Orca에서 Flow 이미지 생성</h2>
              <Select label="Flow 이미지 생성 처리 권리" value={flowRights} onChange={(e) => setFlowRights(e.target.value)} disabled={flowRunning}>
                <option value="">선택</option>
                {rights.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
              </Select>
              <Checkbox checked={confirmFlow} onChange={(e) => setConfirmFlow(e.target.checked)}
                label="로그인된 Flow 전용 프로젝트에 Nano Banana 3 무료 1K 이미지 요청을 보냅니다." />
              {flowRunning && <p role="status">{flowStatus.sceneId ?? '시작'} · Flow에서 생성 및 등록 중</p>}
              {flowStatus?.state === 'HELD' && <Alert tone="warning">{flowStatus.sceneId} · {flowStatus.lookupAfter
                ? '기존 Flow 제출의 결과를 주기적으로 확인 중입니다.'
                : flowReasons[flowStatus.reason ?? ''] ?? flowStatus.reason}</Alert>}
              <Button loading={busy} disabled={flowRunning || !flowRights || !confirmFlow} onClick={async () => {
                setBusy(true); setActionError('');
                try { await catalogApi.startFlowBrowser(id, flowRights); await browser.reload(); }
                catch (e) { setActionError(message(e)); }
                finally { setBusy(false); }
              }}>{flowStatus?.state === 'HELD' ? 'Flow 결과 확인 및 재개' : 'Flow 이미지 생성 시작'}</Button>
            </Card>
          )}
          {flow.scenes.map((scene) => {
            const shot = data.storyboard?.scenes.find((s) => s.sceneId === scene.sceneId);
            return shot && <SceneImage key={scene.sceneId} id={id} scene={scene} dialogue={shot.dialogue} durationMs={shot.durationMs}
              rights={rights} write={canWrite && progress.waiting && !flowRunning} reload={reload} />;
          })}
          <p>마지막 장면은 직전 장면의 이미지를 재사용합니다.</p>
          {progress.waiting && canWrite && <Button loading={busy} disabled={flowRunning || progress.registered !== progress.total} onClick={async () => {
            setBusy(true); setActionError('');
            try { await api.projects.completeFlow(id, data.version); }
            catch (e) { setActionError(message(e)); }
            finally { await reload(); setBusy(false); }
          }}>등록 완료 및 영상 생성</Button>}
        </>
      )}
      {actionError && <Alert tone="danger">{actionError}</Alert>}
    </div>
  );
}
