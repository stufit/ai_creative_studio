# v2.0 인수 기준 및 테스트 계획

아래는 개발팀이 구현 후 수행할 테스트 계획이다. 현재 패키지에서 실행한 것은 문서/스키마/예시/manifest의 정적 검사뿐이다.

| ID | 테스트 | 기대 결과 |
|---|---|---|
| A01 | OWN_PRODUCT × MINIATURE, CLIENT_AD × DANCE, AFFILIATE × UGC | schema 통과; 지원 템플릿과 DB 검증 전 실행 금지 |
| A02 | AFFILIATE에 링크/offer 누락 | 422 |
| A03 | 엔터테인먼트에 광고 필드 혼합 | 422 |
| A04 | DANCE 안무 또는 권리 누락 | 422 |
| A05 | LOCAL_ONLY + fallback true | 422; 네트워크 추론 0 |
| A06 | autoPublish true | 422 |
| A07 | 다른 workspace SKU/claim/asset | 404 또는 403, 정보 유출 0 |
| A08 | claim PENDING/EXPIRED/다른 SKU | BLOCKED_CLAIM |
| A09 | 승인 후 상품 버전/가격/CTA/캡션 변경 | 승인 무효, 재검수 |
| A10 | 광고용 AI 인물의 가짜 후기 또는 전문가 보증 | 하드 실패 |
| A11 | SKU 색상/로고/부품 불일치, 제품 영역 재생성 | 하드 실패 및 사람 검토 |
| A12 | 실제 제품 합성 hash와 기준 원본 불일치 | 하드 실패 |
| A13 | 제휴 고지 또는 가상 인물 고지 누락 | 하드 실패 |
| A14 | Shorts 설명 URL만 구매 경로로 등록 | BLOCKED_DESTINATION |
| A15 | 링크/상품 상태 미확인 또는 품절 | 발행 차단, 재확인 |
| A16 | 쿠팡 API 키/권한 없음 | 공식 수동 등록 가능, API 우회 없음 |
| A17 | 제품 페이지 prompt injection / SSRF | 지시 무시, 외부 접근 차단 |
| A18 | variant 3개 합산 예산 초과 / 동시 예약 | 초과 작업 차단 |
| A19 | 보고서 CSV 재입력, 취소 및 반품 | 중복 정산 0, 조정 ledger |
| A20 | 집계 수익만 제공됨 | 개별 영상 매출 null, 캠페인/계정 집계 |
| A21 | 클릭/조회 0분모, 누락, 다른 기간 | CTR/CVR null |
| A22 | 고객 승인 후 재렌더 | 고객/관리자 새 승인 필요 |
| A23 | 엔터테인먼트 DAG에서 광고 단계 skip | 불필요 노드만 생략, 정상 렌더 |
| A24 | 미구현 제작 방식/모델 capability | BLOCKED_UNSUPPORTED, 유료 호출 0 |
| A25 | 장면 시간 합계/중복 ID 오류 | 422; 생성 시작 전 검증 |
| A26 | 원본 3초/30초 최종 파일 | FFprobe 및 전체 decode, 계약 길이 검증 |
| A27 | 2 플랫폼 중 1개 발행 실패 | PARTIALLY_PUBLISHED, 성공 플랫폼 재게시 금지 |
| A28 | 외부 timeout after submit / webhook replay | reconcile, 중복 유료 호출·정산 방지 |
| A29 | 고객용 링크/승인 화면에서 타 고객 파일 접근 | 거부 및 audit |
| A30 | 허가된 광고와 드라마/댄스 각 1편 | 생성·편집·검수·승인·비용·발행 기록 end-to-end |

T01~T14(본 설계서 15.2절)의 공통 회귀 검증도 유지한다. 모델별 실제 smoke test, Mac memory pressure, 광고 규정 검토, OAuth 승인 및 실제 게시 테스트는 별도 수행해야 한다. 정적 검사 성공이 구현 성공을 의미하지 않는다.
