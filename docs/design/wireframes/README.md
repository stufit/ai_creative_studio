# 플랫폼 웹 와이어프레임

[플랫폼 웹 설계서](../../PLATFORM_WEB_DESIGN.md)의 주요 화면을 정적 HTML로 그린 것이다. 외부 의존 없이 브라우저에서 바로 열 수 있다(`wf.css`만 공유). 폭 768px 미만에서는 좌측 메뉴가 하단 탭으로 바뀐다. 화면 안의 상품명, 금액, 조회수는 모두 가상 예시이며 실제 상품이나 성과가 아니다. 보라색 점선 상자는 설계 주석이다.

| 화면 | 설계서 | HTML | 데스크톱 1440px | 모바일 390px |
|---|---|---|---|---|
| 콘텐츠 라이브러리 | W02·W03 | [library.html](library.html) | [PNG](library-desktop.png) | [PNG](library-mobile.png) |
| 제작 보드 | W04 | [board.html](board.html) | [PNG](board-desktop.png) | [PNG](board-mobile.png) |
| 생성 위저드(시안 3종 비교) | W05 | [wizard.html](wizard.html) | [PNG](wizard-desktop.png) | [PNG](wizard-mobile.png) |
| 상품 등록(쿠팡 URL / 직접 촬영) | W06 | [product.html](product.html) | [PNG](product-desktop.png) | [PNG](product-mobile.png) |
| 검수·피드백·승인(모바일 승인 포함) | W08 | [review.html](review.html) | [PNG](review-desktop.png) | [PNG](review-mobile.png) |
| 게시 일정·링크 등록 | W09 | [publish.html](publish.html) | [PNG](publish-desktop.png) | [PNG](publish-mobile.png) |
| 성과 | W12 | [performance.html](performance.html) | [PNG](performance-desktop.png) | [PNG](performance-mobile.png) |

스크린샷은 headless Chrome(DevTools Protocol)으로 전체 페이지를 캡처했다. HTML을 수정하면 같은 폭으로 다시 캡처한다.
