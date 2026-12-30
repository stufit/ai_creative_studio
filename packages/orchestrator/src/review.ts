import type { ProjectRecord } from './domain';

export interface HardFail { source: 'COMPLIANCE' | 'SCENE_QA' | 'FINAL_QA'; code: string; sceneId?: string }

/** Every hard fail that forbids approval (W08 "하드 실패가 하나라도 있으면 승인 버튼 대신 사유"). */
export function reviewHardFails(p: ProjectRecord): HardFail[] {
  const out: HardFail[] = [];
  for (const c of p.compliance?.hardFailCodes ?? []) out.push({ source: 'COMPLIANCE', code: c });
  for (const s of Object.values(p.scenes)) for (const c of s.qa?.hardFails ?? []) out.push({ source: 'SCENE_QA', code: c, sceneId: s.sceneId });
  if (p.finalQa && !p.finalQa.passed) for (const c of p.finalQa.technical.length ? p.finalQa.technical : ['FINAL_QA_FAILED']) out.push({ source: 'FINAL_QA', code: c });
  return out;
}
