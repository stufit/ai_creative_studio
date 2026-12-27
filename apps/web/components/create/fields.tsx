'use client';
import type { ApiIssue } from '../../lib/types';
import type { ConceptRequest, CreateOptions, SupportMatrix } from '../../lib/api-create';
import { EXECUTION_LABEL, FORMAT_LABEL, PURPOSE_LABEL, STYLE_LABEL } from '../../lib/labels';
import { Alert, Checkbox, Select, TextArea, TextField } from '../ui';
import { type BriefDraft, BriefFields, EMPTY_BRIEF, EXPLAINER_DEFAULT_SEC, EXPLAINER_DEFAULT_VOICE, briefFromJson, briefReady, briefToInput } from './BriefFields';
import s from './create.module.css';

/** Answers shared by the wizard (W05) and the rule form (W13). */
export interface RequestDraft {
  purpose: string; format: string; style: string; executionMode: string; durationSec: number; maxCostKrw: number; topic: string;
  productVersionId: string; variantId: string; claimIds: string[]; productRenderMode: string; adRecipeId: string; voiceProfileId: string; campaignId: string;
  characterAssetId: string; motionAssetId: string; audioAssetId: string; motionOperation: string;
  /** ENTERTAINMENT × WHAT_IF (narrated explainer): the script brief. */
  brief: BriefDraft;
  keyframeSource: 'LOCAL_FLUX' | 'MANUAL_UPLOAD';
}
export const EMPTY_DRAFT: RequestDraft = {
  purpose: '', format: '', style: '', executionMode: 'LOCAL_ONLY', durationSec: 30, maxCostKrw: 0, topic: '',
  productVersionId: '', variantId: '', claimIds: [], productRenderMode: 'LOCKED_COMPOSITE', adRecipeId: '', voiceProfileId: '', campaignId: '',
  characterAssetId: '', motionAssetId: '', audioAssetId: '', motionOperation: 'TRANSFER', brief: EMPTY_BRIEF, keyframeSource: 'LOCAL_FLUX',
};
export const isExplainer = (d: Pick<RequestDraft, 'purpose' | 'format'>) => d.purpose === 'ENTERTAINMENT' && d.format === 'WHAT_IF';
/** Step ③ is complete (product, dance assets, or a filled brief). */
export const subjectReady = (d: RequestDraft): boolean =>
  isCommercialPurpose(d.purpose) ? !!d.productVersionId : d.format === 'DANCE' ? !!d.characterAssetId && !!d.motionAssetId : isExplainer(d) ? briefReady(d.brief) : true;
/** Format change: an explainer starts at its default length and voice. */
export const onFormat = (d: RequestDraft, format: string): Partial<RequestDraft> =>
  isExplainer({ purpose: d.purpose, format }) ? { format, durationSec: EXPLAINER_DEFAULT_SEC, voiceProfileId: d.voiceProfileId || EXPLAINER_DEFAULT_VOICE } : { format };
export const isCommercialPurpose = (p: string) => p === 'OWN_PRODUCT' || p === 'AFFILIATE' || p === 'CLIENT_AD';
export const RENDER_MODE_LABEL: Record<string, string> = { LOCKED_COMPOSITE: '잠금 합성 (제품 픽셀 고정)', STATIC_MOTION: '정적 모션 (촬영 사진 패닝·줌)',
  APPROVED_GENERATIVE: '승인된 생성형 (등록 사진 기반 생성 + 키프레임 검수)',
};

export function toRequest(d: RequestDraft): ConceptRequest {
  const input: ConceptRequest['input'] = {};
  if (isCommercialPurpose(d.purpose)) Object.assign(input, { productVersionId: d.productVersionId || undefined, variantId: d.variantId || undefined, claimIds: d.claimIds, productRenderMode: d.productRenderMode, campaignId: d.campaignId || undefined });
  if (isCommercialPurpose(d.purpose) && d.productRenderMode === 'APPROVED_GENERATIVE') Object.assign(input, { adRecipeId: d.adRecipeId || undefined, voiceProfileId: d.voiceProfileId || undefined });
  if (d.format === 'DANCE') Object.assign(input, { characterAssetId: d.characterAssetId || undefined, motionAssetId: d.motionAssetId || undefined, motionOperation: d.motionOperation, audioAssetId: d.audioAssetId || undefined });
  if (isExplainer(d)) Object.assign(input, { topicBrief: briefToInput(d.brief), voiceProfileId: d.voiceProfileId || EXPLAINER_DEFAULT_VOICE, ...(d.keyframeSource === 'MANUAL_UPLOAD' && { keyframeSource: d.keyframeSource }) });
  return { purpose: d.purpose, format: d.format, style: d.style, executionMode: d.executionMode, durationSec: d.durationSec, maxCostKrw: d.maxCostKrw, topic: d.topic, input };
}
export function fromInput(base: Pick<RequestDraft, 'purpose' | 'format' | 'style' | 'executionMode' | 'durationSec' | 'maxCostKrw' | 'topic'>, input: ConceptRequest['input']): RequestDraft {
  return {
    ...EMPTY_DRAFT, ...base, productVersionId: input.productVersionId ?? '', variantId: input.variantId ?? '', claimIds: input.claimIds ?? [],
    productRenderMode: input.productRenderMode ?? 'LOCKED_COMPOSITE', adRecipeId: input.adRecipeId ?? '', voiceProfileId: input.voiceProfileId ?? '', campaignId: input.campaignId ?? '', characterAssetId: input.characterAssetId ?? '', motionAssetId: input.motionAssetId ?? '',
    audioAssetId: input.audioAssetId ?? '', motionOperation: input.motionOperation ?? 'TRANSFER',
    keyframeSource: input.keyframeSource ?? 'LOCAL_FLUX',
    brief: (input.topicBrief && briefFromJson(JSON.stringify(input.topicBrief))) || EMPTY_BRIEF,
  };
}

/** Field error for a server issue path (422 issues are shown next to the field of the step). */
export const issueFor = (issues: ApiIssue[], ...paths: string[]): string | undefined => {
  const i = issues.find((x) => paths.some((p) => x.path === p || x.path.startsWith(`${p}.`)));
  return i ? ISSUE_TEXT(i.message) : undefined;
};
const ISSUE_TEXT = (m: string): string => {
  if (m === 'required') return '필수 항목입니다.';
  if (m.includes('not supported')) return '지원되지 않는 조합입니다.';
  if (m.includes('rights not approved') || m.includes('RIGHTS_NOT_APPROVED')) return '권리 승인이 필요합니다.';
  if (m.includes('claim') && m.includes('not approved')) return '승인된 주장(claim)만 쓸 수 있습니다.';
  if (m.includes('no campaign')) return '이 상품의 캠페인이 없습니다. 상품 화면에서 캠페인을 먼저 만드세요.';
  if (m.includes('no verified destination')) return '검증된 목적지(프로필 링크)가 없습니다.';
  if (m === 'not found') return '찾을 수 없습니다.';
  return m;
};

/** ① purpose — only supported purposes are offered (§1.3); the rest is one muted line, not disabled options. */
export function PurposeChoice({ matrix, value, onChange }: { matrix: SupportMatrix; value: string; onChange: (p: string) => void }) {
  const hidden: string[] = [];
  if (!matrix.features.affiliateVideos) hidden.push('제휴 광고는 제휴 기능 검증 후 표시');
  hidden.push('고객사 광고는 후속 범위');
  return (
    <fieldset className={s.fieldset}>
      <legend className="field__label">목적</legend>
      <div className={s.choices} role="radiogroup">
        {matrix.purposes.map((p) => (
          <button key={p.purpose} type="button" role="radio" aria-checked={value === p.purpose} className={s.choice} onClick={() => onChange(p.purpose)}>
            <strong>{PURPOSE_LABEL[p.purpose] ?? p.purpose}</strong>
            <span className="muted">{p.formats.map((f) => FORMAT_LABEL[f] ?? f).join(' · ')}</span>
          </button>
        ))}
      </div>
      <p className={s.hint}>{hidden.join(' · ')} — 자세한 내용은 <a href="/settings/features">설정 › 기능 상태</a></p>
    </fieldset>
  );
}

/** ② format & style — formats of the chosen purpose only. */
export function FormatStyleFields({ matrix, d, set, issues }: { matrix: SupportMatrix; d: RequestDraft; set: (p: Partial<RequestDraft>) => void; issues: ApiIssue[] }) {
  const formats = matrix.purposes.find((p) => p.purpose === d.purpose)?.formats ?? [];
  return (
    <div className="grid-2">
      <Select label="형식" value={d.format} onChange={(e) => set(onFormat(d, e.target.value))} error={issueFor(issues, 'format')}>
        <option value="">선택</option>
        {formats.map((f) => <option key={f} value={f}>{FORMAT_LABEL[f] ?? f}</option>)}
      </Select>
      <Select label="스타일" value={d.style} onChange={(e) => set({ style: e.target.value })} error={issueFor(issues, 'style')}>
        <option value="">선택</option>
        {matrix.styles.map((x) => <option key={x} value={x}>{STYLE_LABEL[x] ?? x}</option>)}
      </Select>
    </div>
  );
}

/** ③ product (ads) or character/motion (dance). Unusable products are shown disabled with the reason and a fix link. */
export function SubjectFields({ matrix, options, d, set, issues }: { matrix: SupportMatrix; options: CreateOptions; d: RequestDraft; set: (p: Partial<RequestDraft>) => void; issues: ApiIssue[] }) {
  const product = options.products.find((p) => p.productVersionId === d.productVersionId);
  const claims = product?.claims.filter((c) => !c.variantIds || c.variantIds.includes(d.variantId)) ?? [];
  if (isCommercialPurpose(d.purpose)) {
    return (
      <div className="stack">
        {options.products.length === 0 && <Alert tone="warning">등록된 상품이 없습니다. <a href="/products/new">상품 등록</a> 후 다시 오세요.</Alert>}
        <Select label="상품" value={d.productVersionId} error={issueFor(issues, 'input.productVersionId')}
          onChange={(e) => {
            const p = options.products.find((x) => x.productVersionId === e.target.value);
            set({ productVersionId: e.target.value, variantId: p?.variants[0]?.id ?? '', claimIds: p?.claims.map((c) => c.id) ?? [], campaignId: '' });
          }}>
          <option value="">선택</option>
          {options.products.map((p) => (
            <option key={p.productVersionId} value={p.productVersionId} disabled={!p.usable}>{p.name}{p.usable ? '' : ' — 권리 승인 필요'}</option>
          ))}
        </Select>
        {options.products.some((p) => !p.usable) && <p className={s.hint}>권리·증빙이 승인되지 않은 상품은 선택할 수 없습니다. <a href="/claims">증빙 승인하기</a></p>}
        {product && (
          <>
            <Select label="옵션(SKU)" value={d.variantId} onChange={(e) => set({ variantId: e.target.value })} error={issueFor(issues, 'input.variantId')}>
              {product.variants.map((v) => <option key={v.id} value={v.id}>{v.sku}</option>)}
            </Select>
            <fieldset className={s.fieldset}>
              <legend className="field__label">사용할 주장(claim) — 승인된 것만</legend>
              {claims.length === 0 && <p className={s.hint}>승인된 주장이 없습니다. 시안에는 효능·성능 표현이 들어가지 않습니다. <a href="/claims">주장·증빙</a></p>}
              {claims.map((c) => (
                <Checkbox key={c.id} label={c.text} checked={d.claimIds.includes(c.id)}
                  onChange={(e) => set({ claimIds: e.target.checked ? [...d.claimIds, c.id] : d.claimIds.filter((x) => x !== c.id) })} />
              ))}
              {issueFor(issues, 'input.claimIds') && <span className="field__error" role="alert">{issueFor(issues, 'input.claimIds')}</span>}
            </fieldset>
            <Select label="제품 표현 방식" value={d.productRenderMode} onChange={(e) => set({ productRenderMode: e.target.value })} error={issueFor(issues, 'input.productRenderMode')}>
              {matrix.productRenderModes.map((m) => <option key={m} value={m}>{RENDER_MODE_LABEL[m] ?? m}</option>)}
            </Select>
            {d.productRenderMode === 'APPROVED_GENERATIVE' && (() => {
              const recipes = matrix.adRecipes ?? [];
              const recipe = recipes.find((r) => r.id === d.adRecipeId);
              return (
                <>
                  <Select label="광고 레시피" value={d.adRecipeId} error={issueFor(issues, 'input.adRecipeId')}
                    onChange={(e) => { const r = recipes.find((x) => x.id === e.target.value); set({ adRecipeId: e.target.value, voiceProfileId: r?.defaultVoice ?? '', ...(r ? { durationSec: r.durationSec } : {}) }); }}>
                    <option value="">선택</option>
                    {recipes.map((r) => <option key={r.id} value={r.id}>{r.title} ({r.durationSec}초)</option>)}
                  </Select>
                  {recipe && (
                    <>
                      <Select label={`내레이션 음성 (${recipe.tts})`} value={d.voiceProfileId} onChange={(e) => set({ voiceProfileId: e.target.value })} error={issueFor(issues, 'input.voiceProfileId')}>
                        {recipe.voices.map((v) => <option key={v} value={v}>{v}{v === recipe.defaultVoice ? ' (기본)' : ''}</option>)}
                      </Select>
                      <p className={s.hint}>
                        등록 사진 {recipe.productViews.length}장이 필요합니다(순서: {recipe.productViews.join(', ')}). 필요한 승인 주장: {recipe.claimTexts.join(' / ') || '없음'}.
                        출력에는 AI 생성 표시와 가상 인물 안내가 들어갑니다.
                      </p>
                    </>
                  )}
                </>
              );
            })()}
            {product.campaigns.length > 0 && (
              <Select label="캠페인" value={d.campaignId} onChange={(e) => set({ campaignId: e.target.value })} error={issueFor(issues, 'input.campaignId')}>
                <option value="">목적이 같은 활성 캠페인 자동 선택</option>
                {product.campaigns.map((c) => (
                  <option key={c.id} value={c.id} disabled={c.status !== 'ACTIVE'}>
                    {PURPOSE_LABEL[c.purpose] ?? c.purpose} 캠페인 {c.id.slice(0, 8)}{c.purpose !== d.purpose ? ' (영상 목적과 다름)' : ''}{c.status !== 'ACTIVE' ? ' — 비활성' : ''}
                  </option>
                ))}
              </Select>
            )}
            {(issueFor(issues, 'input.campaignId') || issueFor(issues, 'input.destinationId')) && (
              <Alert tone="warning">{issueFor(issues, 'input.campaignId') ?? issueFor(issues, 'input.destinationId')}</Alert>
            )}
          </>
        )}
      </div>
    );
  }
  if (d.format === 'DANCE') {
    const asset = (label: string, list: CreateOptions['characters'], key: 'characterAssetId' | 'motionAssetId' | 'audioAssetId', optional = false) => (
      <Select label={label} value={d[key]} onChange={(e) => set({ [key]: e.target.value } as Partial<RequestDraft>)} error={issueFor(issues, `input.${key}`)}>
        <option value="">{optional ? '없음' : '선택'}</option>
        {list.map((a) => <option key={a.id} value={a.id} disabled={!a.usable}>{a.id}{a.usable ? '' : ' — 권리 승인 필요'}</option>)}
      </Select>
    );
    return (
      <div className="grid-2">
        {asset('캐릭터', options.characters, 'characterAssetId')}
        {asset('모션 영상', options.motions, 'motionAssetId')}
        <Select label="모션 적용" value={d.motionOperation} onChange={(e) => set({ motionOperation: e.target.value })}>
          <option value="TRANSFER">동작 옮기기</option>
          <option value="REPLACE">인물 바꾸기</option>
        </Select>
        {asset('음원 (선택)', options.audio, 'audioAssetId', true)}
      </div>
    );
  }
  if (isExplainer(d)) {
    return <BriefFields brief={d.brief} voice={d.voiceProfileId || EXPLAINER_DEFAULT_VOICE} issues={issues} set={(brief, voice) => set({ brief, ...(voice ? { voiceProfileId: voice } : {}) })} />;
  }
  return <p className="muted">이 형식은 상품·캐릭터 선택이 필요 없습니다.</p>;
}

/** ④ execution, length, budget, topic. */
export function RunFields({ matrix, d, set, issues, budgetLabel = '예산 상한 (원)' }: { matrix: SupportMatrix; d: RequestDraft; set: (p: Partial<RequestDraft>) => void; issues: ApiIssue[]; budgetLabel?: string }) {
  return (
    <div className="stack">
      <TextArea label={isExplainer(d) ? '주제 (선택)' : '주제'} value={d.topic} onChange={(e) => set({ topic: e.target.value })} rows={2} maxLength={1500} error={issueFor(issues, 'topic', 'input.topic')}
        hint={isExplainer(d) ? '비우면 브리프 제목을 씁니다. 설명형 쇼츠는 20–30초입니다.' : '시안 3종의 공통 주제입니다.'} />
      {isExplainer(d) && (
        <Select label="키프레임 출처" value={d.keyframeSource} error={issueFor(issues, 'input.keyframeSource')}
          onChange={(e) => set(e.target.value === 'MANUAL_UPLOAD' ? { keyframeSource: 'MANUAL_UPLOAD', executionMode: 'LOCAL_ONLY' } : { keyframeSource: 'LOCAL_FLUX' })}>
          <option value="LOCAL_FLUX">로컬 FLUX</option>
          <option value="MANUAL_UPLOAD">Google Flow 이미지 수동 등록</option>
        </Select>
      )}
      <div className="grid-3">
        <Select disabled={isExplainer(d) && d.keyframeSource === 'MANUAL_UPLOAD'} label="실행 위치" value={d.executionMode} onChange={(e) => set({ executionMode: e.target.value })} error={issueFor(issues, 'executionMode')}>
          {matrix.executionModes.map((m) => <option key={m} value={m}>{EXECUTION_LABEL[m] ?? m}</option>)}
        </Select>
        <TextField label="길이 (초)" type="number" min={matrix.durationSec.min} max={matrix.durationSec.max} value={d.durationSec}
          onChange={(e) => set({ durationSec: Number(e.target.value) })} error={issueFor(issues, 'durationSec')} hint={`${matrix.durationSec.min}–${matrix.durationSec.max}초`} />
        <TextField label={budgetLabel} type="number" min={0} step={100} value={d.maxCostKrw}
          onChange={(e) => set({ maxCostKrw: Number(e.target.value) })} error={issueFor(issues, 'maxCostKrw', 'perVideoBudgetKrw')} />
      </div>
      {d.executionMode !== 'LOCAL_ONLY' && (
        <Alert tone="warning">클라우드 모델을 쓰면 영상마다 소유자의 유료 호출 허가(PAID_API_CALL)가 필요합니다. 허가 전까지 &quot;차단: 정책/허가&quot;로 대기합니다.</Alert>
      )}
    </div>
  );
}
