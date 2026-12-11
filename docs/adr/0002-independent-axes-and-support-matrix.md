# ADR-0002 목적·형식·스타일의 독립 관리와 지원 매트릭스

상태: 채택

**결정** `purpose`, `format`, `style`, `executionMode`, `optimizationGoal`은 서로 독립된 필드로 저장하고 검증한다. 어떤 조합이 실제로 실행 가능한지는 스키마가 아니라 `packages/workflows`의 `SUPPORT_MATRIX`가 결정한다. 매트릭스에 없는 조합은 스키마를 통과해도 `validate` 노드에서 `BLOCKED_UNSUPPORTED`가 되고 모델 호출은 0건이다.

Phase 1 매트릭스: `OWN_PRODUCT × PRODUCT_SHOWCASE`, `OWN_PRODUCT × MINIATURE`, `ENTERTAINMENT × DANCE`. 추가 제한: `variantCount=1`, `motionOperation=TRANSFER`, `productRenderMode`는 `LOCKED_COMPOSITE` 또는 `STATIC_MOTION`(v2.1).

**이유** ARCH §1.1 "목적과 방식은 1:1로 매핑하지 않는다", A01·A24. 조합을 스키마에서 막으면 형식이 늘 때마다 계약이 깨진다.

**결과** `style`은 현재 프롬프트 입력으로만 전달되고 분기에 쓰이지 않는다. 새 조합은 매트릭스 한 줄 + 해당 E2E 테스트로 연다.
