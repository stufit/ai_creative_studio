# 설계 검토: 요구사항과 모순·공백 (Phase 1)

2026-12-11 · 검토 대상: `AI_CREATIVE_STUDIO_ARCHITECTURE.md`(이하 ARCH), `COMMERCE_ADVERTISING_DESIGN.md`(COMM), `project/script/product.schema.json`, `model-registry.example.json`, `workflow-template.example.json`, `ACCEPTANCE_TESTS.md`, `MODEL_REVIEW`, `model-pricing.csv`, `compose.dev.yaml`, `validate_design.py`

`python3 validate_design.py` 결과: PASS (스키마 3, 예시 5+2, 거부 사례 10, DAG 노드 19, 비활성 모델 49, 가격 행 85).

## 1. 확정 요구사항 요약

| 영역 | 요구사항 | 근거 |
|---|---|---|
| 범위 | 광고(OWN_PRODUCT/AFFILIATE/CLIENT_AD)와 엔터테인먼트를 같은 MVP, 같은 엔진으로 | ARCH §1.1, COMM §1 |
| 계약 | 목적 × 형식 × 스타일 × 실행 모드 × 목표가 서로 독립. 미구현 조합은 `BLOCKED_UNSUPPORTED` | ARCH §1.1, A01, A24 |
| 실행 모드 | LOCAL_ONLY는 외부 AI 추론 0건. HYBRID의 외부 전환은 명시 승인된 경우만 | ARCH §2.1, COMM §3.3, T01, A05 |
| 모델 | 모든 모델은 Provider Adapter 경유, 모델명·가격은 레지스트리. 전 모델 `enabled=false`로 시작 | ARCH §6.2, §8.2 |
| 비용 | 사전 예약 → 정산 → 해제, 프로젝트 상한은 전체 시안 합계, 가격 불명확 시 유료 호출 차단 | ARCH §10.4, §6.2, A18 |
| 제품 | 불변 버전, 증빙 있는 claim만, 실제 원본 보존 합성(LOCKED_COMPOSITE) 기본 | COMM §2, §4, A08, A11, A12 |
| 검수·승인 | 하드 실패는 점수와 무관하게 차단. 승인은 렌더·캡션·CTA·채널·데이터 버전에 바인딩 | COMM §5, A09, A22 |
| 발행 | `autoPublish=false` 고정. 승인 후 별도 요청으로만. 결과 불명확 시 재게시 금지 | ARCH §8.1, §10.1, A06, A27 |
| 격리 | 모든 행에 workspace, 타 워크스페이스는 존재 여부도 노출 금지 | COMM §6, A07, A29 |

## 2. 모순 및 공백

심각도: **H** 구현 방향을 바꿈 · **M** 구현 중 결정 필요 · **L** 문서 정리. "결정"은 Phase 1에서 실제로 적용한 처리다.

| # | 심각도 | 내용 | 결정 |
|---|---|---|---|
| C01 | H | HYBRID + `allowCloudFallback=false`의 의미가 정의되지 않음. ARCH §2.1은 "작업별 라우팅", COMM §3.3은 "허용되지 않은 외부 전환 차단"이라 하는데, 예시 3건이 모두 이 조합이다. 계획된 클라우드 사용과 실패 후 전환이 구분되지 않는다 | HYBRID는 로컬 우선. 클라우드 사용은 로컬 실패 후든 로컬 모델 부재든 모두 외부 전환으로 보고 `allowCloudFallback=true` **그리고** 관리자 승인을 요구한다(사용자 확정). ADR-0003 |
| C02 | H | 유료 호출·외부 전송에 대한 "사용자 명시 승인"(ARCH §2.1)을 담을 필드나 테이블이 계약·DB 어디에도 없다 | `admin_authorizations`(PAID_API_CALL / EXTERNAL_FALLBACK / PUBLIC_PUBLISH) 신설. ADR-0006 |
| C03 | H | 레지스트리 가격 유효기간이 24시간인데 스냅샷은 2026-12-11자 하나뿐이다. 즉 모델을 켜도 하루 뒤에는 모든 유료 호출이 `PRICE_STALE`로 막힌다. 견적을 갱신하는 절차가 설계에 없다 | 의도된 안전장치로 보고 그대로 구현(테스트로 확인). 견적 갱신 작업은 P1-QUOTE |
| C04 | H | `project.examples.json`이 참조하는 claim이 `product.example.json`에서는 `PENDING`이다. A08대로라면 설계 예시 자체가 `BLOCKED_CLAIM`이 된다 | 예시 파일은 그대로 두고, 테스트 fixture(`seedDemo`)에서만 APPROVED로 둔다. fixture임을 코드에 명시 |
| C05 | M | 제품 표현 전략이 세 곳에서 다르다. COMM §4는 5종(…STATIC_MOTION), project 스키마는 4종(STATIC_MOTION 없음), script 스키마는 `GENERATIVE`(승인 개념 없음)·STATIC_MOTION 포함 | 프로젝트 값은 정책, 장면 값은 실행 수단으로 해석. Phase 1은 LOCKED_COMPOSITE만 지원, 나머지는 `BLOCKED_UNSUPPORTED`. ADR-0004 |
| C06 | M | 레지스트리 capability `IMAGE_GENERATE_EDIT`, `SCRIPT_QA`와 라우팅 키 `IMAGE`, `QA`, `LOCAL_SCRIPT`, `LOCAL_IMAGE`가 Provider 인터페이스의 Capability와 다르다(§8.2가 인지하고 매핑을 요구) | 로더에서 정규화. 알 수 없는 값은 로드 실패. ADR-0005 |
| C07 | M | 레지스트리에 로컬/클라우드 구분 필드가 없다 | provider로 유도(comfy, ollama, mlx-* = LOCAL·무과금). 향후 레지스트리에 `location` 필드 명시 권장 |
| C08 | M | 상태 머신(§10.1)에 최종 렌더 QA 상태가 없는데 DAG에는 `final_qa`가 있다. 본문에만 나오는 `PARTIALLY_PUBLISHED`도 상태 목록에 없다 | `FINAL_QA`, `PARTIALLY_PUBLISHED`를 상태에 추가. ADR-0007 |
| C09 | M | 금액 표현 불일치. Provider 초안은 `upperBoundMinor`(센트)인데 본문은 sub-cent 가격 때문에 micro 단위를 요구 | 공급자 금액은 micro-USD 정수, 예산은 KRW 정수 + 환율 스냅샷, 올림 변환. ADR-0009 |
| C10 | M | 승인 대상이 다르다. ARCH §9.2 `approvals`는 `rights_snapshot_hash`만, COMM §5는 렌더·캡션·CTA·채널·제품/브랜드/claim/offer/권리·고지 버전 전체 | 단일 `binding_hash`로 통합. ADR-0010 |
| C11 | M | 프로젝트당 `rightsRecordId`가 하나인데 ARCH §14.1은 얼굴·안무·음원·영상이 서로 다른 권리라고 한다 | 프로젝트 권리 + 자산별 `rights_id`를 모두 검사. 권리 묶음 모델은 P1-RIGHTS |
| C12 | M | DANCE에 음원 입력이 없다. 프로젝트 input에 오디오 자산 필드가 없고 script의 `audioStrategy`에도 자산 참조가 없다 | Phase 1 댄스는 무음(`SILENT`), 원본 음원 제거. 계약 확장은 P1-AUDIO (스키마 변경 필요, 사용자 결정 사항) |
| C13 | M | script 스키마의 `renderStrategy`에 모션 전이 값이 없어 댄스 장면을 표현할 수단이 없다. 장면 최대 10초라 30초 댄스는 3장면 이상으로 쪼개야 한다 | 댄스 장면은 `GENERATIVE` + 프로젝트 `format=DANCE`로 motion 노드에 라우팅, 10초 단위 분할 |
| C14 | M | 계약은 20~40초만 허용하는데 A26과 1주차 산출물은 3초·5초 클립을 요구한다 | 벤치마크·PoC 클립은 프로젝트 계약 밖의 별도 경로로 둔다(P1-BENCH). 현재 미구현 |
| C15 | M | `product.schema.json`은 버전당 variant 1개, claim에 locale·SKU 범위 필드 없음(`scope`가 자유 문자열). DB 설계는 variant 다수, claim에 variant scope·locale | 런타임 모델은 DB 설계를 따름. 스키마 확장은 P1-PRODUCT-API |
| C16 | M | A14 "Shorts 설명 URL만 구매 경로"를 표현할 destination kind가 없다(PROFILE/LANDING/SHOP_TAG/CLIENT_HANDOFF) | 입력 거부용 `DESCRIPTION_URL` kind 추가, 항상 `BLOCKED_DESTINATION` |
| C17 | M | 차단 시점이 섞여 있다. A08은 상태(`BLOCKED_CLAIM`), ARCH §9.3은 409, §8.1은 생성 시 검증 | 생성: 스키마 422, 참조 ID 소유권 404. 실행: 권리·claim·목적지·지원 여부는 `BLOCKED_*` 상태 |
| C18 | M | 합격 점수가 목적별로 다르다(모션 80, 광고 85). CLIENT_AD × DANCE처럼 겹치는 조합의 기준이 없다 | 상업 목적이면 광고 기준 85 적용. 겹치는 조합은 아직 미지원이라 실제 충돌 없음 |
| C19 | M | `generation_jobs unique(workspace_id, logical_key)`인데 테이블 정의에 `workspace_id`가 없다. `projects.mode`와 계약의 `executionMode` 이름 불일치 | DB 스키마에서 `workspace_id` 추가, `execution_mode`로 통일 |
| C20 | L | README·ARCH §6.3이 `.env.example`을 언급하지만 파일이 없었다 | 생성함 |
| C21 | L | README "v1.1 파일은 보존했다"지만 저장소에 v1.1 파일이 없다. MODEL_REVIEW 제목은 옛 이름(AI Shortform Studio), compose의 DB 이름도 `shortform` | 동작에 영향 없음. 그대로 둠 |
| C22 | L | script의 장면 `purpose`가 프로젝트 `purpose`와 이름이 같고 의미가 다르다 | 코드에서는 `SCENE_PURPOSES`로 구분 |
| C23 | L | ENTERTAINMENT의 `affiliateLinkId` 금지가 스키마에 두 번 정의됨(중복, 모순 아님) | 그대로 |
| C24 | L | ARCH §10.2는 provider-poll 큐를 분리하라고 하지만 DAG 템플릿에는 폴링 노드가 없다 | 노드 내 backoff 폴링과 lease 갱신으로 확정(P1-POLL, ADR-0012) |
| C25 | L | 8주·1인·직장 병행 일정에 비해 P0 범위가 넓다(광고 4형식 + 댄스 + 드라마 + 2개 플랫폼 발행 + 정산) | 모순은 아니나 일정 위험. 지원 매트릭스로 범위를 명시적으로 통제 |

## 3. 사용자 결정이 필요한 항목

1. ~~C01 해석 확인~~ **확정(2026-12-11)**: HYBRID에서 로컬 모델이 없는 capability를 클라우드로 보내는 것도 외부 전환으로 막는다.
2. ~~C12 댄스 음원~~ **확정**: 프로젝트 input에 `audioAssetId` 추가(v2.1). 구현·검증 완료.
3. ~~C14 짧은 클립~~ **확정**: 완성 콘텐츠 길이는 5~60초로 확대(구현 완료). 벤치마크 클립은 별도 경로(P1-BENCH, 미구현).
4. ~~C05 STATIC_MOTION~~ **확정**: 프로젝트 `productRenderMode`에 추가(v2.1). 구현·검증 완료.
