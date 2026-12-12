'use client';
import { useState } from 'react';
import { errorMessage } from '../../lib/api';
import { type Brand, catalogApi } from '../../lib/api-catalog';
import { kst } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { useSession } from '../../lib/session-context';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Loading, Modal, PageHeader, TextArea, TextField } from '../ui';
import s from './catalog.module.css';

/** 브랜드 (§4.1 상품 > 브랜드). Versions are immutable; tone and forbidden expressions change by a new version. */
export function BrandsView() {
  const me = useSession();
  const canWrite = me.can('catalog.write');
  const { data, error, reload } = useApi((signal) => catalogApi.brands(signal));
  const [edit, setEdit] = useState<Brand | 'new' | null>(null);
  return (
    <>
      <PageHeader title="브랜드" description="브랜드 톤과 금지 표현. 바꾸면 새 버전이 만들어지고, 이미 만든 영상은 기존 버전을 유지합니다."
        actions={canWrite ? <Button onClick={() => setEdit('new')}>새 브랜드</Button> : undefined} />
      {error && !data && <ErrorState message={error} onRetry={() => void reload()} />}
      {!data && !error && <Loading />}
      {data && !data.brands.length && <EmptyState title="브랜드가 없습니다">상품을 등록하려면 브랜드가 하나 필요합니다.</EmptyState>}
      <div className="stack">
        {data?.brands.map((b) => {
          const v = b.versions[0]!;
          return (
            <Card key={b.id}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <h2 className="section-title">{b.name} <Badge>v{v.versionNo}</Badge></h2>
                {canWrite && <Button size="sm" variant="secondary" onClick={() => setEdit(b)}>새 버전</Button>}
              </div>
              <dl className="kv">
                <dt>톤</dt><dd>{v.tone ?? '—'}</dd>
                <dt>금지 표현</dt><dd>{v.restrictions.length ? v.restrictions.join(', ') : '—'}</dd>
                <dt>버전 기록</dt><dd className={s.small}>{b.versions.map((x) => `v${x.versionNo}${x.createdAt ? ` (${kst(x.createdAt, 'date')})` : ''}`).join(' · ')}</dd>
              </dl>
            </Card>
          );
        })}
      </div>
      {edit && <BrandModal brand={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onDone={async () => { setEdit(null); await reload(); }} />}
    </>
  );
}

function BrandModal({ brand, onClose, onDone }: { brand: Brand | null; onClose: () => void; onDone: () => Promise<void> }) {
  const v = brand?.versions[0];
  const [name, setName] = useState('');
  const [tone, setTone] = useState(v?.tone ?? '');
  const [restrictions, setRestrictions] = useState(v?.restrictions.join('\n') ?? '');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const list = restrictions.split('\n').map((x) => x.trim()).filter(Boolean);
  return (
    <Modal open title={brand ? `${brand.name} 새 버전` : '새 브랜드'} onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>취소</Button>
      <Button loading={busy} disabled={!brand && !name.trim()} onClick={async () => {
        setBusy(true); setErr(null);
        try {
          if (brand) await catalogApi.createBrandVersion(brand.id, { tone: tone || undefined, restrictions: list });
          else await catalogApi.createBrand({ name: name.trim(), tone: tone || undefined, restrictions: list });
          await onDone();
        } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
      }}>저장</Button>
    </>}>
      <div className="stack">
        {err && <Alert tone="danger">{err}</Alert>}
        {!brand && <TextField label="브랜드 이름" value={name} onChange={(e) => setName(e.target.value)} />}
        <TextField label="톤" placeholder="예: 담백하고 정확하게, 과장 없이" value={tone} onChange={(e) => setTone(e.target.value)} />
        <TextArea label="금지 표현 (한 줄에 하나)" rows={4} value={restrictions} onChange={(e) => setRestrictions(e.target.value)} />
      </div>
    </Modal>
  );
}
