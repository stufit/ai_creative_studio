# 상세 구현 작업 목록

2026-12-12 기준. 상태: ✅ 완료·검증 / 🟡 부분 / ⬜ 미착수. ID는 문서·코드 주석에서 참조한다.

## Phase 1 (이번 단계)

| ID | 작업 | 상태 | 위치 |
|---|---|---|---|---|
| P0-REVIEW | 설계 검토, 모순 25건 정리 | ✅ | `docs/DESIGN_REVIEW.md` |
| P0-ADR | ADR 10건 | ✅ | `docs/adr/` |
| P0-REPO | pnpm 모노레포, TS strict, Vitest, `.env.example`, `.gitignore` | ✅ | 루트 |
| P0-CONTRACT | v2 프로젝트/스토리보드/제품 Zod 계약, JSON Schema와 동등성 테스트, 상태 머신, 오류→HTTP 매핑 | ✅ | `packages/contracts` |
| P0-PROVIDER | `GenerationProvider`, 레지스트리 로더·정규화, 라우터, 외부 호출 가드, Mock Provider | ✅ | `packages/providers` |
| P0-DAG | 템플릿 컴파일러, 조건 판정, 지원 매트릭스 | ✅ | `packages/workflows` |
| P0-COMPLIANCE | 권리·claim·목적지·offer 게이트, 고지 템플릿, 광고 하드 실패, 승인 바인딩 | ✅ | `packages/compliance` |
| P0-QUALITY | 기술 검사, 모션/광고 rubric | ✅ | `packages/quality` |
| P0-RENDER | 잠금 합성 manifest, edit spec, Mock 렌더러 | ✅ 기본 Mock 및 선택적 FFmpeg | `packages/render` |
| P0-ENGINE | 오케스트레이터, 예산 원장, GPU 세마포어, outbox, 승인·재생성·reconcile·발행 게이트 | ✅ (인메모리) | `packages/orchestrator` |
| P0-DB | Prisma 스키마 44테이블, 마이그레이션 2건, 실제 Postgres 검증 | ✅ | `packages/db`, `docs/DB_MIGRATION_PLAN.md` |
| P0-API | NestJS REST 라우트 | 🟡 세션 인증으로 교체(P1-AUTH). 헤더 인증은 `ACS_DEV_HEADER_AUTH=true`(테스트·개발)에서만 | `apps/api` |
| P0-WORKER | BullMQ 어댑터, 실제 Redis 통합 테스트 | 🟡 단일 프로세스 전용 | `apps/worker` |
| P0-WEB | Next.js 공통 기반: `/api` 프록시, 타입 API 클라이언트, 서버 세션 게이트, 로그인, 반응형 셸(좌측 메뉴 자리만), 디자인 토큰·UI 기본 컴포넌트 | ✅ 기능 화면은 P1-WEB (2026-12-12) | `apps/web`, 스크린샷 `docs/screenshots/p1-auth/` |
| P0-E2E | 제품 광고·댄스 mock end-to-end + 가드레일 테스트 | ✅ | `tests/e2e` |

## Phase 2 (다음 단계 제안, 우선순위순)

| ID | 작업 | 선행 | 완료 기준 |
|---|---|---|---|
| P1-DB-REPO | **완료 (2026-12-11)** — `PrismaPersistence`. 예산 예약 행 잠금, `projects.version` 낙관적 잠금, outbox 동일 트랜잭션, 실행 lease. 결과: `docs/PHASE2_RESULTS.md` | P0-DB | Postgres 통합 테스트 14개 통과(실제 병렬 예약 포함) |
| P1-AUTH | 🟡 1차 완료 (2026-12-12) — 비밀번호(scrypt) 로그인, 서버 세션(HttpOnly 쿠키/Bearer, 12시간 슬라이딩), 전역 SessionGuard, 역할은 Studio가 매 요청 검사, CLIENT_REVIEWER는 자기 고객사 프로젝트만(A29), 고객 검수 링크(토큰 해시 저장·render 바인딩·범위 밖 파일 404+audit, 고객 승인과 관리자 승인 분리, 재렌더 시 새 승인 A22). `apps/api/test/auth.e2e.test.ts`. **남은 것**: 사용자·세션·링크 DB 테이블(현재 메모리, PostgreSQL 모드 로그인 불가), OAuth, 계정 관리 UI | P1-DB-REPO | 헤더 인증 제거, A29 API 테스트 |
| P1-PRODUCT-API | 제품·브랜드·claim·캠페인·목적지 등록 API와 불변 버전 | P1-DB-REPO | COMM §7 라우트, A07·A08 API 테스트 |
| P1-RENDER-FFMPEG | FFmpeg 렌더러(argv 호출, 격리 디렉터리), ffprobe + 전체 decode. `ACS_RENDERER=ffmpeg`로 활성화 | — | 실제 1080×1920 30fps MP4, A26·T14 |
| P1-COMPOSITE | 투명 PNG 제품 합성, 권리 확인된 배경 이미지와 PNG 가림 마스크, 레이어별 해시·픽셀 검증 | P1-RENDER-FFMPEG | 원본 대비 제품 영역 차이 0, A11·A12 실제 이미지로 |
| P1-POLL | 노드 내 지수 backoff, lease 갱신, 수락된 작업 재개. [ADR-0012](adr/0012-provider-polling.md). Webhook 수신·서명·재생 방지는 P1-CLOUD-ADAPTER에서 처리 | P1-DB-REPO | T05, A28 |
| P1-LOCAL-WORKER | 🟡 진행 중 (2026-12-12) — Python Local Inference Worker(`services/local-inference`). `/v1` HTTP 계약, SQLite 작업 저장, 멱등 수락, 단일 GPU 슬롯·호스트 잠금, subprocess 러너, 리소스 계측. 규약: `services/local-inference/PROTOCOL.md` | `local-worker.schema.json` | 계약 테스트 통과, Mock 러너로 수락→진행→결과 등록 |
| P1-LOCAL-RUNNERS | 🟡 진행 중 (2026-12-12) — MLX 러너와 1~3초 smoke: Qwen3.5 9B(SCRIPT), FLUX.2 Klein 4B(이미지), Qwen3-TTS 0.6B·1.7B, Whisper Turbo, LTX 2.5 Q4/Q8, Wan2.2 TI2V 5B. Wan2.2 Animate는 실행 경로 조사. (v2.1에서 Ollama·ComfyUI 대신 MLX 네이티브가 1차 경로) | P1-LOCAL-WORKER, 모델 다운로드(완료) | 모델별 smoke 결과와 메모리 계측을 `services/local-inference/smoke/`에 기록, T07 |
| P1-LOCAL-ADAPTERS | 🟡 진행 중 (2026-12-12) — NestJS `local-worker` Provider 어댑터(`packages/providers/src/local-worker`), 워커 인벤토리 → 레지스트리 행, 입력 스테이징, loopback 강제 | P1-LOCAL-WORKER | 가짜 워커 계약 테스트, 실제 워커 연동 테스트, T01 |
| P1-QUOTE | 견적 갱신·가격 버전 기록, 레지스트리 DB 적재 | P1-DB-REPO | 유료 모델 1종이 가드 조건을 모두 만족하는 절차 문서화 |
| P1-CLOUD-ADAPTER | fal 어댑터 1종(모션 전이). **실제 호출은 관리자 승인 후에만** | P1-QUOTE, P1-POLL, 계정 | SUBMIT_UNKNOWN reconcile 실동작, 청구 대사 |
| P1-BENCH | 3~5초 벤치마크 경로(계약 밖), CSV 누적 | 어댑터 | `benchmark_template.csv` 형식 출력 |
| P1-WEB | 운영 웹. [플랫폼 웹 설계](PLATFORM_WEB_DESIGN.md) §10에 따라 아래 P1-WEB-01~17로 나눈다. 권장 첫 묶음: 01→02→03→04→05→06→07→08→12. 공통 기반(P0-WEB, `ec892a8`)과 세션 인증(P1-AUTH, `e2268bd`) 완료. 01~17 구현(2026-12-12, mock 공급자·mock 게시). 검증: `scripts/e2e-flow.mjs`(API, PostgreSQL 76/76), `scripts/ui-flow.mjs`(헤드리스 브라우저 UI 22/22, 2026-12-13 E2E 워크스페이스), 스크린샷 `docs/screenshots/p1-web/` | P1-AUTH | 화면별 완료 기준(설계서 §10) |
| P1-CLIENT-REVIEW | **후속 범위(고객사 광고)** — 고객 승인 흐름, CLIENT_AD 매트릭스 개방, 고객 검수 화면. 플랫폼 웹 1차 범위에서 제외하고 화면 자리만 둔다([설계서 §4.3](PLATFORM_WEB_DESIGN.md#43-고객사-광고후속-자리)) | P1-PRODUCT-API, 별도 결정 | A22 고객/관리자 독립 승인 |
| P1-FORMATS | UGC, COMEDY, DRAMA/SITCOM 제한형 템플릿 | 어댑터 | 형식별 E2E, A10·A13 |
| P1-AFFILIATE | offer·제휴 링크, MANUAL 리포트 import, 매출 원장 | P1-PRODUCT-API | A15, A16, A19, A20 |
| P1-PUBLISH | YouTube/Instagram 어댑터, 예약, PUBLISH_UNKNOWN. **테스트 계정 비공개 업로드부터, 관리자 승인 필수** | P1-AUTH, OAuth 심사 | A27, T11 실계정 |
| P1-SECURITY | 업로드 MIME/크기, SSRF 차단, 경로 traversal, 프롬프트 주입 격리 | P1-PRODUCT-API | T13, A17 |
| P0-V21 | 계약 v2.1: `audioAssetId`, `STATIC_MOTION`, 5~60초, DB 마이그레이션 | ✅ 완료 | `tests/e2e/v2_1.e2e.test.ts` |
| P1-RIGHTS | 권리 묶음 모델(얼굴·안무·음원·영상 개별 권리) | C11 | 자산별 권리 범위 |
| P1-OPS | 일·월 예산, 관측 지표, 백업 복원 리허설, v1.1→v2 변환 | P1-DB-REPO | ARCH §14.3 |
| P2-REMOTE-GPU | 원격 GPU 워커(Oracle 서버 + 소유자 Mac). 아래 RW-01~RW-14로 나눈다. [ADR-0013](adr/0013-remote-gpu-worker.md) | P1-LOCAL-ADAPTERS, P1-POLL | 아래 표의 인수 테스트 |
| P2-TREND | 트렌드 주제 발굴(데일리 쇼츠): 서버 수집·게이트·점수, Mac 각도 생성, 주제 인박스, 대본 브리프. 아래 TT-01~TT-14. [ADR-0014](adr/0014-trend-topic-discovery.md) | P1-WEB-15, RW-04(원격 작업) 또는 inline 모드 | 아래 표의 인수 테스트 |

### P1-WEB 세분화 (2026-12-12, [플랫폼 웹 설계 §10](PLATFORM_WEB_DESIGN.md#10-구현-순서-제안))

| ID | 화면·작업 | 선행 | 완료 기준 | 상태 |
|---|---|---|---|---|
| P1-WEB-01 | 앱 셸(좌측 메뉴, 모바일 하단 탭, 세션, 공통 오류·빈 화면, SSE/polling) | P1-AUTH | 권한별 메뉴 숨김, 키보드·대비 기본 | ✅ `c505f88`, `708526d` (메뉴 스크롤·모바일 폭 수정 `0b76351`). SSE 대신 polling |
| P1-WEB-02 | 기능 상태 + `GET /support-matrix` | 01 | 미지원 조합이 운영 화면 선택지에 없음 | ✅ `9b12bb6`, `2d6963a` (`/settings/features`) |
| P1-WEB-03 | 제작 보드(칸반, 차단 레인, 로컬 GPU 큐 중계) | 01, P1-LOCAL-WORKER | 상태→칸 매핑, 워커 끊김 표시 | ✅ `2d6963a`. 로컬 GPU 큐는 파생 보기. 하트비트는 스케줄러가 `ACS_LOCAL_INFERENCE_URL` 설정 시 확인(`83c5d14`) |
| P1-WEB-04 | 생성 위저드 + 시안 3종(`concept_drafts`) | 02 | 1개 선택 시 예산 1회 예약, 나머지 보관 | ✅ `128ff0e`. 시안은 결정적 mock |
| P1-WEB-05 | 검수·승인(원본/결과, 장면 타임라인, 체크리스트, 캡션, 승인+발행 허가) | 03 | A09 UI 경로 | ✅ `9604286`. 반려·렌더 영상 재생·권리 플랫폼 차단 `c92645c`, `c945ef7` |
| P1-WEB-06 | 사람 장면 피드백([HF-01~11](HUMAN_SCENE_FEEDBACK.md)), `scene_feedback`, 미리보기 토큰 | 05 | 규칙별 거부, 예산 예약, 승인 무효화, 예약 취소 | ✅ `9604286`. 규칙은 고정 패턴 검사(분류 모델 아님), 운영 시 `ACS_REVIEW_TOKEN_SECRET` 필요 |
| P1-WEB-07 | 모바일 승인 | 05 | 재생 완료 전 승인 불가, 하드 실패 시 승인 숨김 | ✅ `9604286` |
| P1-WEB-08 | 콘텐츠 라이브러리 + 영상 상세 + 게시용 다운로드 | 05 | 미승인 버전·채널 다운로드 403 | ✅ `fc47d77`, `5a09157`. 다운로드는 서명 URL 대신 렌더 주소 |
| P1-WEB-09 | 상품 등록(직접 촬영), 마스크·파생 에셋 승인 | P1-PRODUCT-API, P1-COMPOSITE | 공급자 참고 이미지의 합성 입력 거부 | ✅ `5c7abb6`. 마스크는 완성된 투명 PNG 업로드(자동 분리 없음) |
| P1-WEB-10 | 주장·증빙, claim 후보 | 09 | 후보가 LLM 입력에 들어가지 않음 | ✅ `5c7abb6` |
| P1-WEB-11 | 상품 등록(쿠팡 URL): 수동 경로 먼저, API는 계정 검증 후 | 10, P1-AFFILIATE | URL 파싱 시 외부 요청 0, A16 | ✅ 수동 경로 `5c7abb6`. 파트너스 API 경로는 계정 검증 전 비활성(D1) |
| P1-WEB-12 | 게시 일정, `posts`, 수동 링크 등록, 외부 영상 등록 | 08 | 외부 등록에 시스템 렌더 거부, 수동 게시는 바인딩 채널 필요 | ✅ `fc47d77` |
| P1-WEB-13 | 채널 연결 + API 예약 게시 연결 | 12, P1-PUBLISH | 비공개 테스트 업로드, 토큰 만료 알림, A27 | 🟡 `fc47d77`. 채널 연결·비공개 테스트 업로드는 mock, 실제 OAuth·게시 어댑터 없음 |
| P1-WEB-14 | 알림 센터 + 홈 + 웹 푸시 | 03 | 종류별 생성·중복 제거 | ✅ `2d6963a`. 웹 푸시는 자리만 |
| P1-WEB-15 | 시리즈·자동화 규칙 | 04, 12, 14 | 일일 상한, 승인 전 예약 0건, 유료 규칙은 허가 대기 | ✅ `128ff0e`. 정기 실행 `83c5d14`(API 프로세스 스케줄러) |
| P1-WEB-16 | 추적 링크·랜딩 | 11, 12, 랜딩 정책 확인 | 비콘에 IP·쿠키 없음, 자동 리디렉트 없음 | ✅ `d17f422` (D1 서브ID, D2 조건부 랜딩) |
| P1-WEB-17 | 성과 + 리포트 업로드 | 16, P1-AFFILIATE | A19·A20·A21 UI 경로 | ✅ `d17f422`. 파트너스 실 API 대신 mock 동기화 |
| 후속 | 고객사 광고 화면(P1-CLIENT-REVIEW) | 별도 결정 | A22·A29 | 자리만(placeholder) |

P1-WEB 후속 정리(2026-12-13, `c92645c`, `c945ef7`, `fb976dd`, `83c5d14`, `76023ca`, `beb7311` 이후):
- ✅ 플랫폼 TIKTOK·OTHER(기타) 추가. YouTube·Instagram은 API 게시, TikTok·기타는 수동 링크. 권리 기록 `allowedPlatforms` 하드 차단: 승인 시(409 `RIGHTS_PLATFORM_NOT_ALLOWED`, 검수 화면에 채널별 사유), 게시 직전 재검증(승인 무효·`BLOCKED_RIGHTS`·게시물 취소), 수동 링크·수동 게시·재예약·다운로드도 같은 검사. 마이그레이션 `20261213090000_rights_allowed_platforms`(값 정규화 + CHECK).
- ✅ 검수 반려(`POST /v1/review/:id/reject`, 사유 1~500자 → `FAILED`/`REVIEW_REJECTED`, 승인 무효). 렌더 영상 재생 경로(`GET /v1/review/:id/renders/:renderId/content`, Range 지원). mock 렌더도 재생 가능한 MP4(`ACS_MOCK_RENDER_VIDEO=true`, ffmpeg 테스트 패턴). 끝까지 재생해야 승인 규칙 유지(실제 `<video>` 연속 재생만 인정).
- ✅ 정기 실행: API 프로세스 안 `PlatformScheduler`(자동화 규칙 60초, 권리 만료 1시간, 예약 게시 60초(mock 어댑터일 때만), 로컬 워커 하트비트 10초(`ACS_LOCAL_INFERENCE_URL`일 때만)). PostgreSQL에서는 advisory lock으로 다중 프로세스 중복 실행 방지. `ACS_SCHEDULER=false`로 끔.
- ✅ 플랫폼 저장소 쓰기와 Studio 변경을 PostgreSQL 한 트랜잭션으로(`PlatformContext.transaction`): 승인·캡션·반려·장면 피드백 확정·재예약·게시 취소·프로젝트 취소. 이벤트는 커밋 뒤 전달.
- ✅ 사이드바 하단 계정 영역이 '운영'(알림 센터·설정)을 가리던 문제(데스크톱·모바일 확인, `docs/screenshots/p1-web/nav-open-mobile.png`).
- ✅ 개발 데이터 분리: e2e·UI 흐름은 별도 "E2E 테스트 워크스페이스"(`e2e-owner@demo.local`, `e2e-viewer@demo.local`)에서만 실행. `pnpm dev:reset --workspace e2e|demo --yes`로 한 워크스페이스를 비우고 다시 시드(로컬 `acs_*` DB만). 데모 화면 데이터는 `scripts/dev-showcase.mjs`. 스크린샷은 깨끗한 시드 + showcase로 재촬영.
- ✅ 게시 멱등 키에 렌더 id 포함(바이트가 같은 두 렌더가 같은 채널에 게시될 때 unique 충돌하던 버그).

P1-WEB 남은 과제:
- 실제 채널 OAuth·게시 어댑터, 파트너스 실 API(계정 연결 후 공식 가이드로 엔드포인트·서명·제한 재확인), 웹 푸시.
- 트랜잭션 밖에 남은 것: `publishNow`(외부 호출이 있어 Studio 단위 안에서 직접 처리), 승인 후 추적 링크 발급(커밋 뒤 이벤트로 실행, 실패 시 자동 재시도 없음). 메모리 저장소 모드는 트랜잭션 없음. 고객 승인은 durable 모드에서 저장되지 않음(B2B 범위 밖).
- 스케줄러는 API 프로세스 하나에 붙어 있음(워커 분리·리더 선출 없음, advisory lock으로 중복만 방지). 실제 게시 어댑터가 생기면 예약 게시 작업을 큐로 옮길 것.
- 체크리스트 응답 저장, 라이브러리·성과 필터 일부(상품 출처·시리즈·기간), 영상 상세 이력·게시물별 성과 탭, 랜딩 카드 썸네일.

### 원격 GPU 워커 (2026-12-13, ADR-0013)

설계: [ADR-0013](adr/0013-remote-gpu-worker.md), [ARCH §2.2.1](../AI_CREATIVE_STUDIO_ARCHITECTURE.md#221-원격-gpu-워커-배치-oracle-서버--소유자-mac), [로컬 추론 §원격 GPU 워커](../LOCAL_INFERENCE_DESIGN.md#원격-gpu-워커-adr-0013). 단계 R1~R5는 ARCH §2.2.1의 이행 표를 따른다. 모든 작업에서 `ACS_GPU_MODE=inline`(현재 단일 Mac 경로)이 계속 통과해야 한다. GPU를 쓰는 검증은 별도 실기 단계에서 하고, 계약·통합 테스트는 가짜 추론 서버와 가짜 객체 저장소로 한다.

| ID | 작업 | 선행 | 인수 테스트 | 상태 |
|---|---|---|---|---|
| RW-01 | `ArtifactStore` 추상화(`presignPut/presignGet/head/openRead/delete`), `LocalFsArtifactStore`(HMAC 서명 경로), `S3ArtifactStore`(Oracle S3 호환), `acs-obj://` URI, 기존 `acs-render://`·`acs-local://`·`LocalAssetStore` 읽기 호환 | — | 두 구현이 같은 계약 테스트를 통과. 만료·크기·contentType 불일치 PUT 거부. 서버 재해시가 다르면 등록 안 됨. `..`·절대 키 거부. 실제 버킷 수동 smoke(사전 서명 PUT/GET, Range, checksum 헤더 지원 여부 기록) | ⬜ |
| RW-02 | 재생·다운로드를 서명 GET 302로(`/v1/review/:id/renders/:renderId/content`, 게시용 다운로드), 게시 워커가 객체에서 스트리밍, 게시 직전 렌더 재해시 | RW-01 | 권한 없는 사용자 403이며 URL 미발급. TTL 뒤 403. Range 재생과 "끝까지 재생 후 승인"(P1-WEB-07) 유지. 렌더 객체 바이트가 바뀌면 게시 거부 + 승인 폐기(A09·A22) | ⬜ |
| RW-03 | 마이그레이션: `workers`, `worker_credentials`, `remote_jobs`(idempotency unique, 워커당 활성 lease 1 부분 unique), `artifact_objects` | — | 마이그레이션 왕복, 제약 위반 테스트(같은 멱등 키 2행, 한 워커 활성 lease 2개 거부) | ⬜ |
| RW-04 | 워커 API `/worker/v1`: enroll, heartbeat, lease(long-poll, `SKIP LOCKED`, fencing), renew(`cancel` 신호), 산출물 서명 PUT, complete(HEAD + 재해시, 원자 등록), fail. 사업 API와 분리된 가드·rate limit | RW-01, RW-03 | 동시 lease 요청 10개 → 1개만 배정(PostgreSQL 실제 병렬). 같은 `requestId` 재요청 → 같은 lease. 만료 → `QUEUED`, `deliveryCount+1`. 15분 안 같은 워커 재회수 성공, 다른 워커 배정 뒤 재회수 409. 오래된 fencing의 complete 409. 같은 `Idempotency-Key` 반복 시 같은 응답. lease하지 않은 작업의 서명 PUT/GET 403. 해시 불일치 complete 거부 + 객체 미등록 | ⬜ |
| RW-05 | 서버 쪽 `RemoteWorkerProvider`·`RemoteRenderer`, 큐 기한·실행 기한 분리, 취소 경쟁 수정(어느 상태에서든 `CANCEL_REQUESTED` 접수, 조건부 INSERT, 취소 시 `QUEUED`→`CANCELED`·`LEASED`→`CANCEL_REQUESTED`), 프로젝트 상태를 lease 발급 시 재확인 | RW-04, P1-POLL | ADR-0012 테스트를 원격 경로로 이식(T04·T05·A28). VALIDATING 중 취소 202. `CANCELED` 뒤 `remote_jobs` INSERT 0건(OSMO 3·12회차 재현 시나리오). 재배달해도 `generation_attempts` 1행, 예약 1회. 큐 대기 73시간 → `FAILED/WORKER_QUEUE_TIMEOUT` + 예약 해제, `POLL_TIMEOUT` 아님. 부분 재생성 1묶음에서 원격 작업 수 = 실패 장면 수, 정상·잠금 합성 장면 재호출 0 | ⬜ |
| RW-06 | GPU 워커 에이전트 `apps/gpu-agent`: 등록(키체인 보관), lease 루프, 입력 다운로드·sha256 캐시·`stageInputFile`, `LocalWorkerClient`(loopback 강제 유지)로 제출·폴링·취소, 단계별 renew·취소 확인, 업로드, complete/fail, SQLite 일지와 재회수, `BUSY` 중 `caffeinate`, launchd plist | RW-04 | 가짜 서버·가짜 추론 서버: renew에서 `cancel=true` → 추론 서버 cancel 호출, 업로드 0, 다음 renew 주기 안에 종료. lease 90초 정지(절전 모사) → 재회수 또는 로컬 정리. 입력 해시 불일치 → `INVALID_ASSET`, 추론 제출 0. 비-loopback 추론 URL 거부. 에이전트 프로세스에 리스닝 소켓 없음. 서명 URL 호스트가 설정된 저장소가 아니면 거부, 리디렉트 거부 | ⬜ |
| RW-07 | 렌더·잠금 합성을 에이전트 작업(`RENDER`·`COMPOSITE`)으로: `FfmpegRenderer` 재사용, 렌더 manifest에 워커·서버 해시 기록, 등록 원본 해시 확인 | RW-06, P1-RENDER-FFMPEG, P1-COMPOSITE | 렌더 sha256(Mac) = 서버 확인 해시 = 승인 바인딩 해시. 제품 원본 1바이트 변경 → 합성 거부. 생성 산출물이 잠금 합성 입력으로 들어가지 않음(A11·A12). A26 probe 유지 | ⬜ |
| RW-08 | presence: heartbeat 상태 기계(ONLINE/BUSY/DRAINING/OFFLINE/REVOKED), 인벤토리 → 라우터 후보, lease 시 프로필 revision·digest 일치 확인, `PlatformScheduler`의 loopback 프로브를 `workers` 행 읽기로 교체 | RW-04 | 설치되지 않은 프로필 작업은 lease 안 됨. heartbeat 30초 끊김 → OFFLINE. OFFLINE은 라우팅 제외 사유가 아님(작업은 `QUEUED`). DRAINING은 새 lease 0 | ⬜ |
| RW-09 | 웹: 제작 보드 GPU 워커 패널, 워커 관리(W16), 알림 3종([플랫폼 웹 §5.4·§5.14·§5.15](PLATFORM_WEB_DESIGN.md#54-w04-제작-보드-와이어프레임-boardhtml)) | RW-08, P1-WEB-03, P1-WEB-14 | 상태별 배지 스냅샷, 오프라인 알림 dedupe·자동 해소, 등록 코드 1회만 표시, VIEWER에게 워커 관리 메뉴 없음, `scripts/ui-flow.mjs`에 워커 오프라인 → 복귀 흐름 추가 | ⬜ |
| RW-10 | 자격 증명: 등록 코드(10분·1회), 토큰 sha256 저장, scope 검사, 회전(겹침 24시간, 기본 90일), 즉시 폐기와 lease 회수, 감사 로그, 인증 실패 rate limit | RW-04 | 만료·재사용 등록 코드 거부. 폐기 직후 모든 호출 401 + 활성 lease `QUEUED` 복귀. 회전 겹침 중 두 토큰 모두 유효, 이후 이전 토큰 401. 로그·오류 본문에 토큰 원문 없음 | ⬜ |
| RW-11 | 배포 구성: arm64 compose(웹·API·오케스트레이터·게시·PostgreSQL·Redis·Caddy), 내부 네트워크 바인딩, OCI 보안 목록(443/80, SSH 제한), 환경 변수 문서(`ACS_GPU_MODE`, `ACS_ARTIFACT_STORE`, 버킷·리전·namespace, 공개 URL), Mac 설치 런북 | RW-01~RW-08 | 외부 포트 스캔에서 443·80만 열림(22는 허용 IP만). 5432·6379 외부 접속 불가. Mac `lsof -iTCP -sTCP:LISTEN`이 loopback 추론 포트만. TLS 등급 확인 | ⬜ |
| RW-12 | 백업·lifecycle: 일일 `pg_dump` → 백업 버킷(버전 관리, 14일 + 8주), 산출물 버킷 prefix별 lifecycle(ADR-0013 §3 표), 승인 렌더 보존 hold, 월 1회 복원 리허설 | RW-11, P1-OPS | 새 VM 복원 뒤 E2E 1건 통과, `artifact_objects` 표본 재해시 일치. lifecycle 규칙이 hold 중인 렌더를 지우지 않음. 미완료 multipart 1일 뒤 정리 | ⬜ |
| RW-13 | 전환: 큐 드레인 → DB 덤프·복원 → 기존 `.data/assets`·`renders`·`artifacts`를 sha256 검증하며 버킷으로 이전·URI 갱신 → DNS 전환 → Mac은 에이전트·추론 서버만 | RW-11, RW-12 | 이전 전후 렌더·에셋 해시 100% 일치. 기존 승인은 해시가 같으므로 유지(A22). 전환 뒤 웹에서 생성 → Mac 처리 → 검수 → 비공개 테스트 게시 1건 | ⬜ |
| RW-14 | (선택) ADR-0012 (b): 원격 작업 `QUEUED` 동안 노드를 poll job으로 중단·재개, 완료 이벤트로 깨움 | RW-05 | 오케스트레이터 프로세스 1개로 프로젝트 5개가 Mac 오프라인 대기, 복귀 뒤 모두 진행. 이중 제출·이중 정산 없음 | ⬜ |

선행 묶음: RW-01 → RW-02(단일 Mac에서 먼저) / RW-03 → RW-04 → RW-05·RW-06 → RW-07 → RW-08 → RW-09·RW-10 → RW-11 → RW-12 → RW-13. 소유자 결정(도메인, 버킷, Always Free 여부, 연결 방식 확정)은 RW-11 전까지 필요하다.

### 트렌드 주제 발굴 (2026-12-13, ADR-0014)

설계: [ADR-0014](adr/0014-trend-topic-discovery.md), [ARCH §18](../AI_CREATIVE_STUDIO_ARCHITECTURE.md#18-트렌드-주제-발굴-데일리-쇼츠), [플랫폼 웹 §5.16](PLATFORM_WEB_DESIGN.md#516-w17-주제-인박스). 모든 소스 테스트는 저장된 가짜 응답(fixture)으로 하고 CI는 외부 호출 0이다. fixture에 실제 기사 제목·인물명을 넣지 않는다(합성 데이터). 실제 소스 smoke는 별도 수동 단계이며 결과 파일을 커밋하지 않는다.

| ID | 작업 | 선행 | 인수 테스트 | 상태 |
|---|---|---|---|---|
| TT-01 | 마이그레이션: `trend_sources`, `trend_observations`, `topic_candidates`, `topic_candidate_members`, `topic_angles`, `topic_decisions`(불변 트리거), `topic_blocklist`, 기존 테이블 컬럼 추가. `DB_SCHEMA.md` 갱신 | — | 왕복 마이그레이션. 관측 unique(source, key, bucket) 중복 거부. `topic_decisions` UPDATE·DELETE 거부. 30일 지난 관측 정리 작업이 승인된 후보의 구성원 링크는 남김(근거는 지움) **구현(2026-12-14, PR #7·YouTube 조각): `trend_sources` 대신 `trend_runs`. `concept_drafts`·`projects` FK 없음. 브리프 인계 컬럼 `handoff_state`·`project_id` 추가** | 🟡 |
| TT-02 | 소스 어댑터 계약 + `GOOGLE_TRENDS_RSS`(XML 파싱, `ht:approx_traffic` 정수화, 기사 최대 3건), 허용 호스트·리디렉트 거부·크기/시간 제한 | TT-01 | 형식 변경 fixture → 오류 코드, 다른 소스 계속. 비허용 호스트 URL 호출 0. 근거 URL을 서버가 열지 않음(네트워크 모의로 확인). **구현: 한국 RSS, 신선도 24시간, 관련 HTTPS 링크 최대 3개. 합성 테스트 및 실측 10건과 웹 보류 카드 확인** | ✅ |
| TT-03 | `WIKIPEDIA_KO_TOP` + Wikidata 해석(`wbgetentities` 50개 묶음, User-Agent 고정), 상시 문서 NOISE 목록 | TT-01 | 전일 상위 밖 문서의 velocity가 하한값으로 표시됨. Wikidata 실패 시 후보 `HOLD`(통과 0). User-Agent 누락 요청 0. **부분 구현: UTC 일별 Top 차트, 전일 지연 시 전전일로 대체, 비문서·고정 잡음 제외, Wikidata 해석은 후속. 합성 테스트 및 실측 968건과 웹 상위 카드 확인** | 🟡 |
| TT-04 | `SEASON_CALENDAR`: 소유자 편집 목록(날짜·반복 규칙·카테고리), D+3까지 후보 생성 | TT-01 | 반복 규칙(매년, 음력 제외 1차) 계산, 캘린더 항목도 게이트 통과 필요 | ⬜ |
| TT-05 | 게이트 1·2·3: 허용 카테고리 기본, 거부 코드 표(ADR-0014 §5), Wikidata 규칙(P31·P570·P569·P106), 차단어, `forbidden_terms` 변형(띄어쓰기·대소문자·초성), 정책 버전 재판정 | TT-03 | 코드별 합성 fixture 표(최소 코드당 3건 + 허용 3건). 판정 불가 → HOLD. 사망 100년 미만 인물 → ABSTRACT_ONLY. 정책 버전 변경 시 `READY` 재판정. 게이트 2 실패 각도만 제외되고 모델 텍스트가 어떤 다음 프롬프트에도 들어가지 않음 **구현(2026-12-14, PR #7·YouTube 조각): 게이트 1·2는 어휘·YouTube 차트 기반(`topic-gate/yt-1`). Wikidata 규칙·정책 버전 재판정 없음. 게이트 3은 설명형 엔진의 출처·문장 검사로 대신함(TT-09)**. 공개 소스는 이름·작품 판정이 불확실하면 보류하는 `topic-gate/multi-1` 적용 | 🟡 |
| TT-06 | 클러스터 1단계(정규화 키·QID·Wikidata 링크)와 점수(ADR-0014 §6, 가중치 정책 버전), 정보·상식 채널 카테고리 가중치 `topic-weights/1`(결정 8), novelty(30일 게시 이력) | TT-05 | 같은 QID 두 소스 → 한 후보 + crossSource 1. 30일 안 게시한 QID → novelty 0. 결측 신호는 null로 남고 0으로 바뀌지 않음. 다른 항목이 같으면 `HISTORY` 후보가 `SPORTS_SCIENCE` 후보보다 위. 가중치 변경 시 정책 버전이 바뀌고 `READY` 후보 재점수 **구현(2026-12-14, PR #7·YouTube 조각): 결정적 제목 키워드 클러스터와 `topic-weights/1` 점수**. 공개 소스 전체 제목 및 YouTube 단일 키워드의 정확 일치 병합, 서로 다른 발견 소스 수와 단위별 정규화, 승인 이력으로 novelty 계산. QID·Wikidata 링크·실제 게시 이력은 후속 | 🟡 |
| TT-07 | `TOPIC_ANGLE` 원격 작업: 서버가 구조화 입력 생성(라벨·카테고리·짧은 설명·형식·금지어, 근거 텍스트 없음), Mac 로컬 Qwen 고정 스키마 출력, 1회 재시도, 큐 기한 12시간. inline 모드에서는 `LocalWorkerProvider` SCRIPT로 | TT-06, RW-04 또는 inline | 입력 JSON에 근거 제목·URL 문자열이 없음(스냅샷). 스키마 밖 필드·길이 초과 → 거부. Mac 오프라인 → `ANGLES_PENDING`, 서버 템플릿 각도 0 **구현(2026-12-14, PR #7·YouTube 조각): inline 로컬 러너(Qwen3.5 9B MLX)로 고정 스키마 각도. `TOPIC_ANGLE` 원격 작업은 아님** | 🟡 |
| TT-08 | 검증 어댑터 `YOUTUBE_DATA`(검색·통계, 일 예산 2,024 units, 30일 삭제)와 `NAVER_DATALAB`(최대 5그룹/요청, 상대 비율). 키 없으면 `DISABLED` | TT-06, 소유자 키 | 예산 초과 호출 0. 할당량 오류 → 신호 null. 30일 지난 YouTube 제목·ID 삭제 작업. 키 값이 로그·응답에 없음 **구현(2026-12-14, PR #7·YouTube 조각): YouTube만(`YOUTUBE_DATA`, 일 2,024 units, 키 값 비노출, 관측 30일·제목 7일 삭제). Naver DataLab 없음** | 🟡 |
| TT-09 | **(결정 5, 2026-12-13: 개방. 별도 작업자 구현)** 새 형식 `ENTERTAINMENT × WHAT_IF`의 `NARRATED_EXPLAINER`: 25초 5비트 엔진 골격, 채우기 전용 대본 프롬프트, 키프레임 기본 로컬 FLUX(`flux2.klein4b.mlx`), 카테고리별 `keyframeSource=MANUAL_UPLOAD`이면 키프레임 단계 `WAITING_HUMAN` + 수동 Flow 이미지 업로드(권리·해시 기록, Flow 자동 조작 없음), 정지 키프레임 패닝·줌 기본, LTX는 검증된 빈 장소 샷 1개 이하, TTS + Whisper CER 검사, 자막·AI 고지. 실행 매트릭스 개방([SCENE_QUALITY](SCENE_QUALITY.md) 반영) | P1-LOCAL-RUNNERS, P1-RENDER-FFMPEG | 형식별 E2E(mock + 실기 1편). 장면 QA 실패 시 실패 장면만 한 묶음 재생성, 정상 장면·음성·자막 재호출 0. 사람·동물 장면이 LTX 생성으로 배정되지 않음 **구현(2026-12-14, PR #7·YouTube 조각): 25초 5비트 대신 **20~30초(기본 25) 6~9비트**. 비트마다 엔진이 숏(구도·카메라 움직임)을 정하고 **비트마다 LTX Q8 클립**을 만들며 켄 번스는 검사 실패 시 대체로만 쓴다(소유자 작업 지시. 동물 주인공은 종 검사 `SUBJECT_MISMATCH`로 막음). `keyframeSource=MANUAL_UPLOAD`(수동 Flow 업로드)는 **미구현**. 사실 게이트(결정적 출처 검사 + 주장 판정 + 문장 판정 + 한국어 규칙)와 스타일 코드 1회 수리, 실기 2편(고양이·상어). 상세는 [SCENE_QUALITY](SCENE_QUALITY.md) "설명형 쇼츠"** | ✅ |
| TT-10 | 브리프 `topic-brief/v1` 고정·해시, 프로젝트 `input.topicBriefId`(v2.2 추가형 제안), 승인 바인딩 스냅샷에 브리프 해시 | TT-07, TT-09 | 브리프 수정 → 새 해시 → 기존 승인 무효(A09 확장). `factCheckSources`가 대본 프롬프트에 없음 **구현(2026-12-14, PR #7·YouTube 조각): `input.topicBriefId` 대신 프로젝트 브리프에 `input.topicBrief`를 넣고 `inboxBriefId`·`inboxBriefHash`로 인박스 브리프를 가리킨다. 승인 바인딩 스냅샷에 브리프 해시. `factCheckSources`는 `{url,title,excerpt}`이며 대본 프롬프트에는 없고 주장 판정에만 쓴다** | ✅ |
| TT-11 | 주제 승인 API(§10): 일일 상한, 형식 지원 확인, `주제만` OWNER 확인, 승인 1회 = `concept_drafts` SELECTED 1행 + 프로젝트 1개 + 예산 예약 1회. 48시간 만료 | TT-10, P1-WEB-04 | 동시 승인 2요청 → 프로젝트 1개. 상한 초과 429. 만료 후보 승인 409. VIEWER 403 **구현(2026-12-14, PR #7·YouTube 조각): 승인과 생성이 나뉜다. 승인은 브리프만 고정(`READY_FOR_FORMAT`, 일일 승인 상한 3, `주제만` OWNER 확인). 생성은 `POST /v1/topic-briefs/:id/claim`(사람이 비트별 주장·출처 발췌 첨부, 일일 생성 상한 2, 키프레임·클립 작업 전에 실패·막힘이면 상한에서 제외)이 시안 SELECTED + 프로젝트 1개를 만든다. 48시간 만료·동시 claim 테스트는 후속** | 🟡 |
| TT-12 | 게시 직전 preflight에 "같은 클러스터 최신 관측 재게이트" 추가 | TT-05, P1-PUBLISH | 승인 뒤 같은 QID에 `TRAGEDY_DISASTER` 관측이 생기면 게시 보류 + 알림, 자동 재시도 없음 | ⬜ |
| TT-13 | 웹 W17 주제 인박스 + 설정 > 트렌드 소스(카테고리별 키프레임 경로·가중치 표시) + 알림 2종(P1-WEB-18) | TT-11, P1-WEB-14 | `scripts/ui-flow.mjs`에 인박스 → 승인 → 보드 카드 흐름. 모바일 360px. 성인 코드 라벨 미표시. 키프레임 경로 변경은 OWNER만 **구현(2026-12-14, PR #7·YouTube 조각): `/topics` 인박스 4탭, 승인·제외·차단, "출처 붙여 설명형으로 제작" 시트, 소비된 카드의 보드 링크. 설정 > 트렌드 소스·알림 없음**. 공개 소스별 최근 수집, 발견 링크·신호를 표시하며 별도 DB·포트의 Orca 브라우저에서 확인 | 🟡 |
| TT-14 | 검수 화면(W08) 체크리스트에 "사실 확인(출처 링크)" 항목, 역사·신화 카테고리는 체크 없이 승인 불가 | TT-10, P1-WEB-05 | 체크 없는 승인 409. 링크는 브리프의 `factCheckSources`만 **구현(2026-12-14, PR #7·YouTube 조각): 설명형 브리프는 출처 발췌 없이는 claim 자체가 422 `FACT_SOURCES_INSUFFICIENT`이고, 엔진 주장 판정이 SUPPORTED가 아니면 `BLOCKED_POLICY FACT_REVIEW_REQUIRED`. 검수 화면(W08)에 출처·"사실 확인" 체크, 역사·신화(또는 발췌 없는 주제)는 체크 없는 승인 409 `FACT_CHECK_REQUIRED`. 남은 스타일 메모도 표시** | ✅ |

선행 묶음: TT-01 → TT-02·TT-03·TT-04 → TT-05 → TT-06 → TT-07 → TT-11 → TT-13. TT-09(새 형식, 소유자가 개방 결정)는 PR #7에서 로컬 구현됐다(2026-12-14). 형식이 실행 매트릭스에서 닫혀 있으면 브리프는 `WAITING_FORMAT`에 머문다. TT-08은 소유자가 YouTube·Naver 키를 만든 뒤(ADR-0014 열린 결정 2·3, 소유자 작업).

2026-12-15 TT-10·TT-11·TT-13 추가 구현은 로컬 모델이 설정된 DIRECT 승인에 공개 출처·대본 준비를 연결한다. 원문 발췌와 판본, 비트별 근거가 프로젝트에 남고, 자동과 수동 claim이 같은 소비 트랜잭션을 사용한다. 인박스에 보류 사유·자동 재시도·수동 입력을 제공한다. [운영과 대본 진단](TREND_TOPICS_YOUTUBE.md#승인-후-출처대본-자동-준비-2026-12-15)

## 제작 모델 선택 구현 과제 제안

[ADR-0015](adr/0015-stage-model-selection.md)의 후속 검증 순서다.

1. **라우팅과 작업 계획.** 기존 레지스트리·프로필 overlay를 사용해 단계와 장면의 적용 순서, 필수 모델 고정, 이전 프로젝트의 기본값을 fixture로 검증한다. 지원하지 않는 길이·세로 비율·해상도 조합, 누락된 키프레임, 잠금 장면 지정은 제출 전에 막는다.
2. **어댑터와 비용.** 가짜 공급자로 공통 요청·상태·결과 검증, 전송/유료 승인, 동시 예산 예약, 중복 응답·제출 유실·재시작과 청구 대사를 검증한다. 외부 제출은 권리와 전송 범위를 충족하지 않거나 예약에 실패한 요청에서 0회여야 한다.
3. **제작 회귀와 웹.** 무료 Flow의 등록 원본·선택 음성을 유지하는 기존 제작, 한 장면의 영상만 외부 I2V로 보내는 혼합 제작, 외부 프로필만 사용하는 제작을 가짜 공급자로 검증한다. 모델 revision 변경 시 캐시가 분리되고 정상 장면·음성·자막·잠금 합성은 재호출하지 않는다. QA 판정 불가·게시 승인 재바인딩, 웹 기본값·상속·차단 사유, Mac 오프라인 대기·재접속 후 재개를 확인한다.
4. **운영 전 검증.** 원격 경로는 ADR-0013 배치 검증과 연계한다. 공급자별 데이터·권리·청구 조건 확인 후 별도 승인을 받아 허용 범위에서 소규모 실기와 결과 검수를 수행한다.

## 쇼츠 분석과 AI 감독 구현 과제 제안

[설계](SHORTS_ANALYSIS_AND_DIRECTION.md)의 실행 순서다. 1단계는 [제작 모델 선택 과제](#제작-모델-선택-구현-과제-제안)를 확장하고, 6단계는 기존 원격 워커·게시 승인 검증을 재사용한다. 모든 항목은 후속 구현 과제다.

| 순서 | 작업 | 수용 기준 |
|---|---|---|
| 1 | 공통 모델 연동과 웹 설정 | 프로젝트·장면 상속과 capability 검증, revision 및 입력 해시 고정을 확인한다. 외부 기본 꺼짐, 직접 선택·허용 실패 전환·전송 동의, 편당/일/월 경계의 동시 예약을 모의 공급자로 시험한다. 차단 시 제출 0회, 중복 콜백과 재시작 후 시도별 정산 1회, 불명 상태에서 신규 제출 0회와 기존 시도 재개를 확인한다. |
| 2 | 인박스 근거 사전검사 | 고양이·카피바라·태양 빛 회귀에서 올바른 판본의 본문을 쓴 질문만 통과시킨다. 제목만 일치, 결말 이탈, 조건 누락, 모델 불일치, 워커 중단을 재현한다. 승인 상한 차감 0건과 검증 전 승인 불가를 확인한다. |
| 3 | 분석실과 성공 패턴 | 소스별 권한·기간·지역·필드 매트릭스와 결측 UI를 표본 응답으로 검증한다. 단순 길이에 따른 Shorts 확정 0건, 권리 없는 미디어 수집 0건을 확인한다. 경쟁 채널 화면 및 패턴 보고서에서 표본·기간·반례와 관측/추론/실측 표기를 확인하고 후보 추가가 승인·생성으로 이어지지 않는지 검증한다. |
| 4 | AI 감독 | 카피바라 예시와 다른 주제의 20~30초 검증 세트에서 훅·재미·반복·결말을 사람이 비교하고, 계획 스키마·장면 합계·주장 출처를 전부 확인한다. 근거를 벗어난 결말과 장면·권리 제약을 어긴 요청은 제작 전에 차단한다. |
| 5 | 선언형 편집과 멀티모달 QA | 컷·자막·음향 시간의 기대값, 편집 범위·권리·해시 위반과 명령성 입력의 차단을 확인한다. 로컬 우선 평가에서 불확실한 장면만 승인된 모의 외부 검토에 전달한다. 확정 실패만 최대 한 묶음 재생성하고 정상 장면·음성·자막·잠금 합성 재호출은 0회여야 한다. 첫 3초, 제목과 썸네일은 사람이 검수한다. |
| 6 | Oracle·Mac 연동과 승인 게시 | Mac 오프라인 대기, 재접속과 lease 재개, 무료 Flow 원본 권리·해시 검증, Oracle에서 저장 결과 재생을 확인한다. 검수 완료만으로 발생한 게시 제출은 0회이며, 검수한 스냅샷과 일치하는 별도 승인 후에만 게시 작업을 1회 접수한다. |
| 7 | 채널 성과와 다음 제작 실험 | 게시 ID로 버전·실험과 실제 지표를 연결하고 권한 철회·지연·표본 부족을 재현한다. 한 변수와 사전 성공 기준을 저장하고, 관찰 비교와 A/B 결과를 구분한 다음 제작 후보를 만든다. |
| 8 | 광고 실험 | 승인 상품·리뷰 발췌·타깃·CTA·고지·금지 표현을 검증한다. 테스트 데이터에서 귀속 창·환불·0 분모의 전환율/CPS를 대조한다. 고객사 광고 연동은 별도 계획으로 둔다. |

품질 평가는 같은 고정 판본·주제·장면 세트로 기존 로컬 기준선과 비교한다. 사람이 질문과 결말의 일치, 근거 범위, 훅·반복, 시청각 연속성에 라벨을 붙인다. 실행별 통과·오판·보류 건수, 걸린 시간, 재생성 및 외부 전송·비용을 기록한다. 실측 성과는 권한 있는 채널 배포 뒤 별도 평가하며 가상 표본을 표시한다. 공급자·예산 금액·품질 평가 표본 규모와 목표치·허용 플랫폼 조합은 운영 승격 전에 확정한다.

## 인수 테스트 추적

| 테스트 | 상태 | 비고 |
|---|---|---|
| A01–A06, A23–A25 | ✅ | 계약·컴파일러·E2E |
| A07, A29 | 🟡 | 세션·역할·고객 링크 API 테스트(`apps/api/test/auth.e2e.test.ts`). 고객 검수 링크 화면은 P1-WEB |
| A08, A10–A14 | ✅ | A10은 어휘 규칙 기반(누락 가능, 사람 검수 병행). A11·A12는 해시 수준, 픽셀 검증 아님 |
| A09, A22 | 🟡 | 캡션·CTA·권리·claim 변경과 재생성. 고객 승인은 미구현 |
| A15 | 🟡 | 권리·claim·목적지 재검증. offer(품절·가격) 경로는 함수 테스트만 |
| A16, A21 | 🟡 | MANUAL 어댑터와 비율 함수만 |
| A18 | 🟡 | 동시 예약 상한. 다중 시안은 `BLOCKED_UNSUPPORTED` |
| A27, A28 | 🟡 | mock 발행기·mock 공급자로 검증. webhook replay는 원장 멱등성까지만 |
| A26 | 🟡 | 계약 길이·해상도 검사 로직. 실제 MP4 decode 없음 |
| A30 | 🟡 | 광고·댄스 mock E2E. 드라마와 실제 발행 기록 없음 |
| A17, A19, A20 | ⬜ | |
| T01–T04, T06, T08–T10, T12 | ✅ | T06은 프로세스 내 세마포어 |
| T05, T07, T11, T13, T14 | ⬜ | 실제 공급자·Mac·플랫폼·파일 필요 |

트렌드 공개 소스의 수집·부분 장애·중복 병합 및 화면 실측은 [트렌드 주제 인박스](TREND_TOPICS_YOUTUBE.md#한국어-위키백과google-trends-한국-추가-2026-12-14)에 기록했다.
