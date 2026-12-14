import type { Role } from '../../lib/types';

/**
 * Information architecture of docs/PLATFORM_WEB_DESIGN.md §4.1. `roles` hides an entry from roles that cannot use it
 * (a convenience only; the API refuses regardless). `badge` names a counter from GET /v1/nav/counts.
 * Customer ads (CLIENT_AD) are follow-up scope: the entry is shown disabled with "(후속)" and links nowhere.
 */
export interface NavItem { href: string; label: string; roles?: Role[]; badge?: 'review' | 'notifications'; indent?: boolean; disabled?: boolean }
export interface NavGroup { label?: string; items: NavItem[] }

const STAFF: Role[] = ['OWNER', 'OPERATOR', 'VIEWER'];
const WRITERS: Role[] = ['OWNER', 'OPERATOR'];

export const NAV: NavGroup[] = [
  { items: [{ href: '/', label: '홈', roles: STAFF }] },
  {
    label: '제작', items: [
      { href: '/board', label: '제작 보드', roles: STAFF },
      { href: '/topics', label: '주제 인박스', roles: STAFF, indent: true },
      { href: '/new', label: '새 영상 만들기', roles: WRITERS, indent: true },
      { href: '/series', label: '시리즈·자동화', roles: STAFF, indent: true },
    ],
  },
  { items: [{ href: '/library', label: '콘텐츠 라이브러리', roles: STAFF }, { href: '/review', label: '검수 대기', roles: STAFF, badge: 'review' }] },
  {
    label: '게시', items: [
      { href: '/publish', label: '게시 일정', roles: STAFF },
      { href: '/tracking', label: '추적 링크·랜딩', roles: STAFF, indent: true },
    ],
  },
  {
    label: '상품', items: [
      { href: '/products', label: '상품', roles: STAFF },
      { href: '/claims', label: '주장·증빙', roles: STAFF, indent: true },
      { href: '/brands', label: '브랜드', roles: STAFF, indent: true },
    ],
  },
  { label: '분석', items: [{ href: '/performance', label: '성과', roles: STAFF }, { href: '/costs', label: '비용', roles: STAFF }] },
  {
    label: '운영', items: [
      { href: '/notifications', label: '알림 센터', roles: STAFF, badge: 'notifications' },
      { href: '/settings', label: '설정', roles: STAFF },
      { href: '#client-ad', label: '고객사 (후속)', disabled: true },
    ],
  },
];

/** Mobile (< 768px) bottom tabs: 홈 · 검수 · 보드 · 라이브러리 · 알림 (§4.1). */
export const BOTTOM_TABS: NavItem[] = [
  { href: '/', label: '홈' },
  { href: '/review', label: '검수', badge: 'review' },
  { href: '/board', label: '보드' },
  { href: '/library', label: '라이브러리' },
  { href: '/notifications', label: '알림', badge: 'notifications' },
];

export const SETTINGS_NAV: { href: string; label: string }[] = [
  { href: '/settings/channels', label: '채널 연결' },
  { href: '/settings/commerce', label: '커머스 계정' },
  { href: '/settings/rights', label: '캐릭터·음성·권리' },
  { href: '/settings/features', label: '기능 상태' },
];

export const isActive = (pathname: string, href: string): boolean => (href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`));
