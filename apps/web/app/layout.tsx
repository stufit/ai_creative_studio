import type { ReactNode } from 'react';

export const metadata = { title: 'AI Creative Studio', description: '관리자 대시보드 (Phase 1 skeleton)' };

const MENU = ['Projects', 'Products', 'Brands', 'Characters', 'Campaigns', 'Channels', 'Review', 'Costs', 'Analytics', 'Settings'];

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ko">
      <body style={{ margin: 0, fontFamily: 'system-ui, sans-serif', display: 'flex', minHeight: '100vh' }}>
        <nav style={{ width: 200, padding: 16, borderRight: '1px solid #ddd' }}>
          <strong>AI Creative Studio</strong>
          <ul style={{ listStyle: 'none', padding: 0, lineHeight: 2 }}>
            {MENU.map((m) => (<li key={m} style={{ color: m === 'Projects' ? 'inherit' : '#999' }}>{m}</li>))}
          </ul>
        </nav>
        <main style={{ flex: 1, padding: 24 }}>{children}</main>
      </body>
    </html>
  );
}
