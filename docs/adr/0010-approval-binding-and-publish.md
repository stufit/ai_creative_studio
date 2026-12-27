# ADR-0010 승인 바인딩과 발행

상태: 채택

**결정**
- 운영자 또는 소유자가 최종 영상을 끝까지 재생하고 필수 체크리스트를 확인하면 `POST /v1/review/:projectId/complete`로 검수를 완료한다. 렌더 ID와 상세 조회에서 받은 `reviewVersion`을 전달한다. 검수 완료에는 게시 채널이 필요 없으며 프로젝트는 `REVIEW_REQUIRED`에 남는다. 공개 게시 허가, 게시 승인, 게시물, 예약, 업로드와 외부 요청은 생성하지 않는다.
- 완료 기록은 `projects.runtime_json.completedReview`에 저장되고 `render.review.complete` 감사 이벤트에 검수 버전, 작업자, 시각과 확인 항목을 남긴다. 렌더·편집 명세·캡션·고지·현재 권리 및 데이터와 정책에 묶인다. 캡션 변경, 반려, 재생성, 바인딩 변경 시 새 검수가 필요하다. 감사 이력은 유지한다. 기존 런타임 JSON에도 그대로 적용되며 DB 마이그레이션은 필요 없다.
- 같은 렌더의 완료 기록 ID(`reviewId`)와 하나 이상의 활성 채널을 `POST /v1/review/:projectId/approve`에 명시해야 게시 승인이 생긴다. 구 `POST /v1/projects/:id/renders/:renderId/approve`에도 같은 검수 게이트를 적용한다. 기존 ADMIN 승인과 게시 이력은 그대로 읽는다. 검수 대기인 과거 프로젝트는 사용자가 직접 검수를 완료한다.
- `grantPublish: true`를 명시한 소유자만 승인과 동시에 `PUBLIC_PUBLISH` 허가를 남길 수 있다. 게시 승인 후 별도 허가는 기존 `POST /v1/projects/:id/authorizations`에 `kind: PUBLIC_PUBLISH`와 현재 `approvalId`를 명시해 요청할 수 있다. 새 허가는 승인 ID도 저장한다. 승인만 기록하면 예약 시각이 지나도 API 게시 실행은 허가를 기다린다.
- 승인은 `hash(렌더 sha256, 편집 manifest 해시, 캡션, CTA 목적지, 채널 목록, 데이터 스냅샷 해시, 고지 코드, 정책 버전)`에 묶인다. 스냅샷은 제품 버전·SKU·자산 해시·브랜드·캠페인·claim·권리·목적지·offer의 **현재 값**으로 계산한다.
- 장면 재생성, 캡션 변경은 즉시 승인을 폐기하고 `REVIEW_REQUIRED`로 돌린다. 발행 요청 시 해시를 다시 계산해 다르면 발행을 거부하고 승인을 폐기한다.
- 발행은 생성 실행과 분리된 요청이며 순서는 상태 `APPROVED` → 유효한 승인 → 바인딩 일치 → `PUBLIC_PUBLISH` 승인 → preflight(권리·claim·목적지·offer 재검증) → 채널별 발행이다.
- 예약 소비자는 원래 게시 승인·렌더·채널에 연결되고 시각이 도래한 API 게시물만 실행한다. 시각을 지정하지 않은 API 게시물은 게시 화면에서 지정할 수 있다. 수동 채널은 업로드 후 링크를 등록할 항목을 만든다.
- 채널별 idempotency key로 성공한 플랫폼은 다시 게시하지 않는다. 일부만 성공하면 `PARTIALLY_PUBLISHED`.
- 고지 문구는 정책 템플릿(`packages/compliance`)에서 나오며 LLM 출력이 아니다.

**이유** COMM §5, ARCH §10.1, §11.3, A09, A15, A22, A27.

**미구현** 고객 승인(CLIENT) 흐름, 실제 YouTube/Instagram 어댑터.
