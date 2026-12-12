'use client';
import Link from 'next/link';
import { useState } from 'react';
import { opsApi } from '../../lib/api-ops';
import { krw, kst } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { PURPOSE_LABEL, STATE_LABEL, stateTone } from '../../lib/labels';
import { Badge, EmptyState, ErrorState, Loading, PageHeader, Select, StatTile } from '../ui';
import s from './ops.module.css';

/** W15 costs (§5.15): per project max / committed (reserved) / settled (ADR-0009); caps arrive with P1-OPS. Unknown = —. */
export function CostsView() {
  const [month, setMonth] = useState('');
  const r = useApi((signal) => opsApi.costs(month || undefined, signal), [month]);
  const d = r.data;
  return (
    <>
      <PageHeader title="비용" description="프로젝트별 상한·예약·정산. 알 수 없는 값은 —로 표시합니다." actions={(
        <Select label="월 (KST, 생성월 기준)" value={month} onChange={(e) => setMonth(e.target.value)}>
          <option value="">전체 기간</option>
          {(d?.months ?? []).map((m) => <option key={m} value={m}>{m}</option>)}
        </Select>
      )} />
      {r.error && !d && <ErrorState message={r.error} onRetry={() => void r.reload()} />}
      {r.loading && !d && <Loading />}
      {d && (
        <div className="stack">
          <div className="tiles">
            <StatTile label="상한 합계" value={d.totals.maxCostKrw === null ? null : krw(d.totals.maxCostKrw)} />
            <StatTile label="예약(사용 중)" value={d.totals.committedKrw === null ? null : krw(d.totals.committedKrw)} />
            <StatTile label="정산" value={d.totals.settledKrw === null ? null : krw(d.totals.settledKrw)} />
            <StatTile label="월 상한" value={d.caps.monthlyKrw === null ? null : krw(d.caps.monthlyKrw)} hint="후속 (P1-OPS)" />
            <StatTile label="일 상한" value={d.caps.dailyKrw === null ? null : krw(d.caps.dailyKrw)} hint="후속 (P1-OPS)" />
          </div>
          {d.totals.unknown > 0 && <p className={`muted ${s.small}`}>비용을 알 수 없는 영상 {d.totals.unknown}개는 합계에서 제외했습니다 (외부 제작 등).</p>}
          {d.projects.length === 0 ? <EmptyState title="이 기간의 영상이 없습니다" /> : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr><th>영상</th><th className={s.hideMobile}>목적</th><th>상태</th><th className={s.num}>상한</th><th className={s.num}>예약</th><th className={s.num}>정산</th><th className={s.hideMobile}>생성</th></tr>
                </thead>
                <tbody>
                  {d.projects.map((p) => (
                    <tr key={p.projectId}>
                      <td><Link href={`/library/${p.projectId}`}>{p.title ?? '제목 없음'}</Link></td>
                      <td className={s.hideMobile}>{PURPOSE_LABEL[p.purpose] ?? p.purpose}</td>
                      <td><Badge tone={stateTone(p.state)}>{STATE_LABEL[p.state] ?? p.state}</Badge></td>
                      <td className={s.num}>{krw(p.maxCostKrw)}</td>
                      <td className={s.num}>{krw(p.committedKrw)}</td>
                      <td className={s.num}>{krw(p.settledKrw)}</td>
                      <td className={s.hideMobile}>{kst(p.createdAt, 'date')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  );
}
