'use client';
import Link from 'next/link';
import { useState } from 'react';
import { errorMessage } from '../../lib/api';
import { NOTIFICATION_KIND_LABEL, type NotificationItem, type NotificationSettings, opsApi } from '../../lib/api-ops';
import { kst, relative } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { useSession } from '../../lib/session-context';
import { Alert, Badge, Button, Card, Checkbox, EmptyState, ErrorState, Loading, PageHeader, Select, Tabs } from '../ui';
import s from './ops.module.css';

const SEVERITY_TONE: Record<string, 'info' | 'warning' | 'danger'> = { info: 'info', warning: 'warning', danger: 'danger' };
const PAGE = 30;

/** W14 notification centre (§5.14): read, read all, per-kind switches (failure/blocked, rights and token expiry cannot be turned off). */
export function NotificationsView() {
  const me = useSession();
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [kind, setKind] = useState('');
  const [extra, setExtra] = useState<NotificationItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const list = useApi(async (signal) => {
    const r = await opsApi.notifications({ unread: filter === 'unread', kind: kind || undefined, limit: PAGE }, signal);
    setExtra([]); setCursor(r.nextCursor);
    return r;
  }, [filter, kind]);
  const items = [...(list.data?.items ?? []), ...extra];

  async function loadMore() {
    if (!cursor) return;
    setMore(true);
    try {
      const r = await opsApi.notifications({ unread: filter === 'unread', kind: kind || undefined, limit: PAGE, cursor });
      setExtra((x) => [...x, ...r.items]); setCursor(r.nextCursor);
    } catch (e) { setActionError(errorMessage(e)); } finally { setMore(false); }
  }
  async function markRead(n: NotificationItem) {
    setBusy(n.id); setActionError(null);
    try { await opsApi.read(n.id); await list.reload(); } catch (e) { setActionError(errorMessage(e)); } finally { setBusy(null); }
  }
  async function markAll() {
    setBusy('all'); setActionError(null);
    try { await opsApi.readAll(); await list.reload(); } catch (e) { setActionError(errorMessage(e)); } finally { setBusy(null); }
  }

  return (
    <>
      <PageHeader title="알림 센터" actions={<Button variant="secondary" onClick={() => void markAll()} loading={busy === 'all'} disabled={!list.data?.unread}>모두 읽음</Button>} />
      <div className="toolbar">
        <Tabs label="읽음 필터" value={filter} onChange={setFilter} tabs={[{ key: 'all', label: '전체' }, { key: 'unread', label: `안 읽음${list.data ? ` ${list.data.unread}` : ''}` }]} />
        <Select label="종류" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">전체</option>
          {Object.entries(NOTIFICATION_KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </Select>
      </div>
      {actionError && <Alert tone="danger">{actionError}</Alert>}
      {list.error && !list.data && <ErrorState message={list.error} onRetry={() => void list.reload()} />}
      {list.loading && !list.data && <Loading />}
      {list.data && (items.length === 0 ? <EmptyState title="알림이 없습니다" /> : (
        <Card>
          <ul className={s.list}>
            {items.map((n) => (
              <li key={n.id} className={s.listItem}>
                <span className={`${s.dot} ${n.readAt ? s.dotRead : ''}`} aria-label={n.readAt ? '읽음' : '안 읽음'} />
                <span className={s.grow}>
                  <span className="row" style={{ gap: 6 }}>
                    <Badge tone={SEVERITY_TONE[n.severity] ?? 'neutral'}>{NOTIFICATION_KIND_LABEL[n.kind] ?? n.kind}</Badge>
                    <span className={n.readAt ? '' : s.unread}>{n.href ? <Link href={n.href} onClick={() => { if (!n.readAt) void opsApi.read(n.id).catch(() => {}); }}>{n.title}</Link> : n.title}</span>
                  </span>
                  {n.body && <span className={`muted ${s.small}`} style={{ display: 'block' }}>{n.body}</span>}
                  <span className={`muted ${s.small}`} title={kst(n.createdAt)}>{relative(n.createdAt)}</span>
                </span>
                {!n.readAt && <Button size="sm" variant="ghost" loading={busy === n.id} onClick={() => void markRead(n)}>읽음</Button>}
              </li>
            ))}
          </ul>
          {cursor && <div className="row" style={{ justifyContent: 'center', marginTop: 8 }}><Button variant="secondary" size="sm" loading={more} onClick={() => void loadMore()}>더 보기</Button></div>}
        </Card>
      ))}
      <SettingsCard canEdit={me.can('project.run')} />
    </>
  );
}

function SettingsCard({ canEdit }: { canEdit: boolean }) {
  const st = useApi((signal) => opsApi.notificationSettings(signal));
  const [saving, setSaving] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function toggle(kind: string, enabled: boolean) {
    setSaving(kind); setErr(null);
    try { st.setData(await opsApi.putNotificationSettings([{ kind, enabled }]) as NotificationSettings); } catch (e) { setErr(errorMessage(e)); } finally { setSaving(null); }
  }
  return (
    <div style={{ marginTop: 24 }}><Card className="stack">
      <h2 className="section-title">알림 설정</h2>
      <p className={`muted ${s.small}`}>실패·차단, 권리 만료, 토큰 만료 알림은 끌 수 없습니다.{!canEdit && ' 설정 변경은 소유자·운영자만 할 수 있습니다.'}</p>
      {err && <Alert tone="danger">{err}</Alert>}
      {st.error && !st.data && <ErrorState message={st.error} onRetry={() => void st.reload()} />}
      {st.data && (
        <div className={s.settingsGrid}>
          {st.data.settings.map((x) => (
            <Checkbox key={x.kind} label={NOTIFICATION_KIND_LABEL[x.kind] ?? x.kind} hint={x.mandatory ? '필수 (끌 수 없음)' : undefined}
              checked={x.enabled} disabled={x.mandatory || !canEdit || saving === x.kind} onChange={(e) => void toggle(x.kind, e.target.checked)} />
          ))}
        </div>
      )}
      <Checkbox label="웹 푸시 받기" hint="후속 — 브라우저 푸시는 아직 지원하지 않습니다." checked={false} disabled onChange={() => {}} />
    </Card></div>
  );
}
