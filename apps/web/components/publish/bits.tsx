'use client';
import { useState } from 'react';
import { type PlatformChip, type PostPlatform, type PostView, publishApi, publishError } from '../../lib/api-publish';
import { fromKstInput } from '../../lib/format';
import { PLATFORM_LABEL, PLATFORM_SHORT, POST_KIND_LABEL, POST_STATE_LABEL, PURPOSE_LABEL } from '../../lib/labels';
import { Alert, Badge, Button, Modal, Select, TextArea, TextField, type Tone } from '../ui';
import s from './publish.module.css';

const PLAT_STATUS_LABEL: Record<PlatformChip['status'], string> = { PUBLISHED: '게시됨', LINKED: '링크 등록', SCHEDULED: '예약', MANUAL_PENDING: '수동 게시 대기', FAILED: '실패·차단' };

/** Platform marks: filled = published, outline = scheduled, red = failed, dashed = manual link. */
export function PlatformChips({ items }: { items: PlatformChip[] }) {
  if (!items.length) return <span className="muted">미게시</span>;
  return (
    <span className={s.plats}>
      {items.map((p) => (
        <span key={p.platform} className={`${s.plat} ${s[`plat${p.status}`] ?? ''}`} title={`${PLATFORM_LABEL[p.platform]} · ${PLAT_STATUS_LABEL[p.status]}`}>
          {PLATFORM_SHORT[p.platform]}<span className="visually-hidden"> {PLAT_STATUS_LABEL[p.status]}</span>
        </span>
      ))}
    </span>
  );
}

export const postTone = (state: string): Tone =>
  state === 'PUBLISHED' ? 'success' : state === 'SCHEDULED' || state === 'PUBLISHING' ? 'info'
    : state === 'MANUAL_PENDING' ? 'warning' : ['FAILED', 'PUBLISH_UNKNOWN', 'BLOCKED', 'RECONCILING'].includes(state) ? 'danger' : 'neutral';
export const PostStateBadge = ({ state }: { state: string }) => <Badge tone={postTone(state)}>{POST_STATE_LABEL[state] ?? state}</Badge>;
export const KindBadge = ({ post }: { post: Pick<PostView, 'kind' | 'systemApproval'> }) => (
  <span className="row" style={{ gap: 4 }}>
    <Badge>{POST_KIND_LABEL[post.kind] ?? post.kind}</Badge>
    {!post.systemApproval && <Badge tone="warning">시스템 승인 기록 없음</Badge>}
  </span>
);

const PLATFORMS: PostPlatform[] = ['YOUTUBE', 'INSTAGRAM', 'TIKTOK', 'OTHER'];
function guessPlatform(url: string): PostPlatform | null {
  try {
    const h = new URL(url).hostname.toLowerCase();
    const is = (d: string) => h === d || h.endsWith(`.${d}`);
    if (is('youtube.com') || is('youtu.be')) return 'YOUTUBE';
    if (is('instagram.com') || is('instagr.am')) return 'INSTAGRAM';
    if (is('tiktok.com')) return 'TIKTOK';
    return 'OTHER';
  } catch { return null; }
}

/** S4: register a video made and posted outside the system. A record, not a publish; the page is never fetched. */
export function ExternalVideoModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (projectId: string) => void }) {
  const [f, setF] = useState({ title: '', url: '', platform: '' as PostPlatform | '', purpose: 'ENTERTAINMENT', publishedAt: '', thumbnailUrl: '', note: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const platform = f.platform || guessPlatform(f.url) || 'OTHER';
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await publishApi.registerExternal({ title: f.title, url: f.url, platform, purpose: f.purpose, publishedAt: fromKstInput(f.publishedAt), thumbnailUrl: f.thumbnailUrl || undefined, note: f.note || undefined });
      onDone(r.project.id);
    } catch (e) { setErr(publishError(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} title="외부 영상 추가" onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>닫기</Button><Button onClick={submit} loading={busy} disabled={!f.title || !f.url}>등록</Button></>}>
      <div className="stack">
        <Alert tone="info">플랫폼 밖에서 만들어 올린 영상의 기록입니다. 배지 “외부 제작 · 시스템 승인 기록 없음”이 붙습니다. 시스템이 만든 영상은 승인 후 수동 게시 경로로 등록하세요.</Alert>
        <TextField label="제목" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} maxLength={120} required />
        <TextField label="게시물 URL" type="url" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="https://www.tiktok.com/@.../video/..." hint="URL 형식만 검사하며 페이지를 열어보지 않습니다." />
        <div className="grid-2">
          <Select label="플랫폼 (URL에서 추정)" value={platform} onChange={(e) => setF({ ...f, platform: e.target.value as PostPlatform })}>
            {PLATFORMS.map((p) => <option key={p} value={p}>{PLATFORM_LABEL[p]}</option>)}
          </Select>
          <Select label="목적" value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })}>
            {['ENTERTAINMENT', 'OWN_PRODUCT', 'AFFILIATE'].map((p) => <option key={p} value={p}>{PURPOSE_LABEL[p]}</option>)}
          </Select>
        </div>
        <TextField label="게시 시각 (KST)" type="datetime-local" value={f.publishedAt} onChange={(e) => setF({ ...f, publishedAt: e.target.value })} />
        <TextField label="썸네일 URL (선택)" type="url" value={f.thumbnailUrl} onChange={(e) => setF({ ...f, thumbnailUrl: e.target.value })} />
        <TextArea label="메모 (선택)" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={500} rows={2} />
        {err && <Alert tone="danger">{err}</Alert>}
      </div>
    </Modal>
  );
}

/** Register the published link of a manual post (MANUAL_PENDING → PUBLISHED). */
export function ManualLinkModal({ post, onClose, onDone }: { post: PostView | null; onClose: () => void; onDone: () => void }) {
  const [url, setUrl] = useState('');
  const [at, setAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!post) return null;
  const guessed = url ? guessPlatform(url) : null;
  const mismatch = !!guessed && post.platform !== 'OTHER' && guessed !== post.platform;
  const submit = async () => {
    setBusy(true); setErr(null);
    try { await publishApi.manualLink(post.id, url, fromKstInput(at)); setUrl(''); setAt(''); onDone(); } catch (e) { setErr(publishError(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open title={`링크 등록 · ${PLATFORM_LABEL[post.platform]}`} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>닫기</Button><Button onClick={submit} loading={busy} disabled={!url || mismatch}>등록</Button></>}>
      <div className="stack">
        <dl className="kv">
          <dt>영상</dt><dd>{post.projectTitle ?? '—'}</dd>
          <dt>버전</dt><dd>{post.renderVersion ? `v${post.renderVersion}` : '—'} (승인된 버전)</dd>
          <dt>채널</dt><dd>{post.channelName ?? PLATFORM_LABEL[post.platform]}</dd>
        </dl>
        <TextField label="게시물 URL" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://"
          error={mismatch ? `${PLATFORM_LABEL[post.platform]} 주소가 아닙니다.` : undefined} hint="URL 형식만 검사하며 페이지를 크롤링하지 않습니다." />
        <TextField label="게시 시각 (KST, 비우면 지금)" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
        {err && <Alert tone="danger">{err}</Alert>}
      </div>
    </Modal>
  );
}
