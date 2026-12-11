# ADR-0010 승인 바인딩과 발행

상태: 채택

**결정**
- 승인은 `hash(렌더 sha256, 편집 manifest 해시, 캡션, CTA 목적지, 채널 목록, 데이터 스냅샷 해시, 고지 코드, 정책 버전)`에 묶인다. 스냅샷은 제품 버전·SKU·자산 해시·브랜드·캠페인·claim·권리·목적지·offer의 **현재 값**으로 계산한다.
- 장면 재생성, 캡션 변경은 즉시 승인을 폐기하고 `REVIEW_REQUIRED`로 돌린다. 발행 요청 시 해시를 다시 계산해 다르면 발행을 거부하고 승인을 폐기한다.
- 발행은 생성 실행과 분리된 요청이며 순서는 상태 `APPROVED` → 유효한 승인 → 바인딩 일치 → `PUBLIC_PUBLISH` 승인 → preflight(권리·claim·목적지·offer 재검증) → 채널별 발행이다.
- 채널별 idempotency key로 성공한 플랫폼은 다시 게시하지 않는다. 일부만 성공하면 `PARTIALLY_PUBLISHED`.
- 고지 문구는 정책 템플릿(`packages/compliance`)에서 나오며 LLM 출력이 아니다.

**이유** COMM §5, ARCH §10.1, §11.3, A09, A15, A22, A27.

**미구현** 고객 승인(CLIENT) 흐름, 예약 발행, `PUBLISH_UNKNOWN` reconcile, 실제 YouTube/Instagram 어댑터.
