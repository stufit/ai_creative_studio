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
