import Link from 'next/link';
import { SETTINGS_NAV } from '../../../components/shell/nav';
import { Card, PageHeader } from '../../../components/ui';

export default function SettingsPage() {
  return (
    <>
      <PageHeader title="설정" />
      <div className="grid-2">
        {SETTINGS_NAV.map((s) => (
          <Card key={s.href} as="article"><Link href={s.href}><h2 className="section-title" style={{ margin: 0 }}>{s.label}</h2></Link></Card>
        ))}
        <Card as="article"><h2 className="section-title muted" style={{ margin: 0 }}>고객사 (후속)</h2><p className="muted">고객사 광고는 후속 범위입니다.</p></Card>
      </div>
    </>
  );
}
