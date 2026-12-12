'use client';
import { type ReactNode, useState } from 'react';
import { errorMessage } from '../../lib/api';
import { type Brand, MAX_UPLOAD_BYTES, type Rights, catalogApi, reviewTone, REVIEW_LABEL, SUBJECT_LABEL } from '../../lib/api-catalog';
import { Alert, Badge, Button, Checkbox, Select, TextField } from '../ui';
import s from './catalog.module.css';

/** Hidden file input behind a button. Rejects files over 8 MB before upload (the server enforces it too). */
export function FileButton({ label, accept, onFile, disabled, size = 'sm', variant = 'secondary' }: {
  label: ReactNode; accept: string; onFile: (f: File) => void | Promise<void>; disabled?: boolean; size?: 'sm'; variant?: 'primary' | 'secondary' | 'ghost';
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <span className="stack" style={{ gap: 4 }}>
      <label className={`${s.fileLabel} btn btn--${variant} ${size === 'sm' ? 'btn--sm' : ''}`} aria-disabled={disabled || busy || undefined} style={disabled ? { opacity: 0.5, pointerEvents: 'none' } : undefined}>
        <input type="file" accept={accept} disabled={disabled || busy} onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          if (f.size > MAX_UPLOAD_BYTES) { setErr('8MB 이하 파일만 올릴 수 있습니다.'); return; }
          setErr(null); setBusy(true);
          try { await onFile(f); } catch (x) { setErr(errorMessage(x)); } finally { setBusy(false); }
        }} />
        {busy ? '올리는 중…' : label}
      </label>
      {err && <span className="field__error" role="alert">{err}</span>}
    </span>
  );
}

export function AssetImg({ id, alt, checker }: { id: string; alt: string; checker?: boolean }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img className={`${s.img} ${checker ? s.checker : ''}`} src={catalogApi.assetUrl(id)} alt={alt} loading="lazy" />;
}

/** Brand version picker with an inline "new brand" form. */
export function BrandPicker({ brands, value, onChange, onCreated, canWrite }: {
  brands: Brand[]; value: string; onChange: (id: string) => void; onCreated: () => Promise<void> | void; canWrite: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="stack" style={{ gap: 6 }}>
      <Select label="브랜드" value={value} onChange={(e) => onChange(e.target.value)} required>
        <option value="">선택하세요</option>
        {brands.map((b) => b.versions[0] && <option key={b.id} value={b.versions[0].id}>{b.name} (v{b.versions[0].versionNo})</option>)}
      </Select>
      {canWrite && !open && <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)}>+ 새 브랜드</Button>}
      {open && (
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <TextField label="새 브랜드 이름" value={name} onChange={(e) => setName(e.target.value)} error={err ?? undefined} />
          <Button type="button" size="sm" loading={busy} disabled={!name.trim()} onClick={async () => {
            setBusy(true); setErr(null);
            try { const b = await catalogApi.createBrand({ name: name.trim() }); await onCreated(); onChange(b.versions[0]!.id); setOpen(false); setName(''); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
          }}>만들기</Button>
        </div>
      )}
    </div>
  );
}

/** Rights record picker with an inline new record (W06-B4: external transfer off by default). New records start PENDING. */
export function RightsPicker({ rights, value, onChange, onCreated, canWrite, defaultSubject = 'OWN_PHOTO', label = '권리 기록' }: {
  rights: Rights[]; value: string; onChange: (id: string) => void; onCreated: () => Promise<void> | void; canWrite: boolean; defaultSubject?: string; label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ label: '', selfShot: defaultSubject === 'OWN_PHOTO', logoConsent: false, generative: true, external: false });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cur = rights.find((r) => r.id === value);
  return (
    <div className="stack" style={{ gap: 6 }}>
      <Select label={label} value={value} onChange={(e) => onChange(e.target.value)} required>
        <option value="">선택하세요</option>
        {rights.filter((r) => r.status !== 'REJECTED').map((r) => <option key={r.id} value={r.id}>{r.label} · {REVIEW_LABEL[r.status]}</option>)}
      </Select>
      {cur && (
        <div className="row">
          <Badge tone={reviewTone(cur.status)}>{REVIEW_LABEL[cur.status]}</Badge>
          {cur.status === 'PENDING' && <span className={`muted ${s.small}`}>소유자가 설정 &gt; 권리에서 승인해야 생성·게시에 쓸 수 있습니다.</span>}
          {!cur.generativeProcessingAllowed && <Badge tone="warning">생성형 가공 불가</Badge>}
        </div>
      )}
      {canWrite && !open && <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)}>+ 새 권리 기록</Button>}
      {open && (
        <div className="card stack" style={{ gap: 6 }}>
          <TextField label="권리 이름" placeholder="예: 원목 펜꽂이 직접 촬영 (본인)" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} error={err ?? undefined} />
          {defaultSubject === 'OWN_PHOTO' && <Checkbox label="촬영자 = 본인" checked={f.selfShot} onChange={(e) => setF({ ...f, selfShot: e.target.checked })} />}
          <Checkbox label="상품의 상표·로고 노출 동의" checked={f.logoConsent} onChange={(e) => setF({ ...f, logoConsent: e.target.checked })} />
          <Checkbox label="생성형 가공 허용" checked={f.generative} onChange={(e) => setF({ ...f, generative: e.target.checked })} />
          <Checkbox label="외부 API 전송 허용" hint="기본 꺼짐. 로컬 전용 실행이면 필요 없습니다." checked={f.external} onChange={(e) => setF({ ...f, external: e.target.checked })} />
          <div className="row">
            <Button type="button" size="sm" loading={busy} disabled={!f.label.trim()} onClick={async () => {
              setBusy(true); setErr(null);
              try {
                const r = await catalogApi.createRights({
                  label: [f.label.trim(), f.selfShot && defaultSubject === 'OWN_PHOTO' ? '촬영자 본인' : '', f.logoConsent ? '상표·로고 노출 동의' : ''].filter(Boolean).join(' · ').slice(0, 120), subjectType: defaultSubject, commercialAllowed: true, generativeProcessingAllowed: f.generative, externalTransferAllowed: f.external,
                  // Same default as 설정 › 권리: API platforms + TikTok; '기타' only when ticked there.
                  allowedPlatforms: ['YOUTUBE_SHORTS', 'INSTAGRAM_REELS', 'TIKTOK'],
                });
                await onCreated(); onChange(r.id); setOpen(false);
              } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
            }}>등록 (검토 대기)</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>취소</Button>
          </div>
          <span className={`muted ${s.small}`}>{SUBJECT_LABEL[defaultSubject] ?? defaultSubject} 권리로 등록됩니다. 촬영자·상표 동의 여부는 권리 이름에 함께 기록됩니다.</span>
        </div>
      )}
    </div>
  );
}

export function ProviderRefNote() {
  return <Alert tone="warning">공급자 이미지는 생성·합성 입력으로 쓸 수 없습니다 (가공권 미확인). 상품 확인용으로만 표시합니다.</Alert>;
}
