'use client';
import { useState } from 'react';
import type { ApiIssue } from '../../lib/types';
import { Alert, Button, Select, TextArea, TextField } from '../ui';
import s from './create.module.css';

/**
 * Script brief `topic-brief/v1` (ADR-0014) for ENTERTAINMENT × WHAT_IF (narrated explainer). The server checks it
 * (schema + beat order, sources per factual beat, hook length, topic gate); this editor only shapes the input.
 * Sources are for the review screen and are never sent to a model.
 */
export interface BriefBeatDraft { purpose: string; intent: string; hint: string; sourceRefs: number[] }
export interface BriefSourceDraft {
  url: string; title: string; excerpt?: string;
  provenance?: { provider: 'WIKIPEDIA_KO'; revision: string; retrievedAt: string };
}
export interface BriefDraft {
  category: string; path: string; title: string; hook: string; angle: string;
  beats: BriefBeatDraft[]; forbiddenTerms: string; sources: BriefSourceDraft[];
}

export const BRIEF_CATEGORY_LABEL: Record<string, string> = {
  HISTORY: '역사', SCIENCE: '과학', NATURE_ANIMAL: '자연·동물', LANGUAGE: '언어', SEASON_CULTURE: '계절·문화', MYTH_FOLKLORE: '신화·민담',
  HERITAGE_PLACE: '유산·장소', FOOD: '음식', TECH_EXPLAINER: '기술 설명', SPORTS_SCIENCE: '스포츠 과학',
};
const PURPOSE_LABEL: Record<string, string> = { HOOK: '훅(질문)', FACT: '사실', TWIST: '반전', ENDING: '결론' };
const INTENTS = ['QUESTION', 'CONTEXT', 'DETAIL', 'COMPARISON', 'EXAMPLE', 'CONFLICT', 'REVERSAL', 'PAYOFF'];
const LIMITS = { title: 30, hook: 40, angle: 60, hint: 60, beatsMin: 6, beatsMax: 9, sources: 8 };
export const EXPLAINER_VOICES = ['F1', 'F2', 'F3', 'F4', 'F5', 'M1', 'M2', 'M3', 'M4', 'M5'];
export const EXPLAINER_DEFAULT_VOICE = 'F4';
export const EXPLAINER_DEFAULT_SEC = 25;

export const EMPTY_BRIEF: BriefDraft = {
  category: 'NATURE_ANIMAL', path: 'DIRECT', title: '', hook: '', angle: '', forbiddenTerms: '', sources: [{ url: '', title: '' }],
  beats: [
    { purpose: 'HOOK', intent: 'QUESTION', hint: '', sourceRefs: [] },
    ...Array.from({ length: 4 }, () => ({ purpose: 'FACT', intent: 'DETAIL', hint: '', sourceRefs: [1] })),
    { purpose: 'TWIST', intent: 'REVERSAL', hint: '', sourceRefs: [1] },
    { purpose: 'ENDING', intent: 'PAYOFF', hint: '', sourceRefs: [1] },
  ],
};

export function briefToInput(b: BriefDraft): Record<string, unknown> {
  return {
    schema: 'topic-brief/v1', variant: 'NARRATED_EXPLAINER', category: b.category, path: b.path, title: b.title.trim(), hook: b.hook.trim(),
    ...(b.angle.trim() ? { angle: b.angle.trim() } : {}),
    beats: b.beats.map((x) => ({ purpose: x.purpose, intent: x.intent, hint: x.hint.trim(), ...(x.sourceRefs.length ? { sourceRefs: x.sourceRefs } : {}) })),
    forbiddenTerms: b.forbiddenTerms.split(/[,\n]/).map((t) => t.trim()).filter(Boolean),
    factCheckSources: b.sources.map((x) => ({ url: x.url.trim(), title: x.title.trim(),
      ...(x.excerpt?.trim() && { excerpt: x.excerpt.trim() }), ...(x.provenance && { provenance: x.provenance }) })).filter((x) => x.url || x.title),
  };
}

/** A pasted `topic-brief/v1` JSON (e.g. from the topic inbox) → editor fields. Null when it is not a brief. */
export function briefFromJson(text: string): BriefDraft | null {
  let v: any;
  try { v = JSON.parse(text); } catch { return null; }
  if (v && typeof v === 'object' && v.topicBrief) v = v.topicBrief;
  if (v?.input?.topicBrief) v = v.input.topicBrief;
  if (!v || v.schema !== 'topic-brief/v1' || !Array.isArray(v.beats) || !Array.isArray(v.factCheckSources)) return null;
  const str = (x: unknown) => (typeof x === 'string' ? x : '');
  return {
    category: str(v.category), path: str(v.path) || 'DIRECT', title: str(v.title), hook: str(v.hook), angle: str(v.angle),
    beats: v.beats.map((x: any) => ({ purpose: str(x?.purpose), intent: str(x?.intent), hint: str(x?.hint), sourceRefs: Array.isArray(x?.sourceRefs) ? x.sourceRefs.filter((n: unknown) => Number.isInteger(n)) : [] })),
    forbiddenTerms: Array.isArray(v.forbiddenTerms) ? v.forbiddenTerms.filter((t: unknown) => typeof t === 'string').join(', ') : '',
    sources: v.factCheckSources.map((x: any) => ({
      url: str(x?.url), title: str(x?.title), excerpt: str(x?.excerpt),
      ...(x?.provenance?.provider === 'WIKIPEDIA_KO' && { provenance: {
        provider: 'WIKIPEDIA_KO', revision: str(x.provenance.revision), retrievedAt: str(x.provenance.retrievedAt),
      } }),
    })),
  };
}

/** Client-side readiness only (the server is the authority): the fields the schema needs are filled. */
export function briefReady(b: BriefDraft): boolean {
  return !!b.title.trim() && !!b.hook.trim() && b.beats.length >= LIMITS.beatsMin && b.beats.length <= LIMITS.beatsMax
    && b.beats.every((x) => x.hint.trim()) && b.sources.some((x) => x.url.trim() && x.title.trim());
}

const SERVER_TEXT: Record<string, string> = {
  BRIEF_HOOK_TOO_LONG: '훅이 2초 안에 말하기에 깁니다(20음절 이하).', BRIEF_HOOK_LANGUAGE: '훅은 한글로 씁니다.',
  BRIEF_FORBIDDEN_TERM: '제목·훅에 금지어가 있습니다.', BRIEF_ABSTRACTED_WITHOUT_TERMS: '추상화 경로는 금지어가 필요합니다.',
};
const issueText = (m: string): string => {
  const [code, a] = m.split(':');
  if (code === 'BRIEF_FACT_WITHOUT_SOURCE') return `비트 ${a}: 사실 비트는 출처 번호가 필요합니다.`;
  if (code === 'BRIEF_SOURCE_REF') return `비트 ${a}: 없는 출처 번호입니다.`;
  if (code === 'BRIEF_BEAT_ORDER') return `비트 ${a}: 순서는 훅 → 사실/반전 → 결론입니다.`;
  if (code === 'BRIEF_DURATION') return '설명형 쇼츠는 20–30초입니다.';
  if (code === 'TOPIC_GATE') return `주제 게이트에 걸렸습니다(${m.slice(11)}). 표현을 바꾸세요.`;
  return SERVER_TEXT[code!] ?? m;
};

export function BriefFields({ brief, voice, set, issues }: { brief: BriefDraft; voice: string; set: (b: BriefDraft, voice?: string) => void; issues: ApiIssue[] }) {
  const [paste, setPaste] = useState('');
  const [pasteError, setPasteError] = useState<string | null>(null);
  const mine = issues.filter((i) => i.path.startsWith('input.topicBrief') || i.path === 'input.voiceProfileId');
  const upd = (p: Partial<BriefDraft>) => set({ ...brief, ...p });
  const beat = (i: number, p: Partial<BriefBeatDraft>) => upd({ beats: brief.beats.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const source = (i: number, p: Partial<BriefSourceDraft>) => upd({ sources: brief.sources.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const refs = brief.sources.map((_, i) => i + 1);
  return (
    <div className="stack">
      <TextArea label="브리프 JSON 붙여넣기 (선택)" rows={2} value={paste} onChange={(e) => { setPaste(e.target.value); setPasteError(null); }}
        hint="topic-brief/v1 JSON을 붙여넣고 불러오면 아래 칸이 채워집니다." />
      <div><Button variant="secondary" disabled={!paste.trim()} onClick={() => {
        const b = briefFromJson(paste);
        if (b) { set(b); setPaste(''); } else setPasteError('topic-brief/v1 JSON이 아닙니다.');
      }}>JSON 불러오기</Button></div>
      {pasteError && <Alert tone="warning">{pasteError}</Alert>}
      {mine.length > 0 && <Alert tone="danger">{mine.map((i) => <div key={i.path + i.message}>{issueText(i.message)}</div>)}</Alert>}

      <div className="grid-3">
        <Select label="분류" value={brief.category} onChange={(e) => upd({ category: e.target.value })}>
          {Object.entries(BRIEF_CATEGORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
        <Select label="경로" value={brief.path} onChange={(e) => upd({ path: e.target.value })}>
          <option value="DIRECT">직접 (DIRECT)</option>
          <option value="ABSTRACTED">추상화 (ABSTRACTED)</option>
        </Select>
        <Select label="내레이션 음성 (supertonic3.ko)" value={voice} onChange={(e) => set(brief, e.target.value)} error={issues.find((i) => i.path === 'input.voiceProfileId')?.message}>
          {EXPLAINER_VOICES.map((v) => <option key={v} value={v}>{v}{v === EXPLAINER_DEFAULT_VOICE ? ' (기본)' : ''}</option>)}
        </Select>
      </div>
      {(brief.category === 'HISTORY' || brief.category === 'MYTH_FOLKLORE') && <Alert tone="info">역사·신화 주제는 검토 화면에서 사실 확인을 체크해야 승인됩니다.</Alert>}
      <TextField label="제목" value={brief.title} maxLength={LIMITS.title} onChange={(e) => upd({ title: e.target.value })} hint={`${LIMITS.title}자 이하 · 프로젝트 주제로 쓰입니다`} />
      <TextField label="훅 질문 (화면 0–2초)" value={brief.hook} maxLength={LIMITS.hook} onChange={(e) => upd({ hook: e.target.value })} hint="2초 안에 말할 수 있는 한 문장(20음절 이하)" />
      <TextField label="관점 (선택)" value={brief.angle} maxLength={LIMITS.angle} onChange={(e) => upd({ angle: e.target.value })} />

      <fieldset className={s.fieldset}>
        <legend className="field__label">사실 확인 출처</legend>
        {brief.sources.map((x, i) => (
          <div key={i} className="stack">
            <div className="grid-3">
            <TextField label={`[${i + 1}] URL`} value={x.url} placeholder="https://" onChange={(e) => source(i, { url: e.target.value, excerpt: '', provenance: undefined })} />
            <TextField label="제목" value={x.title} onChange={(e) => source(i, { title: e.target.value })} />
            <div><Button variant="secondary" size="sm" disabled={brief.sources.length <= 1}
              onClick={() => upd({ sources: brief.sources.filter((_, j) => j !== i), beats: brief.beats.map((b) => ({ ...b, sourceRefs: b.sourceRefs.filter((r) => r !== i + 1).map((r) => (r > i + 1 ? r - 1 : r)) })) })}>삭제</Button></div>
            </div>
            <TextArea label="출처 발췌 (선택)" rows={2} maxLength={600} value={x.excerpt ?? ''}
              onChange={(e) => source(i, { excerpt: e.target.value, provenance: undefined })}
              hint={x.provenance ? `한국어 위키백과 판 ${x.provenance.revision}` : '발췌는 주장과 대사의 사실 검사에 사용합니다.'} />
          </div>
        ))}
        <div><Button variant="secondary" size="sm" disabled={brief.sources.length >= LIMITS.sources} onClick={() => upd({ sources: [...brief.sources, { url: '', title: '' }] })}>출처 추가</Button></div>
      </fieldset>

      <fieldset className={s.fieldset}>
        <legend className="field__label">비트 {brief.beats.length}개 (훅 → 사실·반전 4–7개 → 결론, CTA는 자동)</legend>
        {brief.beats.map((x, i) => (
          <div key={i} className="stack">
            <div className="grid-3">
              <Select label={`${i + 1}. 역할`} value={x.purpose} onChange={(e) => beat(i, { purpose: e.target.value })}>
                {Object.entries(PURPOSE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
              <Select label="의도" value={x.intent} onChange={(e) => beat(i, { intent: e.target.value })}>
                {INTENTS.map((k) => <option key={k} value={k}>{k}</option>)}
              </Select>
              <div>
                <span className="field__label">출처 번호</span>
                <div className={s.choices}>
                  {refs.map((r) => (
                    <label key={r}><input type="checkbox" checked={x.sourceRefs.includes(r)}
                      onChange={(e) => beat(i, { sourceRefs: e.target.checked ? [...x.sourceRefs, r].sort((a, b) => a - b) : x.sourceRefs.filter((n) => n !== r) })} /> [{r}]</label>
                  ))}
                </div>
              </div>
            </div>
            <TextField label="내용 힌트 (사실 그대로)" value={x.hint} maxLength={LIMITS.hint} onChange={(e) => beat(i, { hint: e.target.value })} />
          </div>
        ))}
        <div className={s.footer}>
          <Button variant="secondary" size="sm" disabled={brief.beats.length <= LIMITS.beatsMin}
            onClick={() => upd({ beats: [...brief.beats.slice(0, -2), brief.beats.at(-1)!] })}>사실 비트 빼기</Button>
          <Button variant="secondary" size="sm" disabled={brief.beats.length >= LIMITS.beatsMax}
            onClick={() => upd({ beats: [...brief.beats.slice(0, -1), { purpose: 'FACT', intent: 'DETAIL', hint: '', sourceRefs: [1] }, brief.beats.at(-1)!] })}>사실 비트 추가</Button>
        </div>
      </fieldset>
      <TextArea label="금지어 (쉼표로 구분)" rows={2} value={brief.forbiddenTerms} onChange={(e) => upd({ forbiddenTerms: e.target.value })}
        hint="대사·화면 글자에 나오면 차단됩니다(영문은 그림 속 글자도 검사)." />
    </div>
  );
}
