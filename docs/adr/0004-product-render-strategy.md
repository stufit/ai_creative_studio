# ADR-0004 제품 표현 전략

상태: 채택

**결정** 프로젝트의 `productRenderMode`는 정책, 장면의 `renderStrategy`는 실행 수단이다. `LOCKED_COMPOSITE` 프로젝트에서 제품 자산이 있는 장면은 `GENERATIVE`일 수 없다(위반 시 `PRODUCT_REGENERATED` 하드 실패). 합성은 AI 모델이 아니라 결정적 합성기(`packages/render`)가 수행하고, 사용한 원본의 sha256을 manifest에 남긴다. 광고 검수는 이 해시가 등록된 원본과 같은지 대조한다(A12).

Phase 1은 `LOCKED_COMPOSITE`와 `STATIC_MOTION`(v2.1)을 지원한다. `STATIC_MOTION` 프로젝트는 모든 장면이 등록된 제품 사진의 패닝·줌이며 생성형 장면이 하나라도 있으면 하드 실패다. 모델 점수가 없으므로 기술 검사 통과 후 사람 검수로 넘어간다. 내레이션이 합성 음성이면 AI 고지는 유지한다. `REAL_FOOTAGE`, `THREE_D`는 `BLOCKED_UNSUPPORTED`. `APPROVED_GENERATIVE`는 코드에 정의된 광고 레시피(`project.input.adRecipeId`)로만 실행하고, 레시피가 없으면 `BLOCKED_UNSUPPORTED`다(아래 보완).

**이유** COMM §4 "제품 합성의 정확성은 배경의 미적 품질보다 우선". 세 문서의 enum 불일치(C05)를 정책/수단으로 나눠 해소한다.

**한계** 현재 합성기는 실제 픽셀을 만들지 않는다. 해시 대조는 "어느 원본을 넣었는가"만 증명하며 렌더 결과에서 제품이 왜곡되지 않았는지는 실제 렌더러와 사람 검수가 필요하다.

## 보완 (2026-12-13): 광고 레시피의 APPROVED_GENERATIVE

**결정** `APPROVED_GENERATIVE`는 코드로 정의하고 검토를 거친 광고 레시피(`packages/orchestrator/src/recipes`)가 있을 때만 실행한다. 이 경로에서 제품 픽셀은 잠그지 않는다. 생성 모델(FLUX.2 Klein 편집)이 등록된 원본 사진을 편집해 제품을 그리므로, 데이터에는 "사진 참조 생성"으로 남기고 `LOCKED_COMPOSITE`로 표시하지 않는다. 모든 장면의 `renderStrategy`는 `GENERATIVE`다.

- 편집 원본은 변형(variant)에 등록된 원본 사진이다. 직접 촬영 사진(OWN_PHOTO)이나 라이선스 이미지(LICENSED)만 해당하고, 파생 이미지나 공급자 참조 이미지(PROVIDER_REFERENCE)는 쓰지 않는다. 런타임 모델은 `ProductVersion.variants[].referenceImages`(asset ID와 등록 각도)다. 합성 입력(`assetIds`, 승인된 cutout)과는 따로 둔다. 레시피의 뷰는 등록 각도로 찾는다(`VIEW_ANGLES`: BACK, THREE_QUARTER, SIDE=LEFT/RIGHT, FRONT). 한 뷰에 사진이 없거나 둘 이상이면 생성 전에 `AD_RECIPE_PRODUCT_VIEW_MISSING`·`…_AMBIGUOUS`로 차단한다. 카탈로그 각도에 `THREE_QUARTER`를 추가했다.
- 편집 원본의 권리 기록도 권리 게이트를 통과해야 한다. 생성 처리 허용(generativeProcessingAllowed)이 필요하다.
- 키프레임마다 등록 원본과 비교하는 제품 검사를 한다(`KEYFRAME_PRODUCT_CHECKS`: PRODUCT_IDENTITY_CHANGED, PRODUCT_LOGO_CHANGED). 검사는 시각 언어 모델이 아니라 결정적 프로필 `applevision.productcheck`(Apple Vision 특징 거리·OCR, 레시피 샷의 `keyframe.marks`)로 한다. 보정 결과와 한계는 [SCENE_QUALITY.md](../SCENE_QUALITY.md)의 "키프레임 제품 검수"에 있다. 실패하면 다음 레시피 시드로 넘어간다. 검사 작업이 실패하거나 응답을 판정할 수 없으면 `FAILED KEYFRAME_CHECK_UNAVAILABLE`로 멈춘다. 클립 장면 QA의 하드 게이트도 같은 프로필의 클립 모드(제품 존재·다른 브랜드·표기, 점프·역재생)이고 Qwen은 `hookStory` 기록용이다. 최종 검수는 모델 점수 대신 모든 장면의 결정적 검사 통과를 요구한다. 광고 검수(A12)는 이 검사 기록을 확인한다. 검사 누락은 `PRODUCT_CHECK_MISSING`, 참조 해시 불일치는 `PRODUCT_HASH_MISMATCH`, 실패는 `PRODUCT_CHECK_FAILED`로 막는다.
- AI 생성 고지는 유지한다. 가상 인물(`presenterType` FICTIONAL_AI)이면 가상 인물 고지도 붙인다. 레시피 광고의 기본 presenterType은 FICTIONAL_AI다.

**스키마 추가(최소)** `project.input.adRecipeId`(엔터테인먼트 금지), `project.input.voiceProfileId`(레시피의 TTS 음성 중 하나), 스크립트 장면 최대 수 10→20, 로컬 워커 `parameters.sampleEndMs`(클립 앞부분만 QA)와 `parameters.requiredMarks`(키프레임 제품 검사가 읽어야 할 표기). `project.schema.json`, `local-worker.schema.json`, `packages/contracts`에는 반영했다. 설계 문서의 프로젝트 요청 설명에는 아직 반영하지 않았다(후속 작업).

**한계** 생성 모델이 그린 제품은 원본 픽셀이 아니다. 키프레임 검사는 9B 시각 모델의 판정이고, 영상 프레임 전체에서 형태·로고가 유지되는지는 장면 QA와 사람 검수가 확인한다. 레시피는 코드 리뷰를 거친 고정 텍스트만 쓰며, 모델 출력이 레시피를 바꾸지 않는다.

