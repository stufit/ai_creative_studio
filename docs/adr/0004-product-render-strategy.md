# ADR-0004 제품 표현 전략

상태: 채택

**결정** 프로젝트의 `productRenderMode`는 정책, 장면의 `renderStrategy`는 실행 수단이다. `LOCKED_COMPOSITE` 프로젝트에서 제품 자산이 있는 장면은 `GENERATIVE`일 수 없다(위반 시 `PRODUCT_REGENERATED` 하드 실패). 합성은 AI 모델이 아니라 결정적 합성기(`packages/render`)가 수행하고, 사용한 원본의 sha256을 manifest에 남긴다. 광고 검수는 이 해시가 등록된 원본과 같은지 대조한다(A12).

Phase 1은 `LOCKED_COMPOSITE`와 `STATIC_MOTION`(v2.1)을 지원한다. `STATIC_MOTION` 프로젝트는 모든 장면이 등록된 제품 사진의 패닝·줌이며 생성형 장면이 하나라도 있으면 하드 실패다. 모델 점수가 없으므로 기술 검사 통과 후 사람 검수로 넘어간다. 내레이션이 합성 음성이면 AI 고지는 유지한다. `REAL_FOOTAGE`, `THREE_D`, `APPROVED_GENERATIVE`는 `BLOCKED_UNSUPPORTED`.

**이유** COMM §4 "제품 합성의 정확성은 배경의 미적 품질보다 우선". 세 문서의 enum 불일치(C05)를 정책/수단으로 나눠 해소한다.

**한계** 현재 합성기는 실제 픽셀을 만들지 않는다. 해시 대조는 "어느 원본을 넣었는가"만 증명하며 렌더 결과에서 제품이 왜곡되지 않았는지는 실제 렌더러와 사람 검수가 필요하다.
