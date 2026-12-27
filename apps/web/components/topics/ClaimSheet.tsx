'use client';
import { DEFAULT_NARRATION_VOICE, koreanNarrationVoice } from '@acs/contracts/src/narration';
import { NarrationVoice } from '../create/NarrationVoice';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ApiError, errorMessage } from '../../lib/api';
import { type BriefView, CATEGORY_LABEL, type ClaimBody, topicsApi } from '../../lib/api-topics';
import { Alert, Button, Modal, Select, TextArea, TextField } from '../ui';
import s from './topics.module.css';

/**
 * Hand-off of an approved inbox brief to the narrated explainer (POST /v1/topic-briefs/:id/claim). The inbox angle was
 * written by a local model and can be wrong, so the person adds what backs it: the sources with the passage (excerpt)
 * each beat relies on, the beats as they should be said (hook, 4–7 facts/twists, ending), and the animal the pictures
 * must show. The server's source gate refuses claims whose numbers or superlatives are not in the cited excerpts, and
 * the local claim judge checks the rest before any script or picture is made.
 */
const PURPOSES = ['HOOK', 'FACT', 'TWIST', 'ENDING'];
const PURPOSE_LABEL: Record<string, string> = { HOOK: '훅', FACT: '사실', TWIST: '반전', ENDING: '결론' };
const INTENTS = ['QUESTION', 'CONTEXT', 'DETAIL', 'COMPARISON', 'EXAMPLE', 'CONFLICT', 'REVERSAL', 'PAYOFF'];
/** The server's codes in words (FACT_SOURCE:<code>:<scene>…). */
const ISSUE_LABEL: Record<string, string> = {
  DISCOVERY_METRICS: '트렌드 지표 페이지는 발췌 출처로 사용할 수 없음',
  CLAIM_WITHOUT_EXCERPT: '인용한 출처에 발췌가 없음', CLAIM_NUMBER_NOT_IN_SOURCE: '숫자가 발췌에 없음', CLAIM_SUPERLATIVE_NOT_IN_SOURCE: '최상급 표현이 발췌에 없음',
  SUBJECT_NOT_IN_SOURCES: '발췌에 주인공 동물 이름이 없음', BRIEF_SUBJECT_REQUIRED: '동물 주제는 주인공 동물이 필요함', BRIEF_FACT_WITHOUT_SOURCE: '사실 비트에 출처 번호가 없음',
  BRIEF_BEAT_COUNT: '비트 수(훅 + 사실·반전 4–7개 + 결론)', BRIEF_BEAT_ORDER: '비트 순서', BRIEF_HOOK_TOO_LONG: '훅이 2초에 말하기엔 김', BRIEF_SOURCE_REF: '없는 출처 번호',
};
const issueText = (m: string) => {
  const parts = m.replace(/^FACT_SOURCE:/, '').split(':');
  return `${ISSUE_LABEL[parts[0]!] ?? parts[0]}${parts.length > 1 ? ` (${parts.slice(1).join(' · ')})` : ''}`;
};
const KO_EN: Record<string, string> = { 펭귄: 'penguin', 호랑이: 'tiger', 카피바라: 'capybara', 판다: 'panda', 상어: 'shark', 고양이: 'cat', 강아지: 'dog', 토끼: 'rabbit' };

interface BeatRow { purpose: string; intent: string; hint: string; refs: string }
interface SourceRow { url: string; title: string; excerpt: string }

export function ClaimSheet({ brief, label, onClose }: { brief: BriefView; label: string; onClose: () => void }) {
  const router = useRouter();
  const b = brief.brief;
  const ko = label.split('·').map((x) => x.trim()).find((x) => KO_EN[x]) ?? '';
  const [title, setTitle] = useState([...b.title].slice(0, 30).join(''));
  const [hook, setHook] = useState([...b.hook].slice(0, 40).join(''));
  const [voiceProfileId, setVoice] = useState(b.voiceProfileId ?? DEFAULT_NARRATION_VOICE);
  const [subjectKo, setSubjectKo] = useState(ko);
  const [subjectEn, setSubjectEn] = useState(KO_EN[ko] ?? '');
  const [beats, setBeats] = useState<BeatRow[]>(b.beats.map((x) => ({ purpose: x.purpose, intent: x.intent, hint: x.hint, refs: x.purpose === 'HOOK' ? '' : '1' })));
  const [sources, setSources] = useState<SourceRow[]>([{ url: '', title: '', excerpt: '' }]);
  const [json, setJson] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; issues: string[] } | null>(null);

  const body = (): ClaimBody => ({
    title: title.trim(), hook: hook.trim(), voiceProfileId, ...(subjectKo.trim() && subjectEn.trim() ? { subject: { ko: subjectKo.trim(), en: subjectEn.trim().toLowerCase() } } : {}),
    beats: beats.map((x) => {
      const refs = x.refs.split(/[,\s]+/).map(Number).filter((n) => Number.isInteger(n) && n > 0);
      return { purpose: x.purpose, intent: x.intent, hint: x.hint.trim(), ...(refs.length ? { sourceRefs: refs } : {}) };
    }),
    sources: sources.filter((x) => x.url.trim() || x.title.trim()).map((x) => ({ url: x.url.trim(), title: x.title.trim(), ...(x.excerpt.trim() ? { excerpt: x.excerpt.trim() } : {}) })),
  });
  const applyJson = () => {
    try {
      const v = JSON.parse(json) as ClaimBody;
      if (!Array.isArray(v.beats) || !Array.isArray(v.sources)) throw new Error('beats와 sources가 필요합니다.');
      if (v.voiceProfileId !== undefined && !koreanNarrationVoice(v.voiceProfileId)) throw new Error('지원하는 한국어 음성을 선택하세요.');
      if (v.voiceProfileId) setVoice(v.voiceProfileId);
      if (v.title) setTitle(v.title);
      if (v.hook) setHook(v.hook);
      if (v.subject) { setSubjectKo(v.subject.ko); setSubjectEn(v.subject.en); }
      setBeats(v.beats.map((x) => ({ purpose: x.purpose, intent: x.intent, hint: x.hint, refs: (x.sourceRefs ?? []).join(',') })));
      setSources(v.sources.map((x) => ({ url: x.url, title: x.title, excerpt: x.excerpt ?? '' })));
      setError(null);
    } catch (e) { setError({ text: `JSON을 읽지 못했습니다: ${(e as Error).message}`, issues: [] }); }
  };
  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const r = await topicsApi.claim(brief.id, body());
      router.push(`/board?highlight=${encodeURIComponent(r.projectId)}`);
    } catch (e) {
      setError({ text: e instanceof ApiError && e.reason === 'FACT_SOURCES_INSUFFICIENT' ? '출처 발췌가 각 비트의 주장을 뒷받침하지 않습니다. 아무것도 만들지 않았습니다.' : errorMessage(e),
        issues: e instanceof ApiError ? e.issues.map((i) => issueText(i.message)) : [] });
    } finally { setBusy(false); }
  };
  const setBeat = (i: number, patch: Partial<BeatRow>) => setBeats(beats.map((x, n) => (n === i ? { ...x, ...patch } : x)));
  const setSource = (i: number, patch: Partial<SourceRow>) => setSources(sources.map((x, n) => (n === i ? { ...x, ...patch } : x)));

  return (
    <Modal open wide title="설명형 쇼츠로 제작" onClose={onClose} footer={<>
      <Button variant="secondary" onClick={onClose}>취소</Button>
      <Button loading={busy} onClick={submit}>출처 확인 후 제작 시작</Button>
    </>}>
      <Alert tone="warning">
        승인한 각도는 로컬 모델이 쓴 것이라 사실이 틀릴 수 있습니다. 각 사실·반전·결론 비트에 출처 번호를 달고, 그 출처의 <strong>발췌</strong>(근거 문장)를 붙여 넣으세요.
        숫자·최상급이 발췌에 없거나, 로컬 판정 모델이 발췌로 뒷받침되지 않는다고 보면 대본·그림을 만들기 전에 멈춥니다.
      </Alert>
      <dl className="kv">
        <dt>인박스 각도</dt><dd>{b.title} — “{b.hook}” · {CATEGORY_LABEL[b.category]} · {b.path === 'DIRECT' ? '직접' : '주제만'}</dd>
        <dt>모델 비트</dt><dd>{b.beats.map((x) => x.hint).join(' → ')}</dd>
        <dt>브리프 해시</dt><dd><code>{brief.briefHash.slice(0, 16)}…</code></dd>
      </dl>
      <div className={s.claimGrid}>
        <TextField label="제목" value={title} maxLength={30} onChange={(e) => setTitle(e.target.value)} />
        <TextField label="훅 질문" value={hook} maxLength={40} onChange={(e) => setHook(e.target.value)} hint="2초 안에 말할 질문(20음절 이하)" />
        <TextField label="주인공 동물 (한국어)" value={subjectKo} onChange={(e) => setSubjectKo(e.target.value)} />
        <TextField label="주인공 동물 (영어 이름)" value={subjectEn} onChange={(e) => setSubjectEn(e.target.value)} hint="그림이 이 동물인지 검사합니다 (예: penguin)" />
      </div>
      <NarrationVoice value={voiceProfileId} onChange={setVoice} excerpt={hook} />
      <h3 className="section-title">비트</h3>
      {beats.map((x, i) => (
        <div key={i} className={s.claimBeat}>
          <Select label={`비트 ${i + 1} 목적`} value={x.purpose} onChange={(e) => setBeat(i, { purpose: e.target.value })}>{PURPOSES.map((p) => <option key={p} value={p}>{PURPOSE_LABEL[p]}</option>)}</Select>
          <Select label={`비트 ${i + 1} 의도`} value={x.intent} onChange={(e) => setBeat(i, { intent: e.target.value })}>{INTENTS.map((p) => <option key={p} value={p}>{p}</option>)}</Select>
          <TextField label={`비트 ${i + 1} 내용`} value={x.hint} maxLength={60} onChange={(e) => setBeat(i, { hint: e.target.value })} />
          <TextField label={`비트 ${i + 1} 출처 번호`} value={x.refs} onChange={(e) => setBeat(i, { refs: e.target.value })} hint="예: 1,2" />
          <Button size="sm" variant="ghost" onClick={() => setBeats(beats.filter((_, n) => n !== i))}>삭제</Button>
        </div>
      ))}
      <Button size="sm" variant="secondary" disabled={beats.length >= 9} onClick={() => setBeats([...beats.slice(0, -1), { purpose: 'FACT', intent: 'DETAIL', hint: '', refs: '1' }, ...beats.slice(-1)])}>사실 비트 추가</Button>
      <h3 className="section-title">출처 (번호 순)</h3>
      {sources.map((x, i) => (
        <div key={i} className={s.claimSource}>
          <TextField label={`출처 ${i + 1} URL`} value={x.url} onChange={(e) => setSource(i, { url: e.target.value })} />
          <TextField label={`출처 ${i + 1} 제목`} value={x.title} onChange={(e) => setSource(i, { title: e.target.value })} />
          <TextArea label={`출처 ${i + 1} 발췌`} value={x.excerpt} rows={3} maxLength={600} onChange={(e) => setSource(i, { excerpt: e.target.value })} hint="비트의 주장을 뒷받침하는 원문 문장(600자 이하). 판정 모델에만 들어가고 대본·그림 프롬프트에는 들어가지 않습니다." />
          <Button size="sm" variant="ghost" onClick={() => setSources(sources.filter((_, n) => n !== i))}>삭제</Button>
        </div>
      ))}
      <Button size="sm" variant="secondary" disabled={sources.length >= 8} onClick={() => setSources([...sources, { url: '', title: '', excerpt: '' }])}>출처 추가</Button>
      <details className={s.details}>
        <summary>JSON으로 붙여넣기</summary>
        <TextArea label="제작 요청 JSON 붙여넣기" value={json} rows={5} onChange={(e) => setJson(e.target.value)} hint='{"title","hook","subject":{"ko","en"},"beats":[…],"sources":[{"url","title","excerpt"}]}' />
        <Button size="sm" variant="secondary" onClick={applyJson}>JSON 적용</Button>
      </details>
      {error && <Alert tone="danger">{error.text}{error.issues.length > 0 && <ul>{error.issues.map((t, i) => <li key={i}>{t}</li>)}</ul>}</Alert>}
    </Modal>
  );
}
