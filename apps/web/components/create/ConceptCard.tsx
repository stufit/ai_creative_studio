'use client';
import type { Concept } from '../../lib/api-create';
import { krw } from '../../lib/format';
import { Badge, Button, Chip } from '../ui';
import s from './create.module.css';

const LETTER = ['A', 'B', 'C', 'D', 'E'];
const STATE: Record<Concept['state'], { label: string; tone: 'neutral' | 'success' | 'info' }> = {
  DRAFT: { label: '시안', tone: 'info' }, SELECTED: { label: '영상화됨', tone: 'success' }, ARCHIVED: { label: '보관', tone: 'neutral' },
};

/** One concept of the comparison (§5.5 ⑤): hook, scenes with product/claim marks, estimate, model. */
export function ConceptCard({ c, claimText, canSelect, selecting, onSelect }: {
  c: Concept; claimText: (id: string) => string; canSelect: boolean; selecting: boolean; onSelect?: () => void;
}) {
  const st = STATE[c.state];
  const e = c.estimate;
  return (
    <article className={s.concept} aria-label={`시안 ${LETTER[c.position - 1]}`}>
      <header className={s.conceptHead}>
        <h3>시안 {LETTER[c.position - 1]} · {c.script.angle}</h3>
        <Badge tone={st.tone}>{st.label}</Badge>
      </header>
      <div className={s.keyframe} aria-hidden>키프레임 없음</div>
      <p className={s.hook}>훅 &ldquo;{c.script.hook}&rdquo;</p>
      <ol className={s.scenes}>
        {c.script.scenes.map((sc, i) => (
          <li key={i}>
            <span className={s.sceneTime}>{sc.fromSec}–{sc.toSec}s</span>
            <span className={s.sceneLabel}>{sc.label}</span>
            {sc.locked && <span title="제품 장면 · 잠금 합성" aria-label="제품 장면 잠금">🔒</span>}
            {sc.claimIds.map((id) => <Chip key={id} tone="success">claim: {claimText(id)}</Chip>)}
          </li>
        ))}
      </ol>
      {c.script.notes.filter((n) => !n.startsWith('사용 주장')).map((n) => <p key={n} className={s.hint}>{n}</p>)}
      <p className={s.estimate}>
        예상 {e.videoCostKrw === null ? '— (실행 전 비용 미리보기)' : krw(e.videoCostKrw)} · 약 {e.minutes}분
        {e.productScenes > 0 && <> · 제품 장면 {e.productScenes}</>}
      </p>
      <p className={s.hint}>시안 모델 {c.modelRef} · 시안 비용 0원 · 예산 예약 없음</p>
      {c.state === 'SELECTED' && c.selectedProjectId && <a className="btn btn--secondary btn--sm" href={`/library/${c.selectedProjectId}`}>영상 보기</a>}
      {c.state === 'DRAFT' && canSelect && onSelect && (
        <Button onClick={onSelect} loading={selecting} block>이 시안으로 영상 만들기</Button>
      )}
    </article>
  );
}
