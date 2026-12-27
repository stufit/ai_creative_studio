'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { ApiError, errorMessage } from '../../lib/api';
import { type Concept, createApi } from '../../lib/api-create';
import { krw } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { EXECUTION_LABEL, FORMAT_LABEL, PURPOSE_LABEL, STYLE_LABEL } from '../../lib/labels';
import { useSession } from '../../lib/session-context';
import type { ApiIssue } from '../../lib/types';
import { InferenceBadge } from '../ops/InferenceBadge';
import { Alert, Button, Card, Chip, ErrorState, Loading, Modal, PageHeader } from '../ui';
import { ConceptCard } from './ConceptCard';
import { NarrationVoice } from './NarrationVoice';
import { EMPTY_DRAFT, FormatStyleFields, PurposeChoice, RENDER_MODE_LABEL, type RequestDraft, RunFields, SubjectFields, isExplainer, subjectReady, toRequest } from './fields';
import s from './create.module.css';

const STEPS = ['① 목적', '② 형식·스타일', '③ 상품·캐릭터·브리프', '④ 실행·예산', '⑤ 시안 3종 비교', '⑥ 영상화'];
/** Which step a server issue path belongs to (422 → go back to that step). */
const stepOf = (path: string): number => (path === 'purpose' ? 0 : path === 'format' || path === 'style' ? 1 : path.startsWith('input.') && path !== 'input.topic' ? 2 : 3);

/** W05 creation wizard (§5.5). Concepts cost nothing and reserve nothing; selecting one creates the project and reserves its budget. */
export function WizardView() {
  const me = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const groupParam = params.get('group');
  const canWrite = me.can('project.create');
  const data = useApi(async (signal) => {
    const [matrix, options] = await Promise.all([createApi.supportMatrix(signal), createApi.options(signal)]);
    const group = groupParam ? (await createApi.group(groupParam, signal)).drafts : null;
    return { matrix, options, group };
  }, [groupParam]);
  const [step, setStep] = useState(0);
  const [d, setD] = useState<RequestDraft>(EMPTY_DRAFT);
  const [issues, setIssues] = useState<ApiIssue[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<Concept[] | null>(null);
  const [confirm, setConfirm] = useState<Concept | null>(null);
  const [selecting, setSelecting] = useState<string | null>(null);
  const set = (p: Partial<RequestDraft>) => { setD((x) => ({ ...x, ...p })); setIssues([]); };

  if (data.loading && !data.data) return <><PageHeader title="새 영상 만들기" /><Loading /></>;
  if (data.error || !data.data) return <><PageHeader title="새 영상 만들기" /><ErrorState message={data.error ?? '불러오지 못했습니다.'} onRetry={data.reload} /></>;
  const { matrix, options } = data.data;
  const shown = drafts ?? data.data.group;
  const current = shown ? 4 : step;

  const ready = [
    !!d.purpose,
    !!d.format && !!d.style,
    subjectReady(d),
    (d.topic.trim().length > 0 || isExplainer(d)) && d.durationSec >= matrix.durationSec.min && d.durationSec <= matrix.durationSec.max && d.maxCostKrw >= 0,
  ];

  const generate = async () => {
    setBusy(true); setError(null); setIssues([]);
    try {
      const g = await createApi.generate(toRequest(d));
      setDrafts(g.drafts);
      router.replace(`/new?group=${g.groupId}`, { scroll: false });
    } catch (e) {
      if (e instanceof ApiError && e.status === 422) {
        setIssues(e.issues.length ? e.issues : [{ path: e.reason === 'UNSUPPORTED_COMBINATION' ? 'format' : 'topic', message: e.message }]);
        setStep(Math.min(...(e.issues.length ? e.issues.map((i) => stepOf(i.path)) : [1])));
      }
      setError(errorMessage(e));
    } finally { setBusy(false); }
  };

  const select = async (c: Concept) => {
    setSelecting(c.id); setError(null);
    try {
      const r = await createApi.select(c.id);
      router.push(`/board?highlight=${encodeURIComponent(r.projectId)}`);
    } catch (e) {
      setConfirm(null);
      if (e instanceof ApiError && e.status === 429) setError(`${errorMessage(e)} 길이를 줄이거나 정적 모션(AI 영상 생성 없음)으로 바꿔 보세요.`);
      else setError(errorMessage(e));
      if (groupParam || drafts) {
        const gid = c.groupId;
        createApi.group(gid).then((g) => setDrafts(g.drafts)).catch(() => {});
      }
    } finally { setSelecting(null); }
  };

  const claimText = (id: string) => options.products.flatMap((p) => p.claims).find((c) => c.id === id)?.text ?? id;
  const product = options.products.find((p) => p.productVersionId === (shown?.[0]?.productVersionId ?? d.productVersionId));

  return (
    <>
      <PageHeader title="새 영상 만들기" description="시안 3종을 비교하고 1개만 영상으로 만듭니다. 시안 생성은 비용이 들지 않고 예산을 예약하지 않습니다." actions={<InferenceBadge detail />} />
      <nav aria-label="단계" className={s.steps}>
        {STEPS.map((label, i) => (
          <button key={label} type="button" className={s.step} aria-current={current === i ? 'step' : undefined}
            disabled={!!shown || i > 3 || (i > 0 && !ready.slice(0, i).every(Boolean))} onClick={() => setStep(i)}>{label}</button>
        ))}
      </nav>
      {!canWrite && <Alert tone="info">열람 권한으로는 시안을 만들거나 선택할 수 없습니다.</Alert>}
      {error && <Alert tone="danger">{error}</Alert>}

      {!shown && (
        <Card>
          {step === 0 && <PurposeChoice matrix={matrix} value={d.purpose} onChange={(p) => set({ purpose: p, format: '', productVersionId: '', characterAssetId: '', motionAssetId: '' })} />}
          {step === 1 && <FormatStyleFields matrix={matrix} d={d} set={set} issues={issues} />}
          {step === 2 && <SubjectFields matrix={matrix} options={options} d={d} set={set} issues={issues} />}
          {step === 3 && <RunFields matrix={matrix} d={d} set={set} issues={issues} />}
          <div className={s.footer}>
            <Button variant="secondary" onClick={() => setStep(step - 1)} disabled={step === 0}>이전</Button>
            {step < 3 && <Button onClick={() => setStep(step + 1)} disabled={!ready[step]}>다음</Button>}
            {step === 3 && <Button onClick={generate} loading={busy} disabled={!canWrite || !ready.every(Boolean)}>시안 {matrix.conceptCount}종 만들기</Button>}
          </div>
        </Card>
      )}

      {shown && (
        <>
          <div className={s.summary}>
            <Chip>{PURPOSE_LABEL[shown[0]?.purpose ?? ''] ?? shown[0]?.purpose}</Chip>
            <Chip>{FORMAT_LABEL[shown[0]?.format ?? ''] ?? shown[0]?.format}</Chip>
            <Chip>{STYLE_LABEL[shown[0]?.style ?? ''] ?? shown[0]?.style}</Chip>
            {product && <Chip>{product.name}</Chip>}
            {shown[0]?.request.productRenderMode && <Chip>{RENDER_MODE_LABEL[shown[0].request.productRenderMode] ?? shown[0].request.productRenderMode}</Chip>}
            <Chip>{EXECUTION_LABEL[shown[0]?.request.executionMode ?? ''] ?? shown[0]?.request.executionMode}</Chip>
            <Chip>{shown[0]?.request.durationSec}초</Chip>
            <Chip>예산 상한 {krw(shown[0]?.request.maxCostKrw)}</Chip>
          </div>
          {shown[0]?.request.voiceProfileId && <NarrationVoice value={shown[0].request.voiceProfileId} excerpt={
            matrix.adRecipes?.find((recipe) => recipe.id === shown[0]?.request.adRecipeId)?.sampleText ?? shown[0].script.hook
          } />}
          <div className={s.conceptGrid}>
            {shown.map((c) => (
              <ConceptCard key={c.id} c={c} claimText={claimText} canSelect={canWrite && !shown.some((x) => x.state === 'SELECTED')}
                selecting={selecting === c.id} onSelect={() => setConfirm(c)} />
            ))}
          </div>
          <p className={s.hint}>1개만 영상화 · 나머지 2개는 보관(나중에 같은 설정으로 새 시안을 만들 수 있음) · 선택 시 전체 예산을 예약하고, 한도 초과면 길이 축소·정지 이미지 대안을 안내합니다.</p>
          <div className={s.footer}>
            <Button variant="secondary" onClick={() => { setDrafts(null); router.replace('/new'); setStep(3); }}>새 시안 만들기</Button>
          </div>
        </>
      )}

      <Modal open={!!confirm} title="이 시안으로 영상 만들기" onClose={() => setConfirm(null)}
        footer={<>
          <Button variant="secondary" onClick={() => setConfirm(null)}>취소</Button>
          <Button onClick={() => confirm && select(confirm)} loading={!!selecting}>예산 예약하고 생성 시작</Button>
        </>}>
        {confirm && (
          <div className="stack">
            <p><strong>{confirm.script.title}</strong></p>
            <dl className="kv">
              <dt>예산 상한</dt><dd>{krw(confirm.request.maxCostKrw)} (이 영상 전체, 1회 예약)</dd>
              <dt>예상 비용</dt><dd>{confirm.estimate.videoCostKrw === null ? '— (실행 전 미리보기)' : krw(confirm.estimate.videoCostKrw)}</dd>
              <dt>예상 시간</dt><dd>약 {confirm.estimate.minutes}분</dd>
            </dl>
            <p className="muted">나머지 시안은 보관됩니다. 완성 후 검수·승인 전에는 게시되지 않습니다.</p>
          </div>
        )}
      </Modal>
    </>
  );
}
