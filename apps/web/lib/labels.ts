import type { Tone } from '../components/ui';

/** Korean labels shared by every screen (keep one vocabulary across board, library, review and publish). */
export const STATE_LABEL: Record<string, string> = {
  DRAFT: '기획', VALIDATING: '검증 중', READY: '준비됨', GENERATING: '생성 중', QUALITY_CHECK: '품질 검사', RENDERING: '렌더링', FINAL_QA: '최종 QA',
  AD_COMPLIANCE: '광고 검사', REVIEW_REQUIRED: '검수 대기', APPROVED: '승인', SCHEDULED: '예약', PUBLISHING: '게시 중', PUBLISHED: '게시',
  PARTIALLY_PUBLISHED: '일부 게시', BLOCKED_RIGHTS: '차단: 권리', BLOCKED_POLICY: '차단: 정책/허가', BLOCKED_BUDGET: '차단: 예산', BLOCKED_CLAIM: '차단: 주장 증빙',
  BLOCKED_OFFER: '차단: 판매 조건', BLOCKED_DESTINATION: '차단: 목적지', BLOCKED_UNSUPPORTED: '차단: 미지원', FAILED: '실패', CANCEL_REQUESTED: '취소 요청됨',
  CANCELED: '취소됨', SUBMIT_UNKNOWN: '제출 결과 불명', PUBLISH_UNKNOWN: '게시 결과 불명', RECONCILING: '확인 중',
};
export const stateTone = (s: string): Tone =>
  s.startsWith('BLOCKED_') || s === 'FAILED' || s.endsWith('_UNKNOWN') ? 'danger'
    : s === 'REVIEW_REQUIRED' ? 'warning'
      : s === 'APPROVED' || s === 'SCHEDULED' || s === 'PUBLISHED' ? 'success'
        : s === 'CANCELED' || s === 'CANCEL_REQUESTED' ? 'neutral' : 'info';

/** Board columns (§5.4 mapping). */
export type BoardColumn = 'PLANNING' | 'GENERATING' | 'REVIEW' | 'APPROVED' | 'SCHEDULED' | 'PUBLISHED' | 'BLOCKED' | 'DONE';
export const BOARD_COLUMNS: { key: Exclude<BoardColumn, 'BLOCKED' | 'DONE'>; label: string }[] = [
  { key: 'PLANNING', label: '기획' }, { key: 'GENERATING', label: '생성 중' }, { key: 'REVIEW', label: '검수 대기' },
  { key: 'APPROVED', label: '승인' }, { key: 'SCHEDULED', label: '예약' }, { key: 'PUBLISHED', label: '게시' },
];
export function boardColumn(state: string): BoardColumn {
  if (state === 'DRAFT') return 'PLANNING';
  if (['VALIDATING', 'READY', 'GENERATING', 'QUALITY_CHECK', 'RENDERING', 'FINAL_QA', 'AD_COMPLIANCE', 'CANCEL_REQUESTED'].includes(state)) return 'GENERATING';
  if (state === 'REVIEW_REQUIRED') return 'REVIEW';
  if (state === 'APPROVED') return 'APPROVED';
  if (state === 'SCHEDULED') return 'SCHEDULED';
  if (['PUBLISHING', 'PUBLISHED', 'PARTIALLY_PUBLISHED'].includes(state)) return 'PUBLISHED';
  if (state === 'CANCELED') return 'DONE';
  return 'BLOCKED';
}

export const PURPOSE_LABEL: Record<string, string> = { ENTERTAINMENT: '엔터', OWN_PRODUCT: '자사', AFFILIATE: '제휴', CLIENT_AD: '고객사', EXTERNAL: '외부 제작' };
export const FORMAT_LABEL: Record<string, string> = {
  DRAMA: '드라마', COMEDY: '코미디', DANCE: '댄스', UGC: 'UGC', MINIATURE: '미니어처', PRODUCT_SHOWCASE: '제품 쇼케이스', SITCOM: '시트콤', WHAT_IF: '만약에',
};
export const STYLE_LABEL: Record<string, string> = { REALISTIC: '실사', ANIMATION_3D: '3D 애니메이션', ANIMATION_2D: '2D 애니메이션', CINEMATIC: '시네마틱', MIXED: '혼합' };
export const EXECUTION_LABEL: Record<string, string> = { LOCAL_ONLY: '로컬만', CLOUD_ONLY: '클라우드만', HYBRID: '혼합' };
export const PRODUCT_SOURCE_LABEL: Record<string, string> = { AFFILIATE: '쿠팡 제휴', OWN: '자사', CLIENT: '고객사' };
export const IMAGE_ORIGIN_LABEL: Record<string, string> = { OWN_PHOTO: '직접 촬영', LICENSED: '권리 확인', PROVIDER_REFERENCE: '공급자 이미지(참고용)' };

/** Platform names. Runtime channel platforms (YOUTUBE_SHORTS…) and post platforms (YOUTUBE…) both map here. */
export const PLATFORM_LABEL: Record<string, string> = {
  YOUTUBE_SHORTS: 'YouTube', INSTAGRAM_REELS: 'Instagram', YOUTUBE: 'YouTube', INSTAGRAM: 'Instagram', TIKTOK: 'TikTok', OTHER: '기타',
};
export const PLATFORM_SHORT: Record<string, string> = { YOUTUBE_SHORTS: 'YT', INSTAGRAM_REELS: 'IG', YOUTUBE: 'YT', INSTAGRAM: 'IG', TIKTOK: 'TT', OTHER: '기타' };

export const POST_STATE_LABEL: Record<string, string> = {
  SCHEDULED: '예약', PUBLISHING: '게시 중', PUBLISHED: '게시됨', FAILED: '실패', PUBLISH_UNKNOWN: '결과 불명', RECONCILING: '확인 중',
  CANCELED: '취소', BLOCKED: '차단', MANUAL_PENDING: '수동 게시 대기', REMOVED: '내림',
};
export const POST_KIND_LABEL: Record<string, string> = { API: 'API 게시', MANUAL_SYSTEM: '수동 게시', EXTERNAL: '외부 등록' };
export const RENDER_CAUSE_LABEL: Record<string, string> = { INITIAL: '최초', AUTO_REGEN: '자동 재생성', HUMAN_FEEDBACK: '장면 피드백', CAPTION: '캡션 변경' };
