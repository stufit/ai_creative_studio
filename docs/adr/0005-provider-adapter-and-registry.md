# ADR-0005 Provider Adapter와 Model Registry

상태: 채택

**결정**
- 모든 모델 호출은 `GenerationProvider`(`capabilities / estimateCost / submit / status / result / cancel`)를 통해서만 일어난다. 엔진에서 모델에 닿는 코드는 `Engine.call()` 하나다.
- 어댑터는 `location`(LOCAL/CLOUD)과 `billing`(FREE/PAID)을 선언하고, 레지스트리 항목과 다르면 실행을 거부한다.
- 모델명·엔드포인트·가격은 레지스트리(`model-registry.example.json` 형식)에만 있다. 코드에 모델명을 쓰지 않는다. 로더가 복합 capability(`IMAGE_GENERATE_EDIT`, `SCRIPT_QA`)와 라우팅 키를 실행용 Capability로 정규화하고, 알 수 없는 값이나 존재하지 않는 모델 참조는 로드 실패로 처리한다.
- 유료 모델은 `enabled` + 계정 검증 + 가격 존재 + 견적 불필요 + 가격 확인 24시간 이내를 모두 만족해야 실행 가능하다.
- Mock 모델(`mock.local`, `mock.cloud`, 테스트 전용 `mock.cloud.paid`)은 `ACS_ALLOW_MOCK_PROVIDERS=true`일 때만 레지스트리에 주입된다.

**이유** ARCH §6.2, §8.2. 실제 49개 모델은 전부 비활성이므로 Phase 1에서 실행되는 것은 mock뿐이다.

**결과** 금액 필드는 `upperBoundMinor` 대신 `upperBoundMicros`(ADR-0009). `submit()`이 수락 여부를 모르면 `SubmitUnknownError`를 던진다.

v2.1 설계의 실행 프로필과 capability는 `executionProfiles` 및 `designRoutingCandidates`에 저장한다. 현재 로더는 호환 필드를 읽고 신규 프로필은 별도 스키마와 정적 검사로 검증한다. [레지스트리 계약](../../LOCAL_INFERENCE_DESIGN.md#프로필과-라우팅).
