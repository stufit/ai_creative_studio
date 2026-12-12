# v2.1 로컬 추론 및 실행 계약

2026-12-12 설계. 현재 API와 BullMQ 워커는 PostgreSQL에 상태를 저장하며 Mock Provider로 실행된다. 다음 계약은 모델 연결 단계의 목표다. 광고·커머스와 엔터테인먼트는 같은 제어 계층을 공유한다.

## 책임과 배포

| 계층 | 책임 | 개발 배치 |
|---|---|---|
| NestJS / BullMQ | 프로젝트·장면, DAG, Registry, Router, 권리·라이선스·예산, 작업·검수 상태, 승인, SNS·광고·커머스 | 호스트 권장, 추후 컨테이너 가능 |
| Python Local Inference Server | 실행 프로필 확인, 작업 수락/조회/취소, 모델 및 메모리 관리, 결과 저장, 진행률·리소스 보고 | macOS arm64 네이티브 |
| 실행 어댑터 | MLX Python/Swift, ComfyUI MPS, Ollama, 승인된 로컬 HTTP/CLI, Cloud API, Mock | MLX/MPS/Ollama는 호스트. Cloud adapter는 NestJS 워커의 제어 아래 별도 연결 |
| DB / Redis / 에셋 | PostgreSQL 17, Redis 7.4, 개발 파일 저장소 또는 운영 객체 저장소 | 현행 Compose는 DB·Redis. 추론 서비스는 호스트 |
| FFmpeg / Remotion | 실제 에셋 합성, 타임라인, 자막·고지·납품 렌더 | 추론 완료 이후 렌더 큐 |

개발 시 API와 추론 서버는 loopback으로 연결한다. 컨테이너의 호스트 연결이 필요해지면 접근 범위를 제한한 전용 프록시와 서비스 인증을 적용한다. 로컬 백엔드는 등록된 loopback/관리형 온프레미스 주소와 실행 파일만 사용한다. ComfyUI Partner Node, Ollama cloud 모델, HTTP redirect 및 추론 시 가중치 자동 다운로드는 LOCAL_ONLY 환경에서 차단한다. 외부 모델 공급자 키는 네이티브 로컬 워커에 제공하지 않는다.

## 프로필과 라우팅

`executionProfiles`는 프로필 키 → 동일한 모델의 backend, revision, 변환본, 입력 제약, 가격, 라이선스, 검증 근거를 매핑한다. `modelCapabilities`는 원본 또는 해당 모델 구성의 기능, `capabilities`는 그 실행 경로에서 비교 대상으로 선언한 기능이다. 실제 배정 시 설치 인벤토리 및 테스트에서 확인된 capability와 교집합을 취한다. 공통 필드의 null/빈 배열은 검증된 정보가 없는 값이다. 해상도·FPS·길이 배열을 독립적으로 곱해 허용 조합을 만들지 않는다. 실행 프로필 버전에 실제 허용 튜플과 입력 역할을 동결한다.

`models` / `routingCandidates`는 Mock 런타임 호환 필드다. 새 프로필과 `designRoutingCandidates`는 구현 이전 설계 데이터다. API의 기존 `CHARACTER_REPLACE`는 새 설계의 `CHARACTER_REPLACEMENT`로 정규화한다. `PERFORMANCE_TRANSFER`, `AUDIO_TO_VIDEO`, `AUDIO_DRIVEN_LIPSYNC`는 독립 기능이다.

| 정책 (HYBRID) | 승인된 후보 집합 내 순위 |
|---|---|
| LOCAL_FIRST | 로컬 우선. 같은 위치 안에서는 검증 순서, 비용 상한, 프로필 키 |
| COST_FIRST | 예상 총원가 상한 순. 견적 불명은 자동 선택 제외 |
| QUALITY_FIRST | 같은 벤치마크 그룹의 승인률·품질, 비용 상한 순 |
| SPEED_FIRST | 로딩 + 대기 + 생성 p95, 비용 상한 순 |
| BALANCED | 비교 가능한 품질·총원가·p95의 워크스페이스 고정 가중치. 측정 누락 시 LOCAL_FIRST |
| MANUAL | 승인된 프로필 고정. 재선택은 명시적 승인 |

기본 LOCAL_FIRST. 프로젝트 정책은 장면에서 덮어쓸 수 있다. 프로젝트 라우팅 overlay는 현재 요청 body에 직접 추가하지 않고 설정 API로 별도 버전 관리하며 컴파일 시 연결한다. 장면 정책이나 비용 한도는 프로젝트의 모드, 권리, 예산 한도를 완화할 수 없다. 장면 한도와 전체 예산 중 작은 잔여액에 예약을 건다. 정렬 및 후보 선택 전에 아래 조건을 확인하고, 제출 직전에 다시 적용한다.

1. 목적과 장면 요구 capability 전체, 에셋 입력 역할, 해상도/FPS/프레임 격자, 설치본·헬스·리소스 조건을 확인한다.
2. LOCAL_ONLY는 외부 무료/유료 AI 추론과 외부 fallback을 모두 차단한다. CLOUD_ONLY는 AI 추론 단계에 Cloud 프로필만 허용하고 편집은 로컬에서 가능하다.
3. HYBRID는 최초부터 Cloud를 선택하는 경우에도 `allowCloudFallback`과 범위가 맞는 OWNER의 `EXTERNAL_FALLBACK` 승인, 데이터 전송 동의를 요구한다. `PAID_API_CALL`, 운영 스위치, 최신 quote 및 원자적 예약은 별도 조건이다.
4. 라이선스와 입력 권리는 프로젝트 사업 형태, 테넌트, 지역 및 계약 시점과 일치해야 한다. 운영에는 검증된 실행 호환, benchmark PASS와 enabled가 모두 필요하다. PoC는 합법적 평가 범위·별도 환경에서 실행한다.
5. 동일 capability 집합과 입력 계약을 유지하는 fallback만 자동 선택한다. 예를 들어 I2V가 실패하면 T2V나 모션 전이로 바꾸지 않는다. UGC에서 A2V → 립싱크는 미리 정의한 별도 DAG 분기를 다시 컴파일하고 사람의 승인 범위를 확인한다. 원본/음성/보호 조건 변경 시 기존 승인을 철회한다.

## HTTP 계약

NestJS가 호출하는 워커 API는 `/v1` 아래로 둔다. 워커 인증은 개발에서 loopback + 별도 서비스 토큰, 운영에서 mTLS 또는 짧은 수명의 서비스 자격 증명으로 한다. 사업 API와 워커 API 권한은 분리한다.

| 주체 | API | 계약 |
|---|---|---|
| Worker → NestJS | `POST /internal/v1/local-workers/register` · `PUT /internal/v1/local-workers/{id}/heartbeat` | worker/hardware/backend, 능력 인벤토리 hash, heartbeat, 리소스. 등록은 안정된 worker ID로 멱등. 10초 heartbeat/30초 신규 배정 차단을 초기 정책으로 시험 |
| NestJS → Worker | `GET /v1/health/live` · `GET /v1/health/ready` | liveness는 프로세스. readiness는 protocol, 에셋 경로·디스크·Metal 상태, 드레인 여부와 슬롯 보고 |
| NestJS → Worker | `GET /v1/models` · `GET /v1/models/{profileKey}/capabilities` · `GET /v1/resources` | 설치된 digest·backend·지원 튜플, scope, 통합 메모리·MLX/MPS 지표·swap·디스크 |
| NestJS → Worker | `POST /v1/jobs` · `GET /v1/jobs/{id}` · `POST /v1/jobs/{id}/cancel` | 202 + worker job ID, 200으로 상태/진행률/결과 조회, 취소는 멱등 202/200 |
| 사용자 → NestJS | `GET /v1/local-workers` · `GET /v1/local-workers/{id}` · `GET /v1/local-workers/{id}/resources` · `GET /v1/local-workers/{id}/models` | 운영자 인벤토리 및 헬스. 워크스페이스 권한 필터 |
| 사용자 → NestJS | `GET /v1/model-execution-profiles` · `GET /v1/model-execution-profiles/{key}/capabilities` · `PUT /v1/model-execution-profiles/{key}` | 조회 및 관리자 버전 갱신. If-Match로 덮어쓰기 방지. 이미 실행된 버전은 보존 |
| 사용자 → NestJS | `PUT /v1/projects/{id}/routing-policy` | 프로젝트 기본 정책 및 sceneId override. 승인된 편집 권한, If-Match, 장면 소속, 모드와 예산 확인 |
| 사용자 → NestJS | `POST /v1/model-benchmarks` · `GET /v1/model-benchmarks/{id}` | 테스트 fixture, 승인 범위, 프로필, 튜플, 반복 수, 상태 및 측정 결과. 비용·권리 게이트 공통 |
| 사용자 → NestJS | `POST /v1/projects/{id}/generation-jobs` · `GET /v1/projects/{id}/generation-jobs/{jobId}` · `POST /v1/projects/{id}/generation-jobs/{jobId}/cancel` | 생성·취소는 오케스트레이터에서 검증. 404/403 권한 검사, 409 상태 충돌 |

`local-worker.schema.json`와 `execution-profile.example.json`은 등록·리소스·요청·상태 예시다. 시도 ID와 manifest hash는 작업의 idempotency key를 구성한다. 같은 키/요청으로 재호출하면 동일 작업 ID, 다른 요청은 409. 프로필 미지원·입력 해시 불일치는 422, slot·heartbeat·압력 일시 장애는 429/503 + retry hint, workspace/worker 권한 실패는 403. 에러 본문은 안정된 코드, 재시도 여부, 사용자용 메시지, 로그 correlation ID를 제공한다. `MODEL_NOT_INSTALLED`, `CAPABILITY_UNSUPPORTED`, `INVALID_ASSET`, `DEVICE_UNSUPPORTED`, `GPU_OOM`, `DISK_LOW`, `CANCELLED`, `SUBMIT_UNKNOWN`을 구분한다.

워커는 수락 상태와 키를 영속화한 뒤 202를 응답한다. 응답 유실 시 NestJS가 동일 키를 조회/조회 가능한 멱등 재전송으로 reconcile한다. 공급자 수락 여부가 불명확하면 예산 예약을 보존하고 새 시도나 fallback을 생성하지 않는다. 상태는 QUEUED → LOADING → RUNNING → SUCCEEDED/FAILED. 진행률은 단계별 단조 증가. CANCEL_REQUESTED에서는 safe point 후 프로세스/캐시 정리를 확인하여 CANCELLED로 전환한다. 이미 성공한 작업의 결과는 immutable하며 중복 콜백과 늦은 취소로 뒤집지 않는다.

요청에는 동결된 profile revision과 manifest hash, `parameters`(prompt, locale, seed, 필요 시 voiceProfileId/motionCaption), 입력 에셋 역할, 출력 튜플을 포함한다. 워커는 profile revision·job schema·요구 capability·모델 digest 및 입력 역할을 수락 전에 확인한다. TTS는 승인 대사·voice profile revision·필요한 음성 참조, I2V는 키프레임, MOVE는 driving video와 캐릭터, MIX는 원본·캐릭터·mask, A2V는 승인 WAV와 참조 이미지, lip-sync는 source footage와 승인 WAV가 필요하다. 매개변수에는 승인된 프로필 사양의 값만 허용한다.

에셋 입력은 역할·asset ID·sha256을 검증한 사전 스테이징 파일로 제한한다. 사용자가 지정한 URL, 파일 경로, 셸 인수는 추론 서버에 전달하지 않는다. 결과는 worker별 staging 아래 임시 경로에 쓰고 성공 시 checksum·MIME·bytes·probe를 확인한 뒤 원자적으로 등록한다. 불완전 파일은 외부에 공개하지 않는다.

## 저장소 변경 판단

기존 `generation_jobs`와 `generation_attempts`를 유지한다. 고정된 profile version/revision, routing decision(평가/탈락 이유 포함), input manifest, provider/worker job ID, attempt resource usage, quote/evidence ID를 기존 작업/시도 메타데이터 확장으로 저장하는 안이 우선이다. 원장에는 재시도·fallback도 별도 attempt 비용으로 연결한다. `admin_authorizations`의 기존 종류와 audit를 재사용해 승인에 대상 프로필/공급자·작업·전송 범위·한도를 바인딩한다. 현재 Prisma 스키마 및 migration은 현행 상태를 기록한다.

초기에는 Registry revision과 라이선스 검토를 버전 관리 문서 및 immutable evidence로, Worker/HW heartbeat는 Redis TTL + 감사 이벤트로, benchmark와 telemetry 원본은 artifact + 요약으로 저장한다. 운영에서 다중 편집·조인이 필요해지면 `model_execution_profiles`와 `license_verifications` 버전 테이블을 도입하고 `local_workers`와 benchmark 인덱스는 조회 수요로 결정한다. Backend 및 capability는 초기에는 enum/목록으로 표현한다.

## GPU 스케줄러

M1 Max 전체에 동시성 1. 프로세스별 로컬 semaphore와 호스트 단일 GPU 잠금을 함께 사용하고, 만료된 분산 lease만 근거로 새 GPU 프로세스를 시작하지 않는다. 종료 확인 후 슬롯을 넘긴다. 대본 → 이미지 → 음성 → 영상/모션 → 검수 순으로 같은 모델 그룹을 짧게 묶고, 경계를 넘을 때 동기화·해제·캐시 회수 및 RSS 확인을 거친다. 하드 메모리 압력, swap 증가, 잔여 디스크 부족은 새 작업 수락을 막는다. MPS/MLX subprocess가 회수되지 않으면 자식 작업을 종료하고 health 상태를 갱신한다. CPU fallback은 명시적으로 검증한 전처리나 경량 작업에서만 허용한다.
